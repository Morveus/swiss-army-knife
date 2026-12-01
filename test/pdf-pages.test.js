/* Découper, fusionner, réorganiser un PDF.

   Trois choses sont vérifiées ici :

   - la logique pure : la lecture d'une liste de pages (« 1-3, 5, 8- »),
     ses refus, les plans de découpe et de fusion, les opérations sur une
     disposition (déplacer, pivoter) et les noms de fichiers produits ;

   - l'archive ZIP : un en-tête par fichier, un répertoire central cohérent,
     des CRC exacts, relus octet par octet ;

   - le contrat de sortie, avec pdf-lib quand elle est là : les pages sortent
     dans l'ordre du plan, avec la rotation demandée, et leur contenu n'est
     pas redessiné. Comme pour « Signer un PDF », le bloc est sauté, et le
     dit, dans un clone où pdf-lib n'est pas installée. */

import test from 'node:test';
import assert from 'node:assert/strict';
import { crc32 as nodeCrc32 } from 'node:zlib';

import {
  LIMITS, PdfPagesError, SPLIT_MODES,
  baseName, checkPdf, initialLayout, isIdentity, mergePlan, moveItem, moveMany,
  normalizeAngle, normalizeLayout, parseRanges, partName, rangeLabel, rangePages,
  rotateItems, splitPlan, suffixedName, uniqueNames,
} from '../public/js/lib/pdf-pages.js';
import { crc32, dosDateTime, zipStore } from '../public/js/lib/zip.js';
import { TOOLS } from '../public/js/registry.js';
import { EN } from '../public/js/i18n/en.js';
import { FR } from '../public/js/i18n/fr.js';

const code = (fn) => {
  try { fn(); } catch (err) { assert.ok(err instanceof PdfPagesError, `erreur inattendue : ${err}`); return err.code; }
  assert.fail('aucune erreur levée');
};

/* --------------------------- La liste de pages --------------------------- */

test('parseRanges — numéros, plages, bornes ouvertes, à rebours', () => {
  assert.deepEqual(parseRanges('1-3, 5, 8-', 10), [{ from: 1, to: 3 }, { from: 5, to: 5 }, { from: 8, to: 10 }]);
  assert.deepEqual(parseRanges('-2', 10), [{ from: 1, to: 2 }]);
  assert.deepEqual(parseRanges('7-4', 10), [{ from: 7, to: 4 }]);
  assert.deepEqual(parseRanges('  2 ;3\t4 ', 5), [{ from: 2, to: 2 }, { from: 3, to: 3 }, { from: 4, to: 4 }]);
  // Le tiret typographique et le « .. » valent un tiret, les espaces autour aussi.
  assert.deepEqual(parseRanges('1 – 3, 4..5, 6 - 7', 9), [{ from: 1, to: 3 }, { from: 4, to: 5 }, { from: 6, to: 7 }]);
  // L'ordre de saisie et les doublons sont gardés : c'est une information.
  assert.deepEqual(parseRanges('3, 1, 3', 3), [{ from: 3, to: 3 }, { from: 1, to: 1 }, { from: 3, to: 3 }]);
});

test('parseRanges — refuse ce qui n’est pas une liste de pages, avec un code', () => {
  assert.equal(code(() => parseRanges('', 5)), 'rangeEmpty');
  assert.equal(code(() => parseRanges(' , ; ', 5)), 'rangeEmpty');
  assert.equal(code(() => parseRanges('a', 5)), 'rangeSyntax');
  assert.equal(code(() => parseRanges('1-2-3', 5)), 'rangeSyntax');
  assert.equal(code(() => parseRanges('-', 5)), 'rangeSyntax');
  assert.equal(code(() => parseRanges('1.5', 5)), 'rangeSyntax');
  assert.equal(code(() => parseRanges('0', 5)), 'rangeOut');
  assert.equal(code(() => parseRanges('6', 5)), 'rangeOut');
  assert.equal(code(() => parseRanges('2-99', 5)), 'rangeOut');
  // Un nombre démesuré n'engendre rien : il est refusé à la lecture.
  assert.equal(code(() => parseRanges('1-99999999999', 5)), 'rangeSyntax');
  assert.equal(code(() => parseRanges('1,'.repeat(LIMITS.rangeChars), 5)), 'rangeTooLong');
  assert.equal(code(() => parseRanges('1', 0)), 'noPages');
  const err = (() => { try { parseRanges('9', 4); } catch (e) { return e; } })();
  assert.deepEqual(err.params, { token: '9', n: 4 });
});

test('rangePages et rangeLabel — aller et retour', () => {
  assert.deepEqual(rangePages({ from: 2, to: 5 }), [2, 3, 4, 5]);
  assert.deepEqual(rangePages({ from: 5, to: 3 }), [5, 4, 3]);
  assert.deepEqual(rangePages({ from: 4, to: 4 }), [4]);
  assert.equal(rangeLabel([1, 2, 3, 5, 9, 8, 7]), '1-3, 5, 9-7');
  assert.equal(rangeLabel([4]), '4');
  assert.equal(rangeLabel([1, 3, 5]), '1, 3, 5');
  assert.equal(rangeLabel([1, 2, 2, 3], '_'), '1-2_2-3');
  for (const text of ['1-3, 5, 9-7', '4', '2-6, 10']) {
    assert.equal(rangeLabel(parseRanges(text, 12).flatMap(rangePages)), text);
  }
});

/* ------------------------------ Les plans ------------------------------ */

test('splitPlan — les quatre modes', () => {
  assert.deepEqual(SPLIT_MODES, ['each', 'every', 'ranges', 'extract']);
  assert.deepEqual(splitPlan({ mode: 'each', count: 3 }), [{ pages: [1] }, { pages: [2] }, { pages: [3] }]);
  assert.deepEqual(splitPlan({ mode: 'every', count: 7, every: 3 }),
    [{ pages: [1, 2, 3] }, { pages: [4, 5, 6] }, { pages: [7] }]);
  assert.deepEqual(splitPlan({ mode: 'every', count: 2, every: 10 }), [{ pages: [1, 2] }]);
  assert.deepEqual(splitPlan({ mode: 'ranges', count: 10, text: '1-3, 4-' }),
    [{ pages: [1, 2, 3] }, { pages: [4, 5, 6, 7, 8, 9, 10] }]);
  assert.deepEqual(splitPlan({ mode: 'extract', count: 10, text: '9, 1-2' }), [{ pages: [9, 1, 2] }]);
});

test('splitPlan — refus et bornes', () => {
  assert.equal(code(() => splitPlan({ mode: 'every', count: 5, every: 0 })), 'badEvery');
  assert.equal(code(() => splitPlan({ mode: 'every', count: 5, every: 1.5 })), 'badEvery');
  assert.equal(code(() => splitPlan({ mode: 'nope', count: 5 })), 'badMode');
  assert.equal(code(() => splitPlan({ mode: 'each', count: 0 })), 'noPages');
  assert.equal(code(() => splitPlan({ mode: 'each', count: LIMITS.parts + 1 })), 'tooManyParts');
  assert.equal(code(() => splitPlan({ mode: 'each', count: LIMITS.pages + 1 })), 'tooManyPages');
  // Une extraction qui répète une grande plage ne gonfle pas sans limite.
  const big = Array.from({ length: 4 }, () => `1-${LIMITS.pages}`).join(',');
  assert.equal(code(() => splitPlan({ mode: 'extract', count: LIMITS.pages, text: big })), 'tooManyPages');
});

test('mergePlan — fichiers bout à bout, en entier ou en partie', () => {
  const plan = mergePlan([{ count: 2 }, { count: 3, text: '3, 1' }, { count: 1, text: '  ' }]);
  assert.deepEqual(plan, [
    { file: 0, page: 1 }, { file: 0, page: 2 },
    { file: 1, page: 3 }, { file: 1, page: 1 },
    { file: 2, page: 1 },
  ]);
  assert.equal(code(() => mergePlan([])), 'noFiles');
  assert.equal(code(() => mergePlan([{ count: 2, text: '3' }])), 'rangeOut');
  assert.equal(code(() => mergePlan(Array.from({ length: LIMITS.files + 1 }, () => ({ count: 1 })))), 'tooManyFiles');
  assert.equal(code(() => mergePlan([{ count: LIMITS.pages }, { count: 1 }])), 'tooManyPages');
});

/* --------------------------- La disposition --------------------------- */

test('disposition — déplacer, pivoter, reconnaître l’original', () => {
  const base = initialLayout(4);
  assert.deepEqual(base.map((x) => x.page), [1, 2, 3, 4]);
  assert.ok(isIdentity(base, 4));
  assert.ok(!isIdentity(base.slice(1), 4));

  const moved = moveItem(base, 0, 2);
  assert.deepEqual(moved.map((x) => x.page), [2, 3, 1, 4]);
  assert.deepEqual(base.map((x) => x.page), [1, 2, 3, 4], 'la liste d’origine est intacte');
  assert.deepEqual(moveItem(base, 3, 99).map((x) => x.page), [1, 2, 3, 4]);
  assert.deepEqual(moveItem(base, 1, -5).map((x) => x.page), [2, 1, 3, 4]);
  assert.deepEqual(moveItem(base, 9, 0).map((x) => x.page), [1, 2, 3, 4]);

  // Plusieurs éléments gardent leur ordre relatif ; la cible est comptée dans la liste d'origine.
  assert.deepEqual(moveMany(base, [0, 2], 4).map((x) => x.page), [2, 4, 1, 3]);
  assert.deepEqual(moveMany(base, [3, 1], 0).map((x) => x.page), [2, 4, 1, 3]);
  assert.deepEqual(moveMany(base, [1, 2], 3).map((x) => x.page), [1, 2, 3, 4]);
  assert.deepEqual(moveMany(base, [], 0).map((x) => x.page), [1, 2, 3, 4]);

  const turned = rotateItems(base, [1], 90);
  assert.equal(turned[1].rotate, 90);
  assert.ok(!isIdentity(turned, 4));
  assert.equal(rotateItems(turned, [1], -90)[1].rotate, 0);
  assert.equal(rotateItems(turned, [1], -180)[1].rotate, 270);
});

test('normalizeAngle et normalizeLayout — le stockage n’est pas cru', () => {
  assert.equal(normalizeAngle(-90), 270);
  assert.equal(normalizeAngle(450), 90);
  assert.equal(normalizeAngle(45), 0);
  assert.equal(normalizeAngle('nope'), 0);
  assert.deepEqual(
    normalizeLayout([{ page: 2, rotate: 90 }, { page: 9 }, null, { page: 1.5 }, { page: '1', rotate: 33 }], 3),
    [{ page: 2, rotate: 90 }, { page: 1, rotate: 0 }],
  );
  assert.equal(normalizeLayout('x', 2).length, 2);
});

/* ------------------------------ Les noms ------------------------------ */

test('noms — dérivés du fichier, sans caractère que le disque refuse', () => {
  assert.equal(baseName('Contrat.PDF'), 'Contrat');
  assert.equal(baseName('a/b\\c:d*e?.pdf'), 'a_b_c_d_e_');
  assert.equal(baseName('\u202eevil.pdf'), '_evil');
  assert.equal(baseName('...'), 'document');
  assert.equal(baseName(''), 'document');
  assert.equal(partName('rapport.pdf', [4, 5, 6]), 'rapport-p4-6.pdf');
  assert.equal(partName('rapport.pdf', [1, 3]), 'rapport-p1_3.pdf');
  assert.equal(suffixedName('rapport.pdf', 'fusion'), 'rapport-fusion.pdf');
  assert.equal(suffixedName('rapport.pdf', 'pages', 'zip'), 'rapport-pages.zip');
  assert.equal(suffixedName('rapport.pdf', ''), 'rapport.pdf');
  assert.deepEqual(uniqueNames(['a.pdf', 'A.pdf', 'a-2.pdf', 'b']), ['a.pdf', 'A-2.pdf', 'a-2-2.pdf', 'b']);
});

test('checkPdf — reprend le premier regard de « Signer un PDF », avec nos codes', () => {
  const bytesOf = (s) => new Uint8Array([...s].map((c) => c.charCodeAt(0)));
  assert.equal(checkPdf(bytesOf('%PDF-1.4\n%%EOF\n')).version, '1.4');
  assert.equal(code(() => checkPdf(new Uint8Array())), 'empty');
  assert.equal(code(() => checkPdf(bytesOf('hello'))), 'notPdf');
  assert.equal(code(() => checkPdf(bytesOf('%PDF-1.4\nnothing'))), 'truncated');
  assert.equal(code(() => checkPdf(bytesOf('%PDF-1.4\n%%EOF'), { maxBytes: 4 })), 'tooLarge');
});

/* ------------------------------ L'archive ------------------------------ */

test('crc32 — les valeurs de référence', () => {
  const enc = new TextEncoder();
  assert.equal(crc32(new Uint8Array()), 0);
  assert.equal(crc32(enc.encode('123456789')), 0xcbf43926);
  const sample = enc.encode('Découper, fusionner, réorganiser');
  assert.equal(crc32(sample), nodeCrc32(sample));
});

test('dosDateTime — date et heure MS-DOS', () => {
  const { date, time } = dosDateTime(new Date(2026, 11, 1, 13, 45, 58));
  assert.equal(date, ((2026 - 1980) << 9) | (12 << 5) | 1);
  assert.equal(time, (13 << 11) | (45 << 5) | 29);
  assert.equal(dosDateTime(new Date(1970, 0, 1)).date >> 9, 0, 'avant 1980 : ramené à 1980');
  assert.equal(dosDateTime(new Date('nope')).date, (1 << 5) | 1);
});

test('zipStore — une archive relue octet par octet', () => {
  const enc = new TextEncoder();
  const entries = [
    { name: 'a.pdf', bytes: enc.encode('%PDF-1.7 premier') },
    { name: 'dossier/é.pdf', bytes: new Uint8Array([0, 1, 2, 255]) },
    { name: 'vide.pdf', bytes: new Uint8Array() },
  ];
  const zip = zipStore(entries, { date: new Date(2026, 0, 2, 3, 4, 6) });
  const v = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const dec = new TextDecoder();

  // Fin du répertoire central : les 22 derniers octets (pas de commentaire).
  const end = zip.length - 22;
  assert.equal(v.getUint32(end, true), 0x06054b50);
  assert.equal(v.getUint16(end + 8, true), 3);
  assert.equal(v.getUint16(end + 10, true), 3);
  const cdSize = v.getUint32(end + 12, true);
  const cdOffset = v.getUint32(end + 16, true);
  assert.equal(cdOffset + cdSize, end, 'le répertoire central finit où commence son enregistrement de fin');

  let at = cdOffset;
  for (const entry of entries) {
    assert.equal(v.getUint32(at, true), 0x02014b50);
    assert.equal(v.getUint16(at + 8, true) & 0x0800, 0x0800, 'noms en UTF-8 déclarés');
    assert.equal(v.getUint16(at + 10, true), 0, 'méthode 0');
    const crc = v.getUint32(at + 16, true);
    const size = v.getUint32(at + 20, true);
    const nameLen = v.getUint16(at + 28, true);
    const local = v.getUint32(at + 42, true);
    assert.equal(dec.decode(zip.subarray(at + 46, at + 46 + nameLen)), entry.name);
    assert.equal(size, entry.bytes.length);
    assert.equal(crc, nodeCrc32(entry.bytes));

    // L'en-tête local dit la même chose, et les octets suivent.
    assert.equal(v.getUint32(local, true), 0x04034b50);
    assert.equal(v.getUint32(local + 14, true), crc);
    const localName = v.getUint16(local + 26, true);
    const dataAt = local + 30 + localName + v.getUint16(local + 28, true);
    assert.deepEqual(zip.subarray(dataAt, dataAt + size), entry.bytes);
    at += 46 + nameLen;
  }
  assert.equal(at, end);
  assert.throws(() => zipStore([{ name: '', bytes: new Uint8Array() }]), RangeError);
  assert.throws(() => zipStore([{ name: 'x', bytes: 'pas des octets' }]), TypeError);
});

/* ------------------------------ Le catalogue ------------------------------ */

test('catalogue — les trois outils sont inscrits et traduits', () => {
  for (const id of ['pdf-split', 'pdf-merge', 'pdf-organize']) {
    const entry = TOOLS.find((x) => x.id === id);
    assert.ok(entry, `${id} absent du catalogue`);
    assert.equal(entry.category, 'media');
    for (const suffix of ['name', 'desc', 'keywords']) {
      assert.ok(EN[`tool.${id}.${suffix}`], `tool.${id}.${suffix} manquant en anglais`);
      assert.ok(FR[`tool.${id}.${suffix}`], `tool.${id}.${suffix} manquant en français`);
    }
  }
  // Chaque code d'erreur que la bibliothèque peut lever a sa traduction.
  for (const c of ['empty', 'notPdf', 'truncated', 'tooLarge', 'totalTooLarge', 'unreadable', 'encrypted',
    'engineMissing', 'noPages', 'rangeTooLong', 'rangeEmpty', 'rangeSyntax', 'rangeOut', 'tooManyPages',
    'badEvery', 'badMode', 'tooManyParts', 'noFiles', 'tooManyFiles']) {
    assert.ok(FR[`pdfp.err.${c}`] && EN[`pdfp.err.${c}`], `pdfp.err.${c} non traduit`);
  }
});

/* ------------------- Le contrat de sortie, avec pdf-lib ------------------- */

let pdfLib = null;
try { pdfLib = await import('pdf-lib'); } catch { /* non vendorisée ici */ }
const withPdfLib = { skip: pdfLib ? false : 'pdf-lib n’est pas installée dans ce clone' };

/** Un document de `n` pages, chacune de largeur distincte pour la reconnaître. */
async function sample(n, label = 'A') {
  const { PDFDocument, StandardFonts } = pdfLib;
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 1; i <= n; i++) {
    const page = doc.addPage([200 + i, 300]);
    page.drawText(`${label}${i}`, { x: 20, y: 150, size: 24, font });
  }
  return doc.save();
}

/** Ce qu'écrivent les outils : les pages du plan, copiées, rotation ajoutée. */
async function write(sources, refs) {
  const { PDFDocument, degrees } = pdfLib;
  const out = await PDFDocument.create();
  for (const ref of refs) {
    const [page] = await out.copyPages(sources[ref.file ?? 0], [ref.page - 1]);
    if (ref.rotate) page.setRotation(degrees(normalizeAngle(page.getRotation().angle + ref.rotate)));
    out.addPage(page);
  }
  return PDFDocument.load(await out.save());
}

const widths = (doc) => doc.getPages().map((p) => Math.round(p.getWidth()));

test('pdf-lib — une découpe rend les pages du plan, dans l’ordre', withPdfLib, async () => {
  const src = await pdfLib.PDFDocument.load(await sample(6));
  const parts = splitPlan({ mode: 'ranges', count: 6, text: '5-3, 6' });
  const docs = [];
  for (const part of parts) docs.push(await write([src], part.pages.map((page) => ({ page }))));
  assert.deepEqual(docs.map(widths), [[205, 204, 203], [206]]);
});

test('pdf-lib — une fusion met les fichiers bout à bout', withPdfLib, async () => {
  const a = await pdfLib.PDFDocument.load(await sample(2, 'A'));
  const b = await pdfLib.PDFDocument.load(await sample(3, 'B'));
  const plan = mergePlan([{ count: 2 }, { count: 3, text: '3, 1' }]);
  const out = await write([a, b], plan);
  assert.deepEqual(widths(out), [201, 202, 203, 201]);
});

test('pdf-lib — une réorganisation ajoute la rotation à celle de la page', withPdfLib, async () => {
  const bytes = await sample(3);
  const pre = await pdfLib.PDFDocument.load(bytes);
  pre.getPage(1).setRotation(pdfLib.degrees(90));
  const src = await pdfLib.PDFDocument.load(await pre.save());
  let layout = initialLayout(3);
  layout = moveItem(layout, 2, 0);          // 3, 1, 2
  layout = rotateItems(layout, [2], 270);   // la page 2 (déjà à 90°) fait le tour : 0°
  layout = rotateItems(layout, [0], -90);   // la page 3 : 270°
  const out = await write([src], layout);
  assert.deepEqual(widths(out), [203, 201, 202]);
  assert.deepEqual(out.getPages().map((p) => p.getRotation().angle), [270, 0, 0]);
});

test('pdf-lib — le contenu est recopié, pas redessiné', withPdfLib, async () => {
  const { PDFName, PDFRawStream, PDFDict, decodePDFRawStream } = pdfLib;
  const src = await pdfLib.PDFDocument.load(await sample(2, 'Z'));
  const out = await write([src], [{ page: 2 }]);
  const page = out.getPage(0);
  // Aucune image n'est ajoutée aux ressources de la page.
  const resources = page.node.Resources();
  const xobjects = resources?.lookup(PDFName.of('XObject'));
  assert.ok(!(xobjects instanceof PDFDict) || xobjects.keys().length === 0, 'une page copiée n’a pas d’image');
  // Le texte d'origine est toujours là, en opérateurs de texte.
  const contents = page.node.Contents();
  const streams = contents instanceof PDFRawStream ? [contents]
    : contents.asArray().map((ref) => out.context.lookup(ref));
  const text = streams.map((s) => new TextDecoder('latin1').decode(decodePDFRawStream(s).decode())).join('\n');
  assert.match(text, /BT[\s\S]*Tj[\s\S]*ET/, 'le flux garde ses opérateurs de texte');
  assert.match(text, /<5A32>|\(Z2\)/, 'le texte de la page 2 est celui de la page 2');
});
