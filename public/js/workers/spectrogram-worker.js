/* Analyse audio hors du fil principal, pour l'outil Spectrogramme.

   L'interface décode le fichier, puis transfère une copie de chaque canal :
   le worker les garde pour la durée de la séance, de sorte qu'un changement
   de taille de FFT ou de canal relance le calcul sans redécoder ni recopier
   le fichier. Un nouveau fichier, ou la sortie de l'outil, termine le worker :
   ses canaux ne survivent pas à la séance. L'analyse, elle, est gardée par
   l'interface dans IndexedDB.

   Messages reçus :
     { kind: 'load', id, buffers: ArrayBuffer[], sampleRate, opts }
     { kind: 'run', id, opts }
   Messages émis :
     { kind: 'progress', id, phase, ratio }
     { kind: 'done', id, result }
     { kind: 'error', id, code } */

import { analyse } from '../lib/spectrogram.js';

let channels = null;
let sampleRate = 0;

function run(id, opts) {
  if (!channels) { self.postMessage({ kind: 'error', id, code: 'noData' }); return; }
  let last = 0;
  const progress = (phase, ratio) => {
    const now = Date.now();
    if (now - last < 120 && ratio < 1) return;
    last = now;
    self.postMessage({ kind: 'progress', id, phase, ratio });
  };
  const result = analyse(channels, sampleRate, opts || {}, progress);
  const { spec, levels } = result;
  const transfer = [spec.db.buffer, spec.avgDb.buffer, levels.peak.buffer, levels.rms.buffer];
  delete spec.avgPower;
  self.postMessage({ kind: 'done', id, result }, transfer);
}

self.onmessage = (e) => {
  const msg = e.data || {};
  try {
    if (msg.kind === 'load') {
      channels = (msg.buffers || []).map((b) => new Float32Array(b));
      sampleRate = Number(msg.sampleRate) || 0;
      if (!channels.length || !(sampleRate > 0)) { channels = null; throw Object.assign(new Error('bad input'), { code: 'noData' }); }
    }
    run(msg.id, msg.opts);
  } catch (err) {
    self.postMessage({ kind: 'error', id: msg.id, code: err?.code || 'failed' });
  }
};
