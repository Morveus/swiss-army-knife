/* Spectrogramme d'un fichier audio : dépose un fichier, lis ses fréquences.

   La figure reprend l'analyse faite à la main avec numpy et matplotlib :
   spectrogramme (STFT Hann 2 048 points, pas de 10 ms, palette magma, lignes
   repères en kHz), niveau crête et RMS par fenêtre de 100 ms, spectre moyen
   hors silences, et en titre la sonie intégrée, la plage de sonie et la crête
   vraie. Les coupures franches d'un encodeur (passe-bas MP3, AAC, Opus) sont
   repérées et tracées.

   Tout se passe dans le navigateur : le fichier est décodé par la Web Audio
   API à sa fréquence d'échantillonnage native (lue dans l'en-tête), le calcul
   tourne dans un worker, et la figure s'exporte en PNG. Rien ne part sur le
   réseau.

   La dernière analyse est gardée dans l'IndexedDB du navigateur
   (`blob-store.js`), avec le fichier d'origine : en revenant sur l'outil, on
   retrouve la figure et les mesures sans recalculer, et l'écoute redécode le
   fichier au premier clic. Un nouveau fichier remplace l'analyse gardée, le
   bouton « Oublier l'analyse » l'efface. */

import { h, field, segmented, bytes as fmtBytes, download, toast } from '../ui.js';
import { workbench, wbGroup } from '../workbench.js';
import { store } from '../store.js';
import { blobGet, blobSet, blobDelete } from '../blob-store.js';
import { t, locale } from '../i18n.js';
import { scriptURL } from '../trusted.js';
import {
  LIMITS, sniffSampleRate, renderImage, autoRange, parseMarkers, niceTicks, logTicks,
  freqToUnit, unitToFreq, nearestNote, MAGMA, SAVED_VERSION, savedAnalysis,
} from '../lib/spectrogram.js';

const SAVED = 'tool.spectrogram';

const EXPORT_W = 2400, EXPORT_H = 2080;
const LIGHT = {
  bg: '#ffffff', fg: '#111111', dim: '#333333', grid: 'rgba(0,0,0,0.10)', axis: '#111111',
  peak: '#1f77b4', rms: '#ff7f0e', avg: '#1f77b4', cut: '#0891b2', mark: '#c2410c',
};

export default {
  id: 'spectrogram',
  mount(root) {
    const { s } = store('tool.spectrogram', {
      fftSize: 2048, channel: 'mix', scale: 'linear', dbMin: -100, dbMax: -10, markers: '16, 20',
    });

    /* ------------------------------- état -------------------------------- */
    let file = null;            // métadonnées du fichier courant
    let buffer = null;          // AudioBuffer gardé pour l'écoute (fichiers courts)
    let original = null;        // le fichier lui-même, gardé avec l'analyse
    let generation = 0;         // change à chaque fichier : invalide ce qui arrive en retard
    let reviving = null;        // décodage du fichier gardé, après un retour sur l'outil
    let result = null;          // dernier résultat du worker
    let worker = null, job = 0;
    let imageCache = null;      // { key, canvas }
    let layout = null;          // rectangles des panneaux à l'écran
    let audio = null, source = null, playAt = 0, playFrom = 0, raf = 0;

    /* -------------------------------- DOM -------------------------------- */
    const drop = h('div.wb-empty', { role: 'button', tabindex: '0' },
      h('span.wb-empty-icon', { icon: 'activity' }),
      h('strong', { text: t('sg.dropTitle') }),
      h('span.wb-empty-hint', { text: t('sg.dropHint') }));
    const fileInput = h('input', { type: 'file', accept: 'audio/*,video/mp4,video/webm,.opus,.m4a,.flac,.mka,.mkv,.aiff,.aif', style: { display: 'none' } });

    const status = h('div.row', { style: { flexWrap: 'wrap' } });
    const bar = h('progress', { max: '1', value: '0', style: { flex: '1 1 120px', display: 'none' } });
    const info = h('div.row', { style: { flexWrap: 'wrap' } });
    const canvas = h('canvas', {
      style: { width: '100%', display: 'block', borderRadius: 'var(--r-md)', border: '1px solid var(--border-soft)', touchAction: 'pan-y' },
      'aria-label': t('sg.canvasLabel'),
    });
    const readout = h('div', { style: { minHeight: '20px', fontSize: '13px', fontFamily: 'var(--font-mono)', color: 'var(--fg-muted)' } });
    const measures = h('div.stack.tight');
    const view = h('div.stack', { style: { display: 'none' } });
    // Sans analyse, la zone de dépôt occupe la zone de travail ; avec, la figure.
    const showView = (on) => { view.style.display = on ? '' : 'none'; drop.style.display = on ? 'none' : ''; };

    const say = (text, kind = '') => status.replaceChildren(h('span.chip', { class: kind, text }));

    /* ------------------------------ réglages ----------------------------- */
    const fftSelect = h('select', {}, ...LIMITS.fftSizes.map((n) => h('option', { value: String(n), text: t('sg.fftOption', { n: fmt(n, 0) }), selected: n === s.fftSize })));
    fftSelect.addEventListener('change', () => { s.fftSize = Number(fftSelect.value); recompute(); });

    const channelSelect = h('select', {},
      ...['mix', 'left', 'right'].map((v) => h('option', { value: v, text: t(`sg.channel.${v}`), selected: v === s.channel })));
    channelSelect.addEventListener('change', () => { s.channel = channelSelect.value; recompute(); });

    const scaleSeg = segmented([
      { value: 'linear', label: t('sg.scale.linear') },
      { value: 'log', label: t('sg.scale.log') },
    ], s.scale, (v) => { s.scale = v; redraw(); });

    const dbMinInput = h('input', { type: 'number', step: '5', value: String(s.dbMin), style: { width: '6em' } });
    const dbMaxInput = h('input', { type: 'number', step: '5', value: String(s.dbMax), style: { width: '6em' } });
    const readRange = () => {
      const a = Number(dbMinInput.value), b = Number(dbMaxInput.value);
      if (Number.isFinite(a) && Number.isFinite(b) && b > a) { s.dbMin = a; s.dbMax = b; redraw(); }
    };
    dbMinInput.addEventListener('change', readRange);
    dbMaxInput.addEventListener('change', readRange);
    const autoBtn = h('button.btn.sm', {
      type: 'button', icon: 'wand',
      onclick: () => {
        if (!result) return;
        const r = autoRange(result.spec.db);
        dbMinInput.value = String(r.min); dbMaxInput.value = String(r.max); readRange();
      },
    }, t('sg.autoRange'));
    const resetBtn = h('button.btn.sm', {
      type: 'button', icon: 'refresh',
      onclick: () => { dbMinInput.value = '-100'; dbMaxInput.value = '-10'; readRange(); },
    }, t('sg.resetRange'));

    const markersInput = h('input', { type: 'text', value: s.markers, spellcheck: 'false', inputmode: 'decimal' });
    markersInput.addEventListener('input', () => { s.markers = markersInput.value; redraw(); });

    const playBtn = h('button.btn.sm', { type: 'button', icon: 'play', onclick: () => play() }, t('sg.play'));
    const stopBtn = h('button.btn.sm', { type: 'button', icon: 'stop', onclick: () => stop() }, t('sg.stop'));
    const pngBtn = h('button.btn.primary', { type: 'button', icon: 'download', onclick: () => exportPng() }, t('sg.exportPng'));
    const jsonBtn = h('button.btn.sm', { type: 'button', icon: 'download', onclick: () => exportJson() }, t('sg.exportJson'));
    const forgetBtn = h('button.btn.sm', { type: 'button', icon: 'trash', onclick: () => forget() }, t('sg.forget'));
    const playNote = h('span', { style: { fontSize: '12px', color: 'var(--fg-dim)' } });

    /* ------------------------------ formats ------------------------------ */
    function fmt(v, d = 1) {
      if (!Number.isFinite(v)) return t('sg.na');
      return v.toLocaleString(locale(), { minimumFractionDigits: d, maximumFractionDigits: d }).replace(/^-/, '−');
    }
    const fmtKHz = (hz) => `${fmt(hz / 1000, hz >= 10000 ? 1 : 2)} kHz`;
    const fmtTime = (sec, total) => {
      if (total < 120) return fmt(sec, sec % 1 ? 1 : 0);
      const m = Math.floor(sec / 60), ss = Math.round(sec % 60);
      return `${m}:${String(ss).padStart(2, '0')}`;
    };
    const noteName = (hz) => {
      const n = nearestNote(hz);
      if (!n) return '';
      const names = t('sg.notes');
      return `${names[n.pitch]}${n.octave} ${n.cents >= 0 ? '+' : '−'}${Math.abs(n.cents)} c`;
    };

    /* ------------------------------ décodage ----------------------------- */
    /** Décode `blob` à sa fréquence native si l'en-tête la donne. Lève si ce n'est pas de l'audio. */
    async function decode(blob) {
      const data = await blob.arrayBuffer();
      const head = new Uint8Array(data, 0, Math.min(data.byteLength, 1 << 20));
      const tail = data.byteLength > 1 << 20 ? new Uint8Array(data, Math.max(0, data.byteLength - (1 << 20))) : null;
      const sniff = sniffSampleRate(head, tail);
      const Off = window.OfflineAudioContext || window.webkitOfflineAudioContext;
      if (!Off) throw new Error('no api');
      const native = sniff && sniff.sampleRate >= 8000 && sniff.sampleRate <= 384000 ? sniff.sampleRate : null;
      try {
        return { decoded: await new Off(1, 1, native || 48000).decodeAudioData(data.slice(0)), sniff, resampled: !native };
      } catch (err) {
        if (!native) throw err;
        return { decoded: await new Off(1, 1, 48000).decodeAudioData(data.slice(0)), sniff, resampled: true };
      }
    }

    /** Une copie de chaque canal, à transférer au worker. */
    const channelBuffers = (decoded) => {
      const buffers = [];
      for (let c = 0; c < decoded.numberOfChannels; c++) buffers.push(decoded.getChannelData(c).slice().buffer);
      return buffers;
    };

    // L'écoute garde le tampon décodé ; au-delà de ~11 minutes en stéréo on
    // le rend, pour ne pas tenir deux copies d'un long fichier en mémoire.
    function keepForPlayback(decoded) {
      buffer = decoded.length * decoded.numberOfChannels <= 2 ** 26 ? decoded : null;
      playBtn.disabled = !buffer; stopBtn.disabled = !buffer;
      playNote.textContent = buffer ? '' : t('sg.noPlayback');
    }

    /** Remet l'outil à vide : plus de fichier, plus d'analyse affichée. */
    function clear() {
      generation++;
      stop(); kill(); reviving = null;
      file = null; result = null; buffer = null; original = null; imageCache = null;
      showView(false);
    }

    async function load(f) {
      if (!f) return;
      // Un nouveau fichier remplace l'analyse gardée, même s'il ne se décode pas.
      clear(); blobDelete(SAVED);
      const mine = generation;
      if (f.size > LIMITS.maxBytes) { say(t('sg.tooBig', { size: fmtBytes(f.size), max: fmtBytes(LIMITS.maxBytes) }), 'danger'); return; }
      say(t('sg.decoding'));
      let decoded, sniff, resampled;
      try {
        ({ decoded, sniff, resampled } = await decode(f));
      } catch {
        if (mine === generation) say(t('sg.notAudio'), 'danger');
        return;
      }
      if (mine !== generation) return;
      if (decoded.length * decoded.numberOfChannels > LIMITS.maxSamples) {
        say(t('sg.tooLong', { min: fmt((LIMITS.maxSamples / decoded.numberOfChannels / decoded.sampleRate) / 60, 0) }), 'danger');
        return;
      }
      file = {
        name: f.name || 'audio', size: f.size, format: sniff?.format || '', resampled,
        sampleRate: decoded.sampleRate, channels: decoded.numberOfChannels, duration: decoded.duration,
        bitrate: decoded.duration > 0 ? (f.size * 8) / decoded.duration : 0,
      };
      original = f;
      const buffers = channelBuffers(decoded);
      keepForPlayback(decoded);
      channelSelect.disabled = file.channels < 2;
      if (file.channels < 2) channelSelect.value = 'mix';
      start({ kind: 'load', buffers, sampleRate: decoded.sampleRate }, buffers);
    }

    /* ------------------------------ mémoire ------------------------------ */
    /** Garde l'analyse affichée, avec le fichier ; sans lui si le quota le refuse. */
    function persist() {
      if (!file || !result) return;
      const mine = generation;
      const value = { v: SAVED_VERSION, file, result, channel: file.channels > 1 ? s.channel : 'mix', audio: original };
      blobSet(SAVED, value).then((ok) => {
        if (!ok && original && mine === generation) blobSet(SAVED, { ...value, audio: null });
      });
    }

    /** Réaffiche une analyse relue d'IndexedDB, sans la recalculer. */
    function restore(saved) {
      ({ file, result, audio: original } = saved);
      buffer = null; imageCache = null;
      fftSelect.value = String(result.spec.fftSize); s.fftSize = result.spec.fftSize;
      channelSelect.disabled = file.channels < 2;
      channelSelect.value = file.channels > 1 ? saved.channel : 'mix';
      if (file.channels > 1) s.channel = saved.channel;
      playBtn.disabled = !original; stopBtn.disabled = !original;
      playNote.textContent = original ? '' : t('sg.restoredNoAudio');
      showInfo(); showMeasures();
      showView(true);
      say(t('sg.restored'), 'ok');
      redraw();
    }

    /**
     * Après un retour sur l'outil, redécode le fichier gardé : pour l'écoute, et
     * pour un recalcul (taille de FFT, canal) dont le worker n'a pas les canaux.
     * Renvoie l'AudioBuffer, ou `null` si le fichier n'est plus là ou illisible.
     */
    function revive() {
      if (!original) return Promise.resolve(null);
      if (!reviving) {
        const mine = generation;
        say(t('sg.decoding'));
        reviving = decode(original).then(({ decoded }) => {
          if (mine !== generation) return null;
          keepForPlayback(decoded);
          say(t('sg.ready'), 'ok');
          return decoded;
        }).catch(() => {
          if (mine !== generation) return null;
          original = null;
          playBtn.disabled = true; stopBtn.disabled = true;
          playNote.textContent = t('sg.restoredNoAudio');
          say(t('sg.notAudio'), 'danger');
          return null;
        });
      }
      return reviving;
    }

    function forget() {
      clear(); blobDelete(SAVED);
      fileInput.value = '';
      say(t('sg.forgotten'));
    }

    /* ------------------------------- worker ------------------------------ */
    function kill() { if (worker) { worker.terminate(); worker = null; } }

    function start(msg, transfer = []) {
      const mine = ++job;
      if (!worker) {
        worker = new Worker(scriptURL('/js/workers/spectrogram-worker.js'), { type: 'module' });
        worker.onerror = () => { kill(); bar.style.display = 'none'; say(t('sg.err.failed'), 'danger'); };
        worker.onmessage = (e) => {
          const m = e.data || {};
          if (m.id !== job) return;
          if (m.kind === 'progress') {
            bar.style.display = '';
            bar.value = m.ratio;
            say(t(`sg.phase.${m.phase}`, { pct: Math.round(m.ratio * 100) }));
            return;
          }
          bar.style.display = 'none';
          if (m.kind !== 'done') { say(t('sg.err.failed'), 'danger'); return; }
          result = m.result;
          imageCache = null;
          showInfo(); showMeasures();
          showView(true);
          say(t('sg.ready'), 'ok');
          redraw();
          persist();
        };
      }
      bar.style.display = ''; bar.value = 0;
      worker.postMessage({ ...msg, id: mine, opts: { fftSize: s.fftSize, channel: file?.channels > 1 ? s.channel : 'mix' } }, transfer);
    }

    async function recompute() {
      if (!file) return;
      if (worker) { start({ kind: 'run' }); return; }
      // Analyse retrouvée : le worker n'a pas encore les canaux.
      if (!original) { say(t('sg.reloadToRecompute'), 'warn'); return; }
      const mine = generation;
      const decoded = await revive();
      if (!decoded || mine !== generation) return;
      if (worker) { start({ kind: 'run' }); return; }
      const buffers = channelBuffers(decoded);
      start({ kind: 'load', buffers, sampleRate: decoded.sampleRate }, buffers);
    }

    /* ------------------------------ affichage ---------------------------- */
    function showInfo() {
      const chips = [
        file.name,
        fmtDuration(file.duration),
        `${fmt(file.sampleRate / 1000, file.sampleRate % 1000 ? 1 : 0)} kHz`,
        t(file.channels === 1 ? 'sg.mono' : file.channels === 2 ? 'sg.stereo' : 'sg.multi', { n: file.channels }),
        file.format ? file.format.toUpperCase() : null,
        file.bitrate ? `≈ ${fmt(file.bitrate / 1000, 0)} kbit/s` : null,
        fmtBytes(file.size),
      ].filter(Boolean);
      info.replaceChildren(...chips.map((c) => h('span.chip', { text: c })));
      if (file.resampled) info.append(h('span.chip.warn', { text: t('sg.resampled', { khz: fmt(file.sampleRate / 1000, 1) }) }));
    }

    function fmtDuration(sec) {
      const m = Math.floor(sec / 60), r = sec - m * 60;
      return m ? `${m} min ${fmt(r, 0)} s` : `${fmt(sec, 2)} s`;
    }

    function showMeasures() {
      const m = result.measures;
      const row = (label, value) => h('div.row', { style: { justifyContent: 'space-between', gap: 'var(--sp-3)' } },
        h('span', { text: label, style: { color: 'var(--fg-muted)' } }), h('strong', { text: value, style: { fontFamily: 'var(--font-mono)' } }));
      const cutoffs = m.cutoffs.length ? m.cutoffs.map((c) => `${fmtKHz(c.hz)} (−${fmt(c.dropDb, 0)} dB)`).join(', ') : t('sg.noCutoff');
      const peaks = m.peaks.length ? m.peaks.map((p) => `${fmt(p.hz, p.hz < 100 ? 1 : 0)} Hz ${noteName(p.hz)}`).join(' • ') : t('sg.noPeak');
      measures.replaceChildren(
        h('section.card', {}, h('header.card-head', { text: t('sg.measures') }), h('div.card-body.stack.tight', {},
          row(t('sg.m.lufs'), m.integratedLufs === null ? t('sg.na') : `${fmt(m.integratedLufs, 1)} LUFS`),
          row(t('sg.m.lra'), m.loudnessRange === null ? t('sg.na') : `${fmt(m.loudnessRange, 1)} LU`),
          row(t('sg.m.truePeak'), `${fmt(m.truePeakDb, 1)} dBTP`),
          row(t('sg.m.samplePeak'), `${fmt(m.samplePeakDb, 1)} dBFS`),
          row(t('sg.m.clipped'), fmt(m.clipped, 0)),
          m.correlation === null ? null : row(t('sg.m.correlation'), fmt(m.correlation, 2)),
          row(t('sg.m.cutoffs'), cutoffs),
          row(t('sg.m.peaks'), peaks))),
        h('section.card', {}, h('header.card-head', { text: t('sg.bands') }), h('div.card-body.stack.tight', {},
          ...m.bands.map((b) => row(t('sg.bandRange', { lo: fmt(b.lo, 0), hi: fmt(b.hi, 0) }), `${fmt(b.db, 1)} dB`)),
          h('p', { text: t('sg.bandsNote'), style: { margin: '0', fontSize: '12px', color: 'var(--fg-dim)' } }))),
      );
    }

    /* -------------------------------- figure ----------------------------- */
    const cssVar = (name, fallback) => (getComputedStyle(root).getPropertyValue(name).trim() || fallback);
    const screenColors = () => ({
      bg: cssVar('--surface', '#161616'), fg: cssVar('--fg', '#eeeeee'), dim: cssVar('--fg-muted', '#aaaaaa'),
      grid: 'rgba(128,128,128,0.18)', axis: cssVar('--fg-dim', '#888888'),
      peak: '#4c9be8', rms: '#ff8c2e', avg: '#4c9be8', cut: '#22d3ee', mark: '#fb923c',
    });

    function spectrumImage(rows, fmin, fmax) {
      const key = `${rows}|${fmin}|${fmax}|${s.scale}|${s.dbMin}|${s.dbMax}`;
      if (imageCache?.key === key && imageCache.spec === result.spec) return imageCache.canvas;
      const { columns } = result.spec;
      const px = renderImage(result.spec, { rows, fmin, fmax, scale: s.scale, dbMin: s.dbMin, dbMax: s.dbMax });
      const off = document.createElement('canvas');
      off.width = columns; off.height = rows;
      off.getContext('2d').putImageData(new ImageData(px, columns, rows), 0, 0);
      imageCache = { key, spec: result.spec, canvas: off };
      return off;
    }

    /** Dessine la figure entière dans `g` (W × H en pixels CSS). Renvoie les panneaux. */
    function drawFigure(g, W, H, colors, playhead = null) {
      const { spec, levels: lv, measures: m } = result;
      const u = Math.max(0.72, W / 1000);
      const font = (px, bold = false) => `${bold ? '600 ' : ''}${Math.round(px * u)}px system-ui, -apple-system, "Segoe UI", sans-serif`;
      const nyq = spec.sampleRate / 2;
      const fmin = s.scale === 'log' ? 20 : 0;
      const markers = parseMarkers(s.markers, nyq);

      g.fillStyle = colors.bg; g.fillRect(0, 0, W, H);
      g.textBaseline = 'alphabetic';

      // En-tête : nom du fichier, puis format, fréquence, débit, durée.
      g.fillStyle = colors.fg; g.textAlign = 'center';
      g.font = font(20, true);
      g.fillText(clip(g, file.name, W - 40 * u), W / 2, 28 * u);
      g.font = font(15, true);
      const sub = [
        file.format ? file.format.toUpperCase() : null,
        t(file.channels === 1 ? 'sg.mono' : file.channels === 2 ? 'sg.stereo' : 'sg.multi', { n: file.channels }),
        `${fmt(spec.sampleRate / 1000, spec.sampleRate % 1000 ? 1 : 0)} kHz`,
        file.bitrate ? `≈ ${fmt(file.bitrate / 1000, 0)} kbit/s` : null,
        `${fmt(file.duration, 2)} s`,
      ].filter(Boolean).join(' • ');
      g.fillText(sub, W / 2, 52 * u);

      const left = 66 * u, right = W - 100 * u;
      const top0 = 66 * u, footer = 34 * u;
      const titleH = 24 * u, axisH = 40 * u;
      const avail = H - top0 - footer - 3 * (titleH + axisH);
      const hs = [2, 1, 1.3].map((r) => (avail * r) / 4.3);
      const panels = [];
      let y = top0;
      for (const ph of hs) { panels.push({ x: left, y: y + titleH, w: right - left, h: ph }); y += titleH + ph + axisH; }
      const [P1, P2, P3] = panels;

      const tTicks = niceTicks(0, spec.duration, Math.max(4, Math.round((P1.w / u) / 110)));
      const tx = (sec, P) => P.x + (sec / spec.duration) * P.w;

      /* ------ Panneau 1 : spectrogramme ------ */
      const chanLabel = t(`sg.channel.${file.channels > 1 ? s.channel : 'mix'}`);
      panelTitle(g, P1, t('sg.p1Title', { channel: chanLabel }), colors, font);
      const rows = Math.max(32, Math.min(1400, Math.round(P1.h * (g.getTransform?.().d || 1))));
      const img = spectrumImage(rows, fmin, nyq);
      g.imageSmoothingEnabled = spec.columns < P1.w;
      g.drawImage(img, P1.x, P1.y, P1.w, P1.h);
      g.imageSmoothingEnabled = true;
      const fy = (f, P) => P.y + P.h - freqToUnit(f, fmin, nyq, s.scale) * P.h;
      const fTicks = s.scale === 'log' ? logTicks(fmin, nyq) : niceTicks(0, nyq / 1000, Math.max(3, Math.round(P1.h / (40 * u)))).map((k) => k * 1000);

      // Lignes repères saisies (blanches, pointillées, comme sur la figure de référence).
      g.save(); g.setLineDash([5 * u, 4 * u]); g.lineWidth = Math.max(1, 0.8 * u);
      g.strokeStyle = 'rgba(255,255,255,0.6)';
      g.font = font(11); g.textAlign = 'right'; g.fillStyle = 'rgba(255,255,255,0.85)';
      for (const f of markers) {
        const yy = Math.round(fy(f, P1)) + 0.5;
        g.beginPath(); g.moveTo(P1.x, yy); g.lineTo(P1.x + P1.w, yy); g.stroke();
        g.fillText(fmtKHz(f), P1.x + P1.w - 4 * u, yy - 3 * u);
      }
      // Coupures détectées (cyan), étiquetées à gauche.
      g.strokeStyle = colors.cut; g.fillStyle = colors.cut; g.textAlign = 'left';
      for (const c of m.cutoffs) {
        const yy = Math.round(fy(c.hz, P1)) + 0.5;
        g.beginPath(); g.moveTo(P1.x, yy); g.lineTo(P1.x + P1.w, yy); g.stroke();
        g.fillText(t('sg.cutLabel', { khz: fmtKHz(c.hz) }), P1.x + 4 * u, yy - 3 * u);
      }
      g.restore();
      axes(g, P1, colors, font, u, {
        xTicks: tTicks.map((v) => [tx(v, P1), fmtTime(v, spec.duration)]),
        yTicks: fTicks.map((f) => [fy(f, P1), s.scale === 'log' ? (f >= 1000 ? `${fmt(f / 1000, 0)}k` : fmt(f, 0)) : fmt(f / 1000, 0)]),
        xLabel: t(spec.duration < 120 ? 'sg.timeAxis' : 'sg.timeAxisMin'), yLabel: s.scale === 'log' ? t('sg.freqAxisHz') : t('sg.freqAxis'), grid: false,
      });
      colorbar(g, { x: W - 76 * u, y: P1.y, w: 14 * u, h: P1.h }, colors, font, u);
      if (playhead !== null) drawPlayhead(g, tx(playhead, P1), P1, '#ffffff');

      /* ------ Panneau 2 : niveau et dynamique ------ */
      const lufs = m.integratedLufs === null ? t('sg.na') : fmt(m.integratedLufs, 1);
      const lra = m.loudnessRange === null ? t('sg.na') : fmt(m.loudnessRange, 1);
      panelTitle(g, P2, t('sg.p2Title', { lufs, lra, tp: fmt(m.truePeakDb, 1) }), colors, font);
      const ly = (v) => P2.y + (Math.max(-60, Math.min(0, v)) / -60) * P2.h;
      axes(g, P2, colors, font, u, {
        xTicks: tTicks.map((v) => [tx(v, P2), fmtTime(v, spec.duration)]),
        yTicks: [0, -10, -20, -30, -40, -50, -60].map((v) => [ly(v), fmt(v, 0)]),
        xLabel: t(spec.duration < 120 ? 'sg.timeAxis' : 'sg.timeAxisMin'), yLabel: t('sg.levelAxis'), grid: true,
      });
      const ws = lv.windowSeconds;
      curve(g, P2, lv.peak.length, (i) => tx((i + 0.5) * ws, P2), (i) => ly(lv.peak[i]), colors.peak, 1 * u);
      curve(g, P2, lv.rms.length, (i) => tx((i + 0.5) * ws, P2), (i) => ly(lv.rms[i]), colors.rms, 1.4 * u);
      legend(g, P2, [[colors.peak, t('sg.legendPeak')], [colors.rms, t('sg.legendRms')]], colors, font, u);
      if (playhead !== null) drawPlayhead(g, tx(playhead, P2), P2, colors.fg);

      /* ------ Panneau 3 : spectre moyen ------ */
      panelTitle(g, P3, t(result.spec.framesKept ? 'sg.p3Title' : 'sg.p3TitleAll'), colors, font);
      const hz = spec.sampleRate / spec.fftSize;
      let vmax = -Infinity, vmin = Infinity;
      for (let k = Math.max(1, Math.ceil(fmin / hz)); k < spec.avgDb.length; k++) { const v = spec.avgDb[k]; if (v > vmax) vmax = v; if (v < vmin) vmin = v; }
      const yMax = Math.ceil((vmax + 5) / 5) * 5;
      const yMin = Math.max(yMax - 120, Math.floor(vmin / 5) * 5);
      const ax = (f) => P3.x + freqToUnit(f, fmin, nyq, s.scale) * P3.w;
      const ay = (v) => P3.y + ((yMax - Math.max(yMin, Math.min(yMax, v))) / (yMax - yMin)) * P3.h;
      axes(g, P3, colors, font, u, {
        xTicks: fTicks.map((f) => [ax(f), s.scale === 'log' ? (f >= 1000 ? `${fmt(f / 1000, 0)}k` : fmt(f, 0)) : fmt(f / 1000, 0)]),
        yTicks: niceTicks(yMin, yMax, Math.max(3, Math.round(P3.h / (36 * u)))).map((v) => [ay(v), fmt(v, 0)]),
        xLabel: s.scale === 'log' ? t('sg.freqAxisHz') : t('sg.freqAxis'), yLabel: t('sg.avgAxis'), grid: true,
      });
      const k0 = Math.max(s.scale === 'log' ? 1 : 0, Math.ceil(fmin / hz));
      curve(g, P3, spec.avgDb.length - k0, (i) => ax((i + k0) * hz), (i) => ay(spec.avgDb[i + k0]), colors.avg, 1 * u);
      g.save(); g.setLineDash([5 * u, 4 * u]); g.lineWidth = Math.max(1, 0.8 * u);
      g.font = font(11);
      g.strokeStyle = colors.cut; g.fillStyle = colors.cut; g.textAlign = 'left';
      for (const c of m.cutoffs) {
        const xx = Math.round(ax(c.hz)) + 0.5;
        g.beginPath(); g.moveTo(xx, P3.y); g.lineTo(xx, P3.y + P3.h); g.stroke();
        g.fillText(fmtKHz(c.hz), xx + 3 * u, P3.y + 14 * u);
      }
      g.strokeStyle = colors.axis; g.globalAlpha = 0.55;
      for (const f of markers) { const xx = Math.round(ax(f)) + 0.5; g.beginPath(); g.moveTo(xx, P3.y); g.lineTo(xx, P3.y + P3.h); g.stroke(); }
      g.restore();
      g.fillStyle = colors.mark; g.font = font(11); g.textAlign = 'center';
      for (const p of m.peaks) {
        const xx = ax(p.hz), yy = ay(p.db) - 4 * u;
        g.beginPath(); g.moveTo(xx, yy); g.lineTo(xx - 4 * u, yy - 7 * u); g.lineTo(xx + 4 * u, yy - 7 * u); g.closePath(); g.fill();
        g.fillText(`${fmt(p.hz, 0)} Hz`, xx, yy - 10 * u);
      }

      // Pied : paramètres d'analyse, puis l'avertissement de la figure de référence.
      g.fillStyle = colors.dim; g.font = font(12); g.textAlign = 'center';
      const footerText = t('sg.footer', {
        n: fmt(spec.fftSize, 0), ms: fmt((spec.fftSize / spec.sampleRate) * 1000, 1), hop: fmt((spec.hop / spec.sampleRate) * 1000, 1),
      });
      g.fillText(clip(g, footerText, W - 20 * u), W / 2, H - 12 * u);
      return { P1, P2, P3, fmin, nyq, yMin, yMax };
    }

    function clip(g, text, max) {
      if (g.measureText(text).width <= max) return text;
      let s2 = text;
      while (s2.length > 4 && g.measureText(`${s2}…`).width > max) s2 = s2.slice(0, -1);
      return `${s2}…`;
    }

    function panelTitle(g, P, text, colors, font) {
      g.fillStyle = colors.fg; g.font = font(14); g.textAlign = 'center';
      g.fillText(clip(g, text, P.w), P.x + P.w / 2, P.y - 7);
    }

    function axes(g, P, colors, font, u, { xTicks, yTicks, xLabel, yLabel, grid }) {
      g.save();
      g.font = font(11.5); g.fillStyle = colors.fg; g.strokeStyle = colors.axis; g.lineWidth = 1;
      if (grid) {
        g.strokeStyle = colors.grid;
        for (const [x] of xTicks) if (x >= P.x && x <= P.x + P.w) { g.beginPath(); g.moveTo(Math.round(x) + 0.5, P.y); g.lineTo(Math.round(x) + 0.5, P.y + P.h); g.stroke(); }
        for (const [yy] of yTicks) if (yy >= P.y && yy <= P.y + P.h) { g.beginPath(); g.moveTo(P.x, Math.round(yy) + 0.5); g.lineTo(P.x + P.w, Math.round(yy) + 0.5); g.stroke(); }
        g.strokeStyle = colors.axis;
      }
      g.beginPath();
      g.moveTo(P.x + 0.5, P.y); g.lineTo(P.x + 0.5, P.y + P.h + 0.5); g.lineTo(P.x + P.w, P.y + P.h + 0.5);
      g.stroke();
      g.textAlign = 'center'; g.textBaseline = 'top';
      let lastX = -Infinity;
      for (const [x, label] of xTicks) {
        if (x < P.x - 1 || x > P.x + P.w + 1) continue;
        g.beginPath(); g.moveTo(Math.round(x) + 0.5, P.y + P.h); g.lineTo(Math.round(x) + 0.5, P.y + P.h + 5 * u); g.stroke();
        const w = g.measureText(label).width;
        if (x - w / 2 > lastX + 4 * u) { g.fillText(label, x, P.y + P.h + 7 * u); lastX = x + w / 2; }
      }
      g.textAlign = 'right'; g.textBaseline = 'middle';
      for (const [yy, label] of yTicks) {
        if (yy < P.y - 1 || yy > P.y + P.h + 1) continue;
        g.beginPath(); g.moveTo(P.x - 5 * u, Math.round(yy) + 0.5); g.lineTo(P.x, Math.round(yy) + 0.5); g.stroke();
        g.fillText(label, P.x - 7 * u, yy);
      }
      g.font = font(12.5); g.textAlign = 'center'; g.textBaseline = 'alphabetic';
      g.fillText(xLabel, P.x + P.w / 2, P.y + P.h + 34 * u);
      g.translate(16 * u, P.y + P.h / 2); g.rotate(-Math.PI / 2);
      g.fillText(clip(g, yLabel, P.h), 0, 0);
      g.restore();
    }

    function curve(g, P, n, xf, yf, color, width) {
      g.save();
      g.beginPath(); g.rect(P.x, P.y, P.w, P.h); g.clip();
      g.strokeStyle = color; g.lineWidth = width; g.lineJoin = 'round';
      g.beginPath();
      // Plus de points que de pixels : on garde le minimum et le maximum par colonne.
      const step = n > P.w * 2 ? n / (P.w * 2) : 1;
      for (let j = 0, i = 0; i < n; j++, i = Math.floor(j * step)) {
        const x = xf(i), y = yf(i);
        if (j === 0) g.moveTo(x, y); else g.lineTo(x, y);
        if (step > 1) {
          let lo = y, hi = y;
          for (let k = i + 1; k < Math.min(n, Math.floor((j + 1) * step)); k++) { const v = yf(k); if (v < lo) lo = v; if (v > hi) hi = v; }
          g.lineTo(x, lo); g.lineTo(x, hi);
        }
      }
      g.stroke();
      g.restore();
    }

    function legend(g, P, items, colors, font, u) {
      g.save();
      g.font = font(12);
      const w = Math.max(...items.map(([, l]) => g.measureText(l).width)) + 46 * u;
      const hgt = items.length * 20 * u + 10 * u;
      const x = P.x + 10 * u, y0 = P.y + P.h - hgt - 8 * u;
      g.fillStyle = colors.bg; g.globalAlpha = 0.85; g.fillRect(x, y0, w, hgt); g.globalAlpha = 1;
      g.strokeStyle = colors.grid; g.strokeRect(x + 0.5, y0 + 0.5, w, hgt);
      items.forEach(([c, label], i) => {
        const yy = y0 + 15 * u + i * 20 * u;
        g.strokeStyle = c; g.lineWidth = 2 * u; g.beginPath(); g.moveTo(x + 8 * u, yy); g.lineTo(x + 30 * u, yy); g.stroke();
        g.fillStyle = colors.fg; g.textAlign = 'left'; g.textBaseline = 'middle'; g.fillText(label, x + 36 * u, yy);
      });
      g.restore();
    }

    function colorbar(g, R, colors, font, u) {
      const grad = g.createLinearGradient(0, R.y + R.h, 0, R.y);
      for (let i = 0; i < 256; i += 15) grad.addColorStop(i / 255, `rgb(${MAGMA[i * 3]},${MAGMA[i * 3 + 1]},${MAGMA[i * 3 + 2]})`);
      grad.addColorStop(1, `rgb(${MAGMA[765]},${MAGMA[766]},${MAGMA[767]})`);
      g.fillStyle = grad; g.fillRect(R.x, R.y, R.w, R.h);
      g.strokeStyle = colors.axis; g.lineWidth = 1; g.strokeRect(R.x + 0.5, R.y + 0.5, R.w, R.h);
      g.save();
      g.font = font(11); g.fillStyle = colors.fg; g.textAlign = 'left'; g.textBaseline = 'middle';
      for (const v of niceTicks(s.dbMin, s.dbMax, Math.max(3, Math.round(R.h / (32 * u))))) {
        const yy = R.y + R.h - ((v - s.dbMin) / (s.dbMax - s.dbMin)) * R.h;
        g.beginPath(); g.moveTo(R.x + R.w, yy); g.lineTo(R.x + R.w + 4 * u, yy); g.stroke();
        g.fillText(fmt(v, 0), R.x + R.w + 6 * u, yy);
      }
      g.font = font(11); g.textAlign = 'center';
      g.translate(R.x + R.w + 52 * u, R.y + R.h / 2); g.rotate(-Math.PI / 2);
      g.fillText(clip(g, t('sg.colorbar'), R.h), 0, 0);
      g.restore();
    }

    function drawPlayhead(g, x, P, color) {
      g.save(); g.strokeStyle = color; g.lineWidth = 1.5; g.globalAlpha = 0.9;
      g.beginPath(); g.moveTo(Math.round(x) + 0.5, P.y); g.lineTo(Math.round(x) + 0.5, P.y + P.h); g.stroke(); g.restore();
    }

    function redraw() {
      if (!result) return;
      const W = Math.max(320, Math.round(canvas.clientWidth || root.clientWidth || 800));
      const H = Math.round(W >= 760 ? W * 0.87 : W * 1.35);
      const dpr = Math.min(3, window.devicePixelRatio || 1);
      if (canvas.width !== Math.round(W * dpr) || canvas.height !== Math.round(H * dpr)) {
        canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
      }
      canvas.style.height = `${H}px`;
      const g = canvas.getContext('2d');
      if (!g) return;
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      const now = source && audio ? playFrom + (audio.currentTime - playAt) : null;
      layout = drawFigure(g, W, H, screenColors(), now !== null && now <= file.duration ? now : null);
    }

    const observer = new ResizeObserver(() => { if (result) redraw(); });
    observer.observe(view);

    /* ------------------------------ survol ------------------------------- */
    canvas.addEventListener('pointermove', (e) => {
      if (!result || !layout) return;
      const r = canvas.getBoundingClientRect();
      const x = e.clientX - r.left, y = e.clientY - r.top;
      const { P1, P3, fmin, nyq } = layout;
      const { spec } = result;
      if (x >= P1.x && x <= P1.x + P1.w && y >= P1.y && y <= P1.y + P1.h) {
        const sec = ((x - P1.x) / P1.w) * spec.duration;
        const f = unitToFreq(1 - (y - P1.y) / P1.h, fmin, nyq, s.scale);
        const col = Math.min(spec.columns - 1, Math.floor(((x - P1.x) / P1.w) * spec.columns));
        const bin = Math.min(spec.bins - 1, Math.round(f / (spec.sampleRate / spec.fftSize)));
        readout.textContent = t('sg.readout', { time: fmt(sec, 2), freq: f >= 1000 ? fmtKHz(f) : `${fmt(f, 0)} Hz`, db: fmt(spec.db[col * spec.bins + bin], 1), note: noteName(f) });
      } else if (x >= P3.x && x <= P3.x + P3.w && y >= P3.y && y <= P3.y + P3.h) {
        const f = unitToFreq((x - P3.x) / P3.w, fmin, nyq, s.scale);
        const bin = Math.min(spec.bins - 1, Math.round(f / (spec.sampleRate / spec.fftSize)));
        readout.textContent = t('sg.readoutAvg', { freq: f >= 1000 ? fmtKHz(f) : `${fmt(f, 0)} Hz`, db: fmt(spec.avgDb[bin], 1), note: noteName(f) });
      }
    });
    canvas.addEventListener('pointerleave', () => { readout.textContent = ''; });
    // Un clic sur le spectrogramme ou les niveaux lance l'écoute à cet instant.
    canvas.addEventListener('click', (e) => {
      if (!result || !layout || (!buffer && !original)) return;
      const r = canvas.getBoundingClientRect();
      const x = e.clientX - r.left, y = e.clientY - r.top;
      for (const P of [layout.P1, layout.P2]) {
        if (x >= P.x && x <= P.x + P.w && y >= P.y && y <= P.y + P.h) { play(((x - P.x) / P.w) * file.duration); return; }
      }
    });

    /* ------------------------------- écoute ------------------------------ */
    function stop() {
      if (source) { try { source.stop(); } catch { /* déjà fini */ } source.disconnect(); source = null; }
      cancelAnimationFrame(raf); raf = 0;
      redraw();
    }

    function play(from = 0) {
      if (!buffer) {
        // Analyse retrouvée : le fichier gardé se décode au premier clic.
        if (original && file && !reviving) revive().then((decoded) => { if (decoded && buffer) play(from); });
        return;
      }
      stop();
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      audio = audio || new Ctx();
      if (audio.state === 'suspended') audio.resume().catch(() => {});
      source = audio.createBufferSource();
      source.buffer = buffer;
      source.connect(audio.destination);
      source.onended = () => { if (source) { source = null; cancelAnimationFrame(raf); raf = 0; redraw(); } };
      playFrom = Math.max(0, Math.min(from, file.duration)); playAt = audio.currentTime;
      source.start(0, playFrom);
      let last = 0;
      const tick = (ts) => {
        if (!source) return;
        if (ts - last > 33) { redraw(); last = ts; }
        raf = requestAnimationFrame(tick);
      };
      raf = requestAnimationFrame(tick);
    }

    /* ------------------------------- export ------------------------------ */
    const baseName = () => (file?.name || 'audio').replace(/\.[^.]+$/, '').replace(/[\\/:*?"<>|]+/g, '_').slice(0, 120) || 'audio';

    function exportPng() {
      if (!result) return;
      const off = document.createElement('canvas');
      off.width = EXPORT_W; off.height = EXPORT_H;
      const g = off.getContext('2d');
      const saved = imageCache; imageCache = null;
      drawFigure(g, EXPORT_W, EXPORT_H, LIGHT);
      imageCache = saved;
      off.toBlob((blob) => {
        if (!blob) { toast(t('sg.err.export'), 'err'); return; }
        download(`${baseName()}-spectrogramme.png`, blob, 'image/png');
      }, 'image/png');
    }

    function exportJson() {
      if (!result) return;
      const m = result.measures, spec = result.spec;
      const r = (v, d = 2) => (Number.isFinite(v) ? Math.round(v * 10 ** d) / 10 ** d : null);
      const data = {
        file: { name: file.name, bytes: file.size, format: file.format || null, sample_rate: spec.sampleRate, channels: file.channels, duration_s: r(file.duration, 3), resampled_by_browser: file.resampled },
        analysis: { fft_size: spec.fftSize, window: 'hann', hop_ms: r((spec.hop / spec.sampleRate) * 1000, 2), channel: file.channels > 1 ? s.channel : 'mix' },
        integrated_lufs: r(m.integratedLufs), loudness_range_lu: r(m.loudnessRange), true_peak_dbtp: r(m.truePeakDb), sample_peak_dbfs: r(m.samplePeakDb),
        samples_at_or_above_0dbfs: m.clipped, stereo_correlation: r(m.correlation, 4),
        band_energy_db_relative_total: Object.fromEntries(m.bands.map((b) => [`${b.lo}-${b.hi}k`, r(b.db)])),
        cutoffs_hz: m.cutoffs.map((c) => ({ hz: r(c.hz, 0), drop_db: r(c.dropDb, 1) })),
        peaks_hz: m.peaks.map((p) => ({ hz: r(p.hz, 1), db: r(p.db, 1) })),
      };
      download(`${baseName()}-mesures.json`, JSON.stringify(data, null, 2), 'application/json');
    }

    /* ------------------------------- câblage ----------------------------- */
    const pick = () => fileInput.click();
    drop.addEventListener('click', pick);
    drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } });
    fileInput.addEventListener('change', () => { load(fileInput.files?.[0]); fileInput.value = ''; });

    root.addEventListener('sak:unmount', () => {
      generation++;
      stop(); kill(); observer.disconnect();
      result = null; buffer = null; original = null; imageCache = null;
      if (audio) { audio.close().catch(() => {}); audio = null; }
    });

    view.append(canvas, readout);

    const wb = workbench({
      id: 'spectrogram',
      sections: [
        { id: 'options', label: t('wb.sec.options'), icon: 'settings', body: h('div.stack', {},
          wbGroup(null,
            h('div.grid2', {}, field(t('sg.fft'), fftSelect), field(t('sg.channel'), channelSelect)),
            h('div.stack.tight', {}, h('span', { text: t('sg.scale'), style: { fontSize: '13px', color: 'var(--fg-muted)' } }), scaleSeg)),
          wbGroup(null,
            h('div.grid2', {}, field(t('sg.dbMin'), dbMinInput), field(t('sg.dbMax'), dbMaxInput)),
            h('div.row', { style: { flexWrap: 'wrap' } }, autoBtn, resetBtn)),
          field(t('sg.markers'), markersInput, t('sg.markersHint'))) },
        { id: 'details', label: t('wb.sec.details'), icon: 'activity', body: h('div.stack', {}, info, measures) },
        { id: 'file', label: t('wb.sec.file'), icon: 'file', body: h('div.stack', {},
          h('div.row', { style: { flexWrap: 'wrap' } }, jsonBtn, forgetBtn)) },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: h('div.stack', {},
          h('p.wb-note', { text: t('sg.intro') }),
          h('p.wb-note', { text: t('sg.note') })) },
      ],
      actions: [h('button.btn', { type: 'button', icon: 'music', onclick: pick }, t('sg.pick')), pngBtn],
      bar: [status, bar, h('div.row', { style: { flexWrap: 'wrap' } }, playBtn, stopBtn, playNote)],
      stage: h('div', { style: { position: 'relative', minHeight: '100%' } }, drop, fileInput, view),
      stageScroll: 'scroll',
    });
    const target = wb.stage;
    for (const ev of ['dragenter', 'dragover']) target.addEventListener(ev, (e) => { e.preventDefault(); wb.el.classList.add('is-drop'); });
    for (const ev of ['dragleave', 'drop']) target.addEventListener(ev, (e) => { e.preventDefault(); wb.el.classList.remove('is-drop'); });
    target.addEventListener('drop', (e) => load(e.dataTransfer?.files?.[0]));
    root.append(wb.el);

    // La dernière analyse revient, sauf si un fichier a été déposé entre-temps.
    const opened = generation;
    blobGet(SAVED).then((value) => {
      const saved = savedAnalysis(value);
      if (saved && opened === generation) restore(saved);
    }).catch(() => {});
  },
};
