/* Test tactile et stylet.

   L'outil lui-même a besoin d'un navigateur : une dalle, un stylet, des
   événements pointeur. Ce qui se teste est la couche du dessous, et c'est
   précisément là que les fautes se feraient — un `PointerEvent` écrit par un
   pilote, un rectangle donné par une mise en page, une préférence relue
   depuis un `localStorage` trafiqué.

   Deux affirmations de l'outil méritent d'être clouées ici plutôt que
   vérifiées à la main sur un écran : qu'un 0,5 constant est reconnu comme
   « pression non transmise » et non tracé comme une courbe plate, et que le
   maximum de contacts ne redescend jamais — c'est le seul chiffre qui répond
   à la question posée. */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  BUTTON_BITS, DEFAULTS, EDGE_BAND, EDGE_BANDS, EDGE_SEGMENTS, MAX_CONTACTS,
  PALM_RADIUS, POINTER_TYPES, PRESSURE_DEFAULT, PRESSURE_MIN_SAMPLES, ZONE_COUNT,
  bounded, buttonList, contactEllipse, deviceTouch, edgeZones, formatDeg,
  isEraser, isKnownType, normalizeSettings, pointerType, pressurePercent,
  pressureVerdict, pushBounded, readPointer, strokeWidth, tally, tiltBearing,
  unsupportedKey, zoneAt, zoneProgress,
} from '../public/js/lib/touch-test.js';
import { EN } from '../public/js/i18n/en.js';
import { FR } from '../public/js/i18n/fr.js';
import { TOOLS, CATEGORIES, byId, search } from '../public/js/registry.js';
import { ICON_NAMES } from '../public/js/icons.js';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

/* --------------------------------- Bornes --------------------------------- */

test('bounded — un nombre fini dans l’intervalle, sinon rien', () => {
  assert.equal(bounded(0.5, 0, 1), 0.5);
  assert.equal(bounded(0, 0, 1), 0);
  assert.equal(bounded(1, 0, 1), 1);
  // Hors bornes : `null`, pas une valeur ramenée de force. Un pilote qui
  // annonce une pression de 3 ne mesure pas une pression de 1.
  assert.equal(bounded(1.5, 0, 1), null);
  assert.equal(bounded(-0.1, 0, 1), null);
  // Et aucune coercition : « 0.5 » est une chaîne, pas une mesure.
  for (const junk of ['0.5', null, undefined, NaN, Infinity, -Infinity, {}, []]) {
    assert.equal(bounded(junk, 0, 1), null, `${String(junk)} a franchi la frontière`);
  }
});

/* -------------------------------- Pointeurs ------------------------------- */

test('pointerType — les trois types connus, et rien d’autre en clair', () => {
  assert.deepEqual(POINTER_TYPES, ['touch', 'pen', 'mouse']);
  assert.equal(pointerType('touch'), 'touch');
  assert.equal(pointerType('PEN'), 'pen');
  assert.equal(pointerType(' Mouse '), 'mouse');
  assert.ok(isKnownType('pen'));
  assert.ok(!isKnownType('barcode'));
  // Un type inventé par un pilote est gardé, mais nettoyé : il finit dessiné
  // comme texte, et U+202E suffirait à retourner un libellé.
  assert.equal(pointerType('‮evil'), 'evil');
  assert.equal(pointerType('bar code!'), 'barcode');
  assert.equal(pointerType('‮'), 'unknown');
  assert.equal(pointerType('a'.repeat(80)).length, 16);
  for (const junk of [null, undefined, 42, {}, []]) assert.equal(pointerType(junk), 'unknown');
});

test('readPointer — « non transmis » n’est jamais remplacé par du plausible', () => {
  const full = readPointer({
    pointerId: 3, pointerType: 'pen', isPrimary: true, clientX: 120, clientY: 80,
    pressure: 0.42, tiltX: -12, tiltY: 30, twist: 200, width: 4, height: 6, buttons: 3,
  });
  assert.equal(full.id, 3);
  assert.equal(full.type, 'pen');
  assert.equal(full.pressure, 0.42);
  assert.equal(full.tiltX, -12);
  assert.equal(full.twist, 200);
  assert.equal(full.down, true);
  assert.equal(full.isPrimary, true);

  // Un événement vide ne donne pas une pression de 0 ni une position de 0 :
  // il donne `null`, et l'interface le dira.
  const empty = readPointer({});
  assert.equal(empty.pressure, null);
  assert.equal(empty.tiltX, null);
  assert.equal(empty.twist, null);
  assert.equal(empty.x, null);
  assert.equal(empty.down, false);
  assert.equal(empty.type, 'unknown');

  // Hors bornes, c'est-à-dire hors de ce que la spécification autorise.
  const wild = readPointer({ pressure: 12, tiltX: 400, twist: -5, width: 99999, clientX: NaN });
  assert.equal(wild.pressure, null);
  assert.equal(wild.tiltX, null);
  assert.equal(wild.twist, null);
  assert.equal(wild.width, null);
  assert.equal(wild.x, null);

  for (const junk of [null, undefined, 'event', 42]) {
    assert.equal(readPointer(junk).type, 'unknown');
  }
});

test('buttonList et la gomme, écrite de deux façons selon le navigateur', () => {
  assert.deepEqual(buttonList(0), []);
  assert.deepEqual(buttonList(1), ['contact']);
  assert.deepEqual(buttonList(BUTTON_BITS.contact | BUTTON_BITS.barrel), ['contact', 'barrel']);
  assert.deepEqual(buttonList(BUTTON_BITS.eraser | BUTTON_BITS.contact), ['contact', 'eraser']);
  for (const junk of [null, -1, 1.5, '3', {}]) assert.deepEqual(buttonList(junk), []);

  const pen = readPointer({ pointerType: 'pen', buttons: BUTTON_BITS.eraser });
  assert.equal(isEraser(pen, 0), true, 'le bit gomme de `buttons`');
  const pen2 = readPointer({ pointerType: 'pen', buttons: 1 });
  assert.equal(isEraser(pen2, 5), true, 'la transition `button === 5`');
  assert.equal(isEraser(pen2, 0), false);
  // Un doigt n'a pas de gomme, quel que soit le masque annoncé.
  assert.equal(isEraser(readPointer({ pointerType: 'touch', buttons: 32 }), 5), false);
  assert.equal(isEraser(null, 5), false);
});

/* --------------------------- Surface du contact --------------------------- */

test('contactEllipse — 1 × 1 px est l’aveu d’une dalle qui n’en sait rien', () => {
  // C'est la valeur de repli de la spécification, pas un doigt d'un pixel :
  // l'annoncer comme une mesure serait la faute la plus discrète de l'outil.
  const none = contactEllipse(readPointer({ width: 1, height: 1 }));
  assert.equal(none.known, false);
  assert.equal(none.kind, 'unknown');

  const finger = contactEllipse(readPointer({ width: 24, height: 30, twist: 45 }));
  assert.equal(finger.known, true);
  assert.equal(finger.radiusX, 12);
  assert.equal(finger.radiusY, 15);
  assert.equal(finger.rotation, 45);
  assert.equal(finger.kind, 'finger');
  assert.ok(Math.abs(finger.area - Math.PI * 12 * 15) < 1e-9);

  // Une paume est large : c'est sur cette distinction que repose le rejet de
  // paume, et le seuil est volontairement généreux.
  const palm = contactEllipse(readPointer({ width: 2 * PALM_RADIUS, height: 40 }));
  assert.equal(palm.kind, 'palm');
  const thumb = contactEllipse(readPointer({ width: 2 * (PALM_RADIUS - 1), height: 20 }));
  assert.equal(thumb.kind, 'finger');

  const missing = contactEllipse(readPointer({}));
  assert.equal(missing.known, false);
  assert.equal(missing.radiusX, null);
  assert.equal(contactEllipse(null).kind, 'unknown');
});

/* --------------------------------- Pression ------------------------------- */

test('pressureVerdict — un 0,5 constant est signalé, pas tracé', () => {
  const flat = Array.from({ length: 40 }, () => PRESSURE_DEFAULT);
  const v = pressureVerdict(flat);
  assert.equal(v.verdict, 'default', 'le repli d’un pointeur sans capteur');
  assert.equal(v.span, 0);
  assert.equal(v.samples, 40);

  // Constante, mais pas à la valeur de repli : un pilote qui répond toujours
  // 1 ne mesure rien non plus, et ce n'est pas le même symptôme.
  assert.equal(pressureVerdict(Array.from({ length: 20 }, () => 1)).verdict, 'constant');

  const real = Array.from({ length: 20 }, (unused, i) => i / 19);
  const live = pressureVerdict(real);
  assert.equal(live.verdict, 'varying');
  assert.equal(live.min, 0);
  assert.equal(live.max, 1);

  // Trop peu d'échantillons : on ne conclut pas. Trois valeurs identiques ne
  // prouvent rien, un stylet posé sans bouger en produit autant.
  assert.equal(pressureVerdict([0.5, 0.5, 0.5]).verdict, 'unknown');
  assert.equal(pressureVerdict(Array.from({ length: PRESSURE_MIN_SAMPLES }, () => 0.5)).verdict, 'default');

  for (const junk of [null, undefined, 'samples', 42, {}]) {
    assert.equal(pressureVerdict(junk).verdict, 'unknown');
  }
  // Les valeurs impossibles sont écartées, pas ramenées dans l'intervalle.
  assert.equal(pressureVerdict([...flat, 9, NaN, '0.9']).verdict, 'default');
});

test('strokeWidth — le trait suit la pression, ou reste régulier', () => {
  assert.equal(strokeWidth(0, { min: 2, max: 10 }), 2);
  assert.equal(strokeWidth(1, { min: 2, max: 10 }), 10);
  assert.equal(strokeWidth(0.5, { min: 2, max: 10 }), 6);
  // Sans mesure, une épaisseur moyenne plutôt qu'un faux dégradé.
  assert.equal(strokeWidth(0.9, { min: 2, max: 10, live: false }), 6);
  assert.equal(strokeWidth(null, { min: 2, max: 10 }), 6);
  assert.equal(strokeWidth('0.9', { min: 2, max: 10 }), 6);
});

test('pushBounded — l’écran se remplit vite, la mémoire non', () => {
  let list = [];
  for (let i = 0; i < 1000; i += 1) list = pushBounded(list, i, 10);
  assert.equal(list.length, 10);
  assert.deepEqual(list, [990, 991, 992, 993, 994, 995, 996, 997, 998, 999]);
  assert.deepEqual(pushBounded(null, 'a', 3), ['a']);
  assert.equal(pushBounded([], 'a', 0).length, 1);
  assert.equal(pushBounded([], 'a', 'dix').length, 1);
});

/* ------------------------------ Zones de bord ----------------------------- */

test('edgeZones — quatre coins et trois cases par bord, sans recouvrement', () => {
  const rect = { width: 800, height: 600 };
  const zones = edgeZones(rect);
  assert.equal(zones.length, ZONE_COUNT);
  assert.equal(ZONE_COUNT, 4 + 4 * EDGE_SEGMENTS);
  assert.equal(new Set(zones.map((z) => z.id)).size, zones.length);
  // Les coins d'abord : un coin appartient à deux bords, et le donner aux
  // deux rendrait la mire impossible à compléter honnêtement.
  assert.deepEqual(zones.slice(0, 4).map((z) => z.id),
    ['corner-tl', 'corner-tr', 'corner-br', 'corner-bl']);
  for (const z of zones) {
    assert.ok(z.w > 0 && z.h > 0, `${z.id} est vide`);
    assert.ok(z.x >= 0 && z.y >= 0 && z.x + z.w <= rect.width + 1e-9 && z.y + z.h <= rect.height + 1e-9,
      `${z.id} déborde de la surface`);
  }
  // Les cases d'un même bord se touchent bout à bout, sans trou.
  const top = zones.filter((z) => z.id.startsWith('top-')).sort((a, b) => a.x - b.x);
  for (let i = 1; i < top.length; i += 1) {
    assert.ok(Math.abs(top[i].x - (top[i - 1].x + top[i - 1].w)) < 1e-9, 'trou entre deux cases du bord haut');
  }

  for (const junk of [null, undefined, {}, { width: 0, height: 10 }, { width: -5, height: 5 }]) {
    assert.deepEqual(edgeZones(junk), []);
  }
  assert.deepEqual(edgeZones(rect, EDGE_BAND, 0), []);
  assert.deepEqual(edgeZones(rect, EDGE_BAND, 99), []);
  assert.deepEqual(edgeZones(rect, EDGE_BAND, 1.5), []);
});

test('edgeZones — une surface étroite garde un milieu', () => {
  // La bande est ramenée au quart du plus petit côté : sans cela, quatre
  // coins se recouvriraient et la mire mentirait.
  const zones = edgeZones({ width: 100, height: 40 }, 64);
  assert.equal(zones.length, ZONE_COUNT);
  for (const z of zones) assert.ok(z.w > 0 && z.h > 0, `${z.id} est vide`);
  assert.equal(zones[0].w, 10, 'la bande doit être ramenée au quart du plus petit côté');
});

test('zoneAt — les bords répondent, le milieu non', () => {
  const rect = { width: 800, height: 600 };
  assert.equal(zoneAt(2, 2, rect), 'corner-tl');
  assert.equal(zoneAt(798, 2, rect), 'corner-tr');
  assert.equal(zoneAt(798, 598, rect), 'corner-br');
  assert.equal(zoneAt(2, 598, rect), 'corner-bl');
  assert.equal(zoneAt(400, 300, rect), null, 'le milieu n’est pas un bord');
  assert.match(zoneAt(400, 2, rect), /^top-/);
  assert.match(zoneAt(400, 598, rect), /^bottom-/);
  assert.match(zoneAt(2, 300, rect), /^left-/);
  assert.match(zoneAt(798, 300, rect), /^right-/);
  // Une bande plus large déplace la frontière, ce qui est bien le but.
  assert.equal(zoneAt(50, 50, rect, 24), null);
  assert.equal(zoneAt(50, 50, rect, 64), 'corner-tl');
  for (const junk of [NaN, null, '400', undefined]) assert.equal(zoneAt(junk, 2, rect), null);
});

test('zoneProgress — ce qui manque est nommé, pas laissé en blanc', () => {
  const rect = { width: 800, height: 600 };
  const empty = zoneProgress(new Set(), rect);
  assert.equal(empty.done, 0);
  assert.equal(empty.total, ZONE_COUNT);
  assert.equal(empty.complete, false);
  assert.equal(empty.missing.length, ZONE_COUNT);

  const all = new Set(edgeZones(rect).map((z) => z.id));
  const full = zoneProgress(all, rect);
  assert.equal(full.done, ZONE_COUNT);
  assert.equal(full.complete, true);
  assert.deepEqual(full.missing, []);

  // Un tableau fait l'affaire autant qu'un Set, et une entrée absurde ne
  // fabrique pas une case couverte.
  assert.equal(zoneProgress(['corner-tl'], rect).done, 1);
  assert.equal(zoneProgress(['corner-tl', 'zone-inventée'], rect).done, 1);
  assert.equal(zoneProgress(null, rect).done, 0);
  assert.equal(zoneProgress(all, null).total, 0);
});

/* --------------------------------- Compteur ------------------------------- */

test('tally — le maximum ne redescend jamais : c’est le chiffre cherché', () => {
  let c = { live: 0, max: 0 };
  c = tally(c, 3);
  assert.deepEqual(c, { live: 3, max: 3 });
  c = tally(c, 5);
  assert.deepEqual(c, { live: 5, max: 5 });
  // Les doigts se lèvent, le maximum reste : une dalle annoncée dix points
  // qui plafonne à cinq se lit à ce chiffre-là, pas au chiffre courant.
  c = tally(c, 1);
  assert.deepEqual(c, { live: 1, max: 5 });
  c = tally(c, 0);
  assert.deepEqual(c, { live: 0, max: 5 });

  assert.equal(tally(c, 9999).live, MAX_CONTACTS, 'le compteur est borné');
  assert.equal(tally(c, -2).live, 0);
  assert.equal(tally(c, '3').live, 0);
  assert.equal(tally(null, 2).max, 2);
});

/* -------------------------------- Inclinaison ----------------------------- */

test('tiltBearing — un stylet droit n’est pas penché', () => {
  const upright = tiltBearing(0, 0);
  assert.equal(upright.upright, true);
  assert.equal(upright.degrees, 0);

  const east = tiltBearing(45, 0);
  assert.equal(east.upright, false);
  assert.equal(east.degrees, 45);
  assert.equal(east.angle, 0);

  const south = tiltBearing(0, 45);
  assert.equal(south.degrees, 45);
  assert.equal(south.angle, 90);

  // Un seul axe transmis ne suffit pas à donner une direction.
  assert.equal(tiltBearing(30, null), null);
  assert.equal(tiltBearing(null, null), null);
  assert.equal(tiltBearing(200, 10), null);
});

test('formatDeg et pressurePercent — rien de faux quand rien n’est transmis', () => {
  assert.equal(formatDeg(12.4), '12°');
  assert.equal(formatDeg(-4.6), '-5°');
  assert.equal(formatDeg(null), '');
  assert.equal(formatDeg('12'), '');
  assert.equal(pressurePercent(0.427), 43);
  assert.equal(pressurePercent(0), 0);
  assert.equal(pressurePercent(null), null);
  assert.equal(pressurePercent(2), null);
});

/* --------------------------------- Support -------------------------------- */

test('sans PointerEvent, l’outil le dit ; sans tactile, il le dit aussi', () => {
  assert.equal(unsupportedKey({ hasPointerEvent: true }), null);
  assert.equal(unsupportedKey({ hasPointerEvent: false }), 'touch.errNoApi');
  assert.equal(unsupportedKey({}), 'touch.errNoApi');

  // Un appareil sans écran tactile est prévenu par une phrase, pas par un
  // canevas vide qu'il ne remplira jamais.
  assert.deepEqual(deviceTouch({ maxTouchPoints: 0 }), { points: 0, kind: 'none', coarse: false });
  assert.deepEqual(deviceTouch({ maxTouchPoints: 10, coarsePointer: true }), { points: 10, kind: 'touch', coarse: true });
  assert.equal(deviceTouch({}).kind, 'unknown');
  assert.equal(deviceTouch({ maxTouchPoints: '10' }).kind, 'unknown');
  assert.equal(deviceTouch({ maxTouchPoints: 1e9 }).kind, 'unknown');
});

/* ------------------------------- Préférences ------------------------------ */

test('les réglages relus du stockage sont une entrée comme une autre', () => {
  const evil = JSON.parse(`{
    "trails": "oui", "band": 9999, "labels": 1,
    "__proto__": { "polluted": true }
  }`);
  const out = normalizeSettings(evil);
  assert.deepEqual(out, { ...DEFAULTS });
  assert.equal({}.polluted, undefined, 'Object.prototype a été pollué');
  assert.equal(Object.prototype.hasOwnProperty.call(out, 'polluted'), false);

  for (const junk of [null, undefined, 'settings', 42, [], ['band']]) {
    assert.deepEqual(normalizeSettings(junk), { ...DEFAULTS });
  }
  const good = { trails: false, labels: false, edges: true, band: EDGE_BANDS[0], pressureWidth: false };
  assert.deepEqual(normalizeSettings(good), good);
  assert.ok(EDGE_BANDS.includes(DEFAULTS.band));
  assert.deepEqual(Object.keys(DEFAULTS).sort(), ['band', 'edges', 'labels', 'pressureWidth', 'trails']);
});

/* --------------------------- Catalogue et famille ------------------------- */

test('l’outil rejoint la famille « Entrées et sorties »', () => {
  const tool = byId('touch-test');
  assert.ok(tool, 'touch-test absent du catalogue');
  assert.equal(tool.category, 'io');
  assert.equal(tool.icon, 'hand');
  assert.ok(CATEGORIES.includes('io'), 'la famille io manque : l’outil n’est pas ouvrable sans elle');
  assert.ok(ICON_NAMES.includes('hand'), 'l’icône hand n’existe pas');
  for (const suffix of ['name', 'desc', 'keywords']) {
    assert.ok(EN[`tool.touch-test.${suffix}`] && FR[`tool.touch-test.${suffix}`], `tool.touch-test.${suffix}`);
  }
  assert.equal(new Set(TOOLS.map((x) => x.id)).size, TOOLS.length);
});

test('la recherche trouve l’outil sur ce qu’on tape vraiment', () => {
  for (const q of ['tactile', 'multitouch', 'stylet', 'stylus', 'pression', 'pressure',
    'zones mortes', 'dead zones', 'gomme', 'eraser', 'hover', 'survol']) {
    assert.ok(search(q).some((x) => x.id === 'touch-test'), `touch-test introuvable sur « ${q} »`);
  }
  // La forme courte I/O reste dans les mots-clés de tous les outils de la famille.
  assert.match(`${FR['tool.touch-test.keywords']} ${EN['tool.touch-test.keywords']}`, /\bi\/o\b/);
});

test('toutes les clés d’interface de l’outil existent des deux côtés', () => {
  const source = read('public/js/tools/touch-test.js');
  const keys = new Set([...source.matchAll(/\bt\(\s*'([a-z][\w.-]*)'/gi)].map((m) => m[1]));
  // Les clés construites par gabarit : type de pointeur, bouton, taille de
  // contact, verdict de pression, et la clé d'incompatibilité.
  keys.add('touch.errNoApi');
  for (const type of POINTER_TYPES) keys.add(`touch.type.${type}`);
  for (const b of Object.keys(BUTTON_BITS)) keys.add(`touch.button.${b}`);
  for (const k of ['finger', 'palm', 'unknown']) keys.add(`touch.kind.${k}`);
  for (const v of ['varying', 'default', 'constant', 'unknown']) keys.add(`touch.press.${v}`);
  assert.ok(keys.size > 40, `trop peu de clés trouvées : ${keys.size}`);
  for (const key of keys) {
    assert.ok(EN[key], `${key} manque en anglais`);
    assert.ok(FR[key], `${key} manque en français`);
  }
});

/* ------------------------------ Les promesses ----------------------------- */

test('l’outil ne fait aucun appel réseau et n’écrit rien hors des réglages', () => {
  const source = read('public/js/tools/touch-test.js') + read('public/js/lib/touch-test.js');
  for (const forbidden of [/\bfetch\s*\(/, /XMLHttpRequest/, /WebSocket/, /EventSource/,
    /sendBeacon/, /\bimport\s*\(/, /innerHTML/, /outerHTML/, /insertAdjacentHTML/,
    /\beval\s*\(/, /new Function/, /Math\.random/]) {
    assert.doesNotMatch(source, forbidden, `construction interdite : ${forbidden}`);
  }
  assert.doesNotMatch(source, /localStorage\s*[.[]/, 'l’outil passe par store(), qui ne garde que les réglages');
  assert.doesNotMatch(source, /sessionStorage|indexedDB/i, 'aucun autre stockage non plus');
  assert.doesNotMatch(source, /toDataURL|toBlob/, 'aucune image de la trace n’est extraite');
});

test('les événements pointeur sont la seule source', () => {
  // Mélanger `touch` et `mouse` fait compter deux fois le même contact : le
  // double envoi historique fausserait précisément le chiffre cherché.
  const source = read('public/js/tools/touch-test.js');
  for (const forbidden of [/'touchstart'/, /'touchmove'/, /'touchend'/, /'mousedown'/,
    /'mousemove'/, /'mouseup'/, /changedTouches/, /\.touches\b/]) {
    assert.doesNotMatch(source, forbidden, `événement interdit : ${forbidden}`);
  }
  for (const wanted of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'pointerover']) {
    assert.match(source, new RegExp(`'${wanted}'`), `${wanted} n’est pas écouté`);
  }
  // Un contact perdu est compté, pas oublié.
  assert.match(source, /cancels \+= 1/, 'les `pointercancel` ne sont pas comptés');
});

test('la zone de test reprend les gestes au navigateur, et elle seule', () => {
  // Sans cela, le tirage vers le bas recharge la page au premier essai.
  const css = read('public/css/app.css');
  const block = /\.touch-surface \{[^}]*\}/.exec(css);
  assert.ok(block, 'la zone de test n’a pas de style');
  assert.match(block[0], /touch-action:\s*none/, 'les gestes du navigateur ne sont pas neutralisés');
  assert.match(block[0], /overscroll-behavior:\s*contain/, 'le tirage vers le bas rechargerait la page');
  // Un coin arrondi est découpé aussi pour le test de survol : les tout
  // derniers pixels du coin ne reçoivent alors aucun événement, et un outil
  // qui cherche les zones mortes de bord signalerait sa propre décoration.
  // Vérifié en pilotant un Chromium : à un coin arrondi, `elementFromPoint`
  // rend le parent, et le contact n'arrive jamais jusqu'à la zone.
  assert.match(block[0], /border-radius:\s*0/, 'la zone de test ne doit pas être arrondie');
  assert.match(css, /\.touch-canvas\b/);
  assert.match(css, /\.touch-press\b/);
  // Et rien de tout cela ne s'applique au reste de la page.
  assert.doesNotMatch(css, /^body \{[^}]*touch-action:\s*none/m);

  const source = read('public/js/tools/touch-test.js');
  assert.match(source, /ev\.preventDefault\(\)/, 'le geste natif n’est pas arrêté au contact');
});

test('effacer est à un bouton, et le plein écran prévient de ce qu’il ne peut pas', () => {
  const source = read('public/js/tools/touch-test.js');
  assert.match(source, /onclick: \(\) => \{ reset\(\); /, 'la remise à zéro n’est pas derrière un bouton');
  assert.match(source, /requestFullscreen/, 'le plein écran n’est pas proposé');
  for (const catalogue of [FR, EN]) {
    assert.ok(catalogue['touch.fullscreenWarn'], 'aucun avertissement sur les bandes de gestes du système');
  }
  assert.match(FR['touch.fullscreenWarn'], /gestes/i);
  assert.match(EN['touch.fullscreenWarn'], /gesture/i);
});

test('l’outil se démonte proprement : boucle arrêtée, plein écran quitté', () => {
  const source = read('public/js/tools/touch-test.js');
  assert.match(source, /sak:unmount/, 'aucun nettoyage au démontage');
  assert.match(source, /cancelAnimationFrame\(raf\)/, 'la boucle de rendu continue après la sortie');
  assert.match(source, /observer\?\.disconnect\(\)/, 'le ResizeObserver survit à l’outil');
  assert.match(source, /removeEventListener\('fullscreenchange'/, 'l’écouteur de plein écran survit à l’outil');
  assert.match(source, /exitFullscreen/, 'quitter l’outil laisserait la page en plein écran');
});
