/* Codes-barres linéaires : les vecteurs connus des six symbologies, les
   relations internes des tables, les refus, et l'entrée hostile.

   Le point délicat d'un encodeur de codes-barres est qu'une erreur d'un module
   ne se voit pas : le dessin reste un code-barres crédible, simplement
   illisible. D'où deux garde-fous ici. Le premier, des vecteurs publiés dont
   la suite complète de modules est vérifiée bit à bit. Le second, un décodeur
   écrit dans ce fichier, indépendant de l'encodeur, qui relit le dessin et
   doit retrouver la donnée de départ. */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  encode, bars, inGuard, checkDigitMod10, checkCharMod43, code128Values,
  SYMBOLOGIES, MAX_INPUT, EAN_SETS, CODE39, CODE39_ALPHABET, CODE128, ITF, C128,
} from '../public/js/lib/barcode.js';
import { EN } from '../public/js/i18n/en.js';
import { FR } from '../public/js/i18n/fr.js';
import { TOOLS, byId, search } from '../public/js/registry.js';

const ok = (sym, data, opts) => {
  const res = encode(sym, data, opts);
  assert.ok(res.ok, `refus inattendu pour ${sym} / ${data} : ${res.reason}`);
  return res;
};
const ko = (sym, data, opts) => {
  const res = encode(sym, data, opts);
  assert.equal(res.ok, false, `${sym} / ${data} aurait dû être refusé`);
  assert.equal(typeof res.reason, 'string');
  assert.ok(res.reason.length > 0);
  return res;
};

/* ---------------------------- Les clés de contrôle ---------------------------- */

test('clé modulo 10 — les vecteurs du commerce', () => {
  assert.equal(checkDigitMod10('400638133393'), 1);      // EAN-13 4006381333931
  assert.equal(checkDigitMod10('590123412345'), 7);      // EAN-13 5901234123457
  assert.equal(checkDigitMod10('978014300723'), 4);      // ISBN-13 9780143007234
  assert.equal(checkDigitMod10('9638507'), 4);           // EAN-8  96385074
  assert.equal(checkDigitMod10('03600029145'), 2);       // UPC-A  036000291452
  assert.equal(checkDigitMod10('1540014128876'), 3);     // ITF-14 15400141288763
});

test('clé modulo 10 — une clé juste redonne toujours zéro sur le tout', () => {
  for (const value of ['4006381333931', '96385074', '036000291452', '15400141288763']) {
    const body = value.slice(0, -1);
    assert.equal(checkDigitMod10(body), Number(value.slice(-1)));
  }
});

test('clé modulo 43 du Code 39', () => {
  assert.equal(checkCharMod43('CODE39'), 'W');
  assert.equal(checkCharMod43('0'), '0');
  assert.equal(CODE39_ALPHABET.length, 43);
});

/* ------------------------- Les tables, et ce qui les lie ------------------------ */

test('EAN — l’ensemble C est le complément de A, B en est le miroir', () => {
  for (let d = 0; d < 10; d += 1) {
    assert.equal(EAN_SETS.A[d].length, 7);
    assert.equal(
      EAN_SETS.C[d],
      [...EAN_SETS.A[d]].map((c) => (c === '0' ? '1' : '0')).join(''),
      `ensemble C, chiffre ${d}`,
    );
    assert.equal(EAN_SETS.B[d], [...EAN_SETS.C[d]].reverse().join(''), `ensemble B, chiffre ${d}`);
    // Chaque motif compte deux barres et deux blancs : deux transitions dans
    // chaque sens, la propriété qui rend le décodage possible.
    assert.equal(EAN_SETS.A[d].replace(/0/g, '').length + EAN_SETS.A[d].replace(/1/g, '').length, 7);
  }
  assert.equal(EAN_SETS.A[0], '0001101');
  assert.equal(EAN_SETS.C[0], '1110010');
  assert.equal(EAN_SETS.B[0], '0100111');
});

test('Code 39 — neuf éléments dont trois larges, quarante-quatre caractères', () => {
  assert.equal(Object.keys(CODE39).length, 44);          // les 43 de l’alphabet, plus `*`
  for (const [ch, pattern] of Object.entries(CODE39)) {
    assert.equal(pattern.length, 9, `${ch} : neuf éléments`);
    assert.equal([...pattern].filter((c) => c === 'w').length, 3, `${ch} : trois éléments larges`);
    assert.equal([...pattern].filter((c) => c === 'n' || c === 'w').length, 9);
  }
  for (const ch of CODE39_ALPHABET) assert.ok(CODE39[ch], `${ch} absent de la table`);
});

test('ITF — cinq éléments dont deux larges', () => {
  assert.equal(ITF.length, 10);
  for (const pattern of ITF) {
    assert.equal(pattern.length, 5);
    assert.equal([...pattern].filter((c) => c === 'w').length, 2);
  }
});

test('Code 128 — 107 motifs, onze modules chacun sauf l’arrêt', () => {
  assert.equal(CODE128.length, 107);
  const sum = (p) => [...p].reduce((a, c) => a + Number(c), 0);
  for (let i = 0; i < 106; i += 1) {
    assert.equal(CODE128[i].length, 6, `motif ${i}`);
    assert.equal(sum(CODE128[i]), 11, `motif ${i} : onze modules`);
  }
  assert.equal(CODE128[C128.STOP], '2331112');
  assert.equal(sum(CODE128[C128.STOP]), 13);
  assert.equal(new Set(CODE128).size, 107, 'deux motifs identiques rendraient le code ambigu');
});

/* --------------------------- Les vecteurs, bit à bit --------------------------- */

test('EAN-13 — 4006381333931, la suite complète de modules', () => {
  const res = ok('ean13', '400638133393');
  assert.equal(res.value, '4006381333931');
  assert.equal(res.check, 1);
  assert.equal(res.modules.length, 95);
  assert.equal(
    res.modules,
    // Premier chiffre 4 : les six chiffres de gauche suivent la parité ABAABB.
    '101'
    + '0001101' + '0100111' + '0101111' + '0111101' + '0001001' + '0110011'
    + '01010'
    + '1000010' + '1000010' + '1000010' + '1110100' + '1000010' + '1100110'
    + '101',
  );
  // Les gardes : deux barres fines aux extrémités, deux au milieu.
  assert.deepEqual(res.guards, [[0, 3], [45, 50], [92, 95]]);
  assert.ok(inGuard(res.guards, 0) && inGuard(res.guards, 47) && !inGuard(res.guards, 20));
});

test('EAN-13 — la clé donnée est acceptée si elle est juste, refusée sinon', () => {
  assert.equal(ok('ean13', '4006381333931').value, '4006381333931');
  const bad = ko('ean13', '4006381333930');
  assert.match(bad.reason, /0/);
  assert.equal(ok('ean13', '400-638 133 393').value, '4006381333931');   // espaces et tirets tolérés
});

test('EAN-13 — la parité de gauche encode le premier chiffre, jamais dessiné', () => {
  // Le premier chiffre ne dessine rien : il ne se lit que dans l’alternance
  // des ensembles A et B des six chiffres de gauche. On le retrouve.
  for (let first = 0; first < 10; first += 1) {
    const body = `${first}12345678901`;
    const res = ok('ean13', body.slice(0, 12));
    let parity = '';
    for (let i = 0; i < 6; i += 1) {
      const chunk = res.modules.slice(3 + i * 7, 10 + i * 7);
      parity += EAN_SETS.A.includes(chunk) ? 'A' : 'B';
      assert.ok(EAN_SETS.A.includes(chunk) || EAN_SETS.B.includes(chunk), 'motif de gauche inconnu');
    }
    const table = ['AAAAAA', 'AABABB', 'AABBAB', 'AABBBA', 'ABAABB',
      'ABBAAB', 'ABBBAA', 'ABABAB', 'ABABBA', 'ABBABA'];
    assert.equal(parity, table[first], `parité du premier chiffre ${first}`);
  }
});

test('EAN-8 — 96385074', () => {
  const res = ok('ean8', '9638507');
  assert.equal(res.value, '96385074');
  assert.equal(res.modules.length, 67);
  assert.equal(res.quiet, 7);
  assert.equal(
    res.modules,
    '101' + EAN_SETS.A[9] + EAN_SETS.A[6] + EAN_SETS.A[3] + EAN_SETS.A[8]
    + '01010'
    + EAN_SETS.C[5] + EAN_SETS.C[0] + EAN_SETS.C[7] + EAN_SETS.C[4]
    + '101',
  );
  assert.deepEqual(res.hri.map((p) => p.text), ['9638', '5074']);
});

test('UPC-A — 036000291452 se dessine comme un EAN-13 préfixé de zéro', () => {
  const upc = ok('upca', '03600029145');
  const ean = ok('ean13', '003600029145');
  assert.equal(upc.value, '036000291452');
  assert.equal(upc.modules, ean.modules, 'le dessin est celui de l’EAN-13 équivalent');
  assert.equal(upc.modules.length, 95);
  // Les deux chiffres extrêmes sortent du code, comme sur un ticket de caisse.
  assert.deepEqual(upc.hri.map((p) => p.text), ['0', '36000', '29145', '2']);
  assert.ok(upc.hri[0].from < 0, 'le premier chiffre est posé dans la marge de gauche');
  assert.ok(upc.hri[3].to > upc.modules.length, 'le dernier chiffre est posé dans la marge de droite');
});

test('ITF-14 — départ, arrêt et entrelacement des paires', () => {
  const res = ok('itf14', '1540014128876');
  assert.equal(res.value, '15400141288763');
  assert.equal(res.modules.length, 106);                 // 4 + 7×14 + 4, au rapport 2:1
  assert.ok(res.modules.startsWith('1010'), 'départ : quatre éléments étroits');
  assert.ok(res.modules.endsWith('1101'), 'arrêt : barre large, blanc étroit, barre étroite');

  const wide = ok('itf14', '1540014128876', { ratio: 3 });
  // Au rapport 3:1 : départ 4, puis 7 paires de 2×(3 étroits + 2 larges), arrêt 5.
  assert.equal(wide.modules.length, 4 + 7 * 2 * (3 * 1 + 2 * 3) + 5);
  assert.equal(wide.modules.length, 135);
  assert.ok(wide.modules.endsWith('11101'), 'au rapport 3:1, la barre d’arrêt fait trois modules');

  // Une paire de chiffres : le premier dessine les barres, le second les blancs.
  const pair = res.modules.slice(4, 18);
  assert.equal(pair.replace(/0/g, '').length, 7, 'trois barres étroites et deux larges');
  assert.equal(pair.replace(/1/g, '').length, 7, 'trois blancs étroits et deux larges');
});

test('ITF-14 — le nombre de chiffres est forcément pair', () => {
  // La symbologie entrelace les chiffres deux à deux : treize chiffres de
  // données plus la clé font quatorze, et rien d’autre n’est acceptable.
  ko('itf14', '154001412887');
  ko('itf14', '154001412887654');
  assert.equal(ok('itf14', '15400141288763').value, '15400141288763');
});

test('Code 39 — le dessin de « A », caractère par caractère', () => {
  const res = ok('code39', 'A');
  const star = '100101101101';     // `*` : nwnnwnwnn au rapport 2:1
  const a = '110101001011';        // `A` : wnnnnwnnw
  assert.equal(res.modules, `${star}0${a}0${star}`);
  assert.equal(res.text, '*A*');
  assert.equal(res.check, null);
});

test('Code 39 — longueur, minuscules relevées, clé optionnelle', () => {
  const res = ok('code39', 'WIKIPEDIA');
  assert.equal(res.modules.length, 11 * 12 + 10);        // 11 caractères de 12 modules, 10 blancs
  assert.equal(ok('code39', 'wikipedia').modules, res.modules, 'les minuscules sont relevées');

  const signed = ok('code39', 'CODE39', { checksum: true });
  assert.equal(signed.value, 'CODE39W');
  assert.equal(signed.check, 'W');
  assert.equal(signed.text, '*CODE39W*');

  const wide = ok('code39', 'A', { ratio: 3 });
  assert.equal(wide.modules.length, 3 * 15 + 2);         // 6 étroits + 3 larges = 15 modules
});

test('Code 39 — les caractères hors alphabet sont refusés, `*` compris', () => {
  for (const bad of ['é', 'a*b', 'A,B', '#', ' ']) ko('code39', bad);
  ok('code39', 'AB-12 $/+%.');
});

/* ------------------------------- Code 128 ------------------------------- */

test('Code 128 — les valeurs et la somme de contrôle de PJJ123C', () => {
  const res = code128Values('PJJ123C');
  assert.ok(res.ok);
  // Start B, puis les valeurs du jeu B, puis la somme et l’arrêt.
  assert.deepEqual(res.values, [C128.START_B, 48, 42, 42, 17, 18, 19, 35, 55, C128.STOP]);
  // La somme se recalcule à la main : le départ pèse un, puis les rangs.
  const data = [C128.START_B, 48, 42, 42, 17, 18, 19, 35];
  const sum = data.reduce((acc, v, i) => acc + (i === 0 ? v : i * v), 0);
  assert.equal(sum % 103, 55);
});

test('Code 128 — le jeu C prend les chiffres par paires quand il les rentabilise', () => {
  // Quatre chiffres ou plus valent le changement de jeu ; deux au bord aussi.
  assert.deepEqual(code128Values('12345678').values.slice(0, 5), [C128.START_C, 12, 34, 56, 78]);
  assert.deepEqual(code128Values('A12B').values.slice(0, 5), [C128.START_B, 33, 17, 18, 34]);
  const mixed = code128Values('AB1234CD').values;
  assert.equal(mixed[0], C128.START_B);
  assert.ok(mixed.includes(C128.TO_C), 'le groupe de quatre chiffres passe en jeu C');
  assert.ok(mixed.includes(C128.TO_B), 'et l’on revient en jeu B pour la suite');

  // Un nombre impair de chiffres : la dernière unité repasse en jeu B.
  const odd = code128Values('123456789').values;
  assert.equal(odd[0], C128.START_C);
  assert.equal(odd[odd.length - 4], C128.TO_B);
});

test('Code 128 — les caractères de contrôle passent par le jeu A', () => {
  const res = code128Values('\tOK');
  assert.equal(res.values[0], C128.START_A);
  assert.equal(res.values[1], 9 + 64, 'la tabulation vaut 73 dans le jeu A');
});

/** Décodeur écrit ici, sans rien emprunter à l'encodeur au-delà de la table
    des motifs : il relit une suite de modules et rend le texte. Ce qu'il
    retrouve doit être ce qu'on a encodé. */
function decode128(modules) {
  const widths = [];
  let i = 0;
  while (i < modules.length) {
    let w = 1;
    while (modules[i + w] === modules[i]) w += 1;
    widths.push(w);
    i += w;
  }
  const values = [];
  for (let k = 0; k + 6 <= widths.length; k += 6) {
    const slice = widths.slice(k, k + (k + 7 === widths.length ? 7 : 6)).join('');
    const v = CODE128.indexOf(slice);
    assert.notEqual(v, -1, `motif inconnu : ${slice}`);
    values.push(v);
    if (v === C128.STOP) break;
  }
  assert.equal(values.pop(), C128.STOP, 'le dessin doit finir par le motif d’arrêt');
  const check = values.pop();
  const sum = values.reduce((acc, v, n) => acc + (n === 0 ? v : n * v), 0);
  assert.equal(sum % 103, check, 'somme de contrôle');

  let set = { [C128.START_A]: 'A', [C128.START_B]: 'B', [C128.START_C]: 'C' }[values[0]];
  assert.ok(set, 'motif de départ');
  let out = '';
  for (const v of values.slice(1)) {
    if (v === C128.TO_A) { set = 'A'; continue; }
    if (v === C128.TO_B) { set = 'B'; continue; }
    if (v === C128.TO_C) { set = 'C'; continue; }
    if (set === 'C') out += String(v).padStart(2, '0');
    else if (set === 'A' && v >= 64) out += String.fromCharCode(v - 64);
    else out += String.fromCharCode(v + 32);
  }
  return out;
}

test('Code 128 — un décodeur indépendant retrouve la donnée encodée', () => {
  const samples = [
    'PJJ123C', 'Swiss Army Knife', '1234567890', '0', 'A1B2C3', 'ABC1234567DEF',
    '~!@#$%^&*()_+', 'x'.repeat(60), '00000000', 'a1', '9', 'Test\tTab',
  ];
  for (const sample of samples) {
    const res = ok('code128', sample);
    assert.equal(decode128(res.modules), sample, `aller-retour sur « ${sample} »`);
    assert.equal(res.modules.length % 11, 2, 'onze modules par motif, treize pour l’arrêt');
    assert.ok(res.modules.startsWith('11'), 'un code 128 commence toujours par une barre large');
    assert.ok(res.modules.endsWith('11'), 'et finit par la double barre d’arrêt');
  }
});

/* ------------------------------ Les barres ------------------------------ */

test('bars — les modules encrés sont fusionnés en rectangles', () => {
  assert.deepEqual(bars('101'), [{ x: 0, width: 1 }, { x: 2, width: 1 }]);
  assert.deepEqual(bars('0011000111'), [{ x: 2, width: 2 }, { x: 7, width: 3 }]);
  assert.deepEqual(bars(''), []);
  assert.deepEqual(bars('000'), []);
  for (const sym of SYMBOLOGIES) {
    const res = ok(sym, { ean13: '400638133393', ean8: '9638507', upca: '03600029145', code128: 'TEST', code39: 'TEST', itf14: '1540014128876' }[sym]);
    const inked = bars(res.modules).reduce((a, b) => a + b.width, 0);
    assert.equal(inked, [...res.modules].filter((c) => c === '1').length, `${sym} : rien de perdu`);
  }
});

/* -------------------------- Les refus, et l’hostile -------------------------- */

test('refus — donnée vide, symbologie inconnue, longueur fausse', () => {
  for (const sym of SYMBOLOGIES) {
    ko(sym, '');
    ko(sym, null);
    ko(sym, undefined);
  }
  ko('ean13', '12345');
  ko('ean8', '123456789');
  ko('upca', '1234567890123');
  ko('inconnu', '12345');
  ko('', '12345');
  ko(42, '12345');
});

test('refus — un chiffre attendu, autre chose fourni', () => {
  for (const sym of ['ean13', 'ean8', 'upca', 'itf14']) {
    ko(sym, 'ABCDEFGHIJKLMN');
    ko(sym, '12345678901e5');
    ko(sym, '１２３４５６７８９０１２');       // chiffres pleine chasse : ce ne sont pas des chiffres
    ko(sym, '1234567890.1');
    ko(sym, '+123456789012');
  }
});

test('hostile — une entrée démesurée est refusée, pas subie', () => {
  const huge = '1'.repeat(5_000_000);
  for (const sym of SYMBOLOGIES) {
    const started = Date.now();
    const res = encode(sym, huge);
    assert.equal(res.ok, false);
    assert.ok(Date.now() - started < 1000, `${sym} : le refus doit être immédiat`);
  }
  ko('code128', 'A'.repeat(MAX_INPUT + 1));
  ko('code39', 'A'.repeat(MAX_INPUT + 1));
  assert.equal(MAX_INPUT, 512);
});

test('hostile — la pollution de prototype ne désigne aucun encodeur', () => {
  for (const key of ['__proto__', 'constructor', 'prototype', 'toString', 'hasOwnProperty', 'valueOf']) {
    const res = encode(key, '400638133393');
    assert.equal(res.ok, false, `${key} ne doit pas désigner un encodeur`);
  }
  // Et une option venue d’un objet pollué ne change rien au dessin.
  const polluted = JSON.parse('{"__proto__":{"ratio":3},"checksum":"oui"}');
  const res = ok('code39', 'A', polluted);
  assert.equal(res.modules, ok('code39', 'A').modules, 'le rapport reste 2:1');
  assert.equal(res.check, null, '« oui » n’est pas `true` : pas de clé ajoutée');
  assert.equal(({}).ratio, undefined, 'Object.prototype est resté intact');
});

test('hostile — du balisage dans la donnée reste de la donnée', () => {
  // Le SVG est construit par création de nœuds, mais l’encodeur doit déjà
  // traiter ces caractères comme n’importe quels autres.
  const payload = '<script>alert(1)</script>';
  const res = ok('code128', payload);
  assert.equal(res.text, payload);
  assert.equal(decode128(res.modules), payload);
  ko('code39', payload);                                  // hors alphabet : refusé
  assert.equal(res.hri.length, 1);
  assert.equal(res.hri[0].text, payload);
});

test('hostile — options aberrantes, sans effet de bord', () => {
  const base = ok('itf14', '1540014128876').modules;
  for (const ratio of [0, 1, -3, 2.5, NaN, Infinity, '3', null, {}]) {
    const res = ok('itf14', '1540014128876', { ratio });
    assert.equal(res.modules, base, `rapport ${String(ratio)} : on retombe sur 2:1`);
  }
  assert.equal(ok('itf14', '1540014128876', { ratio: 3 }).modules.length > base.length, true);
  for (const opts of [null, undefined, 'oui', 42, []]) ok('ean13', '400638133393', opts);
});

/* ------------------------------ L’intégration ------------------------------ */

test('catalogue — l’outil est déclaré, décrit et traduit des deux côtés', () => {
  const tool = byId('barcode');
  assert.ok(tool, 'absent du registre');
  assert.equal(tool.category, 'web');
  assert.ok(TOOLS.some((x) => x.id === 'barcode'));
  for (const cat of [EN, FR]) {
    for (const suffix of ['name', 'desc', 'keywords']) {
      assert.ok(cat[`tool.barcode.${suffix}`], `tool.barcode.${suffix}`);
    }
    for (const sym of SYMBOLOGIES) assert.ok(cat[`bc.sym.${sym}`], `bc.sym.${sym}`);
    for (const sym of SYMBOLOGIES) assert.ok(cat[`bc.hint.${sym}`], `bc.hint.${sym}`);
  }
  for (const term of ['barcode', 'ean13', 'barre', 'codebarre', 'gtin', 'itf14']) {
    assert.ok(search(term).some((x) => x.id === 'barcode'), `introuvable par « ${term} »`);
  }
});

test('les messages de refus sont traduits, pas des clés brutes', () => {
  const reason = encode('ean13', 'PAS DES CHIFFRES').reason;
  assert.notEqual(reason, 'bc.errDigits');
  assert.ok(reason.length > 10);
});
