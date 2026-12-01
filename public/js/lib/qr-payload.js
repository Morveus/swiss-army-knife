/* Charges utiles structurées d'un QR code.

   Deux sens, volontairement dans le même fichier : `buildPayload` fabrique la
   chaîne à encoder, `parsePayload` la relit. La symétrie n'est pas un luxe —
   c'est elle qui permet de relire dans le formulaire une chaîne modifiée à la
   main, et c'est le décodage que le lecteur de QR réutilisera.

   Tout ici est pur : ni DOM, ni réseau, ni stockage. Ce qui entre dans
   `parsePayload` vient d'un QR quelconque, donc d'un inconnu : la taille est
   bornée, le nombre de champs aussi, aucune boucle n'est non bornée, et rien
   n'écrit jamais sur un objet autrement que par une clé du catalogue. */

import { t } from '../i18n.js';

const fail = (code, params) => { const e = new Error(t(`qrp.${code}`, params)); e.code = code; throw e; };

/** Un QR de version 40 en correction L porte 4 296 caractères alphanumériques :
    au-delà, aucun encodeur ne fera de miracle. */
export const MAX_PAYLOAD = 4296;
/** Une entrée à relire vient de l'extérieur : on ne la lit pas indéfiniment. */
export const MAX_INPUT = 8192;
const MAX_VALUE = 4096;
const MAX_FIELDS = 128;

/* --------------------------- Catalogue des types --------------------------- */

/* `input` pilote le formulaire, `secret` interdit la persistance du champ.
   Les clés sont figées ici : rien venu de l'utilisateur ne devient un nom de
   propriété, ce qui clôt d'emblée la question de la pollution de prototype. */
export const PAYLOADS = [
  { type: 'text', fields: [{ key: 'text', input: 'textarea' }] },
  { type: 'url', fields: [{ key: 'url', input: 'text' }] },
  {
    type: 'wifi',
    fields: [
      { key: 'ssid', input: 'text' },
      { key: 'security', input: 'select', options: ['WPA', 'WEP', 'nopass'], default: 'WPA' },
      { key: 'password', input: 'password', secret: true },
      { key: 'hidden', input: 'checkbox' },
    ],
  },
  {
    type: 'vcard',
    fields: [
      { key: 'firstName', input: 'text' }, { key: 'lastName', input: 'text' },
      { key: 'org', input: 'text' }, { key: 'title', input: 'text' },
      { key: 'phone', input: 'text' }, { key: 'email', input: 'text' },
      { key: 'url', input: 'text' },
      { key: 'street', input: 'text' }, { key: 'city', input: 'text' },
      { key: 'zip', input: 'text' }, { key: 'country', input: 'text' },
      { key: 'note', input: 'textarea' },
    ],
  },
  {
    type: 'mecard',
    fields: [
      { key: 'lastName', input: 'text' }, { key: 'firstName', input: 'text' },
      { key: 'org', input: 'text' },
      { key: 'phone', input: 'text' }, { key: 'email', input: 'text' },
      { key: 'url', input: 'text' }, { key: 'address', input: 'text' },
      { key: 'note', input: 'textarea' },
    ],
  },
  {
    type: 'email',
    fields: [{ key: 'to', input: 'text' }, { key: 'subject', input: 'text' }, { key: 'body', input: 'textarea' }],
  },
  { type: 'sms', fields: [{ key: 'phone', input: 'text' }, { key: 'message', input: 'textarea' }] },
  { type: 'tel', fields: [{ key: 'phone', input: 'text' }] },
  {
    type: 'geo',
    fields: [{ key: 'lat', input: 'text' }, { key: 'lon', input: 'text' }, { key: 'alt', input: 'text' }],
  },
  {
    type: 'event',
    fields: [
      { key: 'summary', input: 'text' }, { key: 'location', input: 'text' },
      { key: 'start', input: 'datetime-local' }, { key: 'end', input: 'datetime-local' },
      { key: 'description', input: 'textarea' },
    ],
  },
  {
    type: 'otpauth',
    fields: [
      { key: 'kind', input: 'select', options: ['totp', 'hotp'], default: 'totp' },
      { key: 'issuer', input: 'text' }, { key: 'account', input: 'text' },
      { key: 'secret', input: 'password', secret: true },
      { key: 'algorithm', input: 'select', options: ['SHA1', 'SHA256', 'SHA512'], default: 'SHA1' },
      { key: 'digits', input: 'select', options: ['6', '8'], default: '6' },
      { key: 'period', input: 'text', default: '30' },
      { key: 'counter', input: 'text', default: '0' },
    ],
  },
];

export const TYPES = PAYLOADS.map((p) => p.type);
export const byType = (type) => PAYLOADS.find((p) => p.type === type) || null;
export const fieldsOf = (type) => (byType(type)?.fields ?? []);
export const secretKeys = (type) => fieldsOf(type).filter((f) => f.secret).map((f) => f.key);

/** Valeurs par défaut d'un type : toujours un objet neuf, jamais partagé. */
export function defaults(type) {
  const out = {};
  for (const f of fieldsOf(type)) out[f.key] = f.input === 'checkbox' ? false : (f.default ?? '');
  return out;
}

/* ------------------------------ Échappements ------------------------------ */

const escaper = (chars) => (value) => {
  let out = '';
  for (const ch of String(value)) out += chars.includes(ch) ? `\\${ch}` : ch;
  return out;
};

/** `WIFI:` — la spec réserve `\ ; , : "`. Oublier le `;` d'un mot de passe,
    c'est produire un QR qui tronque silencieusement le mot de passe. */
export const escapeWifi = escaper('\\;,:"');
/** MeCard — mêmes réservés, sans le guillemet. */
export const escapeMecard = escaper('\\;,:');

/** vCard 3.0 — `\ ; ,` échappés, saut de ligne rendu par `\n` littéral. */
export function escapeVcard(value) {
  let out = '';
  for (const ch of String(value)) {
    if (ch === '\\' || ch === ';' || ch === ',') out += `\\${ch}`;
    else if (ch === '\n') out += '\\n';
    else if (ch === '\r') continue;
    else out += ch;
  }
  return out;
}

/** Défait un échappement antislash. Borné par la longueur de l'entrée. */
function unescape(text, newlines = false) {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch !== '\\' || i + 1 >= text.length) { out += ch; continue; }
    const next = text[++i];
    if (newlines && (next === 'n' || next === 'N')) out += '\n';
    else out += next;
  }
  return out;
}

/** Découpe sur un séparateur en respectant l'échappement, avec un plafond. */
function splitEscaped(body, sep) {
  const parts = [];
  let cur = '';
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch === '\\') { cur += ch + (body[i + 1] ?? ''); i++; continue; }
    if (ch === sep) {
      parts.push(cur); cur = '';
      if (parts.length > MAX_FIELDS) fail('tooManyFields');
      continue;
    }
    cur += ch;
  }
  parts.push(cur);
  return parts;
}

/* ------------------------------- Validation ------------------------------- */

/* Un `href` ne se construit pas à la légère : ces trois schémas transforment
   un QR en exécution de script chez qui le scanne. */
const HOSTILE_SCHEME = /^\s*(javascript|vbscript|data)\s*:/i;
const SAFE_SCHEME = /^(https?|ftp|ftps|mailto|tel|sms|smsto|geo|otpauth|bitcoin|matrix|xmpp):/i;

/** Vrai si l'URL est sûre à rendre cliquable. Le lecteur de QR s'en sert
    aussi : une chaîne qui échoue ici s'affiche en texte, jamais en lien. */
export function isSafeUrl(value) {
  const v = String(value ?? '').trim();
  if (!v || v.length > MAX_INPUT) return false;
  if (/[\u0000-\u0020\u007f]/.test(v)) return false;   // un retour chariot recollerait l'URL ailleurs
  if (HOSTILE_SCHEME.test(v)) return false;
  return SAFE_SCHEME.test(v);
}

const clampValue = (key, value) => {
  const v = String(value ?? '');
  if (v.length > MAX_VALUE) fail('fieldTooLong', { field: key, n: MAX_VALUE });
  return v;
};

/** Ne retient que les clés déclarées : une entrée exotique n'atteint jamais
    l'objet construit. */
function pick(type, values) {
  const out = {};
  const src = values && typeof values === 'object' ? values : {};
  for (const f of fieldsOf(type)) {
    if (f.input === 'checkbox') { out[f.key] = Object.prototype.hasOwnProperty.call(src, f.key) ? !!src[f.key] : false; continue; }
    const raw = Object.prototype.hasOwnProperty.call(src, f.key) ? src[f.key] : undefined;
    const value = raw === undefined || raw === null || raw === '' ? (f.default ?? '') : raw;
    out[f.key] = clampValue(f.key, value);
    if (f.options && out[f.key] && !f.options.includes(out[f.key])) fail('badOption', { field: f.key, value: out[f.key] });
  }
  return out;
}

const numberIn = (key, value, min, max) => {
  const n = Number(String(value).trim().replace(',', '.'));
  if (!Number.isFinite(n) || n < min || n > max) fail('badNumber', { field: key });
  return n;
};

const intIn = (key, value, min, max) => {
  const n = numberIn(key, value, min, max);
  if (!Number.isInteger(n)) fail('badNumber', { field: key });
  return n;
};

/** `2026-01-31T09:30` (ce que rend un input datetime-local) → `20260131T093000`. */
function icalDate(key, value) {
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(String(value).trim());
  if (!m) fail('badDate', { field: key });
  const [, y, mo, d, hh, mm, ss] = m;
  if (Number(mo) < 1 || Number(mo) > 12 || Number(d) < 1 || Number(d) > 31
    || Number(hh) > 23 || Number(mm) > 59 || Number(ss ?? '0') > 59) fail('badDate', { field: key });
  return `${y}${mo}${d}T${hh}${mm}${ss ?? '00'}`;
}

const unIcalDate = (value) => {
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})?Z?$/.exec(String(value).trim());
  return m ? `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}` : '';
};

/** Base32 RFC 4648 sans padding : le seul alphabet qu'accepte `otpauth:`. */
function base32Secret(value) {
  const clean = String(value).replace(/[\s-]/g, '').replace(/=+$/, '').toUpperCase();
  if (!clean) fail('secretRequired');
  if (!/^[A-Z2-7]+$/.test(clean)) fail('badSecret');
  return clean;
}

/* -------------------------------- Fabrique -------------------------------- */

const line = (name, value) => (value ? `${name}:${value}\r\n` : '');

const BUILDERS = {
  text: (v) => v.text,

  url(v) {
    const raw = v.url.trim();
    if (!raw) return '';
    const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : `https://${raw}`;
    if (!isSafeUrl(withScheme)) fail('badUrl');
    return withScheme;
  },

  /* WIFI:T:WPA;S:ssid;P:pass;H:true;;  — les deux `;` finaux font partie de la
     syntaxe, et le `T:nopass` se passe de mot de passe. */
  wifi(v) {
    if (!v.ssid) fail('ssidRequired');
    const security = v.security || 'WPA';
    let out = `WIFI:T:${security};S:${escapeWifi(v.ssid)};`;
    if (security !== 'nopass' && v.password) out += `P:${escapeWifi(v.password)};`;
    if (v.hidden) out += 'H:true;';
    return `${out};`;
  },

  vcard(v) {
    const e = escapeVcard;
    const full = [v.firstName, v.lastName].filter(Boolean).join(' ');
    if (!full && !v.org) fail('nameRequired');
    let out = 'BEGIN:VCARD\r\nVERSION:3.0\r\n';
    out += `N:${e(v.lastName)};${e(v.firstName)};;;\r\n`;
    out += `FN:${e(full || v.org)}\r\n`;
    out += line('ORG', e(v.org));
    out += line('TITLE', e(v.title));
    out += v.phone ? `TEL;TYPE=CELL:${e(v.phone)}\r\n` : '';
    out += v.email ? `EMAIL;TYPE=INTERNET:${e(v.email)}\r\n` : '';
    if (v.street || v.city || v.zip || v.country) {
      out += `ADR;TYPE=HOME:;;${e(v.street)};${e(v.city)};;${e(v.zip)};${e(v.country)}\r\n`;
    }
    out += line('URL', e(v.url));
    out += line('NOTE', e(v.note));
    return `${out}END:VCARD`;
  },

  mecard(v) {
    const e = escapeMecard;
    const name = [v.lastName, v.firstName].filter(Boolean).map(e).join(',');
    if (!name && !v.org) fail('nameRequired');
    let out = 'MECARD:';
    if (name) out += `N:${name};`;
    if (v.org) out += `ORG:${e(v.org)};`;
    if (v.phone) out += `TEL:${e(v.phone)};`;
    if (v.email) out += `EMAIL:${e(v.email)};`;
    if (v.url) out += `URL:${e(v.url)};`;
    if (v.address) out += `ADR:${e(v.address)};`;
    if (v.note) out += `NOTE:${e(v.note)};`;
    return `${out};`;
  },

  email(v) {
    const to = v.to.trim();
    if (!to) fail('emailRequired');
    if (/[\s<>"]/.test(to)) fail('badEmail');
    const query = [];
    if (v.subject) query.push(`subject=${encodeURIComponent(v.subject)}`);
    if (v.body) query.push(`body=${encodeURIComponent(v.body)}`);
    return `mailto:${encodeURI(to)}${query.length ? `?${query.join('&')}` : ''}`;
  },

  /* `SMSTO:` est ce que lisent les applications de scan les plus répandues. */
  sms(v) {
    const phone = phoneOf(v.phone);
    return v.message ? `SMSTO:${phone}:${v.message.replace(/[\r\n]+/g, ' ')}` : `SMSTO:${phone}`;
  },

  tel: (v) => `tel:${phoneOf(v.phone)}`,

  geo(v) {
    const lat = numberIn('lat', v.lat, -90, 90);
    const lon = numberIn('lon', v.lon, -180, 180);
    const alt = v.alt ? numberIn('alt', v.alt, -100000, 100000) : null;
    return `geo:${lat},${lon}${alt === null ? '' : `,${alt}`}`;
  },

  event(v) {
    if (!v.summary) fail('summaryRequired');
    const e = escapeVcard;
    let out = 'BEGIN:VEVENT\r\n';
    out += `SUMMARY:${e(v.summary)}\r\n`;
    if (v.start) out += `DTSTART:${icalDate('start', v.start)}\r\n`;
    if (v.end) out += `DTEND:${icalDate('end', v.end)}\r\n`;
    out += line('LOCATION', e(v.location));
    out += line('DESCRIPTION', e(v.description));
    return `${out}END:VEVENT`;
  },

  otpauth(v) {
    const account = v.account.trim();
    if (!account) fail('accountRequired');
    const secret = base32Secret(v.secret);
    const kind = v.kind || 'totp';
    const issuer = v.issuer.trim();
    const label = issuer ? `${encodeURIComponent(issuer)}:${encodeURIComponent(account)}` : encodeURIComponent(account);
    const query = [`secret=${secret}`];
    if (issuer) query.push(`issuer=${encodeURIComponent(issuer)}`);
    if (v.algorithm && v.algorithm !== 'SHA1') query.push(`algorithm=${v.algorithm}`);
    if (v.digits && v.digits !== '6') query.push(`digits=${intIn('digits', v.digits, 6, 10)}`);
    if (kind === 'totp') { if (v.period && v.period !== '30') query.push(`period=${intIn('period', v.period, 1, 3600)}`); }
    else query.push(`counter=${intIn('counter', v.counter || '0', 0, 2 ** 31)}`);
    return `otpauth://${kind}/${label}?${query.join('&')}`;
  },
};

/** Un numéro reste un numéro : chiffres, `+`, et rien d'autre à recoller. */
function phoneOf(value) {
  const clean = String(value).replace(/[\s().-]/g, '');
  if (!clean) fail('phoneRequired');
  if (!/^\+?[0-9*#,;]{1,32}$/.test(clean)) fail('badPhone');
  return clean;
}

/**
 * Fabrique la chaîne à encoder.
 * @param {string} type un des `TYPES`
 * @param {object} values valeurs du formulaire — seules les clés déclarées comptent
 */
export function buildPayload(type, values) {
  if (!byType(type)) fail('unknownType', { type });
  const out = BUILDERS[type](pick(type, values));
  if (out.length > MAX_PAYLOAD) fail('tooLong', { n: MAX_PAYLOAD });
  return out;
}

/* --------------------------------- Relecture --------------------------------- */

/** Reconnaît la famille d'une chaîne, sans la parser. */
export function detectType(text) {
  const v = String(text ?? '').trim();
  if (/^WIFI:/i.test(v)) return 'wifi';
  if (/^BEGIN:VCARD/i.test(v)) return 'vcard';
  if (/^MECARD:/i.test(v)) return 'mecard';
  if (/^BEGIN:(VEVENT|VCALENDAR)/i.test(v)) return 'event';
  if (/^otpauth:\/\//i.test(v)) return 'otpauth';
  if (/^mailto:/i.test(v)) return 'email';
  if (/^(smsto:|sms:)/i.test(v)) return 'sms';
  if (/^tel:/i.test(v)) return 'tel';
  if (/^geo:/i.test(v)) return 'geo';
  if (/^https?:\/\//i.test(v)) return 'url';
  return 'text';
}

/** Paires `CLÉ:valeur` séparées par `;`, échappement compris (WIFI, MeCard). */
function keyedPairs(body) {
  const out = {};
  for (const part of splitEscaped(body, ';')) {
    if (!part) continue;
    const i = part.search(/[^\\]:|^:/);
    const cut = part.startsWith(':') ? 0 : (i === -1 ? -1 : i + 1);
    if (cut < 0) continue;
    const key = part.slice(0, cut).toUpperCase();
    if (!/^[A-Z0-9-]{1,16}$/.test(key)) continue;      // aucune clé exotique ne devient une propriété
    out[key] = unescape(part.slice(cut + 1));
  }
  return out;
}

/** Lignes `NOM;PARAM:valeur` d'un vCard / VEVENT. */
function icalLines(text) {
  const out = [];
  const lines = text.split(/\r\n|\n|\r/);
  if (lines.length > MAX_FIELDS) fail('tooManyFields');
  for (const raw of lines) {
    const i = raw.indexOf(':');
    if (i <= 0) continue;
    const head = raw.slice(0, i);
    const name = head.split(';')[0].toUpperCase();
    if (!/^[A-Z0-9-]{1,24}$/.test(name)) continue;
    out.push({ name, value: raw.slice(i + 1) });
  }
  return out;
}

const firstValue = (lines, name) => lines.find((l) => l.name === name)?.value ?? '';

const PARSERS = {
  text: (v) => ({ text: v }),

  url: (v) => ({ url: v }),

  wifi(v) {
    const body = v.replace(/^WIFI:/i, '').replace(/;*$/, '');
    const p = keyedPairs(body);
    return {
      ssid: p.S ?? '', security: ['WPA', 'WEP', 'nopass'].includes(p.T) ? p.T : 'WPA',
      password: p.P ?? '', hidden: /^(true|1)$/i.test(p.H ?? ''),
    };
  },

  vcard(v) {
    const lines = icalLines(v);
    const un = (x) => unescape(x, true);
    const n = firstValue(lines, 'N').split(';');
    const adr = firstValue(lines, 'ADR').split(';');
    const fn = un(firstValue(lines, 'FN'));
    return {
      lastName: un(n[0] ?? '') || (n.length > 1 ? '' : fn),
      firstName: un(n[1] ?? ''),
      org: un(firstValue(lines, 'ORG')), title: un(firstValue(lines, 'TITLE')),
      phone: un(firstValue(lines, 'TEL')), email: un(firstValue(lines, 'EMAIL')),
      url: un(firstValue(lines, 'URL')),
      street: un(adr[2] ?? ''), city: un(adr[3] ?? ''), zip: un(adr[5] ?? ''), country: un(adr[6] ?? ''),
      note: un(firstValue(lines, 'NOTE')),
    };
  },

  mecard(v) {
    const p = keyedPairs(v.replace(/^MECARD:/i, '').replace(/;*$/, ''));
    const name = splitEscaped(p.N ?? '', ',').map((x) => unescape(x));
    return {
      lastName: name[0] ?? '', firstName: name[1] ?? '', org: p.ORG ?? '',
      phone: p.TEL ?? '', email: p.EMAIL ?? '', url: p.URL ?? '',
      address: p.ADR ?? '', note: p.NOTE ?? '',
    };
  },

  event(v) {
    const lines = icalLines(v);
    const un = (x) => unescape(x, true);
    return {
      summary: un(firstValue(lines, 'SUMMARY')), location: un(firstValue(lines, 'LOCATION')),
      start: unIcalDate(firstValue(lines, 'DTSTART')), end: unIcalDate(firstValue(lines, 'DTEND')),
      description: un(firstValue(lines, 'DESCRIPTION')),
    };
  },

  email(v) {
    const rest = v.slice('mailto:'.length);
    const q = rest.indexOf('?');
    const to = decodeURIComponent(q === -1 ? rest : rest.slice(0, q));
    const params = searchParams(q === -1 ? '' : rest.slice(q + 1));
    return { to, subject: params.subject ?? '', body: params.body ?? '' };
  },

  sms(v) {
    const rest = v.replace(/^(smsto:|sms:)/i, '');
    const q = rest.indexOf('?');
    if (q !== -1) {                                    // sms:+33...?body=…
      const params = searchParams(rest.slice(q + 1));
      return { phone: rest.slice(0, q), message: params.body ?? '' };
    }
    const cut = rest.indexOf(':');
    return cut === -1 ? { phone: rest, message: '' } : { phone: rest.slice(0, cut), message: rest.slice(cut + 1) };
  },

  tel: (v) => ({ phone: v.replace(/^tel:/i, '') }),

  geo(v) {
    const [coords] = v.replace(/^geo:/i, '').split('?');
    const parts = coords.split(',');
    return { lat: parts[0] ?? '', lon: parts[1] ?? '', alt: parts[2] ?? '' };
  },

  otpauth(v) {
    const rest = v.slice('otpauth://'.length);
    const q = rest.indexOf('?');
    const path = q === -1 ? rest : rest.slice(0, q);
    const params = searchParams(q === -1 ? '' : rest.slice(q + 1));
    const [kindRaw, ...labelParts] = path.split('/');
    const label = safeDecode(labelParts.join('/'));
    const colon = label.indexOf(':');
    const issuer = params.issuer || (colon === -1 ? '' : label.slice(0, colon));
    return {
      kind: kindRaw.toLowerCase() === 'hotp' ? 'hotp' : 'totp',
      issuer, account: colon === -1 ? label : label.slice(colon + 1),
      secret: (params.secret ?? '').toUpperCase(),
      algorithm: ['SHA1', 'SHA256', 'SHA512'].includes((params.algorithm ?? '').toUpperCase()) ? params.algorithm.toUpperCase() : 'SHA1',
      digits: params.digits === '8' ? '8' : '6',
      period: /^\d{1,4}$/.test(params.period ?? '') ? params.period : '30',
      counter: /^\d{1,10}$/.test(params.counter ?? '') ? params.counter : '0',
    };
  },
};

const safeDecode = (value) => { try { return decodeURIComponent(value); } catch { return value; } };

/** `a=1&b=2` sans `URLSearchParams` : on veut un objet aux clés bornées, et
    surtout pas un prototype atteignable depuis l'entrée. */
function searchParams(query) {
  const out = {};
  if (!query) return out;
  const parts = query.split('&');
  if (parts.length > MAX_FIELDS) fail('tooManyFields');
  for (const part of parts) {
    const i = part.indexOf('=');
    const key = safeDecode(i === -1 ? part : part.slice(0, i));
    if (!/^[A-Za-z0-9_-]{1,32}$/.test(key)) continue;
    out[key] = safeDecode((i === -1 ? '' : part.slice(i + 1)).replace(/\+/g, ' '));
  }
  return out;
}

/**
 * Relit une chaîne et rend les valeurs du formulaire correspondant.
 * Ne jette que sur une entrée hors gabarit : une chaîne incompréhensible
 * retombe proprement sur le type `text`.
 * @returns {{type: string, values: object}}
 */
export function parsePayload(text) {
  const raw = String(text ?? '');
  if (raw.length > MAX_INPUT) fail('inputTooLong', { n: MAX_INPUT });
  const trimmed = raw.trim();
  const type = detectType(trimmed);
  try {
    const values = { ...defaults(type), ...PARSERS[type](type === 'text' ? raw : trimmed) };
    return { type, values: pickLoose(type, values) };
  } catch (e) {
    if (e.code === 'tooManyFields' || e.code === 'inputTooLong') throw e;
    return { type: 'text', values: { text: raw } };
  }
}

/** Comme `pick`, sans validation : relire ne doit jamais refuser une valeur,
    seulement la borner et la ramener aux clés du catalogue. */
function pickLoose(type, values) {
  const out = {};
  for (const f of fieldsOf(type)) {
    const v = values[f.key];
    out[f.key] = f.input === 'checkbox' ? !!v : String(v ?? '').slice(0, MAX_VALUE);
  }
  return out;
}
