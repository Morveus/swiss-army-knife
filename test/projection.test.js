/* Vidéoprojection : la géométrie, et ce qui casse quand la saisie ment.

   La partie « calcul » est triviale — trois divisions — et c'est justement
   pour cela qu'elle se refait de tête, mal. Ces tests l'épinglent sur des
   valeurs vérifiables à la main, puis s'attaquent au reste : plage inversée,
   rapport nul, format libre absurde, et une entrée franchement hostile. */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  ASPECTS, RESOLUTIONS, DEFAULTS, MODES, CM_PER_INCH, MAX_LENGTH_CM,
  parseNumber, normalizeRange, resolveAspect, aspectById, resolutionById,
  imageFromWidth, imageFromDiagonal, lengths, throwRatioOf,
  verticalGeometry, pixelDensity, screenLuminance, nearestStandardDiagonal,
  imageFromDistance, distanceFromImage, throwFromDistanceAndImage,
  compute, roundTo,
} from '../public/js/lib/projection.js';
import { TOOLS, byId } from '../public/js/registry.js';
import { EN } from '../public/js/i18n/en.js';
import { FR } from '../public/js/i18n/fr.js';

const close = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} ≠ ${b}`);

/* ------------------------------ La lecture ------------------------------ */

test('parseNumber — décimales, virgule, séparateurs, et refus francs', () => {
  assert.equal(parseNumber('3,2', { max: 100 }), 3.2);
  assert.equal(parseNumber('3.2', { max: 100 }), 3.2);
  assert.equal(parseNumber('1 200', { max: 1e5 }), 1200);
  assert.equal(parseNumber(2.5, { max: 10 }), 2.5);
  assert.equal(parseNumber('+4', { max: 10 }), 4);

  // Ni exposant, ni hexadécimal, ni infini, ni chaîne interminable.
  for (const hostile of ['1e309', '1e3', '0x10', 'Infinity', 'NaN', '', '  ', '2,5,5', '9'.repeat(40), null, undefined, {}, []]) {
    assert.equal(parseNumber(hostile, { max: 1e9 }), null, `${String(hostile)} aurait dû être refusé`);
  }

  // Le signe n'est accepté que là où il a un sens.
  assert.equal(parseNumber('-8', { min: -300, max: 300 }), null);
  assert.equal(parseNumber('-8', { min: -300, max: 300, signed: true }), -8);

  // Les bornes sont fermes des deux côtés.
  assert.equal(parseNumber('0', { min: 0.1, max: 20 }), null);
  assert.equal(parseNumber('21', { min: 0.1, max: 20 }), null);
});

test('normalizeRange — une plage inversée se réordonne, elle ne se refuse pas', () => {
  const r = normalizeRange(1.6, 1.2);
  assert.deepEqual([r.min, r.max, r.swapped, r.single], [1.2, 1.6, true, false]);
  const straight = normalizeRange(1.2, 1.6);
  assert.deepEqual([straight.min, straight.max, straight.swapped], [1.2, 1.6, false]);
  const single = normalizeRange(1.5, 1.5);
  assert.deepEqual([single.min, single.max, single.single], [1.5, 1.5, true]);
  assert.equal(normalizeRange('x', 1), null);
});

test('resolveAspect — préréglages connus, format libre borné', () => {
  close(resolveAspect('16-9').decimal, 16 / 9);
  close(resolveAspect('235-100').decimal, 2.35);
  close(resolveAspect('240-100').decimal, 2.4);
  assert.equal(resolveAspect('16-9').id, '16-9');

  // Un identifiant inconnu n'est pas silencieusement remplacé.
  assert.equal(resolveAspect('nope'), null);
  assert.equal(resolveAspect('__proto__'), null);
  assert.equal(aspectById('constructor'), null);
  assert.equal(resolutionById('toString'), null);

  close(resolveAspect('custom', '2,35', '1').decimal, 2.35);
  for (const [w, hh] of [['0', '1'], ['1', '0'], ['-16', '9'], ['500', '1'], ['1', '500'], ['x', '9']]) {
    assert.equal(resolveAspect('custom', w, hh), null, `${w}:${hh} aurait dû être refusé`);
  }
});

/* ---------------------------- La géométrie ---------------------------- */

test('imageFromWidth / imageFromDiagonal — aller-retour exact', () => {
  const a = resolveAspect('16-9');
  const img = imageFromWidth(200, a);
  close(img.h, 112.5);
  close(img.diag, Math.hypot(200, 112.5));

  const back = imageFromDiagonal(img.diag, a);
  close(back.w, 200, 1e-9);
  close(back.h, 112.5, 1e-9);

  // Une diagonale de 100″ en 16:9 fait 221,4 cm de large : la valeur qu'on
  // retrouve sur toutes les fiches de toiles.
  const screen = imageFromDiagonal(100 * CM_PER_INCH, a);
  close(roundTo(screen.w, 1), 221.4);
  close(roundTo(screen.h, 1), 124.5);

  assert.equal(imageFromWidth(0, a), null);
  assert.equal(imageFromWidth(-1, a), null);
  assert.equal(imageFromWidth(100, null), null);
  assert.equal(imageFromDiagonal(0, a), null);
});

test('lengths — les trois unités, systématiquement', () => {
  const l = lengths(254);
  close(l.cm, 254); close(l.m, 2.54); close(l.inch, 100);
  assert.equal(lengths('x'), null);
});

test('throwRatioOf — distance ÷ largeur, et le zéro refusé', () => {
  close(throwRatioOf(320, 200), 1.6);
  assert.equal(throwRatioOf(320, 0), null);
  assert.equal(throwRatioOf(0, 200), null);
  assert.equal(throwRatioOf(-320, 200), null);
});

test('verticalGeometry — 0 % centre, 50 % pose le bord bas sur l’axe', () => {
  const centered = verticalGeometry({ imageHeightCm: 100, lensHeightCm: 120, shiftPercent: 0 });
  close(centered.center, 120); close(centered.bottom, 70); close(centered.top, 170);

  const half = verticalGeometry({ imageHeightCm: 100, lensHeightCm: 120, shiftPercent: 50 });
  close(half.bottom, 120);
  close(half.top, 220);

  // Un décalage négatif fait descendre l'image — et le signale si elle
  // passe sous le sol.
  const down = verticalGeometry({ imageHeightCm: 100, lensHeightCm: 40, shiftPercent: -30 });
  close(down.bottom, -40);
  assert.equal(down.belowFloor, true);

  assert.equal(verticalGeometry({ imageHeightCm: 0, lensHeightCm: 1, shiftPercent: 0 }), null);
  assert.equal(verticalGeometry({ imageHeightCm: 100, lensHeightCm: NaN, shiftPercent: 0 }), null);
});

test('pixelDensity — pas de pixel et recul limite d’un œil de 10/10', () => {
  const image = imageFromWidth(200, resolveAspect('16-9'));
  const d = pixelDensity(image, resolutionById('1080p'));
  close(d.pitchMm, (200 / 1920) * 10);
  close(d.ppi, 1920 / (200 / CM_PER_INCH));
  close(d.minDistanceCm, (200 / 1920) * 3438);

  // Deux fois plus de pixels sur la même image : deux fois plus fin, et un
  // recul limite deux fois plus court.
  const uhd = pixelDensity(image, resolutionById('4k'));
  close(uhd.minDistanceCm, d.minDistanceCm / 2, 1e-9);

  assert.equal(pixelDensity(null, resolutionById('4k')), null);
  assert.equal(pixelDensity(image, null), null);
});

test('screenLuminance — lumens, surface, gain, et le repère qualitatif', () => {
  const image = imageFromWidth(200, resolveAspect('16-9'));   // 2,25 m²
  const l = screenLuminance({ lumens: 2000, gain: 1, image });
  close(l.areaM2, 2.25, 1e-9);
  close(l.lux, 2000 / 2.25, 1e-9);
  close(l.nits, (2000 / 2.25) / Math.PI, 1e-9);
  close(l.footLamberts, l.nits / 3.426, 1e-9);

  // Le gain multiplie la luminance, il ne crée pas de lumens.
  const gained = screenLuminance({ lumens: 2000, gain: 2, image });
  close(gained.nits, l.nits * 2, 1e-9);

  const levels = (lumens) => screenLuminance({ lumens, gain: 1, image }).level;
  assert.equal(levels(150), 'dim');          // < 34 cd/m²
  assert.equal(levels(500), 'darkRoom');     // 34 – 103
  assert.equal(levels(1000), 'litRoom');     // 103 – 240
  assert.equal(levels(3000), 'bright');      // > 240

  assert.equal(screenLuminance({ lumens: 0, gain: 1, image }), null);
  assert.equal(screenLuminance({ lumens: 2000, gain: 0, image }), null);
  assert.equal(screenLuminance({ lumens: 2000, gain: 1, image: null }), null);
});

test('nearestStandardDiagonal — un repère d’achat, avec son écart', () => {
  const n = nearestStandardDiagonal(118);
  assert.equal(n.inches, 120);
  close(n.delta, 2);
  assert.equal(nearestStandardDiagonal(100).inches, 100);
  assert.equal(nearestStandardDiagonal(1000).inches, 300);
  assert.equal(nearestStandardDiagonal(0), null);
  assert.equal(nearestStandardDiagonal(-5), null);
});

/* ----------------------------- Les trois modes ---------------------------- */

test('imageFromDistance — le rapport le plus court fait la plus grande image', () => {
  const a = resolveAspect('16-9');
  const r = imageFromDistance(320, normalizeRange(1.2, 1.6), a);
  assert.equal(r.status, 'ok');
  close(r.large.w, 320 / 1.2);
  close(r.small.w, 320 / 1.6);
  assert.ok(r.large.diag > r.small.diag);

  assert.equal(imageFromDistance(0, normalizeRange(1.2, 1.6), a).reason, 'distance');
  assert.equal(imageFromDistance(-320, normalizeRange(1.2, 1.6), a).reason, 'distance');
  assert.equal(imageFromDistance(320, normalizeRange(0, 1.6), a).reason, 'throw');
  assert.equal(imageFromDistance(320, normalizeRange(1.2, 1.6), null).reason, 'aspect');
});

test('distanceFromImage — la plage de recul est celle du zoom', () => {
  const a = resolveAspect('16-9');
  const r = distanceFromImage(100 * CM_PER_INCH, normalizeRange(1.2, 1.6), a);
  assert.equal(r.status, 'ok');
  close(r.min, r.image.w * 1.2, 1e-9);
  close(r.max, r.image.w * 1.6, 1e-9);

  // Rapport unique : un résultat unique, pas une plage large de zéro.
  const fixed = distanceFromImage(100 * CM_PER_INCH, normalizeRange(1.5, 1.5), a);
  assert.equal(fixed.single, true);
  close(fixed.min, fixed.max, 1e-9);

  assert.equal(distanceFromImage(0, normalizeRange(1.2, 1.6), a).reason, 'diagonal');
  assert.equal(distanceFromImage(254, normalizeRange(1.2, 1.6), null).reason, 'aspect');
});

test('throwFromDistanceAndImage — le rapport à aller chercher', () => {
  const a = resolveAspect('16-9');
  const image = imageFromDiagonal(100 * CM_PER_INCH, a);
  const r = throwFromDistanceAndImage(image.w * 1.5, 100 * CM_PER_INCH, a);
  assert.equal(r.status, 'ok');
  close(r.ratio, 1.5, 1e-9);

  assert.equal(throwFromDistanceAndImage(0, 254, a).reason, 'distance');
  assert.equal(throwFromDistanceAndImage(300, 0, a).reason, 'diagonal');
});

/* --------------------------------- compute -------------------------------- */

test('compute — les valeurs par défaut donnent une installation plausible', () => {
  const r = compute(DEFAULTS);
  assert.equal(r.status, 'ok');
  assert.equal(r.mode, 'distance');

  // 3,20 m de recul, rapport 1,2 à 1,6 : de 2,00 m à 2,67 m de large.
  close(roundTo(r.imageSmall.w, 1), 200);
  close(roundTo(r.imageLarge.w, 1), 266.7);
  assert.equal(r.bounded, true);
  assert.equal(r.image, r.imageLarge);

  // Toutes les mesures dérivées suivent.
  assert.ok(r.geometry.top > r.geometry.bottom);
  assert.ok(r.density.ppi > 0);
  assert.ok(r.light.nits > 0);
  assert.equal(r.nearest.inches, 120);
});

test('compute — les trois modes se répondent', () => {
  const base = { ...DEFAULTS, throwMin: '1,5', throwMax: '1,5' };

  const fromDistance = compute({ ...base, mode: 'distance', distanceM: '3' });
  // Arrondie comme la saisirait quelqu'un : le parseur n'accepte pas
  // vingt décimales, et l'aller-retour doit tenir quand même.
  const diagIn = roundTo(fromDistance.image.diag / CM_PER_INCH, 4);

  // La même diagonale, remise en entrée, redonne le recul de départ.
  const fromDiagonal = compute({ ...base, mode: 'diagonal', diagonalIn: String(diagIn) });
  close(fromDiagonal.distance.min, 300, 1e-2);
  close(fromDiagonal.distance.max, 300, 1e-2);

  // Et le mode « rapport » retrouve le rapport unique de départ.
  const fromBoth = compute({ ...base, mode: 'ratio', distanceM: '3', diagonalIn: String(diagIn) });
  close(fromBoth.ratio.min, 1.5, 1e-4);
  assert.equal(fromBoth.reachable, true);

  // Un rapport hors de la plage saisie est signalé, pas corrigé.
  const out = compute({ ...DEFAULTS, mode: 'ratio', distanceM: '6', diagonalIn: '100' });
  assert.equal(out.status, 'ok');
  assert.equal(out.reachable, false);
});

test('compute — rapport unique : un résultat unique, pas une plage de zéro', () => {
  const r = compute({ ...DEFAULTS, throwMin: '1,4', throwMax: '1,4' });
  assert.equal(r.range.single, true);
  assert.equal(r.bounded, false);
  close(r.imageSmall.w, r.imageLarge.w, 1e-9);
});

test('compute — plage de zoom inversée : réordonnée, jamais refusée', () => {
  const swapped = compute({ ...DEFAULTS, throwMin: '1,6', throwMax: '1,2' });
  const straight = compute({ ...DEFAULTS, throwMin: '1,2', throwMax: '1,6' });
  assert.equal(swapped.status, 'ok');
  assert.equal(swapped.range.swapped, true);
  close(swapped.imageLarge.w, straight.imageLarge.w, 1e-9);
  close(swapped.imageSmall.w, straight.imageSmall.w, 1e-9);
});

test('compute — les cas limites rendent un motif, pas une exception', () => {
  const cases = [
    [{ distanceM: '0' }, 'distance'],
    [{ distanceM: '-3' }, 'distance'],
    [{ distanceM: 'abc' }, 'distance'],
    [{ throwMin: '0' }, 'throw'],
    [{ throwMin: '-1,2' }, 'throw'],
    [{ throwMax: '99' }, 'throw'],
    [{ aspect: 'custom', customW: '0', customH: '9' }, 'aspect'],
    [{ aspect: 'custom', customW: '-16', customH: '9' }, 'aspect'],
    [{ aspect: 'custom', customW: '1000', customH: '1' }, 'aspect'],
    [{ aspect: 'inconnu' }, 'aspect'],
  ];
  for (const [patch, reason] of cases) {
    const r = compute({ ...DEFAULTS, ...patch });
    assert.equal(r.status, 'invalid', `${JSON.stringify(patch)} aurait dû être refusé`);
    assert.equal(r.reason, reason, JSON.stringify(patch));
  }

  const noDiagonal = compute({ ...DEFAULTS, mode: 'diagonal', diagonalIn: '' });
  assert.equal(noDiagonal.reason, 'diagonal');

  // Une longueur au-delà de la borne est refusée plutôt qu'arrondie.
  assert.equal(compute({ ...DEFAULTS, distanceM: String(MAX_LENGTH_CM) }).status, 'invalid');
});

test('compute — entrée hostile : rien n’est recopié, rien ne pollue', () => {
  // Ce que rendrait un `localStorage` trafiqué : des clés dangereuses, des
  // types inattendus, une chaîne interminable, un objet piégé.
  const hostile = JSON.parse(`{
    "mode": "__proto__",
    "distanceM": "3,2",
    "aspect": "constructor",
    "customW": "16",
    "customH": "9",
    "throwMin": "1,2",
    "throwMax": "1,6",
    "shiftPct": "8",
    "lensHeightCm": "100",
    "resolution": "prototype",
    "lumens": "2500",
    "gain": "1",
    "__proto__": { "polluted": "oui" },
    "toString": "nope"
  }`);

  const r = compute(hostile);
  assert.equal(r.status, 'invalid');
  assert.equal(r.reason, 'aspect');                // « constructor » n'est pas un format
  assert.equal(r.mode, 'distance');                // un mode inconnu retombe sur le défaut
  assert.equal({}.polluted, undefined, 'Object.prototype a été pollué');

  // Une résolution inconnue ne devient jamais une résolution par défaut
  // silencieuse : la densité manque, franchement.
  const noRes = compute({ ...DEFAULTS, resolution: 'prototype' });
  assert.equal(noRes.status, 'ok');
  assert.equal(noRes.resolution, null);
  assert.equal(noRes.density, null);

  // Les objets et fonctions passés à la place d'une chaîne sont refusés.
  for (const junk of [{}, [], () => 1, Symbol('x'), 10n]) {
    assert.equal(compute({ ...DEFAULTS, distanceM: junk }).status, 'invalid');
  }

  // Et une chaîne d'un mégaoctet ne fait pas travailler le parseur.
  const huge = '9'.repeat(1_000_000);
  const started = Date.now();
  assert.equal(compute({ ...DEFAULTS, distanceM: huge }).status, 'invalid');
  assert.ok(Date.now() - started < 500, 'la lecture d’une entrée démesurée doit être immédiate');
});

test('roundTo — arrondi borné, sans notation exponentielle', () => {
  assert.equal(roundTo(2.666666, 2), 2.67);
  assert.equal(roundTo(2.5, 0), 3);
  assert.equal(roundTo('x'), 0);
  assert.equal(roundTo(1.23456789, 99), 1.23456789);
});

/* ------------------------------- Le catalogue ------------------------------ */

test('catalogue — l’outil est déclaré et traduit dans les deux langues', () => {
  const tool = byId('projection');
  assert.ok(tool, 'projection absent du registre');
  assert.equal(tool.category, 'av');
  assert.equal(tool.icon, 'monitor');
  assert.equal(new Set(TOOLS.map((x) => x.id)).size, TOOLS.length);

  for (const suffix of ['name', 'desc', 'keywords']) {
    assert.ok(EN[`tool.projection.${suffix}`], `manque en anglais : ${suffix}`);
    assert.ok(FR[`tool.projection.${suffix}`], `manque en français : ${suffix}`);
  }

  // Chaque préréglage, chaque résolution et chaque repère de lumière a son
  // intitulé des deux côtés : un menu à demi traduit est un menu cassé.
  const keys = [
    ...ASPECTS.map((a) => `proj.aspect.${a.id}`),
    ...RESOLUTIONS.map((r) => `proj.resolution.${r.id}`),
    ...MODES.map((m) => `proj.mode.${m}`),
    ...MODES.map((m) => `proj.result.${m}`),
    ...['dim', 'darkRoom', 'litRoom', 'bright'].map((l) => `proj.light.${l}`),
    ...['distance', 'diagonal', 'throw', 'aspect'].map((r) => `proj.invalid.${r}`),
    'proj.aspect.custom',
  ];
  for (const key of keys) {
    assert.ok(EN[key], `${key} manque en anglais`);
    assert.ok(FR[key], `${key} manque en français`);
  }
});

test('catalogue — toutes les clés d’interface de l’outil existent des deux côtés', () => {
  const src = readFileSync(new URL('../public/js/tools/projection.js', import.meta.url), 'utf8');
  // Les clés littérales passées à `t(…)` ; celles construites par gabarit
  // (`proj.aspect.${id}`) sont couvertes par le test précédent.
  const keys = new Set([...src.matchAll(/\bt\('(proj\.[\w.-]+)'/g)].map((m) => m[1]));
  assert.ok(keys.size > 30, `trop peu de clés relevées : ${keys.size}`);
  for (const key of keys) {
    assert.ok(FR[key], `${key} manque en français`);
    assert.ok(EN[key], `${key} manque en anglais`);
  }
});
