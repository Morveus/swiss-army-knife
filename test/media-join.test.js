/* Le collage audio et vidéo : lecture d'un sondage ffmpeg, ordonnancement de
   la timeline, et surtout construction du graphe `filter_complex`.

   Ce que ces tests défendent, dans l'ordre d'importance :

   1. **Rien de ce que l'utilisateur fournit ne devient une option.** Un nom de
      fichier, un nom de transition, une courbe de fondu : tout est soit refusé,
      soit ramené à une valeur de la table fermée du module.
   2. **Le graphe est juste.** Les offsets `xfade` sont ceux d'une accumulation
      qui reprend le recouvrement à chaque étape ; une durée fausse d'un dixième
      de seconde ne se voit pas à l'œil et perd la fin d'un segment.
   3. **Un segment n'est jamais perdu en silence.** Un fondu trop long est
      ramené à zéro et dit ; un clip sans piste utilisable est écarté.

   Les graphes produits ici ont été passés à un vrai ffmpeg pendant l'écriture
   de l'outil : les seize transitions et les quatre courbes s'exécutent. */

import test from 'node:test';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

import {
  MAX_CLIPS, MAX_TOTAL_MS, MAX_TRANSITION_MS, MIN_TRANSITION_MS, MIN_CLIP_MS,
  MODES, VIDEO_TRANSITIONS, AUDIO_CURVES, SIZE_PRESETS, FPS_CHOICES, VIDEO_PRESETS,
  normalizeMode, normalizeTransition, normalizeCurve, normalizePreset, normalizeCrf,
  normalizeSizeId, normalizeFpsChoice, evenDimension,
  parseProbe, normalizeClips, clampTransitionMs, planTimeline, resolveSize, resolveFps,
  inputName, outputName, downloadName, buildAudioArgs, buildVideoArgs,
  estimateBytes, estimateVideoKbps, timelineIssue,
} from '../public/js/lib/media-join.js';
import { installMiniDom, MiniNode, textOf } from './fixtures/mini-dom.js';
import { TOOLS } from '../public/js/registry.js';
import { setLang } from '../public/js/i18n.js';
import { EN } from '../public/js/i18n/en.js';
import { FR } from '../public/js/i18n/fr.js';

/** Le journal que ffmpeg imprime pour `-i fichier`, tel quel. */
const LOG_VIDEO = `
Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'src000':
  Duration: 00:01:23.45, start: 0.000000, bitrate: 1234 kb/s
  Stream #0:0[0x1](und): Video: h264 (High) (avc1 / 0x31637661), yuv420p(tv, bt709), 1920x1080 [SAR 1:1 DAR 16:9], 4991 kb/s, 29.97 fps, 29.97 tbr, 30k tbn
  Stream #0:1[0x2](und): Audio: aac (LC) (mp4a / 0x6134706D), 48000 Hz, stereo, fltp, 128 kb/s
`;

const LOG_SILENT_VIDEO = `
  Duration: 00:00:04.00, start: 0.000000, bitrate: 2837 kb/s
  Stream #0:0[0x1](und): Video: h264 (High) (avc1 / 0x31637661), yuv420p(tv, progressive), 1280x720 [SAR 1:1 DAR 16:9], 2835 kb/s, 25 fps, 25 tbr, 12800 tbn
`;

const LOG_AUDIO = `
Input #0, mp3, from 'src001':
  Duration: 00:03:12.10, start: 0.025057, bitrate: 320 kb/s
  Stream #0:0: Audio: mp3 (mp3float), 44100 Hz, stereo, fltp, 320 kb/s
`;

const clip = (over = {}) => ({
  name: 'src000', durationMs: 5000, hasVideo: true, hasAudio: true, width: 1920, height: 1080, fps: 30, ...over,
});

/* ----------------------------- le sondage ------------------------------- */

test('parseProbe — durée, pistes, dimensions et cadence', () => {
  assert.deepEqual(parseProbe(LOG_VIDEO), {
    durationMs: 83450, hasVideo: true, hasAudio: true, width: 1920, height: 1080, fps: 29.97,
  });
  assert.deepEqual(parseProbe(LOG_SILENT_VIDEO), {
    durationMs: 4000, hasVideo: true, hasAudio: false, width: 1280, height: 720, fps: 25,
  });
  assert.deepEqual(parseProbe(LOG_AUDIO), {
    durationMs: 192100, hasVideo: false, hasAudio: true, width: 0, height: 0, fps: 0,
  });
});

test('parseProbe — pas de durée lisible, pas de clip', () => {
  assert.equal(parseProbe(''), null);
  assert.equal(parseProbe(null), null);
  assert.equal(parseProbe('Invalid data found when processing input'), null);
  // Une durée nulle est aussi inexploitable qu'une durée absente.
  assert.equal(parseProbe('  Duration: 00:00:00.00, start: 0.0, bitrate: N/A'), null);
});

test('parseProbe — le rapport de pixels n’est pas pris pour la taille', () => {
  // `[SAR 1:1 DAR 16:9]` s'écrit avec des deux-points : seule la taille porte
  // un `x` entre deux suites de chiffres.
  const info = parseProbe(LOG_VIDEO);
  assert.equal(info.width, 1920);
  assert.equal(info.height, 1080);
});

test('parseProbe — une taille absurde est ignorée plutôt que crue', () => {
  const log = '  Duration: 00:00:10.00\n  Stream #0:0: Video: h264, yuv420p, 99999x99999, 30 fps\n';
  const info = parseProbe(log);
  assert.equal(info.hasVideo, true);
  assert.equal(info.width, 0);
  assert.equal(info.height, 0);
});

/* ------------------------------ la timeline ----------------------------- */

test('normalizeClips — le mode décide de ce qui est retenu', () => {
  const list = [
    clip({ name: 'a' }),
    clip({ name: 'b', hasAudio: false }),           // vidéo muette
    clip({ name: 'c', hasVideo: false, width: 0, height: 0, fps: 0 }),   // son seul
  ];
  assert.deepEqual(normalizeClips(list, 'video').map((c) => c.name), ['a', 'b']);
  assert.deepEqual(normalizeClips(list, 'audio').map((c) => c.name), ['a', 'c']);
  // Un mode inconnu retombe sur le son plutôt que de tout laisser passer.
  assert.deepEqual(normalizeClips(list, 'jpeg').map((c) => c.name), ['a', 'c']);
});

test('normalizeClips — l’ordre est celui de l’appelant, jamais trié', () => {
  const list = [clip({ name: 'z', durationMs: 9000 }), clip({ name: 'a', durationMs: 1000 })];
  assert.deepEqual(normalizeClips(list, 'video').map((c) => c.name), ['z', 'a']);
});

test('normalizeClips — bornes, entrées hostiles et plafond', () => {
  assert.deepEqual(normalizeClips(null, 'audio'), []);
  assert.deepEqual(normalizeClips(['pas un objet', 42, null], 'audio'), []);
  assert.deepEqual(normalizeClips([clip({ durationMs: MIN_CLIP_MS - 1 })], 'audio'), []);
  assert.deepEqual(normalizeClips([clip({ durationMs: Number.POSITIVE_INFINITY })], 'audio'), []);
  assert.deepEqual(normalizeClips([clip({ durationMs: '5000' })], 'audio').length, 1);
  // `hasAudio: 'oui'` n'est pas `true` : la comparaison est stricte.
  assert.deepEqual(normalizeClips([clip({ hasAudio: 'oui', hasVideo: false })], 'audio'), []);
  const many = Array.from({ length: MAX_CLIPS + 5 }, (_, i) => clip({ name: `c${i}` }));
  assert.equal(normalizeClips(many, 'video').length, MAX_CLIPS);
});

test('normalizeClips — un clip ne rend que des champs à lui', () => {
  const hostile = clip({ __proto__: { injected: true }, extra: 'ffmpeg -y' });
  const [out] = normalizeClips([hostile], 'audio');
  assert.deepEqual(Object.keys(out).sort(), ['durationMs', 'fps', 'hasAudio', 'hasVideo', 'height', 'name', 'width']);
  assert.equal(out.extra, undefined);
  assert.equal({}.injected, undefined);
});

/* ---------------------------- les transitions --------------------------- */

test('clampTransitionMs — jamais plus de la moitié du plus court segment', () => {
  const list = [clip({ durationMs: 5000 }), clip({ durationMs: 1200 })];
  assert.equal(clampTransitionMs(2000, list), 600);     // 1200 / 2
  assert.equal(clampTransitionMs(400, list), 400);
  assert.equal(clampTransitionMs(999999, list), 600);
});

test('clampTransitionMs — les cas où il n’y a rien à fondre', () => {
  const list = [clip(), clip()];
  assert.equal(clampTransitionMs(0, list), 0);
  assert.equal(clampTransitionMs(MIN_TRANSITION_MS - 1, list), 0);
  assert.equal(clampTransitionMs('bientôt', list), 0);
  assert.equal(clampTransitionMs(500, [clip()]), 0, 'un seul segment ne se fond pas');
  assert.equal(clampTransitionMs(500, []), 0);
  // Un segment plus court que deux fois le minimum ne laisse pas la place.
  assert.equal(clampTransitionMs(500, [clip(), clip({ durationMs: 150 })]), 0);
});

test('clampTransitionMs — le plafond du module tient', () => {
  const list = [clip({ durationMs: 600000 }), clip({ durationMs: 600000 })];
  assert.equal(clampTransitionMs(60000, list), MAX_TRANSITION_MS);
});

test('planTimeline — bout à bout, les durées s’ajoutent', () => {
  const list = [clip({ durationMs: 5000 }), clip({ durationMs: 4000 }), clip({ durationMs: 6000 })];
  assert.deepEqual(planTimeline(list, 0), { transitionMs: 0, offsets: [], totalMs: 15000 });
});

test('planTimeline — avec transition, chaque recouvrement est repris une fois', () => {
  const list = [clip({ durationMs: 5000 }), clip({ durationMs: 4000 }), clip({ durationMs: 6000 })];
  const plan = planTimeline(list, 1000);
  assert.equal(plan.transitionMs, 1000);
  // xfade compte son offset dans le *premier* de ses deux flux, c'est-à-dire
  // dans tout ce qui est déjà collé : 5000-1000, puis (5000+4000-1000)-1000.
  assert.deepEqual(plan.offsets, [4000, 7000]);
  assert.equal(plan.totalMs, 13000);      // 15000 - 2 × 1000
  assert.equal(plan.offsets.length, list.length - 1);
});

test('planTimeline — une timeline vide ou unique ne casse rien', () => {
  assert.deepEqual(planTimeline([], 1000), { transitionMs: 0, offsets: [], totalMs: 0 });
  assert.deepEqual(planTimeline([clip({ durationMs: 3000 })], 1000), { transitionMs: 0, offsets: [], totalMs: 3000 });
});

/* --------------------------- taille et cadence -------------------------- */

test('resolveSize — un préréglage, ou le premier segment', () => {
  const list = [clip({ width: 1442, height: 1081 })];
  assert.deepEqual(resolveSize('720p', list), { width: 1280, height: 720 });
  assert.deepEqual(resolveSize('source', list), { width: 1442, height: 1080 }, 'toujours pair');
  assert.deepEqual(resolveSize('source', []), { width: 1280, height: 720 }, 'valeur de repli');
  assert.deepEqual(resolveSize('n’importe quoi', []), { width: 1280, height: 720 });
});

test('resolveSize — le premier segment qui porte une taille, pas le premier tout court', () => {
  const list = [clip({ width: 0, height: 0 }), clip({ width: 640, height: 480 })];
  assert.deepEqual(resolveSize('source', list), { width: 640, height: 480 });
});

test('evenDimension — pair, borné, jamais NaN', () => {
  assert.equal(evenDimension(1081, 720), 1080);
  assert.equal(evenDimension(99999, 720), 3840);
  assert.equal(evenDimension(1, 720), 720);
  assert.equal(evenDimension('rien', 721), 720);
  assert.equal(evenDimension(NaN, NaN), 16);
});

test('resolveFps — une cadence commune, toujours un nombre', () => {
  assert.equal(resolveFps(50, []), 50);
  assert.equal(resolveFps(0, [clip({ fps: 29.97 })]), 30);
  assert.equal(resolveFps(0, [clip({ fps: 0 }), clip({ fps: 24 })]), 24);
  assert.equal(resolveFps(0, []), 30);
  assert.equal(resolveFps(1000, []), 30, 'hors liste : on retombe sur la source');
  assert.equal(resolveFps(0, [clip({ fps: 1000 })]), 60, 'borné vers le haut');
});

/* ------------------------------ vocabulaire ----------------------------- */

test('les tables fermées ne laissent passer que ce qu’elles contiennent', () => {
  assert.equal(normalizeMode('video'), 'video');
  assert.equal(normalizeMode('image'), 'audio');
  assert.equal(normalizeTransition('wipeleft'), 'wipeleft');
  assert.equal(normalizeTransition('fade,drawtext=text=x'), 'none');
  assert.equal(normalizeTransition('__proto__'), 'none');
  assert.equal(normalizeCurve('log'), 'log');
  assert.equal(normalizeCurve('tri:c2=nofade'), 'tri');
  assert.equal(normalizePreset('medium'), 'medium');
  assert.equal(normalizePreset('placebo'), 'veryfast');
  assert.equal(normalizeSizeId('720p'), '720p');
  assert.equal(normalizeSizeId('4000p'), 'source');
  assert.equal(normalizeFpsChoice(25), 25);
  assert.equal(normalizeFpsChoice(23.976), 0);
  assert.equal(normalizeCrf(10), 16);
  assert.equal(normalizeCrf(99), 34);
  assert.equal(normalizeCrf('trois'), 23);
  assert.deepEqual(MODES, ['audio', 'video']);
  assert.ok(VIDEO_TRANSITIONS.includes('none'));
  assert.ok(FPS_CHOICES.includes(0));
  assert.ok(VIDEO_PRESETS.every((p) => /^[a-z]+$/.test(p)));
  assert.ok(SIZE_PRESETS.every((p) => /^[a-z0-9]+$/.test(p.id)));
});

/* -------------------------------- les noms ------------------------------ */

test('inputName et outputName ne portent que ce que nous écrivons', () => {
  assert.equal(inputName(0), 'src000');
  assert.equal(inputName(7), 'src007');
  assert.equal(inputName(-3), 'src000');
  assert.equal(inputName('sept'), 'src000');
  assert.equal(outputName('mp4'), 'joined.mp4');
  assert.equal(outputName('../../etc/passwd'), 'joined.bin');
  assert.equal(outputName(''), 'joined.bin');
});

test('downloadName — le nom du premier fichier, débarrassé de tout', () => {
  assert.equal(downloadName(['Mes vacances 2024.MP4', 'suite.mov'], 'mp4', 'colle'), 'mes-vacances-2024-colle-2.mp4');
  assert.equal(downloadName(['intro.wav'], 'mp3', 'joined'), 'intro-joined.mp3');
  assert.equal(downloadName([], 'mp3'), 'media-joined.mp3');
  // Un mot de liaison venu d'un catalogue trafiqué ne passe pas dans le nom.
  assert.equal(downloadName(['a.mp3', 'b.mp3'], 'mp3', '"; rm -rf /'), 'a-joined-2.mp3');
  // Un nom de fichier hostile ne ressort pas tel quel.
  assert.match(downloadName(['../../-y.mp3'], 'mp3'), /^[\w-]+\.mp3$/);
});

/* ---------------------------- le graphe audio --------------------------- */

const audioClips = [
  { name: 'src000', durationMs: 5000 },
  { name: 'src001', durationMs: 4000 },
  { name: 'src002', durationMs: 6000 },
];

/** La valeur qui suit une option, pour affirmer sans dépendre de l'ordre. */
const after = (args, flag) => args[args.indexOf(flag) + 1];

test('buildAudioArgs — bout à bout : un concat, un seul flux en sortie', () => {
  const args = buildAudioArgs({ clips: audioClips, format: 'mp3', bitrate: 192, output: 'joined.mp3' });
  assert.deepEqual(args.filter((a) => a === '-i').length ? args.slice(1, 7) : [],
    ['-i', 'src000', '-i', 'src001', '-i', 'src002']);
  const graph = after(args, '-filter_complex');
  assert.match(graph, /\[a0\]\[a1\]\[a2\]concat=n=3:v=0:a=1\[acat\]/);
  assert.equal(after(args, '-map'), '[acat]');
  assert.equal(after(args, '-c:a'), 'libmp3lame');
  assert.equal(after(args, '-b:a'), '192k');
  assert.equal(after(args, '-f'), 'mp3');
  assert.equal(args.at(-1), 'joined.mp3');
  assert.ok(args.includes('-vn'), 'aucune piste vidéo dans un collage sonore');
  assert.ok(args.includes('-map_metadata') && after(args, '-map_metadata') === '-1');
});

test('buildAudioArgs — fondu enchaîné : une chaîne d’acrossfade', () => {
  const args = buildAudioArgs({ clips: audioClips, format: 'opus', transitionMs: 900, curve: 'qsin', output: 'joined.opus' });
  const graph = after(args, '-filter_complex');
  assert.match(graph, /\[a0\]\[a1\]acrossfade=d=0\.900:c1=qsin:c2=qsin\[axf1\]/);
  assert.match(graph, /\[axf1\]\[a2\]acrossfade=d=0\.900:c1=qsin:c2=qsin\[axf\]/);
  assert.equal(after(args, '-map'), '[axf]');
  assert.ok(!graph.includes('concat='), 'le fondu remplace le concat, il ne s’y ajoute pas');
  assert.equal(after(args, '-c:a'), 'libopus');
});

test('buildAudioArgs — un fondu trop long est ramené à zéro, pas tronqué au hasard', () => {
  const args = buildAudioArgs({ clips: [{ name: 'src000', durationMs: 5000 }, { name: 'src001', durationMs: 150 }], transitionMs: 3000, output: 'joined.mp3' });
  assert.match(after(args, '-filter_complex'), /concat=n=2/);
});

test('buildAudioArgs — la normalisation vient après le collage, une seule fois', () => {
  const graph = after(buildAudioArgs({ clips: audioClips, normalize: true, output: 'joined.mp3' }), '-filter_complex');
  assert.match(graph, /\[acat\]loudnorm=I=-16:TP=-1\.5:LRA=11\[aout\]/);
  assert.equal((graph.match(/loudnorm/g) || []).length, 1);
});

test('buildAudioArgs — fréquence, canaux et débit sortent des tables', () => {
  const args = buildAudioArgs({ clips: audioClips, format: 'mp3', bitrate: 999, sampleRate: 22050, channels: 1, output: 'joined.mp3' });
  assert.equal(after(args, '-ar'), '22050');
  assert.equal(after(args, '-ac'), '1');
  assert.equal(after(args, '-b:a'), '320k', 'le débit demandé est ramené au plus proche offert');
  assert.match(after(args, '-filter_complex'), /channel_layouts=mono/);
  // Une fréquence hors liste retombe sur 48 kHz, pas sur la valeur reçue.
  assert.equal(after(buildAudioArgs({ clips: audioClips, sampleRate: 12345, output: 'joined.mp3' }), '-ar'), '48000');
});

test('buildAudioArgs — le WAV n’a pas de débit, l’AAC est mis en tête de fichier', () => {
  const wav = buildAudioArgs({ clips: audioClips, format: 'wav', output: 'joined.wav' });
  assert.equal(after(wav, '-c:a'), 'pcm_s16le');
  assert.ok(!wav.includes('-b:a'));
  const aac = buildAudioArgs({ clips: audioClips, format: 'aac', output: 'joined.m4a' });
  assert.equal(after(aac, '-movflags'), '+faststart');
  // Un format inconnu retombe sur MP3 plutôt que d'atteindre ffmpeg.
  assert.equal(after(buildAudioArgs({ clips: audioClips, format: 'flac', output: 'joined.mp3' }), '-c:a'), 'libmp3lame');
});

test('buildAudioArgs — un nom qui pourrait devenir une option lève', () => {
  for (const name of ['-y', '../input', 'a b', '', '.hidden', 'x'.repeat(65)]) {
    assert.throws(() => buildAudioArgs({ clips: [{ name, durationMs: 5000 }, { name: 'src001', durationMs: 5000 }], output: 'joined.mp3' }),
      /invalid input name/, `nom accepté à tort : ${JSON.stringify(name)}`);
  }
  assert.throws(() => buildAudioArgs({ clips: audioClips, output: '-y' }), /invalid output name/);
  assert.throws(() => buildAudioArgs({ clips: [], output: 'joined.mp3' }), /no clip/);
});

/* ---------------------------- le graphe vidéo --------------------------- */

const videoClips = [
  { name: 'src000', durationMs: 5000, hasVideo: true, hasAudio: true, width: 1920, height: 1080, fps: 30 },
  { name: 'src001', durationMs: 4000, hasVideo: true, hasAudio: false, width: 1280, height: 720, fps: 25 },
  { name: 'src002', durationMs: 6000, hasVideo: true, hasAudio: true, width: 640, height: 480, fps: 30 },
];

test('buildVideoArgs — bout à bout : chaque branche normalisée, puis un concat', () => {
  const args = buildVideoArgs({ clips: videoClips, width: 1280, height: 720, fps: 30, output: 'joined.mp4' });
  const graph = after(args, '-filter_complex');
  for (let i = 0; i < 3; i++) {
    assert.match(graph, new RegExp(`\\[${i}:v\\]scale=1280:720:force_original_aspect_ratio=decrease,`
      + 'pad=1280:720:\\(ow-iw\\)/2:\\(oh-ih\\)/2,setsar=1,format=yuv420p,setpts=PTS-STARTPTS,fps=30'
      + `\\[v${i}\\]`));
  }
  assert.match(graph, /\[v0\]\[a0\]\[v1\]\[a1\]\[v2\]\[a2\]concat=n=3:v=1:a=1\[vout\]\[aout\]/);
  assert.deepEqual([after(args, '-map'), args[args.lastIndexOf('-map') + 1]], ['[vout]', '[aout]']);
  assert.equal(after(args, '-c:v'), 'libx264');
  assert.equal(after(args, '-pix_fmt'), 'yuv420p');
  assert.equal(args.at(-1), 'joined.mp4');
});

test('buildVideoArgs — `fps` termine la chaîne, sinon xfade refuse le flux', () => {
  // Un filtre placé après `fps` laisse la cadence du lien inconnue (`1/0`) et
  // xfade échoue avec « the inputs needs to be a constant frame rate ».
  // Un vrai ffmpeg l'a démontré : l'ordre n'est pas cosmétique.
  const graph = after(buildVideoArgs({ clips: videoClips, transition: 'fade', transitionMs: 500, output: 'joined.mp4' }), '-filter_complex');
  for (const branch of graph.split(';').filter((p) => /^\[\d+:v\]/.test(p))) {
    assert.match(branch, /,fps=\d+\[v\d+\]$/, `la branche ne finit pas par fps : ${branch}`);
  }
});

test('buildVideoArgs — un clip muet reçoit un silence de sa propre longueur', () => {
  const args = buildVideoArgs({ clips: videoClips, output: 'joined.mp4' });
  // Les fichiers gardent les index 0..2 ; le silence est ajouté ensuite.
  assert.deepEqual(args.slice(1, 7), ['-i', 'src000', '-i', 'src001', '-i', 'src002']);
  assert.equal(after(args, '-f'), 'lavfi');
  assert.equal(after(args, '-t'), '4.000', 'la durée du clip muet, pas une autre');
  assert.deepEqual(args.slice(args.indexOf('lavfi') + 1),
    ['-t', '4.000', '-i', 'anullsrc=channel_layout=stereo:sample_rate=48000', ...args.slice(args.indexOf('-filter_complex'))]);
  const graph = after(args, '-filter_complex');
  assert.match(graph, /\[3:a\]aformat=[^[]*\[a1\]/, 'le clip 1 prend son son de l’entrée 3');
  assert.match(graph, /\[0:a\]aformat=[^[]*\[a0\]/);
  assert.match(graph, /\[2:a\]aformat=[^[]*\[a2\]/);
});

test('buildVideoArgs — aucun silence ajouté quand tous les clips ont du son', () => {
  const args = buildVideoArgs({ clips: videoClips.map((c) => ({ ...c, hasAudio: true })), output: 'joined.mp4' });
  assert.ok(!args.includes('lavfi'));
  assert.ok(!args.includes('-t'));
});

test('buildVideoArgs — xfade : la transition, sa durée et ses offsets', () => {
  const args = buildVideoArgs({ clips: videoClips, transition: 'wipeleft', transitionMs: 1000, output: 'joined.mp4' });
  const graph = after(args, '-filter_complex');
  assert.match(graph, /\[v0\]\[v1\]xfade=transition=wipeleft:duration=1\.000:offset=4\.000\[vxf1\]/);
  assert.match(graph, /\[vxf1\]\[v2\]xfade=transition=wipeleft:duration=1\.000:offset=7\.000\[vout\]/);
  // Le son suit exactement le même découpage, sans quoi l'image et le son
  // s'éloignent d'une transition à l'autre.
  assert.match(graph, /\[a0\]\[a1\]acrossfade=d=1\.000:c1=tri:c2=tri\[axf1\]/);
  assert.match(graph, /\[axf1\]\[a2\]acrossfade=d=1\.000:c1=tri:c2=tri\[axf\]/);
  assert.equal(args[args.lastIndexOf('-map') + 1], '[axf]');
});

test('buildVideoArgs — « aucune » transition et durée nulle mènent au même concat', () => {
  const withNone = after(buildVideoArgs({ clips: videoClips, transition: 'none', transitionMs: 2000, output: 'joined.mp4' }), '-filter_complex');
  const withZero = after(buildVideoArgs({ clips: videoClips, transition: 'fade', transitionMs: 0, output: 'joined.mp4' }), '-filter_complex');
  assert.match(withNone, /concat=n=3/);
  assert.match(withZero, /concat=n=3/);
  assert.ok(!withNone.includes('xfade'));
  assert.ok(!withZero.includes('xfade'));
});

test('buildVideoArgs — un nom de transition inventé ne devient pas un filtre', () => {
  const graph = after(buildVideoArgs({
    clips: videoClips, transition: 'fade:duration=1[x];[x]drawtext=text=coucou', transitionMs: 1000, output: 'joined.mp4',
  }), '-filter_complex');
  assert.ok(!graph.includes('drawtext'));
  assert.match(graph, /concat=n=3/, 'inconnu ⇒ « aucune », donc le graphe simple');
});

test('buildVideoArgs — deux clips seulement : une transition, un offset', () => {
  const graph = after(buildVideoArgs({ clips: videoClips.slice(0, 2), transition: 'dissolve', transitionMs: 800, output: 'joined.mp4' }), '-filter_complex');
  assert.match(graph, /\[v0\]\[v1\]xfade=transition=dissolve:duration=0\.800:offset=4\.200\[vout\]/);
  assert.match(graph, /\[a0\]\[a1\]acrossfade=d=0\.800:c1=tri:c2=tri\[axf\]/);
});

test('buildVideoArgs — un seul clip ne monte ni concat ni xfade', () => {
  const args = buildVideoArgs({ clips: videoClips.slice(0, 1), transition: 'fade', transitionMs: 1000, output: 'joined.mp4' });
  const graph = after(args, '-filter_complex');
  assert.ok(!graph.includes('concat=') && !graph.includes('xfade'));
  assert.equal(after(args, '-map'), '[v0]');
});

test('buildVideoArgs — les réglages d’encodage sortent des tables', () => {
  const args = buildVideoArgs({ clips: videoClips, crf: 99, preset: 'placebo', fps: 1000, audioBitrate: 7, width: 1081, height: 0, output: 'joined.mp4' });
  assert.equal(after(args, '-crf'), '34');
  assert.equal(after(args, '-preset'), 'veryfast');
  assert.equal(after(args, '-r'), '60');
  assert.equal(after(args, '-b:a'), '128k');
  assert.match(after(args, '-filter_complex'), /scale=1080:720:/, 'largeur ramenée à un nombre pair, hauteur au repli');
});

test('buildVideoArgs — un nom hostile lève, comme du côté audio', () => {
  assert.throws(() => buildVideoArgs({ clips: [{ name: '-i', durationMs: 5000, hasVideo: true, hasAudio: true }], output: 'joined.mp4' }), /invalid input name/);
  assert.throws(() => buildVideoArgs({ clips: videoClips, output: '../out.mp4' }), /invalid output name/);
  assert.throws(() => buildVideoArgs({ clips: [], output: 'joined.mp4' }), /no clip/);
});

test('aucun argument construit ne porte de séparateur de shell', () => {
  const graphs = [
    buildAudioArgs({ clips: audioClips, transitionMs: 700, normalize: true, output: 'joined.mp3' }),
    buildVideoArgs({ clips: videoClips, transition: 'pixelize', transitionMs: 700, output: 'joined.mp4' }),
  ];
  for (const args of graphs) {
    for (const arg of args) {
      assert.equal(typeof arg, 'string');
      assert.ok(!/[\s'"`$&|<>\\]/.test(arg.replace(/^-filter_complex$/, '')) || arg.includes('='),
        `argument suspect : ${arg}`);
      assert.ok(!/[;`$&|]/.test(arg) || arg.includes('['), `argument suspect : ${arg}`);
    }
  }
});

/* ------------------------------ les gardes ------------------------------ */

test('timelineIssue — ce qui interdit de lancer un encodage', () => {
  assert.equal(timelineIssue(videoClips, 'video', 15000), null);
  assert.equal(timelineIssue([videoClips[0]], 'video', 5000), 'tooFew');
  assert.equal(timelineIssue([], 'video', 0), 'tooFew');
  assert.equal(timelineIssue(videoClips, 'video', MAX_TOTAL_MS + 1), 'tooLong');
  // Deux vidéos muettes ne font pas une timeline sonore.
  assert.equal(timelineIssue(videoClips.map((c) => ({ ...c, hasAudio: false })), 'audio', 15000), 'tooFew');
});

test('estimateBytes — l’ordre de grandeur, et jamais NaN', () => {
  assert.equal(estimateBytes(60000, { mode: 'audio', format: 'mp3', bitrate: 128 }), 960000);
  assert.ok(estimateBytes(60000, { mode: 'audio', format: 'wav' }) > 10 * 1024 * 1024);
  assert.ok(Number.isFinite(estimateBytes('trente', { mode: 'video', videoKbps: 4000 })));
  assert.equal(estimateBytes(-1, { mode: 'audio' }), 0);
  const short = estimateBytes(10000, { mode: 'video', videoKbps: 4000, audioKbps: 128 });
  const long = estimateBytes(20000, { mode: 'video', videoKbps: 4000, audioKbps: 128 });
  assert.equal(long, short * 2);
});

test('estimateVideoKbps — croît avec les pixels, décroît avec le CRF', () => {
  const hd = estimateVideoKbps(1920, 1080, 30, 23);
  const sd = estimateVideoKbps(640, 480, 30, 23);
  assert.ok(hd > sd);
  assert.ok(estimateVideoKbps(1920, 1080, 30, 16) > hd);
  assert.ok(estimateVideoKbps(1920, 1080, 30, 34) < hd);
  assert.ok(estimateVideoKbps(0, 0, 0, NaN) >= 200);
});

/* ------------------------- l’outil dans le catalogue --------------------- */

test('l’outil est inscrit au catalogue et traduit des deux côtés', () => {
  const entry = TOOLS.find((x) => x.id === 'media-join');
  assert.ok(entry, 'media-join absent du catalogue');
  assert.equal(entry.category, 'media');
  assert.equal(new Set(TOOLS.map((x) => x.id)).size, TOOLS.length);
  for (const suffix of ['name', 'desc', 'keywords']) {
    assert.ok(EN[`tool.media-join.${suffix}`], `tool.media-join.${suffix} manque en anglais`);
    assert.ok(FR[`tool.media-join.${suffix}`], `tool.media-join.${suffix} manque en français`);
  }
});

test('chaque transition, chaque courbe et chaque préréglage a son libellé', () => {
  const keys = [
    ...VIDEO_TRANSITIONS.map((x) => `mj.transition.${x}`),
    ...AUDIO_CURVES.map((x) => `mj.curve.${x}`),
    ...VIDEO_PRESETS.map((x) => `mj.preset.${x}`),
    ...SIZE_PRESETS.map((x) => `mj.size.${x.id}`),
    'mj.intro', 'mj.join', 'mj.mode.audio', 'mj.mode.video',
    'mj.dropTitle.audio', 'mj.dropTitle.video',
    'mj.issue.tooFew', 'mj.issue.tooLong',
    'mj.refused.noAudio', 'mj.refused.noVideo', 'mj.refused.tooBig', 'mj.refused.tooHeavy', 'mj.refused.tooMany',
  ];
  for (const key of keys) {
    assert.ok(EN[key], `${key} manque en anglais`);
    assert.ok(FR[key], `${key} manque en français`);
  }
});

/* ------------------------- l'outil monté pour de vrai -------------------- */

test('l’outil se monte dans les deux modes et dans les deux langues', async () => {
  for (const lang of ['fr', 'en']) {
    for (const mode of ['audio', 'video']) {
      const dom = installMiniDom();
      setLang(lang);
      try {
        // Le mode est relu du stockage : c'est ainsi qu'on atteint la branche
        // vidéo, dont les libellés ne sont rendus que dans ce mode.
        dom.storage.set('sak.v1:tool.media-join', JSON.stringify({ mode, transition: 'circleopen', transitionMs: 500 }));
        const mod = (await import('../public/js/tools/media-join.js')).default;
        assert.equal(mod.id, 'media-join');
        const root = new MiniNode('div');
        mod.mount(root);
        assert.ok(root.walk().length > 40, `${mode}/${lang} : presque rien n’est rendu`);
        const text = textOf(root);
        assert.ok(text.length > 100, `${mode}/${lang} : pas de texte rendu`);
        // Une clé manquante se voit : `t()` rend la clé elle-même.
        assert.doesNotMatch(text, /\bmj\.[a-zA-Z]/, `${mode}/${lang} : clé non résolue dans « ${text.slice(0, 200)} »`);
        assert.doesNotMatch(text, /\bax\.[a-zA-Z]/, `${mode}/${lang} : clé empruntée non résolue`);
      } finally {
        dom.uninstall();
      }
    }
  }
  setLang('en');
});

test('un réglage relu d’un stockage trafiqué ne casse pas le montage', async () => {
  const dom = installMiniDom();
  setLang('fr');
  try {
    dom.storage.set('sak.v1:tool.media-join', JSON.stringify({
      mode: '__proto__', format: 'constructor', bitrate: '1e999', sampleRate: { evil: true },
      channels: [1, 2], normalize: 'oui', sizeId: 'toString', fpsChoice: 'valueOf',
      crf: 'x'.repeat(5000), preset: '__proto__', videoAudioBitrate: null,
      transition: 'fade[x];[x]drawtext=text=coucou', transitionMs: Number.NEGATIVE_INFINITY, curve: 'prototype',
    }));
    const mod = (await import('../public/js/tools/media-join.js')).default;
    const root = new MiniNode('div');
    mod.mount(root);
    assert.ok(root.walk().length > 40, 'rien n’a été rendu après une entrée hostile');
    assert.ok(!Object.prototype.hasOwnProperty.call(Object.prototype, 'evil'), 'pollution de prototype depuis le stockage');
  } finally {
    dom.uninstall();
  }
  setLang('en');
});

test('les sources respectent les règles du dépôt', () => {
  const strip = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  for (const file of ['public/js/tools/media-join.js', 'public/js/lib/media-join.js']) {
    const src = strip(readFileSync(new URL(`../${file}`, import.meta.url), 'utf8'));
    assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML/.test(src), `${file} touche à un puits HTML`);
    assert.ok(!/\beval\b|new Function/.test(src), `${file} évalue du code`);
    assert.ok(!/\bfetch\s*\(|XMLHttpRequest|WebSocket|navigator\.sendBeacon/.test(src), `${file} sort sur le réseau`);
    assert.ok(!/console\.(log|warn|error|debug)/.test(src), `${file} laisse une trace en console`);
  }
  // La bibliothèque reste pure : elle ne connaît ni DOM ni moteur.
  const lib = strip(readFileSync(new URL('../public/js/lib/media-join.js', import.meta.url), 'utf8'));
  assert.ok(!/\bdocument\b|\bwindow\b|localStorage/.test(lib), 'lib/media-join.js touche au DOM');
});
