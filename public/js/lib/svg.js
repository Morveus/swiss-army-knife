/* SVG: optimisation, and packing into a data URI.

   An SVG is not a picture, it is a document that a browser will happily run.
   Everything here is written with that in mind:

   - the source is read by the repository's own XML parser (`lib/xml.js`),
     never by `innerHTML` and never by anything that attaches a node to the
     page. That parser already refuses `DOCTYPE`, entity declarations, and
     documents beyond a bounded size, depth and node count — which is exactly
     the shape of every SVG-borne bomb. It also runs under Node, so the whole
     optimiser is testable without a browser;
   - what an editor emits before the root element (`<!DOCTYPE svg …>` from
     Illustrator and older Inkscape) is stripped in the prologue *before*
     parsing, and only when it carries no internal subset: a `[` in there means
     entity declarations, and that is refused outright, not tidied away;
   - the removal of `script`, of event handlers, of `foreignObject` and of every
     external reference is **not an option**. Those passes always run, and what
     they took out is reported back so the interface can say so.

   The optimiser is pure: a string in, a string and a report out. It never
   touches the DOM, the network, or storage. The preview and the data URI are
   the caller's business; the caller renders them in an `<img>`, a context in
   which no script of the document ever runs. */

import { t } from '../i18n.js';
import { parseXml, serialize, XmlError } from './xml.js';
import { textToB64, enc } from './codec.js';

export const LIMITS = {
  chars: 1_000_000,   // source length, below the XML parser's own 2 Mo
  steps: 2_000_000,   // walk and tokeniser iterations, the last-resort guard
  depth: 256,         // matches the parser's, so the walk can never outrun it
  precision: 8,       // decimals kept at most
};

export class SvgError extends Error {
  constructor(message) { super(message); this.name = 'SvgError'; }
}

/* ------------------------------- prologue ------------------------------- */

/** Removes the BOM, the leading blanks and a doctype without internal subset.
    Only what sits before the first element is looked at; the body is never
    touched, so a `<!DOCTYPE` written inside a CDATA section stays put. */
export function stripProlog(source) {
  let text = String(source ?? '').replace(/^\uFEFF/, '').replace(/^\s+/, '');
  const m = /<[A-Za-z]/.exec(text);
  const cut = m ? m.index : text.length;
  let head = text.slice(0, cut);
  const rest = text.slice(cut);
  let doctype = false;

  const dt = /<!doctype/i.exec(head);
  if (dt) {
    const close = head.indexOf('>', dt.index);
    const inner = head.slice(dt.index, close < 0 ? head.length : close);
    // A `[` opens an internal subset, therefore entity declarations. That is
    // the door every "billion laughs" walks in: it is refused, not cleaned.
    if (close < 0 || inner.includes('[')) throw new SvgError(t('svglib.doctypeSubset'));
    head = head.slice(0, dt.index) + head.slice(close + 1);
    doctype = true;
  }
  if (/<!doctype/i.test(head)) throw new SvgError(t('svglib.doctypeSubset'));
  return { text: (head + rest).replace(/^\s+/, ''), doctype };
}

/* ------------------------------ references ------------------------------ */

// Characters a browser drops before it resolves a URL. Stripping them first is
// what makes `java\tscript:` and a leading newline fail the scheme test below.
const BLANKS = /[\u0000-\u0020\u007f\u00a0\u2028\u2029]/g;
const DATA_IMAGE = /^data:image\/(png|jpe?g|gif|webp|avif|bmp|x-icon);base64,[a-z0-9+/=]*$/;

/** How a reference is to be treated: kept, or cut out.
    Anything not explicitly recognised is `external` — a relative path, an
    absolute URL, `javascript:`, `data:text/html` and `data:image/svg+xml`
    (which would be a document again) all land there. */
export function refKind(value) {
  const v = String(value ?? '').replace(BLANKS, '');
  if (!v) return 'empty';
  if (v.startsWith('#')) return v.length > 1 ? 'local' : 'empty';
  if (DATA_IMAGE.test(v.toLowerCase())) return 'data';
  return 'external';
}

const URL_FN = /url\(\s*(['"]?)([^'")]*)\1\s*\)/gi;

/** True when a value carries a `url()` pointing anywhere but a local id. */
function hasExternalUrl(value) {
  URL_FN.lastIndex = 0;
  let m;
  while ((m = URL_FN.exec(String(value))) !== null) {
    if (refKind(m[2]) !== 'local') return true;
  }
  return false;
}

const DANGEROUS = /(javascript:|vbscript:|data:text\/html|data:image\/svg)/i;
const isDangerous = (value) => DANGEROUS.test(String(value ?? '').replace(BLANKS, ''));

/* --------------------------------- names --------------------------------- */

const local = (name) => {
  const i = String(name).indexOf(':');
  return i < 0 ? String(name) : String(name).slice(i + 1);
};
const prefixOf = (name) => {
  const i = String(name).indexOf(':');
  return i < 0 ? '' : String(name).slice(0, i);
};

// Namespaces no renderer reads: what an editor writes down to find its own
// state again. The `xmlns:` declarations that introduce them go with them.
const EDITOR_NS = new Set([
  'inkscape', 'sodipodi', 'sketch', 'figma', 'krita', 'serif', 'vectornator',
  'adobe', 'illustrator', 'graph', 'ns_extend', 'ns_ai', 'i', 'x',
  'dc', 'cc', 'rdf', 'osb', 'xmp', 'pdf', 'photoshop', 'tiff', 'exif',
]);

const TEXTUAL = new Set(['text', 'tspan', 'textPath', 'tref', 'title', 'desc', 'style', 'altGlyph']);
const REF_ATTRS = new Set(['href', 'src', 'xlink:href', 'xlink:role', 'xlink:arcrole']);
const ANIMATION = new Set(['animate', 'set', 'animateTransform', 'animateMotion']);

/* ----------------------------- default values ----------------------------- */

/* Presentation attributes whose value repeats the property's initial value:
   writing them down changes nothing, so they can go — but only when no
   ancestor already set the same property, since removing the child's value
   would then let the ancestor's through. `overflow` is deliberately absent:
   its initial value is `visible`, but the user agent stylesheet sets `hidden`
   on `svg` and `symbol`, so dropping it would move the clip. */
export const DEFAULT_ATTRS = {
  opacity: '1', 'fill-opacity': '1', 'stroke-opacity': '1', 'stop-opacity': '1',
  'stroke-width': '1', 'stroke-linecap': 'butt', 'stroke-linejoin': 'miter',
  'stroke-miterlimit': '4', 'stroke-dasharray': 'none', 'stroke-dashoffset': '0',
  'fill-rule': 'nonzero', 'clip-rule': 'nonzero',
  'font-style': 'normal', 'font-weight': 'normal', 'font-variant': 'normal',
  'font-stretch': 'normal', 'text-anchor': 'start', 'text-decoration': 'none',
  'letter-spacing': 'normal', 'word-spacing': 'normal',
  visibility: 'visible', display: 'inline',
  'marker-start': 'none', 'marker-mid': 'none', 'marker-end': 'none',
  mask: 'none', 'clip-path': 'none', filter: 'none',
  'color-interpolation': 'sRGB', 'color-interpolation-filters': 'linearRGB',
  'shape-rendering': 'auto', 'image-rendering': 'auto', 'text-rendering': 'auto',
  'color-rendering': 'auto', 'pointer-events': 'visiblePainted',
  'writing-mode': 'horizontal-tb', 'dominant-baseline': 'auto',
  'baseline-shift': 'baseline', 'paint-order': 'normal',
  isolation: 'auto', 'mix-blend-mode': 'normal', 'vector-effect': 'none',
};

/* -------------------------------- numbers -------------------------------- */

/** A number written as short as that precision allows.
    `0.50` becomes `.5`, `-0.500` becomes `-.5`, `12.0` becomes `12`. */
export function shorten(value, precision) {
  const n = Number(value);
  if (!Number.isFinite(n)) return String(value);
  const p = Math.max(0, Math.min(LIMITS.precision, Math.trunc(Number(precision) || 0)));
  const rounded = Number(n.toFixed(p));
  if (rounded === 0) return '0';
  const out = String(rounded);
  if (out.includes('e')) return out;                 // leave exponents alone
  return out.replace(/^(-?)0\./, '$1.');
}

const NUMBER = /[-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?/g;

/** Rounds every number of a value, leaving units and keywords untouched.
    Only ever called on attributes whose grammar is numeric. */
export function roundNumbers(value, precision) {
  return String(value).replace(NUMBER, (m) => shorten(m, precision));
}

// Attributes whose value is a list of lengths or numbers, hence safe to round.
const NUMERIC_ATTRS = new Set([
  'x', 'y', 'width', 'height', 'cx', 'cy', 'r', 'rx', 'ry',
  'x1', 'y1', 'x2', 'y2', 'dx', 'dy', 'fx', 'fy', 'offset',
  'stroke-width', 'stroke-dashoffset', 'stroke-dasharray', 'stroke-miterlimit',
  'font-size', 'letter-spacing', 'word-spacing', 'opacity', 'fill-opacity',
  'stroke-opacity', 'stop-opacity', 'viewBox', 'points', 'transform',
  'gradientTransform', 'patternTransform', 'rotate', 'startOffset',
  'markerWidth', 'markerHeight', 'refX', 'refY', 'pathLength',
]);

/* ------------------------------- path data ------------------------------- */

const ARITY = { m: 2, l: 2, t: 2, h: 1, v: 1, c: 6, s: 4, q: 4, a: 7, z: 0 };
const PATH_NUMBER = /[-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?/y;
const PATH_SEP = /[\s,]*/y;

/** Reads a `d` attribute into `[{cmd, args}]`, or returns null when the
    grammar does not hold. The flags of the arc command are read as a single
    character, which is the only way `a1 1 0 011 1` comes out right.

    The loop is flat and step-bounded; nothing here recurses. */
export function parsePath(d) {
  const text = String(d);
  const out = [];
  let i = 0;
  let steps = 0;
  let cmd = null;

  const skip = () => { PATH_SEP.lastIndex = i; PATH_SEP.exec(text); i = PATH_SEP.lastIndex; };
  const number = () => {
    PATH_NUMBER.lastIndex = i;
    const m = PATH_NUMBER.exec(text);
    if (!m || m.index !== i || m[0] === '' || m[0] === '.' || m[0] === '-' || m[0] === '+') return null;
    i = PATH_NUMBER.lastIndex;
    return m[0];
  };

  skip();
  while (i < text.length) {
    if (++steps > LIMITS.steps) return null;
    const ch = text[i];
    if (/[A-Za-z]/.test(ch)) {
      if (!Object.hasOwn(ARITY, ch.toLowerCase())) return null;
      cmd = ch;
      i++;
      skip();
      if (ARITY[ch.toLowerCase()] === 0) { out.push({ cmd, args: [] }); continue; }
    } else if (cmd === null) {
      return null;
    } else if (cmd === 'M') {
      cmd = 'L';               // an implicit repetition of moveto is a lineto
    } else if (cmd === 'm') {
      cmd = 'l';
    }

    const n = ARITY[cmd.toLowerCase()];
    if (n === 0) { skip(); continue; }
    const args = [];
    for (let k = 0; k < n; k++) {
      if (++steps > LIMITS.steps) return null;
      skip();
      if (cmd.toLowerCase() === 'a' && (k === 3 || k === 4)) {
        if (text[i] !== '0' && text[i] !== '1') return null;
        args.push(text[i]);
        i++;
      } else {
        const v = number();
        if (v === null) return null;
        args.push(v);
      }
    }
    out.push({ cmd, args });
    skip();
  }
  return out.length ? out : null;
}

/** Writes the segments back with the fewest separators the grammar allows. */
export function writePath(segments, precision) {
  let out = '';
  for (const seg of segments) {
    out += seg.cmd;
    let prev = '';
    for (let k = 0; k < seg.args.length; k++) {
      const isFlag = seg.cmd.toLowerCase() === 'a' && (k === 3 || k === 4);
      const v = isFlag ? String(seg.args[k]) : shorten(seg.args[k], precision);
      // A separator is only needed when the two tokens would otherwise merge.
      const glue = prev === '' || v.startsWith('-') || (v.startsWith('.') && prev.includes('.'));
      out += (glue ? '' : ' ') + v;
      prev = v;
    }
  }
  return out;
}

/** Rounds and compacts a `d` attribute; leaves it verbatim when unreadable. */
export function optimizePath(d, precision) {
  const segments = parsePath(d);
  if (!segments) return String(d);
  return writePath(segments, precision);
}

/* ------------------------------- the walk ------------------------------- */

const SVG_NS = 'http://www.w3.org/2000/svg';

const emptyReport = () => ({
  comments: 0, metadata: 0, editorAttrs: 0, defaultAttrs: 0,
  unusedIds: 0, emptyNodes: 0, namespaces: 0, doctype: false,
  scripts: 0, events: 0, foreignObjects: 0, externals: 0,
});

const DEFAULTS = {
  precision: 2,
  minify: true,
  indent: '  ',
  removeComments: true,
  removeMetadata: true,
  removeUnusedIds: true,
  removeDefaultAttrs: true,
  removeDimensions: false,
  removeTitles: false,
};

/** Reads the options, clamping everything that comes from a form or from
    storage. An unknown key is ignored — including `__proto__`, which
    `Object.keys(DEFAULTS)` never asks for — and a precision of `'oops'` is a
    precision of 2. */
export function readOptions(options = {}) {
  const src = (options && typeof options === 'object') ? options : {};
  const out = { ...DEFAULTS };
  for (const key of Object.keys(DEFAULTS)) {
    if (!Object.hasOwn(src, key)) continue;
    const v = src[key];
    if (key === 'precision') {
      const n = Number(v);
      out.precision = Number.isFinite(n)
        ? Math.max(0, Math.min(LIMITS.precision, Math.trunc(n)))
        : DEFAULTS.precision;
    } else if (key === 'indent') {
      out.indent = typeof v === 'string' ? v.slice(0, 8) : DEFAULTS.indent;
    } else {
      out[key] = !!v;
    }
  }
  return out;
}

/** Collects the ids something points at, and the prefixes actually in use. */
function survey(root) {
  const used = new Set();
  const prefixes = new Set();
  let hasStyleElement = false;
  const stack = [root];
  let steps = 0;

  const note = (value) => {
    URL_FN.lastIndex = 0;
    let m;
    while ((m = URL_FN.exec(value)) !== null) {
      if (m[2].startsWith('#')) used.add(m[2].slice(1));
    }
    if (value.startsWith('#')) used.add(value.slice(1));
  };

  while (stack.length) {
    if (++steps > LIMITS.steps) break;
    const node = stack.pop();
    if (node.type === 'element') {
      if (prefixOf(node.name)) prefixes.add(prefixOf(node.name));
      if (local(node.name) === 'style') hasStyleElement = true;
      for (const a of node.attrs) {
        const p = prefixOf(a.name);
        if (p && p !== 'xmlns') prefixes.add(p);
        note(String(a.value));
        // SMIL points at an element by bare name: `begin="go.click"`.
        if (local(a.name) === 'begin' || local(a.name) === 'end') {
          for (const m of String(a.value).matchAll(/([A-Za-z_][\w.:-]*)\./g)) used.add(m[1]);
        }
      }
      for (const c of node.children) stack.push(c);
    } else if (node.type === 'text' || node.type === 'cdata') {
      // A stylesheet selects by id; those ids are used even when nothing else
      // points at them.
      for (const m of String(node.value).matchAll(/#([A-Za-z_][\w-]*)/g)) used.add(m[1]);
    }
  }
  return { used, prefixes, hasStyleElement };
}

/** Strips a stylesheet of everything that would reach outside the document. */
function cleanStyleText(text) {
  let out = String(text);
  let changed = false;
  if (/@import/i.test(out)) { out = out.replace(/@import[^;}]*;?/gi, ''); changed = true; }
  if (/expression\s*\(/i.test(out)) { out = out.replace(/expression\s*\([^)]*\)/gi, ''); changed = true; }
  if (hasExternalUrl(out)) {
    out = out.replace(URL_FN, (m, q, target) => (refKind(target) === 'local' ? m : 'none'));
    changed = true;
  }
  if (isDangerous(out)) { out = ''; changed = true; }
  return { text: out, changed };
}

/** True when an animation would drive a reference or an event handler — the
    one way a `<set>` puts back what the attribute pass has just taken out. */
function animatesUnsafeAttribute(el) {
  const target = el.attrs.find((a) => local(a.name) === 'attributeName');
  if (!target) return false;
  const name = local(String(target.value));
  return /^on[a-z]/i.test(name) || name === 'href' || name === 'src';
}

/**
 * Optimises an SVG document.
 *
 * @returns {{svg:string, before:number, after:number, report:object}}
 */
export function optimizeSvg(source, options = {}) {
  const opt = readOptions(options);
  const raw = String(source ?? '');
  if (!raw.trim()) throw new SvgError(t('svglib.empty'));
  if (raw.length > LIMITS.chars) throw new SvgError(t('svglib.tooLarge', { max: LIMITS.chars }));

  const report = emptyReport();
  const { text, doctype } = stripProlog(raw);
  report.doctype = doctype;

  const doc = parseXml(text);
  if (local(doc.root.name) !== 'svg') throw new SvgError(t('svglib.notSvg', { name: doc.root.name }));

  const { used, hasStyleElement } = survey(doc.root);
  // A stylesheet can set any property on any element: an attribute equal to
  // its initial value is then load-bearing, because removing it would let the
  // rule through. When there is one, that pass simply does not run.
  const mayDropDefaults = opt.removeDefaultAttrs && !hasStyleElement;

  /* Depth-first, with an explicit stack: the nesting lives in `stack`, never
     in the call stack. `inherited` carries the properties an ancestor has
     already set. */
  const stack = [{ node: doc.root, depth: 1, inherited: new Set() }];
  let steps = 0;

  while (stack.length) {
    if (++steps > LIMITS.steps) throw new SvgError(t('svglib.tooComplex'));
    const { node, depth, inherited } = stack.pop();
    if (depth > LIMITS.depth) throw new SvgError(t('svglib.tooDeep', { max: LIMITS.depth }));

    const name = local(node.name);
    const isRoot = node === doc.root;
    const kept = [];

    /* -------------------------- attributes -------------------------- */
    for (const a of node.attrs) {
      const an = local(a.name);
      const ap = prefixOf(a.name);

      // 1. Event handlers. No SVG attribute legitimately starts with "on".
      if (/^on[a-z]/i.test(an)) { report.events++; continue; }

      // 2. Anything naming a script scheme, wherever it hides.
      if (isDangerous(a.value)) { report.externals++; continue; }

      // 3. References: only a local fragment or an embedded raster survives.
      if (REF_ATTRS.has(a.name) || REF_ATTRS.has(an)) {
        const kind = refKind(a.value);
        if (kind !== 'local' && kind !== 'data') { report.externals++; continue; }
      }

      // 4. `url()` pointing anywhere but at an id of this very document.
      if (String(a.value).includes('url(') && a.name !== 'style' && hasExternalUrl(a.value)) {
        report.externals++; continue;
      }

      // 5. Editor bookkeeping.
      if (opt.removeMetadata && ap && ap !== 'xmlns' && ap !== 'xml' && ap !== 'xlink'
          && EDITOR_NS.has(ap)) { report.editorAttrs++; continue; }
      if (opt.removeMetadata && ap === 'xmlns' && EDITOR_NS.has(an)) { report.namespaces++; continue; }

      // 7. Ids nothing points at.
      if (opt.removeUnusedIds && a.name === 'id' && !used.has(a.value)) { report.unusedIds++; continue; }

      // 8. Values that merely repeat the property's initial value.
      if (mayDropDefaults && Object.hasOwn(DEFAULT_ATTRS, a.name)
          && DEFAULT_ATTRS[a.name] === String(a.value).trim() && !inherited.has(a.name)) {
        report.defaultAttrs++; continue;
      }

      // 9. Root-only noise: the version and the profile are read by nobody.
      if (isRoot && (a.name === 'version' || a.name === 'baseProfile')) {
        report.defaultAttrs++; continue;
      }
      if (isRoot && opt.removeDimensions && (a.name === 'width' || a.name === 'height')) {
        report.defaultAttrs++; continue;
      }

      // 10. Empty values carry nothing.
      if (String(a.value) === '' && (a.name === 'style' || a.name === 'class')) {
        report.defaultAttrs++; continue;
      }

      // What is left may be rewritten, never removed.
      let value = String(a.value);
      if (a.name === 'style') {
        const cleaned = cleanStyleText(value);
        if (cleaned.changed) report.externals++;
        value = cleaned.text.replace(/\s+/g, ' ').trim();
        if (!value) { report.defaultAttrs++; continue; }
      } else if (an === 'd' && name === 'path') {
        value = optimizePath(value, opt.precision);
      } else if (NUMERIC_ATTRS.has(a.name)) {
        value = roundNumbers(value, opt.precision).replace(/\s+/g, ' ').trim();
      }
      kept.push({ name: a.name, value });
    }
    node.attrs = kept;

    /* --------------------------- children --------------------------- */
    const children = [];
    for (const c of node.children) {
      if (c.type === 'comment') {
        if (opt.removeComments) { report.comments++; continue; }
        children.push(c);
        continue;
      }
      if (c.type === 'pi') {
        // `<?xml-stylesheet href="…"?>` is an external reference in disguise.
        report.externals++;
        continue;
      }
      if (c.type !== 'element') {
        if (!TEXTUAL.has(name) && !String(c.value).trim()) continue;
        children.push(c);
        continue;
      }

      const cn = local(c.name);
      // The unconditional removals. No option turns these off.
      if (cn === 'script') { report.scripts++; continue; }
      if (cn === 'foreignObject') { report.foreignObjects++; continue; }
      if (cn === 'handler') { report.events++; continue; }
      if (ANIMATION.has(cn) && animatesUnsafeAttribute(c)) { report.events++; continue; }
      if (cn === 'metadata' && opt.removeMetadata) { report.metadata++; continue; }
      if (opt.removeMetadata && prefixOf(c.name) && EDITOR_NS.has(prefixOf(c.name))) {
        report.metadata++; continue;
      }
      if (opt.removeTitles && (cn === 'title' || cn === 'desc')) { report.metadata++; continue; }
      children.push(c);
    }
    node.children = children;
    if (!children.length) node.empty = true;

    // A stylesheet is text, and text can point outside. Clean it in place.
    if (name === 'style') {
      for (const c of node.children) {
        if (c.type !== 'text' && c.type !== 'cdata') continue;
        const cleaned = cleanStyleText(c.value);
        if (cleaned.changed) report.externals++;
        c.value = cleaned.text;
      }
    }

    const childInherited = new Set(inherited);
    for (const a of node.attrs) if (Object.hasOwn(DEFAULT_ATTRS, a.name)) childInherited.add(a.name);
    for (const c of node.children) {
      if (c.type === 'element') stack.push({ node: c, depth: depth + 1, inherited: childInherited });
    }
  }

  // Containers left with nothing inside them draw nothing, and an `image` or
  // a `use` whose reference has just been cut points at nothing at all: both
  // go, deepest first, in a second bounded pass.
  report.emptyNodes = pruneEmpty(doc.root);
  // Only now is it known which prefixes survived: a namespace declared for an
  // attribute the security pass removed is itself dead weight.
  report.namespaces += prunePrefixes(doc.root);

  // Without the namespace, a data URI renders as nothing at all.
  if (!doc.root.attrs.some((a) => a.name === 'xmlns')) {
    doc.root.attrs.unshift({ name: 'xmlns', value: SVG_NS });
  }

  doc.children = [doc.root];
  doc.decl = null;
  const svg = serialize(doc, { indent: opt.indent, minify: opt.minify, declaration: false });

  return { svg, before: enc.encode(raw).length, after: enc.encode(svg).length, report };
}

const CONTAINERS = new Set(['g', 'defs', 'symbol', 'switch', 'marker', 'mask', 'clipPath', 'pattern']);

/** Drops empty containers bottom-up, over a list built by a bounded
    traversal: nothing here recurses either. */
function pruneEmpty(root) {
  const order = [];
  const stack = [{ node: root, parent: null }];
  let steps = 0;
  while (stack.length) {
    if (++steps > LIMITS.steps) break;
    const item = stack.pop();
    order.push(item);
    for (const c of item.node.children) {
      if (c.type === 'element') stack.push({ node: c, parent: item.node });
    }
  }
  let removed = 0;
  for (let k = order.length - 1; k >= 0; k--) {
    const { node, parent } = order[k];
    if (!parent) continue;
    const nm = local(node.name);
    const dangling = (nm === 'image' || nm === 'use')
      && !node.attrs.some((a) => local(a.name) === 'href' || local(a.name) === 'src');
    if (!dangling) {
      if (!CONTAINERS.has(nm)) continue;
      if (node.children.length) continue;
    }
    parent.children = parent.children.filter((c) => c !== node);
    if (!parent.children.length) parent.empty = true;
    removed++;
  }
  return removed;
}

/** Drops `xmlns:` declarations for prefixes the final tree no longer uses. */
function prunePrefixes(root) {
  const live = new Set();
  const nodes = [];
  const stack = [root];
  let steps = 0;
  while (stack.length) {
    if (++steps > LIMITS.steps) return 0;
    const node = stack.pop();
    if (node.type !== 'element') continue;
    nodes.push(node);
    if (prefixOf(node.name)) live.add(prefixOf(node.name));
    for (const a of node.attrs) {
      const p = prefixOf(a.name);
      if (p && p !== 'xmlns') live.add(p);
    }
    for (const c of node.children) stack.push(c);
  }
  let removed = 0;
  for (const node of nodes) {
    const kept = node.attrs.filter((a) => {
      if (prefixOf(a.name) !== 'xmlns') return true;
      if (live.has(local(a.name))) return true;
      removed++;
      return false;
    });
    node.attrs = kept;
  }
  return removed;
}

/* -------------------------------- data URI -------------------------------- */

// Left literal: everything a URL accepts unescaped that neither CSS `url()`
// nor an HTML attribute can misread. Double quotes are turned into single ones
// beforehand, so `'` stays literal and the URI can be wrapped in `"`.
const KEEP = /[A-Za-z0-9\-_.!~*'();:@=+$,/]/;

const percent = (ch) => [...enc.encode(ch)]
  .map((b) => `%${b.toString(16).toUpperCase().padStart(2, '0')}`).join('');

/** The document, packed for `url()` — percent-encoded, which for markup comes
    out markedly shorter than Base64 since most of an SVG is already URL-safe. */
export function toDataUri(svg, options = {}) {
  const { base64 = false } = (options && typeof options === 'object') ? options : {};
  const body = String(svg ?? '');
  if (base64) return `data:image/svg+xml;base64,${textToB64(body)}`;
  const compact = body.replace(/[\r\n\t]+/g, ' ').replace(/ {2,}/g, ' ').replace(/"/g, "'").trim();
  let out = '';
  for (const ch of compact) out += KEEP.test(ch) ? ch : percent(ch);
  return `data:image/svg+xml,${out}`;
}

/** The line to paste into a stylesheet. */
export const toCssUrl = (svg, options) => `url("${toDataUri(svg, options)}")`;

/** Everything the interface displays, in one call. */
export function analyse(source, options = {}) {
  const result = optimizeSvg(source, options);
  const uri = toDataUri(result.svg);
  const b64 = toDataUri(result.svg, { base64: true });
  return {
    ...result,
    dataUri: uri,
    dataUriBytes: uri.length,
    base64Uri: b64,
    base64Bytes: b64.length,
    saved: result.before - result.after,
    ratio: result.before ? (result.before - result.after) / result.before : 0,
  };
}

export { XmlError };
