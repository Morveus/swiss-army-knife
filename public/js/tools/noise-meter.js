/* Mesure de bruit ambiant.

   Le calcul vit dans `js/lib/noise.js`, la capture dans `js/lib/mic-capture.js`
   qui est partagée avec le testeur de microphone. Ce module n'est que ce
   qu'aucun test ne peut couvrir : ouvrir le flux, lire l'analyseur dix fois
   par seconde, dessiner, et relâcher le micro en partant.

   Deux décisions dictent l'interface :

   - **Aucun chiffre en dB SPL sans calibration.** L'affichage principal est un
     niveau relatif en dBFS, qui est ce que la machine mesure vraiment. Un
     décalage saisi contre un sonomètre de référence débloque une estimation,
     étiquetée comme telle à chaque endroit où elle apparaît.
   - **On refuse de mesurer plutôt que de mesurer faux.** Si le navigateur
     impose sa correction de gain, sa suppression de bruit ou son annulation
     d'écho, la mesure n'a plus aucun sens : l'outil le dit et ne démarre pas. */

import { h, field, download, toast, toggleRow, segmented } from '../ui.js';
import { store } from '../store.js';
import { workbench, wbGroup } from '../workbench.js';
import { t, num } from '../i18n.js';
import {
  audioDevices, errorKey, micSupported, openMicrophone, releaseStream,
} from '../lib/mic-capture.js';
import {
  DB_FLOOR, DURATIONS, MAX_SPL, MIN_SPL, PERCENTILES,
  addSample, addToBucket, bandLevels, bucketMs, calibrationOffset, closeBucket,
  createBucket, createStats, csvName, energyMean, formatClock, isOffset,
  normalizeSettings, parseReference, peaks, rms, rmsToDbfs, summarize, toCsv, toSpl,
  weightingDelta,
} from '../lib/noise.js';

/** Période de lecture de l'analyseur : dix mesures par seconde, ce qui suffit
    à voir une porte claquer sans saturer la boucle d'événements. */
const TICK_MS = 100;

/** Fenêtre de la moyenne glissante, en nombre de trames — dix secondes. */
const SLIDING = 100;

/** Le haut et le bas de la courbe, en dBFS. Rien d'utile ne vit sous −90. */
const CHART_MIN = -90;
const CHART_MAX = 0;

export default {
  id: 'noise-meter',
  mount(root) {
    const { s } = store('tool.noise-meter', {});
    Object.assign(s, normalizeSettings(s));

    /* ------------------------------- état ------------------------------- */
    let stream = null;
    let audio = null;            // AudioContext
    let analyser = null;
    let timeBuf = null;          // échantillons temporels
    let freqBuf = null;          // spectre, en dB
    let magnitudes = null;       // le même spectre, en amplitudes linéaires
    let ticker = 0;
    let running = false;
    let startedAt = 0;
    let stats = null;            // accumulateur de toute la mesure
    let bucket = null;           // point de courbe en cours
    let points = [];             // les points fermés
    let recent = [];             // les derniers niveaux, pour la moyenne glissante
    let bucketSize = bucketMs(s.duration);
    let devices = [];
    let deviceId = '';
    let lastLevel = null;        // niveau instantané, pondération courante
    let lastOther = null;        // le même instant, l'autre pondération
    let lastBands = [];
    let wakeLock = null;
    let mounted = true;

    const supported = micSupported();

    /* -------------------------------- DOM ------------------------------- */
    const liveDot = h('span.nm-dot');
    const live = h('div.nm-live', { role: 'status', hidden: true },
      liveDot, h('span', { text: t('nm.live') }));

    const status = h('div.row');
    const say = (text, kind = '') => status.replaceChildren(h('span.chip', { class: kind, text }));

    const blocker = h('div.nm-blocker', { role: 'alert', hidden: true });

    const startBtn = h('button.btn.primary', { type: 'button', icon: 'play', onclick: () => start() }, t('nm.start'));
    const stopBtn = h('button.btn', { type: 'button', icon: 'stop', onclick: () => stop(true) }, t('nm.stop'));
    const resetBtn = h('button.btn.ghost', { type: 'button', icon: 'refresh', onclick: () => reset() }, t('nm.reset'));
    const csvBtn = h('button.btn', { type: 'button', icon: 'download', onclick: () => exportCsv() }, t('nm.export'));

    const deviceSel = h('select', { 'aria-label': t('nm.device') });
    const deviceField = field(t('nm.device'), deviceSel, t('nm.deviceHint'));
    deviceField.hidden = true;

    const durationSel = h('select', { 'aria-label': t('nm.duration') },
      ...DURATIONS.map((d) => h('option', {
        value: String(d), selected: s.duration === d, text: durationLabel(d),
      })));

    const weightSeg = segmented(
      [{ value: 'A', label: t('nm.weightA') }, { value: 'Z', label: t('nm.weightZ') }],
      s.weighting,
      (value) => { s.weighting = value === 'A' ? 'A' : 'Z'; refreshLabels(); render(); },
    );

    const bigValue = h('div.nm-big-value', { text: '-' });
    const bigUnit = h('div.nm-big-unit', { text: 'dBFS' });
    const bigSpl = h('div.nm-big-spl', { hidden: true });
    const otherChip = h('span.chip', { text: '-' });

    const meterFill = h('span.nm-meter-fill');
    const meter = h('div.nm-meter', {
      role: 'img', 'aria-label': t('nm.meterAlt'),
    }, meterFill);

    const slidingOut = h('strong', { text: '-' });
    const leqOut = h('strong', { text: '-' });
    const elapsedOut = h('strong', { text: formatClock(0) });

    const statGrid = h('div.nm-stats');
    const peakList = h('div.nm-peaks');
    const chart = h('canvas.nm-chart', { width: 900, height: 220, role: 'img', 'aria-label': t('nm.chartAlt') });
    const chartCaption = h('p.nm-caption', { text: t('nm.chartCaption') });
    const bandsBox = h('div.nm-bands');

    const calibInput = h('input', {
      type: 'number', min: String(MIN_SPL), max: String(MAX_SPL), step: '0.1',
      inputmode: 'decimal', placeholder: '62', 'aria-label': t('nm.calibRef'),
    });
    const calibBtn = h('button.btn', { type: 'button', icon: 'check', onclick: () => calibrate() }, t('nm.calibApply'));
    const calibClear = h('button.btn.ghost', { type: 'button', icon: 'x', onclick: () => clearCalibration() }, t('nm.calibClear'));
    const calibState = h('div.row');

    const wakeRow = toggleRow(t('nm.wakeLock'), s, 'wakeLock', (on) => {
      if (on && running) requestWakeLock(); else releaseWakeLock();
    });

    /* ------------------------------ libellés ---------------------------- */
    function durationLabel(seconds) {
      return seconds < 3600
        ? t('nm.durMin', { n: num(Math.round(seconds / 60)) })
        : t('nm.durHour', { n: num(Math.round(seconds / 3600)) });
    }

    const db = (value) => (Number.isFinite(value) ? `${num(Math.round(value * 10) / 10)} dB` : '-');

    /** Un niveau, dans l'unité qui est honnête : dBFS toujours, l'estimation
        SPL seulement si une calibration l'a rendue possible. */
    function level(value) {
      if (!Number.isFinite(value)) return '-';
      const spl = toSpl(value, s.offset);
      const base = `${num(Math.round(value * 10) / 10)} dBFS`;
      return spl === null ? base : `${base} · ≈ ${num(Math.round(spl * 10) / 10)} dB SPL`;
    }

    function refreshLabels() {
      bigUnit.textContent = s.weighting === 'A' ? 'dBFS(A)' : 'dBFS(Z)';
      weightNote.textContent = s.weighting === 'A' ? t('nm.weightNoteA') : t('nm.weightNoteZ');
      otherLabel.textContent = s.weighting === 'A' ? t('nm.otherZ') : t('nm.otherA');
    }

    const weightNote = h('p.nm-note', { text: '' });
    const otherLabel = h('span.nm-other-label', { text: '' });

    /* ---------------------------- périphériques -------------------------- */
    async function refreshDevices() {
      let list = [];
      try { list = await navigator.mediaDevices.enumerateDevices(); }
      catch { list = []; }
      devices = audioDevices(list, (n) => t('nm.deviceN', { n }));
      deviceSel.replaceChildren(...devices.map((d, i) => h('option', {
        value: String(i), text: d.label, selected: d.deviceId === deviceId,
      })));
      deviceField.hidden = devices.length < 2;
    }

    /* ------------------------------ démarrage ---------------------------- */
    function showBlocked(forced) {
      blocker.replaceChildren(
        h('strong', { text: t('nm.blockedTitle') }),
        h('p', { text: t('nm.blockedBody') }),
        h('ul', {}, ...forced.map((flag) => h('li', { text: t(`mic.proc.${flag}`) }))),
        h('p', { text: t('nm.blockedFix') }),
      );
      blocker.hidden = false;
    }

    async function start() {
      if (!supported) { say(t('mic.errNoApi'), 'danger'); return; }
      stop(false);
      blocker.hidden = true;
      say(t('nm.asking'));
      let opened;
      try {
        opened = await openMicrophone({ deviceId });
      } catch (err) {
        say(t(errorKey(err)), 'danger');
        return;
      }
      if (!mounted) { releaseStream(opened.stream); return; }
      stream = opened.stream;

      // Refuser de mesurer est ici la bonne réponse : avec l'un de ces trois
      // traitements actif, le niveau lu ne dit plus rien du niveau réel.
      if (!opened.processing.ok) {
        showBlocked(opened.processing.forced);
        say(t('nm.blockedShort'), 'danger');
        stop(false);
        return;
      }
      if (opened.processing.unknown.length) {
        say(t('nm.unknownProc', { n: opened.processing.unknown.length }), 'warn');
      } else {
        say(t('nm.running'), 'ok');
      }

      const settings = opened.settings || {};
      if (typeof settings.deviceId === 'string') deviceId = settings.deviceId;
      await refreshDevices();

      const Ctx = globalThis.AudioContext || globalThis.webkitAudioContext;
      if (!Ctx) { say(t('mic.errNoApi'), 'danger'); stop(false); return; }
      audio = new Ctx();
      try { await audio.resume(); } catch { /* un contexte suspendu se verra */ }
      analyser = audio.createAnalyser();
      analyser.fftSize = 4096;
      analyser.smoothingTimeConstant = 0;      // on mesure, on ne décore pas
      audio.createMediaStreamSource(stream).connect(analyser);
      // Rien n'est reconnecté à la destination : l'outil écoute, il ne rejoue
      // pas le micro dans les haut-parleurs.
      timeBuf = new Float32Array(analyser.fftSize);
      freqBuf = new Float32Array(analyser.frequencyBinCount);
      magnitudes = new Float32Array(analyser.frequencyBinCount);

      reset(false);
      running = true;
      startedAt = Date.now();
      bucket = createBucket(startedAt);
      setRunning(true);
      if (s.wakeLock) requestWakeLock();
      ticker = setInterval(tick, TICK_MS);
    }

    function stop(announce) {
      if (ticker) { clearInterval(ticker); ticker = 0; }
      running = false;
      const closed = closeBucket(bucket);
      if (closed) points.push(closed);
      bucket = null;
      releaseStream(stream);
      stream = null;
      if (audio) { try { audio.close(); } catch { /* déjà fermé */ } }
      audio = null;
      analyser = null;
      releaseWakeLock();
      setRunning(false);
      if (announce) say(t('nm.stopped'));
      render();
    }

    function reset(announce = true) {
      stats = createStats();
      points = [];
      recent = [];
      bucket = running ? createBucket(Date.now()) : null;
      startedAt = running ? Date.now() : 0;
      lastLevel = null;
      lastOther = null;
      lastBands = [];
      bucketSize = bucketMs(s.duration);
      if (announce) toast(t('nm.resetDone'));
      render();
    }

    function setRunning(on) {
      live.hidden = !on;
      startBtn.hidden = on;
      stopBtn.hidden = !on;
      durationSel.disabled = on;
      deviceSel.disabled = on;
    }

    /* -------------------------------- boucle ----------------------------- */
    function tick() {
      if (!analyser || !running) return;
      analyser.getFloatTimeDomainData(timeBuf);
      analyser.getFloatFrequencyData(freqBuf);
      for (let i = 0; i < freqBuf.length; i += 1) {
        const value = freqBuf[i];
        magnitudes[i] = Number.isFinite(value) ? 10 ** (value / 20) : 0;
      }

      const plain = rmsToDbfs(rms(timeBuf));
      const deltaA = weightingDelta(magnitudes, audio.sampleRate, 'A');
      const weighted = plain + deltaA;
      const current = s.weighting === 'A' ? weighted : plain;
      lastLevel = current;
      lastOther = s.weighting === 'A' ? plain : weighted;
      lastBands = bandLevels(magnitudes, audio.sampleRate, { weighting: s.weighting, overallDb: current });

      addSample(stats, current);
      recent.push(current);
      if (recent.length > SLIDING) recent.shift();

      const now = Date.now();
      if (bucket && now - bucket.start >= bucketSize) {
        const closed = closeBucket(bucket);
        if (closed) points.push(closed);
        bucket = createBucket(now);
      }
      addToBucket(bucket, current);

      if ((now - startedAt) / 1000 >= s.duration) {
        stop(false);
        say(t('nm.finished'), 'ok');
        toast(t('nm.finished'));
        return;
      }
      render();
    }

    /* ------------------------------- rendu ------------------------------- */
    function render() {
      const summary = summarize(stats);
      const elapsed = running ? (Date.now() - startedAt) / 1000 : (points.length ? bucketSize * points.length / 1000 : 0);
      elapsedOut.textContent = `${formatClock(elapsed)} / ${formatClock(s.duration)}`;

      bigValue.textContent = Number.isFinite(lastLevel) ? num(Math.round(lastLevel * 10) / 10) : '-';
      const spl = toSpl(lastLevel, s.offset);
      bigSpl.hidden = spl === null;
      if (spl !== null) bigSpl.textContent = t('nm.splEstimate', { v: num(Math.round(spl * 10) / 10) });
      otherChip.textContent = Number.isFinite(lastOther) ? `${num(Math.round(lastOther * 10) / 10)} dBFS` : '-';

      const pct = Number.isFinite(lastLevel)
        ? Math.min(100, Math.max(0, ((lastLevel - CHART_MIN) / (CHART_MAX - CHART_MIN)) * 100)) : 0;
      meterFill.style.width = `${pct.toFixed(1)}%`;

      slidingOut.textContent = level(energyMean(recent));
      leqOut.textContent = level(summary.leq);

      const cells = [
        [t('nm.min'), summary.min],
        [t('nm.max'), summary.max],
        ...PERCENTILES.map((p) => [t('nm.percentile', { p }), summary.percentiles[p]]),
      ];
      statGrid.replaceChildren(...cells.map(([label, value]) => h('div.nm-stat', {},
        h('span.nm-stat-key', { text: label }),
        h('span.nm-stat-val', { text: level(value) }))));

      drawChart();
      drawPeaks();
      drawBands();
      csvBtn.disabled = points.length === 0;
    }

    function chartColors() {
      const css = getComputedStyle(chart);
      return {
        accent: css.getPropertyValue('--accent').trim() || '#7c6cf3',
        line: css.getPropertyValue('--border').trim() || '#444',
        dim: css.getPropertyValue('--fg-dim').trim() || '#888',
        soft: css.getPropertyValue('--accent-soft').trim() || 'rgba(124,108,243,.2)',
      };
    }

    function drawChart() {
      const g = chart.getContext('2d');
      if (!g) return;
      const { width, height } = chart;
      const colors = chartColors();
      g.clearRect(0, 0, width, height);

      const y = (dbValue) => {
        const v = Math.min(CHART_MAX, Math.max(CHART_MIN, dbValue));
        return height - ((v - CHART_MIN) / (CHART_MAX - CHART_MIN)) * height;
      };

      g.strokeStyle = colors.line;
      g.lineWidth = 1;
      g.font = '11px ui-monospace, monospace';
      g.fillStyle = colors.dim;
      for (let value = CHART_MIN; value <= CHART_MAX; value += 15) {
        const yy = Math.round(y(value)) + 0.5;
        g.beginPath(); g.moveTo(0, yy); g.lineTo(width, yy); g.stroke();
        g.fillText(String(value), 4, yy - 3);
      }

      if (!points.length) return;
      // La courbe est toujours tracée sur la durée choisie, pas sur ce qui est
      // déjà mesuré : sinon l'échelle glisserait sous les yeux à chaque point.
      const slots = Math.max(1, Math.round((s.duration * 1000) / bucketSize));
      const step = width / slots;

      g.fillStyle = colors.soft;
      for (const [i, point] of points.entries()) {
        const x = i * step;
        const top = y(point.max);
        g.fillRect(x, top, Math.max(1, step), y(point.min) - top);
      }

      g.strokeStyle = colors.accent;
      g.lineWidth = 1.5;
      g.beginPath();
      points.forEach((point, i) => {
        const x = i * step + step / 2;
        const yy = y(point.leq);
        if (i === 0) g.moveTo(x, yy); else g.lineTo(x, yy);
      });
      g.stroke();
    }

    function drawPeaks() {
      const found = peaks(points, 3, bucketSize * 4);
      if (!found.length) { peakList.replaceChildren(); return; }
      peakList.replaceChildren(
        h('span.nm-peaks-label', { text: t('nm.peaksLabel') }),
        ...found.map((point) => h('span.chip.accent', {
          text: `${clock(point.start)} · ${level(point.max)}`,
        })),
      );
    }

    function clock(ms) {
      const d = new Date(ms);
      const pad = (n) => String(n).padStart(2, '0');
      return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
    }

    function drawBands() {
      if (!lastBands.length) {
        bandsBox.replaceChildren(h('p.nm-note', { text: t('nm.bandsIdle') }));
        return;
      }
      const top = lastBands.reduce((acc, band) => Math.max(acc, band.empty ? DB_FLOOR : band.db), DB_FLOOR);
      bandsBox.replaceChildren(...lastBands.map((band) => {
        const height = band.empty ? 0
          : Math.min(100, Math.max(0, ((band.db - CHART_MIN) / (CHART_MAX - CHART_MIN)) * 100));
        const bar = h('span.nm-band-bar', { style: { height: `${height.toFixed(1)}%` } });
        if (!band.empty && band.db >= top - 0.05) bar.classList.add('top');
        return h('div.nm-band', { title: `${bandLabel(band.center)} · ${band.empty ? '-' : db(band.db)}` },
          h('div.nm-band-col', {}, bar),
          h('span.nm-band-name', { text: bandLabel(band.center) }));
      }));
    }

    const bandLabel = (center) => (center >= 1000 ? `${center / 1000}k` : String(center));

    /* ---------------------------- calibration ---------------------------- */
    function calibrate() {
      if (!Number.isFinite(lastLevel)) { toast(t('nm.calibNeedsLevel'), 'err'); return; }
      const offset = calibrationOffset(parseReference(calibInput.value), lastLevel);
      if (offset === null) { toast(t('nm.calibBadRef'), 'err'); return; }
      s.offset = offset;
      showCalibration();
      render();
      toast(t('nm.calibDone'));
    }

    function clearCalibration() {
      s.offset = null;
      showCalibration();
      render();
      toast(t('nm.calibCleared'));
    }

    function showCalibration() {
      calibClear.hidden = !isOffset(s.offset);
      calibState.replaceChildren(isOffset(s.offset)
        ? h('span.chip.ok', { text: t('nm.calibOffset', { v: num(Math.round(s.offset * 10) / 10) }) })
        : h('span.chip', { text: t('nm.calibNone') }));
    }

    /* ------------------------------ wake lock ---------------------------- */
    async function requestWakeLock() {
      if (wakeLock || !navigator.wakeLock?.request) return;
      try {
        wakeLock = await navigator.wakeLock.request('screen');
        wakeLock.addEventListener?.('release', () => { wakeLock = null; });
      } catch { wakeLock = null; }
    }

    function releaseWakeLock() {
      if (!wakeLock) return;
      try { wakeLock.release(); } catch { /* déjà relâché */ }
      wakeLock = null;
    }

    const onVisible = () => {
      if (document.visibilityState === 'visible' && running && s.wakeLock) requestWakeLock();
    };
    document.addEventListener('visibilitychange', onVisible);

    /* -------------------------------- export ----------------------------- */
    function exportCsv() {
      const closed = closeBucket(bucket);
      const rows = closed ? [...points, closed] : points;
      if (!rows.length) { toast(t('nm.exportEmpty'), 'err'); return; }
      const csv = toCsv(rows, { weighting: s.weighting, offset: s.offset, startedAt });
      download(csvName(new Date()), csv, 'text/csv;charset=utf-8');
      toast(t('nm.exportDone'));
    }

    /* -------------------------------- câblage ---------------------------- */
    durationSel.addEventListener('change', () => {
      const value = Number(durationSel.value);
      s.duration = DURATIONS.includes(value) ? value : s.duration;
      durationSel.value = String(s.duration);
      bucketSize = bucketMs(s.duration);
      render();
    });

    deviceSel.addEventListener('change', () => {
      const picked = devices[Number(deviceSel.value)];
      if (!picked) return;
      deviceId = picked.deviceId;
      if (running) start();
    });

    root.addEventListener('sak:unmount', () => {
      mounted = false;
      document.removeEventListener('visibilitychange', onVisible);
      stop(false);
    });

    /* -------------------------------- layout ----------------------------- */
    refreshLabels();
    showCalibration();
    setRunning(false);
    stats = createStats();
    if (!supported) say(t('mic.errNoApi'), 'danger');
    render();

    const wb = workbench({
      id: 'noise-meter',
      sections: [
        { id: 'measure', label: t('nm.secMeasure'), icon: 'settings', body: [
          field(t('nm.duration'), durationSel, t('nm.durationHint')),
          deviceField,
          h('div.stack.tight', {}, h('div.row', {}, weightSeg), weightNote),
          wbGroup(t('nm.longTitle'),
            h('p.nm-note', { text: t('nm.longBody') }),
            h('div.stack.tight', {}, wakeRow),
            h('p.nm-note', { text: t('nm.wakeNote') }))] },
        { id: 'calib', label: t('nm.secCalib'), icon: 'ruler', body: [h('div.wb-group-title', { text: t('nm.calibTitle') }), 
          h('p.nm-note', { text: t('nm.calibHow') }),
          h('div.row', {}, calibInput, h('span', { text: 'dB SPL' })),
          h('div.row', {}, calibBtn, calibClear),
          calibState,
          h('p.nm-note', { text: t('nm.calibWarn') })] },
        { id: 'bands', label: t('nm.secBands'), icon: 'activity', body: [h('div.wb-group-title', { text: t('nm.bandsTitle') }), 
          bandsBox,
          h('p.nm-note', { text: t('nm.bandsNote') })] },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: [
          h('p', { text: t('nm.intro') }),
          wbGroup(t('nm.honestyTitle'),
            h('p.nm-note', { text: t('nm.honesty1') }),
            h('p.nm-note', { text: t('nm.honesty2') })),
          h('p', { text: t('nm.note') })] },
      ],
      actions: [startBtn, stopBtn, resetBtn, csvBtn],
      stage: h('div.stack', {},
        blocker,
        wbGroup(t('nm.levelTitle'),
          h('div.nm-big', {},
            h('div', {}, bigValue, bigUnit, bigSpl),
            h('div.nm-big-side', {},
              h('div.row', {}, otherLabel, otherChip),
              h('div.row', {}, h('span', { text: t('nm.elapsed') }), elapsedOut))),
          meter,
          h('div.grid2', {},
            h('div.nm-line', {}, h('span', { text: t('nm.sliding') }), slidingOut),
            h('div.nm-line', {}, h('span', { text: t('nm.leq') }), leqOut)),
          h('p.nm-note', { text: t('nm.leqNote') }),
          statGrid),
        wbGroup(t('nm.chartTitle'), chart, chartCaption, peakList)),
      stageScroll: 'scroll',
      bar: [live, status],
    });
    root.append(wb.el);
  },
};
