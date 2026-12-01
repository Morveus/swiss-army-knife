// Taken from another project by the same author, unchanged in substance.
// Pure, stateless Unicode transformations. Used by the UI and by the tests.

const A = 0x41; // 'A'
const a = 0x61; // 'a'
const ZERO = 0x30; // '0'

// Builds an ASCII codepoint -> styled string map from mathematical block
// offsets, with exceptions (letters already present in Letterlike Symbols
// leave holes in the Mathematical Alphanumeric blocks).
function buildMap({ upper, lower, digits, exceptions = {} }) {
  const map = {};
  for (let i = 0; i < 26; i++) {
    if (upper !== undefined) map[String.fromCharCode(A + i)] = String.fromCodePoint(upper + i);
    if (lower !== undefined) map[String.fromCharCode(a + i)] = String.fromCodePoint(lower + i);
  }
  if (digits !== undefined) {
    for (let i = 0; i < 10; i++) map[String.fromCharCode(ZERO + i)] = String.fromCodePoint(digits + i);
  }
  for (const [ch, repl] of Object.entries(exceptions)) map[ch] = repl;
  return map;
}

function mapText(text, map) {
  let out = '';
  for (const ch of text) out += map[ch] ?? ch;
  return out;
}

const MAPS = {
  sansBold: buildMap({ upper: 0x1d5d4, lower: 0x1d5ee, digits: 0x1d7ec }),
  sansItalic: buildMap({ upper: 0x1d608, lower: 0x1d622 }),
  sansBoldItalic: buildMap({ upper: 0x1d63c, lower: 0x1d656, digits: 0x1d7ec }),
  serifBold: buildMap({ upper: 0x1d400, lower: 0x1d41a, digits: 0x1d7ce }),
  serifItalic: buildMap({ upper: 0x1d434, lower: 0x1d44e, exceptions: { h: 'ℎ' } }),
  serifBoldItalic: buildMap({ upper: 0x1d468, lower: 0x1d482, digits: 0x1d7ce }),
  script: buildMap({
    upper: 0x1d49c, lower: 0x1d4b6,
    exceptions: {
      B: 'ℬ', E: 'ℰ', F: 'ℱ', H: 'ℋ', I: 'ℐ',
      L: 'ℒ', M: 'ℳ', R: 'ℛ', e: 'ℯ', g: 'ℊ', o: 'ℴ',
    },
  }),
  scriptBold: buildMap({ upper: 0x1d4d0, lower: 0x1d4ea }),
  fraktur: buildMap({
    upper: 0x1d504, lower: 0x1d51e,
    exceptions: { C: 'ℭ', H: 'ℌ', I: 'ℑ', R: 'ℜ', Z: 'ℨ' },
  }),
  frakturBold: buildMap({ upper: 0x1d56c, lower: 0x1d586 }),
  doubleStruck: buildMap({
    upper: 0x1d538, lower: 0x1d552, digits: 0x1d7d8,
    exceptions: { C: 'ℂ', H: 'ℍ', N: 'ℕ', P: 'ℙ', Q: 'ℚ', R: 'ℝ', Z: 'ℤ' },
  }),
  monospace: buildMap({ upper: 0x1d670, lower: 0x1d68a, digits: 0x1d7f6 }),
  circled: buildMap({
    upper: 0x24b6, lower: 0x24d0,
    exceptions: {
      0: '⓪', 1: '①', 2: '②', 3: '③', 4: '④',
      5: '⑤', 6: '⑥', 7: '⑦', 8: '⑧', 9: '⑨',
    },
  }),
  circledNeg: buildMap({
    upper: 0x1f150, lower: 0x1f150,
    exceptions: {
      0: '⓿', 1: '❶', 2: '❷', 3: '❸', 4: '❹',
      5: '❺', 6: '❻', 7: '❼', 8: '❽', 9: '❾',
    },
  }),
  squared: buildMap({ upper: 0x1f130, lower: 0x1f130 }),
  squaredNeg: buildMap({ upper: 0x1f170, lower: 0x1f170 }),
  fullwidth: (() => {
    const map = { ' ': '　' };
    for (let c = 0x21; c <= 0x7e; c++) map[String.fromCharCode(c)] = String.fromCodePoint(c + 0xfee0);
    return map;
  })(),
  regionalIndicator: (() => {
    const map = {};
    for (let i = 0; i < 26; i++) {
      const ri = String.fromCodePoint(0x1f1e6 + i) + '\u0020';
      map[String.fromCharCode(A + i)] = ri;
      map[String.fromCharCode(a + i)] = ri;
    }
    return map;
  })(),
  smallCaps: (() => {
    const lower = 'ᴀʙᴄᴅᴇꜰɢʜɪᴊᴋʟᴍɴᴏᴘǫʀꜱᴛᴜᴠᴡxʏᴢ';
    const map = {};
    for (let i = 0; i < 26; i++) {
      const sc = [...lower][i];
      map[String.fromCharCode(a + i)] = sc;
      map[String.fromCharCode(A + i)] = sc;
    }
    return map;
  })(),
  superscript: (() => {
    const src = 'abcdefghijklmnoprstuvwxyz0123456789+-=()';
    const dst = 'ᵃᵇᶜᵈᵉᶠᵍʰⁱʲᵏˡᵐⁿᵒᵖʳˢᵗᵘᵛʷˣʸᶻ⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁼⁽⁾';
    const map = {};
    [...src].forEach((ch, i) => { map[ch] = [...dst][i]; });
    for (let i = 0; i < 26; i++) {
      const up = String.fromCharCode(A + i);
      const lo = String.fromCharCode(a + i);
      if (map[lo]) map[up] = map[lo];
    }
    return map;
  })(),
  subscript: (() => {
    const src = 'aehijklmnoprstuvx0123456789+-=()';
    const dst = 'ₐₑₕᵢⱼₖₗₘₙₒₚᵣₛₜᵤᵥₓ₀₁₂₃₄₅₆₇₈₉₊₋₌₍₎';
    const map = {};
    [...src].forEach((ch, i) => { map[ch] = [...dst][i]; });
    for (let i = 0; i < 26; i++) {
      const up = String.fromCharCode(A + i);
      const lo = String.fromCharCode(a + i);
      if (map[lo]) map[up] = map[lo];
    }
    return map;
  })(),
  upsideDownChar: (() => {
    const src = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789.,\'"?!()[]{}<>&_';
    const dst = 'ɐqɔpǝɟƃɥıɾʞlɯuodbɹsʇnʌʍxʎz∀ꓭƆꓷƎℲ⅁HIſꓘ⅂WNOԀΌᴚS⊥∩ΛMX⅄Z0ƖᄅƐㄣϛ9ㄥ86˙\',„¿¡)(][}{><⅋‾';
    const map = {};
    [...src].forEach((ch, i) => { map[ch] = [...dst][i]; });
    return map;
  })(),
};

const COMBINING = {
  strikethrough: '̶',
  underline: '̲',
  slash: '̸',
};

function withCombining(text, mark) {
  let out = '';
  for (const ch of text) {
    out += ch;
    if (ch !== '\n' && ch !== '\r') out += mark;
  }
  return out;
}

const ZALGO_UP = [0x030d, 0x030e, 0x0304, 0x0305, 0x033f, 0x0311, 0x0306, 0x0310, 0x0352, 0x0357, 0x0351, 0x0307, 0x0308, 0x030a, 0x0342, 0x0343, 0x0344, 0x034a, 0x034b, 0x034c, 0x0303, 0x0302, 0x030c, 0x0350, 0x0300, 0x0301, 0x030b, 0x030f, 0x0312, 0x0313, 0x0314, 0x033d, 0x0309, 0x0363, 0x0364, 0x0365, 0x0366, 0x0367, 0x0368, 0x0369, 0x036a, 0x036b, 0x036c, 0x036d, 0x036e, 0x036f, 0x033e, 0x035b];
const ZALGO_DOWN = [0x0316, 0x0317, 0x0318, 0x0319, 0x031c, 0x031d, 0x031e, 0x031f, 0x0320, 0x0324, 0x0325, 0x0326, 0x0329, 0x032a, 0x032b, 0x032c, 0x032d, 0x032e, 0x032f, 0x0330, 0x0331, 0x0332, 0x0333, 0x0339, 0x033a, 0x033b, 0x033c, 0x0345, 0x0347, 0x0348, 0x0349, 0x034d, 0x034e, 0x0353, 0x0354, 0x0355, 0x0356, 0x0359, 0x035a, 0x0323];

function zalgo(text, intensity = 2, rand = Math.random) {
  let out = '';
  for (const ch of text) {
    out += ch;
    if (!/\S/.test(ch)) continue;
    const n = 1 + Math.floor(rand() * intensity);
    for (let i = 0; i < n; i++) {
      const pool = rand() < 0.5 ? ZALGO_UP : ZALGO_DOWN;
      out += String.fromCodePoint(pool[Math.floor(rand() * pool.length)]);
    }
  }
  return out;
}

function spaced(text) {
  return [...text.trim()].join(' ');
}

function upsideDown(text) {
  const flipped = mapText(text, MAPS.upsideDownChar);
  return [...flipped].reverse().join('');
}

// Ordered list of the styles the UI offers. The displayed name comes from the
// i18n catalogue (`style.<id>`), not from here: this module stays stateless and
// language-free.
export const STYLES = [
  { id: 'sans-bold', fn: (t) => mapText(t, MAPS.sansBold) },
  { id: 'sans-italic', fn: (t) => mapText(t, MAPS.sansItalic) },
  { id: 'sans-bold-italic', fn: (t) => mapText(t, MAPS.sansBoldItalic) },
  { id: 'serif-bold', fn: (t) => mapText(t, MAPS.serifBold) },
  { id: 'serif-italic', fn: (t) => mapText(t, MAPS.serifItalic) },
  { id: 'serif-bold-italic', fn: (t) => mapText(t, MAPS.serifBoldItalic) },
  { id: 'script', fn: (t) => mapText(t, MAPS.script) },
  { id: 'script-bold', fn: (t) => mapText(t, MAPS.scriptBold) },
  { id: 'fraktur', fn: (t) => mapText(t, MAPS.fraktur) },
  { id: 'fraktur-bold', fn: (t) => mapText(t, MAPS.frakturBold) },
  { id: 'double-struck', fn: (t) => mapText(t, MAPS.doubleStruck) },
  { id: 'monospace', fn: (t) => mapText(t, MAPS.monospace) },
  { id: 'small-caps', fn: (t) => mapText(t, MAPS.smallCaps) },
  { id: 'fullwidth', fn: (t) => mapText(t, MAPS.fullwidth) },
  { id: 'circled', fn: (t) => mapText(t, MAPS.circled) },
  { id: 'circled-neg', fn: (t) => mapText(t, MAPS.circledNeg) },
  { id: 'squared', fn: (t) => mapText(t, MAPS.squared) },
  { id: 'squared-neg', fn: (t) => mapText(t, MAPS.squaredNeg) },
  { id: 'regional', fn: (t) => mapText(t, MAPS.regionalIndicator) },
  { id: 'superscript', fn: (t) => mapText(t, MAPS.superscript) },
  { id: 'subscript', fn: (t) => mapText(t, MAPS.subscript) },
  { id: 'upside-down', fn: upsideDown },
  { id: 'spaced', fn: spaced },
  { id: 'strikethrough', fn: (t) => withCombining(t, COMBINING.strikethrough) },
  { id: 'underline', fn: (t) => withCombining(t, COMBINING.underline) },
  { id: 'zalgo', fn: (t) => zalgo(t) },
];

export { mapText, MAPS, withCombining, zalgo, spaced, upsideDown };
