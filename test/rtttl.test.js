/* RTTTL : lecture tolérante, écriture stricte, rendu et exports.

   Ce que ces tests protègent en priorité :

   - la **position** des erreurs, qui est la moitié de l'intérêt d'un
     analyseur — une erreur qui ne sait pas dire où elle est ne sert à rien ;
   - la **tolérance annoncée** : chaque dialecte accepté doit produire un
     avertissement, faute de quoi l'outil corrigerait en silence ;
   - le **retour** : la bibliothèque embarquée doit se relire sans une erreur
     ni un avertissement, et se réécrire à l'identique ;
   - les **exports binaires**, dont personne ne remarquerait la corruption à
     l'œil : le WAV et le MIDI sont relus octet par octet. */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  parse, format, applySettings, issueText, renderPcm, toWav, toMidi, toArduinoC,
  cIdentifier, fileName, cleanName, midiOf, freqOf, noteOf, noteMs,
  SPEC_DEFAULTS, DURATIONS, OCTAVES, MAX_NOTES, MAX_TEXT, WAVES,
} from '../public/js/lib/rtttl.js';
import { MELODIES, GROUPS, melodyById } from '../public/js/lib/rtttl-melodies.js';
import { TOOLS } from '../public/js/registry.js';
import { EN } from '../public/js/i18n/en.js';
import { FR } from '../public/js/i18n/fr.js';
import { setLang } from '../public/js/i18n.js';

setLang('fr');

const NOKIA = 'GranVals:d=4,o=5,b=125:8e6,8d6,f#,g#,8c#6,8b,d,e,8b,8a,c#,e,2a';
const codes = (list) => list.map((x) => x.code);

/* ------------------------------- Les hauteurs ------------------------------ */

test('les hauteurs suivent le diapason des bibliothèques de bipeur', () => {
  // a4 = 440 Hz : c'est la table `notes[(scale - 4) * 12 + n]` de toutes les
  // bibliothèques Arduino. Une octave de décalage rendrait l'outil faux
  // partout sans qu'un seul test structurel ne bronche.
  assert.equal(midiOf('a', 4), 69);
  assert.equal(freqOf(midiOf('a', 4)), 440);
  assert.equal(freqOf(midiOf('a', 5)), 880);
  assert.equal(Math.round(freqOf(midiOf('c', 4))), 262);
  assert.equal(Math.round(freqOf(midiOf('e', 6))), 1319);
  assert.equal(midiOf('h', 5), null);                     // « h » est traduit avant, pas ici
  assert.deepEqual(noteOf(69), { name: 'a', octave: 4 });
  assert.deepEqual(noteOf(70), { name: 'a#', octave: 4 });
});

test('la durée d’une note suit le tempo, et le point vaut la moitié en plus', () => {
  assert.equal(noteMs(4, false, 60), 1000);               // une noire à 60 bpm
  assert.equal(noteMs(8, false, 60), 500);
  assert.equal(noteMs(4, true, 60), 1500);
  assert.equal(noteMs(1, false, 120), 2000);
});

/* -------------------------------- La lecture ------------------------------- */

test('une sonnerie conforme se lit sans erreur ni avertissement', () => {
  const song = parse(NOKIA);
  assert.equal(song.name, 'GranVals');
  assert.deepEqual(song.defaults, { d: 4, o: 5, b: 125 });
  assert.equal(song.notes.length, 13);
  assert.deepEqual(song.errors, []);
  assert.deepEqual(song.warnings, []);

  const first = song.notes[0];
  assert.equal(first.raw, '8e6');
  assert.equal(first.name, 'e');
  assert.equal(first.octave, 6);
  assert.equal(first.duration, 8);
  assert.equal(first.dotted, false);
  assert.equal(Math.round(first.freq), 1319);
  assert.equal(first.startMs, 0);
  assert.equal(Math.round(first.ms), 240);                 // 8e à 125 bpm
  assert.equal(Math.round(song.totalMs), 5280);
});

test('chaque note connaît sa position exacte dans la chaîne', () => {
  const song = parse(NOKIA);
  for (const note of song.notes) {
    assert.equal(NOKIA.slice(note.pos, note.pos + note.len), note.raw,
      `la position de « ${note.raw} » ne retombe pas sur elle-même`);
  }
});

test('une erreur pointe le fragment qui l’a causée', () => {
  const text = 'Test:d=4,o=5,b=120:c,e5,zz,g';
  const song = parse(text);
  assert.deepEqual(codes(song.errors), ['badNote']);
  const bad = song.errors[0];
  assert.equal(text.slice(bad.pos, bad.pos + bad.len), 'zz');
  // Les notes lisibles restent lues : une faute n'annule pas la mélodie.
  assert.equal(song.notes.length, 3);
});

test('les erreurs d’en-tête sont situées elles aussi', () => {
  const text = 'Test:d=5,o=42,b=9,z=1:c';
  const song = parse(text);
  assert.deepEqual(codes(song.errors), ['badDuration', 'octaveRange', 'bpmRange', 'unknownDefault']);
  for (const e of song.errors) {
    assert.ok(text.slice(e.pos, e.pos + e.len).includes('='), 'chaque erreur d’en-tête vise sa paire clé=valeur');
  }
  // Une valeur refusée ne remplace pas celle de la spécification.
  assert.deepEqual(song.defaults, { ...SPEC_DEFAULTS });
});

test('une durée hors liste est refusée, pas arrondie', () => {
  const song = parse('T:d=4,o=5,b=120:3c,6d,64e');
  assert.deepEqual(codes(song.errors), ['badDuration', 'badDuration', 'badDuration']);
  // La note reste jouable, à la durée par défaut : on signale, on n'efface pas.
  assert.equal(song.notes.length, 3);
  for (const note of song.notes) assert.equal(note.duration, 4);
  for (const d of DURATIONS) {
    assert.deepEqual(parse(`T:d=4,o=5,b=120:${d}c`).errors, [], `la durée ${d} doit être admise`);
  }
});

test('une octave hors bornes est une erreur, une octave hors spécification un avertissement', () => {
  assert.deepEqual(codes(parse('T:d=4,o=5,b=120:c0').errors), ['octaveRange']);
  const unusual = parse('T:d=4,o=5,b=120:c9');
  assert.deepEqual(unusual.errors, []);
  assert.deepEqual(codes(unusual.warnings), ['octaveUnusual']);
  assert.equal(unusual.notes[0].octave, 9);
  assert.equal(OCTAVES.max, 9);
});

/* ------------------------- Les dialectes, et leur aveu ---------------------- */

test('le « h » allemand est lu comme un si, et le dit', () => {
  const song = parse('T:d=4,o=5,b=120:8h5');
  assert.deepEqual(song.errors, []);
  assert.deepEqual(codes(song.warnings), ['germanB']);
  assert.equal(song.notes[0].name, 'b');
  assert.equal(song.notes[0].octave, 5);
});

test('le souligné vaut un dièse, et le dit', () => {
  const song = parse('T:d=4,o=5,b=120:a_5');
  assert.deepEqual(codes(song.warnings), ['underscore']);
  assert.equal(song.notes[0].name, 'a#');
});

test('un bémol est lu comme le dièse équivalent, et le dit', () => {
  const song = parse('T:d=4,o=5,b=120:ab5,bb5');
  assert.deepEqual(codes(song.warnings), ['flat', 'flat']);
  assert.deepEqual(song.notes.map((n) => n.name), ['g#', 'a#']);
});

test('la durée écrite après la note est lue, et le dit', () => {
  const after = parse('T:d=4,o=5,b=120:e16');
  assert.deepEqual(after.errors, []);
  assert.deepEqual(codes(after.warnings), ['durationLast']);
  assert.equal(after.notes[0].duration, 16);
  assert.equal(after.notes[0].octave, 5, 'sans octave écrite, celle par défaut s’applique');

  // Octave puis durée : l'autre moitié du même dialecte.
  const both = parse('T:d=4,o=5,b=120:e6.16');
  assert.deepEqual(codes(both.warnings), ['durationLast']);
  assert.equal(both.notes[0].octave, 6);
  assert.equal(both.notes[0].duration, 16);
  assert.equal(both.notes[0].dotted, true);
});

test('le point se lit des deux côtés de la note', () => {
  for (const token of ['8e6.', '8.e6', '8e.6']) {
    const song = parse(`T:d=4,o=5,b=120:${token}`);
    assert.deepEqual(song.errors, [], token);
    assert.equal(song.notes[0].dotted, true, token);
    assert.equal(song.notes[0].duration, 8, token);
    assert.equal(song.notes[0].octave, 6, token);
  }
});

test('le nom manquant et l’en-tête manquant sont signalés, jamais devinés en silence', () => {
  const noName = parse('d=4,o=5,b=120:c,d,e');
  assert.deepEqual(codes(noName.warnings), ['noName']);
  assert.equal(noName.name, '');
  assert.deepEqual(noName.defaults, { d: 4, o: 5, b: 120 });

  const noHeader = parse('Sansentete:c,d,e');
  assert.deepEqual(codes(noHeader.warnings), ['noDefaults']);
  assert.equal(noHeader.name, 'Sansentete');
  assert.deepEqual(noHeader.defaults, { ...SPEC_DEFAULTS });

  const bare = parse('c,d,e');
  assert.deepEqual(codes(bare.warnings).sort(), ['noDefaults', 'noName']);
  assert.equal(bare.notes.length, 3);
});

test('une valeur par défaut absente est signalée avec celle qui la remplace', () => {
  const song = parse('T:o=5:c');
  const missing = song.warnings.filter((w) => w.code === 'missingDefault');
  assert.deepEqual(missing.map((w) => w.params.key), ['d', 'b']);
  assert.equal(missing[0].params.value, SPEC_DEFAULTS.d);
});

test('un nom trop long est signalé, jamais tronqué', () => {
  const long = 'UnNomBeaucoupTropLong';
  const song = parse(`${long}:d=4,o=5,b=120:c`);
  assert.deepEqual(codes(song.warnings), ['longName']);
  assert.equal(song.warnings[0].params.found, long.length);
  assert.equal(song.name, long, 'le nom est conservé tel quel');
});

/* ------------------------------ L'entrée hostile ---------------------------- */

test('une entrée hostile ne fait ni lever ni boucler', () => {
  const cases = [
    '', '   ', ':::', 'a:b:c:d:e', ':,,,,:', 'T:d=4,o=5,b=120:', 'T::',
    'T:d=,o=,b=:c', 'T:d=4,o=5,b=120:,,,', '\u0000\u0001:\u0007:c',
    'T:d=99999999,o=5,b=120:c', 'T:__proto__=1:c', 'T:d=4,o=5,b=120:constructor',
  ];
  for (const input of cases) {
    const song = parse(input);
    assert.ok(Array.isArray(song.notes), input);
    assert.ok(Array.isArray(song.errors), input);
    assert.equal(typeof song.totalMs, 'number', input);
    assert.ok(Number.isFinite(song.totalMs), input);
  }
  // Rien de ce qui est lu ne devient une clé d'objet : le prototype est intact.
  assert.equal(Object.prototype.polluted, undefined);
});

test('les caractères de contrôle ne traversent pas la lecture', () => {
  const song = parse('T:d=4,o=5,b=120:c\u0000d,\u001be');
  for (const note of song.notes) {
    assert.ok(!/[\u0000-\u001f]/.test(note.raw), 'aucune note ne porte de caractère de contrôle');
  }
  for (const item of [...song.errors, ...song.warnings]) {
    assert.ok(!/[\u0000-\u001f]/.test(JSON.stringify(item.params || {})));
  }
});

test('les bornes de taille tiennent', () => {
  const huge = `T:d=4,o=5,b=120:${'c,'.repeat(MAX_NOTES + 50)}c`;
  const song = parse(huge);
  assert.equal(song.notes.length, MAX_NOTES);
  assert.ok(codes(song.errors).includes('tooManyNotes'));

  const tooLong = `T:d=4,o=5,b=120:${'c,'.repeat(MAX_TEXT)}`;
  const cut = parse(tooLong);
  assert.ok(codes(cut.errors).includes('tooLong'));
  assert.ok(cut.text.length <= MAX_TEXT);
});

test('parse tolère ce qui n’est pas une chaîne', () => {
  for (const input of [null, undefined, 42, {}, []]) {
    const song = parse(input);
    assert.deepEqual(song.notes, []);
    assert.equal(song.totalMs, 0);
  }
});

/* -------------------------------- L'écriture ------------------------------- */

test('l’écriture est canonique : un seul dialecte en sortie', () => {
  // Entrée en dialecte : « h », souligné, bémol, durée après la note.
  const song = parse('Dialecte:d=4,o=5,b=120:8h5,a_5,ab5,e16');
  assert.equal(format(song), 'Dialecte:d=4,o=5,b=120:8b,a#,g#,16e');
});

test('l’écriture omet ce qui vaut la valeur par défaut', () => {
  const song = parse('T:d=8,o=6,b=100:8c6,4c6,8c5,8p');
  assert.equal(format(song), 'T:d=8,o=6,b=100:c,4c,c5,p');
});

test('un nom vide ou dangereux est remplacé, pas recopié', () => {
  assert.equal(cleanName(''), 'melodie');
  assert.equal(cleanName('a:b,c'), 'a b c');
  assert.equal(cleanName('T\u0000T'), 'T T');
  // Le nom écrit ne peut donc pas fabriquer une quatrième section.
  const song = parse('T:d=4,o=5,b=120:c');
  assert.equal(format(song, { name: 'x:d=1,o=1,b=1:x' }).split(':').length, 3);
});

test('une sonnerie canonique se réécrit à l’identique', () => {
  assert.equal(format(parse(NOKIA)), NOKIA);
});

/* ----------------------------- Réglages en direct --------------------------- */

test('la transposition déplace les hauteurs sans toucher aux durées', () => {
  const song = parse('T:d=4,o=5,b=120:c,e,g,p');
  const up = applySettings(song, { semitones: 12 });
  assert.deepEqual(up.notes.map((n) => `${n.name}${n.rest ? '' : n.octave}`), ['c6', 'e6', 'g6', 'p']);
  assert.equal(up.notes[0].freq, freqOf(midiOf('c', 6)));
  assert.equal(up.totalMs, song.totalMs);
  assert.equal(song.notes[0].octave, 5, 'la chanson d’origine n’est pas modifiée');

  const down = applySettings(song, { semitones: -1 });
  assert.equal(down.notes[0].name, 'b');
  assert.equal(down.notes[0].octave, 4);
});

test('le tempo change les durées sans toucher aux hauteurs', () => {
  const song = parse('T:d=4,o=5,b=60:c,c');
  const fast = applySettings(song, { bpm: 120 });
  assert.equal(fast.totalMs, song.totalMs / 2);
  assert.equal(fast.notes[0].freq, song.notes[0].freq);
  assert.equal(fast.defaults.b, 120);
  // Le tempo est borné, jamais accepté tel quel.
  assert.equal(applySettings(song, { bpm: 99999 }).defaults.b, 900);
  assert.equal(applySettings(song, { bpm: 0 }).defaults.b, 10);
});

test('l’octave de base ne bouge que les notes qui n’écrivent pas la leur', () => {
  const song = parse('T:d=4,o=5,b=120:c,c6,p');
  const moved = applySettings(song, { octave: 7 });
  assert.equal(moved.notes[0].octave, 7, 'la note sans octave suit la base');
  assert.equal(moved.notes[1].octave, 6, 'la note qui écrit son octave la garde');
  assert.equal(moved.defaults.o, 7);
});

test('les réglages appliqués au texte donnent une chaîne qui se relit pareil', () => {
  const song = parse(NOKIA);
  const tuned = applySettings(song, { semitones: 2, bpm: 100, octave: 5 });
  const written = format(tuned, { name: 'Transpo' });
  const again = parse(written);
  assert.deepEqual(again.errors, []);
  assert.deepEqual(again.warnings, []);
  assert.deepEqual(
    again.notes.map((n) => n.midi),
    tuned.notes.map((n) => n.midi),
    'ce qui est écrit se relit note pour note',
  );
  assert.equal(again.defaults.b, 100);
});

/* --------------------------------- Le rendu -------------------------------- */

test('le rendu produit le bon nombre d’échantillons, et rien hors bornes', () => {
  const song = parse('T:d=4,o=5,b=120:c,p,c');
  const pcm = renderPcm(song.notes, { sampleRate: 8000, gain: 0.5 });
  assert.equal(pcm.length, Math.ceil((song.totalMs / 1000) * 8000));
  for (const v of pcm) assert.ok(v >= -0.5 && v <= 0.5, 'le gain plafonne l’amplitude');

  // Le silence du milieu est vraiment silencieux.
  const middle = pcm.slice(Math.round(pcm.length / 3) + 200, Math.round(pcm.length * 2 / 3) - 200);
  assert.ok(middle.every((v) => v === 0), 'un silence ne produit aucun échantillon');
});

test('chaque timbre produit un son, et la coupure entre notes est réelle', () => {
  const song = parse('T:d=4,o=5,b=120:c,c');
  for (const wave of WAVES) {
    const pcm = renderPcm(song.notes, { sampleRate: 16000, wave });
    assert.ok(pcm.some((v) => v !== 0), `le timbre ${wave} doit sonner`);
  }
  // La queue de chaque note est muette : c'est ce qui sépare deux do de suite.
  const pcm = renderPcm(song.notes, { sampleRate: 16000, gapMs: 12 });
  const cut = Math.round(pcm.length / 2);
  assert.ok(pcm.slice(cut - 60, cut).every((v) => v === 0), 'il faut un silence entre deux notes');
});

test('le rendu refuse une mélodie déraisonnable plutôt que d’allouer', () => {
  assert.throws(() => renderPcm([{ ms: 60 * 60 * 1000, freq: 440, rest: false }]), /too long/);
});

/* -------------------------------- Les exports ------------------------------ */

test('le WAV exporté est un vrai WAV PCM 16 bits', () => {
  const song = parse('T:d=4,o=5,b=240:c,e');
  const wav = toWav(song.notes, { sampleRate: 8000 });
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  const tag = (at) => String.fromCharCode(...wav.slice(at, at + 4));
  assert.equal(tag(0), 'RIFF');
  assert.equal(tag(8), 'WAVE');
  assert.equal(tag(12), 'fmt ');
  assert.equal(view.getUint16(20, true), 1, 'PCM entier');
  assert.equal(view.getUint16(22, true), 1, 'mono');
  assert.equal(view.getUint32(24, true), 8000);
  assert.equal(view.getUint16(34, true), 16);
  assert.equal(tag(36), 'data');
  assert.equal(view.getUint32(4, true), wav.length - 8);
  assert.equal(view.getUint32(40, true), wav.length - 44);
});

test('le MIDI exporté est un fichier de format 0 relisible', () => {
  const song = parse('T:d=4,o=5,b=120:c,p,e');
  const midi = toMidi(song);
  const view = new DataView(midi.buffer, midi.byteOffset, midi.byteLength);
  assert.equal(String.fromCharCode(...midi.slice(0, 4)), 'MThd');
  assert.equal(view.getUint32(4), 6);
  assert.equal(view.getUint16(8), 0, 'format 0');
  assert.equal(view.getUint16(10), 1, 'une seule piste');
  assert.equal(view.getUint16(12), 480);
  assert.equal(String.fromCharCode(...midi.slice(14, 18)), 'MTrk');
  assert.equal(view.getUint32(18), midi.length - 22, 'la longueur annoncée est la vraie');

  const body = [...midi.slice(22)];
  assert.equal(body.filter((b, i) => b === 0x90 && body[i + 1] === midiOf('c', 5)).length, 1, 'un do5 démarre');
  assert.deepEqual(body.slice(-3), [0xff, 0x2f, 0x00], 'la piste se termine');

  // Le tempo écrit est celui de la mélodie : 120 bpm = 500 000 µs par noire.
  const us = (body[4] << 16) | (body[5] << 8) | body[6];
  assert.equal(us, 500000);
});

test('un silence ne produit pas de note MIDI mais avance l’horloge', () => {
  const withRest = toMidi(parse('T:d=4,o=5,b=120:c,p,c'));
  const without = toMidi(parse('T:d=4,o=5,b=120:c,c'));
  const noteOns = (bytes) => [...bytes].filter((b) => b === 0x90).length;
  assert.equal(noteOns(withRest), noteOns(without), 'le silence n’ajoute pas de note');
  assert.ok(withRest.length > without.length, 'mais il allonge le delta');
});

test('le code C est compilable de forme : identifiants sûrs, tableaux cohérents', () => {
  const song = parse('T:d=4,o=5,b=120:c,p,8e6');
  const code = toArduinoC(song, { name: 'Ma mélodie ; rm -rf', pin: 9 });
  assert.match(code, /const int \w+Pin = 9;/);
  assert.match(code, /const int \w+Count = 3;/);
  assert.ok(!/[^\x20-\x7e\n]/.test(code.split('\n').slice(4).join('\n')), 'le code lui-même reste en ASCII');
  const notes = code.match(/Notes\[\] = \{\n([^}]*)\n\};/)[1].split(',').map((x) => Number(x.trim()));
  const times = code.match(/Durations\[\] = \{\n([^}]*)\n\};/)[1].split(',').map((x) => Number(x.trim()));
  assert.equal(notes.length, 3);
  assert.equal(times.length, 3);
  assert.equal(notes[1], 0, 'un silence vaut 0 Hz');
  assert.equal(notes[0], Math.round(freqOf(midiOf('c', 5))));
  assert.ok(times.every((ms) => ms > 0));
});

test('un nom hostile ne s’échappe ni du commentaire ni de l’identifiant C', () => {
  const song = parse('T:d=4,o=5,b=120:c');
  const code = toArduinoC(song, { name: '*/ evil(); /*' });
  assert.ok(!code.includes('*/ evil'), 'la fermeture de commentaire est neutralisée');
  assert.equal(cIdentifier('*/ evil(); /*'), 'evil');
  assert.equal(cIdentifier('123'), 'melody_123');
  assert.equal(cIdentifier(''), 'melody');
  assert.equal(cIdentifier('Ma mélodie !'), 'Ma_melodie');
  assert.match(cIdentifier('a'.repeat(200)), /^a{40}$/);
});

test('le nom de fichier proposé est sûr sur tous les systèmes', () => {
  assert.equal(fileName('Gran Vals (Tárrega)', 'txt'), 'Gran-Vals-Tarrega.txt');
  assert.equal(fileName('../../etc/passwd', 'wav'), 'etc-passwd.wav');
  assert.equal(fileName('', 'mid'), 'ringtone.mid');
  assert.equal(fileName('...', 'txt'), 'ringtone.txt');
  for (const name of ['..', 'a/b', 'C:\\x', '\u0000']) {
    assert.ok(!/[\\/:\u0000]/.test(fileName(name, 'txt')), name);
  }
});

/* ---------------------------- La bibliothèque livrée ------------------------ */

test('chaque mélodie livrée se relit sans erreur ni avertissement', () => {
  assert.ok(MELODIES.length >= 30, 'la bibliothèque annonce quelques dizaines d’entrées');
  for (const melody of MELODIES) {
    const song = parse(melody.rtttl);
    assert.deepEqual(song.errors, [], `${melody.id} : ${song.errors.map(issueText).join(' ')}`);
    assert.deepEqual(song.warnings, [], `${melody.id} : ${song.warnings.map(issueText).join(' ')}`);
    assert.ok(song.notes.length >= 5, `${melody.id} est trop courte pour être une mélodie`);
    assert.equal(format(song), melody.rtttl, `${melody.id} n’est pas écrite sous forme canonique`);
  }
});

test('la bibliothèque est cohérente : identifiants uniques, groupes connus, un nom chacun', () => {
  assert.equal(new Set(MELODIES.map((m) => m.id)).size, MELODIES.length);
  for (const melody of MELODIES) {
    assert.ok(GROUPS.includes(melody.group), `${melody.id} : groupe inconnu`);
    assert.ok(melody.name || melody.nameKey, `${melody.id} n’a pas de nom`);
    if (melody.nameKey) {
      assert.ok(EN[melody.nameKey], `${melody.nameKey} manque en anglais`);
      assert.ok(FR[melody.nameKey], `${melody.nameKey} manque en français`);
    }
    assert.equal(melodyById(melody.id), melody);
  }
  assert.equal(melodyById('inexistant'), null);
  assert.equal(melodyById('__proto__'), null);
  for (const group of GROUPS) {
    assert.ok(MELODIES.some((m) => m.group === group), `le groupe ${group} est vide`);
  }
});

test('la bibliothèque s’en tient au domaine public, au traditionnel et aux tests', () => {
  // Ce test est une décision, pas une vérification technique : ces quatre-là
  // sont le folklore du format et sont des œuvres protégées. Les ajouter
  // « parce que tout le monde le fait » est précisément ce qu'il faut éviter.
  const forbidden = ['imperial', 'star wars', 'axel', 'mission impossible', 'tetris', 'pac-man', 'pacman', 'nokia'];
  const haystack = MELODIES.map((m) => `${m.id} ${m.name || ''} ${m.rtttl.split(':')[0]}`).join(' ').toLowerCase();
  for (const word of forbidden) {
    assert.ok(!haystack.includes(word), `« ${word} » n’a rien à faire dans la bibliothèque livrée`);
  }
});

/* ------------------------------ L'outil et l'i18n --------------------------- */

test('les messages de l’analyseur sont traduits des deux côtés', () => {
  const song = parse('NomBeaucoupTropLong:d=3,o=0,b=5:8h5,ab5,zz,e16,c9');
  const items = [...song.errors, ...song.warnings];
  assert.ok(items.length >= 6);
  const seen = new Set();
  for (const item of items) {
    seen.add(item.code);
    assert.ok(EN[`rtttllib.${item.code}`], `rtttllib.${item.code} manque en anglais`);
    assert.ok(FR[`rtttllib.${item.code}`], `rtttllib.${item.code} manque en français`);
    const text = issueText(item);
    assert.ok(text && text !== `rtttllib.${item.code}`, `${item.code} n’est pas traduit`);
    assert.ok(!/\{\w+\}/.test(text), `${item.code} garde un paramètre non substitué : ${text}`);
  }
  assert.ok(seen.size >= 5);
});

test('tous les codes que l’analyseur peut produire ont leur traduction', () => {
  const declared = Object.keys(EN).filter((k) => k.startsWith('rtttllib.')).map((k) => k.slice('rtttllib.'.length));
  // Une clé sans code correspondant est du texte mort ; un code sans clé est
  // un message affiché en anglais brut. Les deux sens comptent.
  const source = [
    'tooLong', 'tooManySections', 'noName', 'noDefaults', 'longName', 'badDefault',
    'unknownDefault', 'badDefaultValue', 'repeatedDefault', 'missingDefault', 'badDuration',
    'octaveRange', 'octaveUnusual', 'bpmRange', 'emptyNote', 'badNote', 'noSharp', 'sharpRest',
    'germanB', 'underscore', 'flat', 'durationLast', 'octaveOnRest', 'spaces', 'tooManyNotes', 'noNotes',
  ];
  assert.deepEqual(declared.sort(), [...source].sort());
});

test('l’outil est inscrit au catalogue, une fois', () => {
  const entry = TOOLS.filter((x) => x.id === 'rtttl');
  assert.equal(entry.length, 1);
  assert.equal(entry[0].icon, 'music');
  assert.equal(new Set(TOOLS.map((x) => x.id)).size, TOOLS.length);
  for (const suffix of ['name', 'desc', 'keywords']) {
    assert.ok(EN[`tool.rtttl.${suffix}`]);
    assert.ok(FR[`tool.rtttl.${suffix}`]);
  }
});

test('toutes les clés d’interface de l’outil existent des deux côtés', () => {
  const src = readFileSync(new URL('../public/js/tools/rtttl.js', import.meta.url), 'utf8');
  // Les clés littérales passées à `t(…)` ; les clés par gabarit
  // (`rtttl.wave.${w}`, `rtttl.group.${g}`) sont couvertes juste après.
  const keys = new Set([...src.matchAll(/\bt\('(rtttl\.[\w.-]+)'/g)].map((m) => m[1]));
  assert.ok(keys.size > 40, `trop peu de clés relevées : ${keys.size}`);
  for (const key of keys) {
    assert.ok(FR[key], `${key} manque en français`);
    assert.ok(EN[key], `${key} manque en anglais`);
  }
  for (const wave of WAVES) {
    assert.ok(FR[`rtttl.wave.${wave}`] && EN[`rtttl.wave.${wave}`], `rtttl.wave.${wave}`);
  }
  for (const group of GROUPS) {
    assert.ok(FR[`rtttl.group.${group}`] && EN[`rtttl.group.${group}`], `rtttl.group.${group}`);
  }
});
