/* Adresses MAC : lecture, écriture, tirage, et la base OUI embarquée.

   Ce que ces tests tiennent, au-delà du bon fonctionnement :
   - le tirage vient de `crypto.getRandomValues`, jamais de `Math.random` ;
   - la base des préfixes n'est pas importée tant que personne ne cherche un
     fabricant — c'est 740 ko, et l'outil doit s'ouvrir sans les payer ;
   - le relecteur de la base borne ce qu'il lit et ne construit rien par clé
     sur un objet : une ligne `__proto__` ne touche pas `Object.prototype`. */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import {
  FORMATS, FORMAT_IDS, MAX_COUNT, MAX_INPUT, applyBits, cryptoBytes, formatMac, hexDigits,
  macFlags, normalizeFormat, parseMac, parsePrefix, prefixRange, randomMac, randomMacs,
} from '../public/js/lib/mac.js';
import {
  OUI_META, PREFIX_NIBBLES, TYPE_BY_NIBBLES, base64ToBytes, cachedOui, gunzip, loadOui,
  lookupOui, parseOuiDb, searchVendors,
} from '../public/js/lib/oui.js';
import { setLang } from '../public/js/i18n.js';
import { TOOLS } from '../public/js/registry.js';

const REPO = fileURLToPath(new URL('..', import.meta.url));
const read = (p) => readFileSync(new URL(p, new URL('..', import.meta.url)), 'utf8');
const hex = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');

setLang('fr');

/* ------------------------------- Lecture ------------------------------- */

test('lecture — les quatre ponctuations donnent les mêmes six octets', () => {
  const attendu = '001a2b3c4d5e';
  for (const saisie of ['00:1A:2B:3C:4D:5E', '00-1a-2b-3c-4d-5e', '001a.2b3c.4d5e',
    '001A2B3C4D5E', ' 00:1a-2B.3c 4d5e ']) {
    assert.equal(hex(parseMac(saisie)), attendu, `échec sur « ${saisie} »`);
  }
});

test('lecture — ce qui n’est pas une adresse est refusé, pas deviné', () => {
  assert.throws(() => parseMac(''), /Saisis/);
  assert.throws(() => parseMac('   '), /Saisis/);
  assert.throws(() => parseMac('00:1A:2B:3C:4D'), /12 chiffres/);
  assert.throws(() => parseMac('00:1A:2B:3C:4D:5E:6F'), /12 chiffres/);
  assert.throws(() => parseMac('00:1A:2B:3C:4D:XY'), /hexadécimaux/);
  assert.throws(() => parseMac('00/1A/2B/3C/4D/5E'), /hexadécimaux/);
  // Le point-virgule ressemble aux deux-points sans en être : refusé.
  assert.throws(() => parseMac('00;1A;2B;3C;4D;5E'), /hexadécimaux/);
});

test('lecture — l’entrée est bornée avant d’être lue', () => {
  const enorme = 'AA:'.repeat(4_000_000);           // 12 Mo
  assert.ok(enorme.length > 10_000_000);
  const t0 = Date.now();
  assert.throws(() => parseMac(enorme), /trop longue/i);
  assert.throws(() => hexDigits('0'.repeat(MAX_INPUT + 1)), /trop longue/i);
  // Le refus se prononce sur la longueur, sans balayer les douze mégaoctets.
  assert.ok(Date.now() - t0 < 500, 'le refus doit être immédiat');
  assert.equal(hexDigits('0'.repeat(MAX_INPUT)).length, MAX_INPUT);
});

test('préfixe — de six à douze chiffres, bornes comprises', () => {
  assert.equal(parsePrefix('b8:27:eb'), 'B827EB');
  assert.equal(parsePrefix('8C1F64AFA'), '8C1F64AFA');
  assert.equal(parsePrefix('00:1A:2B:3C:4D:5E'), '001A2B3C4D5E');
  assert.throws(() => parsePrefix('B827E'), /au moins 6/);
  assert.throws(() => parsePrefix('001A2B3C4D5E6F'), /au plus 12/);
});

/* ------------------------------- Écriture ------------------------------- */

test('écriture — les quatre formats et la casse', () => {
  const b = parseMac('001A2B3C4D5E');
  assert.equal(formatMac(b, 'colon'), '00:1a:2b:3c:4d:5e');
  assert.equal(formatMac(b, 'hyphen', true), '00-1A-2B-3C-4D-5E');
  assert.equal(formatMac(b, 'dot'), '001a.2b3c.4d5e');
  assert.equal(formatMac(b, 'bare', true), '001A2B3C4D5E');
  // Un format inconnu retombe sur les deux-points plutôt que d'inventer un
  // séparateur venu de l'entrée.
  assert.equal(normalizeFormat('../evil'), 'colon');
  assert.equal(formatMac(b, '../evil'), '00:1a:2b:3c:4d:5e');
  assert.deepEqual(FORMAT_IDS, Object.keys(FORMATS));
});

test('écriture — l’aller-retour est stable pour les quatre formats', () => {
  const b = parseMac('8c1f64afa000');
  for (const id of FORMAT_IDS) assert.equal(hex(parseMac(formatMac(b, id))), '8c1f64afa000');
});

/* ------------------------------- Les bits ------------------------------- */

test('bits — le sens du premier octet', () => {
  const flags = (s) => macFlags(parseMac(s));
  assert.deepEqual(
    (({ local, multicast, scope, kind }) => ({ local, multicast, scope, kind }))(flags('00:1A:2B:3C:4D:5E')),
    { local: false, multicast: false, scope: 'universal', kind: 'unicast' });
  // 0x02 : localement administrée.
  assert.equal(flags('02:00:00:00:00:01').scope, 'local');
  assert.equal(flags('02:00:00:00:00:01').identifiable, false);
  // 0x01 : multicast (ici le préfixe IPv4 multicast 01:00:5E).
  assert.equal(flags('01:00:5E:00:00:FB').kind, 'multicast');
  // 0x03 : les deux à la fois.
  assert.equal(flags('03:00:00:00:00:01').scope, 'local');
  assert.equal(flags('03:00:00:00:00:01').kind, 'multicast');
  assert.equal(flags('FF:FF:FF:FF:FF:FF').broadcast, true);
  assert.equal(flags('FF:FF:FF:FF:FF:FE').broadcast, false);
});

test('bits — la pose est explicite, et ne modifie pas l’entrée', () => {
  const source = parseMac('00:1A:2B:3C:4D:5E');
  assert.equal(hex(applyBits(source, { local: 'set' })), '021a2b3c4d5e');
  assert.equal(hex(applyBits(source, { cast: 'multicast' })), '011a2b3c4d5e');
  assert.equal(hex(applyBits(source, { local: 'set', cast: 'multicast' })), '031a2b3c4d5e');
  assert.equal(hex(applyBits(parseMac('03:00:00:00:00:00'), { local: 'clear', cast: 'unicast' })), '000000000000');
  assert.equal(hex(applyBits(parseMac('03:00:00:00:00:00'), {})), '030000000000');
  assert.equal(hex(applyBits(parseMac('03:00:00:00:00:00'), { local: 'keep', cast: 'keep' })), '030000000000');
  assert.equal(hex(source), '001a2b3c4d5e', 'l’entrée doit rester intacte');
});

/* ------------------------------- Tirage ------------------------------- */

/** Un « aléa » prévisible : ces tests parlent du câblage, pas du hasard. */
const fixed = (byte) => (n) => new Uint8Array(n).fill(byte);

test('tirage — le préfixe est posé, le reste est tiré', () => {
  assert.equal(hex(randomMac({ prefix: 'B8:27:EB', local: 'keep', cast: 'keep' }, fixed(0xaa))), 'b827ebaaaaaa');
  // Un nombre impair de chiffres (MA-M, MA-S) ne recouvre que le quartet haut
  // du dernier octet : le quartet bas reste tiré.
  assert.equal(hex(randomMac({ prefix: 'C85CE27', local: 'keep', cast: 'keep' }, fixed(0xaa))), 'c85ce27aaaaa');
  assert.equal(hex(randomMac({ prefix: '8C1F64AFA', local: 'keep', cast: 'keep' }, fixed(0x0f))), '8c1f64afaf0f');
  assert.equal(hex(randomMac({ local: 'keep', cast: 'keep' }, fixed(0x11))), '111111111111');
  // Une adresse complète comme préfixe : rien n'est tiré du tout.
  assert.equal(hex(randomMac({ prefix: '001A2B3C4D5E', local: 'keep', cast: 'keep' }, fixed(0xff))), '001a2b3c4d5e');
});

test('tirage — les bits demandés priment sur le préfixe', () => {
  // Le défaut de l'outil : locale et unicast, ce qui écrase le premier octet.
  assert.equal(hex(randomMac({ prefix: 'B827EB', local: 'set', cast: 'unicast' }, fixed(0))), 'ba27eb000000');
  assert.equal(hex(randomMac({ prefix: 'FFFFFF', local: 'clear', cast: 'unicast' }, fixed(0))), 'fcffff000000');
  assert.equal(macFlags(randomMac({ local: 'set', cast: 'multicast' }, fixed(0))).scope, 'local');
});

test('tirage — un préfixe illisible refuse, il ne tire pas au hasard', () => {
  assert.throws(() => randomMac({ prefix: 'zz:zz:zz' }, fixed(1)), /hexadécimaux/);
  assert.throws(() => randomMac({ prefix: 'AB' }, fixed(1)), /au moins 6/);
});

test('tirage groupé — le compte est borné des deux côtés', () => {
  assert.equal(randomMacs(5, {}, fixed(2)).length, 5);
  assert.equal(randomMacs(0, {}, fixed(2)).length, 1);
  assert.equal(randomMacs(-40, {}, fixed(2)).length, 1);
  assert.equal(randomMacs(NaN, {}, fixed(2)).length, 1);
  assert.equal(randomMacs(1e9, {}, fixed(2)).length, MAX_COUNT);
  assert.equal(randomMacs(7.9, {}, fixed(2)).length, 7);
});

test('tirage — l’aléa vient de la plateforme, jamais de Math.random', () => {
  // L'appel, pas la mention : le commentaire de tête dit précisément qu'on ne
  // s'en sert pas.
  const source = read('public/js/lib/mac.js');
  assert.doesNotMatch(source, /Math\.random\s*\(/);
  assert.match(source, /crypto\.getRandomValues/);
  assert.doesNotMatch(read('public/js/tools/mac.js'), /Math\.random\s*\(/);

  // Le tirage par défaut passe bien par `crypto.getRandomValues` : on le
  // constate en le remplaçant le temps du test.
  const vrai = crypto.getRandomValues;
  let appels = 0;
  crypto.getRandomValues = function (buf) { appels++; return vrai.call(crypto, buf); };
  try {
    const tirages = new Set(randomMacs(24, { local: 'set', cast: 'unicast' }).map((b) => hex(b)));
    assert.ok(appels >= 24, `getRandomValues attendu, ${appels} appel(s)`);
    assert.ok(tirages.size >= 23, 'deux tirages identiques : ce n’est plus un tirage');
    for (const t of tirages) assert.equal(parseInt(t.slice(0, 2), 16) & 0x03, 0x02);
  } finally { crypto.getRandomValues = vrai; }
  assert.equal(cryptoBytes(6).length, 6);
});

test('bloc — les bornes d’un préfixe', () => {
  const { first, last, bits } = prefixRange('B827EB');
  assert.equal(hex(first), 'b827eb000000');
  assert.equal(hex(last), 'b827ebffffff');
  assert.equal(bits, 24);
  assert.equal(prefixRange('8C1F64AFA').bits, 36);
  assert.equal(hex(prefixRange('8C1F64AFA').last), '8c1f64afafff');
});

/* ------------------------------ La base OUI ------------------------------ */

const DB_EXEMPLE = [
  '001A2B|Ayecom Technology',
  'B827EB|Raspberry Pi Foundation',
  '70B3D5|IEEE Registration Authority',
  '70B3D5F|Petite Fabrique SARL',
  '70B3D5FED|Plus Petite Encore',
].join('\n');

test('base — le format compact se relit, les lignes illisibles sont ignorées', () => {
  const db = parseOuiDb(`${DB_EXEMPLE}\nligne sans separateur\nZZZZZZ|hexadécimal invalide\n001A2C|\n\n`);
  assert.equal(db.entries, 5);
  assert.equal(db.skipped, 3);
  assert.equal(db.truncated, false);
  assert.deepEqual([...db.tables.keys()], PREFIX_NIBBLES);
  assert.equal(db.tables.get(6).get('B827EB'), 'Raspberry Pi Foundation');
  assert.deepEqual(TYPE_BY_NIBBLES, { 6: 'MA-L', 7: 'MA-M', 9: 'MA-S' });
});

test('base — entrée hostile : ni pollution de prototype, ni ligne sans fin', () => {
  const hostile = [
    '__proto__|pollué',
    'constructor|pollué',
    'prototype|pollué',
    // Une clé hexadécimale valide dont le nom essaie de sortir du cadre.
    `AAAAAA|${'A'.repeat(5000)}`,
    'BBBBBB|<img src=x onerror=alert(1)>',
    DB_EXEMPLE,
  ].join('\n');
  const db = parseOuiDb(hostile);

  assert.equal({}.pollué, undefined);
  assert.equal(Object.prototype.pollué, undefined);
  assert.equal(({}).constructor, Object, 'constructor doit rester intact');
  // Les tables sont des `Map` : rien n'est jamais posé par clé sur un objet.
  for (const table of db.tables.values()) assert.ok(table instanceof Map);
  assert.equal(db.tables.get(6).get('__PROTO__'), undefined);
  // La ligne de 5 000 caractères dépasse la borne : comptée, ignorée.
  assert.equal(db.tables.get(6).get('AAAAAA'), undefined);
  // Le nom qui ressemble à du HTML est une donnée comme une autre : il est
  // gardé tel quel, et l'interface l'écrit avec `textContent`.
  assert.equal(db.tables.get(6).get('BBBBBB'), '<img src=x onerror=alert(1)>');
  assert.doesNotMatch(read('public/js/tools/mac.js'), /innerHTML|insertAdjacentHTML|outerHTML/);
});

test('base — la relecture est bornée en nombre de lignes', () => {
  const db = parseOuiDb('AAAAAA|x\n'.repeat(3));
  assert.equal(db.entries, 1, 'la même clé trois fois reste une entrée');
  assert.equal(parseOuiDb('').entries, 0);
  assert.equal(parseOuiDb(null).entries, 0);
  assert.equal(parseOuiDb(undefined).skipped, 0);
});

test('recherche — le bloc le plus fin l’emporte sur le plus large', () => {
  const db = parseOuiDb(DB_EXEMPLE);
  assert.deepEqual(lookupOui(db, '001A2B3C4D5E'), {
    prefix: '001A2B', name: 'Ayecom Technology', type: 'MA-L', bits: 24, authority: false,
  });
  // 70B3D5 est un MA-L de l'autorité, découpé en MA-M puis MA-S : la réponse
  // doit descendre au plus fin bloc qui contienne l'adresse.
  assert.equal(lookupOui(db, '70B3D5FED123').type, 'MA-S');
  assert.equal(lookupOui(db, '70B3D5FEE123').type, 'MA-M');
  assert.equal(lookupOui(db, '70B3D5A00000').type, 'MA-L');
  assert.equal(lookupOui(db, '70B3D5A00000').authority, true, 'un bloc au nom de l’autorité se signale');
  assert.equal(lookupOui(db, '70B3D5FED123').authority, false);
  // Un préfixe seul, sans la fin de l'adresse, répond ce qu'il peut.
  assert.equal(lookupOui(db, '70B3D5').type, 'MA-L');
  assert.equal(lookupOui(db, '70B3D5F').type, 'MA-M');
});

test('recherche — ce qui n’est pas un préfixe ne cherche rien', () => {
  const db = parseOuiDb(DB_EXEMPLE);
  for (const mauvais of ['', 'ZZ', '001A2', '00:1a:2b', '__proto__', null, undefined, 'AAAAAA '])
    assert.equal(lookupOui(db, mauvais), null, `« ${mauvais} » ne doit rien trouver`);
  assert.equal(lookupOui(null, '001A2B'), null);
  assert.equal(lookupOui(db, 'FFFFFF000000'), null);
});

test('fabricants — la recherche par nom est bornée et privilégie le début', () => {
  const db = parseOuiDb(DB_EXEMPLE);
  assert.deepEqual(searchVendors(db, 'raspberry').map((h) => h.prefix), ['B827EB']);
  assert.equal(searchVendors(db, 'pi')[0].name, 'Raspberry Pi Foundation');
  assert.equal(searchVendors(db, 'RASPBERRY').length, 1, 'la casse ne doit pas compter');
  assert.deepEqual(searchVendors(db, 'a'), [], 'moins de deux caractères : aucune réponse');
  assert.deepEqual(searchVendors(db, ''), []);
  assert.deepEqual(searchVendors(null, 'raspberry'), []);
  assert.ok(searchVendors(db, 'e', 999).length <= 50);
  assert.equal(searchVendors(db, 'petite', 1).length, 1, 'la limite demandée est tenue');
  // Une entrée qui commence par la requête passe devant une qui la contient.
  assert.equal(searchVendors(db, 'petite')[0].name, 'Petite Fabrique SARL');
});

/* -------------------------- La base réellement embarquée -------------------------- */

test('base embarquée — métadonnée complète, lisible sans rien décompresser', () => {
  assert.match(OUI_META.version, /^\d{4}-\d{2}-\d{2}$/, 'une date de version est attendue');
  assert.match(OUI_META.source, /IEEE/);
  assert.ok(OUI_META.license.length > 10, 'une licence doit être écrite');
  assert.ok(OUI_META.entries > 40000, `base étonnamment courte : ${OUI_META.entries}`);
  for (const type of ['MA-L', 'MA-M', 'MA-S']) assert.ok(OUI_META.counts[type] > 1000, `${type} vide`);
  assert.equal(OUI_META.entries, Object.values(OUI_META.counts).reduce((a, b) => a + b, 0));
});

test('base embarquée — elle se décompresse et répond juste', async () => {
  assert.equal(cachedOui(), null, 'rien ne doit être chargé avant qu’on le demande');
  const db = await loadOui();
  assert.equal(db.entries, OUI_META.entries, 'le compte annoncé et le compte relu doivent coïncider');
  assert.equal(db.skipped, 0, 'aucune ligne illisible dans notre propre base');
  assert.equal(db.truncated, false);
  assert.equal(cachedOui(), db, 'la base reste en mémoire');
  assert.equal(await loadOui(), db, 'un second appel ne recharge rien');

  // Trois préfixes, un par registre, vérifiés sur les registres publics.
  assert.match(lookupOui(db, '000C29ABCDEF').name, /VMware/i);
  assert.equal(lookupOui(db, '000C29ABCDEF').type, 'MA-L');
  assert.equal(lookupOui(db, 'C85CE27ABCDE').type, 'MA-M');
  assert.equal(lookupOui(db, '8C1F64AFA123').type, 'MA-S');
  assert.ok(searchVendors(db, 'raspberry').length > 0);

  // Une adresse localement administrée n'a rien à trouver, et c'est l'outil
  // qui le dit : la base, elle, ne connaît pas ce préfixe.
  assert.equal(macFlags(parseMac('02:00:00:00:00:01')).identifiable, false);
});

test('base embarquée — gzip et base64 font l’aller-retour', async () => {
  const octets = base64ToBytes('SGVsbG8=');
  assert.equal(new TextDecoder().decode(octets), 'Hello');
  // L'en-tête gzip, tel qu'il est dans le fichier de données.
  const data = await import('../public/js/lib/oui-data.js');
  const bytes = base64ToBytes(data.OUI_GZIP_BASE64);
  assert.equal(bytes[0], 0x1f);
  assert.equal(bytes[1], 0x8b);
  const texte = await gunzip(bytes);
  assert.match(texte, /^[0-9A-F]{6}\|/, 'la première ligne doit être une attribution');
});

/* ------------------------- Chargement à la demande ------------------------- */

test('la base n’est importée qu’au moment où l’on cherche un fabricant', () => {
  const oui = read('public/js/lib/oui.js');
  const tool = read('public/js/tools/mac.js');
  // Un `import ... from './oui-data.js'` en tête de module ferait descendre
  // 740 ko à l'ouverture de l'outil, et même de la page pour qui précharge.
  assert.doesNotMatch(oui, /^import .* from '\.\/oui-data\.js'/m);
  assert.doesNotMatch(tool, /oui-data/);
  assert.match(oui, /import\('\.\/oui-data\.js'\)/, 'le chargement doit rester dynamique');
  // La métadonnée, elle, est légère : elle peut être importée statiquement.
  assert.match(oui, /^import \{ OUI_META \} from '\.\/oui-meta\.js';$/m);
  assert.ok(read('public/js/lib/oui-meta.js').length < 4000, 'la métadonnée doit rester légère');
});

test('aucun appel réseau dans l’outil ni dans la base', () => {
  for (const f of ['public/js/lib/mac.js', 'public/js/lib/oui.js', 'public/js/tools/mac.js',
    'public/js/lib/oui-meta.js']) {
    const source = read(f);
    assert.doesNotMatch(source, /\bfetch\s*\(|XMLHttpRequest|WebSocket|importScripts/, `${f} sort du navigateur`);
    assert.doesNotMatch(source, /https?:\/\//, `${f} cite une origine externe`);
  }
});

/* --------------------------------- i18n --------------------------------- */

test('catalogue — l’outil est déclaré, et ses messages sont traduits', () => {
  const entry = TOOLS.find((x) => x.id === 'mac');
  assert.ok(entry, 'l’outil doit être au catalogue');
  assert.equal(entry.category, 'system');

  setLang('en');
  assert.throws(() => parseMac('00:1A'), /12 hexadecimal digits/);
  assert.throws(() => parseMac('nope!'), /hexadecimal digits/);
  assert.throws(() => parsePrefix('AB'), /at least 6/);
  setLang('fr');
  assert.throws(() => parseMac('00:1A'), /12 chiffres hexadécimaux/);
  // Les identifiants, eux, ne bougent pas avec la langue.
  assert.equal(macFlags(parseMac('02:00:00:00:00:01')).scope, 'local');
  assert.equal(macFlags(parseMac('01:00:5E:00:00:FB')).kind, 'multicast');
});

test('le dépôt garde de quoi régénérer la base', () => {
  const script = read('scripts/update-oui.mjs');
  assert.match(script, /standards-oui\.ieee\.org/, 'l’origine des données doit être écrite');
  assert.match(script, /MA-L[\s\S]*MA-M[\s\S]*MA-S/, 'les trois registres doivent être décrits');
  assert.ok(REPO.length > 0);
});
