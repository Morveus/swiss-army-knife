/* MIDI monitor: what is this controller actually sending?

   Everything on screen serves that one question. The stream answers "what,
   from where, on which channel", and it always shows the decoded message and
   the raw bytes side by side — the decoding is what makes it usable, the hex
   is what makes it trustworthy, and a monitor that shows only one of the two
   is either a toy or a hex dump. The piano answers "which octave", which is
   the question a controller answers wrongly more often than any other. The
   controller bars answer "is this potentiometer clean", where a single jump is
   the whole diagnosis.

   Three things are treated as hostile: the messages (a device's firmware is
   not a specification), the port names (they come from the operating system)
   and the stored settings. None of them can throw here, and none of them
   becomes markup.

   The permission is the delicate part. Web MIDI is asked for on a click and
   never on mount; SysEx rides on a second, more sensitive permission, asked
   for only when the SysEx display is explicitly turned on. And on the way out,
   the notes this tool started are released, the panic is sent and every port
   is closed: leaving the tool silences the synthesiser, it does not merely
   hide the screen. */

import { h, field, download, toast, copy, toggleRow } from '../ui.js';
import { store } from '../store.js';
import { workbench, wbGroup } from '../workbench.js';
import { t, num } from '../i18n.js';
import { toCsv } from '../lib/csv.js';
import {
  CHANNELS, DEFAULTS, FILTER_TYPES, KEYBOARD_FROM, KEYBOARD_TO, LOG_LIMIT,
  appendLog, ccBytes, ccNameKey, clampChannel, clampData, clockBpm, csvRows,
  decode, errorKey, keyboardLayout, noteFrequency, noteInfo,
  noteOffBytes, noteOnBytes, normalizeSettings, panicBytes, parseHex,
  passes, portList, programBytes, stamp, toText, unsupportedKey,
} from '../lib/midi.js';

/** How many rows the stream keeps in the DOM. The log itself keeps more
    (`LOG_LIMIT`) for the export: rendering is throttled, capture is not. */
const DOM_ROWS = 400;
/** Clock pulses kept for the tempo estimate: one quarter note's worth, twice. */
const CLOCK_WINDOW = 48;

export default {
  id: 'midi-monitor',
  mount(root) {
    const { s } = store('tool.midi-monitor', { ...DEFAULTS, raw: '' });
    Object.assign(s, normalizeSettings(s));

    /* ------------------------------- state ------------------------------- */
    let access = null;              // MIDIAccess, or null
    let sysex = false;              // never persisted: a separate permission
    let inputs = [];                // sanitised descriptions, for display
    let outputs = [];
    let bound = new Set();          // ids of the inputs we listen to
    let opened = new Set();         // ports we opened, to close on the way out
    let log = [];                   // the bounded log, for the export
    let pending = [];               // messages awaiting the next frame
    let received = 0;               // everything captured, filters included
    let shown = 0;                  // what got through the filters
    let paused = false;
    let raf = 0;
    let mounted = true;
    let clockTimes = [];
    let activeNotes = new Map();    // `${channel}:${note}` → velocity
    let heldOut = new Map();        // notes *this tool* started, to release
    let ccValues = new Map();       // `${channel}:${cc}` → value
    let rateCount = 0;
    let rateAt = 0;
    let lastRate = 0;

    const support = unsupportedKey({
      secureContext: typeof isSecureContext === 'boolean' ? isSecureContext : true,
      hasRequestMIDIAccess: typeof navigator !== 'undefined' && typeof navigator.requestMIDIAccess === 'function',
    });

    const now = () => (globalThis.performance?.now ? performance.now() : Date.now());

    /* -------------------------------- DOM -------------------------------- */
    const status = h('div.row');
    const say = (text, kind = '') => status.replaceChildren(h('span.chip', { class: kind, text }));

    const live = h('div.midi-live', { role: 'status', hidden: true },
      h('span.midi-dot'), h('span', { text: t('midi.live') }));

    const startBtn = h('button.btn.primary', { type: 'button', icon: 'music', onclick: () => connect() }, t('midi.start'));
    const panicBtn = h('button.btn.danger', { type: 'button', icon: 'alert', onclick: () => panic() }, t('midi.panic'));

    const portsBox = h('div.stack.tight');
    const portsCard = wbGroup(t('midi.portsTitle'), portsBox);
    portsCard.hidden = true;

    /* ------------------------------ filters ------------------------------ */
    const channelSel = h('select', { 'aria-label': t('midi.channel') },
      h('option', { value: 'all', selected: s.channel === 'all', text: t('midi.allChannels') }),
      ...CHANNELS.map((c) => h('option', { value: String(c), selected: s.channel === c, text: t('midi.channelN', { n: c }) })));

    const portSel = h('select', { 'aria-label': t('midi.portFilter') });

    const typeChips = h('div.row.midi-types');
    function drawTypeChips() {
      typeChips.replaceChildren(...FILTER_TYPES.map((type) => {
        const on = s.types.includes(type);
        return h('button.chip.midi-chip', {
          type: 'button', 'aria-pressed': String(on), class: on ? 'accent' : '',
          text: t(`midi.type.${type}`),
          onclick: () => {
            s.types = on ? s.types.filter((x) => x !== type) : [...s.types, type];
            if (s.types.length === 0) s.types = [...FILTER_TYPES];
            drawTypeChips();
            redrawStream();
          },
        });
      }));
    }

    const clockRow = toggleRow(t('midi.hideClock'), s, 'hideClock', () => redrawStream());
    const keyboardRow = toggleRow(t('midi.showKeyboard'), s, 'keyboard', () => { keyboardCard.hidden = !s.keyboard; });
    const scrollRow = toggleRow(t('midi.autoScroll'), s, 'autoScroll');

    const sysexInput = h('input', { type: 'checkbox', onchange: (e) => setSysex(e.target.checked) });
    const sysexRow = h('label.switch', {}, sysexInput, h('span.track', {}, h('span.thumb')), h('span', { text: t('midi.sysex') }));

    /* ------------------------------- counters ---------------------------- */
    const countChip = h('span.chip');
    const shownChip = h('span.chip');
    const rateChip = h('span.chip');
    const bpmChip = h('span.chip', { hidden: true });
    const counters = h('div.row.midi-facts', {}, countChip, shownChip, rateChip, bpmChip);

    /* -------------------------------- stream ----------------------------- */
    const rows = h('div.midi-rows', { role: 'log', 'aria-live': 'off' });
    const streamBox = h('div.midi-stream', {},
      h('div.midi-row.midi-head', {},
        h('span', { text: t('midi.colTime') }),
        h('span', { text: t('midi.colPort') }),
        h('span', { text: t('midi.colChannel') }),
        h('span', { text: t('midi.colMessage') }),
        h('span', { text: t('midi.colDetail') }),
        h('span', { text: t('midi.colHex') })),
      rows);

    const pauseBtn = h('button.btn', { type: 'button', icon: 'pause', onclick: () => setPaused(!paused) }, t('midi.pause'));
    const clearBtn = h('button.btn.ghost', { type: 'button', icon: 'trash', onclick: () => clearLog() }, t('midi.clear'));
    const copyBtn = h('button.btn.ghost', { type: 'button', icon: 'copy', onclick: () => exportCopy() }, t('midi.copy'));
    const txtBtn = h('button.btn.ghost', { type: 'button', icon: 'download', onclick: () => exportText() }, t('midi.exportTxt'));
    const csvBtn = h('button.btn.ghost', { type: 'button', icon: 'download', onclick: () => exportCsv() }, t('midi.exportCsv'));

    /* ------------------------------- keyboard ---------------------------- */
    const keys = h('div.midi-keys');
    const keyNodes = new Map();
    const noteChip = h('span.chip', { text: t('midi.noNote') });
    const keyboardCard = wbGroup(t('midi.keyboardTitle'),
      h('div.row', {}, noteChip, h('span.chip', { text: t('midi.pitchNotation') })),
      keys);

    function drawKeyboard() {
      const { keys: layout } = keyboardLayout(KEYBOARD_FROM, KEYBOARD_TO);
      keyNodes.clear();
      keys.replaceChildren(...layout.map((k) => {
        const node = h(`span.midi-key${k.black ? '.black' : ''}`, {
          style: { left: `${k.x}%`, width: `${k.w}%` },
          title: `${k.label} · ${k.note}`,
        });
        keyNodes.set(k.note, node);
        return node;
      }));
    }

    /* ---------------------------------- CC ------------------------------- */
    const ccBox = h('div.stack.tight');
    const ccCard = h('div.stack', {}, h('p.midi-hint', { text: t('midi.ccIntro') }), ccBox);
    const ccNodes = new Map();

    /* --------------------------------- send ------------------------------ */
    const outSel = h('select', { 'aria-label': t('midi.outPort') });
    const sendChannelSel = h('select', { 'aria-label': t('midi.sendChannel') },
      ...CHANNELS.map((c) => h('option', { value: String(c), selected: s.sendChannel === c, text: t('midi.channelN', { n: c }) })));
    sendChannelSel.addEventListener('change', () => { s.sendChannel = clampChannel(sendChannelSel.value); });

    const numberInput = (key, min, max, onchange) => {
      const input = h('input.midi-num', {
        type: 'number', min: String(min), max: String(max), step: '1', value: String(s[key]),
        onchange: (e) => {
          const v = clampData(e.target.value, DEFAULTS[key]);
          s[key] = v;
          e.target.value = String(v);
          onchange?.(v);
        },
      });
      return input;
    };

    const noteInput = numberInput('sendNote', 0, 127, () => refreshNoteHint());
    const velInput = numberInput('sendVelocity', 0, 127);
    const noteHint = h('span.chip');
    const noteBtn = h('button.btn.primary', { type: 'button', icon: 'play' }, t('midi.sendNote'));
    let pointerHeld = false;
    let clickOff = 0;
    noteBtn.addEventListener('pointerdown', () => { pointerHeld = true; startNote(); });
    for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) {
      noteBtn.addEventListener(ev, () => { if (pointerHeld) { pointerHeld = false; releaseNote(); } });
    }
    // Enter, Space or an assistive technology produce a click and no pointer
    // event at all: without this the button would be silent for anyone not
    // using a mouse — and a note started that way must still be released.
    noteBtn.addEventListener('click', () => {
      if (pointerHeld) return;
      startNote();
      clearTimeout(clickOff);
      clickOff = setTimeout(() => { clickOff = 0; releaseNote(); }, 400);
    });

    const ccInput = numberInput('sendController', 0, 127, () => refreshCcHint());
    const ccValueInput = numberInput('sendValue', 0, 127);
    const ccHint = h('span.chip');
    const ccSendBtn = h('button.btn', { type: 'button', icon: 'forward', onclick: () => sendBytes(ccBytes(s.sendChannel, s.sendController, s.sendValue)) }, t('midi.sendCc'));

    const progInput = numberInput('sendProgram', 0, 127);
    const progBtn = h('button.btn', { type: 'button', icon: 'forward', onclick: () => sendBytes(programBytes(s.sendChannel, s.sendProgram)) }, t('midi.sendProgram'));

    const rawInput = h('input', { type: 'text', spellcheck: 'false', autocomplete: 'off', placeholder: '90 3C 64', value: String(s.raw ?? '').slice(0, 512), oninput: () => { s.raw = rawInput.value; } });
    const rawBtn = h('button.btn', { type: 'button', icon: 'forward', onclick: () => sendRaw() }, t('midi.sendRaw'));

    const sendCard = h('div.stack', {},
      h('p.midi-hint', { text: t('midi.sendIntro') }),
      field(t('midi.outPort'), outSel, t('midi.outPortHint')),
      field(t('midi.sendChannel'), sendChannelSel),
      h('div.stack.tight', {},
        h('div.row.midi-send-row', {},
          field(t('midi.note'), noteInput), field(t('midi.velocity'), velInput), noteBtn, noteHint),
        h('div.row.midi-send-row', {},
          field(t('midi.controller'), ccInput), field(t('midi.value'), ccValueInput), ccSendBtn, ccHint),
        h('div.row.midi-send-row', {},
          field(t('midi.program'), progInput), progBtn),
        h('div.row.midi-send-row', {},
          field(t('midi.raw'), rawInput, t('midi.rawHint')), rawBtn)));
    sendCard.hidden = true;

    const filtersGroup = wbGroup(t('midi.filtersTitle'),
      field(t('midi.channel'), channelSel),
      field(t('midi.portFilter'), portSel),
      typeChips,
      h('div.stack.tight', {}, clockRow, keyboardRow, scrollRow, sysexRow),
      h('p.midi-hint', { text: t('midi.sysexWarn') }));
    filtersGroup.hidden = true;
    const exportGroup = h('div.stack', { hidden: true },
      h('div.stack.tight', {}, copyBtn, txtBtn, csvBtn, clearBtn));
    const streamWrap = h('div.midi-stage-stream', { hidden: true }, counters, streamBox);
    const idleRail = [0, 1, 2, 3].map(() => h('p', { text: t('midi.idleRail') }));
    const idleStage = h('div.wb-empty', { role: 'button', tabindex: '0', onclick: () => connect() },
      h('span.wb-empty-icon', { icon: 'music' }),
      h('strong', { text: t('midi.start') }),
      h('span.wb-empty-hint', { text: t('midi.intro') }));
    const controls = [filtersGroup, exportGroup, streamWrap, pauseBtn];

    /* ------------------------------- access ------------------------------ */
    async function connect(withSysex = sysex) {
      if (support) { say(t(support), 'danger'); return; }
      say(t('midi.asking'));
      let granted = null;
      try {
        granted = await navigator.requestMIDIAccess({ sysex: !!withSysex });
      } catch (err) {
        say(t(errorKey(err)), 'danger');
        sysexInput.checked = sysex;
        return;
      }
      if (!mounted) { releaseAccess(granted); return; }
      releaseAccess(access);
      access = granted;
      sysex = !!withSysex;
      sysexInput.checked = sysex;
      access.onstatechange = () => { if (mounted) refreshPorts(); };
      refreshPorts();
      startBtn.hidden = true;
      live.hidden = false;
      for (const c of controls) c.hidden = false;
      for (const n of idleRail) n.hidden = true;
      idleStage.hidden = true;
      portsCard.hidden = false;
      sendCard.hidden = false;
      keyboardCard.hidden = !s.keyboard;
      ccCard.hidden = false;
      panicBtn.hidden = false;
      say(t(sysex ? 'midi.runningSysex' : 'midi.running'), 'ok');
      tick();
    }

    function setSysex(on) {
      // The SysEx permission is a different one, and a stricter one: it is
      // asked for here and nowhere else, and only because the switch was moved.
      if (!access) { sysex = !!on; sysexInput.checked = sysex; return; }
      connect(!!on);
    }

    function releaseAccess(a) {
      if (!a) return;
      try { a.onstatechange = null; } catch { /* already gone */ }
      for (const port of portsOf(a, 'inputs')) {
        try { port.onmidimessage = null; } catch { /* already gone */ }
      }
      for (const id of opened) {
        const port = findPort(a, id);
        try { port?.close?.(); } catch { /* already closed */ }
      }
      opened = new Set();
      bound = new Set();
    }

    function portsOf(a, which) {
      const map = a && a[which];
      if (!map) return [];
      try { return [...map].map((e) => (Array.isArray(e) ? e[1] : e)); } catch { return []; }
    }

    function findPort(a, id) {
      for (const which of ['inputs', 'outputs']) {
        for (const p of portsOf(a, which)) if (p && p.id === id) return p;
      }
      return null;
    }

    function refreshPorts() {
      if (!access) return;
      inputs = portList(portsOf(access, 'inputs'), 'input', (n) => t('midi.portN', { n }));
      outputs = portList(portsOf(access, 'outputs'), 'output', (n) => t('midi.portN', { n }));

      for (const port of portsOf(access, 'inputs')) {
        if (!port || bound.has(port.id)) continue;
        try {
          port.onmidimessage = onMessage;
          bound.add(port.id);
          opened.add(port.id);
          // `open()` is implicit once a handler is set, but asking for it makes
          // the failure — a port another application holds — visible.
          const opening = port.open?.();
          opening?.catch?.(() => {
            if (mounted) say(t('midi.errPortBusy', { name: sanitizedName(port) }), 'danger');
          });
        } catch { /* a port that refuses stays silent; the list still shows it */ }
      }

      drawPorts();
      drawPortFilter();
      drawOutputs();
    }

    const sanitizedName = (port) => {
      const hit = [...inputs, ...outputs].find((p) => p.id === port?.id);
      return hit ? hit.name : t('midi.portN', { n: 1 });
    };

    function drawPorts() {
      const group = (title, list, emptyKey) => h('div.stack.tight', {},
        h('strong.midi-group', { text: title }),
        list.length === 0
          ? h('p.midi-hint', { text: t(emptyKey) })
          : h('div.stack.tight', {}, ...list.map((p) => h('div.row.midi-port', {},
            h('span.chip', { class: p.state === 'connected' ? 'ok' : 'danger', text: t(`midi.state.${p.state}`) }),
            h('strong', { text: p.name }),
            p.manufacturer ? h('span.chip', { text: p.manufacturer }) : null,
            h('span.chip', { text: t(`midi.conn.${p.connection}`) })))));
      portsBox.replaceChildren(
        group(t('midi.inputs'), inputs, 'midi.noInput'),
        group(t('midi.outputs'), outputs, 'midi.noOutput'));
    }

    function drawPortFilter() {
      const current = s.portId;
      portSel.replaceChildren(
        h('option', { value: 'all', selected: current === 'all', text: t('midi.allPorts') }),
        ...inputs.map((p) => h('option', { value: p.id, selected: current === p.id, text: p.name })));
      if (!inputs.some((p) => p.id === current)) s.portId = 'all';
    }

    function drawOutputs() {
      const current = outSel.value;
      outSel.replaceChildren(...(outputs.length
        ? outputs.map((p) => h('option', { value: p.id, selected: p.id === current, text: p.name }))
        : [h('option', { value: '', text: t('midi.noOutput') })]));
      const usable = outputs.length > 0;
      for (const b of [noteBtn, ccSendBtn, progBtn, rawBtn, panicBtn]) b.disabled = !usable;
    }

    /* ------------------------------ messages ----------------------------- */
    function onMessage(event) {
      if (!mounted) return;
      received += 1;
      rateCount += 1;
      const msg = decode(event?.data);
      if (msg.kind === 'clock') {
        clockTimes.push(Number(event?.timeStamp) || now());
        if (clockTimes.length > CLOCK_WINDOW) clockTimes.shift();
      }
      if (paused) return;
      const portId = typeof event?.target?.id === 'string' ? event.target.id : '';
      const hit = inputs.find((p) => p.id === portId);
      pending.push({
        msg: { ...msg, portId },
        port: hit ? hit.name : t('midi.unknownPort'),
        time: stamp(new Date()),
      });
      // A device that floods must not be allowed to grow this queue without
      // bound between two frames: capture keeps counting, the queue does not.
      if (pending.length > LOG_LIMIT) pending.splice(0, pending.length - LOG_LIMIT);
    }

    function tick() {
      raf = requestAnimationFrame(tick);
      const at = now();
      if (at - rateAt >= 1000) {
        lastRate = Math.round((rateCount * 1000) / (at - rateAt));
        rateCount = 0;
        rateAt = at;
      }
      if (pending.length) flush();
      refreshCounters();
    }

    function flush() {
      const batch = pending;
      pending = [];
      const fragment = document.createDocumentFragment();
      let added = 0;
      for (const item of batch) {
        const entry = describe(item);
        log = appendLog(log, entry);
        applyState(item.msg);
        if (!passes(item.msg, s)) continue;
        shown += 1;
        fragment.appendChild(rowNode(entry, item.msg));
        added += 1;
      }
      if (added) {
        rows.appendChild(fragment);
        while (rows.childElementCount > DOM_ROWS) rows.removeChild(rows.firstChild);
        if (s.autoScroll) rows.scrollTop = rows.scrollHeight;
      }
      drawCc();
    }

    /** A decoded message turned into the six columns, translated once. */
    function describe(item) {
      const m = item.msg;
      return {
        time: item.time,
        port: item.port,
        portId: m.portId,
        channel: m.channel ?? '',
        kind: t(`midi.msg.${m.kind}`),
        detail: detailOf(m),
        hex: m.hex,
        valid: m.valid,
        realtime: m.realtime,
        kindId: m.kind,
      };
    }

    function detailOf(m) {
      const d = m.data || {};
      switch (m.kind) {
        case 'noteOn':
        case 'noteOff': {
          const info = noteInfo(d.note);
          if (!info) return '';
          const parts = [`${info.label} (${d.note})`, t('midi.velN', { n: d.velocity })];
          if (d.zeroVelocity) parts.push(t('midi.zeroVelocity'));
          return parts.join(' · ');
        }
        case 'controlChange': {
          const key = ccNameKey(d.controller);
          const name = key ? t(key) : t('midi.ccUnnamed');
          return `CC ${d.controller} · ${name} · ${d.value}`;
        }
        case 'programChange': return t('midi.programN', { n: d.program });
        case 'channelPressure': return t('midi.pressureN', { n: d.pressure });
        case 'polyAftertouch': {
          const info = noteInfo(d.note);
          return `${info ? info.label : d.note} · ${t('midi.pressureN', { n: d.pressure })}`;
        }
        case 'pitchBend': return t('midi.bendN', { n: d.bend, raw: d.raw14 });
        case 'sysex': return t('midi.sysexN', { id: d.manufacturer || '-', n: d.length });
        case 'songPosition': return t('midi.beatsN', { n: d.beats });
        case 'songSelect': return t('midi.songN', { n: d.song });
        case 'timecode': return t('midi.frameN', { n: d.frame });
        default: return '';
      }
    }

    function rowNode(entry, msg) {
      return h('div.midi-row', { class: msg.valid ? '' : 'bad', dataset: { kind: entry.kindId } },
        h('span.midi-time', { text: entry.time }),
        h('span.midi-port', { text: entry.port, title: entry.port }),
        h('span.midi-ch', { text: entry.channel === '' ? '-' : String(entry.channel) }),
        h('span.midi-kind', { text: entry.kind }),
        h('span.midi-detail', { text: entry.detail || (msg.valid ? '' : t('midi.malformed')) }),
        h('span.midi-hex', { text: entry.hex }));
    }

    /** The piano and the bars follow every message, filtered or not: hiding
        the clock must not hide a note. */
    function applyState(m) {
      const d = m.data || {};
      if (m.kind === 'noteOn') {
        activeNotes.set(`${m.channel}:${d.note}`, d.velocity);
        lightKey(d.note, true);
        const info = noteInfo(d.note);
        if (info) noteChip.textContent = t('midi.lastNote', { label: info.label, n: d.note, hz: noteFrequency(d.note), v: d.velocity });
      } else if (m.kind === 'noteOff') {
        activeNotes.delete(`${m.channel}:${d.note}`);
        // The same note may be held on another channel: it stays lit.
        if (![...activeNotes.keys()].some((k) => k.endsWith(`:${d.note}`))) lightKey(d.note, false);
      } else if (m.kind === 'controlChange') {
        ccValues.set(`${m.channel}:${d.controller}`, d.value);
        if (d.controller === 123 || d.controller === 120) allKeysOff();
      } else if (m.kind === 'reset' || m.kind === 'stop') {
        allKeysOff();
      }
    }

    function lightKey(note, on) {
      const node = keyNodes.get(note);
      if (node) node.classList.toggle('on', !!on);
    }

    function allKeysOff() {
      activeNotes.clear();
      for (const node of keyNodes.values()) node.classList.remove('on');
    }

    function drawCc() {
      if (ccValues.size === 0) {
        if (ccNodes.size || !ccBox.firstChild) {
          ccNodes.clear();
          ccBox.replaceChildren(h('p.midi-hint', { text: t('midi.ccEmpty') }));
        }
        return;
      }
      const wanted = [...ccValues.keys()].sort((a, b) => {
        const [ac, an] = a.split(':').map(Number);
        const [bc, bn] = b.split(':').map(Number);
        return ac - bc || an - bn;
      });
      if (wanted.length !== ccNodes.size || wanted.some((k) => !ccNodes.has(k))) {
        ccNodes.clear();
        ccBox.replaceChildren(...wanted.map((key) => {
          const [ch, cc] = key.split(':').map(Number);
          const nameKey = ccNameKey(cc);
          const fill = h('span.midi-bar-fill');
          const value = h('span.midi-bar-value');
          ccNodes.set(key, { fill, value });
          return h('div.midi-bar-row', {},
            h('span.midi-bar-label', { text: `${t('midi.channelShort', { n: ch })} · CC ${cc}${nameKey ? ` · ${t(nameKey)}` : ''}` }),
            h('span.midi-bar', {}, fill),
            value);
        }));
      }
      for (const [key, node] of ccNodes) {
        const v = ccValues.get(key) ?? 0;
        node.fill.style.width = `${(v / 127) * 100}%`;
        node.value.textContent = String(v);
      }
    }

    function refreshCounters() {
      countChip.textContent = t('midi.received', { n: num(received) });
      shownChip.textContent = t('midi.shownN', { n: num(shown) });
      rateChip.textContent = t('midi.rate', { n: num(lastRate) });
      const bpm = clockBpm(clockTimes);
      bpmChip.hidden = bpm === null;
      if (bpm !== null) bpmChip.textContent = t('midi.bpm', { n: bpm.toFixed(1) });
    }

    function setPaused(on) {
      paused = !!on;
      pauseBtn.textContent = paused ? t('midi.resume') : t('midi.pause');
      live.hidden = paused || !access;
      if (paused) say(t('midi.paused'));
      else if (access) say(t(sysex ? 'midi.runningSysex' : 'midi.running'), 'ok');
    }

    function clearLog() {
      log = [];
      pending = [];
      received = 0;
      shown = 0;
      clockTimes = [];
      ccValues.clear();
      ccNodes.clear();
      rows.replaceChildren();
      allKeysOff();
      noteChip.textContent = t('midi.noNote');
      drawCc();
      refreshCounters();
    }

    /** The filters changed: the stream is redrawn from the log rather than
        waiting for the next message, which may never come. */
    function redrawStream() {
      const visible = log.filter((e) => passes({
        kind: e.kindId, channel: e.channel === '' ? null : e.channel, portId: e.portId, realtime: e.realtime,
      }, s));
      shown = visible.length;
      const tail = visible.slice(-DOM_ROWS);
      rows.replaceChildren(...tail.map((e) => rowNode(e, { valid: e.valid })));
      if (s.autoScroll) rows.scrollTop = rows.scrollHeight;
      refreshCounters();
    }

    /* -------------------------------- export ----------------------------- */
    const exportEntries = () => log.map((e) => ({
      time: e.time, port: e.port, channel: e.channel, kind: e.kind, detail: e.detail, hex: e.hex,
    }));

    const HEADER = () => [t('midi.colTime'), t('midi.colPort'), t('midi.colChannel'), t('midi.colMessage'), t('midi.colDetail'), t('midi.colHex')];

    function exportCopy() {
      if (!log.length) { toast(t('midi.nothingToExport'), 'err'); return; }
      copy(toText(exportEntries()));
    }
    function exportText() {
      if (!log.length) { toast(t('midi.nothingToExport'), 'err'); return; }
      download(t('midi.fileTxt'), toText(exportEntries()), 'text/plain;charset=utf-8');
    }
    function exportCsv() {
      if (!log.length) { toast(t('midi.nothingToExport'), 'err'); return; }
      download(t('midi.fileCsv'), toCsv(csvRows(exportEntries(), HEADER())), 'text/csv;charset=utf-8');
    }

    /* --------------------------------- send ------------------------------ */
    function currentOutput() {
      if (!access) return null;
      const id = outSel.value;
      for (const p of portsOf(access, 'outputs')) if (p && p.id === id) return p;
      return null;
    }

    function sendBytes(bytes, quiet = false) {
      const port = currentOutput();
      if (!port) { toast(t('midi.noOutput'), 'err'); return false; }
      try {
        port.open?.();
        opened.add(port.id);
        port.send(bytes);
      } catch {
        toast(t('midi.errSend'), 'err');
        return false;
      }
      if (!quiet) toast(t('midi.sent'));
      return true;
    }

    function startNote() {
      const ch = clampChannel(s.sendChannel);
      const note = clampData(s.sendNote, DEFAULTS.sendNote);
      if (heldOut.has(`${ch}:${note}`)) return;
      if (sendBytes(noteOnBytes(ch, note, s.sendVelocity), true)) heldOut.set(`${ch}:${note}`, true);
    }

    function releaseNote() {
      for (const key of [...heldOut.keys()]) {
        const [ch, note] = key.split(':').map(Number);
        sendBytes(noteOffBytes(ch, note), true);
        heldOut.delete(key);
      }
    }

    function sendRaw() {
      const parsed = parseHex(rawInput.value);
      if (parsed.errorKey) { toast(t(parsed.errorKey, parsed.params || {}), 'err'); return; }
      sendBytes(parsed.bytes);
    }

    /** All sound off, all notes off, controllers reset — on every channel and
        every output. Always reachable, because a stuck note is an emergency. */
    function panic(quiet = false) {
      if (!access) return;
      heldOut.clear();
      let sent = 0;
      for (const port of portsOf(access, 'outputs')) {
        for (const bytes of panicBytes()) {
          try { port.send(bytes); sent += 1; } catch { /* a closed or busy port */ }
        }
      }
      allKeysOff();
      if (!quiet) toast(sent ? t('midi.panicSent') : t('midi.noOutput'), sent ? '' : 'err');
    }

    /* -------------------------------- hints ------------------------------ */
    function refreshNoteHint() {
      const info = noteInfo(clampData(s.sendNote, DEFAULTS.sendNote));
      noteHint.textContent = info ? `${info.label} · ${noteFrequency(info.note)} Hz` : '';
    }
    function refreshCcHint() {
      const key = ccNameKey(clampData(s.sendController, DEFAULTS.sendController));
      ccHint.textContent = key ? t(key) : t('midi.ccUnnamed');
    }

    /* ------------------------------- wiring ------------------------------ */
    channelSel.addEventListener('change', () => {
      s.channel = channelSel.value === 'all' ? 'all' : clampChannel(channelSel.value);
      redrawStream();
    });
    portSel.addEventListener('change', () => { s.portId = portSel.value; redrawStream(); });

    root.addEventListener('sak:unmount', () => {
      mounted = false;
      if (raf) { cancelAnimationFrame(raf); raf = 0; }
      // Order matters: release what we started, then silence everything, then
      // close. A port closed first would swallow the note-offs.
      clearTimeout(clickOff);
      releaseNote();
      panic(true);
      releaseAccess(access);
      access = null;
    });

    /* ------------------------------- layout ------------------------------ */
    drawKeyboard();
    drawTypeChips();
    drawCc();
    refreshNoteHint();
    refreshCcHint();
    refreshCounters();
    keyboardCard.hidden = true;
    ccCard.hidden = true;
    panicBtn.hidden = true;
    pauseBtn.hidden = true;
    if (support) say(t(support), 'danger');

    const wb = workbench({
      id: 'midi-monitor',
      sections: [
        { id: 'filters', label: t('midi.secFilters'), icon: 'filter', body: [idleRail[0], portsCard, filtersGroup] },
        { id: 'send', label: t('midi.secSend'), icon: 'forward', body: [h('div.wb-group-title', { text: t('midi.sendTitle') }), idleRail[1], sendCard] },
        { id: 'cc', label: t('midi.secCc'), icon: 'activity', body: [h('div.wb-group-title', { text: t('midi.ccTitle') }), idleRail[2], ccCard] },
        { id: 'export', label: t('wb.sec.export'), icon: 'download', body: [idleRail[3], exportGroup] },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: [
          h('p', { text: t('midi.intro') }),
          h('p', { text: t('midi.footnote') })] },
      ],
      actions: [startBtn, pauseBtn, panicBtn],
      stage: h('div.midi-stage', {}, idleStage, keyboardCard, streamWrap),
      bar: [live, status],
    });
    root.append(wb.el);
  },
};
