import { floodFill } from '../lib/paintbrush.js';

self.onmessage = ({ data: { buffer, width, height, x, y, color } }) => {
  const pixels = { data: new Uint8ClampedArray(buffer), width, height };
  const changed = floodFill(pixels, x, y, color);
  self.postMessage({ buffer: pixels.data.buffer, changed }, [pixels.data.buffer]);
};
