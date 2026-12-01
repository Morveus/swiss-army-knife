/* Le moniteur MIDI. Ce qui peut se casser sans bruit, c'est le décodage : trois
   octets se lisent de six façons, et un décodeur qui se trompe d'une donne un
   outil qui ment avec aplomb. Les vecteurs sont donc écrits à la main, octet
   par octet, d'après la spécification.

   Le reste tient au fait qu'un appareil MIDI n'est pas une spécification :
   messages tronqués, octets de statut au mauvais endroit, noms de port venus
   du système d'exploitation. Rien de tout cela ne doit lever, et rien ne doit
   passer sans être borné. */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  CHANNELS, CLOCK_PPQN, DEFAULTS, FILTER_TYPES, KEYBOARD_FROM, KEYBOARD_TO,
  LOG_LIMIT, MAX_RAW_BYTES, NAMED_CC, NOTE_NAMES, REALTIME,
  appendLog, byteArray, ccBytes, ccNameKey, clampChannel, clampData, clockBpm,
  csvCell, csvRows, decode, errorKey, filterGroup, keyboardLayout,
  manufacturerId, noteFrequency, noteInfo, noteOffBytes, noteOnBytes,
  normalizeSettings, panicBytes, parseHex, passes, pitchBendBytes, portList,
  programBytes, sanitizeId, sanitizeLabel, stamp, toHex, toText, unsupportedKey,
} from '../public/js/lib/midi.js';
import { EN } from '../public/js/i18n/en.js';
import { FR } from '../public/js/i18n/fr.js';

/* ------------------------------- Le décodage ------------------------------ */

test('les messages de canal, un par un et sur les seize canaux', () => {
  const on = decode([0x90, 60, 100]);
  assert.equal(on.kind, 'noteOn');
  assert.equal(on.channel, 1);
  assert.deepEqual(on.data, { note: 60, velocity: 100, zeroVelocity: false });
  assert.equal(on.valid, true);
  assert.equal(on.hex, '90 3C 64');

  // Le canal est le quartet bas du statut, et il s'affiche de 1 à 16 quand il
  // vaut de 0 à 15 sur le fil : c'est la convention de tous les instruments.
  assert.equal(decode([0x9f, 60, 100]).channel, 16);
  assert.equal(decode([0x95, 60, 100]).channel, 6);

  assert.equal(decode([0x80, 60, 64]).kind, 'noteOff');
  assert.deepEqual(decode([0xa0, 60, 90]).data, { note: 60, pressure: 90 });
  assert.deepEqual(decode([0xb3, 7, 127]).data, { controller: 7, value: 127 });
  assert.equal(decode([0xb3, 7, 127]).channel, 4);
  assert.deepEqual(decode([0xc0, 12]).data, { program: 12 });
  assert.deepEqual(decode([0xd0, 55]).data, { pressure: 55 });
});

test('un note on à vélocité nulle est un note off, et le dit', () => {
  const m = decode([0x90, 64, 0]);
  assert.equal(m.kind, 'noteOff');
  assert.equal(m.data.zeroVelocity, true);
  // Le vrai note off, lui, ne porte pas la mention.
  assert.equal(decode([0x80, 64, 0]).data.zeroVelocity, false);
});

test('le pitch bend est un mot de 14 bits, centré sur 8192', () => {
  assert.deepEqual(decode([0xe0, 0x00, 0x40]).data, { raw14: 8192, bend: 0 });
  assert.deepEqual(decode([0xe0, 0x00, 0x00]).data, { raw14: 0, bend: -8192 });
  assert.deepEqual(decode([0xe0, 0x7f, 0x7f]).data, { raw14: 16383, bend: 8191 });
  // LSB d'abord, MSB ensuite : l'inverse donnerait 1 au lieu de 128.
  assert.equal(decode([0xe0, 0x00, 0x01]).data.raw14, 128);
});

test('les messages système et temps réel', () => {
  for (const [byte, kind] of [[0xf8, 'clock'], [0xfa, 'start'], [0xfb, 'continue'], [0xfc, 'stop'], [0xfe, 'activeSensing'], [0xff, 'reset']]) {
    const m = decode([byte]);
    assert.equal(m.kind, kind);
    assert.equal(m.realtime, true);
    assert.equal(m.channel, null, 'un message temps réel ne porte pas de canal');
    assert.equal(m.valid, true);
  }
  assert.deepEqual(decode([0xf2, 0x00, 0x02]).data, { beats: 256 });
  assert.deepEqual(decode([0xf3, 5]).data, { song: 5 });
  assert.deepEqual(decode([0xf1, 0x21]).data, { frame: 0x21 });
  assert.equal(decode([0xf6]).kind, 'tuneRequest');
  assert.deepEqual([...REALTIME], ['clock', 'start', 'continue', 'stop', 'activeSensing', 'reset']);
});

test('un SysEx est reconnu, son fabricant lu, et son absence de F7 signalée', () => {
  const roland = decode([0xf0, 0x41, 0x10, 0x42, 0x12, 0xf7]);
  assert.equal(roland.kind, 'sysex');
  assert.equal(roland.valid, true);
  assert.equal(roland.data.manufacturer, '41');
  assert.equal(roland.data.length, 6);

  // Un identifiant étendu commence par 00 et occupe trois octets.
  assert.equal(decode([0xf0, 0x00, 0x20, 0x29, 0x02, 0xf7]).data.manufacturer, '00 20 29');
  assert.equal(manufacturerId([]), '');

  const truncated = decode([0xf0, 0x41, 0x10]);
  assert.equal(truncated.kind, 'sysex');
  assert.equal(truncated.valid, false);
  assert.equal(truncated.data.terminated, false);
});

test('les messages non conformes sont montrés, jamais perdus ni levés', () => {
  // Trop court, trop long, octet de donnée avec le bit haut : `valid` tombe,
  // le type reste nommé et les octets restent lisibles. C'est exactement le
  // message qu'on branche un moniteur pour voir.
  const short = decode([0x90, 60]);
  assert.equal(short.kind, 'noteOn');
  assert.equal(short.valid, false);
  assert.equal(short.hex, '90 3C');

  assert.equal(decode([0x90, 60, 100, 7]).valid, false);
  assert.equal(decode([0x90, 0xff, 100]).valid, false);
  assert.equal(decode([0xb0, 7]).valid, false);

  // Un octet qui n'est pas un statut ne commence rien : Web MIDI ne livre pas
  // de statut courant, donc c'est une trame cassée, pas une trame implicite.
  assert.equal(decode([60, 100]).kind, 'unknown');
  assert.equal(decode([0xf5]).kind, 'unknown');
  assert.equal(decode([]).kind, 'unknown');

  // Et rien de tout cela ne lève, quelle que soit l'entrée.
  for (const hostile of [null, undefined, 'F0', {}, [NaN, 1], new Uint8Array([0x90, 60, 100])]) {
    assert.doesNotThrow(() => decode(hostile));
  }
  assert.equal(decode(new Uint8Array([0x90, 60, 100])).kind, 'noteOn');
});

test('toHex borne ce qu’il rend, et byteArray borne ce qu’il lit', () => {
  assert.equal(toHex([0x00, 0x0f, 0xff]), '00 0F FF');
  const long = new Array(100).fill(0x7f);
  assert.ok(toHex(long).endsWith('…(100)'));
  assert.equal(toHex(long).split(' ').length, 33);
  assert.deepEqual(byteArray([300, -1, 1.5]), [44, 255, 1]);
  assert.equal(byteArray(new Array(9000).fill(1)).length, 4096);
  assert.deepEqual(byteArray({ length: 2 }), [0, 0]);
});

/* --------------------------------- Les notes ------------------------------ */

test('le nom d’une note, son octave et sa fréquence', () => {
  assert.equal(noteInfo(60).label, 'C4');
  assert.equal(noteInfo(69).label, 'A4');
  assert.equal(noteInfo(21).label, 'A0');
  assert.equal(noteInfo(108).label, 'C8');
  assert.equal(noteInfo(0).label, 'C-1');
  assert.equal(noteInfo(61).black, true);
  assert.equal(noteInfo(62).black, false);
  assert.equal(noteInfo(128), null);
  assert.equal(noteInfo(-1), null);
  assert.equal(noteInfo(1.5), null);
  assert.equal(NOTE_NAMES.length, 12);

  assert.equal(noteFrequency(69), 440);
  assert.equal(noteFrequency(57), 220);
  assert.equal(noteFrequency(81), 880);
  assert.equal(noteFrequency(60), 261.6);
  assert.equal(noteFrequency(200), null);
  assert.equal(noteFrequency(69, 0), null);
});

/* ------------------------------- Le clavier ------------------------------- */

test('le clavier pave sa largeur, et les noires chevauchent les blanches', () => {
  const { keys, whiteCount } = keyboardLayout(KEYBOARD_FROM, KEYBOARD_TO);
  assert.equal(keys.length, 88, 'un piano fait 88 touches de A0 à C8');
  assert.equal(whiteCount, 52);
  assert.equal(keys.filter((k) => k.black).length, 36);

  const whites = keys.filter((k) => !k.black);
  // Les blanches sont jointives et couvrent exactement 100 % : un piano avec
  // un trou serait visible, un piano qui déborde ne le serait pas.
  for (let i = 1; i < whites.length; i += 1) {
    assert.ok(Math.abs(whites[i].x - (whites[i - 1].x + whites[i - 1].w)) < 1e-9, `trou avant ${whites[i].label}`);
  }
  const last = whites[whites.length - 1];
  assert.ok(Math.abs(last.x + last.w - 100) < 1e-9);

  // Une noire est plus étroite et commence avant la blanche qui la suit.
  const cSharp = keys.find((k) => k.label === 'C#4');
  const d = keys.find((k) => k.label === 'D4');
  assert.ok(cSharp.w < d.w);
  assert.ok(cSharp.x < d.x && cSharp.x + cSharp.w > d.x);

  // Aucune touche ne sort du cadre, y compris quand la plage démarre sur une
  // noire — cas où il n'y a pas de blanche à sa gauche.
  for (const k of keyboardLayout(61, 72).keys) {
    assert.ok(k.x >= 0 && k.x + k.w <= 100 + 1e-9, `${k.label} déborde`);
  }
  assert.deepEqual(keyboardLayout(999, 1).keys.length, 88, 'une plage absurde retombe sur le piano complet');
});

/* ------------------------------- Les filtres ------------------------------ */

test('chaque type de message tombe dans un groupe de filtre, et un seul', () => {
  assert.equal(filterGroup('noteOn'), 'note');
  assert.equal(filterGroup('noteOff'), 'note');
  assert.equal(filterGroup('controlChange'), 'controlChange');
  assert.equal(filterGroup('polyAftertouch'), 'aftertouch');
  assert.equal(filterGroup('channelPressure'), 'aftertouch');
  assert.equal(filterGroup('clock'), 'realtime');
  assert.equal(filterGroup('tuneRequest'), 'other');
  assert.equal(filterGroup('nawak'), 'other');
  for (const kind of ['noteOn', 'controlChange', 'sysex', 'clock', 'unknown']) {
    assert.ok(FILTER_TYPES.includes(filterGroup(kind)));
  }
});

test('les filtres masquent, et le temps réel échappe au filtre de canal', () => {
  const note = { kind: 'noteOn', channel: 3, portId: 'a', realtime: false };
  const clock = { kind: 'clock', channel: null, portId: 'a', realtime: true };

  assert.equal(passes(note, {}), true);
  assert.equal(passes(clock, { hideClock: true }), false);
  assert.equal(passes(clock, { hideClock: false }), true);
  assert.equal(passes({ kind: 'activeSensing', realtime: true }, { hideClock: true }), false);

  assert.equal(passes(note, { channel: 3 }), true);
  assert.equal(passes(note, { channel: 4 }), false);
  assert.equal(passes(note, { channel: 'all' }), true);
  // Une horloge n'a pas de canal : la filtrer par canal la ferait disparaître
  // sans raison, ce qui est précisément ce qu'il ne faut pas.
  assert.equal(passes(clock, { channel: 4 }), true);

  assert.equal(passes(note, { portId: 'a' }), true);
  assert.equal(passes(note, { portId: 'b' }), false);
  assert.equal(passes(note, { types: ['note'] }), true);
  assert.equal(passes(note, { types: ['controlChange'] }), false);
  assert.equal(passes(note, { types: [] }), true, 'une liste vide ne filtre rien');
  assert.equal(passes(null, {}), false);
});

/* -------------------------------- Le journal ------------------------------ */

test('le journal est borné : le plus ancien part, le plus récent reste', () => {
  let log = [];
  for (let i = 0; i < LOG_LIMIT + 50; i += 1) log = appendLog(log, { n: i });
  assert.equal(log.length, LOG_LIMIT);
  assert.equal(log[0].n, 50);
  assert.equal(log[log.length - 1].n, LOG_LIMIT + 49);
  assert.equal(appendLog(null, { n: 1 }).length, 1);
  assert.equal(appendLog([], { n: 1 }, 0).length, 1);
});

test('l’horodatage descend à la milliseconde', () => {
  assert.equal(stamp(new Date(2026, 7, 31, 14, 25, 30, 128)), '14:25:30.128');
  assert.equal(stamp(new Date(2026, 7, 31, 4, 5, 6, 7)), '04:05:06.007');
  assert.match(stamp(new Date('nawak')), /^\d\d:\d\d:\d\d\.\d\d\d$/);
});

test('l’export CSV neutralise ce qu’un tableur lirait comme une formule', () => {
  // Un nom de port vient de l'appareil : c'est exactement la chaîne qui n'a
  // rien à faire dans la barre de formule de quelqu'un d'autre.
  assert.equal(csvCell('=1+1'), "'=1+1");
  assert.equal(csvCell('+SUM(A1)'), "'+SUM(A1)");
  assert.equal(csvCell('-2'), "'-2");
  assert.equal(csvCell('@cmd'), "'@cmd");
  assert.equal(csvCell('Launchkey'), 'Launchkey');
  assert.equal(csvCell(null), '');

  const rows = csvRows([{ time: '14:00:00.000', port: '=WEB()', channel: 1, kind: 'Note on', detail: 'C4', hex: '90 3C 64' }], ['t', 'p', 'c', 'k', 'd', 'h']);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0], ['t', 'p', 'c', 'k', 'd', 'h']);
  assert.equal(rows[1][1], "'=WEB()");
  assert.deepEqual(csvRows(null), []);
});

test('l’export texte aligne ses colonnes et survit aux champs manquants', () => {
  const text = toText([
    { time: '14:00:00.000', port: 'Launchkey', channel: 1, kind: 'Note on', detail: 'C4', hex: '90 3C 64' },
    { time: '14:00:00.100' },
  ]);
  const lines = text.split('\n');
  assert.equal(lines.length, 2);
  assert.ok(lines[0].includes('90 3C 64'));
  assert.ok(lines[0].includes('ch1'));
  assert.equal(lines[1], '14:00:00.100');
  assert.equal(toText(null), '');
});

/* -------------------------------- L’horloge ------------------------------- */

test('le tempo se déduit de l’horloge, et refuse de deviner', () => {
  // 120 BPM : une noire dure 500 ms, donc 24 impulsions espacées de 20,833 ms.
  const times = [];
  for (let i = 0; i <= CLOCK_PPQN; i += 1) times.push(i * (500 / CLOCK_PPQN));
  assert.equal(clockBpm(times), 120);

  // Une impulsion en retard ne doit pas faire sauter le tempo : la médiane
  // tient, là où une moyenne dériverait.
  const jittered = times.slice();
  jittered[12] += 40;
  assert.ok(Math.abs(clockBpm(jittered) - 120) < 6);

  assert.equal(clockBpm(times.slice(0, 5)), null, 'trop peu d’impulsions');
  assert.equal(clockBpm(null), null);
  assert.equal(clockBpm(new Array(30).fill(0).map((_, i) => i * 1000)), null, 'un tempo absurde n’est pas rendu');
});

/* ------------------------------- L’émission ------------------------------- */

test('les messages construits sont ceux de la spécification', () => {
  assert.deepEqual(noteOnBytes(1, 60, 100), [0x90, 60, 100]);
  assert.deepEqual(noteOnBytes(16, 60, 100), [0x9f, 60, 100]);
  assert.deepEqual(noteOffBytes(2, 60), [0x81, 60, 0]);
  assert.deepEqual(ccBytes(1, 7, 127), [0xb0, 7, 127]);
  assert.deepEqual(programBytes(3, 12), [0xc2, 12]);
  assert.deepEqual(pitchBendBytes(1, 0), [0xe0, 0x00, 0x40]);
  assert.deepEqual(pitchBendBytes(1, -8192), [0xe0, 0x00, 0x00]);
  assert.deepEqual(pitchBendBytes(1, 8191), [0xe0, 0x7f, 0x7f]);

  // Ce qui est saisi n'atteint jamais `send()` hors bornes : un octet à 200
  // ferait lever le navigateur, un canal à 99 écraserait le statut.
  assert.deepEqual(noteOnBytes(99, 999, -5), [0x90, 127, 0]);
  assert.deepEqual(noteOnBytes('nawak', 'nawak', 'nawak'), [0x90, 60, 100]);
  assert.equal(clampChannel(0), 1);
  assert.equal(clampChannel(17), 1);
  assert.equal(clampData(300), 127);
  assert.equal(clampData(-3), 0);
  assert.equal(clampData(undefined, 42), 42);

  // Un aller-retour : ce qui est construit se relit, sur les seize canaux.
  for (const ch of CHANNELS) {
    const m = decode(noteOnBytes(ch, 64, 90));
    assert.equal(m.channel, ch);
    assert.equal(m.data.note, 64);
    assert.equal(m.valid, true);
  }
});

test('la panique couvre les seize canaux et les trois contrôleurs', () => {
  const all = panicBytes();
  assert.equal(all.length, 16 * 3);
  for (const ch of CHANNELS) {
    for (const cc of [120, 123, 121]) {
      assert.ok(all.some((b) => b[0] === (0xb0 | (ch - 1)) && b[1] === cc && b[2] === 0), `canal ${ch}, CC ${cc}`);
    }
  }
  // Et chacun se relit comme un contrôleur valide.
  for (const bytes of all) assert.equal(decode(bytes).valid, true);
});

test('un message brut saisi à la main est validé avant d’être émis', () => {
  assert.deepEqual(parseHex('90 3C 64').bytes, [0x90, 0x3c, 0x64]);
  assert.deepEqual(parseHex('0x90,0x3C,0x64').bytes, [0x90, 0x3c, 0x64]);
  assert.deepEqual(parseHex('  b0\t07\n7f ').bytes, [0xb0, 0x07, 0x7f]);
  assert.deepEqual(parseHex('F0 41 10 F7').bytes, [0xf0, 0x41, 0x10, 0xf7]);

  assert.equal(parseHex('').errorKey, 'midi.errRawEmpty');
  assert.equal(parseHex('   ').errorKey, 'midi.errRawEmpty');
  assert.equal(parseHex('zz').errorKey, 'midi.errRawByte');
  assert.equal(parseHex('3C 64').errorKey, 'midi.errRawStatus');
  assert.equal(parseHex('90 90 64').errorKey, 'midi.errRawData');
  assert.equal(parseHex('F0 41 10').errorKey, 'midi.errRawSysex');
  assert.equal(parseHex('90 '.repeat(MAX_RAW_BYTES + 1)).errorKey, 'midi.errRawLong');
  assert.equal(parseHex('9'.repeat(5000)).errorKey, 'midi.errRawLong');
  assert.equal(parseHex(null).errorKey, 'midi.errRawEmpty');
  assert.equal(parseHex(42).errorKey, 'midi.errRawEmpty');
  // Le token fautif est rendu, borné : il sert au message d'erreur.
  assert.equal(parseHex('90 zzzzzzzzzzzz 64').params.token.length, 8);
});

/* --------------------------------- Les ports ------------------------------ */

test('un nom de port venu du système est nettoyé et borné', () => {
  assert.equal(sanitizeLabel('  Launchkey  Mini  '), 'Launchkey Mini');
  // U+202E retourne le texte à l'affichage : il ne survit pas.
  assert.equal(sanitizeLabel('Novation\u202E yekhcnuaL'), 'Novation yekhcnuaL');
  assert.equal(sanitizeLabel('a\u0000b'), 'a b');
  assert.equal(sanitizeLabel('x'.repeat(200)).length, 64);
  assert.equal(sanitizeLabel(42, 'repli'), 'repli');
  assert.equal(sanitizeLabel('   ', 'repli'), 'repli');

  assert.equal(sanitizeId('abc'), 'abc');
  assert.equal(sanitizeId(''), '');
  assert.equal(sanitizeId('x'.repeat(300)), '');
  assert.equal(sanitizeId(null), '');
});

test('la liste des ports trie, nomme et refuse ce qui n’en est pas', () => {
  const map = [
    ['1', { id: '1', type: 'input', name: 'Launchkey', manufacturer: 'Novation', state: 'connected', connection: 'open' }],
    ['2', { id: '2', type: 'output', name: 'Synthé', state: 'connected', connection: 'closed' }],
    ['3', { id: '3', type: 'input', name: '', state: 'nawak', connection: 'nawak' }],
    ['4', { type: 'input', name: 'sans identifiant' }],
    ['5', null],
  ];
  const inputs = portList(map, 'input', (n) => `Port ${n}`);
  assert.equal(inputs.length, 2);
  assert.deepEqual(inputs[0], { id: '1', name: 'Launchkey', manufacturer: 'Novation', version: '', state: 'connected', connection: 'open' });
  // Un port sans nom en reçoit un plutôt que de laisser une ligne vide, et un
  // état inconnu retombe du côté prudent.
  assert.equal(inputs[1].name, 'Port 2');
  assert.equal(inputs[1].state, 'disconnected');
  assert.equal(inputs[1].connection, 'closed');

  assert.equal(portList(map, 'output').length, 1);
  assert.deepEqual(portList(null, 'input'), []);
  assert.deepEqual(portList({}, 'input'), []);
  // Le nombre de ports est borné : un système qui en annonce mille n'en
  // affiche pas mille.
  const many = Array.from({ length: 100 }, (_, i) => ({ id: `p${i}`, type: 'input', name: `P${i}` }));
  assert.equal(portList(many, 'input').length, 32);
});

/* ------------------------------- Les erreurs ------------------------------ */

test('l’absence de l’API est annoncée comme telle, jamais comme une liste vide', () => {
  assert.equal(unsupportedKey({ secureContext: true, hasRequestMIDIAccess: true }), null);
  assert.equal(unsupportedKey({ secureContext: false, hasRequestMIDIAccess: true }), 'midi.errInsecure');
  assert.equal(unsupportedKey({ secureContext: true, hasRequestMIDIAccess: false }), 'midi.errNoApi');
  assert.equal(unsupportedKey(), 'midi.errNoApi');

  assert.equal(errorKey({ name: 'SecurityError' }), 'midi.errDenied');
  assert.equal(errorKey({ name: 'NotAllowedError' }), 'midi.errDenied');
  assert.equal(errorKey({ name: 'AbortError' }), 'midi.errBusy');
  assert.equal(errorKey({ name: 'NotSupportedError' }), 'midi.errNoApi');
  assert.equal(errorKey(new Error('boum')), 'midi.errUnknown');
  assert.equal(errorKey(null), 'midi.errUnknown');
});

/* ------------------------------ Les réglages ------------------------------ */

test('les réglages relus du stockage sont validés, port et SysEx exclus', () => {
  assert.deepEqual(normalizeSettings(undefined), { ...DEFAULTS });
  assert.deepEqual(normalizeSettings('nawak'), { ...DEFAULTS });

  const s = normalizeSettings({
    hideClock: 'oui', channel: 42, types: ['note', 'nawak'], portId: 'volé',
    autoScroll: false, keyboard: false, sendChannel: 99, sendNote: -5,
    sendVelocity: 500, sendController: 8, sendValue: 3, sendProgram: 1.4,
  });
  assert.equal(s.hideClock, DEFAULTS.hideClock, 'une chaîne n’est pas un booléen');
  assert.equal(s.channel, 'all', 'un canal hors bornes retombe sur « tous »');
  assert.deepEqual(s.types, ['note'], 'un type inconnu est écarté');
  assert.equal(s.portId, 'all', 'le port choisi n’est jamais persisté');
  assert.equal(s.autoScroll, false);
  assert.equal(s.sendChannel, 1);
  assert.equal(s.sendNote, DEFAULTS.sendNote);
  assert.equal(s.sendVelocity, DEFAULTS.sendVelocity);
  assert.equal(s.sendController, 8);
  assert.equal(s.sendProgram, 1, 'un décimal est arrondi, pas refusé');
  assert.ok(!('sysex' in s), 'la permission SysEx ne se persiste pas');

  // Une liste de types vidée entièrement rendrait le flux muet sans le dire :
  // elle retombe sur tout.
  assert.deepEqual(normalizeSettings({ types: [] }).types, [...FILTER_TYPES]);
  // Et les clés qui polluent un prototype n'entrent pas.
  const polluted = normalizeSettings(JSON.parse('{"__proto__": {"hideClock": false}}'));
  assert.equal(polluted.hideClock, true);
  assert.equal({}.hideClock, undefined);

  assert.equal(normalizeSettings({ channel: 7 }).channel, 7);
  assert.equal(normalizeSettings({ channel: '7' }).channel, 7);
});

/* ------------------------------ Les traductions --------------------------- */

test('chaque type, chaque état et chaque contrôleur nommé a ses deux libellés', () => {
  const kinds = ['noteOn', 'noteOff', 'polyAftertouch', 'controlChange', 'programChange',
    'channelPressure', 'pitchBend', 'sysex', 'timecode', 'songPosition', 'songSelect',
    'tuneRequest', 'clock', 'start', 'continue', 'stop', 'activeSensing', 'reset', 'unknown'];
  for (const kind of kinds) {
    assert.ok(EN[`midi.msg.${kind}`], `midi.msg.${kind} manque en anglais`);
    assert.ok(FR[`midi.msg.${kind}`], `midi.msg.${kind} manque en français`);
  }
  for (const type of FILTER_TYPES) {
    assert.ok(EN[`midi.type.${type}`] && FR[`midi.type.${type}`], `midi.type.${type}`);
  }
  for (const state of ['connected', 'disconnected']) {
    assert.ok(EN[`midi.state.${state}`] && FR[`midi.state.${state}`], `midi.state.${state}`);
  }
  for (const conn of ['open', 'closed', 'pending']) {
    assert.ok(EN[`midi.conn.${conn}`] && FR[`midi.conn.${conn}`], `midi.conn.${conn}`);
  }
  for (const cc of NAMED_CC) {
    assert.equal(ccNameKey(cc), `midi.cc.${cc}`);
    assert.ok(EN[`midi.cc.${cc}`] && FR[`midi.cc.${cc}`], `midi.cc.${cc}`);
  }
  // Un CC sans nom attribué n'en invente pas un.
  assert.equal(ccNameKey(42), null);
  assert.equal(ccNameKey(3), null);

  // Et toutes les clés d'erreur que le module pur peut rendre existent.
  for (const key of ['midi.errInsecure', 'midi.errNoApi', 'midi.errDenied', 'midi.errBusy',
    'midi.errUnknown', 'midi.errRawEmpty', 'midi.errRawLong', 'midi.errRawByte',
    'midi.errRawStatus', 'midi.errRawData', 'midi.errRawSysex']) {
    assert.ok(EN[key] && FR[key], key);
  }
});
