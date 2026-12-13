import { intrinsicSize, decodeImage, canvasToBlob } from './image-canvas.js';
import { detectFormat } from './lib/image-meta.js';
import { LIMIT } from './lib/conversation.js';

const FORMATS = ['png', 'jpeg', 'webp'];
export const IMAGE_ACCEPT = FORMATS.map((format) => `image/${format}`).join(',');

export async function embedImage(file, avatar = false) {
  if (file.size > 20_000_000) throw new Error('image-size');
  const format = detectFormat(new Uint8Array(await file.slice(0, 16).arrayBuffer()));
  if (!FORMATS.includes(format)) throw new Error('image-format');

  const url = URL.createObjectURL(file);
  let img;
  const canvas = document.createElement('canvas');
  try {
    const { width, height } = await intrinsicSize(url);
    if (!width || !height || width * height > 36_000_000 || Math.max(width, height) > 10_000) {
      throw new Error('image-dimensions');
    }
    img = await decodeImage(file, url);
    const decodedWidth = img.naturalWidth || img.width;
    const decodedHeight = img.naturalHeight || img.height;
    const factor = Math.min(1, (avatar ? 320 : LIMIT.imageEdge) / Math.max(decodedWidth, decodedHeight));
    canvas.width = Math.max(1, Math.round(decodedWidth * factor));
    canvas.height = Math.max(1, Math.round(decodedHeight * factor));
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    let data = canvas.toDataURL('image/webp', 0.83);
    // Browsers without WebP encoding return PNG. Keep the same size ceiling there.
    if (data.length > LIMIT.imageLength) data = canvas.toDataURL('image/jpeg', 0.80);
    if (data.length > LIMIT.imageLength) throw new Error('image-encoding-size');
    return { data, width: canvas.width, height: canvas.height };
  } finally {
    URL.revokeObjectURL(url);
    img?.close?.();
    canvas.width = 0;
  }
}

function inspectEmbedded({ data, width, height }) {
  // Check the header against the declared type before handing bytes to an image decoder.
  const comma = data.indexOf(',');
  const type = data.slice(11, comma - 7);
  const bytes = Uint8Array.from(atob(data.slice(comma + 1, comma + 25)), (char) => char.charCodeAt(0));
  if (detectFormat(bytes) !== type) return Promise.reject(new Error('image-format'));
  return intrinsicSize(data).then((size) => {
    if (size.width !== width || size.height !== height) throw new Error('image-dimensions');
  });
}

export async function verifyScenarioImages(state) {
  for (const { image } of [...state.people, ...state.entries]) {
    if (image) await inspectEmbedded(image);
  }
}

/** Share decoded pixels between preview and output, releasing unused images. */
export function screenImages(onReady) {
  const sources = new Map();
  function load(data) {
    if (sources.has(data)) return sources.get(data);
    const img = new Image();
    const item = { img: null };
    item.ready = new Promise((resolve) => {
      img.onload = () => { item.img = img; onReady(); resolve(img); };
      img.onerror = () => resolve(null);
      img.src = data;
    });
    sources.set(data, item);
    return item;
  }
  return {
    get: (data) => load(data).img,
    retain(state) {
      const current = new Set([...state.people, ...state.entries].map(({ image }) => image?.data));
      for (const key of sources.keys()) if (!current.has(key)) sources.delete(key);
    },
    async output(canvas, scene, draw) {
      const decoded = new Map();
      for (const { image } of [...scene.state.people, ...scene.state.entries]) {
        if (image && !decoded.has(image.data)) {
          const img = await load(image.data).ready;
          if (!img) throw new Error('image-decode');
          decoded.set(image.data, img);
        }
      }
      draw((data) => decoded.get(data));
      try { return await canvasToBlob(canvas, 'image/png'); }
      finally { canvas.width = 0; }
    },
    clear: () => sources.clear(),
  };
}
