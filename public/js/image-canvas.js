/* From a picture file to upright pixels on a canvas, and back to bytes.

   Shared by the tools that re-encode a photo (« Images & métadonnées »,
   « Photo pour mail »). The byte-level work stays in `lib/image-meta.js`,
   pure and tested; what lives here needs a DOM: decoding, finding out whether
   the browser already applies the EXIF orientation, drawing, resampling. */

import {
  orientationTransform, orientedSize, resampleSteps, withOrientation,
} from './lib/image-meta.js';

/* An <img> reports the intrinsic size without us having to decode into a
   canvas first — which is what lets a bomb be refused before it costs
   anything. The size it reports is the one the browser will hand to the
   canvas, orientation already applied or not: that is exactly the size the
   resize arithmetic has to work from. */
export const intrinsicSize = (url) => new Promise((resolve, reject) => {
  const img = new Image();
  img.decoding = 'async';
  img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight });
  img.onerror = () => reject(new Error('decode'));
  img.src = url;
});

const measure = async (blob) => {
  if (typeof createImageBitmap === 'function') {
    const bitmap = await createImageBitmap(blob);
    const size = { width: bitmap.width, height: bitmap.height };
    if (bitmap.close) bitmap.close();
    return size;
  }
  const url = URL.createObjectURL(blob);
  try { return await intrinsicSize(url); } finally { URL.revokeObjectURL(url); }
};

/* Current browsers apply the EXIF orientation themselves, and ignore
   `imageOrientation: 'none'` — so applying our own transform on top would
   rotate the picture twice. There is no flag that answers the question, so
   we ask it: a 2×1 JPEG tagged "rotate 90°" comes back 1×2 when the
   browser rotates, 2×1 when it does not. Asked once, then remembered. */
let bakesOrientation = null;
export async function browserBakesOrientation() {
  if (bakesOrientation !== null) return bakesOrientation;
  bakesOrientation = false;
  try {
    const probe = document.createElement('canvas');
    probe.width = 2;
    probe.height = 1;
    probe.getContext('2d').fillRect(0, 0, 2, 1);
    const flat = await new Promise((resolve) => probe.toBlob(resolve, 'image/jpeg', 0.5));
    if (!flat) return bakesOrientation;
    const tagged = withOrientation(new Uint8Array(await flat.arrayBuffer()), 6);
    const size = await measure(new Blob([tagged], { type: 'image/jpeg' }));
    bakesOrientation = size.height > size.width;
  } catch { /* the conservative answer is already in place */ }
  return bakesOrientation;
}

/** Decodes a file, through `createImageBitmap` when it can, an <img> otherwise. */
export async function decodeImage(file, url) {
  if (typeof createImageBitmap === 'function') {
    try { return await createImageBitmap(file); } catch { /* fall through */ }
  }
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('decode'));
    img.src = url;
  });
}

/** The source drawn upright, at its own size. */
export function orientedCanvas(source, orientation) {
  const srcW = source.naturalWidth || source.width;
  const srcH = source.naturalHeight || source.height;
  const base = orientedSize(orientation, srcW, srcH);
  const canvas = document.createElement('canvas');
  canvas.width = base.width;
  canvas.height = base.height;
  const g = canvas.getContext('2d');
  if (!g) throw new Error('no-2d');
  const m = orientationTransform(orientation, srcW, srcH);
  g.setTransform(m.a, m.b, m.c, m.d, m.e, m.f);
  g.drawImage(source, 0, 0);
  g.setTransform(1, 0, 0, 1, 0, 0);
  return canvas;
}

/** An upright canvas brought down to `target`, by halves: a single big downscale aliases badly. */
export function resampleCanvas(canvas, target) {
  let current = canvas;
  for (const step of resampleSteps(current.width, current.height, target.width, target.height)) {
    if (step.width === current.width && step.height === current.height) continue;
    const next = document.createElement('canvas');
    next.width = step.width;
    next.height = step.height;
    const ng = next.getContext('2d');
    if (!ng) throw new Error('no-2d');
    ng.imageSmoothingEnabled = true;
    ng.imageSmoothingQuality = 'high';
    ng.drawImage(current, 0, 0, step.width, step.height);
    current = next;
  }
  return current;
}

/** Decoded source → upright → resized. */
export const drawPipeline = (source, orientation, target) => resampleCanvas(orientedCanvas(source, orientation), target);

/** `canvas.toBlob` as a promise that rejects instead of resolving to null. */
export const canvasToBlob = (canvas, mime, quality) => new Promise((resolve, reject) => {
  canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('encode'))), mime, quality);
});

/** Lets the browser paint between two heavy steps: a batch must not freeze the tab. */
export const breathe = () => new Promise((resolve) => requestAnimationFrame(() => resolve()));
