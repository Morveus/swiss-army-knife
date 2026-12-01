/* Test de souris et de pointeur.

   L'outil lui-même a besoin d'un navigateur : une souris, une molette, des
   événements pointeur. Ce qui se teste ici est la couche du dessous, et c'est
   là que les fautes se feraient — un `PointerEvent` écrit par un pilote, un
   `WheelEvent` écrit par un pilote *et* un compositeur, une préférence relue
   depuis un `localStorage` trafiqué.

   Trois affirmations de l'outil méritent d'être clouées ici plutôt que
   vérifiées à la main sur un tapis : qu'un intervalle de 5 ms est un clic
   parasite quand un double-clic volontaire à 150 ms n'en est pas un, que
   l'histogramme range le pic du contacteur usé dans la première case au lieu
   de le noyer dans une échelle linéaire, et qu'un pavé tactile est reconnu
   comme continu plutôt que compté en crans qui n'existent pas. */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  BUTTONS, BUTTON_BITS, CHATTER_MS, CHATTER_THRESHOLDS, DEFAULTS, DELTA_MODES,
  HISTOGRAM_EDGES, HUMAN_FLOOR_MS, MAX_INTERVALS, POINTER_TYPES, TRACE_POINTS,
  WHEEL_MIN_SAMPLES, WHEEL_SAMPLES,
  bounded, buttonName, chatterStats, classifyInterval, deltaModeName, hasPointerLock,
  hasRawUpdate, heldButtons, histogram, isKnownType, normalizeSettings, notchRate,
  pointerType, pushBounded, readPointer, readWheel, traceJumps, unsupportedKey,
  wheelDirection, wheelKind,
} from '../public/js/lib/pointer-test.js';
import { EN } from '../public/js/i18n/en.js';
import { FR } from '../public/js/i18n/fr.js';
import { TOOLS, CATEGORIES, byId, search } from '../public/js/registry.js';
import { ICON_NAMES } from '../public/js/icons.js';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

/* --------------------------------- Bornes --------------------------------- */

test('bounded — un nombre fini dans l’intervalle, sinon rien', () => {
  assert.equal(bounded(0, -1, 1), 0);
  assert.equal(bounded(-1, -1, 1), -1);
  assert.equal(bounded(1.5, -1, 1), null);
  // Aucune coercition : « 3 » est une chaîne, pas une mesure.
  for (const junk of ['3', null, undefined, NaN, Infinity, -Infinity, {}, [], true]) {
    assert.equal(bounded(junk, -1e6, 1e6), null, `${String(junk)} a franchi la frontière`);
  }
});

test('pushBounded — la file garde les derniers, jamais plus', () => {
  let list = [];
  for (let i = 0; i < 10; i += 1) list = pushBounded(list, i, 4);
  assert.deepEqual(list, [6, 7, 8, 9]);
  // Une taille absurde ne fait pas exploser la file.
  assert.deepEqual(pushBounded([1, 2], 3, 0), [3]);
  assert.deepEqual(pushBounded(null, 1, 3), [1]);
});

/* -------------------------------- Boutons --------------------------------- */

test('buttonName — les cinq boutons, dans l’ordre de la spécification', () => {
  assert.deepEqual(BUTTONS, ['left', 'middle', 'right', 'back', 'forward']);
  assert.equal(buttonName(0), 'left');
  assert.equal(buttonName(1), 'middle');
  assert.equal(buttonName(2), 'right');
  assert.equal(buttonName(3), 'back');
  assert.equal(buttonName(4), 'forward');
  // -1 est le code d'un mouvement sans changement de bouton : pas un bouton.
  assert.equal(buttonName(-1), null);
  assert.equal(buttonName(9), null);
  assert.equal(buttonName(1.5), null);
  assert.equal(buttonName('0'), null);
});

test('heldButtons — le masque `buttons` n’est pas l’index `button`', () => {
  // Le piège du masque : le droit vaut 2 et le milieu 4, alors que dans
  // `button` le milieu vaut 1 et le droit 2. Les confondre allumerait le
  // mauvais témoin à chaque clic droit.
  assert.equal(BUTTON_BITS.right, 2);
  assert.equal(BUTTON_BITS.middle, 4);
  assert.deepEqual(heldButtons(0), []);
  assert.deepEqual(heldButtons(1), ['left']);
  assert.deepEqual(heldButtons(2), ['right']);
  assert.deepEqual(heldButtons(5), ['left', 'middle']);
  assert.deepEqual(heldButtons(BUTTON_BITS.back | BUTTON_BITS.forward), ['back', 'forward']);
  assert.deepEqual(heldButtons(-1), []);
  assert.deepEqual(heldButtons('3'), []);
});

/* ------------------------------- Pointeurs -------------------------------- */

test('pointerType — les trois types connus, et rien d’autre en clair', () => {
  assert.deepEqual(POINTER_TYPES, ['mouse', 'pen', 'touch']);
  assert.equal(pointerType('MOUSE'), 'mouse');
  assert.ok(isKnownType('touch'));
  assert.ok(!isKnownType('trackball'));
  // Un type inventé par un pilote est gardé, mais nettoyé : il finit dessiné
  // comme texte, et U+202E suffirait à retourner un libellé.
  assert.equal(pointerType('‮siruos'), 'siruos');
  assert.equal(pointerType('<img>'), 'img');
  assert.equal(pointerType(''), 'unknown');
  assert.equal(pointerType(42), 'unknown');
  assert.equal(pointerType('x'.repeat(64)).length, 16);
});

test('readPointer — chaque lecture bornée, « non transmis » reste `null`', () => {
  const snap = readPointer({
    pointerId: 1, pointerType: 'mouse', isPrimary: true, button: 2, buttons: 2,
    clientX: 10, clientY: 20, pageX: 10, pageY: 220, screenX: 1010, screenY: 320,
    movementX: -3, movementY: 4, timeStamp: 1234.5,
  });
  assert.equal(snap.button, 2);
  assert.deepEqual(heldButtons(snap.buttons), ['right']);
  assert.equal(snap.movementX, -3);
  assert.equal(snap.time, 1234.5);

  // Un événement vide ne fabrique pas de zéros plausibles.
  const empty = readPointer({});
  assert.equal(empty.clientX, null);
  assert.equal(empty.movementX, null);
  assert.equal(empty.type, 'unknown');
  assert.equal(empty.buttons, 0);
  assert.equal(readPointer(null).id, null);

  // `movementX/Y` est délibérément brut : c'est la seule lecture non
  // normalisée entre plateformes, et c'est justement ce que le mode capture
  // vient montrer. Elle est bornée, pas mise à l'échelle.
  assert.equal(readPointer({ movementX: 900 }).movementX, 900);
  assert.equal(readPointer({ movementX: 1e9 }).movementX, null);
});

/* --------------------------- Le double-clic parasite ---------------------- */

test('classifyInterval — 5 ms est un rebond, 150 ms est une main', () => {
  assert.equal(CHATTER_MS, 30);
  assert.equal(HUMAN_FLOOR_MS, 80);
  assert.equal(classifyInterval(5), 'chatter');
  assert.equal(classifyInterval(29.9), 'chatter');
  assert.equal(classifyInterval(30), 'suspect');       // le seuil est exclu
  assert.equal(classifyInterval(79), 'suspect');
  assert.equal(classifyInterval(80), 'human');
  // Un double-clic volontaire est autour de 150 ms : jamais un parasite.
  assert.equal(classifyInterval(150), 'human');
  // Le seuil est réglable, et c'est le point du cahier des charges : il déplace la
  // frontière, il ne la supprime pas.
  assert.equal(classifyInterval(15, 10), 'suspect');
  assert.equal(classifyInterval(15, 20), 'chatter');
  // Un seuil trafiqué retombe sur le plancher plutôt que de tout accepter.
  assert.equal(classifyInterval(50, 0), 'suspect');
  assert.equal(classifyInterval(50, 'court'), 'suspect');
  assert.equal(classifyInterval(-1), null);
  assert.equal(classifyInterval('5'), null);
});

test('chatterStats — le compte, le pourcentage et le verdict', () => {
  const clean = chatterStats([120, 300, 150]);
  assert.equal(clean.chatter, 0);
  assert.equal(clean.verdict, 'clean');
  assert.equal(clean.percent, 0);
  assert.equal(clean.total, 3);

  const worn = chatterStats([4, 6, 200, 180]);
  assert.equal(worn.chatter, 2);
  assert.equal(worn.percent, 50);
  assert.equal(worn.verdict, 'faulty');
  assert.equal(worn.fastest, 4);

  // Entre le seuil et le plancher physiologique : ni innocenté, ni accusé.
  const grey = chatterStats([45, 300]);
  assert.equal(grey.chatter, 0);
  assert.equal(grey.suspect, 1);
  assert.equal(grey.verdict, 'suspect');

  // Rien mesuré n'est pas « 0 % de propre » : la première pression n'a pas
  // d'intervalle avant elle, et un seul clic ne prouve rien.
  const nothing = chatterStats([]);
  assert.equal(nothing.percent, null);
  assert.equal(nothing.verdict, 'unknown');
  assert.equal(nothing.fastest, null);

  // Les valeurs illisibles ne comptent pas dans le dénominateur.
  assert.equal(chatterStats([NaN, '5', null, 120]).total, 1);
  assert.equal(chatterStats(null).total, 0);
});

test('histogram — le pic du contacteur usé tombe dans la première case', () => {
  assert.equal(HISTOGRAM_EDGES[0], 0);
  assert.equal(HISTOGRAM_EDGES[HISTOGRAM_EDGES.length - 1], Infinity);
  // Les bornes ne sont pas régulières, et c'est ce qui rend le défaut
  // lisible : une échelle linéaire mettrait tout le bas dans un pixel.
  assert.deepEqual([...HISTOGRAM_EDGES].slice(0, 4), [0, 5, 10, 20]);

  const { bins, max } = histogram([2, 3, 4, 150, 1000]);
  assert.equal(bins.length, HISTOGRAM_EDGES.length - 1);
  assert.equal(bins[0].count, 3);
  assert.equal(max, 3);
  assert.equal(bins[bins.length - 1].count, 1, '1000 ms tombe dans la case ouverte');
  assert.equal(bins.reduce((n, b) => n + b.count, 0), 5);
  // La case est marquée « parasite » d'après le seuil courant, pas d'après
  // une constante figée : changer le seuil recolore l'histogramme.
  assert.ok(bins[0].chatter && bins[1].chatter);
  assert.ok(!histogram([], 10).bins[2].chatter, 'la case 10–20 ms n’est pas parasite à 10 ms');
  assert.ok(histogram([], 50).bins[4].chatter, 'la case 30–50 ms est parasite à 50 ms');
  assert.equal(histogram(['x', NaN]).max, 0);
});

/* --------------------------------- Molette -------------------------------- */

test('deltaModeName — pixel, ligne, page, et rien d’inventé', () => {
  assert.deepEqual(DELTA_MODES, ['pixel', 'line', 'page']);
  assert.equal(deltaModeName(0), 'pixel');
  assert.equal(deltaModeName(1), 'line');
  assert.equal(deltaModeName(2), 'page');
  assert.equal(deltaModeName(3), null);
  assert.equal(deltaModeName('0'), null);
});

test('wheelDirection — le sens, et le zéro qui n’en est pas un', () => {
  // Un deltaY positif descend. Une souris qui compte à l'envers se voit ici.
  assert.equal(wheelDirection(120), 'positive');
  assert.equal(wheelDirection(-120), 'negative');
  assert.equal(wheelDirection(0), 'none');
  assert.equal(wheelDirection(null), 'none');
});

test('readWheel — les trois axes, l’unité et l’horodatage', () => {
  const w = readWheel({ deltaX: -3, deltaY: 120, deltaZ: 0, deltaMode: 1, timeStamp: 9 });
  assert.deepEqual(w, { x: -3, y: 120, z: 0, mode: 1, time: 9 });
  assert.deepEqual(readWheel({}), { x: null, y: null, z: null, mode: null, time: null });
});

test('wheelKind — le pavé tactile n’est pas une molette crantée', () => {
  // Une molette crantée répète le même delta : 120, 120, 120…
  const notched = wheelKind(Array.from({ length: 12 }, () => 120));
  assert.equal(notched.kind, 'notched');
  // Un pavé tactile envoie une rampe de valeurs distinctes, souvent
  // fractionnaires. Compter des « crans par seconde » là-dessus n'a aucun
  // sens, et l'interface doit le dire au lieu de laisser lire une panne.
  const pad = wheelKind([1.2, 2.4, 5.1, 9.7, 14.3, 11.2, 6.5, 2.1]);
  assert.equal(pad.kind, 'continuous');
  assert.ok(pad.fractional);
  // Deux crans ne suffisent à rien conclure.
  assert.equal(wheelKind([120, 120]).kind, 'unknown');
  assert.ok(WHEEL_MIN_SAMPLES <= WHEEL_SAMPLES);
  assert.equal(wheelKind(null).kind, 'unknown');
  // Les zéros ne comptent pas : un `wheel` sans delta vertical ne dit rien
  // du crantage.
  assert.equal(wheelKind([0, 0, 0, 0, 0, 0, 0, 0]).kind, 'unknown');
});

test('notchRate — les crans de la dernière seconde, et rien du passé', () => {
  const now = 10000;
  assert.equal(notchRate([9500, 9700, 9900], now), 3);
  assert.equal(notchRate([100, 200, 9900], now), 1);
  assert.equal(notchRate([], now), 0);
  assert.equal(notchRate([9500], now, 500), 2);   // ramené à la seconde
  assert.equal(notchRate([9500], null), 0);
  assert.equal(notchRate(['9500'], now), 0);
});

/* ------------------------------- Trajectoire ------------------------------ */

test('traceJumps — le capteur qui décroche laisse un segment droit anormal', () => {
  // Un balayage régulier : rien à signaler, même s'il est rapide.
  const smooth = Array.from({ length: 40 }, (_, i) => ({ x: i * 5, y: 0 }));
  assert.deepEqual(traceJumps(smooth).jumps, []);
  assert.equal(traceJumps(smooth).median, 5);

  // Le même balayage, avec un trou de 400 px au milieu : la main a continué,
  // les événements se sont tus, et la ligne relie les deux bouts.
  const dropped = smooth.map((p, i) => (i >= 20 ? { x: p.x + 400, y: 0 } : p));
  const found = traceJumps(dropped);
  assert.equal(found.jumps.length, 1);
  assert.equal(found.jumps[0].index, 20);
  assert.ok(found.jumps[0].length >= 400);

  // Trop peu de points pour une médiane : on ne conclut pas.
  assert.deepEqual(traceJumps([{ x: 0, y: 0 }, { x: 900, y: 0 }]).jumps, []);
  // Un point illisible ne fabrique pas un saut fantôme.
  assert.deepEqual(traceJumps(smooth.concat([{ x: NaN, y: 0 }])).jumps, []);
  assert.deepEqual(traceJumps(null).jumps, []);
});

/* -------------------------------- Réglages -------------------------------- */

test('normalizeSettings — une préférence relue est une entrée comme une autre', () => {
  assert.deepEqual(normalizeSettings(undefined), { ...DEFAULTS });
  assert.deepEqual(normalizeSettings({ threshold: 999 }).threshold, DEFAULTS.threshold);
  assert.deepEqual(normalizeSettings({ threshold: '30' }).threshold, DEFAULTS.threshold);
  assert.equal(normalizeSettings({ threshold: 10 }).threshold, 10);
  assert.equal(normalizeSettings({ trace: false }).trace, false);
  assert.equal(normalizeSettings({ trace: 'oui' }).trace, true);
  assert.ok(CHATTER_THRESHOLDS.includes(DEFAULTS.threshold));
  assert.deepEqual(Object.keys(DEFAULTS).sort(), ['coords', 'raw', 'threshold', 'trace']);
  // Les files sont bornées : une heure de clics ne fait pas grossir l'onglet.
  assert.ok(MAX_INTERVALS > 0 && TRACE_POINTS > 0);
});

test('unsupportedKey et les capacités facultatives', () => {
  // Seule l'absence des événements pointeur est fatale.
  assert.equal(unsupportedKey({ hasPointerEvent: true }), null);
  assert.equal(unsupportedKey({ hasPointerEvent: false }), 'ptr.errNoApi');
  assert.equal(unsupportedKey(), 'ptr.errNoApi');
  assert.ok(FR['ptr.errNoApi'] && EN['ptr.errNoApi']);
  // Le reste se déprécie et le dit.
  assert.ok(!hasRawUpdate({}));
  assert.ok(hasRawUpdate({ onpointerrawupdate: null }));
  assert.ok(!hasPointerLock({}));
  assert.ok(hasPointerLock({ requestPointerLock() {} }));
});

/* --------------------------- Catalogue et famille ------------------------- */

test('l’outil rejoint la famille « Entrées et sorties »', () => {
  const tool = byId('pointer-test');
  assert.ok(tool, 'pointer-test absent du catalogue');
  assert.equal(tool.category, 'io');
  assert.equal(tool.icon, 'mouse');
  assert.ok(CATEGORIES.includes('io'), 'la famille io manque : l’outil n’est pas ouvrable sans elle');
  assert.ok(ICON_NAMES.includes('mouse'), 'l’icône mouse n’existe pas');
  for (const suffix of ['name', 'desc', 'keywords']) {
    assert.ok(EN[`tool.pointer-test.${suffix}`] && FR[`tool.pointer-test.${suffix}`], `tool.pointer-test.${suffix}`);
  }
  assert.equal(new Set(TOOLS.map((x) => x.id)).size, TOOLS.length);
});

test('la recherche trouve l’outil sur ce qu’on tape vraiment', () => {
  for (const q of ['souris', 'mouse', 'double-clic', 'double click', 'chatter',
    'molette', 'wheel', 'trackpad', 'pointerlock', 'capteur', 'sensor']) {
    assert.ok(search(q).some((x) => x.id === 'pointer-test'), `pointer-test introuvable sur « ${q} »`);
  }
  // La forme courte I/O reste dans les mots-clés de tous les outils de la famille.
  assert.match(`${FR['tool.pointer-test.keywords']} ${EN['tool.pointer-test.keywords']}`, /\bi\/o\b/);
});

test('toutes les clés d’interface de l’outil existent des deux côtés', () => {
  const source = read('public/js/tools/pointer-test.js');
  const keys = new Set([...source.matchAll(/\bt\(\s*'([a-z][\w.-]*)'/gi)].map((m) => m[1]));
  // Les clés construites par gabarit : bouton, type de pointeur, verdict,
  // unité de molette, sens, nature de la molette.
  for (const b of BUTTONS) keys.add(`ptr.button.${b}`);
  for (const type of POINTER_TYPES) keys.add(`ptr.type.${type}`);
  keys.add('ptr.type.other');
  for (const v of ['unknown', 'clean', 'suspect', 'faulty']) keys.add(`ptr.verdict.${v}`);
  for (const m of DELTA_MODES) keys.add(`ptr.deltaMode.${m}`);
  for (const d of ['positive', 'negative', 'none']) { keys.add(`ptr.dirV.${d}`); keys.add(`ptr.dirH.${d}`); }
  for (const k of ['unknown', 'notched', 'continuous']) keys.add(`ptr.wheelKind.${k}`);
  keys.add('ptr.errNoApi');
  assert.ok(keys.size > 40, 'les clés n’ont pas été trouvées dans la source');
  for (const key of keys) {
    assert.ok(FR[key], `clé française manquante : ${key}`);
    assert.ok(EN[key], `clé anglaise manquante : ${key}`);
  }
});

/* ------------------------------ Les promesses ----------------------------- */

test('l’outil ne fait aucun appel réseau et n’écrit rien hors des réglages', () => {
  const source = read('public/js/tools/pointer-test.js') + read('public/js/lib/pointer-test.js');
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
  // Mélanger `pointerdown` et `mousedown` compterait deux fois la même
  // pression : ce serait fabriquer le défaut que l'outil vient détecter.
  const source = read('public/js/tools/pointer-test.js');
  for (const forbidden of [/'mousedown'/, /'mousemove'/, /'mouseup'/, /'click'/,
    /'dblclick'/, /'touchstart'/, /changedTouches/]) {
    assert.doesNotMatch(source, forbidden, `événement interdit : ${forbidden}`);
  }
  for (const wanted of ['pointerdown', 'pointerup', 'pointercancel', 'pointermove',
    'pointerrawupdate', 'wheel', 'contextmenu', 'auxclick']) {
    assert.match(source, new RegExp(`'${wanted}'`), `${wanted} n’est pas écouté`);
  }
  // Et le flux brut est facultatif : sans lui, l'outil replie sur
  // `pointermove` et dit que la mesure perd en résolution.
  assert.match(source, /rawAvailable/, 'aucun repli quand pointerrawupdate manque');
  assert.match(FR['ptr.rawMissing'], /résolution/i);
  assert.match(EN['ptr.rawMissing'], /resolution/i);
});

test('le clic droit n’est neutralisé que dans la zone de test', () => {
  const source = read('public/js/tools/pointer-test.js');
  // Le `preventDefault` du menu contextuel est posé sur la surface, jamais
  // sur le document : ailleurs sur la page, le clic droit reste normal.
  assert.match(source, /surface\.addEventListener\('contextmenu'/);
  assert.doesNotMatch(source, /document\.addEventListener\('contextmenu'/);
  assert.doesNotMatch(source, /window\.addEventListener\('contextmenu'/);
  // Et la molette ne peut mesurer que si elle ne fait pas défiler : cela
  // demande un écouteur non passif, sur la surface elle aussi.
  assert.match(source, /surface\.addEventListener\('wheel', onWheel, \{ passive: false \}\)/);
  assert.doesNotMatch(source, /document\.addEventListener\('wheel'/);

  const css = read('public/css/app.css');
  const block = /\.ptr-surface \{[^}]*\}/.exec(css);
  assert.ok(block, 'la zone de test n’a pas de style');
  assert.match(block[0], /touch-action:\s*none/);
  assert.match(block[0], /overscroll-behavior:\s*contain/);
  assert.match(css, /\.ptr-canvas\b/);
  assert.match(css, /\.ptr-pad\b/);
  assert.doesNotMatch(css, /^body \{[^}]*touch-action:\s*none/m);
});

test('le seuil est expliqué et modifiable, pas caché', () => {
  const source = read('public/js/tools/pointer-test.js');
  assert.match(source, /CHATTER_THRESHOLDS\.map/, 'le seuil n’est pas offert au choix');
  assert.match(source, /field\(t\('ptr\.threshold'\)/, 'le seuil n’a pas d’explication attachée');
  for (const catalogue of [FR, EN]) {
    assert.ok(catalogue['ptr.thresholdHint'].length > 120, 'l’explication du seuil est trop courte pour en être une');
  }
  assert.match(FR['ptr.thresholdHint'], /30 ms/);
  assert.match(EN['ptr.thresholdHint'], /30 ms/);
  // Le cas limite du pavé tactile est dit, pas laissé à deviner.
  assert.match(FR['ptr.wheelKind.continuous'], /pavé tactile/i);
  assert.match(EN['ptr.wheelKind.continuous'], /trackpad/i);
  // Et la sortie du mode capture aussi.
  assert.match(FR['ptr.lockEscape'], /Échap/);
  assert.match(EN['ptr.lockEscape'], /Escape/);
  assert.match(FR['ptr.lockNote'], /movementX\/Y n’est pas normalisé/);
});

test('l’outil se démonte proprement : boucle arrêtée, pointeur rendu', () => {
  const source = read('public/js/tools/pointer-test.js');
  assert.match(source, /sak:unmount/, 'aucun nettoyage au démontage');
  assert.match(source, /cancelAnimationFrame\(raf\)/, 'la boucle de rendu continue après la sortie');
  assert.match(source, /observer\?\.disconnect\(\)/, 'le ResizeObserver survit à l’outil');
  assert.match(source, /removeEventListener\('pointerlockchange'/, 'l’écouteur de capture survit à l’outil');
  // Quitter l'outil en laissant le pointeur captif laisserait toute
  // l'application sans curseur.
  assert.match(source, /exitPointerLock/, 'le pointeur reste capturé après la sortie');
});
