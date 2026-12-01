/* Decodes a QR code off the main thread.

   A frame from the camera arrives ten times a second and a photograph from a
   phone can be forty megapixels: doing this on the main thread would drop the
   interface on the floor. Here, a slow or hostile image costs a worker that
   the tool can simply kill.

   The worker imports nothing but the decoder and its tables, and speaks only
   through `postMessage` — no network, no DOM, no storage. */

import { decodeImage } from '../lib/qr-decode.js';

self.onmessage = (e) => {
  const { id, image } = e.data || {};
  let result;
  try {
    result = decodeImage(image);
  } catch {
    // A decoder that throws is a decoder bug; the tab still gets an answer.
    result = { ok: false, code: 'corrupt' };
  }
  // The raw bytes stay here: the interface shows text, and its length is all
  // it needs of them.
  const { bytes, ...rest } = result;
  self.postMessage({ id, result: { ...rest, byteLength: bytes ? bytes.length : 0 } });
};
