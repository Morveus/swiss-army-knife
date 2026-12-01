/* Ratio d'aspect et dimensions : l'arithmétique pure de `lib/aspect.js`.

   On y vérifie ce que l'outil promet — un rapport simplifié, la quatrième
   valeur d'une règle de trois, le recadrage et le remplissage d'un rapport à
   un autre — et ce qu'il refuse : une entrée qui n'en est pas une, une valeur
   hors bornes, un objet piégé. */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  MAX_DIMENSION, MAX_DENOMINATOR, PRESETS,
  presetById, parseDimension, gcd, exactRatio, approximateRatio, simpleRatio,
  matchPreset, describeRatio, solveFourth, convertRatio, resize, formatRatio, roundTo,
} from '../public/js/lib/aspect.js';
import { TOOLS, byId, search } from '../public/js/registry.js';
import { EN } from '../public/js/i18n/en.js';
import { FR } from '../public/js/i18n/fr.js';

const close = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} ≠ ${b}`);

/* ------------------------------ Lecture d'entrée ------------------------------ */

test('parseDimension — les écritures acceptées, et celles qui ne le sont pas', () => {
  assert.equal(parseDimension('1920'), 1920);
  assert.equal(parseDimension(' 1 920 '), 1920);         // espace insécable étroit
  assert.equal(parseDimension('1920'), 1920);
  assert.equal(parseDimension('12,5'), 12.5);            // virgule décimale
  assert.equal(parseDimension('12.5'), 12.5);
  assert.equal(parseDimension(1080), 1080);

  for (const bad of ['', '   ', '0', '-4', '1e3', '0x10', 'NaN', 'Infinity', '4px', '1/2', '..', '3.', null, undefined, {}, [], NaN, Infinity, -1, 0]) {
    assert.equal(parseDimension(bad), null, `accepté à tort : ${String(bad)}`);
  }
  assert.equal(parseDimension(String(MAX_DIMENSION)), MAX_DIMENSION);
  assert.equal(parseDimension(String(MAX_DIMENSION + 1)), null);
  assert.equal(parseDimension('9'.repeat(40)), null);     // borne de longueur
});

test('gcd — cas usuels, zéro et valeurs indéfendables', () => {
  assert.equal(gcd(1920, 1080), 120);
  assert.equal(gcd(17, 5), 1);
  assert.equal(gcd(12, 0), 12);
  assert.equal(gcd(0, 0), 0);
  assert.equal(gcd(-12, 18), 6);
  assert.equal(gcd(NaN, 5), 0);
});

/* --------------------------------- Rapports --------------------------------- */

test('exactRatio — simplification, décimales comprises', () => {
  assert.deepEqual(exactRatio(1920, 1080), { w: 16, h: 9 });
  assert.deepEqual(exactRatio(1280, 1024), { w: 5, h: 4 });
  assert.deepEqual(exactRatio(1.5, 1), { w: 3, h: 2 });
  assert.deepEqual(exactRatio(2560, 1080), { w: 64, h: 27 });
  assert.deepEqual(exactRatio(7, 7), { w: 1, h: 1 });
  assert.equal(exactRatio(0, 10), null);
  assert.equal(exactRatio(10, -1), null);
});

test('approximateRatio — fraction continue bornée', () => {
  assert.deepEqual(approximateRatio(16 / 9), { w: 16, h: 9 });
  assert.deepEqual(approximateRatio(1.85, 100), { w: 37, h: 20 });
  assert.deepEqual(approximateRatio(1 / 3), { w: 1, h: 3 });
  // π : la meilleure fraction sous 1000 est 355/113, et la boucle en sort.
  assert.deepEqual(approximateRatio(Math.PI, 1000), { w: 355, h: 113 });
  assert.equal(approximateRatio(0), null);
  assert.equal(approximateRatio(-2), null);
  assert.equal(approximateRatio(NaN), null);
});

test('simpleRatio — exact quand il est court, approché sinon', () => {
  assert.deepEqual(simpleRatio(1920, 1080), { w: 16, h: 9, approximate: false });
  const odd = simpleRatio(0.3333, 1);
  assert.equal(odd.approximate, true);                    // 3333:10000 est illisible
  assert.deepEqual({ w: odd.w, h: odd.h }, { w: 1, h: 3 });
  assert.ok(odd.h <= MAX_DENOMINATOR);
});

test('matchPreset — reconnaissance à 0,5 % près', () => {
  assert.equal(matchPreset(1920, 1080).id, '16-9');
  assert.equal(matchPreset(3840, 2160).id, '16-9');
  assert.equal(matchPreset(1080, 1920).id, '9-16');
  assert.equal(matchPreset(2560, 1080).id, '21-9');
  assert.equal(matchPreset(1919, 1080).id, '16-9');       // un pixel d'écart reste du 16:9
  assert.equal(matchPreset(1000, 777), null);
  assert.equal(matchPreset(0, 10), null);
});

test('describeRatio — tout ce que l’outil affiche', () => {
  const d = describeRatio('1920', '1080');
  assert.equal(d.status, 'ok');
  assert.deepEqual(d.simple, { w: 16, h: 9, approximate: false });
  close(d.decimal, 16 / 9);
  assert.equal(d.orientation, 'landscape');
  assert.equal(d.preset.id, '16-9');
  close(d.megapixels, 2.0736);

  assert.equal(describeRatio('1080', '1920').orientation, 'portrait');
  assert.equal(describeRatio('512', '512').orientation, 'square');
  assert.equal(describeRatio('abc', '1080').status, 'invalid');
  assert.equal(describeRatio('1920', '0').status, 'invalid');
});

/* ------------------------------ Règle de trois ------------------------------ */

test('solveFourth — la valeur manquante, quelle que soit sa place', () => {
  assert.equal(solveFourth({ w1: 1920, h1: 1080, w2: 1280, h2: '' }).value, 720);
  assert.equal(solveFourth({ w1: 1920, h1: 1080, w2: '', h2: 720 }).value, 1280);
  assert.equal(solveFourth({ w1: '', h1: 1080, w2: 1280, h2: 720 }).value, 1920);
  assert.equal(solveFourth({ w1: 1920, h1: '', w2: 1280, h2: 720 }).value, 1080);

  const r = solveFourth({ w1: 1920, h1: 1080, w2: 1280, h2: undefined });
  assert.equal(r.status, 'ok');
  assert.equal(r.missing, 'h2');
  assert.equal(r.h2, 720);
});

test('solveFourth — refus francs plutôt que résultat faux', () => {
  assert.equal(solveFourth({ w1: 1920, h1: 1080, w2: 1280, h2: 720 }).status, 'complete');
  assert.equal(solveFourth({ w1: 1920, h1: 1080 }).status, 'underdetermined');
  assert.equal(solveFourth({}).status, 'underdetermined');
  assert.equal(solveFourth().status, 'underdetermined');
  assert.equal(solveFourth({ w1: 'douze', h1: 1080, w2: 1280, h2: '' }).status, 'invalid');
  // Un agrandissement qui sortirait des bornes ne rend pas un nombre absurde.
  assert.equal(solveFourth({ w1: 1, h1: 1e7, w2: '', h2: 1e7 }).status, 'ok');
  assert.equal(solveFourth({ w1: 1e7, h1: 1, w2: '', h2: 1e7 }).status, 'invalid');
});

/* --------------------------- D'un rapport à l'autre --------------------------- */

test('convertRatio — recadrage et remplissage d’une source large vers un portrait', () => {
  const r = convertRatio(1920, 1080, 4, 5);
  assert.equal(r.status, 'ok');
  close(r.crop.w, 864);
  close(r.crop.h, 1080);
  close(r.crop.x, 528);
  close(r.crop.y, 0);
  close(r.crop.lost, 0.55);
  close(r.pad.w, 1920);
  close(r.pad.h, 2400);
  close(r.pad.y, 660);
  assert.equal(r.bars, 'topBottom');
});

test('convertRatio — l’autre sens, et le cas où il n’y a rien à faire', () => {
  const up = convertRatio(1080, 1920, 16, 9);
  close(up.crop.w, 1080);
  close(up.crop.h, 607.5);
  close(up.pad.w, 3413.3333333333335, 1e-6);
  assert.equal(up.bars, 'sides');

  const same = convertRatio(1920, 1080, 16, 9);
  close(same.crop.w, 1920);
  close(same.crop.lost, 0);
  close(same.pad.added, 0);
  assert.equal(same.bars, 'none');
});

test('convertRatio — le rapport visé est vérifié comme le reste', () => {
  for (const bad of [[0, 9], [16, 0], [-1, 2], [NaN, 2], ['seize', 9]]) {
    assert.equal(convertRatio(1920, 1080, bad[0], bad[1]).status, 'invalid', String(bad));
  }
  assert.equal(convertRatio('', 1080, 16, 9).status, 'invalid');
  // Le rectangle recadré garde exactement le rapport demandé.
  const r = convertRatio(4000, 3000, 239, 100);
  close(r.crop.w / r.crop.h, 2.39, 1e-9);
  close(r.pad.w / r.pad.h, 2.39, 1e-9);
});

/* -------------------------------- Redimensions -------------------------------- */

test('resize — largeur, hauteur, facteur, plus grand côté', () => {
  assert.deepEqual(resize(1920, 1080, { mode: 'width', value: 1280 }), { status: 'ok', w: 1280, h: 720, scale: 1280 / 1920 });
  close(resize(1920, 1080, { mode: 'height', value: 720 }).w, 1280);
  close(resize(1920, 1080, { mode: 'scale', value: 0.5 }).w, 960);
  close(resize(1080, 1920, { mode: 'longest', value: 960 }).h, 960);
  assert.equal(resize(1920, 1080, { mode: 'nope', value: 2 }).status, 'invalid');
  assert.equal(resize(1920, 1080, { mode: 'width', value: '0' }).status, 'invalid');
  assert.equal(resize(1920, 1080, {}).status, 'invalid');
  assert.equal(resize(1920, 1080).status, 'invalid');
  assert.equal(resize(1920, 1080, { mode: 'scale', value: 1e6 }).status, 'invalid');
});

/* --------------------------------- Affichage --------------------------------- */

test('formatRatio et roundTo', () => {
  assert.equal(formatRatio({ w: 16, h: 9 }), '16:9');
  assert.equal(formatRatio(null), '');
  assert.equal(formatRatio({ w: NaN, h: 9 }), '');
  assert.equal(roundTo(1.23456, 2), 1.23);
  assert.equal(roundTo(1.5, 0), 2);
  // 1,005 n'est pas représentable en binaire : il vaut un cheveu de moins,
  // donc il descend. C'est le comportement de Math.round, pas un défaut d'ici.
  assert.equal(roundTo(1.005, 2), 1);
  assert.equal(roundTo('abc'), 0);
  assert.equal(roundTo(2.5, -3), 3);                      // décimales ramenées dans [0, 10]
});

/* ------------------------------- Entrée hostile ------------------------------- */

test('entrée hostile — rien n’est recopié depuis l’objet reçu', () => {
  const payload = JSON.parse('{"w1":1920,"h1":1080,"w2":1280,"__proto__":{"polluted":true},"constructor":{"x":1}}');
  const r = solveFourth(payload);
  assert.equal(r.status, 'ok');
  assert.equal(r.value, 720);
  assert.equal({}.polluted, undefined);
  assert.equal(Object.prototype.polluted, undefined);
  assert.deepEqual(Object.keys(r).sort(), ['h1', 'h2', 'missing', 'status', 'value', 'w1', 'w2']);
});

test('entrée hostile — chaînes démesurées et valeurs exotiques ne figent rien', () => {
  const t0 = Date.now();
  const monster = '9'.repeat(200000);
  assert.equal(parseDimension(monster), null);
  assert.equal(describeRatio(monster, monster).status, 'invalid');
  assert.equal(convertRatio(monster, '1080', 16, 9).status, 'invalid');
  assert.equal(solveFourth({ w1: monster, h1: 1080, w2: 1280, h2: '' }).status, 'invalid');
  // Un dénominateur absurde est ramené dans ses bornes au lieu de boucler.
  assert.ok(approximateRatio(Math.PI, Infinity).h > 0);
  assert.ok(approximateRatio(Math.PI, -5) !== null);
  assert.ok(Date.now() - t0 < 2000, 'la lecture bornée doit rester instantanée');
});

test('entrée hostile — un identifiant de préréglage forgé ne remonte à rien', () => {
  assert.equal(presetById('__proto__'), null);
  assert.equal(presetById('constructor'), null);
  assert.equal(presetById('toString'), null);
  assert.equal(presetById('16-9').w, 16);
  for (const p of PRESETS) {
    assert.ok(p.w > 0 && p.h > 0 && Number.isInteger(p.w) && Number.isInteger(p.h));
    // L'étiquette est celle du métier : « 21:9 » là où la fraction dit 64:27.
    assert.match(p.label, /^\d+(\.\d+)?:\d+$/);
  }
});

/* ------------------------------ Inscription au catalogue ---------------------- */

test('l’outil est au catalogue, traduit des deux côtés, préréglages compris', () => {
  const tool = byId('aspect-ratio');
  assert.ok(tool, 'absent du registre');
  assert.equal(tool.category, 'av');
  assert.ok(TOOLS.some((x) => x.id === 'aspect-ratio'));
  for (const suffix of ['name', 'desc', 'keywords']) {
    assert.ok(EN[`tool.aspect-ratio.${suffix}`], `manque en anglais : ${suffix}`);
    assert.ok(FR[`tool.aspect-ratio.${suffix}`], `manque en français : ${suffix}`);
  }
  for (const p of PRESETS) {
    assert.ok(EN[`aspect.preset.${p.id}`], `préréglage non traduit en anglais : ${p.id}`);
    assert.ok(FR[`aspect.preset.${p.id}`], `préréglage non traduit en français : ${p.id}`);
  }
});

/* L'outil est rangé en Multimédia et hi-fi, mais il ne sert pas qu'aux écrans :
   recadrer une image en 4:5 pour un réseau social ou retrouver une quatrième
   dimension reste sa raison d'être la plus courante. Le rangement ne doit pas
   le rendre introuvable depuis ce besoin-là. */
test('la recherche le trouve par l’image comme par l’écran, dans les deux langues', () => {
  for (const term of ['recadrage', 'rogner', 'bandes', 'image', 'écran', 'toile', 'diagonale', '16:9',
                      'crop', 'resize', 'screen', 'ratio']) {
    assert.ok(search(term).some((x) => x.id === 'aspect-ratio'), `« ${term} » doit ramener l’outil`);
  }
});

/* Un signet ou un lien partagé ne casse pas parce qu'on a changé de famille. */
test('la route ne dérive pas de la famille', () => {
  const source = readFileSync(new URL('../public/js/registry.js', import.meta.url), 'utf8');
  const load = source.slice(source.indexOf('export function loadTool'));
  assert.ok(!/category/.test(load.slice(0, load.indexOf('\n}'))),
    'le chargement d’un outil ne doit jamais passer par sa famille');
  assert.equal(byId('aspect-ratio').id, 'aspect-ratio', 'l’identifiant, donc #/aspect-ratio, ne bouge pas');
});
