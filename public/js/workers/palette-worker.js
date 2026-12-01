/* Quantises an image's pixels off the main thread.

   The main thread decodes the image and hands over an already sub-sampled
   buffer (at most `LIMITS.maxPixels` pixels, see `lib/palette.js`); the median
   cut itself walks that buffer and a 32 768-bucket histogram, which is long
   enough to be felt on a slow machine and has no business freezing the tab.

   The buffer is transferred, not copied: the interface gives up its copy at
   the same moment. Nothing is kept between two messages — the worker holds no
   trace of the image once the answer is posted. */

import { quantize } from '../lib/palette.js';

self.onmessage = (e) => {
  const msg = e.data || {};
  const id = msg.id;
  try {
    const pixels = new Uint8ClampedArray(msg.buffer);
    const { colors, pixels: counted, distinct } = quantize(pixels, msg.count);
    self.postMessage({ kind: 'done', id, colors, pixels: counted, distinct });
  } catch (err) {
    // `code` is the translation key; the message is only there for a console.
    self.postMessage({ kind: 'error', id, code: err?.code || 'failed' });
  }
};
