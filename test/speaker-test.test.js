/* Ticket #112 — test de haut-parleurs et de casque.

   L'outil lui-même a besoin d'un navigateur : un AudioContext, un
   oscillateur, une sortie audio. Ce qui se teste est la couche du dessous, et
   c'est là que les fautes se feraient — un balayage interpolé linéairement,
   un canal inversé, un libellé de périphérique écrit par le système, un
   `deviceId` recopié tel quel dans un `setSinkId()`, une préférence relue
   depuis un `localStorage` trafiqué.

   Une famille de tests compte plus que les autres, et c'est celle de la
   sécurité de l'écoute : le niveau ne se persiste pas, il ne se restaure pas,
   il redémarre bas quoi qu'il arrive, et une valeur absurde retombe sur le
   départ discret et jamais sur le maximum. Un outil qui peut abîmer une
   oreille n'a pas droit au bénéfice du doute.

   S'y ajoutent les règles de la famille « Entrées et sorties » : l'outil se
   range avec le micro, il libère tout en sortant, et rien ne part sur le
   réseau. */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  BEEP_SEQUENCE, CHANNELS, DEFAULTS, DEFAULT_PAN_SECONDS, DEFAULT_SWEEP_SECONDS,
  LOUD_LEVEL, MAX_AMPLITUDE, MAX_HZ, MAX_LEVEL, MIN_HZ, MIN_LEVEL, NOISES,
  PAN_SECONDS, PHASES, RAMP_FLOOR, RAMP_SECONDS, SOURCES, START_LEVEL, STEP_HZ,
  SUBBASS_HZ, SUBBASS_LEVEL, SWEEP_MODES, SWEEP_SECONDS, TONE_SECONDS,
  WAVEFORMS,
  beepSteps, channelGains, clampChannel, clampHz, clampLevel, clampNoise,
  clampPhase, clampToneSeconds, clampWaveform, formatHz, levelAmplitude,
  levelDb, normalizeSettings, outputDevices, panAt, panGains, phaseGains,
  pinkFrom, rampTo, sanitizeLabel, sinkId, sinkSupport, stepAt, stripLevel,
  sweepHz, sweepProgress, sweepSteps, unsupportedKey, warnKeys, waveformTrim,
  whiteNoise,
} from '../public/js/lib/speaker-test.js';
import { EN } from '../public/js/i18n/en.js';
import { FR } from '../public/js/i18n/fr.js';
import { TOOLS, byId, search } from '../public/js/registry.js';
import { ICON_NAMES } from '../public/js/icons.js';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

/* ------------------------- Sécurité de l'écoute --------------------------- */
/* Ces huit tests sont la raison d'être du fichier. Si l'un tombe, l'outil est
   dangereux, pas seulement cassé. */

test('le niveau de départ est bas, et il ne bouge pas au fil des versions', () => {
  assert.ok(START_LEVEL > 0, 'un départ muet ferait croire à une panne');
  assert.ok(START_LEVEL <= 20, `départ à ${START_LEVEL} % : beaucoup trop haut pour un casque`);
  assert.equal(clampLevel(START_LEVEL), START_LEVEL);
});

test('aucun niveau ne survit au localStorage, sous aucun nom', () => {
  const hostile = {
    level: 100, gain: 100, volume: 100, amplitude: 1,
    sweepFrom: 50, sweepTo: 5000,
  };
  const kept = stripLevel(hostile);
  for (const key of ['level', 'gain', 'volume', 'amplitude']) {
    assert.equal(key in kept, false, `${key} a survécu`);
  }
  assert.equal(kept.sweepFrom, 50, 'le reste des préférences est conservé');
  const clean = normalizeSettings(hostile);
  for (const key of ['level', 'gain', 'volume', 'amplitude']) {
    assert.equal(key in clean, false, `${key} est ressorti de normalizeSettings`);
  }
});

test('les réglages par défaut ne portent pas de niveau', () => {
  for (const key of ['level', 'gain', 'volume', 'amplitude']) {
    assert.equal(key in DEFAULTS, false);
  }
});

test('clampLevel — une valeur absurde retombe au départ discret, jamais au maximum', () => {
  for (const bad of [undefined, null, NaN, 'fort', {}, [], Infinity, () => 1]) {
    assert.equal(clampLevel(bad), START_LEVEL, `${String(bad)}`);
  }
  assert.equal(clampLevel(-40), MIN_LEVEL);
  assert.equal(clampLevel(1e9), MAX_LEVEL);
  assert.equal(clampLevel('55'), 55);
  assert.equal(clampLevel(12.4), 12);
});

test('levelAmplitude — croissante, plafonnée sous le plein niveau, et douce en bas', () => {
  assert.equal(levelAmplitude(0), 0);
  assert.equal(levelAmplitude(MAX_LEVEL), MAX_AMPLITUDE);
  assert.ok(MAX_AMPLITUDE < 1, 'le plein niveau numérique n’est pas un signal de test');
  let prev = -1;
  for (let l = 0; l <= 100; l += 5) {
    const a = levelAmplitude(l);
    assert.ok(a > prev, `non croissante à ${l}`);
    assert.ok(a >= 0 && a <= MAX_AMPLITUDE);
    prev = a;
  }
  // Le curseur au quart ne donne pas le quart de l'amplitude : la loi carrée
  // laisse toute la place au bas de la course, là où on veut qu'on reste.
  assert.ok(levelAmplitude(25) < MAX_AMPLITUDE / 4);
});

test('levelDb — un décibel, et null pour le silence qui n’en a pas', () => {
  assert.equal(levelDb(0), null);
  assert.ok(levelDb(MAX_LEVEL) < 0, 'sous 0 dBFS');
  assert.ok(levelDb(START_LEVEL) < -30, 'le départ est vraiment discret');
  assert.ok(levelDb(100) > levelDb(50));
});

test('warnKeys — les graves à niveau élevé sont signalés, le reste ne crie pas', () => {
  assert.deepEqual(warnKeys({ hz: 30, level: SUBBASS_LEVEL }), ['spk.warnSubBass']);
  assert.deepEqual(warnKeys({ hz: 30, level: SUBBASS_LEVEL - 1 }), []);
  assert.deepEqual(warnKeys({ hz: SUBBASS_HZ, level: 100 }), ['spk.warnLoud']);
  assert.deepEqual(warnKeys({ hz: 25, level: 100 }), ['spk.warnSubBass', 'spk.warnLoud']);
  assert.deepEqual(warnKeys({ level: LOUD_LEVEL }), ['spk.warnLoud']);
  assert.deepEqual(warnKeys({ level: LOUD_LEVEL - 1 }), []);
  assert.deepEqual(warnKeys(), [], 'sans argument, pas d’alarme fantôme');
  assert.deepEqual(warnKeys({ hz: 'grave', level: 'fort' }), [], 'une entrée absurde n’invente rien');
});

test('rampTo — jamais zéro ni négatif : une rampe exponentielle n’en veut pas', () => {
  assert.ok(RAMP_SECONDS > 0 && RAMP_SECONDS < 0.5, 'audible mais sans clic');
  assert.ok(RAMP_FLOOR > 0);
  for (const bad of [0, -1, NaN, null, undefined, 'fort']) {
    const r = rampTo(bad);
    assert.ok(r.from > 0 && r.to > 0, `${String(bad)} a produit un zéro`);
  }
  assert.equal(rampTo(0.5).to, 0.5);
  assert.equal(rampTo(12).to, 1, 'plafonné à l’unité');
  assert.equal(rampTo(0.4).from, RAMP_FLOOR);
});

/* ------------------------------ Fréquences -------------------------------- */

test('clampHz — l’audible, et un repli pour ce qui n’en est pas', () => {
  assert.equal(clampHz(1000), 1000);
  assert.equal(clampHz(5), MIN_HZ);
  assert.equal(clampHz(48000), MAX_HZ);
  assert.equal(clampHz('440'), 440);
  for (const bad of [0, -100, NaN, null, undefined, 'grave', {}]) {
    assert.equal(clampHz(bad, 1000), 1000, `${String(bad)}`);
  }
  assert.equal(clampHz(0, MIN_HZ), MIN_HZ, 'le repli est celui qu’on demande');
});

test('formatHz — hertz sous mille, kilohertz au-dessus', () => {
  assert.equal(formatHz(50), '50 Hz');
  assert.equal(formatHz(31.5), '31.5 Hz');
  assert.equal(formatHz(999), '999 Hz');
  assert.equal(formatHz(1000), '1 kHz');
  assert.equal(formatHz(1234), '1.23 kHz');
  assert.equal(formatHz(20000), '20 kHz');
  assert.equal(formatHz(-1), '');
  assert.equal(formatHz('mille'), '');
});

test('sweepProgress — bornée à [0, 1], et nulle pour une durée absurde', () => {
  assert.equal(sweepProgress(0, 20), 0);
  assert.equal(sweepProgress(10, 20), 0.5);
  assert.equal(sweepProgress(40, 20), 1);
  assert.equal(sweepProgress(-5, 20), 0);
  assert.equal(sweepProgress(5, 0), 0);
  assert.equal(sweepProgress('x', 20), 0);
});

test('sweepHz — interpolation logarithmique : chaque octave dure autant', () => {
  assert.equal(sweepHz(0, 20, 20000), 20);
  assert.ok(Math.abs(sweepHz(1, 20, 20000) - 20000) < 1e-9);
  // À mi-parcours, la moyenne géométrique — 632 Hz — et non les 10 010 Hz
  // qu'une interpolation linéaire donnerait.
  const middle = sweepHz(0.5, 20, 20000);
  assert.ok(Math.abs(middle - Math.sqrt(20 * 20000)) < 1e-6);
  assert.ok(middle < 1000, `mi-parcours à ${middle} Hz : l’interpolation est linéaire`);
  // Deux quarts consécutifs couvrent le même rapport de fréquences.
  const r1 = sweepHz(0.25, 20, 20000) / sweepHz(0, 20, 20000);
  const r2 = sweepHz(0.5, 20, 20000) / sweepHz(0.25, 20, 20000);
  assert.ok(Math.abs(r1 - r2) < 1e-9);
  assert.equal(sweepHz(-1, 20, 20000), 20, 'bornée en bas');
  assert.equal(sweepHz(2, 20, 20000), 20000, 'bornée en haut');
});

test('sweepSteps — les tiers d’octave de la plage, dans l’ordre demandé', () => {
  const all = sweepSteps(20, 20000);
  assert.deepEqual(all, STEP_HZ);
  const narrow = sweepSteps(100, 400);
  assert.deepEqual(narrow, [100, 125, 160, 200, 250, 315, 400]);
  const down = sweepSteps(400, 100);
  assert.deepEqual(down, [400, 315, 250, 200, 160, 125, 100], 'à l’envers si on descend');
  // Une plage si étroite qu'aucun palier normalisé n'y tombe sonne quand même,
  // à ses deux bouts.
  const tiny = sweepSteps(1010, 1020);
  assert.deepEqual(tiny, [1010, 1020]);
});

test('stepAt — chaque palier a la même part du temps', () => {
  const steps = [100, 200, 400];
  assert.equal(stepAt(0, steps), 100);
  assert.equal(stepAt(0.4, steps), 200);
  assert.equal(stepAt(1, steps), 400, 'la fin reste sur le dernier palier');
  assert.equal(stepAt(2, steps), 400);
  assert.equal(stepAt(-1, steps), 100);
  assert.equal(stepAt(0, []), STEP_HZ[0], 'une liste vide retombe sur les tiers d’octave');
});

test('les paliers sont ceux de l’ISO 266, croissants et dans l’audible', () => {
  assert.equal(STEP_HZ[0], MIN_HZ);
  assert.equal(STEP_HZ[STEP_HZ.length - 1], MAX_HZ);
  for (let i = 1; i < STEP_HZ.length; i += 1) {
    assert.ok(STEP_HZ[i] > STEP_HZ[i - 1], `${STEP_HZ[i]} après ${STEP_HZ[i - 1]}`);
    const ratio = STEP_HZ[i] / STEP_HZ[i - 1];
    assert.ok(ratio > 1.15 && ratio < 1.35, `écart de ${ratio} : ce n’est pas un tiers d’octave`);
  }
});

/* -------------------------------- Canaux ---------------------------------- */

test('channelGains — gauche, droite, les deux, et rien d’autre', () => {
  assert.deepEqual(channelGains('left'), { left: 1, right: 0 });
  assert.deepEqual(channelGains('right'), { left: 0, right: 1 });
  assert.deepEqual(channelGains('both'), { left: 1, right: 1 });
  // Une valeur inconnue sonne des deux côtés : le pire cas est un test qu'on
  // refait, pas un canal qu'on croit mort à tort.
  assert.deepEqual(channelGains('centre'), { left: 1, right: 1 });
  assert.deepEqual(channelGains(undefined), { left: 1, right: 1 });
});

test('clampChannel — l’énumération, et le repli sur les deux', () => {
  for (const c of CHANNELS) assert.equal(clampChannel(c), c);
  assert.equal(clampChannel('LEFT'), 'both');
  assert.equal(clampChannel(null), 'both');
});

test('beepSteps — un palier par canal, gauche en premier', () => {
  const steps = beepSteps(1.4);
  assert.deepEqual(steps.map((s) => s.channel), BEEP_SEQUENCE);
  assert.equal(steps[0].channel, 'left');
  for (const s of steps) assert.equal(s.seconds, 1.4);
  // Une durée absurde donne un palier audible, jamais zéro (rien ne sonnerait)
  // ni une éternité.
  for (const bad of [0, -3, NaN, 'long', null]) {
    for (const s of beepSteps(bad)) assert.ok(s.seconds > 0 && s.seconds <= 10, String(bad));
  }
  for (const s of beepSteps(1000)) assert.ok(s.seconds <= 10, 'plafonné');
  assert.deepEqual(beepSteps(1, ['left', 'nowhere']).map((s) => s.channel), ['left', 'both']);
});

/* --------------------------------- Phase ---------------------------------- */

test('phaseGains — en opposition, un des deux canaux est multiplié par −1', () => {
  assert.deepEqual(phaseGains('normal'), { left: 1, right: 1 });
  assert.deepEqual(phaseGains('inverted'), { left: 1, right: -1 });
  assert.deepEqual(phaseGains('renverse'), { left: 1, right: 1 }, 'le repli est la phase normale');
  for (const p of PHASES) assert.equal(clampPhase(p), p);
  assert.equal(clampPhase(42), 'normal');
});

/* ------------------------------ Panoramique ------------------------------- */

test('panAt — un triangle : de gauche à droite et retour, à vitesse constante', () => {
  assert.equal(panAt(0, 8), -1);
  assert.equal(panAt(2, 8), 0, 'le centre au quart du cycle');
  assert.equal(panAt(4, 8), 1);
  assert.equal(panAt(6, 8), 0);
  assert.ok(Math.abs(panAt(8, 8) - (-1)) < 1e-12, 'le cycle boucle');
  assert.equal(panAt(-2, 8), 0, 'un temps négatif reste dans le cycle');
  for (const bad of [NaN, null, 'trois']) assert.equal(panAt(bad, 8), 0);
  assert.equal(panAt(3, 0), 0, 'une période nulle ne divise rien');
  for (let t = 0; t < 16; t += 0.37) {
    const x = panAt(t, 8);
    assert.ok(x >= -1 && x <= 1, `${x} hors bornes`);
  }
});

test('panGains — puissance constante : la sonie ne bouge pas quand l’image bouge', () => {
  const centre = panGains(0);
  assert.ok(Math.abs(centre.left - centre.right) < 1e-12, 'le centre est centré');
  assert.ok(Math.abs(panGains(-1).left - 1) < 1e-12);
  assert.ok(Math.abs(panGains(-1).right) < 1e-12);
  assert.ok(Math.abs(panGains(1).right - 1) < 1e-12);
  for (let x = -1; x <= 1; x += 0.1) {
    const g = panGains(x);
    const power = g.left * g.left + g.right * g.right;
    assert.ok(Math.abs(power - 1) < 1e-9, `puissance ${power} à ${x}`);
  }
  assert.deepEqual(panGains(9), panGains(1), 'borné à droite');
  assert.deepEqual(panGains('ailleurs'), panGains(0));
});

/* --------------------------------- Bruit ---------------------------------- */

/** Un générateur reproductible : un test ne se joue pas aux dés. */
function seeded(seed = 1) {
  let x = seed >>> 0;
  return () => {
    x ^= x << 13; x >>>= 0;
    x ^= x >> 17;
    x ^= x << 5; x >>>= 0;
    return x / 4294967296;
  };
}

/** L'énergie des différences successives : une mesure grossière mais honnête
    de ce qui vit dans le haut du spectre. */
function highEnergy(samples) {
  let sum = 0;
  for (let i = 1; i < samples.length; i += 1) {
    const d = samples[i] - samples[i - 1];
    sum += d * d;
  }
  return sum / (samples.length - 1);
}

const energy = (samples) => {
  let sum = 0;
  for (const v of samples) sum += v * v;
  return sum / samples.length;
};

test('whiteNoise — borné, de la longueur demandée, et reproductible', () => {
  const w = whiteNoise(1000, seeded(7));
  assert.equal(w.length, 1000);
  for (const v of w) assert.ok(v >= -1 && v <= 1 && Number.isFinite(v));
  assert.deepEqual([...whiteNoise(50, seeded(7))], [...whiteNoise(50, seeded(7))]);
  assert.equal(whiteNoise(0).length, 0);
  assert.equal(whiteNoise(-5).length, 0);
  assert.equal(whiteNoise('cent').length, 0);
  // Une source de hasard cassée ne produit pas de NaN dans un tampon audio.
  for (const v of whiteNoise(20, () => NaN)) assert.equal(v, 0);
});

test('pinkFrom — le spectre penche vers le grave, et rien ne dépasse', () => {
  const white = whiteNoise(16384, seeded(3));
  const pink = pinkFrom(white);
  assert.equal(pink.length, white.length);
  for (const v of pink) assert.ok(Number.isFinite(v) && v >= -1 && v <= 1);
  // Normalisé : la crête vaut exactement 1, donc c'est le niveau maître, et
  // lui seul, qui décide du volume.
  let max = 0;
  for (const v of pink) max = Math.max(max, Math.abs(v));
  assert.ok(Math.abs(max - 1) < 1e-6, `crête à ${max}`);
  // Le rose a la même énergie par octave : rapporté à son énergie totale, il
  // en a bien moins dans l'aigu que le blanc.
  const tiltPink = highEnergy(pink) / energy(pink);
  const tiltWhite = highEnergy(white) / energy(white);
  assert.ok(tiltPink < tiltWhite / 2, `pente ${tiltPink} contre ${tiltWhite} : ce n’est pas rose`);
});

test('pinkFrom — déterministe, et solide face à une entrée absurde', () => {
  const white = whiteNoise(256, seeded(11));
  assert.deepEqual([...pinkFrom(white)], [...pinkFrom(white)]);
  assert.equal(pinkFrom(null).length, 0);
  assert.equal(pinkFrom(undefined).length, 0);
  assert.equal(pinkFrom('bruit').length, 0);
  const dirty = pinkFrom([NaN, Infinity, 'x', null, 0.5, -0.5, 40, -40]);
  for (const v of dirty) assert.ok(Number.isFinite(v));
});

test('clampNoise — rose ou blanc, rose par défaut', () => {
  for (const n of NOISES) assert.equal(clampNoise(n), n);
  assert.equal(clampNoise('brun'), 'pink');
  assert.equal(clampNoise(undefined), 'pink');
});

/* ------------------------------- Tonalités -------------------------------- */

test('clampWaveform — les quatre formes de l’oscillateur, et rien d’autre', () => {
  for (const w of WAVEFORMS) assert.equal(clampWaveform(w), w);
  // Un `type` inventé ferait lever l'oscillateur : le repli n'est pas
  // cosmétique, il tient l'outil debout.
  assert.equal(clampWaveform('custom'), 'sine');
  assert.equal(clampWaveform(null), 'sine');
});

test('waveformTrim — les formes riches sortent moins fort, à curseur égal', () => {
  assert.equal(waveformTrim('sine'), 1);
  assert.ok(waveformTrim('square') < waveformTrim('triangle'));
  assert.ok(waveformTrim('sawtooth') < waveformTrim('triangle'));
  for (const w of [...WAVEFORMS, 'inconnu']) {
    const trim = waveformTrim(w);
    assert.ok(trim > 0 && trim <= 1, `${w} : ${trim}`);
  }
});

test('clampToneSeconds — la liste offerte, zéro compris', () => {
  for (const n of TONE_SECONDS) assert.equal(clampToneSeconds(n), n);
  assert.equal(clampToneSeconds(0), 0, 'zéro veut dire « jusqu’à l’arrêt »');
  assert.equal(clampToneSeconds(3600), 2, 'une durée hors liste retombe au défaut');
  assert.equal(clampToneSeconds('deux'), 2);
});

/* ------------------------------ Périphériques ----------------------------- */

test('outputDevices — ne garde que les sorties audio, le défaut en tête', () => {
  const list = [
    { kind: 'audioinput', deviceId: 'mic', label: 'Micro USB' },
    { kind: 'videoinput', deviceId: 'cam', label: 'Webcam' },
    { kind: 'audiooutput', deviceId: 'abc', label: 'Casque USB' },
    { kind: 'audiooutput', deviceId: 'default', label: 'Haut-parleurs intégrés' },
  ];
  const out = outputDevices(list);
  assert.deepEqual(out.map((d) => d.deviceId), ['default', 'abc']);
  assert.equal(out[0].isDefault, true);
  assert.deepEqual(out.map((d) => d.label), ['Haut-parleurs intégrés', 'Casque USB']);
});

test('outputDevices — avant l’autorisation, des noms de repli numérotés', () => {
  const list = [
    { kind: 'audiooutput', deviceId: 'a', label: '' },
    { kind: 'audiooutput', deviceId: 'b', label: '   ' },
  ];
  const out = outputDevices(list, (n) => `Sortie ${n}`);
  assert.deepEqual(out.map((d) => d.label), ['Sortie 1', 'Sortie 2']);
  assert.deepEqual(out.map((d) => d.named), [false, false]);
});

test('outputDevices — entrée hostile : bornée en nombre, en type et en identifiant', () => {
  assert.deepEqual(outputDevices(null), []);
  assert.deepEqual(outputDevices('périphériques'), []);
  assert.deepEqual(outputDevices([null, 42, 'x', {}]), []);
  const many = Array.from({ length: 100 }, (_, i) => ({
    kind: 'audiooutput', deviceId: `id${i}`, label: `Sortie ${i}`,
  }));
  assert.ok(outputDevices(many).length <= 16);
  const injected = outputDevices([
    { kind: 'audiooutput', deviceId: 'a"; drop--', label: 'Piégé' },
    { kind: 'audiooutput', deviceId: 'ok', label: 'Bon' },
  ]);
  assert.deepEqual(injected.map((d) => d.deviceId), ['ok'], 'un deviceId douteux est jeté');
});

test('sanitizeLabel — pas de commande, pas de renversement, pas de roman', () => {
  assert.equal(sanitizeLabel('Casque  Bluetooth'), 'Casque Bluetooth');
  assert.equal(sanitizeLabel('Sortie‮elbac'), 'Sortie elbac');
  assert.equal(sanitizeLabel('a'.repeat(500)).length, 72);
  assert.equal(sanitizeLabel('   '), '');
  assert.equal(sanitizeLabel('', 'Sortie 1'), 'Sortie 1');
  assert.equal(sanitizeLabel(42, 'Sortie 1'), 'Sortie 1');
});

test('sinkId — ce qui part dans setSinkId() est vérifié, ou vide', () => {
  assert.equal(sinkId('AbC-123_x='), 'AbC-123_x=');
  assert.equal(sinkId('default'), '', 'le défaut se demande par la chaîne vide');
  assert.equal(sinkId(''), '');
  assert.equal(sinkId('id with space'), '');
  assert.equal(sinkId('<script>'), '');
  assert.equal(sinkId('x'.repeat(600)), '');
  assert.equal(sinkId(null), '');
});

test('sinkSupport — le contexte d’abord, l’élément ensuite, l’aveu en dernier', () => {
  assert.equal(sinkSupport({ hasContextSinkId: true, hasElementSinkId: true }), 'context');
  assert.equal(sinkSupport({ hasElementSinkId: true }), 'element');
  assert.equal(sinkSupport({}), 'none');
  assert.equal(sinkSupport(), 'none');
});

test('unsupportedKey — un navigateur sans Web Audio le lit en toutes lettres', () => {
  assert.equal(unsupportedKey({ hasAudioContext: true }), '');
  assert.equal(unsupportedKey({ hasAudioContext: false }), 'spk.errNoApi');
  assert.equal(unsupportedKey(), 'spk.errNoApi');
  assert.ok(EN[unsupportedKey()], 'la clé existe en anglais');
  assert.ok(FR[unsupportedKey()], 'la clé existe en français');
});

/* -------------------------------- Réglages -------------------------------- */

test('normalizeSettings — un localStorage trafiqué ne décide de rien', () => {
  const clean = normalizeSettings({
    sweepFrom: -50, sweepTo: 1e9, sweepMode: 'aléatoire', sweepSeconds: 9999,
    noise: 'brun', panSeconds: 0, toneHz: 'grave', waveform: 'custom',
    toneSeconds: 3600, channel: 'centre',
    __proto__: { polluted: true },
  });
  assert.equal(clean.sweepFrom, MIN_HZ);
  assert.equal(clean.sweepTo, MAX_HZ);
  assert.equal(clean.sweepMode, 'continuous');
  assert.equal(clean.sweepSeconds, DEFAULT_SWEEP_SECONDS);
  assert.equal(clean.noise, 'pink');
  assert.equal(clean.panSeconds, DEFAULT_PAN_SECONDS);
  assert.equal(clean.toneHz, 1000);
  assert.equal(clean.waveform, 'sine');
  assert.equal(clean.toneSeconds, 2);
  assert.equal(clean.channel, 'both');
  assert.equal(({}).polluted, undefined, 'aucune pollution de prototype');
  assert.deepEqual(Object.keys(clean).sort(), Object.keys(DEFAULTS).sort());
});

test('normalizeSettings — une plage à l’envers est remise à l’endroit', () => {
  const clean = normalizeSettings({ sweepFrom: 8000, sweepTo: 200 });
  assert.equal(clean.sweepFrom, 200);
  assert.equal(clean.sweepTo, 8000);
});

test('normalizeSettings — les valeurs légitimes traversent intactes', () => {
  const wanted = {
    sweepFrom: 100, sweepTo: 8000, sweepMode: 'steps', sweepSeconds: 30,
    noise: 'white', panSeconds: 4, toneHz: 440, waveform: 'triangle',
    toneSeconds: 5, channel: 'left',
  };
  assert.deepEqual(normalizeSettings(wanted), wanted);
  assert.deepEqual(normalizeSettings(DEFAULTS), DEFAULTS);
});

test('normalizeSettings — rien du tout donne les défauts', () => {
  for (const empty of [undefined, null, 'réglages', 42, []]) {
    assert.deepEqual(normalizeSettings(empty), DEFAULTS, String(empty));
  }
});

test('les listes offertes contiennent bien les valeurs par défaut', () => {
  assert.ok(SWEEP_SECONDS.includes(DEFAULTS.sweepSeconds));
  assert.ok(PAN_SECONDS.includes(DEFAULTS.panSeconds));
  assert.ok(TONE_SECONDS.includes(DEFAULTS.toneSeconds));
  assert.ok(SWEEP_MODES.includes(DEFAULTS.sweepMode));
  assert.ok(NOISES.includes(DEFAULTS.noise));
  assert.ok(WAVEFORMS.includes(DEFAULTS.waveform));
  assert.ok(CHANNELS.includes(DEFAULTS.channel));
});

/* ---------------------------- Rangement et famille ------------------------ */

test('l’outil rejoint la famille « Entrées et sorties » du ticket #108', () => {
  const tool = byId('speaker-test');
  assert.ok(tool, 'l’outil est inscrit au registre');
  assert.equal(tool.category, 'io');
  assert.equal(tool.icon, 'speaker');
  assert.ok(ICON_NAMES.includes('speaker'), 'l’icône existe');
  // Il se range à côté du testeur de micro, dont il est le pendant.
  assert.equal(byId('mic-test').category, 'io');
});

test('les deux catalogues nomment, décrivent et indexent l’outil', () => {
  for (const [lang, cat] of [['en', EN], ['fr', FR]]) {
    for (const suffix of ['name', 'desc', 'keywords']) {
      const key = `tool.speaker-test.${suffix}`;
      assert.ok(cat[key] && cat[key].length > 3, `${lang} : ${key}`);
    }
  }
});

test('toutes les clés spk.* de l’outil existent des deux côtés', () => {
  const sources = [read('public/js/tools/speaker-test.js'), read('public/js/lib/speaker-test.js')];
  const used = new Set();
  for (const src of sources) {
    for (const m of src.matchAll(/t\('(spk\.[a-zA-Z0-9.]+)'/g)) used.add(m[1]);
    for (const m of src.matchAll(/'(spk\.warn[A-Za-z]+)'/g)) used.add(m[1]);
  }
  // Les clés construites à la volée — `spk.channel.${channel}` et compagnie.
  for (const c of CHANNELS) { used.add(`spk.channel.${c}`); used.add(`spk.nowChannel.${c}`); }
  for (const p of PHASES) { used.add(`spk.phase.${p}`); used.add(`spk.nowPhase.${p}`); used.add(`spk.phaseSub.${p}`); }
  for (const n of NOISES) { used.add(`spk.noise.${n}`); used.add(`spk.nowNoise.${n}`); used.add(`spk.noiseSub.${n}`); }
  for (const w of WAVEFORMS) used.add(`spk.wave.${w}`);
  for (const m of SWEEP_MODES) used.add(`spk.sweepMode.${m}`);
  assert.ok(used.size > 40, `seulement ${used.size} clés repérées`);
  for (const key of used) {
    assert.ok(key in EN, `clé manquante en anglais : ${key}`);
    assert.ok(key in FR, `clé manquante en français : ${key}`);
  }
});

test('aucune clé spk.* n’est déclarée sans servir', () => {
  const sources = read('public/js/tools/speaker-test.js') + read('public/js/lib/speaker-test.js');
  const dynamic = [
    /^spk\.channel\./, /^spk\.nowChannel\./, /^spk\.phase\./, /^spk\.nowPhase\./,
    /^spk\.phaseSub\./, /^spk\.noise\./, /^spk\.nowNoise\./, /^spk\.noiseSub\./,
    /^spk\.wave\./, /^spk\.sweepMode\./,
  ];
  for (const key of Object.keys(EN)) {
    if (!key.startsWith('spk.')) continue;
    if (dynamic.some((re) => re.test(key))) continue;
    const bare = key.slice('spk.'.length);
    assert.ok(sources.includes(`spk.${bare}`), `clé jamais utilisée : ${key}`);
  }
});

test('la recherche trouve l’outil par ce qu’on en cherche vraiment', () => {
  for (const lang of ['en', 'fr']) {
    for (const query of ['speaker', 'casque', 'stereo', 'phase', 'bruit rose']) {
      const hit = search(query, lang).some((tool) => tool.id === 'speaker-test');
      assert.ok(hit, `${lang} : « ${query} » ne trouve pas l’outil`);
    }
  }
});

/* ------------------------- Ce que le module promet ------------------------ */

test('le module de l’outil libère tout en sortant, et n’ouvre rien avant un geste', () => {
  const src = read('public/js/tools/speaker-test.js');
  assert.match(src, /sak:unmount/, 'l’outil s’accroche au démontage');
  assert.match(src, /ctx\.close\(\)/, 'le contexte audio est fermé');
  assert.match(src, /cancelAnimationFrame/, 'la boucle d’affichage est arrêtée');
  // Le contexte n'existe pas avant un clic : c'est ce qui fait qu'il n'est
  // jamais suspendu par la politique de lecture automatique.
  assert.equal(src.includes('new Ctor()'), true);
  assert.match(src, /ensureContext/, 'le contexte est créé à la demande');
  assert.ok(!/mount\(root\)[\s\S]{0,400}new (Audio)?Ctor/.test(src),
    'aucun AudioContext créé au montage');
});

test('le niveau n’est écrit nulle part, et le son démarre en rampe', () => {
  const src = read('public/js/tools/speaker-test.js');
  assert.ok(!/s\.level\s*=/.test(src), 'le niveau ne va pas dans l’état persistant');
  assert.ok(!/s\.gain\s*=/.test(src), 'ni sous le nom de gain');
  assert.match(src, /let level = START_LEVEL/, 'le niveau est une variable de module');
  assert.match(src, /exponentialRampToValueAtTime/, 'les entrées et sorties sont en rampe');
  assert.ok(!/\.gain\.value\s*=\s*(targetAmplitude\(\)|levelAmplitude)/.test(src)
    || /fadeIn|applyGain/.test(src), 'le gain maître passe par une rampe');
});

test('rien ne sort du navigateur', () => {
  for (const p of ['public/js/tools/speaker-test.js', 'public/js/lib/speaker-test.js']) {
    const src = read(p);
    assert.ok(!/fetch\(|XMLHttpRequest|WebSocket|navigator\.sendBeacon|EventSource/.test(src), p);
    assert.ok(!/https?:\/\//.test(src.replace(/^\s*\*.*$/gm, '')), `${p} : aucune adresse`);
  }
});

test('l’outil n’injecte jamais de HTML', () => {
  for (const p of ['public/js/tools/speaker-test.js', 'public/js/lib/speaker-test.js']) {
    const src = read(p);
    assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write/.test(src), p);
  }
});

test('les six signaux sont nommés, et un seul joue à la fois', () => {
  const src = read('public/js/tools/speaker-test.js');
  for (const kind of SOURCES) {
    assert.ok(src.includes(`'${kind}'`), `le signal ${kind} n’est jamais joué`);
  }
  assert.match(src, /stopAll\(false\)/, 'démarrer un signal arrête le précédent');
});
