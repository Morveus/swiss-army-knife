/* Content Credentials (C2PA) et autres déclarations de provenance d'une image.

   Un manifeste C2PA voyage dans le fichier sous forme de boîtes JUMBF
   (ISO 19566-5) : segments APP11 d'un JPEG, bloc `caBX` d'un PNG, bloc `C2PA`
   d'un WebP. Ses boîtes contiennent du CBOR : la déclaration (le logiciel qui
   l'a produite), les assertions (les actions, dont `digitalSourceType`, qui
   dit si l'image vient d'un modèle entraîné), et la signature COSE, qui porte
   le certificat du signataire.

   Ce module lit tout cela sans rien vérifier : il ne contrôle ni la signature
   ni les empreintes, il dit ce que le fichier déclare. Une déclaration se
   retire facilement (une capture d'écran suffit) ; son absence ne prouve
   donc rien, et sa présence dit seulement ce que le signataire affirme.

   Le fichier est réputé hostile : chaque longueur vient de lui, chaque
   lecture est bornée, la profondeur et le nombre d'éléments sont plafonnés,
   et les dictionnaires CBOR deviennent des `Map`, jamais des objets dont une
   clé `__proto__` deviendrait une propriété. */

import { decodeCertificate, commonName } from './x509.js';
import { scanSegments, readMetadata, detectFormat } from './image-meta.js';

const MAX_DEPTH = 24;
const MAX_ITEMS = 100000;
const MAX_BOXES = 4000;
const MAX_TEXT = 2000;

const asBytes = (input) => (input instanceof Uint8Array ? input : new Uint8Array(input || 0));
const u16 = (b, i) => (i + 1 < b.length ? (b[i] << 8) | b[i + 1] : -1);
const u32 = (b, i) => (i + 3 < b.length ? ((b[i] << 24) >>> 0) + (b[i + 1] << 16) + (b[i + 2] << 8) + b[i + 3] : -1);
const ascii = (b, start, len) => {
  let s = '';
  for (let i = start; i < Math.min(b.length, start + len); i++) s += String.fromCharCode(b[i]);
  return s;
};
const utf8 = (b) => new TextDecoder('utf-8', { fatal: false }).decode(b);
const latin1 = (b) => new TextDecoder('latin1').decode(b);
const clean = (s) => String(s ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').slice(0, MAX_TEXT);

/* -------------------------------------------------------------------------- */
/*                                    CBOR                                    */
/* -------------------------------------------------------------------------- */

/** Une valeur CBOR étiquetée (tag), gardée telle quelle. */
export class Tagged {
  constructor(tag, value) { this.tag = tag; this.value = value; }
}

/**
 * Décode un élément CBOR (RFC 8949). Rend `{ value, end }`. Les dictionnaires
 * sont des `Map`, les chaînes d'octets des `Uint8Array`. Lève une erreur sur
 * une donnée tronquée ou trop profonde.
 */
export function decodeCbor(input, start = 0) {
  const b = asBytes(input);
  let i = start;
  let items = 0;
  const need = (n) => { if (i + n > b.length) throw new RangeError('cbor: truncated'); };
  const readArg = (info) => {
    if (info < 24) return info;
    if (info === 24) { need(1); return b[i++]; }
    if (info === 25) { need(2); const v = u16(b, i); i += 2; return v; }
    if (info === 26) { need(4); const v = u32(b, i); i += 4; return v; }
    if (info === 27) {
      need(8);
      const hi = u32(b, i); const lo = u32(b, i + 4); i += 8;
      return hi * 2 ** 32 + lo;
    }
    if (info === 31) return -1;                 // longueur indéfinie
    throw new RangeError('cbor: bad argument');
  };
  const half = (v) => {
    const exp = (v >> 10) & 0x1f; const mant = v & 0x3ff;
    const sign = v & 0x8000 ? -1 : 1;
    if (exp === 0) return sign * 2 ** -14 * (mant / 1024);
    if (exp === 31) return mant ? NaN : sign * Infinity;
    return sign * 2 ** (exp - 15) * (1 + mant / 1024);
  };
  const item = (depth) => {
    if (depth > MAX_DEPTH) throw new RangeError('cbor: too deep');
    if (++items > MAX_ITEMS) throw new RangeError('cbor: too many items');
    need(1);
    const head = b[i++];
    const major = head >> 5;
    const info = head & 0x1f;
    if (major === 7) {
      if (info === 20) return false;
      if (info === 21) return true;
      if (info === 22 || info === 23) return null;
      if (info === 25) { need(2); const v = half(u16(b, i)); i += 2; return v; }
      if (info === 26) { need(4); const v = new DataView(b.buffer, b.byteOffset + i, 4).getFloat32(0); i += 4; return v; }
      if (info === 27) { need(8); const v = new DataView(b.buffer, b.byteOffset + i, 8).getFloat64(0); i += 8; return v; }
      if (info === 24) { need(1); i++; return null; }
      if (info === 31) throw new RangeError('cbor: stray break');
      return null;
    }
    const arg = readArg(info);
    const indefinite = arg === -1;
    const isBreak = () => { need(1); if (b[i] === 0xff) { i++; return true; } return false; };
    switch (major) {
      case 0: return arg;
      case 1: return -1 - arg;
      case 2:
      case 3: {
        let bytes;
        if (indefinite) {
          const parts = [];
          while (!isBreak()) { const p = item(depth + 1); parts.push(typeof p === 'string' ? new TextEncoder().encode(p) : p); }
          const total = parts.reduce((s, p) => s + p.length, 0);
          bytes = new Uint8Array(total);
          let o = 0;
          for (const p of parts) { bytes.set(p, o); o += p.length; }
        } else {
          need(arg);
          bytes = b.subarray(i, i + arg);
          i += arg;
        }
        return major === 2 ? bytes : utf8(bytes);
      }
      case 4: {
        const out = [];
        if (indefinite) while (!isBreak()) out.push(item(depth + 1));
        else for (let k = 0; k < arg; k++) out.push(item(depth + 1));
        return out;
      }
      case 5: {
        const out = new Map();
        const pair = () => { const k = item(depth + 1); out.set(typeof k === 'object' && k !== null ? String(k) : k, item(depth + 1)); };
        if (indefinite) while (!isBreak()) pair();
        else for (let k = 0; k < arg; k++) pair();
        return out;
      }
      case 6: return new Tagged(arg, item(depth + 1));
      default: throw new RangeError('cbor: bad major type');
    }
  };
  const value = item(0);
  return { value, end: i };
}

/** Décode du CBOR sans lever d'exception : `null` sur une donnée invalide. */
export function tryCbor(input) {
  try { return decodeCbor(input).value; } catch { return null; }
}

const untag = (v) => (v instanceof Tagged ? untag(v.value) : v);
const field = (map, key) => (map instanceof Map ? untag(map.get(key)) : undefined);

/** Parcourt toute une valeur CBOR, en appelant `visit(clé, valeur)` pour chaque entrée de dictionnaire. */
function walk(value, visit, depth = 0) {
  if (depth > MAX_DEPTH) return;
  const v = untag(value);
  if (v instanceof Map) for (const [k, x] of v) { visit(k, untag(x)); walk(x, visit, depth + 1); }
  else if (Array.isArray(v)) for (const x of v) walk(x, visit, depth + 1);
}

/* -------------------------------------------------------------------------- */
/*                                    JUMBF                                   */
/* -------------------------------------------------------------------------- */

/**
 * Lit les boîtes ISO BMFF de `b` entre `start` et `end`. Une superboîte
 * `jumb` est ouverte : sa boîte de description `jumd` donne son libellé.
 * Rend `[{ type, label, start, end, children }]` ; `start`/`end` bornent le
 * contenu, en-tête exclu.
 */
export function readBoxes(input, start = 0, end = null, state = { count: 0 }, depth = 0) {
  const b = asBytes(input);
  const stop = Math.min(b.length, end ?? b.length);
  const out = [];
  let i = start;
  while (i + 8 <= stop && state.count++ < MAX_BOXES && depth <= MAX_DEPTH) {
    let len = u32(b, i);
    const type = ascii(b, i + 4, 4);
    let head = 8;
    if (len === 1) {
      const hi = u32(b, i + 8); const lo = u32(b, i + 12);
      if (hi !== 0) break;
      len = lo; head = 16;
    } else if (len === 0) len = stop - i;
    if (len < head || i + len > stop) break;
    const box = { type, label: '', start: i + head, end: i + len, children: [] };
    if (type === 'jumb') {
      box.children = readBoxes(b, box.start, box.end, state, depth + 1);
      const desc = box.children.find((c) => c.type === 'jumd');
      if (desc) box.label = readDescription(b, desc).label;
    }
    out.push(box);
    i += len;
  }
  return out;
}

/** La description d'une superboîte : type de contenu (UUID) et libellé. */
function readDescription(b, desc) {
  const p = desc.start;
  const toggles = b[p + 16] ?? 0;
  let label = '';
  if (toggles & 0x02) {
    let q = p + 17;
    while (q < desc.end && b[q] !== 0) q++;
    label = clean(utf8(b.subarray(p + 17, q)));
  }
  return { label, toggles };
}

/** Le contenu CBOR (ou JSON) d'une superboîte JUMBF, décodé. */
function boxContent(b, box) {
  const inner = box.children.find((c) => c.type === 'cbor' || c.type === 'json');
  if (!inner) return null;
  const bytes = b.subarray(inner.start, inner.end);
  if (inner.type === 'cbor') return tryCbor(bytes);
  try { return jsonToMap(JSON.parse(utf8(bytes))); } catch { return null; }
}

/** Un JSON en `Map` imbriquées, pour le lire comme le CBOR. */
function jsonToMap(v, depth = 0) {
  if (depth > MAX_DEPTH) return null;
  if (Array.isArray(v)) return v.map((x) => jsonToMap(x, depth + 1));
  if (v && typeof v === 'object') return new Map(Object.entries(v).map(([k, x]) => [k, jsonToMap(x, depth + 1)]));
  return v;
}

/* -------------------------------------------------------------------------- */
/*                         où le manifeste est rangé                          */
/* -------------------------------------------------------------------------- */

/**
 * Le magasin JUMBF d'un fichier, reconstitué. Dans un JPEG, il est découpé en
 * segments APP11 numérotés (`JP`, instance, séquence) dont chacun, après le
 * premier, répète l'en-tête de la boîte : on le retire avant de recoller.
 * Rend `{ bytes, where }`, ou `null` sans magasin.
 */
export function findJumbf(input) {
  const b = asBytes(input);
  const { format, segments } = scanSegments(b);
  if (format === 'jpeg') {
    const byInstance = new Map();
    for (const seg of segments) {
      if (seg.marker !== 0xeb || seg.size < 16 || ascii(b, seg.headerEnd, 2) !== 'JP') continue;
      const instance = u16(b, seg.headerEnd + 2);
      const sequence = u32(b, seg.headerEnd + 4);
      if (!byInstance.has(instance)) byInstance.set(instance, []);
      byInstance.get(instance).push({ sequence, start: seg.headerEnd + 8, end: seg.end });
    }
    for (const parts of byInstance.values()) {
      parts.sort((x, y) => x.sequence - y.sequence);
      const first = parts[0];
      if (ascii(b, first.start + 4, 4) !== 'jumb') continue;
      const headLen = u32(b, first.start) === 1 ? 16 : 8;
      const chunks = parts.map((p, k) => b.subarray(k === 0 ? p.start : Math.min(p.end, p.start + headLen), p.end));
      const total = chunks.reduce((s, c) => s + c.length, 0);
      const bytes = new Uint8Array(total);
      let o = 0;
      for (const c of chunks) { bytes.set(c, o); o += c.length; }
      return { bytes, where: 'APP11' };
    }
    return null;
  }
  if (format === 'png') {
    const seg = segments.find((s) => s.name === 'caBX');
    return seg ? { bytes: b.subarray(seg.headerEnd, seg.headerEnd + seg.size), where: 'caBX' } : null;
  }
  if (format === 'webp') {
    const seg = segments.find((s) => s.name === 'C2PA');
    return seg ? { bytes: b.subarray(seg.headerEnd, seg.end), where: 'C2PA' } : null;
  }
  return null;
}

/** Vrai quand le fichier contient la signature d'un magasin C2PA, même illisible. */
export function hasC2paSignature(input) {
  const b = asBytes(input);
  const limit = Math.min(b.length, 64 * 1024 * 1024);
  for (let i = 0; i + 8 < limit; i++) {
    // « jumb » suivi d'une boîte de description « jumd » : un vrai en-tête de
    // superboîte, pas le mot cité dans un texte (un XMP qui renvoie au manifeste).
    if (b[i] === 0x6a && b[i + 1] === 0x75 && b[i + 2] === 0x6d && b[i + 3] === 0x62
      && ascii(b, i + 8, 4) === 'jumd' && ascii(b, i + 12, 80).includes('c2pa')) return true;
  }
  return false;
}

/* -------------------------------------------------------------------------- */
/*                               le manifeste lu                              */
/* -------------------------------------------------------------------------- */

const textOf = (v) => {
  const x = untag(v);
  if (typeof x === 'string') return clean(x);
  if (x instanceof Map) return clean([field(x, 'name'), field(x, 'version')].filter((s) => typeof s === 'string').join(' '));
  return '';
};

/** Le certificat du signataire, tiré de l'en-tête x5chain (clé 33) de la signature COSE. */
function signerOf(signature) {
  const sign1 = untag(signature);
  if (!Array.isArray(sign1) || sign1.length < 2) return null;
  const headers = [];
  if (sign1[0] instanceof Uint8Array && sign1[0].length) headers.push(tryCbor(sign1[0]));
  headers.push(untag(sign1[1]));
  for (const hd of headers) {
    if (!(hd instanceof Map)) continue;
    let chain = untag(hd.get(33) ?? hd.get('x5chain'));
    if (chain instanceof Uint8Array) chain = [chain];
    if (!Array.isArray(chain) || !(chain[0] instanceof Uint8Array)) continue;
    try {
      const cert = decodeCertificate(chain[0]);
      const org = cert.subject.parts.find((p) => p.oid === '2.5.4.10');
      const issuerOrg = cert.issuer.parts.find((p) => p.oid === '2.5.4.10');
      return {
        name: clean(commonName(cert.subject)),
        organization: clean(org ? org.value : ''),
        issuer: clean(issuerOrg ? issuerOrg.value : commonName(cert.issuer)),
        notAfter: cert.validity.notAfter,
      };
    } catch { /* un certificat illisible ne fait pas tomber la lecture */ }
  }
  return null;
}

/** Une action C2PA, ramenée à ce qui se lit : action, logiciel, type de source. */
function readAction(a) {
  const m = untag(a);
  if (!(m instanceof Map)) return null;
  return {
    action: textOf(field(m, 'action')),
    softwareAgent: textOf(field(m, 'softwareAgent')),
    digitalSourceType: textOf(field(m, 'digitalSourceType')),
    when: textOf(field(m, 'when')),
  };
}

/** Lit un manifeste : sa déclaration, ses assertions, son signataire. */
function readManifest(b, box) {
  const out = {
    label: box.label, generator: '', title: '', format: '',
    assertions: [], actions: [], sourceTypes: [], signer: null, ingredients: 0, strings: [],
  };
  for (const child of box.children) {
    if (child.type !== 'jumb') continue;
    const label = child.label || '';
    if (/^c2pa\.claim/.test(label)) {
      const claim = boxContent(b, child);
      if (claim instanceof Map) {
        const info = untag(claim.get('claim_generator_info'));
        const infos = Array.isArray(info) ? info : info ? [info] : [];
        out.generator = textOf(claim.get('claim_generator')) || infos.map(textOf).filter(Boolean).join(', ');
        out.title = textOf(claim.get('dc:title'));
        out.format = textOf(claim.get('dc:format'));
      }
    } else if (label === 'c2pa.signature') {
      out.signer = signerOf(boxContent(b, child));
    } else if (label === 'c2pa.assertions') {
      for (const a of child.children) {
        if (a.type !== 'jumb' || !a.label) continue;
        out.assertions.push(a.label);
        if (/^c2pa\.ingredient/.test(a.label)) out.ingredients++;
        const content = boxContent(b, a);
        if (/^c2pa\.actions/.test(a.label) && content instanceof Map) {
          const list = untag(content.get('actions'));
          if (Array.isArray(list)) for (const x of list.slice(0, 200)) { const act = readAction(x); if (act) out.actions.push(act); }
        }
        if (content) {
          walk(content, (k, v) => {
            if (k === 'digitalSourceType' && typeof v === 'string') out.sourceTypes.push(clean(v));
            else if (typeof v === 'string' && out.strings.length < 400) out.strings.push(clean(v));
          });
        }
      }
    }
  }
  out.sourceTypes = [...new Set(out.sourceTypes)];
  return out;
}

/**
 * Lit les Content Credentials d'un fichier. Rend `{ present, where, manifests,
 * active }` : `present` vaut vrai dès que la signature d'un magasin est vue,
 * `manifests` liste ce qui a pu être lu, `active` est le dernier (celui qui
 * décrit l'état courant du fichier).
 */
export function readC2pa(input) {
  const b = asBytes(input);
  const store = findJumbf(b);
  if (!store) return { present: hasC2paSignature(b), where: '', manifests: [], active: null, readable: false };
  const boxes = readBoxes(store.bytes);
  const root = boxes.find((x) => x.type === 'jumb' && x.label === 'c2pa') || boxes.find((x) => x.type === 'jumb');
  const manifests = root ? root.children.filter((c) => c.type === 'jumb').map((m) => readManifest(store.bytes, m)) : [];
  return { present: true, where: store.where, manifests, active: manifests[manifests.length - 1] || null, readable: manifests.length > 0 };
}

/* -------------------------------------------------------------------------- */
/*                        ce que les métadonnées déclarent                    */
/* -------------------------------------------------------------------------- */

/** Les types de source IPTC qui disent « fait par un modèle entraîné ». */
export const AI_SOURCE_TYPES = Object.freeze(['trainedAlgorithmicMedia', 'compositeWithTrainedAlgorithmicMedia']);
/** Ceux qui disent « fait par un algorithme », sans modèle entraîné déclaré. */
export const ALGO_SOURCE_TYPES = Object.freeze(['algorithmicMedia', 'compositeSynthetic']);

const sourceKind = (value) => {
  const tail = String(value || '').split(/[/#]/).pop();
  if (AI_SOURCE_TYPES.includes(tail)) return 'ai';
  if (ALGO_SOURCE_TYPES.includes(tail)) return 'algorithmic';
  return tail ? 'other' : '';
};

/** Les générateurs reconnus dans un texte de métadonnées : des noms de
    produits génératifs, jamais un simple nom de fabricant (un Pixel écrit
    « Google » dans `Make`, et Google signe aussi les photos de ses appareils). */
export const GENERATORS = Object.freeze([
  { id: 'google', re: /\b(gemini|imagen|nano[\s-]?banana|synthid|google ai|veo|whisk)\b/i },
  { id: 'openai', re: /\b(openai|dall[\s·.-]?e|chatgpt|gpt-?4o|gpt-?image|sora)\b/i },
  { id: 'adobe', re: /\bfirefly\b/i },
  { id: 'microsoft', re: /\b(bing image creator|microsoft designer|copilot)\b/i },
  { id: 'meta', re: /\b(meta ai|imagine with meta)\b/i },
  { id: 'nvidia', re: /\b(nvidia (edify|picasso|canvas)|edify|gaugan)\b/i },
  { id: 'midjourney', re: /\bmidjourney\b/i },
  { id: 'stability', re: /\b(stable[\s-]?diffusion|stability ai|sdxl|comfyui|automatic1111|invokeai|fooocus)\b/i },
  { id: 'bfl', re: /\b(flux\.1|flux-(dev|pro|schnell)|black forest labs)\b/i },
  { id: 'xai', re: /\b(grok|xai)\b/i },
  { id: 'other-ai', re: /\b(ideogram|leonardo\.ai|runway ?ml|recraft|novelai|krea ai|playground ai)\b/i },
]);

/** Le générateur que nomme un texte, ou `''`. */
export function matchGenerator(text) {
  const s = String(text || '');
  for (const g of GENERATORS) if (g.re.test(s)) return g.id;
  return '';
}

/* Les blocs texte d'un PNG : Stable Diffusion range ses paramètres dans
   `parameters`, ComfyUI son graphe dans `prompt` et `workflow`. */
const PNG_AI_KEYS = new Set(['parameters', 'prompt', 'workflow', 'invokeai_metadata', 'sd-metadata', 'dream']);

/** Les blocs `tEXt` et `iTXt` non compressés d'un PNG : `[{ key, text }]`. */
export function pngText(input) {
  const b = asBytes(input);
  const out = [];
  if (detectFormat(b) !== 'png') return out;
  for (const seg of scanSegments(b).segments) {
    if (seg.name !== 'tEXt' && seg.name !== 'iTXt' && seg.name !== 'zTXt') continue;
    const body = b.subarray(seg.headerEnd, seg.headerEnd + seg.size);
    const nul = body.indexOf(0);
    if (nul <= 0) continue;
    const key = clean(latin1(body.subarray(0, nul)));
    let text = '';
    if (seg.name === 'tEXt') text = latin1(body.subarray(nul + 1));
    else if (seg.name === 'iTXt' && body[nul + 1] === 0) {
      let p = nul + 3;
      for (let k = 0; k < 2; k++) { const z = body.indexOf(0, p); if (z < 0) { p = body.length; break; } p = z + 1; }
      text = utf8(body.subarray(p));
    }
    out.push({ key, text: clean(text), compressed: seg.name === 'zTXt' || (seg.name === 'iTXt' && body[nul + 1] === 1) });
    if (out.length >= 200) break;
  }
  return out;
}

/* Les champs montrés, et parmi eux ceux qui désignent un logiciel ou un
   auteur : seuls ceux-là peuvent nommer un générateur. Une description libre
   qui parle de la constellation des Gémeaux ne déclare rien. */
const META_FIELDS = /(software|creatortool|make|model|artist|creator|credit|description|usercomment|imagedescription|source|comment|title|agent|history)$/i;
const TOOL_FIELDS = /(software|creatortool|artist|creator|credit|source|agent|usercomment|history)$/i;

/**
 * Tout ce que le fichier déclare sur sa provenance : Content Credentials,
 * XMP, EXIF et blocs texte PNG. Rend les indices trouvés, chacun avec sa
 * source et le texte qui le porte, et une conclusion :
 *   - `declared-ai` : un type de source IA ou un générateur IA est déclaré ;
 *   - `c2pa` : des Content Credentials, sans mention d'IA ;
 *   - `c2pa-missing` : le XMP renvoie à un manifeste qui n'est plus là ;
 *   - `none` : rien de déclaré (ce qui ne prouve rien).
 */
export function readProvenance(input) {
  const b = asBytes(input);
  const c2pa = readC2pa(b);
  let meta = { exif: [], xmp: [], iptc: [] };
  try { meta = readMetadata(b); } catch { /* le reste se lit quand même */ }
  const text = pngText(b);
  const clues = [];
  const add = (source, kind, label, value, generator = matchGenerator(value)) => {
    if (clues.length < 60) clues.push({ source, kind, label: clean(label), value: clean(value).slice(0, 300), generator });
  };

  for (const m of c2pa.manifests) {
    if (m.generator) add('c2pa', 'generator', 'claim_generator', m.generator);
    // Le signataire est montré, sans compter : Google, Adobe ou Samsung signent
    // aussi des photos d'appareil et des retouches.
    if (m.signer) add('c2pa', 'signer', 'signer', [m.signer.organization, m.signer.name].filter(Boolean).join(' · '), '');
    for (const a of m.actions) {
      if (a.softwareAgent) add('c2pa', 'agent', a.action || 'action', a.softwareAgent);
      if (a.digitalSourceType) add('c2pa', sourceKind(a.digitalSourceType) === 'ai' ? 'ai-source' : 'source', a.action || 'digitalSourceType', a.digitalSourceType, '');
    }
    for (const st of m.sourceTypes) {
      if (!m.actions.some((a) => a.digitalSourceType === st)) add('c2pa', sourceKind(st) === 'ai' ? 'ai-source' : 'source', 'digitalSourceType', st, '');
    }
    if (m.strings.some((s) => /synthid/i.test(s)) || m.assertions.some((l) => /synthid/i.test(l))) add('c2pa', 'synthid', 'assertion', 'SynthID', 'google');
  }
  for (const e of meta.xmp || []) {
    const local = e.name.split(':').pop();
    if (/^dcterms:provenance$/i.test(e.name) && /jumbf=/i.test(e.text)) {
      if (!c2pa.present) add('xmp', 'c2pa-missing', e.name, e.text, '');
    } else if (/digitalsourcetype/i.test(local)) add('xmp', sourceKind(e.text) === 'ai' ? 'ai-source' : 'source', e.name, e.text, '');
    else if (META_FIELDS.test(local) && e.text) add('xmp', 'field', e.name, e.text, TOOL_FIELDS.test(local) ? matchGenerator(e.text) : '');
  }
  for (const [source, list] of [['exif', meta.exif || []], ['iptc', meta.iptc || []]]) {
    for (const e of list) {
      if (META_FIELDS.test(e.name) && e.text) add(source, 'field', e.name, e.text, TOOL_FIELDS.test(e.name) ? matchGenerator(e.text) : '');
    }
  }
  for (const p of text) {
    if (PNG_AI_KEYS.has(p.key.toLowerCase())) add('png', 'ai-params', p.key, p.text || p.key, matchGenerator(p.text) || 'stability');
    else if (p.text) add('png', 'field', p.key, p.text);
  }

  const named = clues.filter((c) => c.generator);
  const generators = [...new Set(named.map((c) => c.generator))];
  const aiDeclared = named.length > 0
    || clues.some((c) => c.kind === 'ai-source' || c.kind === 'ai-params' || c.kind === 'synthid');
  const verdict = aiDeclared ? 'declared-ai'
    : c2pa.present ? 'c2pa'
      : clues.some((c) => c.kind === 'c2pa-missing') ? 'c2pa-missing' : 'none';
  return { verdict, generators, clues, c2pa };
}
