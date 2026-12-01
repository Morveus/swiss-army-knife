/* Convertisseur d'unités : la logique pure de `js/lib/units.js`.

   Trois choses sont vérifiées ici, et ce sont les trois endroits où un
   convertisseur se trompe en silence : les facteurs eux-mêmes (une table de
   135 unités se relit mal, on la teste), la précision des flottants (100 cm
   doivent faire 1 m *exactement*, pas 0,9999999999999999), et les échelles
   affines, où l'erreur classique est d'appliquer le rapport sans le décalage.

   S'y ajoute l'entrée hostile : ce qui est saisi ou relu du localStorage peut
   être n'importe quoi, y compris `__proto__`. */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  FAMILIES, MAX_INPUT, MAX_EXPONENT, UnitError,
  convert, convertAll, parseNumber, formatValue,
  familyById, familyName, unitByKey, unitKey, unitName, searchUnits,
} from '../public/js/lib/units.js';
import { EN } from '../public/js/i18n/en.js';
import { FR } from '../public/js/i18n/fr.js';
import { TOOLS } from '../public/js/registry.js';
import { setLang } from '../public/js/i18n.js';

setLang('fr');

const keys = FAMILIES.flatMap((f) => f.units.map((u) => unitKey(f.id, u.id)));

/* ------------------------------ La catalogue ------------------------------ */

test('catalogue — les familles demandées, des identifiants uniques, des facteurs sains', () => {
  const ids = FAMILIES.map((f) => f.id);
  for (const wanted of ['length', 'mass', 'volume', 'area', 'temperature', 'speed',
    'pressure', 'energy', 'power', 'angle', 'duration', 'data']) {
    assert.ok(ids.includes(wanted), `famille manquante : ${wanted}`);
  }
  assert.equal(new Set(ids).size, ids.length, 'famille en double');
  assert.equal(new Set(keys).size, keys.length, 'unité en double');

  for (const family of FAMILIES) {
    assert.ok(family.units.length >= 4, `famille trop pauvre : ${family.id}`);
    for (const u of family.units) {
      assert.ok(Number.isFinite(u.n) && u.n > 0, `${family.id}.${u.id} : n invalide`);
      assert.ok(Number.isFinite(u.d) && u.d > 0, `${family.id}.${u.id} : d invalide`);
      assert.ok(typeof u.symbol === 'string' && u.symbol.length > 0, `${family.id}.${u.id} : symbole vide`);
    }
    // Chaque famille contient son unité de base, de facteur 1.
    assert.ok(family.units.some((u) => u.n === u.d && !u.off), `${family.id} : pas d'unité de base`);
    // …et l'unité proposée par défaut existe bel et bien.
    assert.ok(unitByKey(unitKey(family.id, family.pick)), `${family.id} : unité par défaut introuvable`);
  }
});

test('catalogue — tout est traduit des deux côtés', () => {
  for (const family of FAMILIES) {
    assert.ok(EN[`unitfam.${family.id}`], `famille ${family.id} : anglais manquant`);
    assert.ok(FR[`unitfam.${family.id}`], `famille ${family.id} : français manquant`);
    for (const u of family.units) {
      const key = `unitname.${family.id}.${u.id}`;
      assert.ok(EN[key], `${key} : anglais manquant`);
      assert.ok(FR[key], `${key} : français manquant`);
    }
  }
  assert.ok(TOOLS.some((x) => x.id === 'unit-convert'), 'outil absent du registre');
  assert.equal(familyName('length'), FR['unitfam.length']);
  assert.equal(unitName('data', 'kib'), FR['unitname.data.kib']);
});

/* ------------------------- Conversions et précision ------------------------ */

test('longueur — les conversions décimales tombent juste, au bit près', () => {
  assert.equal(convert(100, 'length.cm', 'length.m'), 1);
  assert.equal(convert(1, 'length.m', 'length.mm'), 1000);
  assert.equal(convert(3, 'length.m', 'length.cm'), 300);
  assert.equal(convert(2.5, 'length.km', 'length.m'), 2500);
  assert.equal(convert(1, 'length.in', 'length.cm'), 2.54);
  assert.equal(convert(1, 'length.ft', 'length.in'), 12);
  assert.equal(convert(1, 'length.yd', 'length.ft'), 3);
  assert.equal(convert(1, 'length.mi', 'length.ft'), 5280);
  assert.equal(convert(1, 'length.nmi', 'length.m'), 1852);
  // 0,1 + 0,2 ≠ 0,3 en flottant ; ici la même échelle doit rester exacte.
  assert.equal(convert(0.3, 'length.m', 'length.mm'), 300);
});

test('masse, volume, surface — les valeurs de référence', () => {
  assert.equal(convert(1, 'mass.kg', 'mass.g'), 1000);
  assert.equal(convert(1, 'mass.t', 'mass.kg'), 1000);
  assert.equal(convert(1, 'mass.lb', 'mass.kg'), 0.45359237);
  assert.equal(convert(16, 'mass.oz', 'mass.lb'), 1);
  assert.equal(convert(1, 'mass.st', 'mass.lb'), 14);

  assert.equal(convert(1, 'volume.l', 'volume.ml'), 1000);
  assert.equal(convert(1, 'volume.m3', 'volume.l'), 1000);
  assert.equal(convert(1, 'volume.gal_us', 'volume.l'), 3.785411784);
  assert.equal(convert(1, 'volume.gal_uk', 'volume.l'), 4.54609);
  assert.equal(convert(2, 'volume.pt_us', 'volume.qt_us'), 1);

  assert.equal(convert(1, 'area.ha', 'area.m2'), 10000);
  assert.equal(convert(1, 'area.km2', 'area.ha'), 100);
  assert.equal(convert(1, 'area.m2', 'area.cm2'), 10000);
  assert.ok(Math.abs(convert(1, 'area.acre', 'area.m2') - 4046.8564224) < 1e-9);
});

test('température — l’échelle affine, décalage compris', () => {
  assert.equal(convert(0, 'temperature.c', 'temperature.k'), 273.15);
  assert.equal(convert(100, 'temperature.c', 'temperature.f'), 212);
  assert.equal(convert(0, 'temperature.c', 'temperature.f'), 32);
  assert.equal(convert(37, 'temperature.c', 'temperature.f'), 98.6);
  assert.equal(convert(-40, 'temperature.c', 'temperature.f'), -40);
  assert.equal(convert(-40, 'temperature.f', 'temperature.c'), -40);
  assert.equal(convert(0, 'temperature.k', 'temperature.c'), -273.15);
  assert.equal(convert(0, 'temperature.k', 'temperature.f'), -459.67);
  assert.equal(convert(0, 'temperature.k', 'temperature.r'), 0);
  assert.equal(convert(491.67, 'temperature.r', 'temperature.k'), 273.15);
  assert.equal(convert(100, 'temperature.c', 'temperature.re'), 80);
  assert.equal(convert(0, 'temperature.re', 'temperature.c'), 0);

  // Le piège : un écart n'est pas une température. 10 °C de plus valent 18 °F
  // de plus, mais 10 °C valent 50 °F — c'est le décalage qui fait la différence.
  assert.notEqual(convert(10, 'temperature.c', 'temperature.f'), 18);
  assert.equal(convert(10, 'temperature.c', 'temperature.f'), 50);
});

test('vitesse, pression, énergie, puissance, angle, durée', () => {
  assert.equal(convert(3.6, 'speed.kmh', 'speed.mps'), 1);
  assert.equal(convert(1, 'speed.kn', 'speed.kmh'), 1.852);
  assert.equal(convert(1, 'pressure.bar', 'pressure.pa'), 100000);
  assert.equal(convert(1, 'pressure.atm', 'pressure.pa'), 101325);
  assert.equal(convert(760, 'pressure.torr', 'pressure.atm'), 1);
  assert.equal(convert(1, 'energy.kwh', 'energy.j'), 3600000);
  assert.equal(convert(1, 'energy.kcal', 'energy.cal'), 1000);
  assert.equal(convert(1, 'energy.cal', 'energy.j'), 4.184);
  assert.equal(convert(1, 'power.kw', 'power.w'), 1000);
  assert.ok(Math.abs(convert(1, 'power.ps', 'power.w') - 735.49875) < 1e-9);

  // π n'est pas représentable : 180° valent Math.PI à l'arrondi de nettoyage près.
  assert.ok(Math.abs(convert(180, 'angle.deg', 'angle.rad') - Math.PI) < 1e-13);
  assert.equal(convert(1, 'angle.turn', 'angle.deg'), 360);
  assert.equal(convert(1, 'angle.deg', 'angle.arcmin'), 60);
  assert.equal(convert(1, 'angle.arcmin', 'angle.arcsec'), 60);
  assert.equal(convert(400, 'angle.grad', 'angle.turn'), 1);

  assert.equal(convert(1, 'duration.h', 'duration.s'), 3600);
  assert.equal(convert(1, 'duration.d', 'duration.h'), 24);
  assert.equal(convert(1, 'duration.wk', 'duration.d'), 7);
  assert.equal(convert(1500, 'duration.ms', 'duration.s'), 1.5);
});

test('données — décimal et binaire sont deux échelles, jamais mélangées', () => {
  assert.equal(convert(1, 'data.kb', 'data.b'), 1000);
  assert.equal(convert(1, 'data.kib', 'data.b'), 1024);
  assert.notEqual(convert(1, 'data.kb', 'data.b'), convert(1, 'data.kib', 'data.b'));
  assert.equal(convert(1, 'data.gib', 'data.mib'), 1024);
  assert.equal(convert(1, 'data.gb', 'data.mb'), 1000);
  assert.equal(convert(1, 'data.b', 'data.bit'), 8);
  assert.equal(convert(1, 'data.kbit', 'data.b'), 125);
  // Le fameux « disque de 1 To » : 931,32… Gio.
  assert.ok(Math.abs(convert(1, 'data.tb', 'data.gib') - 931.3225746154785) < 1e-9);
  assert.equal(convert(1, 'data.tib', 'data.gib'), 1024);
});

test('conversion — aller-retour stable sur toute la table', () => {
  for (const family of FAMILIES) {
    for (const a of family.units) {
      for (const b of family.units) {
        const from = unitKey(family.id, a.id);
        const to = unitKey(family.id, b.id);
        for (const v of [1, 42, 0.125, -7.5]) {
          const there = convert(v, from, to);
          const back = convert(there, to, from);
          assert.ok(Number.isFinite(there), `${from} → ${to} non fini`);
          const drift = Math.abs(back - v) / Math.max(1, Math.abs(v));
          assert.ok(drift < 1e-9, `${from} ⇄ ${to} dérive de ${drift}`);
        }
      }
    }
  }
});

test('conversion — identité, famille étrangère et unité inconnue', () => {
  assert.equal(convert(12.5, 'length.m', 'length.m'), 12.5);
  assert.equal(convert(0, 'temperature.c', 'temperature.c'), 0);
  assert.throws(() => convert(1, 'length.m', 'mass.kg'), UnitError);
  assert.throws(() => convert(1, 'length.m', 'length.parsecs'), UnitError);
  assert.throws(() => convert(Number.NaN, 'length.m', 'length.km'), UnitError);
  assert.throws(() => convert(Number.POSITIVE_INFINITY, 'length.m', 'length.km'), UnitError);
  assert.throws(() => convert('1', 'length.m', 'length.km'), UnitError);
});

test('convertAll — toute la famille, l’unité de départ comprise', () => {
  const all = convertAll(1, 'length.m');
  assert.equal(all.length, familyById('length').units.length);
  assert.equal(all.find((x) => x.key === 'length.m').value, 1);
  assert.equal(all.find((x) => x.key === 'length.cm').value, 100);
  assert.equal(all.find((x) => x.key === 'length.km').value, 0.001);
  assert.throws(() => convertAll(1, 'nowhere.nothing'), UnitError);
});

/* --------------------------------- Saisie --------------------------------- */

test('parseNumber — ce qu’un humain écrit', () => {
  assert.equal(parseNumber('42'), 42);
  assert.equal(parseNumber(' -3.5 '), -3.5);
  assert.equal(parseNumber('1,5'), 1.5);              // virgule décimale
  assert.equal(parseNumber('1 234,5'), 1234.5);       // espace de milliers
  assert.equal(parseNumber('1_000'), 1000);
  assert.equal(parseNumber('1,234.5'), 1234.5);       // virgule de milliers
  assert.equal(parseNumber('.5'), 0.5);
  assert.equal(parseNumber('2e3'), 2000);
  assert.equal(parseNumber('+7'), 7);
  assert.equal(parseNumber('0'), 0);
});

test('parseNumber — refuse proprement, sans NaN qui se propage', () => {
  for (const bad of ['', '   ', 'abc', '1.2.3', '12px', '1e', 'e5', '--1', 'Infinity',
    'NaN', '0x10', '1/0', '٣', '1e999', '<script>', 'javascript:1']) {
    assert.throws(() => parseNumber(bad), UnitError, `accepté à tort : ${JSON.stringify(bad)}`);
  }
  assert.throws(() => parseNumber('1'.repeat(MAX_INPUT + 1)), UnitError);
  assert.throws(() => parseNumber(`1e${MAX_EXPONENT + 1}`), UnitError);
  assert.equal(parseNumber(`1e${MAX_EXPONENT - 8}`), 1e300);
  assert.throws(() => parseNumber(null), UnitError);
  assert.throws(() => parseNumber(undefined), UnitError);
});

test('parseNumber — une entrée démesurée est refusée sans y passer la journée', () => {
  const started = Date.now();
  assert.throws(() => parseNumber('9'.repeat(200000)), UnitError);
  assert.throws(() => parseNumber(`${'('.repeat(50000)}1`), UnitError);
  assert.ok(Date.now() - started < 500, 'la borne de taille doit couper avant tout traitement');
});

test('formatValue — lisible, et recollable comme un nombre', () => {
  assert.equal(formatValue(0), '0');
  assert.equal(formatValue(1), '1');
  assert.equal(formatValue(1000), '1000');
  assert.equal(formatValue(0.001), '0.001');
  assert.equal(formatValue(convert(1, 'length.km', 'length.mi')), '0.621371192237');
  assert.equal(formatValue(Number.NaN), '-');
  assert.equal(formatValue(Number.POSITIVE_INFINITY), '-');
  // Ce que la valeur affichée doit garantir : elle se relit comme un nombre.
  for (const v of [1234.5, 1e-9, 6.02e23, -273.15]) {
    assert.equal(parseNumber(formatValue(v)), Number(formatValue(v)));
  }
});

/* ----------------------------- Entrée hostile ----------------------------- */

test('entrée hostile — aucune clé ne pollue le prototype', () => {
  for (const evil of ['__proto__', 'constructor', 'prototype', 'toString',
    'length.__proto__', '__proto__.polluted', 'constructor.prototype']) {
    assert.equal(unitByKey(evil), null, `résolu à tort : ${evil}`);
    assert.equal(familyById(evil), null, `résolu à tort : ${evil}`);
    assert.throws(() => convert(1, evil, 'length.m'), UnitError);
    assert.throws(() => convertAll(1, evil), UnitError);
  }
  assert.equal({}.polluted, undefined);
  assert.equal(Object.prototype.polluted, undefined);

  // Un objet forgé à la place d'une clé ne doit pas se faire passer pour une unité.
  const forged = JSON.parse('{"__proto__": {"polluted": 1}, "n": 1, "d": 1}');
  assert.equal(unitByKey(forged), null);
  assert.equal({}.polluted, undefined);
});

test('entrée hostile — la recherche est bornée et ne compile rien', () => {
  const started = Date.now();
  for (const evil of ['(((((((((', '.*.*.*.*.*.*.*.*.*.*b', '[', '\\', '$^',
    'a'.repeat(100000), ' ', '<img src=x onerror=1>']) {
    const found = searchUnits(evil);
    assert.ok(Array.isArray(found), 'la recherche doit toujours rendre une liste');
    assert.ok(found.length <= 60);
  }
  assert.ok(Date.now() - started < 1000, 'aucune de ces requêtes ne doit ramer');
});

test('recherche — par symbole, par nom, dans les deux langues, par famille', () => {
  const has = (q, key, opts) => searchUnits(q, opts).some((x) => x.key === key);
  assert.ok(has('km', 'length.km'));
  assert.ok(has('kilomètre', 'length.km'));
  assert.ok(has('kilometre', 'length.km'));   // anglais alors que l'interface est en français
  assert.ok(has('octet', 'data.b'));
  assert.ok(has('byte', 'data.b'));
  assert.ok(has('gio', 'data.gib'));
  assert.ok(has('psi', 'pressure.psi'));
  assert.ok(has('celsius', 'temperature.c'));

  // Le symbole exact passe devant.
  assert.equal(searchUnits('km')[0].key, 'length.km');
  assert.equal(searchUnits('zzzzzz').length, 0);
  assert.equal(searchUnits('').length, 60);   // sans requête, la limite s'applique
  assert.equal(searchUnits('', { limit: 5 }).length, 5);
  assert.ok(searchUnits('m', { family: 'mass' }).every((x) => x.family.id === 'mass'));
});
