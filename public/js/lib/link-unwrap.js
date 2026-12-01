/* Liens réécrits par une passerelle de protection : retrouver l'adresse
   réelle qui se cache derrière.

   Microsoft SafeLinks, Proofpoint URL Defense (v1, v2 et v3), Barracuda et
   les redirections à paramètre transportent l'URL d'origine dans le lien
   lui-même : elle se relit sans rien demander à personne. Mimecast, non — son
   lien ne porte qu'un identifiant opaque, et le module le dit plutôt que de
   deviner.

   Tout est pur et tourne hors navigateur : pas de DOM, pas de stockage, et
   surtout **aucune résolution réseau**. Ce qui est collé est un lien réputé
   hostile : chaque passe est bornée en taille, en paramètres et en nombre
   d'étapes, il n'y a aucune récursion, les cycles sont coupés, et rien de
   construit depuis l'entrée ne touche `Object.prototype` — les paramètres
   sont un tableau, jamais un objet indexé par des noms venus du dehors. */

import { b64ToBytes } from './codec.js';

/** Plus longue entrée lue ; au-delà, le texte est coupé. */
export const MAX_INPUT = 8000;
/** Plus grand nombre de déballages successifs. */
export const MAX_STEPS = 8;
/** Plus grand nombre de paramètres lus dans une requête. */
export const MAX_PARAMS = 64;
/** Longueur d'une valeur de paramètre affichée. */
export const MAX_VALUE = 300;

/** Les passerelles reconnues, dans l'ordre où elles sont essayées. */
export const GATEWAYS = [
  'safelinks', 'proofpoint-v1', 'proofpoint-v2', 'proofpoint-v3',
  'barracuda', 'mimecast', 'redirect',
];

/* Noms de paramètre qui portent couramment une redirection. */
const REDIRECT_PARAMS = new Set([
  'url', 'u', 'q', 'target', 'dest', 'destination', 'redirect', 'redirect_uri',
  'redirecturl', 'link', 'to', 'out', 'next', 'continue', 'r', 'ret', 'return',
]);

/* Ce qui, dans une passerelle donnée, désigne le destinataire ou la campagne :
   une donnée personnelle, qu'il faut signaler comme telle et non taire. */
const PERSONAL = new Map([
  ['safelinks', new Set(['data', 'sdata'])],
  ['proofpoint-v1', new Set(['r', 'm'])],
  ['proofpoint-v2', new Set(['r', 'm'])],
  ['proofpoint-v3', new Set(['token'])],
  ['barracuda', new Set(['c'])],
  ['mimecast', new Set(['domain'])],
  ['redirect', new Set()],
]);

/* Et ce qui, quelle que soit la passerelle, sent le destinataire. */
const PERSONAL_ANY = /^(e|em|mail|email|rcpt|recipient|recip|user|usr|uid|uuid|contact|subscriber|customer|mid|sid|cid|eid|hash|token)$/;

const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

/* --------------------------- Petites primitives --------------------------- */

/** `new URL` qui ne jette pas : `null` quand ce n'est pas une adresse absolue. */
function asUrl(value) {
  if (typeof value !== 'string' || value.length === 0) return null;
  try { return new URL(value); } catch { return null; }
}

/** Une adresse absolue en `http:` ou `https:`, et rien d'autre. */
export function isHttpUrl(value) {
  const u = asUrl(value);
  return !!u && (u.protocol === 'http:' || u.protocol === 'https:');
}

/** Décodage pourcent qui rend l'entrée telle quelle plutôt que de jeter. */
function pct(value) {
  try { return decodeURIComponent(value); } catch { return value; }
}

/**
 * Ramène une valeur de paramètre à une URL lisible : au plus trois passes de
 * décodage pourcent, ce qui couvre le double encodage sans jamais boucler.
 * Une valeur tronquée (`%3` en fin de chaîne) revient inchangée.
 */
export function decodeTarget(raw) {
  let value = String(raw ?? '');
  for (let i = 0; i < 3; i++) {
    if (isHttpUrl(value)) return value;
    const next = pct(value);
    if (next === value) break;
    value = next;
  }
  return value;
}

/**
 * Les paramètres bruts d'une requête, sans passer par `URLSearchParams` :
 * celui-ci transforme `+` en espace, ce qui casse les URL de Proofpoint v2.
 * Le résultat est un tableau — jamais un objet dont les clés viendraient de
 * l'entrée.
 */
export function rawParams(search) {
  const out = [];
  const query = String(search || '').replace(/^\?/, '');
  if (!query) return out;
  for (const piece of query.split('&')) {
    if (out.length >= MAX_PARAMS) break;
    if (!piece) continue;
    const eq = piece.indexOf('=');
    const name = eq < 0 ? piece : piece.slice(0, eq);
    const raw = eq < 0 ? '' : piece.slice(eq + 1);
    out.push({ name: pct(name).toLowerCase(), raw });
  }
  return out;
}

/** Les paramètres qui disparaissent au déballage, valeur lisible et bornée. */
function drops(params, kept, gateway) {
  const personal = PERSONAL.get(gateway) || new Set();
  const keep = new Set(kept);
  return params.filter((p) => !keep.has(p.name)).map((p) => ({
    name: p.name,
    value: cut(pct(p.raw)),
    personal: personal.has(p.name) || PERSONAL_ANY.test(p.name),
  }));
}

const cut = (s) => (s.length > MAX_VALUE ? `${s.slice(0, MAX_VALUE)}…` : s);

/* ------------------------------ Les passerelles ------------------------------ */

/** Déballage d'une passerelle qui porte l'URL dans un paramètre. */
function fromParam(gateway, params, names) {
  const found = names.map((n) => params.find((p) => p.name === n)).find(Boolean);
  if (!found) return { gateway, reason: 'noTarget', dropped: drops(params, [], gateway) };
  const to = decodeTarget(found.raw);
  const dropped = drops(params, [found.name], gateway);
  if (!isHttpUrl(to)) return { gateway, reason: to ? 'badTarget' : 'noTarget', bad: cut(to), dropped };
  return { gateway, to, dropped };
}

/** Proofpoint v2 : `%` est écrit `-`, `/` est écrit `_`. */
function proofpointV2(params) {
  const gateway = 'proofpoint-v2';
  const found = params.find((p) => p.name === 'u');
  if (!found) return { gateway, reason: 'noTarget', dropped: drops(params, [], gateway) };
  const dropped = drops(params, ['u'], gateway);
  const swapped = found.raw.replace(/-/g, '%').replace(/_/g, '/');
  let to;
  try { to = decodeURIComponent(swapped); } catch { return { gateway, reason: 'badEncoding', dropped }; }
  if (!isHttpUrl(to)) return { gateway, reason: to ? 'badTarget' : 'noTarget', bad: cut(to), dropped };
  return { gateway, to, dropped };
}

/* Proofpoint v3 : `…/v3/__<url>__;<remplacements>!<jetons>$`. Dans l'URL,
   chaque caractère spécial a été remplacé par `*`, et une suite de caractères
   par `**` suivi d'une lettre qui en donne la longueur ; les caractères
   d'origine sont concaténés dans une chaîne base64 URL. */
const V3 = /\/v3\/__(.+?)__;(.*?)(?:!(.*?)\$?)?$/;

/** Réinsère les caractères remplacés. `null` si la chaîne ne suffit pas. */
export function expandV3(src, replacements) {
  let out = '';
  let cursor = 0;
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (c !== '*') { out += c; i += 1; continue; }
    if (src[i + 1] === '*') {
      const lenChar = src[i + 2];
      if (lenChar === undefined) return null;
      const run = B64_ALPHABET.indexOf(lenChar);
      if (run < 0 || cursor + run > replacements.length) return null;
      out += replacements.slice(cursor, cursor + run);
      cursor += run;
      i += 3;
    } else {
      if (cursor >= replacements.length) return null;
      out += replacements[cursor];
      cursor += 1;
      i += 1;
    }
  }
  return out;
}

function proofpointV3(url) {
  const gateway = 'proofpoint-v3';
  const m = V3.exec(url.href);
  if (!m) return { gateway, reason: 'truncated', dropped: [] };
  const tail = m[3] || '';
  const dropped = tail
    ? [{ name: 'token', value: cut(tail), personal: true }]
    : [];

  let target = m[1];
  if (m[2]) {
    let replacements;
    try { replacements = new TextDecoder().decode(b64ToBytes(m[2])); }
    catch { return { gateway, reason: 'badEncoding', dropped }; }
    target = expandV3(target, replacements);
    if (target === null) return { gateway, reason: 'badEncoding', dropped };
  }
  const to = decodeTarget(target);
  if (!isHttpUrl(to)) return { gateway, reason: to ? 'badTarget' : 'noTarget', bad: cut(to), dropped };
  return { gateway, to, dropped };
}

/**
 * Une passe de déballage.
 * @returns {null} quand l'adresse n'est pas un lien de protection connu,
 *   sinon `{ gateway, to }` ou `{ gateway, reason }` si elle ne se déballe pas.
 */
export function unwrapOnce(url) {
  const host = url.hostname.toLowerCase();
  const path = url.pathname;
  const params = rawParams(url.search);

  if (/(^|\.)safelinks\.protection\.outlook\.com$/.test(host)) {
    return fromParam('safelinks', params, ['url', 'u']);
  }

  if (/(^|\.)urldefense\.(com|proofpoint\.com|us)$/.test(host)) {
    if (path.startsWith('/v3/')) return proofpointV3(url);
    if (path.startsWith('/v2/')) return proofpointV2(params);
    if (path.startsWith('/v1/')) return fromParam('proofpoint-v1', params, ['u']);
    return { gateway: 'proofpoint-v1', reason: 'noTarget', dropped: drops(params, [], 'proofpoint-v1') };
  }

  if (/(^|\.)cudasvc\.com$/.test(host)) {
    return fromParam('barracuda', params, ['a', 'u']);
  }

  /* Mimecast ne réécrit pas l'adresse : il la remplace par un identifiant que
     lui seul sait relire. Le dire vaut mieux que faire semblant. */
  if (/mimecast/.test(host) && /^\/s\//.test(path)) {
    const domain = params.find((p) => p.name === 'domain');
    return {
      gateway: 'mimecast',
      reason: 'opaque',
      hint: domain ? cut(pct(domain.raw)) : '',
      dropped: drops(params, [], 'mimecast'),
    };
  }

  const hit = params.find((p) => REDIRECT_PARAMS.has(p.name) && isHttpUrl(decodeTarget(p.raw)));
  if (hit) return fromParam('redirect', params, [hit.name]);

  return null;
}

/* ------------------------------ Le nettoyage ------------------------------ */

/**
 * Ce qui est collé vient d'un courriel : le lien y arrive replié sur
 * plusieurs lignes, entre chevrons, avec des `&amp;` et des coupures
 * `=\n` du quoted-printable. On remet le lien d'aplomb, sans jamais
 * l'interpréter.
 */
export function cleanInput(text) {
  let s = String(text ?? '').slice(0, MAX_INPUT).trim();
  /* Seuls les enrobages sans ambiguïté sont retirés : pas les parenthèses,
     qui appartiennent souvent à l'adresse elle-même. */
  s = s.replace(/^[<"'[]+/, '').replace(/[>"'\].,;]+$/, '');
  s = s.replace(/=\r?\n/g, '');
  s = s.replace(/&amp;/gi, '&');
  if (/\s/.test(s)) {
    const joined = s.replace(/\s+/g, '');
    if (isHttpUrl(joined)) s = joined;                    // un lien replié sur plusieurs lignes
    else {
      const m = /[a-z][a-z0-9+.-]*:\/\/\S+/i.exec(s);     // une phrase autour du lien
      s = m ? m[0] : joined;
    }
  }
  return s;
}

/* -------------------------------- La chaîne -------------------------------- */

/**
 * Déballe un lien, de passerelle en passerelle.
 *
 * @param {string} text le lien collé, tel quel.
 * @returns {{
 *   empty: boolean, truncated: boolean, cleaned: boolean,
 *   input: string, final: string, scheme: string, safe: boolean,
 *   wrapped: boolean, ok: boolean, reason: string, hint: string, bad: string,
 *   steps: Array<{n: number, gateway: string, from: string, to: string,
 *                 dropped: Array<{name: string, value: string, personal: boolean}>}>,
 *   dropped: Array<{name: string, value: string, personal: boolean, gateway: string}>,
 *   personalCount: number,
 * }}
 */
export function unwrapLink(text) {
  const raw = String(text ?? '');
  const truncated = raw.length > MAX_INPUT;
  const input = cleanInput(raw);
  const base = {
    empty: input === '',
    truncated,
    cleaned: input !== raw.trim(),
    input,
    final: '',
    scheme: '',
    safe: false,
    wrapped: false,
    ok: false,
    reason: '',
    hint: '',
    bad: '',
    steps: [],
    dropped: [],
    personalCount: 0,
  };
  if (base.empty) return base;

  const start = decodeTarget(input);
  const first = asUrl(start);
  if (!first) return { ...base, reason: 'notUrl' };

  const steps = [];
  const seen = new Set([start]);
  let current = start;
  let reason = '';
  let hint = '';
  let bad = '';

  for (let n = 1; n <= MAX_STEPS; n++) {
    const url = asUrl(current);
    if (!url) { reason = 'notUrl'; break; }
    const step = unwrapOnce(url);
    if (!step) break;
    if (!step.to) {
      steps.push({ n, gateway: step.gateway, from: current, to: '', dropped: step.dropped || [] });
      reason = step.reason;
      hint = step.hint || '';
      bad = step.bad || '';
      break;
    }
    if (seen.has(step.to)) { reason = 'loop'; break; }
    seen.add(step.to);
    steps.push({ n, gateway: step.gateway, from: current, to: step.to, dropped: step.dropped || [] });
    current = step.to;
    if (n === MAX_STEPS) {
      const more = asUrl(current);
      if (more && unwrapOnce(more)) reason = 'capped';
    }
  }

  const last = asUrl(current);
  const dropped = steps.flatMap((s) => s.dropped.map((d) => ({ ...d, gateway: s.gateway })));

  return {
    ...base,
    final: current,
    scheme: last ? last.protocol.replace(':', '') : '',
    safe: isHttpUrl(current),
    wrapped: steps.length > 0,
    ok: reason === '',
    reason,
    hint,
    bad,
    steps,
    dropped,
    personalCount: dropped.filter((d) => d.personal).length,
  };
}
