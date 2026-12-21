/* Tool catalogue. One entry = one module loaded on demand.
   The metadata stays here so that navigation and search work without
   downloading every module at start-up.

   Name, description and keywords live in the i18n catalogues: an entry
   therefore carries only what does not translate (id, category, icon). */

import { t } from './i18n.js';
import { EN } from './i18n/en.js';
import { FR } from './i18n/fr.js';

/* L'ordre des familles est celui du menu, de la barre latérale et des onglets
   de l'accueil : il est décidé par l'usage, pas par l'histoire du catalogue.
   Média, Entrées et sorties, Outils puis Web viennent en tête ;
   la suite compte moins. Les dix premières familles reçoivent ⌥1–0 dans cet
   ordre : y toucher redistribue les raccourcis. */
export const CATEGORIES = ['media', 'io', 'tools', 'web', 'encoding', 'text', 'crypto', 'generators', 'time', 'system', 'boardgames', 'math', 'av'];

export const TOOLS = [
  { id: 'base64', category: 'encoding', icon: 'binary' },
  { id: 'basen', category: 'encoding', icon: 'binary' },
  { id: 'url', category: 'encoding', icon: 'link' },
  { id: 'html-entities', category: 'encoding', icon: 'code' },
  { id: 'json', category: 'encoding', icon: 'braces' },
  { id: 'json-diff', category: 'encoding', icon: 'diff' },
  { id: 'csv', category: 'encoding', icon: 'checklist' },
  { id: 'xml', category: 'encoding', icon: 'code' },
  { id: 'html-markdown', category: 'encoding', icon: 'type' },
  { id: 'number-base', category: 'encoding', icon: 'hash' },
  { id: 'ieee754', category: 'encoding', icon: 'binary' },
  { id: 'roman', category: 'encoding', icon: 'ruler' },
  { id: 'toml', category: 'encoding', icon: 'file' },
  { id: 'yaml', category: 'encoding', icon: 'file' },
  { id: 'data-uri', category: 'encoding', icon: 'link' },
  { id: 'protobuf', category: 'encoding', icon: 'binary' },
  { id: 'gzip', category: 'encoding', icon: 'archive' },
  { id: 'text-bytes', category: 'encoding', icon: 'binary' },

  { id: 'case-convert', category: 'text', icon: 'type' },
  { id: 'stylish-text', category: 'text', icon: 'wand' },
  { id: 'ascii-art', category: 'text', icon: 'terminal' },
  { id: 'emoji', category: 'text', icon: 'smile' },
  { id: 'slugify', category: 'text', icon: 'link' },
  { id: 'numeronym', category: 'text', icon: 'ruler' },
  { id: 'text-stats', category: 'text', icon: 'sigma' },
  { id: 'lines', category: 'text', icon: 'checklist' },
  { id: 'invisible-chars', category: 'text', icon: 'eye' },
  { id: 'entropy', category: 'text', icon: 'activity' },
  { id: 'diff', category: 'text', icon: 'diff' },
  { id: 'regex', category: 'text', icon: 'filter' },
  { id: 'indent', category: 'text', icon: 'ruler' },
  { id: 'richtext', category: 'text', icon: 'code' },
  { id: 'markdown', category: 'text', icon: 'file' },
  { id: 'mask', category: 'text', icon: 'shield' },
  { id: 'nato', category: 'text', icon: 'radio' },
  { id: 'sql-format', category: 'text', icon: 'code' },

  { id: 'hash', category: 'crypto', icon: 'hash' },
  { id: 'file-verify', category: 'crypto', icon: 'shield-check' },
  { id: 'hmac', category: 'crypto', icon: 'key' },
  { id: 'totp', category: 'crypto', icon: 'timer' },
  { id: 'aes-crypt', category: 'crypto', icon: 'lock' },
  { id: 'bcrypt', category: 'crypto', icon: 'lock' },
  { id: 'ssh-key', category: 'crypto', icon: 'key' },
  { id: 'jwt', category: 'crypto', icon: 'shield' },
  { id: 'x509', category: 'crypto', icon: 'shield-check' },
  { id: 'pdf-sign', category: 'crypto', icon: 'file' },
  { id: 'shamir', category: 'crypto', icon: 'key' },
  { id: 'bip39', category: 'crypto', icon: 'dice' },
  { id: 'keypair', category: 'crypto', icon: 'key' },

  { id: 'uuid', category: 'generators', icon: 'dice' },
  { id: 'password', category: 'generators', icon: 'lock' },
  { id: 'passphrase', category: 'generators', icon: 'key' },
  { id: 'random-bytes', category: 'generators', icon: 'binary' },
  { id: 'lorem', category: 'generators', icon: 'book' },
  { id: 'fake-data', category: 'generators', icon: 'dice' },
  { id: 'gitignore', category: 'generators', icon: 'file' },

  { id: 'color', category: 'web', icon: 'palette' },
  { id: 'palette', category: 'web', icon: 'image' },
  { id: 'qrcode', category: 'web', icon: 'qr' },
  { id: 'qr-read', category: 'web', icon: 'camera' },
  { id: 'barcode', category: 'web', icon: 'barcode' },
  { id: 'favicon', category: 'web', icon: 'image' },
  { id: 'curl-to-fetch', category: 'web', icon: 'terminal' },
  { id: 'svg-optimize', category: 'web', icon: 'image' },
  { id: 'meta-tags', category: 'web', icon: 'globe' },
  { id: 'email-normalize', category: 'web', icon: 'mail' },
  { id: 'basic-auth', category: 'web', icon: 'lock' },
  { id: 'query-env', category: 'web', icon: 'braces' },
  { id: 'punycode', category: 'web', icon: 'globe' },
  { id: 'link-unwrap', category: 'web', icon: 'shield' },
  { id: 'har-viewer', category: 'web', icon: 'network' },
  { id: 'http-headers', category: 'web', icon: 'network' },
  { id: 'bezier-gradient', category: 'web', icon: 'activity' },
  { id: 'color-wheel', category: 'web', icon: 'palette' },

  { id: 'cron', category: 'time', icon: 'calendar' },
  { id: 'datetime', category: 'time', icon: 'clock' },
  { id: 'date-calc', category: 'time', icon: 'calendar' },
  { id: 'eta', category: 'time', icon: 'timer' },
  { id: 'duration', category: 'time', icon: 'clock' },
  { id: 'bench-compare', category: 'time', icon: 'sigma' },
  { id: 'timezones', category: 'time', icon: 'globe' },

  { id: 'chmod', category: 'system', icon: 'terminal' },
  { id: 'cidr', category: 'system', icon: 'network' },
  { id: 'ipv4-convert', category: 'system', icon: 'binary' },
  { id: 'ip-range', category: 'system', icon: 'network' },
  { id: 'ipv6', category: 'system', icon: 'network' },
  { id: 'ula', category: 'system', icon: 'shield' },
  { id: 'mac', category: 'system', icon: 'network' },
  { id: 'hexdump', category: 'system', icon: 'binary' },
  { id: 'device-info', category: 'system', icon: 'monitor' },
  { id: 'docker-run', category: 'system', icon: 'terminal' },

  { id: 'tally', category: 'tools', icon: 'counter' },
  { id: 'timer', category: 'tools', icon: 'timer' },
  { id: 'todo', category: 'tools', icon: 'checklist' },
  { id: 'stopwatch', category: 'tools', icon: 'activity' },
  { id: 'calculator', category: 'tools', icon: 'calculator' },
  { id: 'percentage', category: 'tools', icon: 'percent' },
  { id: 'unit-convert', category: 'tools', icon: 'ruler' },
  { id: 'cheatsheet', category: 'tools', icon: 'book' },
  { id: 'ref-tables', category: 'tools', icon: 'checklist' },
  { id: 'id-check', category: 'tools', icon: 'shield' },
  { id: 'phone-number', category: 'tools', icon: 'phone' },

  /* Jeux de société : la famille de l'appareil posé à plat au milieu de la
     table. Le tirage au sort y a rejoint les treize autres :
     c'est le même geste, dans la situation d'usage qui le réclame. */
  { id: 'draw', category: 'boardgames', icon: 'dice' },
  { id: 'touch-draw', category: 'boardgames', icon: 'hand' },
  { id: 'scorepad', category: 'boardgames', icon: 'checklist' },
  { id: 'turn-clock', category: 'boardgames', icon: 'timer' },
  { id: 'secret-roles', category: 'boardgames', icon: 'eye' },
  { id: 'party-words', category: 'boardgames', icon: 'smile' },
  { id: 'buzzer', category: 'boardgames', icon: 'alert' },
  { id: 'card-deck', category: 'boardgames', icon: 'archive' },
  { id: 'card-scoring', category: 'boardgames', icon: 'calculator' },
  { id: 'teams', category: 'boardgames', icon: 'network' },
  { id: 'bingo', category: 'boardgames', icon: 'hash' },
  { id: 'secret-vote', category: 'boardgames', icon: 'shield' },
  { id: 'game-picker', category: 'boardgames', icon: 'compass' },

  { id: 'right-triangle', category: 'math', icon: 'ruler' },
  { id: 'area-volume', category: 'math', icon: 'archive' },
  { id: 'proportion', category: 'math', icon: 'percent' },
  { id: 'spacing', category: 'math', icon: 'checklist' },
  { id: 'slope', category: 'math', icon: 'activity' },
  { id: 'number-stats', category: 'math', icon: 'sigma' },
  { id: 'fraction', category: 'math', icon: 'calculator' },
  { id: 'interest-loan', category: 'math', icon: 'counter' },
  { id: 'ohm', category: 'math', icon: 'wand' },
  { id: 'cable', category: 'math', icon: 'activity' },
  { id: 'collision', category: 'math', icon: 'dice' },
  { id: 'stairs', category: 'math', icon: 'ruler' },
  { id: 'integers', category: 'math', icon: 'hash' },
  { id: 'equations', category: 'math', icon: 'sigma' },
  { id: 'bayes', category: 'math', icon: 'activity' },
  { id: 'combinatorics', category: 'math', icon: 'dice' },
  { id: 'sigfigs', category: 'math', icon: 'ruler' },
  { id: 'ab-test', category: 'math', icon: 'percent' },
  { id: 'circle-arc', category: 'math', icon: 'counter' },
  { id: 'decibels', category: 'math', icon: 'radio' },
  { id: 'price-per-unit', category: 'math', icon: 'calculator' },

  { id: 'camera', category: 'io', icon: 'camera' },
  { id: 'mic-test', category: 'io', icon: 'mic' },
  { id: 'speaker-test', category: 'io', icon: 'speaker' },
  { id: 'touch-test', category: 'io', icon: 'hand' },
  { id: 'pointer-test', category: 'io', icon: 'mouse' },
  { id: 'rtttl', category: 'io', icon: 'music' },
  { id: 'noise-meter', category: 'io', icon: 'activity' },
  { id: 'sensors', category: 'io', icon: 'compass' },
  { id: 'midi-monitor', category: 'io', icon: 'music' },
  { id: 'clipboard-inspect', category: 'io', icon: 'clipboard' },
  { id: 'refresh-rate', category: 'io', icon: 'activity' },
  { id: 'display-test', category: 'io', icon: 'monitor' },
  { id: 'keyboard-test', category: 'io', icon: 'keyboard' },
  { id: 'input-latency', category: 'io', icon: 'timer' },
  { id: 'gamepad-test', category: 'io', icon: 'gamepad' },

  { id: 'video-split', category: 'media', icon: 'video' },
  { id: 'video-cut', category: 'media', icon: 'scissors' },
  { id: 'video-gif', category: 'media', icon: 'image' },
  { id: 'audio-trim', category: 'media', icon: 'scissors' },
  { id: 'audio-extract', category: 'media', icon: 'activity' },
  { id: 'spectrogram', category: 'media', icon: 'activity' },
  { id: 'paintbrush', category: 'media', icon: 'pen', full: true },
  { id: 'image-convert', category: 'media', icon: 'image' },
  { id: 'conversation', category: 'media', icon: 'phone' },
  { id: 'photo-mail', category: 'media', icon: 'mail' },
  { id: 'image-crop', category: 'media', icon: 'scissors' },
  { id: 'selective-blur', category: 'media', icon: 'eye' },
  { id: 'synthid', category: 'media', icon: 'shield-check' },
  { id: 'meme', category: 'media', icon: 'smile' },
  { id: 'placeholder', category: 'media', icon: 'image' },
  { id: 'watermark', category: 'media', icon: 'wand' },
  { id: 'photo-collage', category: 'media', icon: 'image' },
  { id: 'media-join', category: 'media', icon: 'forward' },
  { id: 'signature', category: 'media', icon: 'pen' },
  { id: 'sign-pdf', category: 'media', icon: 'pen' },
  { id: 'pdf-split', category: 'media', icon: 'scissors' },
  { id: 'pdf-merge', category: 'media', icon: 'forward' },
  { id: 'pdf-organize', category: 'media', icon: 'file' },

  { id: 'projection', category: 'av', icon: 'monitor' },
  { id: 'aspect-ratio', category: 'av', icon: 'ruler' },

];

export const toolName = (tool) => t(`tool.${tool.id}.name`);
export const toolDesc = (tool) => t(`tool.${tool.id}.desc`);
export const categoryName = (id) => t(`cat.${id}`);

export const byId = (id) => TOOLS.find((x) => x.id === id) || null;

/** Lazy load of a tool's module. The id is validated against the catalogue. */
export function loadTool(id) {
  if (!byId(id)) return Promise.reject(new Error(t('app.unknownTool', { id })));
  return import(`./tools/${id}.js`).then((m) => m.default);
}

// Search accepts both languages: someone reading the interface in English can
// search for "empreintes", and the other way round.
const CATALOGS = [EN, FR];
const haystack = (tool) => CATALOGS
  .map((c) => `${c[`tool.${tool.id}.name`]} ${c[`cat.${tool.category}`]} ${c[`tool.${tool.id}.desc`]} ${c[`tool.${tool.id}.keywords`]}`)
  .join(' ')
  .toLowerCase();

const names = (tool) => CATALOGS.map((c) => String(c[`tool.${tool.id}.name`]).toLowerCase());
const keywords = (tool) => CATALOGS.flatMap((c) => String(c[`tool.${tool.id}.keywords`]).split(' '));

/** Fuzzy search: name, category, description and keywords, in every language. */
export function search(query) {
  const q = query.trim().toLowerCase();
  if (!q) return TOOLS;
  const terms = q.split(/\s+/);
  const score = (tool) => {
    const hay = haystack(tool);
    const nm = names(tool);
    const kw = keywords(tool);
    let sum = 0;
    for (const term of terms) {
      if (nm.some((n) => n.startsWith(term))) sum += 10;
      else if (nm.some((n) => n.includes(term))) sum += 6;
      else if (kw.some((k) => k.startsWith(term))) sum += 4;
      else if (hay.includes(term)) sum += 2;
      else return -1;
    }
    return sum;
  };
  return TOOLS.map((tool) => ({ tool, s: score(tool) })).filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s).map((x) => x.tool);
}
