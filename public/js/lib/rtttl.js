/* RTTTL — Ring Tone Text Transfer Language, the one-line melody format of the
   monophonic Nokia ringtone, still used to describe a tune for a buzzer on a
   microcontroller board.

       NomDeLaMelodie:d=4,o=5,b=63:8e6,8d6,f#,g#,8c#6,8b,d,e,8b,8a,c#,e,2a

   Three sections separated by colons: the name, the defaults (duration,
   octave, beats per minute), then the notes.

   Two rules govern everything here:

   - **Lenient when reading, strict when writing.** Ringtones in the wild omit
     the name, write `h` for `b`, use `_` for the sharp, or put the duration
     after the note. All of that is accepted — and every such reading is
     *reported* as a warning, at its position, rather than corrected in
     silence. What `format()` writes back is always the canonical form.
   - **Everything is located.** An error carries the offset and length of the
     fragment that caused it, so the interface can point at it in the text. An
     analyser that answers "invalid" without saying where is useless.

   The module is pure: no DOM, no network, no AudioContext. The tool renders,
   the library computes. */

import { t } from '../i18n.js';
import { encodeWav } from './audio.js';

/* -------------------------------- Constants ------------------------------- */

/** Defaults of the original specification, applied when a section omits them. */
export const SPEC_DEFAULTS = Object.freeze({ d: 4, o: 6, b: 63 });

/** The durations the specification allows: 1 = whole … 32 = thirty-second. */
export const DURATIONS = Object.freeze([1, 2, 4, 8, 16, 32]);

/** Octaves 4 to 7 are the specification; 1 to 9 stay playable, with a warning. */
export const SPEC_OCTAVES = Object.freeze({ min: 4, max: 7 });
export const OCTAVES = Object.freeze({ min: 1, max: 9 });

export const BPM = Object.freeze({ min: 10, max: 900 });

/** The original specification caps the name at ten characters. We report it. */
export const MAX_NAME = 10;

/* Hostile input is bounded: a pasted megabyte must not freeze the tab. */
export const MAX_TEXT = 64 * 1024;
export const MAX_NOTES = 4096;
export const MAX_RENDER_MS = 10 * 60 * 1000;

/** Semitone offset of each note name inside its octave. */
export const NOTE_OFFSET = Object.freeze({
  c: 0, 'c#': 1, d: 2, 'd#': 3, e: 4, f: 5, 'f#': 6, g: 7, 'g#': 8, a: 9, 'a#': 10, b: 11,
});

/** Sharp spelling of every semitone, used when writing back. */
export const SEMITONES = Object.freeze(['c', 'c#', 'd', 'd#', 'e', 'f', 'f#', 'g', 'g#', 'a', 'a#', 'b']);

/** Flat spellings accepted on reading, mapped onto their sharp equivalent. */
const FLATS = Object.freeze({ db: 'c#', eb: 'd#', gb: 'f#', ab: 'g#', bb: 'a#', cb: 'b', fb: 'e' });

export const WAVES = Object.freeze(['square', 'sine', 'triangle', 'sawtooth']);

/* --------------------------------- Pitches -------------------------------- */

/**
 * MIDI number of a note. RTTTL octaves are the scientific ones: a4 = 440 Hz,
 * which is what every buzzer library assumes (`notes[(scale - 4) * 12 + n]`).
 */
export function midiOf(name, octave) {
  const offset = NOTE_OFFSET[name];
  if (offset === undefined) return null;
  return 12 * (octave + 1) + offset;
}

/** Equal temperament, a4 = 440 Hz. Rounded to the centihertz: buzzers do not care. */
export function freqOf(midi) {
  if (!Number.isFinite(midi)) return 0;
  return Math.round(440 * (2 ** ((midi - 69) / 12)) * 100) / 100;
}

/** Splits a MIDI number back into an RTTTL note name and octave. */
export function noteOf(midi) {
  const n = Math.round(midi);
  return { name: SEMITONES[((n % 12) + 12) % 12], octave: Math.floor(n / 12) - 1 };
}

/** Milliseconds of one note: a whole note lasts four beats. */
export function noteMs(duration, dotted, bpm) {
  const beat = 60000 / bpm;
  return (beat * 4 / duration) * (dotted ? 1.5 : 1);
}

/* --------------------------------- Reading -------------------------------- */

const issue = (code, pos, len, params) => ({ code, pos, len, ...(params ? { params } : {}) });

/** Splits on a separator while keeping each piece's offset in the source. */
function pieces(text, sep, base = 0) {
  const out = [];
  let start = 0;
  for (;;) {
    const at = text.indexOf(sep, start);
    const end = at === -1 ? text.length : at;
    out.push({ raw: text.slice(start, end), pos: base + start });
    if (at === -1) return out;
    start = at + sep.length;
  }
}

/** Trims a located piece, keeping the offset of what is left. */
function trimPiece(piece) {
  const lead = piece.raw.length - piece.raw.replace(/^\s+/, '').length;
  const body = piece.raw.trim();
  return { raw: body, pos: piece.pos + lead, len: body.length };
}

const isInt = (s) => /^\d{1,4}$/.test(s);

/* A standard token: an optional duration, the note, an optional sharp, an
   optional octave, and a dot which may sit on either side of the octave. */
const STD = /^(\d{1,2})?(\.)?([a-hp])(#|_)?(\.)?(\d)?(\.)?$/i;
/* Dialect: the octave comes first, the duration last (`e5.16`, `e516`). */
const ALT_OCT = /^([a-hp])(#|_)?(\d)(\.)?(\d{1,2})(\.)?$/i;
/* Dialect: no octave, the duration written after the note (`e16`). */
const ALT_DUR = /^([a-hp])(#|_)?(\.)?(\d{1,2})(\.)?$/i;
/* A flat, accepted on reading only (`ab5`, `8bb6`). */
const FLAT = /^(\d{1,2})?([a-g])b(\.)?(\d)?(\.)?$/i;

/**
 * Reads one note token, already trimmed and located.
 * Returns `{ note, warnings, errors }`; `note` is null when nothing could be read.
 */
function readNote(piece, defaults) {
  const { raw, pos, len } = piece;
  const warnings = [];
  const errors = [];
  const at = (code, params) => issue(code, pos, len, params);

  const inner = raw.replace(/\s+/g, '');
  if (inner !== raw && inner) warnings.push(at('spaces'));
  if (!inner) { errors.push(at('emptyNote')); return { note: null, warnings, errors }; }

  let name = null; let sharp = ''; let dur = ''; let oct = ''; let dotted = false;

  const std = STD.exec(inner);
  const flat = std ? null : FLAT.exec(inner);
  /* Two dialects remain, and `e16` fits both: an octave 1 followed by a stray
     `6`, or the duration 16 written after the note. We keep whichever reading
     yields a duration the format allows — the second one, here. */
  let altDur = (std || flat) ? null : ALT_DUR.exec(inner);
  let altOct = (std || flat || (altDur && DURATIONS.includes(Number(altDur[4])))) ? null : ALT_OCT.exec(inner);
  if (altOct) altDur = null;

  if (std) {
    dur = std[1] || ''; name = std[3]; sharp = std[4] || ''; oct = std[6] || '';
    dotted = Boolean(std[2] || std[5] || std[7]);
  } else if (flat) {
    dur = flat[1] || ''; name = flat[2]; oct = flat[4] || '';
    dotted = Boolean(flat[3] || flat[5]);
    const spelled = `${name.toLowerCase()}b`;
    const sharpName = FLATS[spelled];
    warnings.push(at('flat', { written: spelled, read: sharpName }));
    name = sharpName.charAt(0);
    sharp = sharpName.length > 1 ? '#' : '';
  } else if (altDur) {
    name = altDur[1]; sharp = altDur[2] || ''; dur = altDur[4] || '';
    dotted = Boolean(altDur[3] || altDur[5]);
    warnings.push(at('durationLast', { written: inner }));
  } else if (altOct) {
    name = altOct[1]; sharp = altOct[2] || ''; oct = altOct[3] || ''; dur = altOct[5] || '';
    dotted = Boolean(altOct[4] || altOct[6]);
    warnings.push(at('durationLast', { written: inner }));
  } else {
    errors.push(at('badNote', { written: raw.slice(0, 24) }));
    return { note: null, warnings, errors };
  }

  name = name.toLowerCase();
  if (name === 'h') { warnings.push(at('germanB')); name = 'b'; }
  if (sharp === '_') { warnings.push(at('underscore')); sharp = '#'; }

  const rest = name === 'p';
  if (rest && sharp) { errors.push(at('sharpRest')); sharp = ''; }

  const full = rest ? 'p' : name + sharp;
  if (!rest && NOTE_OFFSET[full] === undefined) {
    errors.push(at('noSharp', { written: full }));
    return { note: null, warnings, errors };
  }

  let duration = defaults.d;
  if (dur) {
    const value = Number(dur);
    if (!DURATIONS.includes(value)) errors.push(at('badDuration', { written: dur, allowed: DURATIONS.join(', ') }));
    else duration = value;
  }

  let octave = defaults.o;
  if (oct) {
    const value = Number(oct);
    if (value < OCTAVES.min || value > OCTAVES.max) {
      errors.push(at('octaveRange', { written: oct, min: OCTAVES.min, max: OCTAVES.max }));
    } else {
      octave = value;
      if (value < SPEC_OCTAVES.min || value > SPEC_OCTAVES.max) {
        warnings.push(at('octaveUnusual', { written: oct, min: SPEC_OCTAVES.min, max: SPEC_OCTAVES.max }));
      }
    }
  }
  if (rest && oct) warnings.push(at('octaveOnRest'));

  const midi = rest ? null : midiOf(full, octave);
  return {
    note: {
      pos, len, raw, rest, name: full, octave, duration, dotted, midi,
      freq: rest ? 0 : freqOf(midi),
      explicitDuration: Boolean(dur), explicitOctave: Boolean(oct),
    },
    warnings,
    errors,
  };
}

/** Reads the `d=4,o=5,b=63` section. */
function readDefaults(section) {
  const defaults = { ...SPEC_DEFAULTS };
  const seen = new Set();
  const warnings = [];
  const errors = [];
  if (!section) return { defaults, warnings, errors, present: seen };

  for (const piece of pieces(section.raw, ',', section.pos)) {
    const p = trimPiece(piece);
    if (!p.raw) continue;
    const eq = p.raw.indexOf('=');
    if (eq === -1) { errors.push(issue('badDefault', p.pos, p.len, { written: p.raw.slice(0, 24) })); continue; }
    const key = p.raw.slice(0, eq).trim().toLowerCase();
    const value = p.raw.slice(eq + 1).trim();
    if (key !== 'd' && key !== 'o' && key !== 'b') {
      errors.push(issue('unknownDefault', p.pos, p.len, { written: key.slice(0, 12) || '?' }));
      continue;
    }
    if (seen.has(key)) warnings.push(issue('repeatedDefault', p.pos, p.len, { written: key }));
    if (!isInt(value)) { errors.push(issue('badDefaultValue', p.pos, p.len, { written: value.slice(0, 12) || '?', key })); continue; }
    const n = Number(value);
    if (key === 'd') {
      if (!DURATIONS.includes(n)) { errors.push(issue('badDuration', p.pos, p.len, { written: value, allowed: DURATIONS.join(', ') })); continue; }
      defaults.d = n;
    } else if (key === 'o') {
      if (n < OCTAVES.min || n > OCTAVES.max) { errors.push(issue('octaveRange', p.pos, p.len, { written: value, min: OCTAVES.min, max: OCTAVES.max })); continue; }
      if (n < SPEC_OCTAVES.min || n > SPEC_OCTAVES.max) warnings.push(issue('octaveUnusual', p.pos, p.len, { written: value, min: SPEC_OCTAVES.min, max: SPEC_OCTAVES.max }));
      defaults.o = n;
    } else {
      if (n < BPM.min || n > BPM.max) { errors.push(issue('bpmRange', p.pos, p.len, { written: value, min: BPM.min, max: BPM.max })); continue; }
      defaults.b = n;
    }
    seen.add(key);
  }
  for (const key of ['d', 'o', 'b']) {
    if (!seen.has(key)) warnings.push(issue('missingDefault', section.pos, Math.max(1, section.len), { key, value: defaults[key] }));
  }
  return { defaults, warnings, errors, present: seen };
}

/**
 * Reads a whole RTTTL string.
 *
 * @returns {{
 *   text: string, name: string, defaults: {d:number,o:number,b:number},
 *   notes: object[], errors: object[], warnings: object[], totalMs: number,
 *   nameSection: object|null, notesSection: object|null,
 * }}
 */
export function parse(input) {
  const errors = [];
  const warnings = [];
  let text = typeof input === 'string' ? input : '';
  if (text.length > MAX_TEXT) {
    errors.push(issue('tooLong', MAX_TEXT, 1, { max: MAX_TEXT }));
    text = text.slice(0, MAX_TEXT);
  }
  /* A ringtone is one line. Newlines, tabs and other control characters are
     tolerated as separators — never significant, and never kept: a control
     character must not be able to reach the interface through a note name. */
  const body = text.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ');

  const empty = {
    text, name: '', defaults: { ...SPEC_DEFAULTS }, notes: [], errors, warnings,
    totalMs: 0, nameSection: null, notesSection: null,
  };
  if (!body.trim()) return empty;

  const parts = pieces(body, ':').map(trimPiece);
  let nameSection = null; let defaultsSection = null; let notesSection = null;

  if (parts.length >= 3) {
    [nameSection, defaultsSection, notesSection] = parts;
    if (parts.length > 3) {
      const extra = parts[3];
      errors.push(issue('tooManySections', extra.pos, Math.max(1, extra.len), { found: parts.length }));
    }
  } else if (parts.length === 2) {
    // Two sections: either the name was dropped, or the defaults were.
    if (parts[0].raw.includes('=')) {
      [defaultsSection, notesSection] = parts;
      warnings.push(issue('noName', parts[0].pos, 1));
    } else {
      [nameSection, notesSection] = parts;
      warnings.push(issue('noDefaults', parts[1].pos, 1, { ...SPEC_DEFAULTS }));
    }
  } else {
    [notesSection] = parts;
    warnings.push(issue('noName', parts[0].pos, 1));
    warnings.push(issue('noDefaults', parts[0].pos, 1, { ...SPEC_DEFAULTS }));
  }

  const name = nameSection ? nameSection.raw : '';
  if (name.length > MAX_NAME) {
    warnings.push(issue('longName', nameSection.pos, nameSection.len, { max: MAX_NAME, found: name.length }));
  }

  const head = readDefaults(defaultsSection);
  errors.push(...head.errors);
  warnings.push(...head.warnings);

  const notes = [];
  let totalMs = 0;
  let truncated = false;
  for (const piece of pieces(notesSection.raw, ',', notesSection.pos)) {
    const p = trimPiece(piece);
    if (!p.raw) continue;
    if (notes.length >= MAX_NOTES) { truncated = true; break; }
    const read = readNote(p, head.defaults);
    errors.push(...read.errors);
    warnings.push(...read.warnings);
    if (!read.note) continue;
    read.note.startMs = totalMs;
    read.note.ms = noteMs(read.note.duration, read.note.dotted, head.defaults.b);
    read.note.index = notes.length;
    totalMs += read.note.ms;
    notes.push(read.note);
  }
  if (truncated) errors.push(issue('tooManyNotes', notesSection.pos, Math.max(1, notesSection.len), { max: MAX_NOTES }));
  if (!notes.length && !errors.length) warnings.push(issue('noNotes', notesSection.pos, Math.max(1, notesSection.len)));

  errors.sort((a, b) => a.pos - b.pos);
  warnings.sort((a, b) => a.pos - b.pos);
  return { text, name, defaults: head.defaults, notes, errors, warnings, totalMs, nameSection, notesSection };
}

/** Human sentence for one error or warning, in the current language. */
export function issueText(item) {
  return t(`rtttllib.${item.code}`, item.params || {});
}

/* -------------------------------- Settings -------------------------------- */

/**
 * Applies the live settings to a parsed song, without touching the text.
 * `semitones` transposes, `bpm` retimes, `octave` moves the *default* octave —
 * a note that spells its own octave keeps it, which is the format's own rule.
 */
export function applySettings(song, { bpm, semitones = 0, octave } = {}) {
  /* Borné : la valeur vient du stockage local, qu'un navigateur trafiqué
     peut avoir rempli avec n'importe quoi. Huit octaves suffisent. */
  const shift = Math.min(96, Math.max(-96, Math.round(Number(semitones) || 0)));
  const beat = Number(bpm);
  const tempo = Number.isFinite(beat)
    ? Math.min(BPM.max, Math.max(BPM.min, Math.round(beat)))
    : song.defaults.b;
  const base = Number(octave);
  const root = Number.isFinite(base)
    ? Math.min(OCTAVES.max, Math.max(OCTAVES.min, Math.round(base)))
    : song.defaults.o;

  const notes = [];
  let totalMs = 0;
  for (const note of song.notes) {
    const octaveOf = note.explicitOctave ? note.octave : root;
    const midi = note.rest ? null : midiOf(note.name, octaveOf) + shift;
    const spelled = note.rest ? { name: 'p', octave: octaveOf } : noteOf(midi);
    const out = {
      ...note,
      octave: spelled.octave,
      name: spelled.name,
      midi,
      freq: note.rest ? 0 : freqOf(midi),
      ms: noteMs(note.duration, note.dotted, tempo),
      startMs: totalMs,
      outOfRange: !note.rest && (spelled.octave < OCTAVES.min || spelled.octave > OCTAVES.max),
    };
    totalMs += out.ms;
    notes.push(out);
  }
  return { ...song, defaults: { d: song.defaults.d, o: root, b: tempo }, notes, totalMs };
}

/* --------------------------------- Writing -------------------------------- */

/** Keeps of a name only what an RTTTL name may hold: no colon, no comma. */
export function cleanName(name, fallback = 'melodie') {
  const kept = String(name || '')
    .replace(/[\u0000-\u001f\u007f-\u009f:,]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return kept || fallback;
}

/** Canonical RTTTL for a song. Strict on writing: one spelling, no dialect. */
export function format(song, { name = song.name, defaults = song.defaults } = {}) {
  const d = DURATIONS.includes(defaults.d) ? defaults.d : SPEC_DEFAULTS.d;
  const o = Math.min(OCTAVES.max, Math.max(OCTAVES.min, defaults.o || SPEC_DEFAULTS.o));
  const b = Math.min(BPM.max, Math.max(BPM.min, defaults.b || SPEC_DEFAULTS.b));
  const body = song.notes.map((note) => {
    const duration = note.duration === d ? '' : String(note.duration);
    const octave = note.rest || note.octave === o ? '' : String(note.octave);
    return `${duration}${note.rest ? 'p' : note.name}${octave}${note.dotted ? '.' : ''}`;
  }).join(',');
  return `${cleanName(name)}:d=${d},o=${o},b=${b}:${body}`;
}

/* -------------------------------- Rendering ------------------------------- */

/**
 * Renders the notes as mono PCM.
 *
 * The default timbre is what a Nokia sounded like: a square wave, a very short
 * attack, and a clean cut between two notes — hence the silent tail, which is
 * what makes two identical notes in a row audible as two notes.
 * `piezo` is drier still: no fade at all and a narrow duty cycle, closer to
 * what a piezo buzzer on a board actually produces.
 */
export function renderPcm(notes, {
  sampleRate = 44100, wave = 'square', gain = 0.25, piezo = false, gapMs = 12,
} = {}) {
  const rate = Math.min(96000, Math.max(8000, Math.round(sampleRate) || 44100));
  const level = Math.min(1, Math.max(0, Number(gain) || 0));
  const shape = WAVES.includes(wave) ? wave : 'square';
  const total = notes.reduce((sum, n) => sum + Math.max(0, n.ms || 0), 0);
  if (total > MAX_RENDER_MS) throw new Error('renderPcm: melody too long');
  const frames = Math.max(1, Math.ceil((total / 1000) * rate));
  const out = new Float32Array(frames);

  let cursor = 0;
  for (const note of notes) {
    const length = Math.max(0, Math.round((Math.max(0, note.ms || 0) / 1000) * rate));
    const start = cursor;
    cursor = Math.min(frames, cursor + length);
    if (note.rest || !(note.freq > 0)) continue;

    const gap = Math.min(Math.round((gapMs / 1000) * rate), Math.floor(length * 0.25));
    const sounding = Math.max(1, length - gap);
    const attack = piezo ? 1 : Math.max(1, Math.min(Math.round(rate * 0.004), Math.floor(sounding / 4)));
    const release = piezo ? 1 : Math.max(1, Math.min(Math.round(rate * 0.010), Math.floor(sounding / 3)));
    const step = note.freq / rate;

    let phase = 0;
    for (let i = 0; i < sounding && start + i < frames; i++) {
      let sample;
      if (piezo) sample = phase < 0.32 ? 1 : -1;
      else if (shape === 'square') sample = phase < 0.5 ? 1 : -1;
      else if (shape === 'sine') sample = Math.sin(2 * Math.PI * phase);
      else if (shape === 'triangle') sample = 4 * Math.abs(phase - 0.5) - 1;
      else sample = 2 * phase - 1;

      let envelope = 1;
      if (i < attack) envelope = i / attack;
      else if (i > sounding - release) envelope = Math.max(0, (sounding - i) / release);

      out[start + i] = sample * envelope * level;
      phase += step;
      if (phase >= 1) phase -= Math.floor(phase);
    }
  }
  return out;
}

/** The rendered melody, as a WAV file. */
export function toWav(notes, options = {}) {
  const sampleRate = options.sampleRate || 44100;
  const pcm = renderPcm(notes, { ...options, sampleRate });
  return encodeWav([pcm], sampleRate, { float: false });
}

/* ---------------------------------- MIDI ---------------------------------- */

const TICKS = 480;                                   // per quarter note

function varLen(value) {
  const bytes = [value & 0x7f];
  let v = Math.floor(value / 128);
  while (v > 0) { bytes.unshift((v & 0x7f) | 0x80); v = Math.floor(v / 128); }
  return bytes;
}

const ascii = (text) => [...String(text)].map((c) => c.charCodeAt(0) & 0x7f);

/**
 * A format-0, single-track MIDI file: the melody is monophonic, so one track
 * on one channel says everything the format has to say about it.
 */
export function toMidi(song, { name = song.name, bpm = song.defaults.b, velocity = 100 } = {}) {
  const tempo = Math.min(BPM.max, Math.max(BPM.min, Math.round(bpm) || SPEC_DEFAULTS.b));
  const usPerQuarter = Math.round(60000000 / tempo);
  const msPerTick = (60000 / tempo) / TICKS;

  const events = [];
  const push = (delta, ...data) => events.push(...varLen(delta), ...data);

  push(0, 0xff, 0x51, 0x03, (usPerQuarter >> 16) & 0xff, (usPerQuarter >> 8) & 0xff, usPerQuarter & 0xff);
  const title = ascii(cleanName(name)).slice(0, 127);
  push(0, 0xff, 0x03, title.length, ...title);

  let pending = 0;                                   // ticks of accumulated silence
  for (const note of song.notes) {
    const ticks = Math.max(1, Math.round((note.ms || 0) / msPerTick));
    if (note.rest || !Number.isFinite(note.midi)) { pending += ticks; continue; }
    const pitch = Math.min(127, Math.max(0, Math.round(note.midi)));
    push(pending, 0x90, pitch, Math.min(127, Math.max(1, velocity)));
    push(ticks, 0x80, pitch, 0x40);
    pending = 0;
  }
  push(pending, 0xff, 0x2f, 0x00);

  const header = [0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 0, 0, 1, (TICKS >> 8) & 0xff, TICKS & 0xff];
  const len = events.length;
  const track = [0x4d, 0x54, 0x72, 0x6b, (len >>> 24) & 0xff, (len >>> 16) & 0xff, (len >>> 8) & 0xff, len & 0xff, ...events];
  return new Uint8Array([...header, ...track]);
}

/* ------------------------------ Arduino / C ------------------------------- */

const MARKS = /[\u0300-\u036f]/g;

/** A safe C identifier drawn from a free-form melody name. */
export function cIdentifier(name, fallback = 'melody') {
  let id = String(name || '')
    .normalize('NFD').replace(MARKS, '')
    .replace(/[^A-Za-z0-9_]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (!id || /^[0-9]/.test(id)) id = `${fallback}_${id}`.replace(/_+$/, '');
  return id.slice(0, 40) || fallback;
}

/** A C comment cannot be closed from the inside: the closing sequence is broken. */
const cComment = (text) => String(text)
  .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
  .replace(/\*\//g, '* /')
  .slice(0, 160);

/**
 * The melody as C ready to paste onto a board: a frequency table, a duration
 * table, and a `tone()` loop. This is what makes the tool useful past the wink.
 */
export function toArduinoC(song, { name = song.name, pin = 8 } = {}) {
  const id = cIdentifier(name);
  const port = Math.min(255, Math.max(0, Math.round(Number(pin)) || 0));
  const freqs = song.notes.map((n) => (n.rest ? 0 : Math.round(n.freq)));
  const times = song.notes.map((n) => Math.max(1, Math.round(n.ms)));
  const wrap = (values) => {
    const lines = [];
    for (let i = 0; i < values.length; i += 12) {
      lines.push(`  ${values.slice(i, i + 12).join(', ')}${i + 12 < values.length ? ',' : ''}`);
    }
    return lines.join('\n') || '  0';
  };

  return `/* ${cComment(cleanName(name))}: RTTTL rendered as a tone() table.
   ${cComment(format(song))}
   0 Hz = rest. Durations are in milliseconds, tempo already applied. */

const int ${id}Pin = ${port};
const int ${id}Count = ${song.notes.length};

const int ${id}Notes[] = {
${wrap(freqs)}
};

const int ${id}Durations[] = {
${wrap(times)}
};

void setup() {
  pinMode(${id}Pin, OUTPUT);
}

void loop() {
  for (int i = 0; i < ${id}Count; i++) {
    int frequency = ${id}Notes[i];
    int duration = ${id}Durations[i];
    if (frequency > 0) tone(${id}Pin, frequency, duration * 9 / 10);
    delay(duration);
    noTone(${id}Pin);
  }
  delay(2000);
}
`;
}

/** A file name drawn from the melody name, safe on every system. */
export function fileName(name, extension) {
  const base = String(name || '')
    .normalize('NFD').replace(MARKS, '')
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
    .slice(0, 48);
  return `${base || 'ringtone'}.${extension}`;
}
