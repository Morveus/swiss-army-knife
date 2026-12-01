/* Le détecteur SynthID heuristique. Le canvas et le worker vivent dans le
   navigateur ; le calcul (lib/synthid.js) et la lecture de provenance
   (lib/c2pa.js) se vérifient ici, sur des images et des fichiers fabriqués :
   aucune image tierce n'entre dans le dépôt. */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  SIZE, V1_CARRIERS, GRID_CARRIERS, AXIS_CARRIERS, MODEL, BANDS,
  fft, fft2d, binIndex, signedFreq, ringIndex, ringZ, phaseMatch, prominence,
  scoreFeatures, band, analyse, shift, colorize, mapPoint, inputWarnings, wrapAngle,
} from '../public/js/lib/synthid.js';
import {
  decodeCbor, tryCbor, Tagged, readBoxes, findJumbf, readC2pa, readProvenance,
  pngText, matchGenerator, hasC2paSignature,
} from '../public/js/lib/c2pa.js';
import { TOOLS, byId } from '../public/js/registry.js';
import { APP_SCRIPTS } from '../public/js/trusted.js';
import { EN } from '../public/js/i18n/en.js';
import { FR } from '../public/js/i18n/fr.js';
import { VIEWS } from '../public/js/tools/synthid.js';

/* ------------------------------- outillage -------------------------------- */

/** Générateur pseudo-aléatoire déterministe (mulberry32). */
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let x = a;
    x = Math.imul(x ^ (x >>> 15), x | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

function dft(re, im) {
  const n = re.length;
  const or = new Float64Array(n);
  const oi = new Float64Array(n);
  for (let k = 0; k < n; k++) {
    for (let t = 0; t < n; t++) {
      const a = (-2 * Math.PI * k * t) / n;
      or[k] += re[t] * Math.cos(a) - im[t] * Math.sin(a);
      oi[k] += re[t] * Math.sin(a) + im[t] * Math.cos(a);
    }
  }
  return [or, oi];
}

/** Une image RVBA `n` × `n` grise, bruitée, à laquelle on ajoute des cosinus. */
function image(n, { seed = 1, noise = 30, waves = [] } = {}) {
  const r = rng(seed);
  const rgba = new Uint8ClampedArray(n * n * 4);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      let v = 128 + (r() - 0.5) * 2 * noise;
      for (const { fy, fx, phase, amp } of waves) v += amp * Math.cos((2 * Math.PI * (fy * y + fx * x)) / n + phase);
      const i = (y * n + x) * 4;
      rgba[i] = v; rgba[i + 1] = v; rgba[i + 2] = v; rgba[i + 3] = 255;
    }
  }
  return rgba;
}

/** Un filigrane synthétique : les porteuses publiées, à leur phase, et les deux grilles. */
const WATERMARK = [
  ...V1_CARRIERS.map(([fy, fx, phase]) => ({ fy, fx, phase, amp: 2.5 })),
  ...GRID_CARRIERS.filter(([fy, fx]) => fy > 0 || (fy === 0 && fx > 0)).map(([fy, fx]) => ({ fy, fx, phase: 0.3, amp: 2.5 })),
  ...AXIS_CARRIERS.filter(([, fx]) => fx > 0).map(([fy, fx]) => ({ fy, fx, phase: 1.1, amp: 2.5 })),
];

/* ----------------------------------- FFT ---------------------------------- */

test('fft : égale à la DFT directe, et l’inverse rend le signal', () => {
  const r = rng(7);
  for (const n of [1, 2, 8, 64]) {
    const re = Float64Array.from({ length: n }, () => r() - 0.5);
    const im = Float64Array.from({ length: n }, () => r() - 0.5);
    const [er, ei] = dft(re, im);
    const ar = Float64Array.from(re); const ai = Float64Array.from(im);
    fft(ar, ai);
    for (let k = 0; k < n; k++) {
      assert.ok(Math.abs(ar[k] - er[k]) < 1e-9 && Math.abs(ai[k] - ei[k]) < 1e-9, `n=${n} k=${k}`);
    }
    fft(ar, ai, { inverse: true });
    for (let k = 0; k < n; k++) assert.ok(Math.abs(ar[k] - re[k]) < 1e-12 && Math.abs(ai[k] - im[k]) < 1e-12);
  }
  assert.throws(() => fft(new Float64Array(6), new Float64Array(6)), RangeError);
});

test('fft2d : même convention que numpy.fft.fft2 : un cosinus tombe dans ses deux bins', () => {
  const n = 16;
  const re = new Float64Array(n * n);
  const im = new Float64Array(n * n);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) re[y * n + x] = Math.cos((2 * Math.PI * (3 * y + 5 * x)) / n + 0.7);
  fft2d(re, im, n);
  const at = binIndex(3, 5, n);
  const conj = binIndex(-3, -5, n);
  assert.ok(Math.abs(Math.hypot(re[at], im[at]) - (n * n) / 2) < 1e-6);
  assert.ok(Math.abs(Math.atan2(im[at], re[at]) - 0.7) < 1e-9);
  assert.ok(Math.abs(Math.atan2(im[conj], re[conj]) + 0.7) < 1e-9);
  let other = 0;
  for (let i = 0; i < n * n; i++) if (i !== at && i !== conj) other = Math.max(other, Math.hypot(re[i], im[i]));
  assert.ok(other < 1e-6);
});

test('index et décalage : fréquences signées, fftshift, position sur la carte', () => {
  assert.deepEqual([0, 1, 7, 8, 9, 15].map((k) => signedFreq(k, 16)), [0, 1, 7, -8, -7, -1]);
  assert.equal(binIndex(-1, -1, 4), 15);
  assert.equal(binIndex(1, 2, 4), 6);
  const v = Uint8Array.from({ length: 16 }, (_, i) => i);
  const s = shift(v, 4);
  assert.equal(s[2 * 4 + 2], 0);                     // la fréquence nulle au centre
  assert.deepEqual(mapPoint(0, 0, 512), { x: 256, y: 256 });
  assert.deepEqual(mapPoint(-5, 7, 512), { x: 263, y: 251 });
  assert.ok(Math.abs(wrapAngle(3 * Math.PI) - Math.PI) < 1e-9 || Math.abs(wrapAngle(3 * Math.PI) + Math.PI) < 1e-9);
});

/* --------------------------------- mesures -------------------------------- */

test('ringZ : un pic isolé ressort de son anneau, un anneau uni non', () => {
  const n = 64;
  const rings = ringIndex(n);
  const values = new Float64Array(n * n).fill(1);
  const r = rng(3);
  for (let i = 0; i < values.length; i++) values[i] += r() * 0.1;
  values[binIndex(10, 10, n)] = 5;
  const z = ringZ(values, rings);
  assert.ok(z[binIndex(10, 10, n)] > 50);
  assert.ok(Math.abs(prominence(z, n, [[0, 20], [20, 0]])) < 3);
});

test('phaseMatch : 1 à la phase de référence, 0 à l’opposé, 0,5 au hasard', () => {
  const n = SIZE;
  const re = new Float64Array(n * n);
  const im = new Float64Array(n * n);
  const put = (delta) => {
    for (const [fy, fx, ref] of V1_CARRIERS) {
      re[binIndex(fy, fx, n)] = Math.cos(ref + delta); im[binIndex(fy, fx, n)] = Math.sin(ref + delta);
      re[binIndex(-fy, -fx, n)] = Math.cos(ref + delta); im[binIndex(-fy, -fx, n)] = -Math.sin(ref + delta);
    }
  };
  put(0);
  assert.ok(Math.abs(phaseMatch(re, im, n) - 1) < 1e-9);
  put(Math.PI);
  assert.ok(phaseMatch(re, im, n) < 1e-9);
  put(Math.PI / 2);
  assert.ok(Math.abs(phaseMatch(re, im, n) - 0.5) < 1e-9);
});

test('score : croît avec chaque mesure, bandes à 35 et 70 %', () => {
  const base = { phase: MODEL.mean[0], grid: MODEL.mean[1], axis: MODEL.mean[2] };
  const p0 = scoreFeatures(base).probability;
  for (const k of ['phase', 'grid', 'axis']) assert.ok(scoreFeatures({ ...base, [k]: base[k] + 0.5 }).probability > p0, k);
  assert.ok(scoreFeatures({ phase: 0.5, grid: 1.2, axis: 0.5 }).probability < 0.5);
  assert.ok(scoreFeatures({ phase: 0.7, grid: 2.1, axis: 1.5 }).probability > 0.7);
  assert.equal(scoreFeatures({ phase: NaN, grid: NaN, axis: NaN }).probability > 0, true);
  assert.equal(band(0.1), 'low');
  assert.equal(band(BANDS.low), 'uncertain');
  assert.equal(band(0.69), 'uncertain');
  assert.equal(band(BANDS.high), 'high');
  assert.equal(band(NaN), 'low');
});

test('analyse : un filigrane synthétique aux porteuses publiées est vu, du bruit seul ne l’est pas', () => {
  const marked = analyse(image(SIZE, { seed: 11, waves: WATERMARK }), SIZE);
  const clean = analyse(image(SIZE, { seed: 11 }), SIZE);
  assert.ok(marked.features.phase > 0.95, `phase ${marked.features.phase}`);
  assert.ok(marked.features.grid > 5 && marked.features.axis > 5);
  assert.equal(marked.band, 'high');
  assert.ok(Math.abs(clean.features.phase - 0.5) < 0.2, `phase ${clean.features.phase}`);
  assert.ok(Math.abs(clean.features.grid) < 1.5 && Math.abs(clean.features.axis) < 1.5);
  assert.ok(clean.probability < marked.probability);
  assert.notEqual(clean.band, 'high');
  // Les porteuses de la grille sont marquées saillantes, et listées avec leur nature.
  assert.equal(marked.carriers.length, V1_CARRIERS.length + GRID_CARRIERS.length + AXIS_CARRIERS.length);
  assert.ok(marked.carriers.filter((c) => c.kind === 'grid').every((c) => c.z > 3));
  // Les cartes : trois carrés d'octets, le spectre centré sur la fréquence nulle.
  for (const k of ['spectrum', 'residual', 'suspect']) {
    assert.ok(marked.maps[k] instanceof Uint8Array && marked.maps[k].length === SIZE * SIZE, k);
  }
  const { x, y } = mapPoint(48, 88);
  assert.ok(marked.maps.suspect[y * SIZE + x] > 200);
  assert.throws(() => analyse(new Uint8ClampedArray(16), 3), RangeError);
});

test('analyse : rend des tableaux transférables, et prévient de ses étapes', () => {
  const phases = [];
  const r = analyse(image(64, { seed: 2 }), 64, (p, ratio) => phases.push([p, ratio]));
  assert.equal(r.size, 64);
  assert.ok(phases.length >= 4 && phases.at(-1)[1] === 1);
  assert.ok(structuredClone(r).features.phase === r.features.phase);
});

test('affichage : colorisation par table ou en gris, avertissements d’entrée', () => {
  const lut = new Uint8Array(256 * 3);
  lut[255 * 3] = 9; lut[255 * 3 + 1] = 8; lut[255 * 3 + 2] = 7;
  assert.deepEqual([...colorize(Uint8Array.of(255), lut)], [9, 8, 7, 255]);
  assert.deepEqual([...colorize(Uint8Array.of(40))], [40, 40, 40, 255]);
  assert.deepEqual(inputWarnings({ width: 1024, height: 1024 }), []);
  assert.deepEqual(inputWarnings({ width: 200, height: 900 }), ['small', 'ratio']);
});

/* ---------------------------------- CBOR ---------------------------------- */

const hex = (s) => Uint8Array.from(s.match(/../g).map((x) => parseInt(x, 16)));

test('CBOR : vecteurs de la RFC 8949', () => {
  const v = (h) => decodeCbor(hex(h)).value;
  assert.equal(v('00'), 0);
  assert.equal(v('17'), 23);
  assert.equal(v('1818'), 24);
  assert.equal(v('190100'), 256);
  assert.equal(v('1a000f4240'), 1000000);
  assert.equal(v('1b000000e8d4a51000'), 1000000000000);
  assert.equal(v('20'), -1);
  assert.equal(v('3903e7'), -1000);
  assert.equal(v('f93c00'), 1);
  assert.equal(v('f90001'), 5.960464477539063e-8);
  assert.equal(v('f97c00'), Infinity);
  assert.equal(v('fa47c35000'), 100000);
  assert.equal(v('fb3ff199999999999a'), 1.1);
  assert.equal(v('f4'), false);
  assert.equal(v('f5'), true);
  assert.equal(v('f6'), null);
  assert.equal(v('6449455446'), 'IETF');
  assert.equal(v('62c3bc'), 'ü');
  assert.deepEqual([...v('4401020304')], [1, 2, 3, 4]);
  assert.deepEqual(v('83010203'), [1, 2, 3]);
  assert.deepEqual(v('9f018202039f0405ffff'), [1, [2, 3], [4, 5]]);
  assert.equal(v('7f657374726561646d696e67ff'), 'streaming');
  const m = v('a26161016162820203');
  assert.ok(m instanceof Map);
  assert.equal(m.get('a'), 1);
  assert.deepEqual(m.get('b'), [2, 3]);
  const tagged = v('c11a514b67b0');
  assert.ok(tagged instanceof Tagged && tagged.tag === 1 && tagged.value === 1363896240);
});

test('CBOR : hostile : tronqué, trop profond, clé __proto__', () => {
  assert.throws(() => decodeCbor(hex('1a0000')), RangeError);
  assert.throws(() => decodeCbor(hex('5a00ffffff00')), RangeError);
  assert.throws(() => decodeCbor(new Uint8Array(64).fill(0x81)), RangeError);
  assert.equal(tryCbor(hex('ff')), null);
  // { "__proto__": { "polluted": 1 } } : une entrée de Map, pas un prototype.
  const evil = new Uint8Array([0xa1, 0x69, ...new TextEncoder().encode('__proto__'), 0xa1, 0x68, ...new TextEncoder().encode('polluted'), 0x01]);
  const m = decodeCbor(evil).value;
  assert.ok(m instanceof Map && m.get('__proto__') instanceof Map);
  assert.equal({}.polluted, undefined);
});

/* ---------------------------- fichiers fabriqués --------------------------- */

const te = new TextEncoder();
const cat = (...parts) => {
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
};
const be32 = (n) => Uint8Array.of(n >>> 24, (n >> 16) & 255, (n >> 8) & 255, n & 255);
const be16 = (n) => Uint8Array.of((n >> 8) & 255, n & 255);

/** Un encodeur CBOR minimal pour fabriquer des manifestes. */
function cbor(v) {
  const head = (major, n) => {
    if (n < 24) return Uint8Array.of((major << 5) | n);
    if (n < 256) return Uint8Array.of((major << 5) | 24, n);
    if (n < 65536) return cat(Uint8Array.of((major << 5) | 25), be16(n));
    return cat(Uint8Array.of((major << 5) | 26), be32(n));
  };
  if (v === null) return Uint8Array.of(0xf6);
  if (typeof v === 'number') return v >= 0 ? head(0, v) : head(1, -1 - v);
  if (typeof v === 'string') { const b = te.encode(v); return cat(head(3, b.length), b); }
  if (v instanceof Uint8Array) return cat(head(2, v.length), v);
  if (Array.isArray(v)) return cat(head(4, v.length), ...v.map(cbor));
  if (v instanceof Tagged) return cat(head(6, v.tag), cbor(v.value));
  const entries = v instanceof Map ? [...v] : Object.entries(v);
  return cat(head(5, entries.length), ...entries.flatMap(([k, x]) => [cbor(k), cbor(x)]));
}

const box = (type, payload) => cat(be32(8 + payload.length), te.encode(type), payload);
const C2PA_UUID = new Uint8Array(16).fill(0x11);
const superbox = (label, ...children) => box('jumb', cat(box('jumd', cat(C2PA_UUID, Uint8Array.of(0x03), te.encode(label), Uint8Array.of(0))), ...children));
const cborBox = (label, value) => superbox(label, box('cbor', cbor(value)));

/** Un magasin C2PA : déclaration, actions, et une signature COSE sans certificat. */
function manifestStore({ generator = 'Test Generator/1.0', sourceType = 'trainedAlgorithmicMedia', agent = 'Gemini' } = {}) {
  return superbox('c2pa',
    superbox('urn:uuid:test',
      superbox('c2pa.assertions',
        cborBox('c2pa.actions', { actions: [{ action: 'c2pa.created', softwareAgent: agent, digitalSourceType: `http://cv.iptc.org/newscodes/digitalsourcetype/${sourceType}` }] }),
        cborBox('c2pa.hash.data', { name: 'jumbf manifest', alg: 'sha256' })),
      cborBox('c2pa.claim', { claim_generator: generator, 'dc:title': 'image.jpg', 'dc:format': 'image/jpeg' }),
      cborBox('c2pa.signature', new Tagged(18, [new Uint8Array(0), new Map(), null, new Uint8Array(4)]))));
}

/** Un JPEG minimal dont le magasin JUMBF est découpé sur plusieurs segments APP11. */
function jpegWith(store, parts = 2) {
  const head = store.subarray(0, 8);
  const body = store.subarray(8);
  const step = Math.ceil(body.length / parts);
  const segments = [];
  for (let k = 0; k < parts; k++) {
    const chunk = body.subarray(k * step, (k + 1) * step);
    const data = cat(te.encode('JP'), be16(1), be32(k + 1), head, chunk);
    segments.push(cat(Uint8Array.of(0xff, 0xeb), be16(data.length + 2), data));
  }
  // Ordre volontairement inversé : c'est le numéro de séquence qui fait foi.
  segments.reverse();
  return cat(Uint8Array.of(0xff, 0xd8), ...segments, Uint8Array.of(0xff, 0xd9), new Uint8Array(16));
}

function crc32(bytes) {
  let c = ~0;
  for (const b of bytes) { c ^= b; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); }
  return ~c >>> 0;
}
const pngChunk = (type, data) => cat(be32(data.length), te.encode(type), data, be32(crc32(cat(te.encode(type), data))));
const PNG_SIG = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
const pngWith = (...chunks) => cat(PNG_SIG, pngChunk('IHDR', new Uint8Array(13)), ...chunks, pngChunk('IEND', new Uint8Array(0)));

/** Un JPEG avec un segment XMP. */
const jpegXmp = (xmp) => {
  const data = cat(te.encode('http://ns.adobe.com/xap/1.0/\0'), te.encode(xmp));
  return cat(Uint8Array.of(0xff, 0xd8, 0xff, 0xe1), be16(data.length + 2), data, Uint8Array.of(0xff, 0xd9), new Uint8Array(16));
};

/* ------------------------------ provenance -------------------------------- */

test('JUMBF : boîtes et superboîtes, libellés lus dans jumd', () => {
  const store = manifestStore();
  const boxes = readBoxes(store);
  assert.equal(boxes.length, 1);
  assert.equal(boxes[0].label, 'c2pa');
  assert.equal(boxes[0].children.find((c) => c.type === 'jumb').label, 'urn:uuid:test');
  // Une longueur qui déborde arrête la lecture sans lever.
  assert.deepEqual(readBoxes(cat(be32(999), te.encode('jumb'))), []);
});

test('C2PA : JPEG : segments APP11 recollés dans l’ordre, déclaration et actions lues', () => {
  const file = jpegWith(manifestStore(), 3);
  const store = findJumbf(file);
  assert.equal(store.where, 'APP11');
  assert.deepEqual([...store.bytes], [...manifestStore()]);
  const c2pa = readC2pa(file);
  assert.equal(c2pa.present, true);
  assert.equal(c2pa.manifests.length, 1);
  assert.equal(c2pa.active.generator, 'Test Generator/1.0');
  assert.equal(c2pa.active.title, 'image.jpg');
  assert.deepEqual(c2pa.active.assertions, ['c2pa.actions', 'c2pa.hash.data']);
  assert.equal(c2pa.active.actions[0].softwareAgent, 'Gemini');
  assert.equal(c2pa.active.signer, null);
  const prov = readProvenance(file);
  assert.equal(prov.verdict, 'declared-ai');
  assert.deepEqual(prov.generators, ['google']);
  assert.ok(prov.clues.some((c) => c.kind === 'ai-source'));
});

test('C2PA : PNG caBX ; capture d’appareil signée : du C2PA, pas d’IA', () => {
  const file = pngWith(pngChunk('caBX', manifestStore({ generator: 'Pixel Camera', sourceType: 'digitalCapture', agent: 'Pixel Camera' })));
  const prov = readProvenance(file);
  assert.equal(prov.c2pa.where, 'caBX');
  assert.equal(prov.verdict, 'c2pa');
  assert.deepEqual(prov.generators, []);
});

test('provenance : blocs texte PNG, XMP, fabricant et manifeste retiré', () => {
  const sd = pngWith(pngChunk('tEXt', te.encode('parameters\0a cat, Steps: 20, Sampler: Euler a')));
  assert.deepEqual(pngText(sd), [{ key: 'parameters', text: 'a cat, Steps: 20, Sampler: Euler a', compressed: false }]);
  const p1 = readProvenance(sd);
  assert.equal(p1.verdict, 'declared-ai');
  assert.deepEqual(p1.generators, ['stability']);

  const xmp = jpegXmp('<x:xmpmeta><rdf:Description Iptc4xmpExt:DigitalSourceType="http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia" xmp:CreatorTool="Adobe Firefly"/></x:xmpmeta>');
  const p2 = readProvenance(xmp);
  assert.equal(p2.verdict, 'declared-ai');
  assert.deepEqual(p2.generators, ['adobe']);

  // Une description libre qui nomme les Gémeaux ne déclare rien.
  const free = jpegXmp('<x:xmpmeta><rdf:Description dc:description="Gemini constellation, long exposure"/></x:xmpmeta>');
  assert.equal(readProvenance(free).verdict, 'none');

  const gone = jpegXmp('<x:xmpmeta><rdf:Description dcterms:provenance="self#jumbf=/c2pa/urn:uuid:1/c2pa.claim"/></x:xmpmeta>');
  const p3 = readProvenance(gone);
  assert.equal(p3.verdict, 'c2pa-missing');
  assert.equal(p3.c2pa.present, false);
  assert.equal(hasC2paSignature(gone), false);

  assert.equal(readProvenance(new Uint8Array(32)).verdict, 'none');
});

test('générateurs : des noms de produits, jamais un simple fabricant', () => {
  assert.equal(matchGenerator('Made with Google AI'), 'google');
  assert.equal(matchGenerator('Nano Banana Pro'), 'google');
  assert.equal(matchGenerator('DALL·E 3'), 'openai');
  assert.equal(matchGenerator('GPT-4o'), 'openai');
  assert.equal(matchGenerator('Midjourney v7'), 'midjourney');
  assert.equal(matchGenerator('FLUX.1 [dev]'), 'bfl');
  assert.equal(matchGenerator('Google'), '');
  assert.equal(matchGenerator('Pixel 9 Pro'), '');
  assert.equal(matchGenerator('Adobe Photoshop 26.0'), '');
  assert.equal(matchGenerator('flux lumineux'), '');
});

/* ------------------------------- inscription ------------------------------- */

test('l’outil est inscrit, traduit, son worker est déclaré et il n’écrit pas de HTML', () => {
  const tool = byId('synthid');
  assert.ok(tool && tool.category === 'media');
  assert.ok(TOOLS.includes(tool));
  for (const cat of [EN, FR]) for (const k of ['name', 'desc', 'keywords']) assert.ok(cat[`tool.synthid.${k}`]);
  assert.ok(APP_SCRIPTS.includes('/js/workers/synthid-worker.js'));
  assert.deepEqual(VIEWS, ['spectrum', 'residual', 'suspect']);
  for (const file of ['tools/synthid.js', 'workers/synthid-worker.js', 'lib/synthid.js', 'lib/c2pa.js']) {
    const src = readFileSync(new URL(`../public/js/${file}`, import.meta.url), 'utf8');
    assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|fetch\(|XMLHttpRequest|sendBeacon|WebSocket/.test(src), file);
  }
  // L'avertissement est dans les deux langues, et dit que ce n'est pas le détecteur officiel.
  assert.match(FR['sid.disclaimer'], /pas le détecteur officiel/);
  assert.match(EN['sid.disclaimer'], /not Google's official detector/);
});

test('toutes les clés sid.* employées par l’outil existent des deux côtés', () => {
  const src = readFileSync(new URL('../public/js/tools/synthid.js', import.meta.url), 'utf8');
  const keys = new Set([...src.matchAll(/t\('(sid\.[\w.-]+)'/g)].map((m) => m[1]));
  for (const pre of ['view', 'caption', 'legend']) for (const v of VIEWS) keys.add(`sid.${pre}.${v}`);
  for (const b of ['low', 'uncertain', 'high']) { keys.add(`sid.band.${b}`); keys.add(`sid.read.${b}`); keys.add(`sid.level.${b}`); }
  for (const v of ['declared-ai', 'c2pa', 'c2pa-missing', 'none']) { keys.add(`sid.prov.${v}`); keys.add(`sid.prov.${v}.hint`); }
  for (const g of ['google', 'openai', 'adobe', 'microsoft', 'meta', 'nvidia', 'midjourney', 'stability', 'bfl', 'xai', 'other-ai']) keys.add(`sid.gen.${g}`);
  for (const i of ['phase', 'grid', 'axis', 'peaks']) { keys.add(`sid.ind.${i}`); keys.add(`sid.ind.${i}.hint`); }
  for (const w of ['small', 'ratio', 'jpeg']) keys.add(`sid.warn.${w}`);
  for (const k of keys) {
    assert.ok(k in EN, `${k} missing in English`);
    assert.ok(k in FR, `${k} missing in French`);
  }
});
