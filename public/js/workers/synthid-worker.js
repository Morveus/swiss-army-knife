/* Analyse hors du fil principal, pour le détecteur SynthID heuristique.

   L'interface ramène l'image à 512 × 512 dans un canvas et transfère ses
   pixels, avec une copie des octets du fichier pour la lecture des
   métadonnées. Trois FFT 2D et les médianes d'anneaux prennent quelques
   centaines de millisecondes : ici, elles ne figent pas l'écran.

   Message reçu :
     { kind: 'analyse', id, rgba: ArrayBuffer, size, bytes: ArrayBuffer }
   Messages émis :
     { kind: 'progress', id, phase, ratio }
     { kind: 'done', id, spectral, provenance }
     { kind: 'error', id, code } */

import { analyse } from '../lib/synthid.js';
import { readProvenance } from '../lib/c2pa.js';

self.onmessage = (e) => {
  const msg = e.data || {};
  if (msg.kind !== 'analyse') return;
  try {
    const rgba = new Uint8ClampedArray(msg.rgba);
    let provenance = null;
    try { provenance = readProvenance(new Uint8Array(msg.bytes || 0)); } catch { provenance = null; }
    self.postMessage({ kind: 'progress', id: msg.id, phase: 'meta', ratio: 0.05 });
    const spectral = analyse(rgba, msg.size, (phase, ratio) => self.postMessage({ kind: 'progress', id: msg.id, phase, ratio }));
    const { maps } = spectral;
    self.postMessage({ kind: 'done', id: msg.id, spectral, provenance },
      [maps.spectrum.buffer, maps.residual.buffer, maps.suspect.buffer]);
  } catch (err) {
    self.postMessage({ kind: 'error', id: msg.id, code: err?.code || 'failed' });
  }
};
