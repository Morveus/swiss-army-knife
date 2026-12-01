/* Signer un PDF : la géométrie, le lissage et les opérateurs de chemin.

   Tout ce qui décide où une signature atterrit est ici, hors du DOM et hors
   des bibliothèques vendorisées, donc testable sous Node. Trois décisions
   tiennent ce fichier :

   - **Une seule arithmétique pour l'écran et pour l'export.** Un trait est
     lissé une fois, dans le cadre propre à la signature, et le résultat est
     une liste de commandes de chemin (`m`, `l`, `c`). L'aperçu SVG et
     l'export PDF appliquent à cette même liste deux transformations affines
     différentes. Le lissage commute avec une transformation affine — les
     points de contrôle d'une courbe de Catmull-Rom sont des combinaisons
     affines des points d'origine — donc la courbe posée sur la page est
     exactement celle qui a été montrée, au pixel près, et non une seconde
     approximation.

   - **Rien n'est rasterisé.** La sortie est une liste d'opérateurs de chemin
     PDF, tracés par le lecteur à sa propre résolution. Aucune image n'est
     ajoutée au document, et le contenu d'origine n'est pas retouché : les
     opérateurs sont ajoutés au flux de contenu de la page.

   - **L'espace de la page n'est pas l'espace de l'écran.** La boîte réellement
     affichée est la CropBox intersectée avec la MediaBox, son origine n'est
     pas forcément (0, 0), l'axe des ordonnées est inversé, et `/Rotate` fait
     tourner le tout. `viewport()` reconstruit la transformation que pdf.js
     utilise pour rendre la page ; son inverse est ce qui ramène un point de
     l'écran dans l'espace utilisateur du PDF.

   Rien ici n'est une signature électronique : aucun certificat, aucune
   empreinte, aucune valeur juridique. C'est un tracé posé sur une page, et
   l'interface le dit. */

export class SignError extends Error {
  constructor(code, params = null) {
    super(code);
    this.name = 'SignError';
    this.code = code;
    this.params = params;
  }
}

const fail = (code, params) => { throw new SignError(code, params); };

/** Bornes explicites : l'entrée est un fichier déposé, donc hostile. */
export const LIMITS = Object.freeze({
  /** 40 Mio : au-delà, l'onglet n'a pas à porter le document en mémoire, en
      double (pdf.js pour l'affichage, pdf-lib pour l'écriture). */
  fileBytes: 40 * 1024 * 1024,
  /** Nombre de pages rendues. Un document plus long s'ouvre quand même : les
      pages au-delà ne sont simplement pas affichées, et l'outil le dit. */
  pages: 300,
  /** Signatures conservées dans le set. */
  signatures: 12,
  /** Traits d'une signature, et points d'un trait. */
  strokes: 400,
  points: 4000,
  /** Points conservés au total pour une signature, avant simplification. */
  totalPoints: 20000,
  /** Poses sur une même page. */
  poses: 50,
  /** Longueur d'un nom de signature. */
  nameChars: 40,
  /** Largeur d'une pose, en points PDF. */
  minWidth: 8,
  maxWidth: 4000,
  /** Épaisseur d'un trait, en points PDF, au moment du dessin. */
  minPen: 0.4,
  maxPen: 24,
});

/** Les épaisseurs proposées, en points PDF. */
export const PEN_WIDTHS = Object.freeze([1, 1.8, 2.8, 4.5]);

/** Les encres proposées. Du bleu foncé plutôt que du noir : c'est ce qui
    distingue une signature du texte imprimé sur une page en noir. */
export const INKS = Object.freeze(['#1b3a8c', '#111111', '#0f5c2e', '#8c1b1b']);

const FINITE = (v) => typeof v === 'number' && Number.isFinite(v);
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f\u00ad\u200b-\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/g;
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** Arrondi à six décimales : un PDF n'a pas besoin de plus, et les flottants
    longs gonflent le flux de contenu sans rien ajouter. */
export const round6 = (v) => Math.round(v * 1e6) / 1e6;

/* ------------------------------ Le fichier ------------------------------ */

const ascii = (bytes, from, to) => {
  let out = '';
  for (let i = from; i < to && i < bytes.length; i++) out += String.fromCharCode(bytes[i]);
  return out;
};

/**
 * Premier regard sur le fichier déposé, avant de le confier à quoi que ce
 * soit. Refuse ce qui n'est pas un PDF, ce qui est trop gros et ce qui est
 * visiblement tronqué, avec un code que l'interface traduit.
 * @param {Uint8Array} bytes
 * @returns {{ version: string, bytes: number }}
 */
export function checkPdf(bytes, { maxBytes = LIMITS.fileBytes } = {}) {
  if (!(bytes instanceof Uint8Array)) fail('unreadable');
  if (bytes.length === 0) fail('empty');
  if (bytes.length > maxBytes) fail('tooLarge', { max: maxBytes });

  /* La norme veut `%PDF-` en tête ; les lecteurs tolèrent un décalage, et les
     fichiers réels en ont. On cherche donc dans le premier kibioctet, pas à
     l'octet zéro. */
  const head = ascii(bytes, 0, Math.min(bytes.length, 1024));
  const m = /%PDF-(\d\.\d)/.exec(head);
  if (!m) fail('notPdf');

  /* Un PDF se lit par la fin : sans `startxref` ni `%%EOF` dans la queue, il
     n'y a pas de table des objets à suivre. Le dire tout de suite vaut mieux
     qu'une exception venue du fond d'une bibliothèque. */
  const tail = ascii(bytes, Math.max(0, bytes.length - 4096), bytes.length);
  if (!tail.includes('startxref') && !tail.includes('%%EOF')) fail('truncated');

  return { version: m[1], bytes: bytes.length };
}

/* ------------------------- L'espace de la page ------------------------- */

/** Une boîte `[x1, y1, x2, y2]` remise dans l'ordre croissant, ou `null`. */
export function normalizeBox(box) {
  if (!Array.isArray(box) || box.length !== 4 || !box.every(FINITE)) return null;
  const x1 = Math.min(box[0], box[2]);
  const x2 = Math.max(box[0], box[2]);
  const y1 = Math.min(box[1], box[3]);
  const y2 = Math.max(box[1], box[3]);
  if (!(x2 - x1 > 0) || !(y2 - y1 > 0)) return null;
  return [x1, y1, x2, y2];
}

/**
 * La boîte réellement affichée : la CropBox intersectée avec la MediaBox,
 * comme le fait pdf.js. Une CropBox absurde — absente, dégénérée, disjointe —
 * est ignorée au profit de la MediaBox plutôt que de rendre une page vide.
 * @param {number[]} mediaBox
 * @param {number[]|null} cropBox
 * @returns {number[]} `[x1, y1, x2, y2]`
 */
export function pageBox(mediaBox, cropBox = null) {
  const media = normalizeBox(mediaBox);
  if (!media) fail('badPage');
  const crop = normalizeBox(cropBox);
  if (!crop) return media;
  /* L'intersection se juge avant toute remise en ordre : deux boîtes
     disjointes donnent un rectangle « à l'envers », que remettre dans l'ordre
     transformerait en une boîte plausible posée là où il n'y a rien. */
  const x1 = Math.max(media[0], crop[0]);
  const y1 = Math.max(media[1], crop[1]);
  const x2 = Math.min(media[2], crop[2]);
  const y2 = Math.min(media[3], crop[3]);
  if (!(x2 - x1 >= 1) || !(y2 - y1 >= 1)) return media;
  return [x1, y1, x2, y2];
}

/** Un angle `/Rotate` ramené à 0, 90, 180 ou 270. Le reste vaut 0 : la norme
    n'admet que des multiples de 90, et un lecteur ignore le reste. */
export function normalizeRotation(angle) {
  const n = Math.round(Number(angle));
  if (!Number.isFinite(n)) return 0;
  const p = ((n % 360) + 360) % 360;
  return p % 90 === 0 ? p : 0;
}

/**
 * La transformation qui envoie l'espace utilisateur du PDF sur les pixels de
 * la page affichée (origine en haut à gauche, ordonnées vers le bas). C'est la
 * `PageViewport` de pdf.js, reconstruite ici pour que l'export ne dépende pas
 * d'un objet de rendu : au moment d'écrire, il n'y a plus de canevas, il n'y a
 * que les boîtes lues dans le document.
 *
 * @param {{ box: number[], rotate?: number, scale?: number }} spec
 * @returns {{ width: number, height: number, rotation: number, scale: number,
 *             transform: number[], box: number[] }}
 */
export function viewport({ box, rotate = 0, scale = 1 }) {
  const view = normalizeBox(box);
  if (!view) fail('badPage');
  if (!FINITE(scale) || scale <= 0) fail('badScale');
  const rotation = normalizeRotation(rotate);

  const centerX = (view[2] + view[0]) / 2;
  const centerY = (view[3] + view[1]) / 2;

  /* Les quatre rotations, en matrices. Le cas 0 porte déjà le renversement de
     l'axe des ordonnées (d = -1) : l'écran compte vers le bas, le PDF vers le
     haut. */
  let a, b, c, d;
  if (rotation === 90) { a = 0; b = 1; c = 1; d = 0; }
  else if (rotation === 180) { a = -1; b = 0; c = 0; d = 1; }
  else if (rotation === 270) { a = 0; b = -1; c = -1; d = 0; }
  else { a = 1; b = 0; c = 0; d = -1; }

  let offsetX, offsetY, width, height;
  if (a === 0) {
    // Quart de tour : les dimensions de la page affichée sont échangées.
    offsetX = Math.abs(centerY - view[1]) * scale;
    offsetY = Math.abs(centerX - view[0]) * scale;
    width = (view[3] - view[1]) * scale;
    height = (view[2] - view[0]) * scale;
  } else {
    offsetX = Math.abs(centerX - view[0]) * scale;
    offsetY = Math.abs(centerY - view[1]) * scale;
    width = (view[2] - view[0]) * scale;
    height = (view[3] - view[1]) * scale;
  }

  const transform = [
    a * scale, b * scale, c * scale, d * scale,
    offsetX - a * scale * centerX - c * scale * centerY,
    offsetY - b * scale * centerX - d * scale * centerY,
  ];
  return { width, height, rotation, scale, transform, box: view };
}

/** @param {number[]} t `[a, b, c, d, e, f]` */
export function applyTransform(t, x, y) {
  return { x: t[0] * x + t[2] * y + t[4], y: t[1] * x + t[3] * y + t[5] };
}

/** L'inverse de {@link applyTransform} : de l'écran vers l'espace du PDF. */
export function applyInverseTransform(t, x, y) {
  const det = t[0] * t[3] - t[1] * t[2];
  if (!FINITE(det) || det === 0) fail('badPage');
  const dx = x - t[4];
  const dy = y - t[5];
  return { x: (dx * t[3] - dy * t[2]) / det, y: (dy * t[0] - dx * t[1]) / det };
}

/* ------------------------------ Le lissage ------------------------------ */

/** Un point lisible, ou `null`. */
const point = (p) => (p && FINITE(p.x) && FINITE(p.y) ? { x: p.x, y: p.y } : null);

/**
 * Retire les points trop proches les uns des autres. Un pointeur rend
 * jusqu'à quelques centaines d'échantillons par seconde, dont la plupart ne
 * disent rien du geste : les garder alourdit le chemin et fait trembler la
 * courbe. Le dernier point est toujours conservé, sans quoi le trait
 * s'arrêterait avant le doigt.
 */
export function thin(points, minDistance = 0.8) {
  const src = [];
  for (const p of Array.isArray(points) ? points : []) {
    const q = point(p);
    if (q) src.push(q);
    if (src.length >= LIMITS.points) break;
  }
  if (src.length < 3 || !(minDistance > 0)) return src;
  const out = [src[0]];
  for (let i = 1; i < src.length - 1; i++) {
    const last = out[out.length - 1];
    if (Math.hypot(src[i].x - last.x, src[i].y - last.y) >= minDistance) out.push(src[i]);
  }
  out.push(src[src.length - 1]);
  return out;
}

/** Distance d'un point au segment [a, b]. */
function distanceToSegment(p, a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return Math.hypot(p.x - a.x, p.y - a.y);
  let u = ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2;
  u = Math.max(0, Math.min(1, u));
  return Math.hypot(p.x - (a.x + u * dx), p.y - (a.y + u * dy));
}

/**
 * Simplification de Ramer-Douglas-Peucker, avec une pile explicite plutôt
 * qu'une récursion : un trait de plusieurs milliers de points ne doit pas
 * pouvoir remplir la pile d'appels. Chaque tour retire un intervalle de la
 * pile et n'en rempile que des intervalles strictement plus courts, donc la
 * boucle termine.
 */
export function simplify(points, tolerance = 0.4) {
  const src = Array.isArray(points) ? points.map(point).filter(Boolean) : [];
  if (src.length < 3 || !(tolerance > 0)) return src;

  const keep = new Uint8Array(src.length);
  keep[0] = 1;
  keep[src.length - 1] = 1;
  const stack = [[0, src.length - 1]];
  while (stack.length) {
    const [from, to] = stack.pop();
    if (to - from < 2) continue;
    let worst = 0;
    let at = -1;
    for (let i = from + 1; i < to; i++) {
      const d = distanceToSegment(src[i], src[from], src[to]);
      if (d > worst) { worst = d; at = i; }
    }
    if (at === -1 || worst <= tolerance) continue;
    keep[at] = 1;
    stack.push([from, at], [at, to]);
  }
  return src.filter((_, i) => keep[i]);
}

/**
 * Un trait, en commandes de chemin. Le lissage est une spline de Catmull-Rom
 * convertie en courbes de Bézier cubiques : elle passe par tous les points
 * retenus, ce qu'une Bézier ajustée aux points de contrôle ne fait pas, et un
 * geste tremblé ne devient donc pas un geste faux.
 *
 * `tension` à 0 rend une polyligne : c'est le cas de référence des tests.
 *
 * @param {{x: number, y: number}[]} points
 * @returns {Array<Array<string|number>>} `['m', x, y]`, `['l', x, y]`,
 *   `['c', x1, y1, x2, y2, x, y]`
 */
export function strokeCommands(points, { tension = 0.5, tolerance = 0.4, minDistance = 0.8 } = {}) {
  const pts = simplify(thin(points, minDistance), tolerance);
  if (pts.length === 0) return [];
  /* Un point isolé est une intention : un point d'appui, la barre d'un t. Un
     segment de longueur nulle avec un bout arrondi le rend comme un rond,
     dans le navigateur comme dans un lecteur de PDF. */
  if (pts.length === 1) return [['m', pts[0].x, pts[0].y], ['l', pts[0].x, pts[0].y]];

  const out = [['m', pts[0].x, pts[0].y]];
  if (!(tension > 0)) {
    for (let i = 1; i < pts.length; i++) out.push(['l', pts[i].x, pts[i].y]);
    return out;
  }
  const k = tension / 3;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i - 1] || pts[i];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[i + 2] || pts[i + 1];
    out.push(['c',
      p1.x + (p2.x - p0.x) * k, p1.y + (p2.y - p0.y) * k,
      p2.x - (p3.x - p1.x) * k, p2.y - (p3.y - p1.y) * k,
      p2.x, p2.y]);
  }
  return out;
}

/** Le nombre d'arguments de chaque commande de chemin. */
const COMMAND_ARITY = Object.freeze(Object.assign(Object.create(null), { m: 2, l: 2, c: 6 }));

/**
 * Applique une fonction à tous les points d'une liste de commandes. Chaque
 * commande ne porte que des couples `(x, y)` : le passage d'un espace à
 * l'autre est donc le même code pour un déplacement, un segment et une
 * courbe, points de contrôle compris.
 */
export function mapCommands(commands, fn) {
  const out = [];
  for (const cmd of Array.isArray(commands) ? commands : []) {
    // Le nombre d'arguments est celui de l'opérateur, pas « un nombre pair » :
    // un `c` à deux arguments n'est pas une courbe amputée, c'est une donnée
    // dont on ne sait rien, et la laisser passer produirait un chemin faux.
    if (!Array.isArray(cmd) || cmd.length - 1 !== COMMAND_ARITY[cmd[0]]) continue;
    const next = [cmd[0]];
    for (let i = 1; i < cmd.length; i += 2) {
      const p = fn(cmd[i], cmd[i + 1]);
      next.push(p.x, p.y);
    }
    out.push(next);
  }
  return out;
}

/** Le `d` d'un `path` SVG. */
export function svgPathData(commands, decimals = 2) {
  const n = (v) => {
    const r = Number(v.toFixed(decimals));
    return Object.is(r, -0) ? 0 : r;
  };
  const out = [];
  for (const [op, ...args] of commands) {
    out.push(op.toUpperCase() + args.map(n).join(' '));
  }
  return out.join(' ');
}

/* ------------------------ La signature et ses poses ------------------------ */

/**
 * Rapporte une esquisse dessinée dans un espace quelconque à son propre
 * cadre : l'abscisse dans `[0, 1]`, l'ordonnée dans `[0, 1 / ratio]`, et
 * l'épaisseur en fraction de la largeur. L'échelle est la même sur les deux
 * axes — une signature ne se déforme pas — et le cadre est gonflé d'une
 * demi-épaisseur de chaque côté, sans quoi le trait serait coupé au bord.
 *
 * @param {Array<Array<{x: number, y: number}>>} strokes
 * @param {number} lineWidth épaisseur dans l'espace de départ.
 * @returns {{ strokes: Array<Array<{x: number, y: number}>>, ratio: number, width: number }}
 */
export function normalizeSketch(strokes, lineWidth) {
  const pen = Math.max(LIMITS.minPen, Math.min(LIMITS.maxPen, Number(lineWidth) || LIMITS.minPen));
  const src = [];
  for (const stroke of Array.isArray(strokes) ? strokes : []) {
    const pts = (Array.isArray(stroke) ? stroke : []).map(point).filter(Boolean);
    if (pts.length) src.push(pts);
    if (src.length >= LIMITS.strokes) break;
  }
  if (!src.length) fail('emptySketch');

  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const stroke of src) {
    for (const p of stroke) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
  }
  const pad = pen / 2;
  minX -= pad; minY -= pad; maxX += pad; maxY += pad;
  const boxWidth = maxX - minX;
  const boxHeight = maxY - minY;
  if (!(boxWidth > 0) || !(boxHeight > 0)) fail('emptySketch');

  const k = 1 / boxWidth;
  return {
    strokes: src.map((stroke) => stroke.map((p) => ({
      x: round6((p.x - minX) * k),
      y: round6((p.y - minY) * k),
    }))),
    ratio: round6(boxWidth / boxHeight),
    width: round6(pen * k),
  };
}

/** La hauteur d'une pose découle de sa largeur : les proportions sont gardées. */
export const poseHeight = (pose) => pose.w / Math.max(pose.ratio, 1e-6);

/** Le rectangle d'une pose, dans les points de la page affichée. */
export const poseRect = (pose) => ({ x: pose.x, y: pose.y, w: pose.w, h: poseHeight(pose) });

/** La fonction qui envoie le cadre d'une signature sur la page affichée. */
export const placeFn = (pose) => (x, y) => ({ x: pose.x + x * pose.w, y: pose.y + y * pose.w });

/**
 * Les commandes d'une pose, dans les points de la page affichée. Le lissage
 * se fait dans le cadre de la signature, puis le résultat est déplacé : c'est
 * ce qui garantit que l'aperçu et l'export tracent la même courbe.
 */
export function poseCommands(pose, options = {}) {
  const place = placeFn(pose);
  const out = [];
  for (const stroke of pose.strokes) {
    const cmds = strokeCommands(stroke, { tolerance: 0, minDistance: 0, ...options });
    if (cmds.length) out.push(mapCommands(cmds, place));
  }
  return out;
}

/** L'épaisseur d'une pose, dans les points de la page affichée. */
export const poseLineWidth = (pose) => Math.max(0.2, pose.width * pose.w);

/* ------------------------- Les opérateurs PDF ------------------------- */

/**
 * Une couleur `#rgb` ou `#rrggbb`, en octets. Un analyseur maison plutôt que
 * celui de `lib/color.js` : ce dernier passe par le moteur du navigateur, et
 * ce fichier doit rester lisible sous Node.
 */
export function parseInk(value) {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(value ?? '').trim());
  if (!m) return null;
  const hex = m[1].length === 3 ? m[1].split('').map((c) => c + c).join('') : m[1];
  return {
    r: parseInt(hex.slice(0, 2), 16),
    g: parseInt(hex.slice(2, 4), 16),
    b: parseInt(hex.slice(4, 6), 16),
  };
}

/** Une couleur `#rrggbb` en composantes PDF, dans `[0, 1]`. */
export function inkComponents(value) {
  const c = parseInk(value) || { r: 0, g: 0, b: 0 };
  return { r: round6(c.r / 255), g: round6(c.g / 255), b: round6(c.b / 255) };
}

/**
 * Les opérateurs de chemin d'une pose, dans l'espace utilisateur de la page.
 *
 * Un tableau de tuples `[nom, ...arguments]`, où le nom est l'opérateur PDF
 * lui-même : `q`/`Q` pour l'état graphique, `w` l'épaisseur, `J`/`j` les bouts
 * et les coins arrondis, `RG` la couleur de tracé, `m`/`l`/`c` le chemin et
 * `S` le tracé. Aucun `Do`, aucun `BI` : il n'y a pas d'image là-dedans, et
 * c'est le point.
 *
 * @param {object} pose
 * @param {number[]} transform la transformation de {@link viewport}.
 * @returns {Array<Array<string|number>>}
 */
export function poseOperators(pose, transform, options = {}) {
  const toPdf = (x, y) => {
    const p = applyInverseTransform(transform, x, y);
    return { x: round6(p.x), y: round6(p.y) };
  };
  const paths = poseCommands(pose, options).map((cmds) => mapCommands(cmds, toPdf));
  if (!paths.length) return [];

  const ink = inkComponents(pose.color);
  const ops = [
    ['q'],
    ['w', round6(poseLineWidth(pose))],
    ['J', 1],
    ['j', 1],
    ['RG', ink.r, ink.g, ink.b],
  ];
  for (const cmds of paths) for (const cmd of cmds) ops.push(cmd);
  ops.push(['S'], ['Q']);
  return ops;
}

/** Les opérateurs, écrits comme un lecteur de PDF les lit. Sert aux tests et
    à la vérification du flux produit. */
export const operatorsToText = (ops) =>
  ops.map(([op, ...args]) => (args.length ? `${args.map(String).join(' ')} ${op}` : op)).join('\n');

/* --------------------------- Déplacer, redimensionner --------------------------- */

/** Une pose ramenée dans la page : elle peut toucher les bords, pas sortir. */
export function clampPose(pose, page) {
  const h = poseHeight(pose);
  const w = Math.max(LIMITS.minWidth, Math.min(pose.w, page.width, LIMITS.maxWidth));
  const height = (w / pose.w) * h;
  return {
    ...pose,
    w: round6(w),
    x: round6(Math.max(0, Math.min(pose.x, page.width - w))),
    y: round6(Math.max(0, Math.min(pose.y, page.height - height))),
  };
}

/** Les quatre poignées de redimensionnement. */
export const HANDLES = Object.freeze(['nw', 'ne', 'se', 'sw']);

/**
 * Redimensionne une pose en gardant ses proportions et son coin opposé. Le
 * coin opposé est le point fixe : une contrainte qui le déplacerait donnerait
 * une poignée qui fuit sous le curseur.
 */
export function resizePose(pose, handle, point_, page) {
  if (!HANDLES.includes(handle)) return pose;
  const rect = poseRect(pose);
  const east = handle === 'ne' || handle === 'se';
  const south = handle === 'se' || handle === 'sw';
  const anchorX = east ? rect.x : rect.x + rect.w;
  const anchorY = south ? rect.y : rect.y + rect.h;

  /* La largeur demandée par le pointeur, puis rabotée par tout ce qui la
     borne : les minima, la largeur de page restante et la hauteur restante,
     puisque la hauteur suit la largeur. */
  let w = east ? point_.x - anchorX : anchorX - point_.x;
  w = Math.max(LIMITS.minWidth, Math.min(w, LIMITS.maxWidth));
  w = Math.min(w, east ? page.width - anchorX : anchorX);
  const maxH = south ? page.height - anchorY : anchorY;
  w = Math.min(w, maxH * pose.ratio);
  w = Math.max(LIMITS.minWidth, w);
  const h = w / pose.ratio;

  return {
    ...pose,
    w: round6(w),
    x: round6(east ? anchorX : anchorX - w),
    y: round6(south ? anchorY : anchorY - h),
  };
}

/** La poignée sous le pointeur, `'inside'`, ou `null`. */
export function hitPose(pose, point_, slack = 10) {
  const rect = poseRect(pose);
  for (const handle of HANDLES) {
    const hx = handle === 'ne' || handle === 'se' ? rect.x + rect.w : rect.x;
    const hy = handle === 'se' || handle === 'sw' ? rect.y + rect.h : rect.y;
    if (Math.abs(point_.x - hx) <= slack && Math.abs(point_.y - hy) <= slack) return handle;
  }
  const inside = point_.x >= rect.x - slack / 2 && point_.x <= rect.x + rect.w + slack / 2
    && point_.y >= rect.y - slack / 2 && point_.y <= rect.y + rect.h + slack / 2;
  return inside ? 'inside' : null;
}

/**
 * La pose la plus haute dans la pile sous le pointeur. Les poses sont
 * parcourues à l'envers : la dernière posée est celle qu'on attrape.
 */
export function pickPose(poses, point_, slack = 10) {
  for (let i = poses.length - 1; i >= 0; i--) {
    const hit = hitPose(poses[i], point_, slack);
    if (hit) return { index: i, hit };
  }
  return null;
}

/**
 * Une pose neuve, centrée sur le point tapé, à une largeur qui vaut une part
 * de la page. Elle est ensuite ramenée dans la page : taper près d'un bord
 * pose la signature contre le bord, il ne la fait pas dépasser.
 */
export function makePose(signature, point_, page, { share = 0.28 } = {}) {
  const w = Math.max(LIMITS.minWidth, Math.min(page.width * share, LIMITS.maxWidth));
  const pose = {
    id: newId(),
    signatureId: signature.id,
    name: signature.name,
    strokes: signature.strokes,
    ratio: signature.ratio,
    width: signature.width,
    color: signature.color,
    w,
    x: point_.x - w / 2,
    y: point_.y - w / (2 * signature.ratio),
  };
  return clampPose(pose, page);
}

/* ---------------------------- Le set conservé ---------------------------- */

/** Un identifiant maison : neuf octets de hasard, en hexadécimal. */
export function newId() {
  const bytes = new Uint8Array(9);
  globalThis.crypto?.getRandomValues?.(bytes);
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function cleanName(value, fallback = 'Signature') {
  const text = String(value ?? '')
    .replace(CONTROL_CHARS, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, LIMITS.nameChars);
  return text || fallback;
}

const cleanId = (value) => (
  typeof value === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(value) && !UNSAFE_KEYS.has(value)
    ? value : ''
);

/**
 * Une entrée du set, reconstruite champ par champ sur un objet sans
 * prototype, ou `null`. Le `localStorage` est le seul endroit où ce qui a été
 * déposé une fois revient la fois suivante : rien de ce qu'il porte ne
 * survit, sauf ce qui est nommé ici.
 */
export function normalizeSignature(entry) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
  const strokes = [];
  let total = 0;
  for (const stroke of Array.isArray(entry.strokes) ? entry.strokes : []) {
    const pts = [];
    for (const p of Array.isArray(stroke) ? stroke : []) {
      const q = point(p);
      if (!q) continue;
      pts.push({ x: round6(q.x), y: round6(q.y) });
      if (pts.length >= LIMITS.points) break;
    }
    if (pts.length) { strokes.push(pts); total += pts.length; }
    if (strokes.length >= LIMITS.strokes || total >= LIMITS.totalPoints) break;
  }
  if (!strokes.length) return null;

  const ratio = Number(entry.ratio);
  const width = Number(entry.width);
  if (!FINITE(ratio) || ratio <= 0 || ratio > 1000) return null;
  if (!FINITE(width) || width <= 0 || width > 1) return null;

  const out = Object.create(null);
  out.id = cleanId(entry.id) || newId();
  out.name = cleanName(entry.name);
  out.strokes = strokes;
  out.ratio = round6(ratio);
  out.width = round6(width);
  out.color = parseInk(entry.color) ? String(entry.color).trim().toLowerCase() : INKS[0];
  return out;
}

/** Le set entier, relu. Les entrées illisibles disparaissent sans bruit. */
export function normalizeSet(list) {
  const out = [];
  const seen = new Set();
  for (const raw of Array.isArray(list) ? list : []) {
    const entry = normalizeSignature(raw);
    if (!entry || seen.has(entry.id)) continue;
    seen.add(entry.id);
    out.push(entry);
    if (out.length >= LIMITS.signatures) break;
  }
  return out;
}

/* ------------------------------- La sortie ------------------------------- */

/** `contrat.pdf` devient `contrat-signé.pdf`. */
export function signedName(name) {
  const base = String(name ?? '')
    .replace(CONTROL_CHARS, '')
    .replace(/[\\/:*?"<>|]/g, '')
    .replace(/\.pdf$/i, '')
    .trim()
    .slice(0, 80)
    .trim();
  return `${base || 'document'}-signé.pdf`;
}
