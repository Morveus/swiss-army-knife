/* Flou hors du fil principal, pour l'outil Flou sélectif.

   L'interface envoie des pixels RGBA déjà réduits (le flou est calculé sur
   une copie réduite puis agrandi) et reçoit les pixels floutés, tampons
   transférés dans les deux sens : rien n'est copié deux fois.

   Messages reçus :
     { kind: 'image', id, width, height, sigma, buffer }  flou de l'image
     { kind: 'mask', id, width, height, sigma, buffer }   contour doux du masque
   Messages émis :
     { kind, id, width, height, buffer }
     { kind: 'error', id } */

import { blurRGBA, featherMask } from '../lib/selective-blur.js';

self.onmessage = (e) => {
  const { kind, id, width, height, sigma, buffer } = e.data || {};
  try {
    const pixels = new Uint8ClampedArray(buffer);
    if (pixels.length !== width * height * 4) throw new Error('size');
    const out = kind === 'mask' ? featherMask(pixels, width, height, sigma) : blurRGBA(pixels, width, height, sigma);
    self.postMessage({ kind, id, width, height, buffer: out.buffer }, [out.buffer]);
  } catch {
    self.postMessage({ kind: 'error', id });
  }
};
