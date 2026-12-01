/* Durcissement du déploiement public.

   Ces protections ont toutes la même faiblesse : elles ne vivent pas dans le
   code exécuté par les tests, mais dans des fichiers de configuration qu'une
   relecture de diff couvre mal et qu'un « ça marche en local » ne réveille
   jamais. Retirer une directive de CSP, réintroduire un `USER root`, rouvrir
   une méthode HTTP : rien de tout cela ne casse la moindre fonctionnalité.
   D'où ce fichier, qui échoue à leur place.

   Un test rouge ici veut dire qu'une protection a été perdue. C'est le fichier
   de configuration qu'il faut corriger, jamais le test — sauf à documenter
   ici même pourquoi la protection n'a plus lieu d'être. */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = fileURLToPath(new URL('..', import.meta.url));
const read = (p) => readFileSync(join(REPO, p), 'utf8');

const NGINX = read('nginx.conf');
const DOCKERFILE = read('Dockerfile');
const SECURITY = read('SECURITY.md');

/* ------------------------------ CSP ------------------------------ */

/** La CSP est une longue ligne : on la découpe en directives pour pouvoir
    affirmer sur chacune plutôt que sur une sous-chaîne, qui laisserait passer
    `script-src 'self' 'unsafe-inline'` tant que `'self'` y figure. */
function csp() {
  const m = /add_header Content-Security-Policy\s+"([^"]+)"/.exec(NGINX);
  assert.ok(m, 'aucune Content-Security-Policy déclarée');
  const out = new Map();
  for (const part of m[1].split(';')) {
    const [name, ...values] = part.trim().split(/\s+/);
    if (name) out.set(name, values);
  }
  return out;
}

test('CSP — tout est fermé par défaut, puis rouvert directive par directive', () => {
  const d = csp();
  // `default-src 'none'` est ce qui rend l'oubli impossible : une directive
  // non déclarée retombe sur « rien », pas sur « notre origine ».
  assert.deepEqual(d.get('default-src'), ["'none'"]);

  // Chaque type de ressource réellement chargé doit être nommé, sans quoi
  // `default-src 'none'` le bloquerait.
  for (const name of ['script-src', 'style-src', 'img-src', 'font-src',
                      'connect-src', 'media-src', 'worker-src', 'manifest-src']) {
    assert.ok(d.has(name), `directive ${name} manquante`);
  }
});

test('CSP — aucune dérogation qui rouvrirait l’injection', () => {
  const d = csp();
  for (const [name, values] of d) {
    for (const v of values) {
      assert.notEqual(v, "'unsafe-inline'", `${name} ne doit pas autoriser l'inline`);
      assert.notEqual(v, "'unsafe-eval'", `${name} ne doit pas autoriser eval`);
      assert.notEqual(v, "'unsafe-hashes'", `${name} ne doit pas autoriser 'unsafe-hashes'`);
      assert.notEqual(v, '*', `${name} ne doit pas être un joker`);
      // Aucune origine tierce : l'application ne contacte personne. Une URL
      // apparaissant ici signalerait une dépendance externe réintroduite.
      assert.doesNotMatch(v, /^https?:/, `${name} ne doit citer aucune origine externe : ${v}`);
    }
  }
});

test('CSP — script-src reste le strict nécessaire de ffmpeg.wasm', () => {
  const d = csp();
  // 'wasm-unsafe-eval' est indispensable à la découpe vidéo. `blob:`, lui, ne
  // l'est pas : les workers ffmpeg sont chargés depuis de vraies URL de notre
  // origine (vendor/ffmpeg/worker.js, vendor/core-mt/ffmpeg-core.worker.js).
  // Un `blob:` ici transformerait une injection en exécution de script.
  assert.deepEqual(d.get('script-src'), ["'self'", "'wasm-unsafe-eval'"]);
});

test('CSP — les vecteurs de détournement sont explicitement clos', () => {
  const d = csp();
  for (const name of ['object-src', 'frame-src']) {
    assert.deepEqual(d.get(name), ["'none'"], `${name} doit être 'none'`);
  }
  // `base-uri` : sans lui, un <base> injecté détourne toutes les URL relatives.
  assert.deepEqual(d.get('base-uri'), ["'none'"]);
  // `form-action` : l'application n'a aucun formulaire à soumettre.
  assert.deepEqual(d.get('form-action'), ["'none'"]);
  // `frame-ancestors` : la seule protection anti-cadrage qui fasse foi.
  assert.deepEqual(d.get('frame-ancestors'), ["'none'"]);
});

test('CSP — les Trusted Types verrouillent le puits HTML', () => {
  const d = csp();
  assert.deepEqual(d.get('require-trusted-types-for'), ["'script'"]);
  // La liste close des politiques : toute autre lèvera une exception.
  // - `sak-icons` : le seul puits HTML (icons.js).
  // - `sak-scripts` : les puits d'URL de script du dépôt (worker de regex,
  //   enregistrement du service worker).
  // - `default` : le seul recours pour ffmpeg.wasm, qui construit ses propres
  //   workers et dont aucun appel n'est réécrivable ; elle n'accepte que nos
  //   propres points d'entrée et les scripts de `/vendor/`, et ne définit ni
  //   `createHTML` ni `createScript` : le puits HTML reste verrouillé.
  assert.deepEqual(d.get('trusted-types'), ['sak-icons', 'sak-scripts', 'default'],
    'la liste des politiques doit rester close et justifiée');
});

/* -------------------------- En-têtes de réponse -------------------------- */

test('en-têtes — le jeu complet est posé, et toujours (`always`)', () => {
  const attendus = {
    'X-Content-Type-Options': /nosniff/,
    'X-Frame-Options': /DENY/,
    'X-Permitted-Cross-Domain-Policies': /none/,
    'Referrer-Policy': /no-referrer/,
    'Cross-Origin-Opener-Policy': /same-origin/,
    'Cross-Origin-Embedder-Policy': /require-corp/,
    'Cross-Origin-Resource-Policy': /same-origin/,
    'Origin-Agent-Cluster': /\?1/,
    'Strict-Transport-Security': /max-age=31536000.*includeSubDomains/,
    // La capture photo a besoin de `getUserMedia`, que
    // `camera=()` refusait à l'origine elle-même. Le test de
    // microphone en a besoin de même, avec `microphone=()`. La protection
    // n'est pas levée, elle est réduite à `self` — aucun tiers ne peut en
    // hériter, faute d'iframe (`frame-src 'none'`), et l'utilisateur garde le
    // dernier mot par l'invite du navigateur. Chaque outil ne demande que ce
    // qu'il utilise : la photo `audio: false`, le micro `video: false`.
    'Permissions-Policy': /camera=\(self\).*microphone=\(self\)/,
  };
  for (const [name, valeur] of Object.entries(attendus)) {
    const m = new RegExp(`add_header ${name} "([^"]*)"\\s+always;`).exec(NGINX);
    // Sans `always`, l'en-tête disparaît des réponses d'erreur — c'est-à-dire
    // précisément celles qu'on cherche à ne pas laisser cadrer ou renifler.
    assert.ok(m, `en-tête ${name} absent, ou déclaré sans "always"`);
    assert.match(m[1], valeur, `valeur inattendue pour ${name}`);
  }
});

test('Permissions-Policy — la caméra et le micro sont les seules capacités rouvertes', () => {
  const m = /add_header Permissions-Policy "([^"]*)"\s+always;/.exec(NGINX);
  assert.ok(m, 'en-tête Permissions-Policy absent');
  const ouvertes = [...m[1].matchAll(/([a-z-]+)=\(([^)]*)\)/g)]
    .filter(([, , liste]) => liste.trim() !== '')
    .map(([, nom, liste]) => `${nom}=(${liste})`);
  // Une capacité rouverte se justifie une par une : la caméra pour la capture
  // photo, le micro pour le test de microphone. La capture
  // d'écran n'a aucune raison de figurer ici — rien dans l'application ne
  // filme un écran — et le reste non plus.
  assert.deepEqual(ouvertes, ['camera=(self)', 'microphone=(self)']);
});

test('en-têtes — aucun `add_header` dans un `location`, qui les annulerait tous', () => {
  // Piège nginx : un seul `add_header` dans un bloc `location` remplace toute
  // la liste héritée du serveur. Les blocs `location` n'utilisent donc que
  // `expires`, `default_type` et `try_files`.
  // Les commentaires sont retirés d'abord : ils *parlent* d'add_header, sans
  // en poser aucun.
  const sansCommentaires = NGINX.split('\n').filter((l) => !l.trim().startsWith('#')).join('\n');
  const corpsServeur = sansCommentaires.slice(sansCommentaires.indexOf('server {'));
  const locations = corpsServeur.split(/\n    location /).slice(1);
  assert.ok(locations.length >= 5, 'blocs location introuvables : test à revoir');
  for (const bloc of locations) {
    const nom = bloc.split('\n')[0].trim();
    assert.doesNotMatch(bloc, /add_header/,
      `le bloc « location ${nom} » pose un add_header : il perdrait tous les autres`);
  }
});

/* --------------------------- Surface du serveur --------------------------- */

test('serveur — seules les méthodes de lecture passent', () => {
  assert.match(NGINX, /if \(\$request_method !~ \^\(GET\|HEAD\)\$\) \{ return 405; \}/,
    'toute méthode autre que GET/HEAD doit être refusée');
});

test('serveur — la surface d’abus est bornée', () => {
  assert.match(NGINX, /server_tokens off;/, 'la version de nginx ne doit pas être annoncée');
  assert.match(NGINX, /autoindex off;/, 'aucun listing de répertoire');
  assert.match(NGINX, /absolute_redirect off;/, 'une redirection absolue viserait http://…:8080, le port interne');
  assert.match(NGINX, /client_max_body_size\s+1k;/, 'aucun corps de requête n’est attendu');
  assert.match(NGINX, /client_body_timeout\s+10s;/, 'une lecture lente ne doit pas immobiliser un worker');
  assert.match(NGINX, /client_header_timeout\s+10s;/);
  assert.match(NGINX, /limit_req_zone\s+\$binary_remote_addr/, 'plafond de débit attendu');
  assert.match(NGINX, /limit_conn_zone\s+\$binary_remote_addr/, 'plafond de connexions attendu');
  assert.match(NGINX, /location ~ \/\\\.\s*\{[^}]*return 404;/, 'les fichiers cachés doivent répondre 404');
});

test('serveur — X-Forwarded-For n’est cru que depuis une plage privée', () => {
  // Sans `set_real_ip_from`, n'importe qui pourrait forger son adresse et
  // contourner les plafonds. Sans `real_ip` du tout, toutes les requêtes
  // tomberaient dans le seau de la passerelle et se limiteraient entre elles.
  assert.match(NGINX, /real_ip_header X-Forwarded-For;/);
  const sources = [...NGINX.matchAll(/set_real_ip_from\s+([^\s;]+);/g)].map((m) => m[1]);
  assert.ok(sources.length > 0, 'aucune source de confiance déclarée');
  const PRIVEES = ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', 'fc00::/7'];
  for (const s of sources) {
    assert.ok(PRIVEES.includes(s), `plage non privée déclarée de confiance : ${s}`);
  }
});

test('serveur — la racine en lecture seule tient : rien n’est écrit hors de /tmp', () => {
  // nginx crée ses répertoires temporaires au démarrage. Laissés par défaut,
  // ils tombent sous /var/cache/nginx et le conteneur refuse de démarrer dès
  // que la racine est montée en lecture seule.
  const chemins = [...NGINX.matchAll(/^\s*\w+_temp_path\s+(\S+);/gm)].map((m) => m[1]);
  assert.ok(chemins.length >= 5, `cinq répertoires temporaires attendus, vu ${chemins.length}`);
  for (const c of chemins) {
    assert.match(c, /^\/tmp\//, `chemin temporaire hors de /tmp : ${c}`);
  }
  assert.match(DOCKERFILE, /pid \/tmp\/nginx\.pid;/, 'le fichier pid doit vivre sous /tmp');
});

/* -------------------------------- Image -------------------------------- */

test('image — les bases sont épinglées par empreinte, pas par tag', () => {
  const froms = [...DOCKERFILE.matchAll(/^FROM\s+(\S+)/gm)].map((m) => m[1]);
  assert.ok(froms.length >= 2, 'les deux étages attendus sont introuvables');
  for (const image of froms) {
    // Un tag est mutable : il laisse un registre compromis servir autre chose
    // sous le même nom. Une empreinte, non.
    assert.match(image, /@sha256:[0-9a-f]{64}$/,
      `image de base non épinglée par empreinte : ${image}`);
  }
});

test('image — elle tourne sans privilège, et n’en réclame aucun', () => {
  // C'est ce qui permet au déploiement de jeter *toutes* les capabilities au
  // lieu d'en réaccorder quatre (CHOWN/SETUID/SETGID/DAC_OVERRIDE).
  assert.match(DOCKERFILE, /^USER nginx$/m, 'le conteneur doit tourner en `nginx`');
  const users = [...DOCKERFILE.matchAll(/^USER\s+(\S+)/gm)].map((m) => m[1]);
  assert.ok(!users.includes('root') && !users.includes('0'),
    'aucun `USER root` ne doit subsister');

  // Le dernier USER est celui qui compte.
  assert.equal(users[users.length - 1], 'nginx');

  assert.match(DOCKERFILE, /EXPOSE 8080/, 'un port non privilégié, pour ne pas avoir besoin de NET_BIND_SERVICE');
  assert.match(DOCKERFILE, /perm \/6000/, 'les binaires setuid/setgid doivent être désarmés');
  assert.match(DOCKERFILE, /rm -rf \/docker-entrypoint\.d \/docker-entrypoint\.sh/,
    'l’entrypoint officiel n’existe que pour les tâches de root');
});

test('image — la vendorisation n’exécute pas de code d’installation', () => {
  /* L'instruction tient sur plusieurs lignes, chacune terminée par une barre
     oblique inverse. Le motif doit donc consommer les continuations : sans le
     `\\\n` *avant* le reste de la ligne, `[^\n]*` avale la barre oblique et la
     capture s'arrête à la première ligne, où il n'y a aucune dépendance. La
     boucle sur les versions tournait alors à vide. */
  const m = /RUN bun add ((?:[^\n]*\\\n)*[^\n]*)/.exec(DOCKERFILE);
  assert.ok(m, 'étage de vendorisation introuvable');
  assert.match(m[1], /--ignore-scripts/,
    'un paquet compromis ne doit pas exécuter de code dans le constructeur');
  // Versions exactes, jamais de plage : `^0.12.10` laisserait entrer une
  // version publiée après la relecture. La règle vaut pour *toutes* les
  // dépendances vendorisées, pas seulement celles de ffmpeg : un paquet ajouté
  // plus tard ne doit pas échapper au contrôle par le simple fait d'être neuf.
  const deps = m[1].replace(/\\\n/g, ' ').trim().split(/\s+/).filter((x) => !x.startsWith('--'));
  assert.ok(deps.length >= 6, `dépendances vendorisées introuvables : ${deps.join(' ')}`);
  for (const dep of deps) {
    assert.match(dep, /^(@[\w.-]+\/)?[\w.-]+@\d+\.\d+\.\d+$/, `version non exacte : ${dep}`);
  }
  // pdf.js et pdf-lib sont ce dont dépend « Signer un PDF » : sans elles dans
  // l'image, l'outil n'a pas de moteur.
  assert.ok(deps.some((d) => d.startsWith('pdfjs-dist@')), 'pdfjs-dist doit être vendorisée');
  assert.ok(deps.some((d) => d.startsWith('pdf-lib@')), 'pdf-lib doit être vendorisée');
});

test('image — les modules vendorisés sont servis sous une extension que nginx connaît', () => {
  // Piège silencieux : nginx ne connaît pas `.mjs`, le sert en `text/plain`,
  // et `nosniff` fait refuser le module par le navigateur. Rien ne casse à la
  // construction, tout casse à l'exécution, et seulement en production.
  const cibles = [...DOCKERFILE.matchAll(/^COPY[^\n]*\s(\/usr\/share\/nginx\/html\/vendor\/\S+)$/gm)]
    .map((m) => m[1]);
  assert.ok(cibles.length >= 4, 'copies de vendorisation introuvables');
  for (const cible of cibles) {
    assert.ok(!cible.endsWith('.mjs'), `module servi en .mjs : ${cible}`);
  }
});

test('image — les fichiers servis ne sont pas inscriptibles par nginx', () => {
  // Un COPY --chown=nginx laisserait un worker compromis réécrire le site
  // qu'il sert. Les fichiers doivent rester à root, en lecture seule.
  for (const ligne of DOCKERFILE.split('\n').filter((l) => l.startsWith('COPY'))) {
    assert.doesNotMatch(ligne, /--chown/, `COPY --chown rendrait le site inscriptible : ${ligne}`);
  }
});

/* ----------------------------- Code client ----------------------------- */

/** Tous les fichiers JavaScript de l'application, hors dépendances vendorisées
    (elles ne sont pas de notre plume, et la CSP est ce qui les encadre). */
function sourcesClient(dir = 'public/js', out = []) {
  for (const nom of readdirSync(join(REPO, dir))) {
    const rel = `${dir}/${nom}`;
    if (statSync(join(REPO, rel)).isDirectory()) sourcesClient(rel, out);
    else if (extname(nom) === '.js') out.push(rel);
  }
  return out;
}

test('client — un seul puits HTML, et il passe par les Trusted Types', () => {
  const PUITS = /\.(innerHTML|outerHTML)\s*=|insertAdjacentHTML\(|document\.write\(/;
  const trouves = [];
  for (const fichier of sourcesClient()) {
    read(fichier).split('\n').forEach((ligne, i) => {
      if (ligne.trim().startsWith('*') || ligne.trim().startsWith('//')) return; // commentaires
      if (PUITS.test(ligne)) trouves.push({ fichier, ligne: i + 1, texte: ligne.trim() });
    });
  }
  assert.equal(trouves.length, 1,
    `un seul puits HTML est admis, vu :\n${trouves.map((t) => `${t.fichier}:${t.ligne} → ${t.texte}`).join('\n')}`);

  const [seul] = trouves;
  assert.equal(seul.fichier, 'public/js/ui.js');
  // Il doit recevoir un TrustedHTML, pas une chaîne : sinon la CSP le bloque
  // dans les navigateurs qui appliquent les Trusted Types.
  assert.match(seul.texte, /iconHTML\(/,
    'le puits doit passer par iconHTML(), la politique Trusted Types');
});

test('client — la politique Trusted Types porte le nom déclaré dans la CSP', () => {
  const icons = read('public/js/icons.js');
  assert.match(icons, /createPolicy\('sak-icons'/,
    'le nom de la politique doit correspondre à la directive `trusted-types`');
  // Sans repli, Firefox, Safari et les tests Node casseraient : ils n'exposent
  // pas `trustedTypes`, et la politique y est donc inutile autant qu'absente.
  assert.match(icons, /globalThis\.trustedTypes\?\./,
    'un navigateur sans Trusted Types doit continuer de fonctionner');
});

test('client — aucune exécution de code construit à la volée', () => {
  const DANGERS = /\beval\s*\(|new Function\s*\(|setTimeout\s*\(\s*['"`]|setInterval\s*\(\s*['"`]/;
  const trouves = [];
  for (const fichier of sourcesClient()) {
    read(fichier).split('\n').forEach((ligne, i) => {
      if (DANGERS.test(ligne)) trouves.push(`${fichier}:${i + 1} → ${ligne.trim()}`);
    });
  }
  assert.deepEqual(trouves, [], `exécution dynamique à retirer :\n${trouves.join('\n')}`);
});

test('client — aucun attribut `style` en ligne, que la CSP ignorerait', () => {
  // `style-src` ne comporte pas 'unsafe-inline' : un attribut `style` écrit
  // dans le HTML est simplement ignoré, et la mise en forme est perdue sans
  // que rien ne le signale. (Passer par l'objet `style` en JavaScript, lui,
  // n'est pas soumis à la CSP.)
  const html = read('public/index.html');
  const trouves = [...html.matchAll(/<[^>]+\sstyle=/g)].map((m) => m[0]);
  assert.deepEqual(trouves, [], `attributs style à déplacer vers une feuille : ${trouves.join(', ')}`);
});

/* ------------------------------ Documentation ------------------------------ */

test('SECURITY.md — le contrat attendu de l’orchestrateur est écrit noir sur blanc', () => {
  // Ces réglages vivent hors du dépôt : s'ils ne sont écrits nulle part ici,
  // rien ne rappellera de les poser sur un nouveau déploiement.
  for (const clause of [
    'automountServiceAccountToken: false', // la porte la plus courte vers le cluster
    'runAsNonRoot: true',
    'readOnlyRootFilesystem: true',
    'allowPrivilegeEscalation: false',
    'drop: ["ALL"]',
    'RuntimeDefault',
  ]) {
    assert.ok(SECURITY.includes(clause), `clause absente de SECURITY.md : ${clause}`);
  }
  assert.match(SECURITY, /politique réseau qui refuse toute sortie/i,
    'la fermeture du réseau sortant doit être exigée : c’est ce qui rend une exécution de code stérile');
});
