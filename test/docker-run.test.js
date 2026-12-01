/* `docker run` → compose: the pure part.

   The command is only ever read, never run: these tests pin that down as much
   as they pin the mapping down. A truncated or badly quoted command must come
   back as a message, never as a crash and never as a wrong compose file. */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  tokenize, parseDockerRun, toCompose, toYaml, yamlScalar, serviceName,
  Flow, LIMITS, NOTE_KEYS, ERROR_CODES,
} from '../public/js/lib/docker-run.js';
import { EN } from '../public/js/i18n/en.js';
import { FR } from '../public/js/i18n/fr.js';
import { setLang } from '../public/js/i18n.js';

setLang('fr');

const yaml = (cmd) => toCompose(parseDockerRun(cmd));
const noteKeys = (cmd) => parseDockerRun(cmd).notes.map((n) => n.key);

/* --------------------------------- Lexing -------------------------------- */

test('tokenize — quotes, backslash continuation and comments', () => {
  assert.deepEqual(tokenize('docker run nginx').tokens, ['docker', 'run', 'nginx']);
  assert.deepEqual(tokenize(`docker run -e 'A=b c' "D=e f" img`).tokens,
    ['docker', 'run', '-e', 'A=b c', 'D=e f', 'img']);
  assert.deepEqual(tokenize('docker run \\\n  -p 80:80 \\\n  nginx').tokens,
    ['docker', 'run', '-p', '80:80', 'nginx']);
  assert.deepEqual(tokenize('docker run nginx # un commentaire').tokens, ['docker', 'run', 'nginx']);
  assert.equal(tokenize('docker run nginx | tee log').seen.pipeline, true);
  assert.equal(tokenize(`docker run -e 'A=b img`).seen.unbalanced, true);
  assert.equal(tokenize('docker run -e "A=$HOME" img').seen.expansion, true);
  assert.equal(tokenize('docker run -e "A=$(id -u)" img').seen.substitution, true);
});

/* -------------------------------- Mapping -------------------------------- */

test('la commande la plus courte donne déjà un fichier valable', () => {
  assert.equal(yaml('docker run nginx'), 'services:\n  nginx:\n    image: nginx\n');
});

test('les options usuelles du cahier des charges sont toutes reprises', () => {
  const out = yaml([
    'docker run -d --name web',
    '-p 8080:80 -p 127.0.0.1:9000:9000/udp',
    '-v /srv/site:/usr/share/nginx/html:ro -v data:/var/lib/data',
    "-e TZ=Europe/Paris -e 'MSG=bonjour le monde' --env-file ./.env",
    '--network proxy --restart unless-stopped -u 1000:1000 -w /app',
    '--entrypoint /docker-entrypoint.sh --label traefik.enable=true',
    '--cap-add NET_ADMIN --device /dev/fuse --privileged',
    '--memory 512m --cpus 1.5',
    "--health-cmd 'curl -f http://localhost/ || exit 1' --health-interval 30s --health-retries 3",
    "nginx:1.27-alpine nginx -g 'daemon off;'",
  ].join(' \\\n  '));

  for (const line of [
    '  web:',
    '    image: nginx:1.27-alpine',
    '    container_name: web',
    '      - "8080:80"',
    '      - "127.0.0.1:9000:9000/udp"',
    '      - /srv/site:/usr/share/nginx/html:ro',
    '      - data:/var/lib/data',
    '      - TZ=Europe/Paris',
    '      - MSG=bonjour le monde',
    '      - ./.env',
    '    restart: unless-stopped',
    '    user: "1000:1000"',
    '    working_dir: /app',
    '    mem_limit: 512m',
    '    cpus: 1.5',
    '      - NET_ADMIN',
    '      - /dev/fuse',
    '    privileged: true',
    '      test: ["CMD-SHELL", "curl -f http://localhost/ || exit 1"]',
    '      interval: 30s',
    '      retries: 3',
    '    entrypoint: ["/docker-entrypoint.sh"]',
    '    command: ["nginx", "-g", "daemon off;"]',
    'volumes:\n  data:',
    'networks:\n  proxy:\n    external: true',
  ]) assert.ok(out.includes(line), `absent du fichier : ${line}`);
});

test('le service se nomme d’après --name, sinon d’après l’image', () => {
  assert.match(yaml('docker run --name ma-base postgres:16'), /^services:\n {2}ma-base:/);
  assert.match(yaml('docker run ghcr.io/muchobien/pocketbase:latest'), /^services:\n {2}pocketbase:/);
  assert.equal(serviceName('registry.example.com:5000/team/App_Server:v2'), 'app_server');
  assert.equal(serviceName('nginx@sha256:0123'), 'nginx');
  assert.equal(serviceName('###'), 'app');       // jamais de nom vide
  assert.equal(serviceName(''), 'app');
});

test('formes courtes, longues, groupées et --option=valeur', () => {
  const grouped = parseDockerRun('docker run -it -p8080:80 --name=api -e A=1 alpine sh');
  const service = grouped.compose.services.api;
  assert.equal(service.stdin_open, true);
  assert.equal(service.tty, true);
  assert.deepEqual(service.ports.map((p) => p.value), ['8080:80']);
  assert.deepEqual(service.environment, ['A=1']);
  assert.deepEqual(service.command.items, ['sh']);
});

test('podman, sudo, docker container run et une commande sans préfixe', () => {
  assert.match(yaml('podman run alpine'), /image: alpine/);
  assert.match(yaml('sudo docker container run alpine'), /image: alpine/);
  assert.deepEqual(noteKeys('-p 80:80 nginx'), ['noDocker']);
  assert.deepEqual(noteKeys('docker ps nginx'), ['noRun']);
});

test('tout ce qui suit l’image est la commande, options comprises', () => {
  const r = parseDockerRun('docker run alpine sh -c "echo hi" --name pas-une-option');
  assert.equal(r.service, 'alpine');
  assert.deepEqual(r.compose.services.alpine.command.items,
    ['sh', '-c', 'echo hi', '--name', 'pas-une-option']);
  // `--` sépare explicitement
  const dashed = parseDockerRun('docker run -d -- alpine echo ok');
  assert.deepEqual(dashed.compose.services.alpine.command.items, ['echo', 'ok']);
});

test('volumes : nommé déclaré en haut, chemin hôte non, anonyme signalé', () => {
  const named = parseDockerRun('docker run -v pgdata:/var/lib/postgresql/data postgres');
  assert.deepEqual(Object.keys(named.compose.volumes), ['pgdata']);

  const bind = parseDockerRun('docker run -v ./site:/srv -v /etc/hosts:/etc/hosts:ro nginx');
  assert.equal(bind.compose.volumes, undefined);

  assert.ok(noteKeys('docker run -v /data alpine').includes('anonymousVolume'));

  // Une lettre de lecteur Windows n’est pas un séparateur. Le chemin doit être
  // cité, sinon le shell — et donc l’analyseur — mange les barres inverses.
  const win = parseDockerRun(String.raw`docker run -v 'C:\Users\ada\site:/srv' nginx`);
  assert.equal(win.compose.volumes, undefined);
  assert.equal(parseDockerRun('docker run -v C:/Users/ada:/srv nginx').compose.volumes, undefined);
});

test('--mount devient la forme longue', () => {
  const out = yaml('docker run --mount type=bind,source=/srv/site,target=/usr/share/nginx/html,readonly nginx');
  assert.ok(out.includes('      - type: bind'), out);
  assert.ok(out.includes('        source: /srv/site'), out);
  assert.ok(out.includes('        target: /usr/share/nginx/html'), out);
  assert.ok(out.includes('        read_only: true'), out);

  const vol = parseDockerRun('docker run --mount type=volume,src=cache,dst=/cache alpine');
  assert.deepEqual(Object.keys(vol.compose.volumes), ['cache']);
  assert.ok(noteKeys('docker run --mount type=bind,source=/a,target=/b,consistency=cached alpine').includes('mountOption'));
  assert.ok(noteKeys('docker run --mount type=bind,source=/a alpine').includes('mountNoTarget'));
});

test('réseaux : mode, réseau externe, et pile partagée', () => {
  assert.match(yaml('docker run --network host alpine'), /network_mode: host/);
  assert.equal(parseDockerRun('docker run --network bridge alpine').compose.networks, undefined);
  assert.match(yaml('docker run --net backend alpine'), /networks:\n {2}backend:\n {4}external: true/);
  assert.ok(noteKeys('docker run --network container:autre alpine').includes('networkContainer'));
});

test('santé, journalisation et arrêt', () => {
  const out = yaml('docker run --no-healthcheck --log-driver json-file --log-opt max-size=10m --stop-timeout 20 alpine');
  assert.ok(out.includes('      disable: true'), out);
  assert.ok(out.includes('      driver: json-file'), out);
  assert.ok(out.includes('        max-size: 10m'), out);
  assert.ok(out.includes('    stop_grace_period: 20s'), out);
  assert.ok(noteKeys('docker run --health-interval 30s alpine').includes('healthNoCmd'));
  assert.ok(noteKeys('docker run --log-opt oups alpine').includes('badLogOpt'));
});

test('--ulimit devient une table, pas une liste', () => {
  // Émis en liste, compose refuse le fichier : « failed to cast to expected type ».
  const out = yaml('docker run --ulimit nofile=65535:131072 --ulimit nproc=4096 alpine');
  assert.ok(out.includes('    ulimits:\n      nofile:\n        soft: 65535\n        hard: 131072\n'), out);
  assert.ok(out.includes('      nproc: 4096\n'), out);
  assert.ok(noteKeys('docker run --ulimit nofile alpine').includes('badUlimit'));
  assert.equal(parseDockerRun('docker run --ulimit nofile alpine').compose.services.alpine.ulimits, undefined);
});

test('--volumes-from et --link renvoient à un conteneur que compose ignore', () => {
  assert.ok(noteKeys('docker run --volumes-from autre alpine').includes('otherContainer'));
  assert.ok(noteKeys('docker run --link db:db alpine').includes('otherContainer'));
});

/* ------------------------ Options sans équivalent ------------------------ */

test('une option sans équivalent est signalée, jamais tue', () => {
  assert.ok(noteKeys('docker run --rm alpine').includes('opt.rm'));
  assert.ok(noteKeys('docker run -P alpine').includes('opt.publishAll'));
  assert.ok(noteKeys('docker run --gpus all alpine').includes('opt.gpus'));
  assert.ok(noteKeys('docker run --cidfile /tmp/cid alpine').includes('opt.cidfile'));
  assert.ok(noteKeys('docker run --network-alias api alpine').includes('opt.networkAlias'));
  assert.ok(noteKeys('docker run --inexistante 1 alpine').includes('unknownOption'));
  assert.ok(noteKeys('docker run --privileged alpine').includes('privileged'));
  assert.ok(noteKeys('docker run --restart parfois alpine').includes('badRestart'));

  // -d est purement cosmétique : abandonné, mais listé à part.
  assert.deepEqual(parseDockerRun('docker run -d alpine').ignored, ['--detach']);
});

test('chaque note et chaque erreur existe dans les deux catalogues', () => {
  for (const key of NOTE_KEYS) {
    assert.ok(EN[`docker.note.${key}`], `docker.note.${key} absent de l’anglais`);
    assert.ok(FR[`docker.note.${key}`], `docker.note.${key} absent du français`);
  }
  for (const code of ERROR_CODES) {
    assert.ok(EN[`docker.err.${code}`], `docker.err.${code} absent de l’anglais`);
    assert.ok(FR[`docker.err.${code}`], `docker.err.${code} absent du français`);
  }
});

/* ------------------------------ Entrée hostile ---------------------------- */

test('entrée hostile — rien n’est exécuté, rien ne plante', () => {
  // Une substitution de commande reste du texte, et est signalée.
  const sub = parseDockerRun('docker run -e "PWD=$(cat /etc/shadow)" alpine');
  assert.deepEqual(sub.compose.services.alpine.environment, ['PWD=$(cat /etc/shadow)']);
  assert.ok(sub.notes.some((n) => n.key === 'substitution'));

  // Commande tronquée : une option qui attend une valeur et n’en a pas.
  assert.throws(() => parseDockerRun('docker run -p'), (e) => e.code === 'noImage');
  assert.throws(() => parseDockerRun('   '), (e) => e.code === 'empty');
  assert.throws(() => parseDockerRun('docker run -d --rm'), (e) => e.code === 'noImage');

  // Citation déséquilibrée : lue telle quelle, signalée, jamais rejetée.
  const odd = parseDockerRun(`docker run -p 80:80 'alpine`);
  assert.equal(odd.image, 'alpine');
  assert.ok(odd.notes.some((n) => n.key === 'unbalanced'));

  // Le guillemet ouvert avale la suite : l’image manque alors vraiment, et
  // c’est dit plutôt que deviné.
  assert.throws(() => parseDockerRun(`docker run -e 'A=b alpine`), (e) => e.code === 'noImage');

  // Bornes : au-delà, on refuse proprement plutôt que de figer l’onglet.
  assert.throws(() => parseDockerRun(`docker run ${'x'.repeat(LIMITS.input + 1)}`), /trop longue/i);
  assert.throws(() => parseDockerRun(`docker run ${'-d '.repeat(LIMITS.tokens + 2)}`), /trop complexe/i);

  // Un nombre déraisonnable d’entrées est plafonné, pas subi.
  const many = parseDockerRun(`docker run ${'-p 80:80 '.repeat(LIMITS.entries + 10)}alpine`);
  assert.equal(many.compose.services.alpine.ports.length, LIMITS.entries);
  assert.ok(many.notes.some((n) => n.key === 'tooManyEntries'));
});

test('entrée hostile — pas de pollution de prototype', () => {
  const before = Object.prototype.polluted;
  const r = parseDockerRun('docker run --name __proto__ -e __proto__=1 -l constructor=2 --mount type=bind,source=/a,target=/b,__proto__=3 alpine');
  assert.equal(Object.prototype.polluted, before);
  assert.equal({}.__proto__.constructor, Object);
  // Le nom de service reste une chaîne inoffensive, et le YAML la cite.
  assert.equal(r.service, 'proto');
  assert.deepEqual(r.compose.services.proto.environment, ['__proto__=1']);
  assert.equal(Object.getPrototypeOf(r.compose.services), null);

  // Une clé de rang venue d’une image ne s’échappe pas non plus.
  assert.doesNotThrow(() => parseDockerRun('docker run "a\\nb: c"'));
});

/* --------------------------------- YAML ---------------------------------- */

test('yamlScalar — ce qui doit être cité l’est', () => {
  assert.equal(yamlScalar('nginx'), 'nginx');
  assert.equal(yamlScalar('nginx:1.27-alpine'), 'nginx:1.27-alpine');
  assert.equal(yamlScalar(''), "''");
  assert.equal(yamlScalar('yes'), '"yes"');            // sinon lu comme vrai
  assert.equal(yamlScalar('no'), '"no"');
  assert.equal(yamlScalar('null'), '"null"');
  assert.equal(yamlScalar('08'), '"08"');              // sinon la valeur change
  assert.equal(yamlScalar('1.0'), '"1.0"');
  assert.equal(yamlScalar('22:22'), '"22:22"');        // sexagésimal en YAML 1.1
  assert.equal(yamlScalar('clé: valeur'), '"clé: valeur"');
  assert.equal(yamlScalar('a # b'), '"a # b"');
  assert.equal(yamlScalar('fin:'), '"fin:"');
  assert.equal(yamlScalar('avec\nsaut'), '"avec\\nsaut"');
  assert.equal(yamlScalar('- pas une liste'), '"- pas une liste"');
  assert.equal(yamlScalar(true), 'true');
  assert.equal(yamlScalar(1.5), '1.5');
});

test('toYaml — indentation réglable et listes en ligne', () => {
  const node = { a: { b: 'c' }, d: ['e'], f: new Flow(['g', 'h']) };
  assert.equal(toYaml(node), 'a:\n  b: c\nd:\n  - e\nf: ["g", "h"]\n');
  assert.equal(toYaml(node, { indent: 4 }), 'a:\n    b: c\nd:\n    - e\nf: ["g", "h"]\n');
  // Une indentation absurde est ramenée dans les bornes plutôt que refusée.
  assert.equal(toYaml(node, { indent: 0 }), toYaml(node));
  assert.equal(toYaml(node, { indent: 'oui' }), toYaml(node));
  assert.ok(toYaml(node, { indent: 999 }).includes('        b: c'));
});

test('toYaml — la profondeur est bornée, pas explorée sans fin', () => {
  let deep = 'fond';
  for (let i = 0; i < 40; i++) deep = { niveau: deep };
  const out = toYaml(deep);
  assert.ok(out.includes('# …'), out.slice(-80));
  assert.ok(out.split('\n').length < 60);
});

test('le fichier produit se relit comme du YAML plat', () => {
  // Pas d’analyseur YAML dans le dépôt : on vérifie ce qui compte, à savoir
  // que chaque ligne est soit une clé, soit un élément de liste, correctement
  // indentée par pas de deux espaces.
  const out = yaml("docker run --name x -e 'A=b: c' -e 'D=# e' -p 22:22 -l 'l=- f' alpine sh");
  for (const line of out.split('\n').filter(Boolean)) {
    const indent = line.length - line.trimStart().length;
    assert.equal(indent % 2, 0, `indentation impaire : ${line}`);
    assert.match(line.trim(), /^(- |[A-Za-z_"'].*:|.*: .*)/, `ligne inattendue : ${line}`);
  }
  assert.ok(out.includes('      - "A=b: c"'), out);
  assert.ok(out.includes('      - "D=# e"'), out);
  // `- ` au milieu d’un scalaire ne l’ouvre pas : pas de citation inutile.
  assert.ok(out.includes('      - l=- f'), out);
  // En tête, en revanche, il ouvrirait une liste imbriquée.
  assert.equal(yamlScalar('- pas une liste'), '"- pas une liste"');
});
