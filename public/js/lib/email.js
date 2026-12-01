/* Normalisation d'adresses courriel : ramener une adresse à la forme
   canonique de sa boîte, pour voir que deux inscriptions différentes visent
   en réalité le même destinataire.

   Tout est pur et tourne hors navigateur : pas de DOM, pas de stockage, pas
   de réseau. Ce qui est collé est réputé hostile, donc chaque passe est
   bornée en taille et en itérations, aucune récursion, et rien de construit
   depuis l'entrée ne touche `Object.prototype` — les index sont des `Map`. */

/** Plus longue entrée qu'une passe par lot accepte ; au-delà, le texte est coupé. */
export const MAX_INPUT = 200000;
/** Plus grand nombre de lignes lues en une passe. */
export const MAX_LINES = 5000;
/** Longueur d'une adresse isolée au-delà de laquelle on ne cherche même pas. */
export const MAX_ADDRESS = 254;
/** RFC 5321 : 64 octets pour la partie locale, 255 pour le domaine. */
export const MAX_LOCAL = 64;
export const MAX_DOMAIN = 255;
/** Un label DNS ne dépasse pas 63 octets. */
export const MAX_LABEL = 63;

const utf8 = new TextEncoder();
const bytes = (s) => utf8.encode(s).length;

/* ------------------------------ Punycode ------------------------------ */
/* RFC 3492, décodage seul : il suffit à faire converger `xn--bcher-kva.de`
   et `bücher.de` vers la même forme. La plateforme ne l'expose pas dans un
   navigateur (le module `punycode` de Node est déprécié et absent du web),
   d'où cette implémentation — vérifiée sur les vecteurs de la RFC. */

const BASE = 36;
const TMIN = 1;
const TMAX = 26;
const SKEW = 38;
const DAMP = 700;
const INITIAL_BIAS = 72;
const INITIAL_N = 128;
const MAX_CP = 0x10ffff;

/** Valeur d'un chiffre base 36 : a-z → 0-25, 0-9 → 26-35. Sinon -1. */
function digit(code) {
  if (code >= 0x30 && code <= 0x39) return code - 0x30 + 26;
  if (code >= 0x61 && code <= 0x7a) return code - 0x61;
  if (code >= 0x41 && code <= 0x5a) return code - 0x41;   // majuscules tolérées
  return -1;
}

function adapt(delta, numPoints, firstTime) {
  let d = firstTime ? Math.floor(delta / DAMP) : delta >> 1;
  d += Math.floor(d / numPoints);
  let k = 0;
  while (d > ((BASE - TMIN) * TMAX) >> 1) {
    d = Math.floor(d / (BASE - TMIN));
    k += BASE;
  }
  return k + Math.floor(((BASE - TMIN + 1) * d) / (d + SKEW));
}

/**
 * Décode un label punycode (sans le préfixe `xn--`).
 * Rend `null` sur tout ce qui n'est pas un encodage valide — jamais
 * d'exception, jamais de boucle non bornée : chaque tour de la boucle externe
 * consomme au moins un caractère de l'entrée.
 */
export function punyDecode(label) {
  const input = String(label ?? '');
  if (!input || input.length > MAX_LABEL) return null;

  const marker = input.lastIndexOf('-');
  const basic = marker > 0 ? input.slice(0, marker) : '';
  for (const ch of basic) if (ch.codePointAt(0) > 0x7f) return null;
  const out = [...basic].map((c) => c.codePointAt(0));

  let n = INITIAL_N;
  let i = 0;
  let bias = INITIAL_BIAS;
  let at = marker > 0 ? marker + 1 : 0;

  while (at < input.length) {
    const oldi = i;
    let w = 1;
    for (let k = BASE; ; k += BASE) {
      if (at >= input.length) return null;
      const d = digit(input.charCodeAt(at));
      at += 1;
      if (d < 0) return null;
      if (d > Math.floor((Number.MAX_SAFE_INTEGER - i) / w)) return null;
      i += d * w;
      const tk = k <= bias ? TMIN : (k >= bias + TMAX ? TMAX : k - bias);
      if (d < tk) break;
      if (w > Math.floor(Number.MAX_SAFE_INTEGER / (BASE - tk))) return null;
      w *= BASE - tk;
    }
    const len = out.length + 1;
    bias = adapt(i - oldi, len, oldi === 0);
    if (Math.floor(i / len) > MAX_CP - n) return null;
    n += Math.floor(i / len);
    i %= len;
    if (n > MAX_CP || (n >= 0xd800 && n <= 0xdfff)) return null;
    out.splice(i, 0, n);
    i += 1;
  }
  return String.fromCodePoint(...out);
}

/* ------------------------- Table des fournisseurs ------------------------- */

/* Ce que dit chaque champ :
   - `domains`  : les domaines servis par ce fournisseur ;
   - `canonical`: le domaine vers lequel les alias sont repliés, quand le
     fournisseur livre bel et bien la même boîte sur plusieurs domaines ;
   - `foldCase` : la partie locale est insensible à la casse ;
   - `stripDots`: les points de la partie locale sont ignorés ;
   - `tag`      : le séparateur de sous-adressage, ou `null` s'il n'y en a pas.

   Les replis de domaine sont volontairement rares : `hotmail.com`,
   `live.com` et `outlook.com` sont des boîtes distinctes chez Microsoft, tout
   comme `ymail.com` et `yahoo.com` chez Yahoo. Seuls Google (`googlemail.com`)
   et Proton (`protonmail.com`, `protonmail.ch`, `pm.me`) livrent réellement la
   même boîte sur plusieurs domaines. */
export const PROVIDERS = Object.freeze([
  Object.freeze({
    id: 'gmail',
    domains: Object.freeze(['gmail.com', 'googlemail.com']),
    canonical: 'gmail.com',
    foldCase: true,
    stripDots: true,
    tag: '+',
  }),
  Object.freeze({
    id: 'outlook',
    domains: Object.freeze([
      'outlook.com', 'outlook.fr', 'outlook.be', 'outlook.de', 'outlook.es',
      'outlook.it', 'outlook.co.uk', 'hotmail.com', 'hotmail.fr', 'hotmail.be',
      'hotmail.co.uk', 'hotmail.de', 'hotmail.es', 'hotmail.it', 'live.com',
      'live.fr', 'live.be', 'live.co.uk', 'msn.com',
    ]),
    canonical: null,
    foldCase: true,
    stripDots: false,
    tag: '+',
  }),
  Object.freeze({
    id: 'yahoo',
    domains: Object.freeze([
      'yahoo.com', 'yahoo.fr', 'yahoo.co.uk', 'yahoo.de', 'yahoo.es',
      'yahoo.it', 'yahoo.ca', 'yahoo.co.jp', 'ymail.com', 'rocketmail.com',
    ]),
    canonical: null,
    foldCase: true,
    stripDots: false,
    // Yahoo n'a jamais servi le `+` : ses adresses jetables se coupent au `-`.
    tag: '-',
  }),
  Object.freeze({
    id: 'proton',
    domains: Object.freeze(['proton.me', 'protonmail.com', 'protonmail.ch', 'pm.me']),
    canonical: 'proton.me',
    foldCase: true,
    stripDots: false,
    tag: '+',
  }),
  Object.freeze({
    id: 'fastmail',
    domains: Object.freeze(['fastmail.com', 'fastmail.fm', 'sent.com', 'messagingengine.com']),
    canonical: null,
    foldCase: true,
    stripDots: false,
    tag: '+',
  }),
]);

/** Repli neutre : le domaine passe en minuscules, la partie locale se garde telle quelle. */
export const NEUTRAL = Object.freeze({
  id: 'unknown', domains: Object.freeze([]), canonical: null,
  foldCase: false, stripDots: false, tag: null,
});

/* Une `Map`, jamais un objet littéral : un domaine collé peut s'appeler
   `__proto__` ou `constructor`, et n'a alors rien à trouver ici. */
const BY_DOMAIN = (() => {
  const index = new Map();
  for (const p of PROVIDERS) for (const d of p.domains) index.set(d, p);
  return index;
})();

/** Le fournisseur qui sert ce domaine, ou `null` si on ne le connaît pas. */
export function providerFor(domain) {
  return BY_DOMAIN.get(String(domain ?? '').trim().toLowerCase()) || null;
}

/* ------------------------------ Analyse ------------------------------ */

/* atext de la RFC 5322, plus les lettres, marques et chiffres non ASCII
   (SMTPUTF8, RFC 6531). Classes de caractères seules : linéaire, aucun retour
   arrière possible, donc rien à gagner à lui donner une entrée pathologique. */
const ATEXT = /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~\-\p{L}\p{M}\p{N}]+$/u;
const ASCII_LABEL = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;
/* Un label ne commence pas par une marque combinante : `xn--kva` décode en un
   accent seul, ce qui n'est pas un nom de domaine mais un piège d'affichage. */
const UNICODE_LABEL = /^[\p{L}\p{N}](?:[\p{L}\p{M}\p{N}-]*[\p{L}\p{M}\p{N}])?$/u;
const IPV4 = /^(?:\d{1,3}\.){3}\d{1,3}$/;
const IPV6_CHARS = /^[0-9A-Fa-f:.]+$/;
const CONTROL = /[\u0000-\u001f\u007f]/;
const NON_ASCII = /[^\u0000-\u007f]/;
const DOMAIN_FORBIDDEN = /[\s@,;()<>[\]\\"]/;

const fail = (reason) => ({ ok: false, reason });

/** Position du dernier `@` situé hors d'une partie locale entre guillemets. */
function splitAt(raw) {
  let quoted = false;
  let escaped = false;
  let at = -1;
  for (let i = 0; i < raw.length; i += 1) {
    const c = raw[i];
    if (escaped) { escaped = false; continue; }
    if (c === '\\' && quoted) { escaped = true; continue; }
    if (c === '"') { quoted = !quoted; continue; }
    if (c === '@' && !quoted) at = i;
  }
  if (escaped || quoted) return null;
  return at;
}

function checkQuoted(local) {
  const body = local.slice(1, -1);
  let escaped = false;
  for (const ch of body) {
    if (escaped) { escaped = false; continue; }
    if (ch === '\\') { escaped = true; continue; }
    if (ch === '"') return false;
    if (CONTROL.test(ch)) return false;
  }
  return !escaped;
}

function checkLocal(local) {
  if (!local) return fail('localEmpty');
  if (bytes(local) > MAX_LOCAL) return fail('localLong');
  if (CONTROL.test(local)) return fail('control');

  if (local.startsWith('"')) {
    if (local.length < 2 || !local.endsWith('"') || !checkQuoted(local)) return fail('quoting');
    return { ok: true, quoted: true };
  }
  if (local.includes('"')) return fail('quoting');
  if (local.startsWith('.') || local.endsWith('.') || local.includes('..')) return fail('localDot');
  for (const atom of local.split('.')) {
    if (!ATEXT.test(atom)) return fail('localChar');
  }
  return { ok: true, quoted: false };
}

function checkLiteral(inner) {
  if (CONTROL.test(inner) || /\s/.test(inner)) return fail('domainChar');
  if (/^IPv6:/i.test(inner)) {
    const addr = inner.slice(5);
    if (!addr || addr.length > 45 || !IPV6_CHARS.test(addr) || !addr.includes(':')) return fail('literal');
    if (addr.includes(':::') || (addr.split('::').length - 1) > 1) return fail('literal');
    return { ok: true, domain: `[IPv6:${addr.toLowerCase()}]`, literal: true, idn: false };
  }
  if (!IPV4.test(inner)) return fail('literal');
  for (const part of inner.split('.')) {
    if (part.length > 3 || Number(part) > 255) return fail('literal');
  }
  return { ok: true, domain: `[${inner}]`, literal: true, idn: false };
}

/**
 * Analyse le domaine : minuscules, point final retiré, labels validés, et
 * `xn--` ramené à sa forme Unicode pour que les deux écritures se rejoignent.
 */
function checkDomain(raw) {
  let domain = raw;
  if (domain.startsWith('[')) {
    if (!domain.endsWith(']')) return fail('literal');
    return checkLiteral(domain.slice(1, -1));
  }
  if (!domain) return fail('domainEmpty');
  if (CONTROL.test(domain) || DOMAIN_FORBIDDEN.test(domain)) return fail('domainChar');
  if (domain.endsWith('.')) domain = domain.slice(0, -1);
  domain = domain.normalize('NFC').toLowerCase();
  if (!domain) return fail('domainEmpty');
  if (bytes(domain) > MAX_DOMAIN) return fail('domainLong');

  const labels = domain.split('.');
  if (labels.length < 2) return fail('noTld');

  let idn = false;
  const out = [];
  for (const label of labels) {
    if (!label) return fail('domainDot');
    if (bytes(label) > MAX_LABEL) return fail('labelLong');
    let value = label;
    if (value.startsWith('xn--')) {
      const decoded = punyDecode(value.slice(4));
      if (!decoded) return fail('punycode');
      value = decoded.normalize('NFC').toLowerCase();
      idn = true;
    }
    const ascii = !NON_ASCII.test(value);
    if (ascii ? !ASCII_LABEL.test(value) : !UNICODE_LABEL.test(value)) return fail('labelChar');
    if (!ascii) idn = true;
    out.push(value);
  }
  if (/^\d+$/.test(out[out.length - 1])) return fail('numericTld');
  return { ok: true, domain: out.join('.'), literal: false, idn };
}

/**
 * Découpe et valide une adresse. Soit elle est syntaxiquement recevable, soit
 * elle est refusée avec la raison — jamais d'exception, quoi qu'on lui donne.
 */
export function parseAddress(input) {
  const raw = String(input ?? '').trim();
  if (!raw) return fail('empty');
  if (raw.length > MAX_ADDRESS) return fail('tooLong');
  if (CONTROL.test(raw)) return fail('control');

  const at = splitAt(raw);
  if (at === null) return fail('quoting');
  if (at < 0) return fail('noAt');

  const local = checkLocal(raw.slice(0, at));
  if (!local.ok) return local;
  const domain = checkDomain(raw.slice(at + 1));
  if (!domain.ok) return domain;

  return {
    ok: true,
    local: raw.slice(0, at),
    rawDomain: raw.slice(at + 1),
    domain: domain.domain,
    quoted: local.quoted,
    literal: domain.literal,
    idn: Boolean(domain.idn),
  };
}

/* ---------------------------- Normalisation ---------------------------- */

/**
 * Forme canonique d'une adresse, avec la liste des règles réellement
 * appliquées — c'est elle qui explique pourquoi deux adresses se rejoignent.
 *
 * `foldUnknownCase` étend aux domaines inconnus la mise en minuscules de la
 * partie locale. Par défaut non : la RFC 5321 laisse cette casse au serveur de
 * destination, et seul le fournisseur peut dire qu'elle ne compte pas.
 */
export function normalizeEmail(input, { foldUnknownCase = false } = {}) {
  const raw = String(input ?? '').trim();
  const parsed = parseAddress(raw);
  if (!parsed.ok) return { ok: false, input: raw, reason: parsed.reason };

  const rules = [];
  const provider = providerFor(parsed.domain) || NEUTRAL;

  let domain = parsed.domain;
  if (parsed.idn) rules.push('idn');
  if (parsed.rawDomain !== domain) rules.push('domainLower');
  if (provider.canonical && domain !== provider.canonical) {
    domain = provider.canonical;
    rules.push('domainAlias');
  }

  let local = parsed.local;
  let tag = '';

  if (parsed.quoted) {
    // Une partie locale entre guillemets se transporte telle quelle : un point
    // ou un `+` y sont des caractères ordinaires, pas une syntaxe.
    rules.push('quoted');
  } else {
    const fold = provider.foldCase || (provider === NEUTRAL && foldUnknownCase);
    if (fold) {
      const lower = local.toLowerCase();
      if (lower !== local) rules.push('localLower');
      local = lower;
    } else if (local !== local.toLowerCase()) {
      rules.push('localCaseKept');
    }
    if (provider.tag) {
      const cut = local.indexOf(provider.tag);
      // Un séparateur en tête ne laisserait pas de partie locale : on n'y touche pas.
      if (cut > 0) {
        tag = local.slice(cut + 1);
        local = local.slice(0, cut);
        rules.push('tag');
      }
    }
    if (provider.stripDots && local.includes('.')) {
      local = local.split('.').join('');
      rules.push('dots');
    }
  }

  if (!local) return { ok: false, input: raw, reason: 'localEmpty' };

  return {
    ok: true,
    input: raw,
    canonical: `${local}@${domain}`,
    local,
    domain,
    tag,
    provider: provider.id,
    quoted: parsed.quoted,
    literal: parsed.literal,
    idn: Boolean(parsed.idn),
    rules,
  };
}

/* -------------------------- Traitement par lot -------------------------- */

/** Coupe une entrée trop longue plutôt que de s'y étrangler. */
function clamp(text) {
  const src = String(text ?? '');
  return src.length > MAX_INPUT
    ? { src: src.slice(0, MAX_INPUT), truncated: true }
    : { src, truncated: false };
}

/**
 * Une adresse par ligne. Les lignes vides et les commentaires (`#`) sont
 * sautés ; tout le reste est normalisé, y compris ce qui finira refusé.
 * Les adresses qui se ramènent à la même forme sont regroupées.
 */
export function normalizeAll(text, { foldUnknownCase = false, limit = MAX_LINES } = {}) {
  const { src, truncated } = clamp(text);
  const cap = Math.max(1, Math.min(MAX_LINES, Math.trunc(limit) || MAX_LINES));
  const items = [];
  let capped = false;

  for (const line of src.split(/\r\n|\r|\n/)) {
    const value = line.trim();
    if (!value || value.startsWith('#')) continue;
    if (items.length >= cap) { capped = true; break; }
    items.push(normalizeEmail(value, { foldUnknownCase }));
  }

  const buckets = new Map();          // jamais un objet : les clés viennent de l'entrée
  for (const item of items) {
    if (!item.ok) continue;
    const bucket = buckets.get(item.canonical);
    if (bucket) bucket.push(item); else buckets.set(item.canonical, [item]);
  }

  const groups = [];
  for (const [canonical, members] of buckets) {
    if (members.length > 1) groups.push({ canonical, members });
  }
  groups.sort((a, b) => b.members.length - a.members.length || (a.canonical < b.canonical ? -1 : 1));

  const valid = items.filter((x) => x.ok).length;
  return {
    items,
    groups,
    truncated,
    capped,
    total: items.length,
    valid,
    rejected: items.length - valid,
    unique: buckets.size,
    duplicates: valid - buckets.size,
  };
}
