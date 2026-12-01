/* Testeur de manette.

   L'outil a besoin d'une manette, d'une main et d'un moteur de vibration. Ce
   qui est testable est la couche dessous, et c'est exactement celle où se
   logeraient les fautes : une zone morte annoncée pendant que la main est
   encore sur le stick, deux tours comptés sur une oscillation, une croix
   directionnelle prise pour un axe analogique (ou l'inverse), un `NaN` de
   pilote affiché tel quel, un `playEffect()` appelé avec une magnitude hors
   bornes.

   Le fil conducteur est celui du cahier des charges : *la dérive est la panne dominante,
   elle est parfaitement mesurable, et aucun outil ne la mesure honnêtement*.
   C'est donc la mesure de repos qui est épinglée en premier. */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setLang } from '../public/js/i18n.js';

import {
  BUTTON_LAYOUT, CHANNEL_MAX, DEFAULTS, DRIFT_LEVELS, DURATIONS, FULL_TRAVEL,
  HAT_STEPS, ID_MAX, REST_MAX, REST_MS, STANDARD_AXES, STANDARD_BUTTONS,
  STICKS, SWEEP_MIN_R, SWEEP_SECTORS, SWEEP_TURNS, TRACE_MAX, TRACE_MS,
  TRIGGERS,
  axisName, buttonName, buttonSpot, clearTrace, createRange, createRest,
  createSeen, createStickState, createSweep, createTrace, createTrigger,
  driftLevel, effectParams, feedRange, feedRest, feedSeen, feedStick,
  feedSweep, feedTrigger, finite, hatDirection, hatVector, isStandard,
  neverPressed, normalizeSettings, padKey, percent, pickEffect, pressedCount,
  pushTrace, radius, rangeReport, readPad, readPads, resetRest, resetStick,
  resetSweep, resetTrigger, restProgress, round, sweepCoverage, sweepDone,
  sweepProgress, sweepTurns, traceRadius, vibrationSupport,
} from '../public/js/lib/gamepad.js';
import { EN } from '../public/js/i18n/en.js';
import { FR } from '../public/js/i18n/fr.js';
import { TOOLS, byId } from '../public/js/registry.js';
import { ICON_NAMES } from '../public/js/icons.js';
import { installMiniDom, MiniNode, textOf } from './fixtures/mini-dom.js';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

/* ------------------ La zone morte, ou rien du tout ------------------------ */

test('la zone morte n’est annoncée qu’après trois secondes sans y toucher', () => {
  const rest = createRest();
  for (let ms = 0; ms < REST_MS; ms += 100) feedRest(rest, 0.02, 0.01, ms);
  assert.equal(rest.stable, false, 'avant trois secondes, aucun chiffre');
  assert.equal(rest.measured, null);
  assert.ok(restProgress(rest, REST_MS - 100) < 1);

  feedRest(rest, 0.02, 0.01, REST_MS);
  assert.equal(rest.stable, true);
  assert.equal(round(percent(rest.measured), 1), round(percent(Math.hypot(0.02, 0.01)), 1));
  assert.equal(restProgress(rest, REST_MS), 1);
});

test('toucher le stick jette la fenêtre : pas de mesure prise pendant un geste', () => {
  const rest = createRest();
  for (let ms = 0; ms < 2900; ms += 100) feedRest(rest, 0.03, 0, ms);
  feedRest(rest, 0.9, 0.1, 2950);              // la main arrive
  assert.equal(rest.since, null);
  assert.equal(rest.samples, 0);

  feedRest(rest, 0.03, 0, 3000);               // la main repart : on recompte
  assert.equal(rest.stable, false);
  feedRest(rest, 0.03, 0, 3000 + REST_MS - 1);
  assert.equal(rest.stable, false, 'la fenêtre a bien redémarré de zéro');
  feedRest(rest, 0.03, 0, 3000 + REST_MS);
  assert.equal(rest.stable, true);
});

test('le rayon annoncé est le pire vu, pas le dernier', () => {
  const rest = createRest();
  feedRest(rest, 0, 0, 0);
  feedRest(rest, 0.2, 0, 1000);                // une pointe de dérive
  feedRest(rest, 0.01, 0, 2000);
  feedRest(rest, 0, 0, REST_MS);
  assert.equal(round(rest.measured, 3), 0.2);
  assert.equal(percent(rest.measured), 20);
});

test('une horloge qui recule redémarre la fenêtre au lieu de la valider', () => {
  const rest = createRest();
  feedRest(rest, 0, 0, 10000);
  feedRest(rest, 0, 0, 5);                     // l'horloge a sauté en arrière
  assert.equal(rest.since, 5);
  assert.equal(rest.stable, false);
});

test('feedRest ignore un instant qui n’est pas un nombre', () => {
  const rest = createRest();
  feedRest(rest, 0, 0, Number.NaN);
  feedRest(rest, 0, 0, 'plus tard');
  assert.equal(rest.since, null);
  assert.equal(rest.samples, 0);
});

test('REST_MAX sépare le repos du geste, et resetRest efface tout', () => {
  const rest = createRest();
  feedRest(rest, REST_MAX - 0.01, 0, 0);
  assert.equal(rest.samples, 1);
  feedRest(rest, REST_MAX + 0.01, 0, 100);
  assert.equal(rest.samples, 0);

  feedRest(rest, 0, 0, 200);
  feedRest(rest, 0, 0, 200 + REST_MS);
  assert.equal(rest.stable, true);
  resetRest(rest);
  assert.deepEqual(rest, { since: null, samples: 0, radius: 0, measured: null, stable: false });
});

test('les paliers de dérive sont ordonnés, bornés et sans trou', () => {
  assert.deepEqual(DRIFT_LEVELS.map((l) => l.id), ['clean', 'slight', 'worn', 'bad']);
  const maxes = DRIFT_LEVELS.map((l) => l.max);
  assert.deepEqual([...maxes].sort((a, b) => a - b), maxes);
  assert.equal(maxes[maxes.length - 1], Infinity);

  assert.equal(driftLevel(0), 'clean');
  assert.equal(driftLevel(2), 'clean');
  assert.equal(driftLevel(2.01), 'slight');
  assert.equal(driftLevel(5), 'slight');
  assert.equal(driftLevel(11.9), 'worn');
  assert.equal(driftLevel(40), 'bad');
  assert.equal(driftLevel(Number.NaN), null, 'un non-nombre n’est pas un verdict');
  assert.equal(driftLevel(-1), null);
});

/* ---------------------- Deux tours, pas deux secousses -------------------- */

const circle = (sweep, turns, r = 0.9, steps = 64) => {
  for (let i = 0; i <= turns * steps; i += 1) {
    const a = (i / steps) * 2 * Math.PI;
    feedSweep(sweep, Math.cos(a) * r, Math.sin(a) * r);
  }
  return sweep;
};

test('deux tours complets valent deux tours, et ferment la mesure de course', () => {
  const sweep = circle(createSweep(), SWEEP_TURNS);
  assert.ok(Math.abs(sweepTurns(sweep) - SWEEP_TURNS) < 0.05, `tours: ${sweepTurns(sweep)}`);
  assert.equal(sweepCoverage(sweep), 1);
  assert.equal(sweepDone(sweep), true);
  assert.equal(sweepProgress(sweep), 1);
});

test('une oscillation sur place ne passe pas pour un tour', () => {
  const sweep = createSweep();
  // Va-et-vient rapide sur un huitième de cercle : le chemin s'accumule, la
  // couverture non. C'est la couverture qui refuse.
  for (let i = 0; i < 400; i += 1) {
    const a = (i % 2 ? 0.1 : 0.6);
    feedSweep(sweep, Math.cos(a) * 0.9, Math.sin(a) * 0.9);
  }
  assert.ok(sweepTurns(sweep) > SWEEP_TURNS, 'le chemin parcouru dépasse deux tours');
  assert.ok(sweepCoverage(sweep) < 0.3);
  assert.equal(sweepDone(sweep), false);
  assert.ok(sweepProgress(sweep) < 0.3);
});

test('un aller-retour compte le chemin, pas la somme signée', () => {
  const forward = circle(createSweep(), 1);
  const back = createSweep();
  circle(back, 1);
  for (let i = 64; i >= 0; i -= 1) {
    const a = (i / 64) * 2 * Math.PI;
    feedSweep(back, Math.cos(a) * 0.9, Math.sin(a) * 0.9);
  }
  assert.ok(Math.abs(sweepTurns(forward) - 1) < 0.05);
  assert.ok(Math.abs(sweepTurns(back) - 2) < 0.1, 'un retour ajoute, il ne retranche pas');
});

test('trop près du centre, un angle ne veut rien dire', () => {
  const sweep = createSweep();
  for (let i = 0; i < 200; i += 1) {
    const a = (i / 20) * 2 * Math.PI;
    feedSweep(sweep, Math.cos(a) * (SWEEP_MIN_R - 0.01), Math.sin(a) * (SWEEP_MIN_R - 0.01));
  }
  assert.equal(sweepTurns(sweep), 0);
  assert.equal(sweepCoverage(sweep), 0);
  assert.equal(SWEEP_SECTORS, 16);
  resetSweep(sweep);
  assert.deepEqual(sweep, { last: null, travel: 0, sectors: 0 });
});

test('le saut de -pi a pi ne compte pas pour un demi-tour', () => {
  const sweep = createSweep();
  feedSweep(sweep, -0.9, -0.001);              // juste sous l'axe des x negatifs
  feedSweep(sweep, -0.9, 0.001);               // juste au-dessus
  assert.ok(sweepTurns(sweep) < 0.01, `tours: ${sweepTurns(sweep)}`);
});

/* --------------------------- La course par axe ---------------------------- */

test('la course retient les extrêmes de chaque axe, et dit la butée', () => {
  const range = createRange(4);
  feedRange(range, [0.2, -0.3, 0, 0]);
  feedRange(range, [-1, 0.5, 0.99, -0.42]);
  feedRange(range, [1, -0.98, 0.4, 0.6]);

  const lx = rangeReport(range, 0);
  assert.deepEqual([lx.min, lx.max], [-1, 1]);
  assert.equal(lx.complete, true);
  assert.equal(lx.span, 2);

  const ly = rangeReport(range, 1);
  assert.equal(ly.hitsNegative, true, `-0.98 vaut la butée (seuil ${FULL_TRAVEL})`);
  assert.equal(ly.hitsPositive, false);
  assert.equal(ly.complete, false, 'un bord usé se voit ici');

  assert.equal(rangeReport(range, 9), null, 'un axe inexistant ne rend pas 0');
});

test('la course ignore les valeurs qui ne sont pas des nombres', () => {
  const range = createRange(2);
  feedRange(range, [Number.NaN, 'gauche']);
  assert.deepEqual([range.min[0], range.max[0]], [0, 0]);
  feedRange(range, [0.5]);
  assert.equal(range.max[0], 0.5);
});

/* ------------------------------- La trace -------------------------------- */

test('la trace oublie ce qui est sorti de la fenêtre, et se borne', () => {
  const trace = createTrace(1000);
  for (let ms = 0; ms <= 2000; ms += 10) pushTrace(trace, 0.1, 0.1, ms);
  assert.ok(trace.points.length > 0);
  assert.ok(trace.points[0].t >= 1000, 'rien de plus vieux que la fenêtre');
  assert.equal(trace.points[trace.points.length - 1].t, 2000);

  const dense = createTrace(1e6);
  for (let i = 0; i < TRACE_MAX + 200; i += 1) pushTrace(dense, 0, 0, i);
  assert.equal(dense.points.length, TRACE_MAX);
});

test('une horloge qui recule ne vide pas la trace', () => {
  const trace = createTrace(1000);
  pushTrace(trace, 0.5, 0.5, 5000);
  pushTrace(trace, 0.5, 0.5, 10);
  assert.equal(trace.points.length, 2, 'on ne coupe qu’en tête, jamais au milieu');
});

test('la trace borne les coordonnées et refuse un instant absurde', () => {
  const trace = createTrace();
  pushTrace(trace, 99, -99, 0);
  assert.deepEqual([trace.points[0].x, trace.points[0].y], [1.5, -1.5]);
  pushTrace(trace, 0, 0, Number.POSITIVE_INFINITY);
  assert.equal(trace.points.length, 1);
  assert.equal(round(traceRadius(trace), 3), round(Math.hypot(1.5, 1.5), 3));
  clearTrace(trace);
  assert.equal(trace.points.length, 0);
  assert.equal(TRACE_MS, 4000);
});

test('feedStick nourrit les trois mesures d’un coup, resetStick les efface', () => {
  const state = createStickState();
  for (let ms = 0; ms <= REST_MS; ms += 100) feedStick(state, 0.02, 0, ms);
  assert.ok(state.trace.points.length > 0);
  assert.equal(state.rest.stable, true);
  resetStick(state);
  assert.equal(state.trace.points.length, 0);
  assert.equal(state.rest.measured, null);
  assert.equal(state.sweep.travel, 0);
});

/* ------------------------------ Les gâchettes ----------------------------- */

test('une gâchette dit son repos et une borne de son seuil', () => {
  const trigger = createTrigger();
  feedTrigger(trigger, 0.08, false);           // un ressort fatigué : pas zéro
  feedTrigger(trigger, 0.3, false);
  feedTrigger(trigger, 0.62, true);            // l'image où le navigateur bascule
  feedTrigger(trigger, 0.9, true);
  feedTrigger(trigger, 0.1, false);
  assert.equal(trigger.rest, 0.08);
  assert.equal(trigger.max, 0.9);
  assert.equal(trigger.pressAt, 0.62);

  feedTrigger(trigger, 0.55, true);            // un second appui, plus franc
  assert.equal(trigger.pressAt, 0.55, 'on garde la meilleure borne, pas la dernière');
  resetTrigger(trigger);
  assert.deepEqual(trigger, { rest: null, max: 0, pressAt: null, wasPressed: false });
});

test('une gâchette borne ce que le pilote lui donne', () => {
  const trigger = createTrigger();
  feedTrigger(trigger, 7, true);
  feedTrigger(trigger, -3, false);
  feedTrigger(trigger, Number.NaN, false);
  assert.equal(trigger.max, 1);
  assert.equal(trigger.rest, 0);
  assert.equal(trigger.pressAt, 1);
});

/* --------------------- Les boutons jamais pressés ------------------------- */

test('un bouton jamais pressé reste nommé, il ne disparaît pas', () => {
  const seen = createSeen(6);
  assert.deepEqual(neverPressed(seen), [0, 1, 2, 3, 4, 5]);
  feedSeen(seen, [{ pressed: true }, { pressed: false }, { pressed: true }]);
  feedSeen(seen, [{ pressed: false }, { pressed: false }]);
  assert.deepEqual(neverPressed(seen), [1, 3, 4, 5]);
  assert.equal(pressedCount(seen), 2);
  assert.equal(seen[0], true, 'un appui passé ne s’oublie pas à l’image suivante');
});

test('feedSeen encaisse une manette qui grandit ou qui déraille', () => {
  const seen = createSeen(2);
  feedSeen(seen, [{ pressed: true }, {}, { pressed: true }, null]);
  assert.deepEqual(seen, [true, false, true, false]);
  assert.deepEqual(neverPressed(null), []);
  assert.equal(pressedCount(undefined), 0);
  assert.deepEqual(createSeen(-4), []);
  assert.deepEqual(createSeen(Number.NaN), []);
});

/* --------------------------- Lire une manette ---------------------------- */

const fakePad = (over = {}) => ({
  index: 0,
  id: 'Fake Pad (Vendor: 0000 Product: 0000)',
  mapping: 'standard',
  connected: true,
  timestamp: 1234.5,
  axes: [0, 0, 0, 0],
  buttons: Array.from({ length: 17 }, () => ({ pressed: false, touched: false, value: 0 })),
  ...over,
});

test('readPad assainit tout ce qui vient du pilote', () => {
  const pad = readPad(fakePad({
    index: -3,
    id: 'x'.repeat(500),
    mapping: 'bidon',
    timestamp: Number.NaN,
    axes: [Number.NaN, 'gauche', 0.5, Infinity],
    buttons: [{ pressed: 'oui', value: 42 }, 0.9, { value: -1 }, null],
  }));
  assert.equal(pad.index, 0, 'un index absurde retombe sur le port 0');
  assert.equal(pad.id.length, ID_MAX);
  assert.equal(pad.mapping, '');
  assert.equal(pad.rawMapping, 'bidon');
  assert.equal(pad.timestamp, 0);
  assert.deepEqual(pad.axes, [0, 0, 0.5, 0]);
  assert.deepEqual(pad.buttons[0], { pressed: false, touched: false, value: 1 },
    'seul `true` vaut pressé : une chaîne non vide ne suffit pas');
  assert.deepEqual(pad.buttons[1], { pressed: true, touched: false, value: 0.9 },
    'un bouton livré comme un nombre reste lisible');
  assert.equal(pad.buttons[2].value, 0);
  assert.deepEqual(pad.buttons[3], { pressed: false, touched: false, value: 0 });
});

test('readPad ne garde pas de référence sur l’instantané du navigateur', () => {
  const raw = fakePad();
  const pad = readPad(raw);
  raw.axes[0] = 1;
  raw.buttons[0].pressed = true;
  assert.equal(pad.axes[0], 0);
  assert.equal(pad.buttons[0].pressed, false);
});

test('readPad borne le nombre de canaux, et refuse ce qui n’est pas un objet', () => {
  const pad = readPad(fakePad({
    axes: Array.from({ length: 300 }, () => 0),
    buttons: Array.from({ length: 300 }, () => ({ pressed: false, value: 0 })),
  }));
  assert.equal(pad.axes.length, CHANNEL_MAX);
  assert.equal(pad.buttons.length, CHANNEL_MAX);
  for (const junk of [null, undefined, 'manette', 42, []]) assert.equal(readPad(junk), null, String(junk));
});

test('readPads écarte les ports vides, garde l’ordre des ports', () => {
  const pads = readPads([
    null,
    fakePad({ index: 3, id: 'C' }),
    fakePad({ index: 1, id: 'A' }),
    fakePad({ index: 2, id: 'B', connected: false }),
  ]);
  assert.deepEqual(pads.map((p) => p.index), [1, 3]);
  assert.deepEqual(pads.map((p) => p.id), ['A', 'C']);
  assert.deepEqual(readPads(null), []);
});

test('l’identité d’un port distingue deux manettes du même modèle', () => {
  assert.equal(padKey({ index: 2, id: 'Pad' }), '2:Pad');
  assert.notEqual(padKey({ index: 0, id: 'Pad' }), padKey({ index: 1, id: 'Pad' }));
  assert.equal(padKey(null), '0:');
  assert.equal(isStandard(readPad(fakePad())), true);
  assert.equal(isStandard(readPad(fakePad({ mapping: '' }))), false);
});

/* --------------------------- Le mapping standard -------------------------- */

test('le mapping standard compte dix-sept boutons et quatre axes, tous placés', () => {
  assert.equal(STANDARD_BUTTONS.length, 17);
  assert.equal(STANDARD_AXES.length, 4);
  assert.equal(BUTTON_LAYOUT.length, STANDARD_BUTTONS.length);
  assert.equal(new Set(STANDARD_BUTTONS).size, STANDARD_BUTTONS.length);

  const spots = new Set();
  BUTTON_LAYOUT.forEach((spot, i) => {
    assert.ok(spot.x >= 0 && spot.x <= 100, `x du bouton ${i}`);
    assert.ok(spot.y >= 0 && spot.y <= 100, `y du bouton ${i}`);
    spots.add(`${spot.x},${spot.y}`);
  });
  assert.equal(spots.size, BUTTON_LAYOUT.length, 'deux boutons ne se superposent pas');

  assert.equal(buttonName(0), 'a');
  assert.equal(buttonName(16), 'home');
  assert.equal(buttonName(17), null, 'au-delà du standard, aucun nom n’est inventé');
  assert.equal(buttonName(-1), null);
  assert.equal(axisName(3), 'ry');
  assert.equal(axisName(4), null);
  assert.equal(buttonSpot(99), null);
});

test('sticks et gâchettes pointent les bons index du standard', () => {
  assert.deepEqual(STICKS.map((s) => [s.x, s.y, s.button]), [[0, 1, 10], [2, 3, 11]]);
  assert.deepEqual(TRIGGERS.map((x) => x.button), [6, 7]);
  for (const stick of STICKS) assert.equal(buttonName(stick.button), stick.key === 'left' ? 'l3' : 'r3');
  for (const trigger of TRIGGERS) assert.equal(buttonName(trigger.button), trigger.key);
});

/* --------------------- Une croix directionnelle sur un axe ---------------- */

test('les huit marches d’un axe de croix sont décodées', () => {
  HAT_STEPS.forEach((name, i) => {
    const value = -1 + (i * 2) / 7;
    assert.equal(hatDirection(value), name, `marche ${i} (${value})`);
  });
  assert.equal(hatDirection(-1), 'up');
  assert.equal(hatDirection(1), 'upLeft');
});

test('la valeur de repos d’une croix n’est pas une direction', () => {
  for (const rest of [3.2857142857142856, 1.2857142857142858, -3.3, 9]) {
    assert.equal(hatDirection(rest), null, String(rest));
  }
});

test('un axe analogique n’est pas pris pour une croix', () => {
  for (const value of [0.5, -0.25, 0.33, 0.61, -0.9]) {
    assert.equal(hatDirection(value), null, String(value));
  }
  assert.equal(hatDirection(Number.NaN), null);
  assert.equal(hatDirection('haut'), null);
});

test('une direction de croix se décompose en quatre cardinaux', () => {
  assert.deepEqual(hatVector('upRight'), { up: true, down: false, left: false, right: true });
  assert.deepEqual(hatVector('down'), { up: false, down: true, left: false, right: false });
  assert.deepEqual(hatVector(null), { up: false, down: false, left: false, right: false });
});

/* ------------------------------ La vibration ------------------------------ */

test('les deux formes de moteur, et son absence, sont distinguées', () => {
  assert.deepEqual(vibrationSupport(fakePad()), { available: false, effects: [] });
  assert.deepEqual(vibrationSupport(fakePad({ vibrationActuator: {} })), { available: false, effects: [] });

  const chrome = vibrationSupport(fakePad({
    vibrationActuator: { playEffect() {}, effects: ['dual-rumble', 'trigger-rumble', 42] },
  }));
  assert.deepEqual(chrome, { available: true, effects: ['dual-rumble', 'trigger-rumble'] });

  const firefox = vibrationSupport(fakePad({
    vibrationActuator: { playEffect() {}, type: 'dual-rumble' },
  }));
  assert.deepEqual(firefox, { available: true, effects: ['dual-rumble'] });

  const bare = vibrationSupport(fakePad({ vibrationActuator: { playEffect() {} } }));
  assert.deepEqual(bare, { available: true, effects: ['dual-rumble'] });
});

test('l’effet joué est celui que le moteur annonce', () => {
  assert.equal(pickEffect({ effects: ['trigger-rumble', 'dual-rumble'] }), 'dual-rumble');
  assert.equal(pickEffect({ effects: ['trigger-rumble'] }), 'trigger-rumble');
  assert.equal(pickEffect(null), 'dual-rumble');
});

test('playEffect ne reçoit jamais une magnitude ou une durée hors bornes', () => {
  assert.deepEqual(effectParams(0.5, 0.25, 500),
    { startDelay: 0, duration: 500, strongMagnitude: 0.5, weakMagnitude: 0.25 });
  assert.deepEqual(effectParams(9, -4, 999999),
    { startDelay: 0, duration: 5000, strongMagnitude: 1, weakMagnitude: 0 });
  assert.deepEqual(effectParams(Number.NaN, 'fort', 1),
    { startDelay: 0, duration: 50, strongMagnitude: 0, weakMagnitude: 0 });
});

/* -------------------------------- Réglages -------------------------------- */

test('des réglages relus d’un stockage modifié à la main restent jouables', () => {
  assert.deepEqual(normalizeSettings(undefined), { ...DEFAULTS });
  assert.deepEqual(normalizeSettings({ strong: '1', weak: 12, duration: 7, trace: 0 }),
    { strong: DEFAULTS.strong, weak: 1, duration: DEFAULTS.duration, trace: false });
  assert.deepEqual(normalizeSettings({ strong: -1, weak: Number.NaN, duration: 2000, trace: true }),
    { strong: 0, weak: DEFAULTS.weak, duration: 2000, trace: true });
  assert.ok(DURATIONS.includes(DEFAULTS.duration));

  const polluted = JSON.parse('{"__proto__": {"pwned": true}, "duration": 200}');
  const clean = normalizeSettings(polluted);
  assert.equal(clean.duration, 200);
  assert.equal({}.pwned, undefined, 'aucune pollution de prototype ne passe');
});

/* -------------------------------- Outils ---------------------------------- */

test('finite, round, radius et percent refusent le non-nombre plutôt que d’inventer', () => {
  assert.equal(finite(1.5), 1.5);
  for (const junk of [Number.NaN, Infinity, '3', null, undefined, {}]) assert.equal(finite(junk), null, String(junk));
  assert.equal(round(1.23456, 2), 1.23);
  assert.equal(round('x'), null);
  assert.equal(radius(3, 4), 5);
  assert.equal(radius(Number.NaN, 'y'), 0);
  assert.equal(percent(0.0345), 3.5);
  assert.equal(percent(null), 0);
});

/* ----------------------- L'outil dans l'application ----------------------- */

test('l’outil est inscrit dans la famille Entrées et sorties, avec son icône', () => {
  const tool = byId('gamepad-test');
  assert.ok(tool, 'gamepad-test est dans le catalogue');
  assert.equal(tool.category, 'io');
  assert.equal(tool.icon, 'gamepad');
  assert.ok(ICON_NAMES.includes('gamepad'), 'l’icône existe dans icons.js');
  assert.equal(TOOLS.filter((x) => x.id === 'gamepad-test').length, 1);
});

test('les deux catalogues nomment l’outil et toutes ses chaînes', () => {
  for (const cat of [EN, FR]) {
    assert.ok(cat['tool.gamepad-test.name']);
    assert.ok(cat['tool.gamepad-test.desc']);
    assert.ok(cat['tool.gamepad-test.keywords']);
    for (const name of STANDARD_BUTTONS) assert.ok(cat[`gp.button.${name}`], name);
    for (const step of HAT_STEPS) assert.ok(cat[`gp.hat.${step}`], step);
    for (const level of DRIFT_LEVELS) assert.ok(cat[`gp.drift.${level.id}`], level.id);
    for (const axis of STANDARD_AXES) assert.ok(cat[`gp.axis.${axis}`], axis);
    for (const stick of STICKS) assert.ok(cat[`gp.stick.${stick.key}`], stick.key);
    for (const trigger of TRIGGERS) assert.ok(cat[`gp.trigger.${trigger.key}`], trigger.key);
  }
});

test('toute clé gp.* employée par l’outil existe dans les deux catalogues', () => {
  const src = read('public/js/tools/gamepad-test.js');
  const keys = new Set([...src.matchAll(/'(gp\.[A-Za-z0-9.]+)'/g)].map((m) => m[1]));
  assert.ok(keys.size > 40, `clés trouvées : ${keys.size}`);
  for (const key of keys) {
    if (key.endsWith('.')) continue;                    // une clé composée à l'exécution
    assert.ok(FR[key], `manque en français : ${key}`);
    assert.ok(EN[key], `manque en anglais : ${key}`);
  }
});

test('l’outil interroge la Gamepad API dans une boucle qu’il sait arrêter', () => {
  const src = read('public/js/tools/gamepad-test.js');
  assert.match(src, /navigator\?\.getGamepads|navigator\.getGamepads/,
    'il n’y a pas d’événement de mouvement : on sonde');
  assert.match(src, /requestAnimationFrame/);
  assert.match(src, /sak:unmount/);
  assert.match(src, /cancelAnimationFrame/, 'une boucle qui survit à l’outil est une fuite');
  assert.match(src, /gamepaddisconnected/, 'une manette débranchée en cours de test se voit');
  assert.doesNotMatch(src, /innerHTML/, 'aucun puits HTML dans un outil');
});

test('les classes CSS de l’outil sont définies', () => {
  const css = read('public/css/app.css');
  for (const cls of ['gp-waiting', 'gp-tabs', 'gp-stick', 'gp-bar', 'gp-pad', 'gp-key', 'gp-axis']) {
    assert.ok(css.includes(`.${cls}`), cls);
  }
});


/* ------------------------ L'outil monté pour de vrai --------------------- */

/**
 * Monte l'outil dans un DOM minimal, devant une manette de laboratoire.
 *
 * Le canvas n'a pas de contexte 2D ici : le dessin se retire de lui-même, et
 * c'est bien ce qu'on veut vérifier au passage. Ce que le test attrape, c'est
 * ce qu'aucune fonction pure ne peut attraper : une clé manquante, un ordre de
 * déclaration fautif, une boucle qui ne s'arrête pas.
 */
async function mountTool(pad, { frames = 3 } = {}) {
  setLang('fr'); // The DOM assertions below use the French catalogue explicitly.
  const dom = installMiniDom();
  const previous = {
    raf: globalThis.requestAnimationFrame,
    caf: globalThis.cancelAnimationFrame,
    style: globalThis.getComputedStyle,
    add: globalThis.addEventListener,
    remove: globalThis.removeEventListener,
    navigator: Object.getOwnPropertyDescriptor(globalThis, 'navigator'),
  };
  const counts = { asked: 0, cancelled: 0 };
  globalThis.requestAnimationFrame = (fn) => { counts.asked += 1; if (counts.asked < frames) fn(); return counts.asked; };
  globalThis.cancelAnimationFrame = () => { counts.cancelled += 1; };
  globalThis.getComputedStyle = () => ({ getPropertyValue: () => '' });
  globalThis.addEventListener = () => {};
  globalThis.removeEventListener = () => {};
  Object.defineProperty(globalThis, 'navigator', {
    value: { getGamepads: () => (pad ? [pad] : []) }, configurable: true,
  });

  const tool = (await import('../public/js/tools/gamepad-test.js')).default;
  const root = new MiniNode('div');
  try {
    tool.mount(root);
    return { root, counts, text: textOf(root) };
  } finally {
    root.fire('sak:unmount');
    if (previous.navigator) Object.defineProperty(globalThis, 'navigator', previous.navigator);
    globalThis.requestAnimationFrame = previous.raf;
    globalThis.cancelAnimationFrame = previous.caf;
    globalThis.getComputedStyle = previous.style;
    globalThis.addEventListener = previous.add;
    globalThis.removeEventListener = previous.remove;
    dom.uninstall();
  }
}

test('l’outil se monte, lit la manette et arrête sa boucle en partant', async () => {
  const pad = fakePad({
    buttons: Array.from({ length: 17 }, (_, i) => ({ pressed: i === 0, touched: false, value: i === 6 ? 0.5 : 0 })),
    axes: [0.01, 0.02, 0, 0],
    vibrationActuator: { playEffect: () => Promise.resolve('complete'), effects: ['dual-rumble'] },
  });
  const { counts, text } = await mountTool(pad);
  assert.ok(counts.asked >= 2, 'la boucle a bien tourné');
  assert.equal(counts.cancelled, 1, 'la boucle est annulée au démontage');
  assert.ok(text.includes(FR['gp.stick.left']), 'le stick gauche est nommé');
  assert.ok(text.includes(FR['gp.button.home']), 'la silhouette porte les noms du standard');
  assert.ok(text.includes(FR['gp.identityTitle']));
  assert.ok(text.includes(pad.id), 'la chaîne du pilote est affichée telle quelle');
  assert.ok(text.includes(FR['gp.reading'].split('{')[0].trim()), 'l’état dit quel port est lu');
});

test('sans manette, l’écran demande un appui au lieu de rester vide', async () => {
  const { text } = await mountTool(null);
  assert.ok(text.includes(FR['gp.waitTitle']), 'l’invite est là');
  assert.ok(text.includes(FR['gp.waitBody']));
  assert.ok(text.includes(FR['gp.none']), 'l’état dit qu’aucune manette n’est vue');
  assert.ok(!text.includes(FR['gp.reading'].split('{')[0].trim()), 'aucun port n’est déclaré lu');
});
