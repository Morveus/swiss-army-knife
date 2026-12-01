/* RTTTL: write, paste, play and fix a Nokia ringtone.

   Three decisions shape the screen.

   - **The analysis is live and located.** Every keystroke re-reads the whole
     string; errors and warnings are listed with the fragment that caused them,
     and clicking one selects that fragment in the text. Pointing at the
     problem is the whole job of an analyser.
   - **What you hear is what you export.** Playback does not schedule
     oscillators: it renders the melody with the same pure `renderPcm()` the
     WAV export uses, then plays that buffer. The tone control, the piezo mode
     and the volume therefore cannot drift between the speaker and the file.
   - **The settings never touch the text on their own.** Tempo, transposition
     and base octave are heard immediately, and are written into the string
     only when the button says so — which rewrites a clean canonical header.

   The AudioContext is created on the first click, never before: a page that
   makes noise without being asked is a broken page. */

import { h, field, download, copy, toast, bytes as fmtBytes } from '../ui.js';
import { store } from '../store.js';
import { workbench, wbGroup, wbPanes, wbPane } from '../workbench.js';
import { t, num } from '../i18n.js';
import {
  parse, format, applySettings, issueText, renderPcm, toWav, toMidi, toArduinoC,
  fileName, cleanName, noteOf, WAVES, DURATIONS, OCTAVES, BPM, MAX_NAME, MAX_TEXT,
} from '../lib/rtttl.js';
import { MELODIES, GROUPS, melodyById } from '../lib/rtttl-melodies.js';

const DEFAULT_ID = 'gran-vals';
const MAX_IMPORT = 256 * 1024;

export default {
  id: 'rtttl',
  mount(root) {
    const { s } = store('tool.rtttl', {
      text: melodyById(DEFAULT_ID).rtttl,
      bpm: null, semitones: 0, octave: null,
      wave: 'square', piezo: false, gain: 25, pin: 8,
    });

    /* ------------------------------- state ------------------------------- */
    let song = parse(s.text);            // as written
    let tuned = song;                    // with the live settings applied
    let selected = -1;                   // index of the highlighted note
    let ctx = null;
    let source = null;
    let gainNode = null;
    let playAt = 0;                      // ctx.currentTime when playback started
    let raf = 0;

    /* -------------------------------- DOM -------------------------------- */
    const area = h('textarea', {
      rows: 4, spellcheck: 'false', autocapitalize: 'off', autocomplete: 'off',
      maxlength: String(MAX_TEXT),
      'aria-label': t('rtttl.source'),
      style: { width: '100%', fontFamily: 'var(--mono)', fontSize: '14px', lineHeight: '1.6' },
    });
    area.value = String(s.text || '');

    const summary = h('div.row');
    const issues = h('div.stack.tight');
    const canvas = h('canvas', {
      style: {
        width: '100%', height: '190px', display: 'block', cursor: 'pointer', touchAction: 'none',
        borderRadius: 'var(--r-md)', background: 'var(--surface-2)', border: '1px solid var(--border-soft)',
      },
    });
    const noteInfo = h('div.row');
    const cCode = h('div.out', { style: { maxHeight: '260px', overflow: 'auto' } });

    const playBtn = h('button.btn', { type: 'button', icon: 'play', onclick: () => play() }, t('rtttl.play'));
    const stopBtn = h('button.btn.sm', { type: 'button', icon: 'stop', onclick: () => stop() }, t('rtttl.stop'));

    const bpmInput = h('input', { type: 'range', min: String(BPM.min), max: '400', step: '1' });
    const bpmChip = h('span.chip.accent', { text: '-' });
    const transInput = h('input', { type: 'range', min: '-24', max: '24', step: '1' });
    const transChip = h('span.chip.accent', { text: '0' });
    const octInput = h('input', { type: 'range', min: String(OCTAVES.min), max: String(OCTAVES.max), step: '1' });
    const octChip = h('span.chip.accent', { text: '-' });
    const gainInput = h('input', { type: 'range', min: '0', max: '100', step: '1', value: String(s.gain) });
    const gainChip = h('span.chip', { text: `${s.gain} %` });

    const waveSelect = h('select', {}, ...WAVES.map((w) => h('option', { value: w, text: t(`rtttl.wave.${w}`) })));
    waveSelect.value = WAVES.includes(s.wave) ? s.wave : 'square';
    const piezoBox = h('input', { type: 'checkbox', checked: !!s.piezo });
    const pinInput = h('input', { type: 'number', min: '0', max: '255', step: '1', value: String(s.pin) });

    const fileInput = h('input', { type: 'file', accept: '.txt,text/plain', style: { display: 'none' } });

    /* --------------------------- melody library --------------------------- */
    const melodySelect = h('select', {}, h('option', { value: '', text: t('rtttl.pickMelody') }));
    for (const group of GROUPS) {
      const optgroup = h('optgroup', { label: t(`rtttl.group.${group}`) });
      for (const melody of MELODIES.filter((m) => m.group === group)) {
        optgroup.appendChild(h('option', { value: melody.id, text: melody.nameKey ? t(melody.nameKey) : melody.name }));
      }
      melodySelect.appendChild(optgroup);
    }
    melodySelect.addEventListener('change', () => {
      const melody = melodyById(melodySelect.value);
      melodySelect.value = '';
      if (!melody) return;
      stop();
      setText(melody.rtttl, { resetSettings: true });
    });

    /* ------------------------------ analysis ----------------------------- */
    function setText(text, { resetSettings = false } = {}) {
      area.value = String(text).slice(0, MAX_TEXT);
      s.text = area.value;
      if (resetSettings) { s.bpm = null; s.semitones = 0; s.octave = null; }
      analyse();
    }

    function analyse() {
      song = parse(s.text);
      const bpm = Number.isFinite(Number(s.bpm)) && s.bpm !== null ? Number(s.bpm) : song.defaults.b;
      const octave = Number.isFinite(Number(s.octave)) && s.octave !== null ? Number(s.octave) : song.defaults.o;
      tuned = applySettings(song, { bpm, semitones: Number(s.semitones) || 0, octave });

      bpmInput.value = String(tuned.defaults.b);
      bpmChip.textContent = t('rtttl.bpmValue', { n: num(tuned.defaults.b) });
      octInput.value = String(tuned.defaults.o);
      octChip.textContent = String(tuned.defaults.o);
      transInput.value = String(Number(s.semitones) || 0);
      const semis = Number(s.semitones) || 0;
      transChip.textContent = semis > 0 ? `+${semis}` : String(semis);

      if (selected >= tuned.notes.length) selected = -1;
      renderSummary();
      renderIssues();
      renderCode();
      draw();
    }

    function renderSummary() {
      const seconds = tuned.totalMs / 1000;
      summary.replaceChildren(
        h('span.chip', { text: song.name || t('rtttl.unnamed') }),
        h('span.chip', { text: t('rtttl.noteCount', { n: num(tuned.notes.length) }) }),
        h('span.chip', { text: t('rtttl.duration', { s: seconds.toFixed(2) }) }),
        h('span.chip', { text: t('rtttl.bpmValue', { n: num(tuned.defaults.b) }) }),
        h('span.chip', { text: `d=${tuned.defaults.d}` }),
        h('span.chip', { text: `o=${tuned.defaults.o}` }),
        song.errors.length
          ? h('span.chip.danger', { text: t('rtttl.errorCount', { n: num(song.errors.length) }) })
          : h('span.chip.ok', { text: t('rtttl.valid') }),
        ...(song.warnings.length ? [h('span.chip.warn', { text: t('rtttl.warnCount', { n: num(song.warnings.length) }) })] : []),
      );
    }

    /** One line per error or warning, clickable: it selects the fragment. */
    function issueRow(item, kind) {
      const fragment = song.text.slice(item.pos, item.pos + Math.max(1, item.len));
      return h('button.btn.sm', {
        type: 'button',
        style: {
          justifyContent: 'flex-start', textAlign: 'left', width: '100%',
          borderColor: kind === 'err' ? 'var(--danger)' : 'var(--border)',
        },
        onclick: () => selectRange(item.pos, Math.max(1, item.len)),
      },
      h('span.chip', { class: kind === 'err' ? 'danger' : 'warn', text: t('rtttl.at', { n: num(item.pos + 1) }) }),
      h('code', { text: fragment.trim() || ' ', style: { margin: '0 var(--sp-2)' } }),
      h('span', { text: issueText(item) }));
    }

    function renderIssues() {
      const rows = [
        ...song.errors.map((e) => issueRow(e, 'err')),
        ...song.warnings.map((w) => issueRow(w, 'warn')),
      ];
      if (!rows.length) {
        issues.replaceChildren(h('p', { style: { margin: 0, color: 'var(--fg-dim)', fontSize: '13px' }, text: t('rtttl.noIssue') }));
        return;
      }
      issues.replaceChildren(...rows);
    }

    /** Selects a fragment of the source text and scrolls it into view. */
    function selectRange(pos, len) {
      area.focus();
      area.setSelectionRange(pos, pos + len);
    }

    /* ----------------------------- piano roll ---------------------------- */
    const cssVar = (name, fallback) => (getComputedStyle(root).getPropertyValue(name).trim() || fallback);

    /** Geometry of the roll, recomputed on every draw: nothing is cached wrong. */
    function layout(width, height) {
      const pitched = tuned.notes.filter((n) => !n.rest && Number.isFinite(n.midi));
      const lo = pitched.length ? Math.min(...pitched.map((n) => n.midi)) - 1 : 60;
      const hi = pitched.length ? Math.max(...pitched.map((n) => n.midi)) + 1 : 72;
      const lanes = Math.max(1, hi - lo + 1);
      return {
        lo, hi, lanes,
        rowH: height / lanes,
        total: Math.max(1, tuned.totalMs),
        x: (ms) => (ms / Math.max(1, tuned.totalMs)) * width,
        y: (midi) => (hi - midi) * (height / lanes),
      };
    }

    function draw() {
      const w = Math.max(1, Math.round(canvas.clientWidth));
      const hgt = Math.max(1, Math.round(canvas.clientHeight));
      const dpr = Math.min(3, window.devicePixelRatio || 1);
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(hgt * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(hgt * dpr);
      }
      const g = canvas.getContext('2d');
      if (!g) return;
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, w, hgt);
      g.fillStyle = cssVar('--surface-2', '#1c1c1c');
      g.fillRect(0, 0, w, hgt);
      if (!tuned.notes.length) return;

      const L = layout(w, hgt);

      // Black keys shaded, so the eye reads the pitch without a keyboard.
      g.fillStyle = cssVar('--surface-3', '#262626');
      for (let midi = L.lo; midi <= L.hi; midi++) {
        if (![1, 3, 6, 8, 10].includes(((midi % 12) + 12) % 12)) continue;
        g.fillRect(0, L.y(midi), w, Math.max(1, L.rowH));
      }
      g.strokeStyle = cssVar('--border-soft', '#333');
      g.lineWidth = 1;
      for (let midi = L.lo; midi <= L.hi + 1; midi++) {
        const y = Math.round(L.y(midi)) + 0.5;
        g.beginPath(); g.moveTo(0, y); g.lineTo(w, y); g.stroke();
      }

      const accent = cssVar('--accent', '#4c8dff');
      const dim = cssVar('--fg-dim', '#8a8a8a');
      tuned.notes.forEach((note, i) => {
        if (note.rest || !Number.isFinite(note.midi)) return;
        const x = L.x(note.startMs);
        const width = Math.max(2, L.x(note.startMs + note.ms) - x - 1);
        const y = L.y(note.midi);
        g.fillStyle = i === selected ? cssVar('--fg', '#eee') : accent;
        g.globalAlpha = i === selected ? 1 : 0.85;
        g.fillRect(x, y + 1, width, Math.max(2, L.rowH - 2));
        g.globalAlpha = 1;
      });

      // Rests are drawn as a thin baseline: a silence is part of the melody.
      g.fillStyle = dim;
      for (const note of tuned.notes) {
        if (!note.rest) continue;
        const x = L.x(note.startMs);
        g.globalAlpha = 0.5;
        g.fillRect(x, hgt - 3, Math.max(2, L.x(note.startMs + note.ms) - x - 1), 2);
        g.globalAlpha = 1;
      }

      if (source && ctx) {
        const elapsed = (ctx.currentTime - playAt) * 1000;
        if (elapsed >= 0 && elapsed <= tuned.totalMs) {
          g.strokeStyle = cssVar('--fg', '#eee');
          g.lineWidth = 2;
          g.beginPath();
          g.moveTo(L.x(elapsed), 0); g.lineTo(L.x(elapsed), hgt);
          g.stroke();
        }
      }
    }

    const observer = new ResizeObserver(() => draw());
    observer.observe(canvas);

    /** The note under a pointer, by time then by pitch. */
    function noteAt(event) {
      if (!tuned.notes.length) return -1;
      const rect = canvas.getBoundingClientRect();
      if (!rect.width || !rect.height) return -1;
      const ms = ((event.clientX - rect.left) / rect.width) * tuned.totalMs;
      const L = layout(rect.width, rect.height);
      const midi = L.hi - Math.floor((event.clientY - rect.top) / Math.max(1, L.rowH));
      let fallback = -1;
      for (let i = 0; i < tuned.notes.length; i++) {
        const note = tuned.notes[i];
        if (ms < note.startMs || ms > note.startMs + note.ms) continue;
        fallback = i;
        if (note.rest || Math.abs(note.midi - midi) <= 0) return i;
      }
      return fallback;
    }

    canvas.addEventListener('pointerdown', (event) => {
      const index = noteAt(event);
      if (index < 0) return;
      selected = index;
      const note = song.notes[index];
      if (note) selectRange(note.pos, note.len);
      showNote();
      draw();
    });

    /** The other direction: the caret in the text lights the note in the roll. */
    function syncFromCaret() {
      const at = area.selectionStart;
      const index = song.notes.findIndex((n) => at >= n.pos && at <= n.pos + n.len);
      if (index === selected) return;
      selected = index;
      showNote();
      draw();
    }
    area.addEventListener('click', syncFromCaret);
    area.addEventListener('keyup', syncFromCaret);

    function showNote() {
      const note = tuned.notes[selected];
      if (!note) { noteInfo.replaceChildren(h('span.chip', { text: t('rtttl.noNote') })); return; }
      noteInfo.replaceChildren(
        h('span.chip.accent', { text: t('rtttl.noteN', { n: num(selected + 1) }) }),
        h('span.chip', { text: song.notes[selected]?.raw || '' }),
        h('span.chip', { text: note.rest ? t('rtttl.rest') : `${note.name}${note.octave}` }),
        h('span.chip', { text: note.rest ? '-' : t('rtttl.hz', { n: note.freq.toFixed(2) }) }),
        h('span.chip', { text: `1/${note.duration}${note.dotted ? '.' : ''}` }),
        h('span.chip', { text: t('rtttl.ms', { n: num(Math.round(note.ms)) }) }),
      );
    }

    /* ------------------------------ playback ----------------------------- */
    function stop() {
      if (source) {
        try { source.stop(); } catch { /* already finished */ }
        source.disconnect();
        source = null;
      }
      cancelAnimationFrame(raf); raf = 0;
      draw();
    }

    async function play() {
      if (!tuned.notes.length) { toast(t('rtttl.nothingToPlay'), 'err'); return; }
      stop();
      try {
        const Ctx = window.AudioContext || window.webkitAudioContext;
        if (!Ctx) throw new Error('no AudioContext');
        // Created here, inside the click handler: no sound without a gesture.
        ctx = ctx || new Ctx();
        if (ctx.state === 'suspended') await ctx.resume();
        const pcm = renderPcm(tuned.notes, {
          sampleRate: ctx.sampleRate,
          wave: waveSelect.value,
          piezo: piezoBox.checked,
          gain: Math.min(1, Math.max(0, Number(s.gain) / 100)),
        });
        const buffer = ctx.createBuffer(1, pcm.length, ctx.sampleRate);
        buffer.copyToChannel(pcm, 0);
        gainNode = gainNode || ctx.createGain();
        gainNode.gain.value = 1;
        gainNode.connect(ctx.destination);
        source = ctx.createBufferSource();
        source.buffer = buffer;
        source.connect(gainNode);
        source.onended = () => { if (source) { source = null; cancelAnimationFrame(raf); raf = 0; draw(); } };
        playAt = ctx.currentTime;
        source.start();
        const tick = () => { if (!source) return; draw(); raf = requestAnimationFrame(tick); };
        raf = requestAnimationFrame(tick);
      } catch {
        toast(t('rtttl.noAudio'), 'err');
      }
    }

    /* ------------------------------ settings ----------------------------- */
    const onSetting = () => { stop(); analyse(); };

    bpmInput.addEventListener('input', () => { s.bpm = Number(bpmInput.value); onSetting(); });
    transInput.addEventListener('input', () => { s.semitones = Number(transInput.value); onSetting(); });
    octInput.addEventListener('input', () => { s.octave = Number(octInput.value); onSetting(); });
    gainInput.addEventListener('input', () => {
      s.gain = Math.min(100, Math.max(0, Number(gainInput.value) || 0));
      gainChip.textContent = `${s.gain} %`;
    });
    waveSelect.addEventListener('change', () => { s.wave = waveSelect.value; stop(); });
    piezoBox.addEventListener('change', () => { s.piezo = piezoBox.checked; stop(); });
    pinInput.addEventListener('change', () => {
      s.pin = Math.min(255, Math.max(0, Math.round(Number(pinInput.value) || 0)));
      pinInput.value = String(s.pin);
      renderCode();
    });

    /** Writes the live settings into the string, with a clean canonical header. */
    function applyToText() {
      if (!tuned.notes.length) { toast(t('rtttl.nothingToApply'), 'err'); return; }
      setText(format(tuned, { name: song.name || t('rtttl.unnamedFile') }));
      s.semitones = 0;
      s.bpm = null;
      s.octave = null;
      analyse();
      toast(t('rtttl.applied'));
    }

    const resetSettings = () => {
      s.semitones = 0; s.bpm = null; s.octave = null;
      onSetting();
    };

    /* ------------------------------- exports ----------------------------- */
    const exportName = () => cleanName(song.name || t('rtttl.unnamedFile'));

    function renderCode() {
      cCode.textContent = tuned.notes.length ? toArduinoC(tuned, { name: exportName(), pin: s.pin }) : '';
      cCode.classList.toggle('err', false);
    }

    const exportTxt = () => {
      const text = format(tuned, { name: exportName() });
      download(fileName(exportName(), 'txt'), text, 'text/plain');
    };

    const exportWav = () => {
      if (!tuned.notes.length) { toast(t('rtttl.nothingToPlay'), 'err'); return; }
      try {
        const wav = toWav(tuned.notes, {
          sampleRate: 44100,
          wave: waveSelect.value,
          piezo: piezoBox.checked,
          gain: Math.min(1, Math.max(0, Number(s.gain) / 100)),
        });
        const blob = new Blob([wav], { type: 'audio/wav' });
        download(fileName(exportName(), 'wav'), blob, 'audio/wav');
        toast(t('rtttl.exported', { size: fmtBytes(blob.size) }));
      } catch { toast(t('rtttl.tooLong'), 'err'); }
    };

    const exportMidi = () => {
      if (!tuned.notes.length) { toast(t('rtttl.nothingToPlay'), 'err'); return; }
      const midi = toMidi(tuned, { name: exportName(), bpm: tuned.defaults.b });
      const blob = new Blob([midi], { type: 'audio/midi' });
      download(fileName(exportName(), 'mid'), blob, 'audio/midi');
      toast(t('rtttl.exported', { size: fmtBytes(blob.size) }));
    };

    const exportC = () => download(fileName(exportName(), 'ino'), cCode.textContent, 'text/plain');

    /* -------------------------------- import ----------------------------- */
    async function importFile(file) {
      if (!file) return;
      if (file.size > MAX_IMPORT) { toast(t('rtttl.fileTooBig'), 'err'); return; }
      try {
        const text = await file.text();
        // A .txt may hold several ringtones, one per line: we take the first.
        const line = text.split(/\r?\n/).map((l) => l.trim()).find((l) => l && l.includes(':')) || text.trim();
        stop();
        setText(line.slice(0, MAX_TEXT), { resetSettings: true });
        toast(t('rtttl.imported'));
      } catch { toast(t('rtttl.readFailed'), 'err'); }
    }

    const drop = h('div', {
      style: {
        display: 'grid', placeItems: 'center', gap: 'var(--sp-1)', padding: 'var(--sp-3)', textAlign: 'center',
        border: '2px dashed var(--border)', borderRadius: 'var(--r-lg)', background: 'var(--surface-2)', cursor: 'pointer',
      },
    }, h('span', { text: t('rtttl.dropHint'), style: { fontSize: '13px', color: 'var(--fg-dim)' } }));
    drop.addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', () => importFile(fileInput.files?.[0]));
    for (const ev of ['dragenter', 'dragover']) drop.addEventListener(ev, (e) => { e.preventDefault(); drop.style.borderColor = 'var(--accent)'; });
    for (const ev of ['dragleave', 'drop']) drop.addEventListener(ev, (e) => { e.preventDefault(); drop.style.borderColor = 'var(--border)'; });
    drop.addEventListener('drop', (e) => importFile(e.dataTransfer?.files?.[0]));

    /* -------------------------------- wiring ----------------------------- */
    area.addEventListener('input', () => {
      s.text = area.value;
      analyse();
    });

    root.addEventListener('sak:unmount', () => {
      stop();
      observer.disconnect();
      if (ctx) { ctx.close().catch(() => {}); ctx = null; gainNode = null; }
    });

    /* --------------------------------- view ------------------------------ */
    const wb = workbench({
      id: 'rtttl',
      sections: [
        { id: 'input', label: t('wb.sec.input'), icon: 'music', body: [
          field(t('rtttl.pickMelody'), melodySelect),
          drop, fileInput,
          h('p', { text: t('rtttl.sourceHint', { max: MAX_NAME, durations: DURATIONS.join(', ') }) })] },
        { id: 'options', label: t('wb.sec.options'), icon: 'settings', body: [h('div.wb-group-title', { text: t('rtttl.settings') }), 
          h('p', { text: t('rtttl.settingsHint') }),
          h('div.stack.tight', {}, field(t('rtttl.tempo'), bpmInput), h('div.row', {}, bpmChip)),
          h('div.stack.tight', {}, field(t('rtttl.transpose'), transInput), h('div.row', {}, transChip)),
          h('div.stack.tight', {}, field(t('rtttl.baseOctave'), octInput), h('div.row', {}, octChip)),
          h('div.stack.tight', {}, field(t('rtttl.volume'), gainInput), h('div.row', {}, gainChip)),
          field(t('rtttl.timbre'), waveSelect),
          h('label.switch', {}, piezoBox, h('span.track', {}, h('span.thumb')), h('span', { text: t('rtttl.piezo') })),
          h('div.row', {},
            h('button.btn', { type: 'button', icon: 'check', onclick: applyToText }, t('rtttl.apply')),
            h('button.btn.sm', { type: 'button', icon: 'refresh', onclick: resetSettings }, t('rtttl.resetSettings')))] },
        { id: 'export', label: t('wb.sec.export'), icon: 'download', body: [h('div.wb-group-title', { text: t('rtttl.exports') }), 
          h('div.stack.tight', {},
            h('button.btn.sm', { type: 'button', icon: 'download', onclick: exportTxt }, t('rtttl.exportTxt')),
            h('button.btn.sm', { type: 'button', icon: 'download', onclick: exportWav }, t('rtttl.exportWav')),
            h('button.btn.sm', { type: 'button', icon: 'download', onclick: exportMidi }, t('rtttl.exportMidi'))),
          wbGroup(t('rtttl.exportC'),
            field(t('rtttl.pin'), pinInput, t('rtttl.pinHint')),
            h('div.row', {},
              h('button.btn.sm', { type: 'button', icon: 'download', onclick: exportC }, t('rtttl.exportC')),
              h('button.btn.sm', { type: 'button', icon: 'copy', onclick: () => copy(cCode.textContent, t('rtttl.copied')) }, t('rtttl.copyC'))),
            cCode)] },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: [
          h('p', { text: t('rtttl.intro') }),
          h('p', { text: t('rtttl.note') })] },
      ],
      actions: [playBtn, stopBtn],
      stage: wbPanes(
        wbPane(t('rtttl.source'), area,
          h('button.btn.sm', { type: 'button', icon: 'copy', onclick: () => copy(area.value, t('rtttl.copied')) }, t('rtttl.copy')),
          summary),
        wbPane(t('rtttl.analysis'), h('div.rtttl-view', {}, canvas, noteInfo, issues))),
    });
    root.append(wb.el);

    analyse();
    showNote();
  },
};
