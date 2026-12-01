/* Analyse et mise en forme des numéros de téléphone (`lib/phone.js`).

   Ce que ces tests garantissent : qu'une saisie humaine — espaces posés au
   hasard, `00` de sortie internationale, parenthèses, chiffres non latins,
   poste en fin de ligne — retombe sur le même E.164 que la saisie propre, et
   qu'un numéro qui ne tient pas dans son plan est refusé **avec sa raison**.

   Ce qu'ils ne garantissent pas, parce que l'outil ne le prétend pas : qu'un
   numéro existe. Les numéros employés ici sont des blocs réservés aux
   exemples (555-01xx en Amérique du Nord, 20 7946 09xx au Royaume-Uni) ou
   des suites manifestement fabriquées. */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildIndex, parsePhone, parseBatch, splitExtension, normalizeNumber,
  matchCountryCode, lineType, formatNsn, MAX_INPUT, MAX_LINES, MAX_BATCH_INPUT,
  TYPES, CONFIDENCES,
} from '../public/js/lib/phone.js';
import * as DATA from '../public/js/lib/phone-data.js';
import { PLAN_META } from '../public/js/lib/phone-meta.js';

const index = buildIndex(DATA);
const parse = (raw, region = 'FR') => parsePhone(raw, { index, region });

/* ============================== Les données ============================== */

test('les données annoncent leur origine et leur version', () => {
  assert.match(PLAN_META.version, /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(PLAN_META.source.length > 20);
  assert.ok(PLAN_META.license.length > 0);
});

test('les tables sont cohérentes : indicatifs, plans, régions', () => {
  for (const [code, regions] of DATA.CODES) {
    assert.match(code, /^[1-9][0-9]{0,3}$/, `indicatif douteux : ${code}`);
    assert.ok(Array.isArray(regions));
    for (const r of regions) assert.match(r, /^[A-Z]{2}$/, `région douteuse : ${r}`);
  }
  // Aucun indicatif en double : deux entrées pour le même code, et la seconde
  // écraserait silencieusement la première.
  const seen = new Set();
  for (const [code] of DATA.CODES) {
    assert.ok(!seen.has(code), `indicatif en double : ${code}`);
    seen.add(code);
  }
  // Tout plan national se rattache à un indicatif attribué, et n'emploie que
  // des types connus.
  for (const [code, plan] of DATA.PLANS) {
    assert.ok(index.codes.has(code), `plan sans indicatif : ${code}`);
    assert.ok(CONFIDENCES.includes(plan.confidence), `fiabilité inconnue : ${code}`);
    assert.ok(plan.len.length > 0);
    for (const rule of plan.types) {
      assert.ok(TYPES.includes(rule.type), `type inconnu : ${rule.type}`);
    }
    for (const [len, mask] of Object.entries(plan.masks || {})) {
      const holes = [...mask].filter((c) => c === '#').length;
      assert.equal(holes, Number(len), `gabarit ${code}/${len} : ${holes} trous`);
      assert.ok(plan.len.includes(Number(len)), `gabarit ${code}/${len} hors longueurs`);
    }
  }
});

test('la recherche prend l’indicatif le plus long', () => {
  assert.equal(matchCountryCode(index, '33123456789'), '33');
  assert.equal(matchCountryCode(index, '212612345678'), '212');
  assert.equal(matchCountryCode(index, '12125550199'), '1');
  assert.equal(matchCountryCode(index, '99912'), null);
});

/* ============================ Lecture nationale ============================ */

test('France — fixe, mobile et numéro vert', () => {
  const fixe = parse('01 23 45 67 89');
  assert.equal(fixe.ok, true);
  assert.equal(fixe.type, 'fixed');
  assert.equal(fixe.confidence, 'high');
  assert.equal(fixe.formats.e164, '+33123456789');
  assert.equal(fixe.formats.international, '+33 1 23 45 67 89');
  assert.equal(fixe.formats.national, '01 23 45 67 89');
  assert.equal(fixe.formats.rfc3966, 'tel:+33-1-23-45-67-89');

  assert.equal(parse('06 12 34 56 78').type, 'mobile');
  assert.equal(parse('07 12 34 56 78').type, 'mobile');
  assert.equal(parse('08 00 12 34 56').type, 'tollFree');
  assert.equal(parse('08 99 12 34 56').type, 'premium');
  assert.equal(parse('08 06 12 34 56').type, 'shared');
  assert.equal(parse('09 12 34 56 78').type, 'voip');
});

test('un numéro national sans pays par défaut est refusé, pas deviné', () => {
  const r = parse('06 12 34 56 78', '');
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'noRegion');
});

test('les plans sans préfixe interurbain gardent leur zéro', () => {
  // Italie : le 0 de Rome fait partie du numéro, il ne se retire jamais.
  const it = parse('06 6982 1234', 'IT');
  assert.equal(it.ok, true);
  assert.equal(it.formats.e164, '+3906698 21234'.replace(' ', ''));
  assert.equal(it.type, 'fixed');
  assert.equal(parse('312 345 6789', 'IT').type, 'mobile');
});

/* ========================== Lecture internationale ========================== */

test('les trois écritures d’un même numéro donnent le même E.164', () => {
  const expected = '+33612345678';
  for (const written of [
    '06 12 34 56 78',
    '+33 6 12 34 56 78',
    '0033 6 12 34 56 78',
    '+33 (0)6 12 34 56 78',
    '+33-6-12-34-56-78',
    '  06.12.34.56.78  ',
    '٠٦١٢٣٤٥٦٧٨',
    '０６１２３４５６７８',
  ]) {
    assert.equal(parse(written).formats.e164, expected, `écriture : ${written}`);
  }
});

test('le préfixe interurbain glissé après l’indicatif est retiré, et signalé', () => {
  const r = parse('+33 06 12 34 56 78');
  assert.equal(r.ok, true);
  assert.equal(r.trunkStripped, true);
  assert.equal(r.formats.e164, '+33612345678');
});

test('Amérique du Nord — le territoire se lit dans l’indicatif régional', () => {
  const us = parse('+1 212 555 0199');
  assert.equal(us.code, '1');
  assert.equal(us.ndc, '212');
  // Rien dans un numéro nord-américain ne sépare un fixe d'un mobile.
  assert.equal(us.type, 'fixedOrMobile');
  assert.equal(us.formats.national, '(212) 555-0199');
  assert.equal(us.formats.international, '+1 212 555-0199');
  assert.equal(us.formats.rfc3966, 'tel:+1-212-555-0199');
  assert.deepEqual(us.regions, ['US', 'CA']);

  const bs = parse('+1 242 555 0123');
  assert.deepEqual(bs.regions, ['BS']);
  assert.equal(bs.region, 'BS');

  assert.equal(parse('+1 800 555 0199').type, 'tollFree');
  assert.equal(parse('+1 900 555 0199').type, 'premium');
  // Le « 1 » se compose mais ne s'écrit pas dans la forme nationale.
  assert.equal(parse('(212) 555-0199', 'US').formats.national, '(212) 555-0199');
});

test('Royaume-Uni — indicatif régional de longueur variable', () => {
  const london = parse('+44 20 7946 0958');
  assert.equal(london.ndc, '20');
  assert.equal(london.formats.national, '020 7946 0958');
  assert.equal(london.type, 'fixed');
  assert.equal(parse('+44 7700 900123').type, 'mobile');
  assert.equal(parse('+44 161 496 0000').ndc, '161');
});

test('Belgique — le mobile prend trois chiffres, Liège un seul', () => {
  /* 04 est à la fois la zone de Liège et le début de tout mobile belge. Le
     départage se fait au chiffre suivant : 046x à 049x est mobile, indicatif
     de trois chiffres ; 04 suivi d'autre chose est Liège, indicatif d'un
     chiffre. Une table qui ne pose que « deux chiffres par défaut » coupe les
     deux au mauvais endroit. */
  const mobile = parse('+32 470 12 34 56');
  assert.equal(mobile.type, 'mobile');
  assert.equal(mobile.ndc, '470');
  const liege = parse('+32 4 223 45 67');
  assert.equal(liege.type, 'fixed');
  assert.equal(liege.ndc, '4');
  assert.equal(parse('+32 2 511 23 45').ndc, '2');
  assert.equal(parse('+32 50 33 44 55').ndc, '50');
});

test('Brésil — c’est la longueur qui sépare le mobile du fixe', () => {
  assert.equal(parse('+55 11 91234-5678').type, 'mobile');
  assert.equal(parse('+55 11 3123-4567').type, 'fixed');
  assert.equal(parse('+55 11 91234-5678').formats.national, '(11) 91234-5678');
});

test('un indicatif sans territoire dit le service qu’il rend', () => {
  const free = parse('+800 1234 5678');
  assert.equal(free.code, '800');
  assert.equal(free.type, 'tollFree');
  assert.equal(free.global, true);
  assert.deepEqual(free.regions, []);
  assert.equal(parse('+870 773 12345').type, 'satellite');
});

test('sans plan national, la fiabilité tombe à « faible » et le type reste inconnu', () => {
  const r = parse('+996 555 123456');
  assert.equal(r.ok, true);
  assert.equal(r.code, '996');
  assert.deepEqual(r.regions, ['KG']);
  assert.equal(r.type, 'unknown');
  assert.equal(r.confidence, 'low');
  // Faute de plan, la forme internationale ne découpe rien qu'elle ignore.
  assert.equal(r.formats.international, '+996 555123456');
});

/* ============================== Les refus ============================== */

test('un numéro hors longueur est refusé avec sa raison', () => {
  const court = parse('+33 1 23');
  assert.equal(court.ok, false);
  assert.equal(court.reason, 'tooShort');
  assert.deepEqual(court.expectedLengths, [9]);

  const long = parse('+33 1 23 45 67 89 01');
  assert.equal(long.ok, false);
  assert.equal(long.reason, 'tooLong');

  // Le Luxembourg accepte 4 à 11 chiffres, mais pas 12.
  assert.equal(parse('+352 123456789012').reason, 'tooLong');
});

test('un indicatif non attribué est refusé', () => {
  const r = parse('+999 12 34 56');
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'unknownCode');
});

test('quinze chiffres au plus, indicatif compris (E.164)', () => {
  const r = parse('+996 5551234567890');
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'tooLong');
});

test('une saisie vide ou sans chiffre ne plante pas', () => {
  assert.equal(parse('').empty, true);
  assert.equal(parse('   ').empty, true);
  assert.equal(parse('abc').reason, 'badChars');
  assert.equal(parse('+').reason, 'noDigits');
  assert.equal(parsePhone('0612345678', {}).reason, 'noData');
});

/* ============================== Le poste ============================== */

test('le poste est séparé du numéro, et rejoint le tel: de la RFC 3966', () => {
  for (const written of [
    '01 23 45 67 89 poste 42',
    '01 23 45 67 89 ext 42',
    '01 23 45 67 89 x42',
    '01 23 45 67 89;ext=42',
    '01 23 45 67 89 #42',
  ]) {
    const r = parse(written);
    assert.equal(r.ok, true, written);
    assert.equal(r.ext, '42', written);
    assert.equal(r.formats.rfc3966, 'tel:+33-1-23-45-67-89;ext=42', written);
  }
  assert.deepEqual(splitExtension('0123456789'), { number: '0123456789', ext: '' });
  // Un « poste » sans chiffres n'en est pas un : le numéro reste entier.
  assert.equal(splitExtension('0123456789 poste').ext, '');
});

/* ============================ Entrée hostile ============================ */

test('entrée hostile — rien ne plante, rien ne fige, rien ne pollue', () => {
  const nasty = [
    '__proto__',
    'constructor',
    '+__proto__',
    '{"__proto__":{"polluted":true}}',
    '+33'.padEnd(5000, '9'),
    '('.repeat(5000),
    '+'.repeat(500),
    ' +33612345678',
    '06 12 34 56 78<script>alert(1)</script>',
    'javascript:alert(1)',
    '06‮12345678',
    '9'.repeat(100000),
  ];
  for (const input of nasty) {
    const started = Date.now();
    const r = parse(input);
    assert.equal(typeof r.ok, 'boolean', input.slice(0, 20));
    assert.ok(Date.now() - started < 500, `trop lent sur ${input.slice(0, 20)}`);
  }
  assert.equal({}.polluted, undefined);
  assert.equal(Object.prototype.polluted, undefined);
  assert.equal({}.constructor, Object);
});

test('la saisie est bornée, et le dit', () => {
  const r = parse(`+33612345678${'0'.repeat(MAX_INPUT)}`);
  assert.equal(r.truncated, true);
  // Ce qui reste après la coupe est lu, mais la coupe est annoncée.
  assert.equal(r.input.length > MAX_INPUT, true);
});

test('une région par défaut inventée ne fait pas passer un numéro national', () => {
  const r = parsePhone('0612345678', { index, region: '__proto__' });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'noRegion');
  assert.equal(parsePhone('0612345678', { index, region: 'constructor' }).reason, 'noRegion');
});

/* ================================ Lots ================================ */

test('un lot isole les lignes invalides avec leur raison', () => {
  const batch = parseBatch([
    '01 23 45 67 89',
    '',
    '   ',
    '+44 20 7946 0958',
    'pas un numéro',
    '+33 1 23',
  ].join('\n'), { index, region: 'FR' });

  assert.equal(batch.total, 4);
  assert.equal(batch.ok, 2);
  assert.equal(batch.bad, 2);
  assert.equal(batch.items[2].reason, 'badChars');
  assert.equal(batch.items[3].reason, 'tooShort');
  assert.equal(batch.truncated, false);
  assert.equal(batch.capped, false);
});

test('un lot est borné en lignes comme en octets', () => {
  const many = parseBatch(`${'0612345678\n'.repeat(MAX_LINES + 50)}`, { index, region: 'FR' });
  assert.equal(many.capped, true);
  assert.ok(many.total <= MAX_LINES);

  const huge = parseBatch('9'.repeat(MAX_BATCH_INPUT + 10), { index, region: 'FR' });
  assert.equal(huge.truncated, true);
});

/* ============================ Briques pures ============================ */

test('normalizeNumber — le `+` de tête, les chiffres, et le reste signalé', () => {
  assert.deepEqual(normalizeNumber('+33 (0)6-12.34'), { plus: true, digits: '330612 34'.replace(' ', ''), junk: false });
  assert.equal(normalizeNumber('06a12').junk, true);
  assert.equal(normalizeNumber('0+6').junk, true);
});

test('lineType — le préfixe le plus long l’emporte', () => {
  const fr = index.plans.get('33');
  assert.equal(lineType(fr, '800123456'), 'tollFree');
  assert.equal(lineType(fr, '891234567'), 'premium');
  assert.equal(lineType(fr, '123456789'), 'fixed');
  assert.equal(lineType(null, '123456789'), 'unknown');
});

test('formatNsn — gabarit du plan, sinon découpe honnête', () => {
  assert.equal(formatNsn(index.plans.get('33'), '123456789'), '1 23 45 67 89');
  // Longueur inattendue : aucun gabarit ne s'applique, il reste la découpe
  // indicatif régional / abonné, qui n'invente aucun groupe.
  assert.equal(formatNsn(index.plans.get('33'), '12345'), '1 2345');
  // Trop court même pour ça : les chiffres sont rendus tels quels.
  assert.equal(formatNsn(index.plans.get('33'), '12'), '12');
  assert.equal(formatNsn(null, '123456789'), '123456789');
});
