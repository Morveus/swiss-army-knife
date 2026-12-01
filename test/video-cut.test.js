/* Le montage par coupes : la logique pure de `lib/video-cut.js`.

   Ce qu'on gèle ici, c'est ce qui n'a pas de deuxième chance : un point de
   coupe posé au mauvais endroit, un morceau effacé qui ressort à l'export, ou
   pire, un nom de fichier déposé qui se glisserait dans la ligne de commande
   ffmpeg. Le rendu, le canevas et le lecteur ne sont pas testés ici : ils
   n'ont pas de logique à eux. */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  MIN_GAP, DEFAULT_FPS, MODES, PRECISE_MAX_BYTES, CONTAINERS,
  roundTime, clampTime, frameStep, snapToFrame, formatTime, formatSpan,
  initialSegments, cutPoints, totalDuration, segmentIndexAt,
  splitSegments, removeCut, toggleSegment, restoreAll,
  keptDuration, keptRanges, previewJump,
  exportPlan, outputName, containerFor, preciseAllowed, normalizeMode, mimeFor, MIME,
  normalizeThreads,
} from '../public/js/lib/video-cut.js';
import { TOOLS, byId } from '../public/js/registry.js';
import { EN } from '../public/js/i18n/en.js';
import { FR } from '../public/js/i18n/fr.js';

/** Lecture compacte d'un état : `[[0, 10, true], [10, 20, false]]`. */
const shape = (list) => list.map((s) => [s.start, s.end, s.kept]);

/* ------------------------------ Les instants ------------------------------ */

test('les instants sont arrondis à la microseconde, et ce qui n’est pas un nombre vaut zéro', () => {
  assert.equal(roundTime(1.23456789), 1.234568);
  assert.equal(roundTime('2.5'), 2.5);
  assert.equal(roundTime(NaN), 0);
  assert.equal(roundTime(undefined), 0);
  assert.equal(roundTime(Infinity), 0);
  assert.equal(clampTime(-5, 10), 0);
  assert.equal(clampTime(99, 10), 10);
  assert.equal(clampTime(3.14159265, 10), 3.141593);
});

test('une image dure 1/cadence, et une cadence absurde retombe sur 30 images par seconde', () => {
  assert.equal(frameStep(25), 0.04);
  assert.equal(frameStep(50), 0.02);
  assert.equal(frameStep(0), roundTime(1 / DEFAULT_FPS));
  assert.equal(frameStep(-10), roundTime(1 / DEFAULT_FPS));
  assert.equal(frameStep(100000), roundTime(1 / DEFAULT_FPS));
  assert.equal(frameStep('abc'), roundTime(1 / DEFAULT_FPS));
});

test('l’aimantation tombe sur la frontière d’image la plus proche, sans sortir de la vidéo', () => {
  assert.equal(snapToFrame(1.01, 25, 10), 1);
  assert.equal(snapToFrame(1.03, 25, 10), 1.04);
  assert.equal(snapToFrame(-1, 25, 10), 0);
  assert.equal(snapToFrame(1000, 25, 10), 10);
  // 29,97 images/s : la frontière n’est pas ronde, et c’est justement le cas
  // que l’arrondi au millième aurait raté.
  const step = frameStep(30000 / 1001);
  assert.equal(snapToFrame(step * 3 + 0.001, 30000 / 1001), roundTime(step * 3));
});

test('la position s’affiche au centième, et 59,999 s ne devient jamais 60,00', () => {
  assert.equal(formatTime(0), '00:00.00');
  assert.equal(formatTime(65.25), '01:05.25');
  assert.equal(formatTime(59.999), '00:59.99');
  assert.equal(formatTime(3661.5), '1:01:01.50');
  assert.equal(formatTime(-3), '00:00.00');
  assert.equal(formatSpan(2.345), '2.35 s');
  assert.equal(formatSpan(42.34), '42.3 s');
});

/* ------------------------------ Les morceaux ------------------------------ */

test('au départ, la vidéo entière est un seul morceau conservé', () => {
  const list = initialSegments(12.5);
  assert.deepEqual(shape(list), [[0, 12.5, true]]);
  assert.deepEqual(cutPoints(list), []);
  assert.equal(totalDuration(list), 12.5);
  assert.equal(keptDuration(list), 12.5);
});

test('scinder coupe le morceau porteur en deux, sans toucher au tableau reçu', () => {
  const before = initialSegments(10);
  const after = splitSegments(before, 4);
  assert.deepEqual(shape(after), [[0, 4, true], [4, 10, true]]);
  assert.deepEqual(shape(before), [[0, 10, true]], 'le tableau d’origine a été modifié');
  assert.deepEqual(cutPoints(after), [4]);
});

test('les coupes se posent dans n’importe quel ordre et restent triées', () => {
  let list = initialSegments(20);
  for (const at of [15, 5, 10]) list = splitSegments(list, at);
  assert.deepEqual(cutPoints(list), [5, 10, 15]);
  assert.deepEqual(shape(list), [[0, 5, true], [5, 10, true], [10, 15, true], [15, 20, true]]);
});

test('une coupe trop proche d’une autre, ou d’un bord, est ignorée telle quelle', () => {
  const list = splitSegments(initialSegments(10), 5);
  for (const at of [5, 5.05, 4.95, 0, 10, 0.05, 9.99, -1, 11]) {
    assert.equal(splitSegments(list, at), list, `la coupe à ${at} aurait dû être refusée`);
  }
  // Juste au-delà de l'écart minimal, elle passe.
  assert.deepEqual(cutPoints(splitSegments(list, 5 + MIN_GAP)), [5, 5.1]);
});

test('scinder un morceau effacé donne deux morceaux effacés', () => {
  const list = toggleSegment(splitSegments(initialSegments(10), 5), 1);
  assert.deepEqual(shape(splitSegments(list, 8)),
    [[0, 5, true], [5, 8, false], [8, 10, false]]);
});

test('effacer et restaurer ne portent que sur le morceau visé', () => {
  let list = splitSegments(splitSegments(initialSegments(30), 10), 20);
  list = toggleSegment(list, 1);
  assert.deepEqual(shape(list), [[0, 10, true], [10, 20, false], [20, 30, true]]);
  assert.equal(keptDuration(list), 20);
  list = toggleSegment(list, 1);
  assert.deepEqual(shape(list), [[0, 10, true], [10, 20, true], [20, 30, true]]);

  // Un index hors du tableau ne change rien, et ne jette pas.
  const same = toggleSegment(list, 9);
  assert.equal(same, list);
  assert.equal(toggleSegment(list, -1), list);
  assert.equal(toggleSegment(list, 1.5), list);
});

test('« tout restaurer » ramène chaque morceau effacé, coupes comprises', () => {
  let list = splitSegments(splitSegments(initialSegments(30), 10), 20);
  list = toggleSegment(toggleSegment(list, 0), 2);
  assert.equal(keptDuration(list), 10);
  const back = restoreAll(list);
  assert.deepEqual(shape(back), [[0, 10, true], [10, 20, true], [20, 30, true]]);
  assert.equal(keptDuration(back), 30);
});

test('retirer une coupe fusionne les voisins, et le fusionné survit si l’un des deux survivait', () => {
  const base = splitSegments(splitSegments(initialSegments(30), 10), 20);

  // Les deux conservés : le fusionné l'est.
  assert.deepEqual(shape(removeCut(base, 10)), [[0, 20, true], [20, 30, true]]);

  // Le second effacé : le fusionné reste conservé (critère d'acceptation).
  const half = toggleSegment(base, 1);
  assert.deepEqual(shape(removeCut(half, 10)), [[0, 20, true], [20, 30, true]]);

  // Le premier effacé : idem, dans l'autre sens.
  const other = toggleSegment(base, 0);
  assert.deepEqual(shape(removeCut(other, 10)), [[0, 20, true], [20, 30, true]]);

  // Les deux effacés : le fusionné l'est aussi, rien n'est ressuscité.
  const both = toggleSegment(toggleSegment(base, 0), 1);
  assert.deepEqual(shape(removeCut(both, 10)), [[0, 20, false], [20, 30, true]]);
});

test('retirer une coupe quand il n’y en a aucune, ou loin de toute coupe, ne fait rien', () => {
  const whole = initialSegments(30);
  assert.equal(removeCut(whole, 10), whole);
  const list = splitSegments(whole, 10);
  assert.equal(removeCut(list, 25, { tolerance: 0.5 }), list);
  assert.deepEqual(cutPoints(removeCut(list, 10.05, { tolerance: MIN_GAP })), []);
});

test('le morceau sous un instant donné, et rien au-delà de la fin', () => {
  const list = splitSegments(splitSegments(initialSegments(30), 10), 20);
  assert.equal(segmentIndexAt(list, 0), 0);
  assert.equal(segmentIndexAt(list, 9.999), 0);
  assert.equal(segmentIndexAt(list, 10), 1);
  assert.equal(segmentIndexAt(list, 29.9), 2);
  assert.equal(segmentIndexAt(list, 30), -1);
  assert.equal(segmentIndexAt(list, 99), -1);
  assert.equal(segmentIndexAt(list, -5), 0);
  assert.equal(segmentIndexAt([], 1), -1);
});

/* -------------------------- Prévisualisation ------------------------------ */

test('la prévisualisation saute les morceaux effacés et s’arrête quand il n’y a plus rien', () => {
  let list = initialSegments(40);
  for (const at of [10, 20, 30]) list = splitSegments(list, at);
  list = toggleSegment(toggleSegment(list, 1), 3);   // 2e et 4e effacés

  assert.deepEqual(previewJump(list, 3), { action: 'play' });
  assert.deepEqual(previewJump(list, 12), { action: 'seek', time: 20 });
  assert.deepEqual(previewJump(list, 25), { action: 'play' });
  assert.deepEqual(previewJump(list, 35), { action: 'stop' });
  assert.deepEqual(previewJump(list, 40), { action: 'stop' });
});

/* ------------------------------ Les passages ------------------------------ */

test('deux morceaux conservés voisins ne forment qu’un seul passage', () => {
  let list = initialSegments(40);
  for (const at of [10, 20, 30]) list = splitSegments(list, at);
  assert.deepEqual(keptRanges(list), [{ start: 0, end: 40 }]);

  list = toggleSegment(list, 1);
  assert.deepEqual(keptRanges(list), [{ start: 0, end: 10 }, { start: 20, end: 40 }]);

  assert.deepEqual(keptRanges(toggleSegment(toggleSegment(list, 0), 2)), [{ start: 30, end: 40 }]);
  assert.deepEqual(keptRanges(restoreAll(list).map((s) => ({ ...s, kept: false }))), []);
});

/* ------------------------------- L’export -------------------------------- */

test('le conteneur de sortie sort d’une table fermée, jamais du nom déposé', () => {
  assert.equal(containerFor('clip.mp4'), 'mp4');
  assert.equal(containerFor('clip.MOV'), 'mov');
  assert.equal(containerFor('clip.m4v'), 'mp4');
  assert.equal(containerFor('clip.webm'), 'webm');
  assert.equal(containerFor('clip.exe'), 'mp4');
  assert.equal(containerFor('sans-extension'), 'mp4');
  assert.equal(containerFor(''), 'mp4');
  assert.equal(containerFor(null), 'mp4');
  for (const value of Object.values(CONTAINERS)) {
    assert.ok(['mp4', 'mov', 'webm', 'mkv', 'ogv'].includes(value), `conteneur inattendu : ${value}`);
  }
});

test('le type MIME du blob sort lui aussi d’une table, jamais d’une concaténation', () => {
  assert.equal(mimeFor('mp4'), 'video/mp4');
  assert.equal(mimeFor('mov'), 'video/quicktime');
  assert.equal(mimeFor('webm'), 'video/webm');
  assert.equal(mimeFor('ogv'), 'video/ogg');
  assert.equal(mimeFor('exe'), 'video/mp4');
  assert.equal(mimeFor(undefined), 'video/mp4');
  for (const ext of new Set(Object.values(CONTAINERS))) {
    assert.ok(Object.hasOwn(MIME, ext), `pas de type MIME pour ${ext}`);
  }
});

test('le nom de sortie est reconstruit, pas recopié', () => {
  assert.equal(outputName('Mon Film.mp4', 'mp4'), 'Mon-Film-montage.mp4');
  assert.equal(outputName('../../etc/passwd.mp4', 'mp4'), 'etc-passwd-montage.mp4');
  assert.equal(outputName('-i /dev/zero.webm', 'webm'), 'i-dev-zero-montage.webm');
  assert.equal(outputName('', 'mp4'), 'video-montage.mp4');
  assert.equal(outputName('clip.mov', 'zip'), 'clip-montage.mp4', 'une extension hors table retombe sur mp4');
  assert.ok(!/[^\w.-]/.test(outputName('accents éàü *? .mp4', 'mp4')));
});

test('le mode est pris dans la liste fermée, et le mode précis a un plafond', () => {
  assert.deepEqual([...MODES], ['fast', 'precise']);
  assert.equal(normalizeMode('precise'), 'precise');
  assert.equal(normalizeMode('turbo'), 'fast');
  assert.equal(normalizeMode(undefined), 'fast');
  assert.equal(preciseAllowed(1), true);
  assert.equal(preciseAllowed(PRECISE_MAX_BYTES), true);
  assert.equal(preciseAllowed(PRECISE_MAX_BYTES + 1), false);
  assert.equal(preciseAllowed(0), false);
});

test('rien de conservé : l’export est refusé plutôt que produit vide', () => {
  const list = initialSegments(10).map((s) => ({ ...s, kept: false }));
  const plan = exportPlan(list, { mode: 'fast', filename: 'clip.mp4' });
  assert.equal(plan.ok, false);
  assert.equal(plan.reason, 'empty');
  assert.deepEqual(plan.parts, []);
});

test('sans coupe ni effacement, l’export rend le fichier tel quel', () => {
  const plan = exportPlan(initialSegments(10), { mode: 'fast', filename: 'clip.webm' });
  assert.equal(plan.ok, true);
  assert.equal(plan.passthrough, true);
  assert.equal(plan.reason, 'passthrough');
  assert.equal(plan.ext, 'webm');
  assert.deepEqual(plan.parts, []);

  // Même en mode précis : réencoder la vidéo entière pour ne rien changer
  // n'aurait aucun sens.
  assert.equal(exportPlan(initialSegments(10), { mode: 'precise', filename: 'clip.mp4' }).passthrough, true);
});

test('mode rapide : un -ss/-to et une copie de flux par passage, puis le concat demuxer', () => {
  let list = initialSegments(40);
  for (const at of [10, 20, 30]) list = splitSegments(list, at);
  list = toggleSegment(toggleSegment(list, 1), 3);   // on garde 1 et 3

  const plan = exportPlan(list, { mode: 'fast', filename: 'clip.mp4' });
  assert.equal(plan.ok, true);
  assert.equal(plan.passthrough, false);
  assert.equal(plan.mode, 'fast');
  assert.deepEqual(plan.ranges, [{ start: 0, end: 10 }, { start: 20, end: 30 }]);
  assert.deepEqual(plan.parts.map((p) => p.name), ['part000.mp4', 'part001.mp4']);
  assert.deepEqual(plan.parts[0].args, [
    '-ss', '0.000000', '-to', '10.000000', '-i', 'input',
    '-c', 'copy', '-avoid_negative_ts', 'make_zero', '-y', 'part000.mp4',
  ]);
  assert.deepEqual(plan.parts[1].args.slice(0, 6), ['-ss', '20.000000', '-to', '30.000000', '-i', 'input']);
  assert.equal(plan.list.name, 'list.txt');
  assert.equal(plan.list.content, "file 'part000.mp4'\nfile 'part001.mp4'\n");
  assert.deepEqual(plan.concat, ['-f', 'concat', '-safe', '0', '-i', 'list.txt', '-c', 'copy', '-y', 'output.mp4']);
  assert.equal(plan.output, 'output.mp4');
  assert.deepEqual([...plan.files].sort(), ['input', 'list.txt', 'output.mp4', 'part000.mp4', 'part001.mp4']);
});

test('mode précis : réencodage H.264 et AAC, sortie mp4 quelle que soit la source', () => {
  const list = toggleSegment(splitSegments(initialSegments(20), 8), 0);
  const plan = exportPlan(list, { mode: 'precise', filename: 'clip.webm' });
  assert.equal(plan.mode, 'precise');
  assert.equal(plan.ext, 'mp4');
  assert.deepEqual(plan.ranges, [{ start: 8, end: 20 }]);
  const args = plan.parts[0].args;
  assert.deepEqual(args.slice(0, 6), ['-ss', '8.000000', '-to', '20.000000', '-i', 'input']);
  for (const token of ['libx264', 'veryfast', 'yuv420p', 'aac', '-crf']) {
    assert.ok(args.includes(token), `${token} absent de la commande précise`);
  }
  // Un seul passage : pas de fichier de liste, pas de concat.
  assert.equal(plan.list, null);
  assert.equal(plan.concat, null);
  assert.equal(plan.output, 'part000.mp4');
  assert.deepEqual(plan.files, ['input', 'part000.mp4']);
});

test('le mode précis passe -threads : sans lui le cœur multi-thread se bloque', () => {
  // Ce n'est pas un réglage de confort. Mesuré contre le cœur vendorisé en
  // production : un extrait de trois secondes se réencode en moins d'une
  // seconde avec « -threads 4 », et ne se termine jamais sans. libx264 imprime
  // son mappage de flux puis ne rend jamais la main. `video-split.js` passe la
  // même option, pour la même raison.
  const list = toggleSegment(splitSegments(initialSegments(20), 8), 0);
  const withThreads = exportPlan(list, { mode: 'precise', filename: 'clip.mp4', threads: 4 });
  const args = withThreads.parts[0].args;
  const at = args.indexOf('-threads');
  assert.ok(at > 0, '-threads absent de la commande précise');
  assert.equal(args[at + 1], '4');
  assert.ok(at > args.indexOf('input'), '-threads doit venir après l’entrée');
  assert.ok(at < args.indexOf('libx264'), '-threads doit précéder le codeur');

  // Mono-thread : l'option n'a pas lieu d'être, et son absence ne bloque rien.
  assert.ok(!exportPlan(list, { mode: 'precise', filename: 'clip.mp4', threads: 0 }).parts[0].args.includes('-threads'));

  // La copie de flux ne code rien : elle n'a jamais eu le problème.
  assert.ok(!exportPlan(list, { mode: 'fast', filename: 'clip.mp4', threads: 4 }).parts[0].args.includes('-threads'));
});

test('le nombre de fils est borné, et une valeur absurde vaut « ne rien dire »', () => {
  assert.equal(normalizeThreads(4), 4);
  assert.equal(normalizeThreads('8'), 8);
  assert.equal(normalizeThreads(16), 16);
  assert.equal(normalizeThreads(17), 0);
  assert.equal(normalizeThreads(0), 0);
  assert.equal(normalizeThreads(-1), 0);
  assert.equal(normalizeThreads('; rm -rf /'), 0);
  assert.equal(normalizeThreads(undefined), 0);
});

test('les instants passés à ffmpeg sont des nombres à six décimales, jamais une virgule', () => {
  const list = toggleSegment(splitSegments(initialSegments(10), 1 / 3), 0);
  const plan = exportPlan(list, { mode: 'fast', filename: 'clip.mp4' });
  for (const part of plan.parts) {
    for (const arg of part.args) {
      assert.ok(!/,/.test(arg), `virgule dans « ${arg} »`);
      assert.ok(!/e[+-]/i.test(arg), `notation exponentielle dans « ${arg} »`);
    }
    assert.match(part.args[1], /^\d+\.\d{6}$/);
    assert.match(part.args[3], /^\d+\.\d{6}$/);
  }
});

test('aucun argument ffmpeg ne vient du nom du fichier déposé', () => {
  const hostile = "'; rm -rf / #.mp4";
  let list = splitSegments(initialSegments(30), 10);
  list = toggleSegment(list, 0);
  const plan = exportPlan(list, { mode: 'fast', filename: hostile });
  const all = [...plan.parts.flatMap((p) => p.args), ...(plan.concat || []), plan.list?.content || ''];
  for (const arg of all) assert.ok(!String(arg).includes('rm -rf'), `nom déposé recopié : ${arg}`);
  assert.ok(plan.parts.every((p) => /^part\d{3}\.(mp4|mov|webm|mkv|ogv)$/.test(p.name)));
});

/* -------------------------- Le scénario du cahier des charges ------------------------- */

test('le parcours du cahier des charges : trois coupes, deux morceaux effacés, un export en deux passages', () => {
  const duration = 120;
  let list = initialSegments(duration);
  for (const at of [24, 51, 90]) list = splitSegments(list, at);
  assert.equal(list.length, 4);

  list = toggleSegment(list, 1);   // le deuxième
  list = toggleSegment(list, 3);   // le quatrième
  assert.deepEqual(shape(list), [[0, 24, true], [24, 51, false], [51, 90, true], [90, 120, false]]);
  assert.equal(keptDuration(list), 63);

  // La prévisualisation saute exactement ces deux passages.
  assert.deepEqual(previewJump(list, 30), { action: 'seek', time: 51 });
  assert.deepEqual(previewJump(list, 100), { action: 'stop' });

  // L'export ne contient que les morceaux 1 et 3, dans l'ordre.
  const plan = exportPlan(list, { mode: 'fast', filename: 'prise.mp4' });
  assert.deepEqual(plan.ranges, [{ start: 0, end: 24 }, { start: 51, end: 90 }]);
  assert.equal(plan.list.content, "file 'part000.mp4'\nfile 'part001.mp4'\n");

  // Le même en mode précis découpe aux mêmes instants, en réencodant.
  const precise = exportPlan(list, { mode: 'precise', filename: 'prise.mp4' });
  assert.deepEqual(precise.ranges, plan.ranges);
  assert.ok(precise.parts.every((p) => p.args.includes('libx264')));
});

/* ------------------------------ Le catalogue ------------------------------ */

test('l’outil est au catalogue, dans la famille Média, et traduit des deux côtés', () => {
  const tool = byId('video-cut');
  assert.ok(tool, 'video-cut absent du registre');
  assert.equal(tool.category, 'media');
  assert.equal(tool.icon, 'scissors');
  assert.equal(new Set(TOOLS.map((x) => x.id)).size, TOOLS.length);
  for (const suffix of ['name', 'desc', 'keywords']) {
    assert.ok(EN[`tool.video-cut.${suffix}`], `tool.video-cut.${suffix} manque en anglais`);
    assert.ok(FR[`tool.video-cut.${suffix}`], `tool.video-cut.${suffix} manque en français`);
  }
  for (const key of ['vc.intro', 'vc.split', 'vc.mode.fast', 'vc.mode.precise', 'vc.key.split', 'vc.nothingKept']) {
    assert.ok(EN[key] && FR[key], `${key} manque dans un des deux catalogues`);
  }
});
