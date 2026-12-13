/* Scenario data shared by the editor, local draft and JSON file. */
export const THEMES = Object.freeze([
  'porcelain', 'material', 'grove', 'fern', 'indigo', 'prism', 'lagoon', 'quartz', 'bloom',
]);
export const DEVICES = Object.freeze({
  iphone: [390, 844], android: [412, 892], compact: [360, 780], wide: [480, 900],
});
export const NETWORKS = Object.freeze(['wifi', '5G', '4G', '3G', 'offline']);
export const RECEIPTS = Object.freeze(['none', 'sent', 'delivered', 'read']);
export const LIMIT = Object.freeze({
  people: 12, entries: 150, name: 60, text: 1600, reaction: 20,
  imageEdge: 1280, imageLength: 1_500_000, mediaLength: 24_000_000, jsonBytes: 27_000_000,
});
const FORMAT = 'sak-conversation';
const VERSION = 1;

export function newId() {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function screenSize({ device, width, height }) {
  return device === 'custom' ? [width, height] : DEVICES[device];
}

export function newScenario(labels) {
  return {
    theme: 'porcelain', mode: 'light', device: 'iphone', width: 440, height: 900, scale: 2,
    clock: '10:24', battery: 86, signal: 4, network: 'wifi', carrier: '',
    title: '', subtitle: '', draft: '', group: false, typing: '', offset: null,
    people: [
      { id: 'alice', name: labels.me, image: null },
      { id: 'camille', name: labels.contact, image: null },
    ],
    entries: [
      { id: 'date', kind: 'date', text: labels.date },
      { id: 'hello', kind: 'message', from: 'camille', text: labels.hello, time: '10:21', status: 'none', reaction: '', image: null },
      { id: 'reply', kind: 'message', from: 'alice', text: labels.reply, time: '10:22', status: 'read', reaction: '', image: null },
      { id: 'place', kind: 'message', from: 'camille', text: labels.place, time: '10:23', status: 'none', reaction: '☕', image: null },
    ],
  };
}

export function moveEntry(entries, fromId, toId) {
  const from = entries.findIndex(({ id }) => id === fromId);
  const to = entries.findIndex(({ id }) => id === toId);
  if (from < 0 || to < 0 || from === to) return false;
  const [entry] = entries.splice(from, 1);
  entries.splice(to, 0, entry);
  return true;
}

export function mediaLength({ people, entries }) {
  let total = 0;
  for (const { image } of [...people, ...entries]) total += image?.data.length ?? 0;
  return total;
}

function need(ok) {
  if (!ok) throw new Error('invalid-scenario');
}
function record(value) {
  need(value && typeof value === 'object' && !Array.isArray(value));
  return value;
}
function string(value, max) {
  need(typeof value === 'string' && value.length <= max);
  return value;
}
function integer(value, min, max) {
  need(Number.isInteger(value) && value >= min && value <= max);
  return value;
}
function choice(value, options) {
  need(options.includes(value));
  return value;
}
function identifier(value) {
  need(typeof value === 'string' && /^[a-zA-Z0-9_-]{1,60}$/.test(value));
  return value;
}
function time(value) {
  need(typeof value === 'string' && (value === '' || /^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/.test(value)));
  return value;
}
function image(value) {
  if (value === null) return null;
  const { data, width, height } = record(value);
  // Only embedded raster media can ever reach an image decoder.
  need(typeof data === 'string' && data.length <= LIMIT.imageLength
    && /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(data));
  return { data, width: integer(width, 1, LIMIT.imageEdge), height: integer(height, 1, LIMIT.imageEdge) };
}
function unique(items) {
  const ids = new Set(items.map(({ id }) => id));
  need(ids.size === items.length);
  return ids;
}

/** Validates and projects untrusted JSON onto the v1 schema. */
export function readScenario(payload) {
  const { format, version, scenario } = record(payload);
  need(format === FORMAT && version === VERSION);
  const s = record(scenario);
  need(Array.isArray(s.people) && s.people.length >= 2 && s.people.length <= LIMIT.people);
  need(Array.isArray(s.entries) && s.entries.length <= LIMIT.entries);
  const people = s.people.map((value) => {
    const p = record(value);
    return { id: identifier(p.id), name: string(p.name, LIMIT.name), image: image(p.image) };
  });
  const authors = unique(people);
  const entries = s.entries.map((value) => {
    const e = record(value);
    const id = identifier(e.id);
    if (e.kind === 'date') return { id, kind: 'date', text: string(e.text, LIMIT.name) };
    need(e.kind === 'message' && authors.has(e.from));
    return {
      id, kind: 'message', from: e.from, text: string(e.text, LIMIT.text),
      time: time(e.time), status: choice(e.status, RECEIPTS),
      reaction: string(e.reaction, LIMIT.reaction), image: image(e.image),
    };
  });
  unique(entries);
  need(mediaLength({ people, entries }) <= LIMIT.mediaLength);
  need(typeof s.group === 'boolean' && (s.typing === '' || authors.has(s.typing)));
  return {
    theme: choice(s.theme, THEMES), mode: choice(s.mode, ['light', 'dark']),
    device: choice(s.device, [...Object.keys(DEVICES), 'custom']),
    width: integer(s.width, 320, 1024), height: integer(s.height, 520, 1400), scale: integer(s.scale, 1, 3),
    clock: time(s.clock), battery: integer(s.battery, 0, 100), signal: integer(s.signal, 0, 4),
    network: choice(s.network, NETWORKS), carrier: string(s.carrier, 24),
    title: string(s.title, LIMIT.name), subtitle: string(s.subtitle, LIMIT.name),
    draft: string(s.draft, LIMIT.name), group: s.group, typing: s.typing,
    offset: s.offset === null ? null : integer(s.offset, 0, 2_000_000), people, entries,
  };
}

export function scenarioFile(scenario) {
  return { format: FORMAT, version: VERSION, scenario };
}

/** A zero offset is the top of the thread; null follows its newest message. */
export const viewportOffset = (offset, overflow) => Math.min(offset ?? overflow, overflow);

const graphemes = typeof Intl.Segmenter === 'function'
  ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;

function characters(text) {
  return graphemes ? Array.from(graphemes.segment(text), ({ segment }) => segment) : Array.from(text);
}

export function initials(name) {
  return name.trim().split(/\s+/u).slice(0, 2).map((part) => characters(part)[0] ?? '').join('').toLocaleUpperCase();
}

export function fitLabel(text, width, measure) {
  if (measure(text) <= width) return text;
  const letters = characters(text);
  while (letters.length && measure(letters.join('') + '…') > width) letters.pop();
  return letters.join('') + '…';
}

/** Wrap at whitespace first and split long words on grapheme boundaries. */
export function wrapText(text, width, measure) {
  const lines = [];
  for (const paragraph of text.split(/\r\n?|\n/u)) {
    let line = '';
    for (const word of paragraph.match(/\S+|[^\S\n]+/gu) ?? []) {
      if (measure(line + word) <= width) {
        line += word;
        continue;
      }
      if (line.trim()) lines.push(line.trimEnd());
      line = '';
      if (!word.trim()) continue;
      if (measure(word) <= width) {
        line = word;
        continue;
      }
      for (const letter of characters(word)) {
        if (line && measure(line + letter) > width) {
          lines.push(line);
          line = '';
        }
        line += letter;
      }
    }
    lines.push(line.trimEnd());
  }
  return lines;
}
