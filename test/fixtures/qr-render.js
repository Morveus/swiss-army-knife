/* Rendu d'un QR code en pixels, pour les tests du lecteur.

   Le dépôt sait déjà générer un QR code : c'est ce générateur qui sert de
   référence au décodeur, plutôt qu'une poignée d'images figées. On encode un
   texte, on le peint en RGBA comme le ferait un canvas, et on demande au
   lecteur de retrouver le texte. Toute la chaîne est ainsi éprouvée sur des
   milliers de contenus possibles, et pas sur trois captures d'écran. */

import qrcode from '../../public/vendor/qrcode.js';

qrcode.stringToBytes = qrcode.stringToBytesFuncs['UTF-8'];

/** La matrice de modules d'un contenu : `1` pour un module sombre. */
export function buildMatrix(text, { ec = 'M', version = 0 } = {}) {
  const qr = qrcode(version, ec);
  qr.addData(text);
  qr.make();
  const size = qr.getModuleCount();
  const data = new Uint8Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) data[y * size + x] = qr.isDark(y, x) ? 1 : 0;
  }
  return { width: size, height: size, data };
}

/**
 * Peint une matrice de modules en RGBA, avec zone de silence et facteur
 * d'échelle. `rotate` (0, 90, 180, 270) tourne l'image d'un quart de tour :
 * un QR photographié de travers reste un QR.
 */
export function renderImage(matrix, { scale = 4, quiet = 4, rotate = 0, dark = 0, light = 255 } = {}) {
  const side = (matrix.width + quiet * 2) * scale;
  const px = new Uint8ClampedArray(side * side * 4);
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) {
      const mx = Math.floor(x / scale) - quiet;
      const my = Math.floor(y / scale) - quiet;
      const on = mx >= 0 && my >= 0 && mx < matrix.width && my < matrix.height
        && matrix.data[my * matrix.width + mx];
      const v = on ? dark : light;
      const p = (y * side + x) * 4;
      px[p] = px[p + 1] = px[p + 2] = v;
      px[p + 3] = 255;
    }
  }
  const image = { data: px, width: side, height: side };
  return rotate ? rotateImage(image, rotate) : image;
}

/** Rotation d'un quart de tour, sans interpolation. */
export function rotateImage({ data, width, height }, degrees) {
  const turns = ((degrees / 90) % 4 + 4) % 4;
  if (turns === 0) return { data, width, height };
  const w = turns % 2 ? height : width;
  const h = turns % 2 ? width : height;
  const out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [nx, ny] = turns === 1 ? [height - 1 - y, x]
        : turns === 2 ? [width - 1 - x, height - 1 - y]
          : [y, width - 1 - x];
      const from = (y * width + x) * 4, to = (ny * w + nx) * 4;
      out[to] = data[from]; out[to + 1] = data[from + 1];
      out[to + 2] = data[from + 2]; out[to + 3] = data[from + 3];
    }
  }
  return { data: out, width: w, height: h };
}

/** Raccourci : un contenu, une image prête à décoder. */
export const renderText = (text, options = {}) =>
  renderImage(buildMatrix(text, options), options);
