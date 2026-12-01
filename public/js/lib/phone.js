/**
 * Analyse et mise en forme d'un numéro de téléphone.
 *
 * Ce que fait ce module : lire une saisie humaine — espaces fantaisistes,
 * `00` en tête, parenthèses, chiffres arabes-indiens, poste en fin de ligne —
 * et en tirer un numéro E.164, ses autres écritures, son indicatif de pays,
 * son indicatif régional quand le plan permet de le découper, et le type
 * probable de la ligne.
 *
 * Ce qu'il ne fait pas, et ne fera jamais : dire qu'un numéro existe, qu'il
 * est attribué, ni chez quel opérateur il vit. Cela demanderait une base
 * d'opérateurs mise à jour toutes les semaines et une requête réseau — deux
 * choses que cette application n'a pas et ne veut pas. Le vocabulaire des
 * résultats porte donc sur la **plausibilité** : un numéro `ok` a la forme
 * qu'attend son plan national, rien de plus. Chaque résultat porte en outre
 * la fiabilité (`confidence`) du plan qui l'a jugé.
 *
 * Tout est pur et tourne hors navigateur : pas de DOM, pas de stockage, pas
 * de réseau. L'entrée est réputée hostile, donc bornée en taille, parcourue
 * par des boucles à compteur (aucune récursion), et les tables indexées par
 * une chaîne venue de l'utilisateur sont des `Map` : rien ne peut atteindre
 * `Object.prototype` par `__proto__` ou `constructor`.
 *
 * Les données (`phone-data.js`) sont dans le dépôt et chargées à la demande :
 * les fonctions d'ici prennent l'index en argument, et `loadPlans()` fait
 * l'import dynamique une seule fois pour l'interface.
 */

/** Plus longue saisie lue pour un numéro. Un E.164 fait 15 chiffres ; le
    reste, c'est de la ponctuation et un poste. Au-delà, ce n'est pas un
    numéro et la lecture s'arrête. */
export const MAX_INPUT = 64;

/** Bornes du traitement par lot. */
export const MAX_BATCH_INPUT = 100000;
export const MAX_LINES = 2000;

/** Un numéro E.164 : au plus quinze chiffres, indicatif compris. */
export const MAX_E164_DIGITS = 15;
/** En deçà, aucun plan national ne délivre de numéro. */
export const MIN_E164_DIGITS = 4;

/** Longueur d'un poste retenue, au plus. */
export const MAX_EXT_DIGITS = 10;

/** Types de ligne connus. `fixedOrMobile` n'est pas une hésitation de
    l'outil : c'est un plan (Amérique du Nord, Danemark, Mexique) où rien
    dans le numéro ne les sépare. */
export const TYPES = [
  'fixed', 'mobile', 'fixedOrMobile', 'tollFree', 'premium', 'shared',
  'voip', 'pager', 'personal', 'satellite', 'machine', 'unknown',
];

/** Fiabilité annoncée du verdict. */
export const CONFIDENCES = ['high', 'medium', 'low'];

/** Séparateurs de présentation, retirés avant toute lecture. */
const SEPARATORS = new Set([
  ' ', '\t', ' ', ' ', ' ', '-', '‐', '‑', '‒',
  '–', '—', '.', '/', '\\', '(', ')', '[', ']', '·', '_', ',', "'", // em-dash-allow : accepté en entrée comme séparateur, jamais affiché
  '’',
]);

/** Chiffres non ASCII rencontrés dans la vraie vie : pleine chasse, arabes,
    arabes étendus, devanagari. Ils valent un chiffre, autant les lire. */
const DIGIT_BASES = [0xff10, 0x0660, 0x06f0, 0x0966, 0x09e6, 0x0be6];

/** Marqueurs de poste, du plus long au plus court : le plus long gagne, sans
    quoi `ext` mangerait le `x` de `ext`. */
const EXT_MARKERS = [';ext=', 'poste', 'ext.', 'ext', 'p.', '#', 'x'];

/* ============================ Index des données ============================ */

/**
 * Range les tables en `Map` interrogeables. Appelé une fois par chargement ;
 * `parsePhone` prend le résultat en argument et ne touche jamais aux données
 * brutes.
 */
export function buildIndex(data) {
  const codes = new Map();
  for (const [code, regions] of data.CODES) codes.set(code, regions.slice());

  const plans = new Map();
  for (const [code, plan] of data.PLANS) plans.set(code, plan);

  const services = new Map(data.GLOBAL_SERVICES);
  const areas = new Map(data.NANP_AREAS || []);

  // Région → indicatif : la première région citée par un indicatif est celle
  // qui sert de défaut, mais toutes sont interrogeables. Les territoires de
  // la zone +1 y entrent aussi : ils partagent l'indicatif `1` et son plan.
  const byRegion = new Map();
  for (const [code, regions] of data.CODES) {
    for (const region of regions) if (!byRegion.has(region)) byRegion.set(region, code);
  }
  for (const region of areas.values()) if (!byRegion.has(region)) byRegion.set(region, '1');

  // Longueur du plus long indicatif : la recherche de préfixe s'y arrête.
  let maxCode = 0;
  for (const code of codes.keys()) maxCode = Math.max(maxCode, code.length);

  const regions = [...byRegion.entries()]
    .map(([region, code]) => ({ region, code, planned: plans.has(code) }))
    .sort((a, b) => a.region.localeCompare(b.region));

  return { codes, plans, services, areas, byRegion, regions, maxCode };
}

let cached = null;

/** L'index déjà construit, ou `null` si les données n'ont pas encore servi. */
export const cachedPlans = () => cached;

/**
 * Charge les tables de numérotation. L'import est dynamique : le module de
 * données ne descend qu'au premier besoin réel, et une seule fois.
 */
export async function loadPlans() {
  if (cached) return cached;
  const data = await import('./phone-data.js');
  cached = buildIndex(data);
  return cached;
}

/* ============================== Normalisation ============================== */

/** Rend le chiffre ASCII d'un point de code, ou `null`. */
function asDigit(ch) {
  const cp = ch.codePointAt(0);
  if (cp >= 48 && cp <= 57) return ch;
  for (let i = 0; i < DIGIT_BASES.length; i += 1) {
    const base = DIGIT_BASES[i];
    if (cp >= base && cp <= base + 9) return String.fromCharCode(48 + (cp - base));
  }
  return null;
}

/**
 * Sépare le poste du numéro. Cherche le marqueur le plus tardif suivi de
 * chiffres seulement — aucune expression régulière, donc aucun retour sur
 * trace possible sur une entrée choisie pour ça.
 */
export function splitExtension(text) {
  const low = text.toLowerCase();
  let best = null;
  for (let i = 0; i < EXT_MARKERS.length; i += 1) {
    const marker = EXT_MARKERS[i];
    const at = low.lastIndexOf(marker);
    if (at <= 0) continue;
    const tail = text.slice(at + marker.length);
    let digits = '';
    let clean = true;
    for (const ch of tail) {
      const d = asDigit(ch);
      if (d !== null) digits += d;
      else if (!SEPARATORS.has(ch)) { clean = false; break; }
    }
    if (!clean || !digits || digits.length > MAX_EXT_DIGITS) continue;
    if (!best || at > best.at) best = { at, digits };
  }
  if (!best) return { number: text, ext: '' };
  return { number: text.slice(0, best.at), ext: best.digits };
}

/**
 * Réduit une saisie à `{ plus, digits, junk }` : le `+` de tête s'il y est,
 * les chiffres, et le fait qu'il restait autre chose — ce qui suffit à
 * refuser proprement plutôt que d'analyser un numéro à moitié.
 */
export function normalizeNumber(text) {
  let plus = false;
  let digits = '';
  let junk = false;
  let seen = 0;
  for (const ch of text) {
    seen += 1;
    if (SEPARATORS.has(ch)) continue;
    if (ch === '+') {
      // Un `+` ailleurs qu'en tête n'est pas un indicatif, c'est du bruit.
      if (digits.length === 0 && !plus) plus = true;
      else junk = true;
      continue;
    }
    const d = asDigit(ch);
    if (d === null) { junk = true; continue; }
    if (digits.length < MAX_INPUT) digits += d;
    if (seen > MAX_INPUT * 2) break;
  }
  return { plus, digits, junk };
}

/* ============================== Découpes ============================== */

/** Le plan d'un indicatif, ou `null`. */
const planFor = (index, code) => index.plans.get(code) || null;

/** Cherche l'indicatif de pays le plus long qui commence `digits`. */
export function matchCountryCode(index, digits) {
  const max = Math.min(index.maxCode, digits.length);
  for (let len = max; len >= 1; len -= 1) {
    const code = digits.slice(0, len);
    if (index.codes.has(code)) return code;
  }
  return null;
}

/** Longueur de l'indicatif régional pour ce numéro national, ou 0. */
function ndcLength(plan, nsn) {
  if (!plan || !Array.isArray(plan.ndc)) return 0;
  let best = 0;
  let bestPrefix = -1;
  for (let i = 0; i < plan.ndc.length; i += 1) {
    const rule = plan.ndc[i];
    const prefix = String(rule.prefix ?? '');
    if (!nsn.startsWith(prefix)) continue;
    if (prefix.length > bestPrefix) { bestPrefix = prefix.length; best = rule.len; }
  }
  // Un indicatif régional qui mangerait tout le numéro ne découpe rien.
  return best > 0 && nsn.length > best + 1 ? best : 0;
}

/**
 * Type de ligne : la règle au préfixe le plus long l'emporte, et une règle
 * qui contraint la longueur ne s'applique qu'à cette longueur (Brésil, où
 * seul le neuvième chiffre sépare le mobile du fixe).
 */
export function lineType(plan, nsn) {
  if (!plan || !Array.isArray(plan.types)) return 'unknown';
  let best = 'unknown';
  let bestLen = -1;
  for (let i = 0; i < plan.types.length; i += 1) {
    const rule = plan.types[i];
    if (Array.isArray(rule.len) && !rule.len.includes(nsn.length)) continue;
    for (let j = 0; j < rule.prefixes.length; j += 1) {
      const prefix = rule.prefixes[j];
      if (!nsn.startsWith(prefix)) continue;
      if (prefix.length > bestLen) { bestLen = prefix.length; best = rule.type; }
    }
  }
  return best;
}

/* ============================== Mise en forme ============================== */

/** Applique un gabarit `# ## ##` à une suite de chiffres. */
function applyMask(mask, digits) {
  let out = '';
  let at = 0;
  for (const ch of mask) {
    if (ch === '#') {
      if (at >= digits.length) return null; // gabarit plus long que le numéro
      out += digits[at];
      at += 1;
    } else out += ch;
  }
  return at === digits.length ? out : null;
}

/** Découpe d'un abonné, à défaut de gabarit : lisible sans rien inventer. */
function splitSubscriber(rest) {
  if (rest.length === 8) return `${rest.slice(0, 4)} ${rest.slice(4)}`;
  if (rest.length === 7) return `${rest.slice(0, 3)} ${rest.slice(3)}`;
  if (rest.length === 6) return `${rest.slice(0, 3)} ${rest.slice(3)}`;
  return rest;
}

/**
 * Écriture nationale du numéro, sans le préfixe interurbain : gabarit du plan
 * s'il en a un pour cette longueur, sinon découpe indicatif régional /
 * abonné, sinon les chiffres tels quels — jamais un découpage inventé.
 */
export function formatNsn(plan, nsn) {
  if (plan && plan.masks) {
    const mask = plan.masks[nsn.length];
    if (mask) {
      const out = applyMask(mask, nsn);
      if (out) return out;
    }
  }
  const ndc = ndcLength(plan, nsn);
  if (ndc > 0) return `${nsn.slice(0, ndc)} ${splitSubscriber(nsn.slice(ndc))}`;
  return nsn;
}

/** Un `tel:` de la RFC 3966 : les séparateurs de présentation deviennent des
    tirets, les parenthèses disparaissent — elles n'y sont pas admises. */
function toRfc3966(code, formatted, ext) {
  let body = '';
  let pending = false;
  for (const ch of formatted) {
    if (ch >= '0' && ch <= '9') {
      if (pending && body) body += '-';
      pending = false;
      body += ch;
    } else pending = true;
  }
  const tel = `tel:+${code}${body ? `-${body}` : ''}`;
  return ext ? `${tel};ext=${ext}` : tel;
}

/* ================================ Analyse ================================ */

const fail = (input, reason, extra) => ({
  input, ok: false, reason, type: 'unknown', confidence: 'low', ...extra,
});

/**
 * Analyse un numéro.
 *
 * `opts.index` est l'index rendu par `buildIndex` / `loadPlans` ; `opts.region`
 * est la région par défaut (code ISO 3166-1 alpha-2), qui sert à lire un
 * numéro écrit en national. Sans elle, un numéro national est refusé avec la
 * raison `noRegion` : le deviner reviendrait à inventer un pays.
 */
export function parsePhone(raw, opts = {}) {
  const index = opts.index;
  const input = String(raw ?? '');
  if (!index) return fail(input, 'noData');

  const truncated = input.length > MAX_INPUT;
  const clipped = input.slice(0, MAX_INPUT);
  if (!clipped.trim()) return { input, ok: false, empty: true, reason: 'empty', type: 'unknown', confidence: 'low' };

  const { number, ext } = splitExtension(clipped);
  const { plus, digits, junk } = normalizeNumber(number);
  if (!digits) return fail(input, junk ? 'badChars' : 'noDigits', { truncated, ext });

  const defaultRegion = typeof opts.region === 'string' ? opts.region : '';
  const defaultCode = index.byRegion.get(defaultRegion) || '';
  const defaultPlan = defaultCode ? planFor(index, defaultCode) : null;

  /* --- D'où vient l'écriture : international, sortie internationale, ou
     national ? C'est cette question qui décide de tout le reste. --- */
  let rest = digits;
  let source = 'national';
  if (plus) {
    source = 'international';
  } else {
    const idds = [defaultPlan && defaultPlan.idd, '00'].filter(Boolean);
    for (let i = 0; i < idds.length; i += 1) {
      const idd = idds[i];
      if (digits.length > idd.length && digits.startsWith(idd)) {
        rest = digits.slice(idd.length);
        source = 'idd';
        break;
      }
    }
  }

  let code = '';
  let nsn = '';
  let trunkStripped = false;

  if (source === 'national') {
    if (!defaultCode) return fail(input, 'noRegion', { truncated, ext, junk });
    code = defaultCode;
    nsn = digits;
    const trunk = defaultPlan && defaultPlan.trunk;
    if (trunk && nsn.length > trunk.length && nsn.startsWith(trunk)) nsn = nsn.slice(trunk.length);
  } else {
    const found = matchCountryCode(index, rest);
    if (!found) return fail(input, 'unknownCode', { truncated, ext, junk });
    code = found;
    nsn = rest.slice(found.length);
    // Un « +33 06 12 … » est une faute courante : le préfixe interurbain n'a
    // rien à faire après l'indicatif. On le retire, et on le dit.
    const plan = planFor(index, code);
    const trunk = plan && plan.trunk;
    if (trunk && nsn.startsWith(trunk) && Array.isArray(plan.len)
        && !plan.len.includes(nsn.length) && plan.len.includes(nsn.length - trunk.length)) {
      nsn = nsn.slice(trunk.length);
      trunkStripped = true;
    }
  }

  const plan = planFor(index, code);
  const regions = (index.codes.get(code) || []).slice();
  const service = index.services.get(code) || '';

  // Zone +1 : le territoire se lit dans l'indicatif régional, jamais dans
  // l'indicatif de pays. Faute d'indicatif régional connu, on ne tranche pas
  // entre les États-Unis et le Canada — ils se partagent le même plan.
  const area = code === '1' && nsn.length >= 3 ? index.areas.get(nsn.slice(0, 3)) : null;
  const guessed = area || (source === 'national' ? defaultRegion : (regions[0] || ''));

  const base = {
    input,
    code,
    regions: area ? [area] : regions,
    region: guessed,
    nsn,
    source,
    ext,
    truncated,
    junk,
    trunkStripped,
    global: Boolean(service),
  };

  if (!nsn) return { ...fail(input, 'tooShort'), ...base, ok: false, reason: 'tooShort' };

  /* --- Longueur : la seule vérification qu'un plan permet vraiment. --- */
  const total = code.length + nsn.length;
  let reason = '';
  if (plan && Array.isArray(plan.len)) {
    if (!plan.len.includes(nsn.length)) {
      const min = Math.min(...plan.len);
      const max = Math.max(...plan.len);
      reason = nsn.length < min ? 'tooShort' : (nsn.length > max ? 'tooLong' : 'badLength');
    }
  } else if (total > MAX_E164_DIGITS) reason = 'tooLong';
  else if (total < MIN_E164_DIGITS) reason = 'tooShort';
  if (!reason && total > MAX_E164_DIGITS) reason = 'tooLong';

  /* --- Fiabilité : celle du plan, et rien d'autre. Sans plan national, on
     ne sait que d'où vient l'indicatif, et on le dit. --- */
  const confidence = plan ? plan.confidence : (service ? 'medium' : 'low');
  const type = plan ? lineType(plan, nsn) : (service || 'unknown');

  const ndc = ndcLength(plan, nsn);
  const formatted = formatNsn(plan, nsn);
  const trunkInNational = plan && plan.trunk && plan.trunkInNational !== false;
  const e164 = `+${code}${nsn}`;
  /* Les parenthèses d'une forme nationale marquent une partie facultative à
     la composition locale : elles n'ont aucun sens une fois l'indicatif de
     pays écrit, donc elles ne passent pas dans la forme internationale. */
  const intl = formatted.split('(').join('').split(')').join(' ').split('  ').join(' ').trim();

  return {
    ...base,
    ok: !reason,
    reason: reason || '',
    type,
    confidence,
    ndc: ndc > 0 ? nsn.slice(0, ndc) : '',
    subscriber: ndc > 0 ? nsn.slice(ndc) : nsn,
    expectedLengths: plan && Array.isArray(plan.len) ? plan.len.slice() : [],
    formats: {
      e164,
      international: `+${code} ${intl}`,
      national: trunkInNational ? `${plan.trunk}${formatted}` : formatted,
      rfc3966: toRfc3966(code, formatted, ext),
    },
  };
}

/* ================================= Lots ================================= */

/**
 * Un numéro par ligne. Les lignes vides sont ignorées, les invalides sont
 * gardées avec leur raison : c'est précisément ce qu'on vient chercher dans
 * un traitement par lot.
 */
export function parseBatch(text, opts = {}) {
  const raw = String(text ?? '');
  const truncated = raw.length > MAX_BATCH_INPUT;
  const lines = raw.slice(0, MAX_BATCH_INPUT).split('\n');
  const capped = lines.length > MAX_LINES;
  const items = [];
  let ok = 0;
  const total = Math.min(lines.length, MAX_LINES);
  for (let i = 0; i < total; i += 1) {
    const line = lines[i].trim();
    if (!line) continue;
    const result = parsePhone(line, opts);
    if (result.ok) ok += 1;
    items.push(result);
  }
  return { items, total: items.length, ok, bad: items.length - ok, truncated, capped };
}
