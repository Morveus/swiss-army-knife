/* Extraction et découpe audio (ticket #57).

   Le cœur de l'outil est la construction de la ligne de commande ffmpeg. Elle
   est pure et vit dans `public/js/lib/audio-extract.js` : c'est elle qu'on
   couvre ici, parce que c'est elle qui décide ce que le moteur exécute.

   Le fil directeur des cas hostiles : *aucune valeur venue de l'extérieur ne
   doit pouvoir devenir une option ffmpeg*. Un nom de fichier `-y`, un format
   `__proto__`, un horodatage de cinq mégaoctets : tout doit être refusé ou
   ramené dans notre propre vocabulaire, jamais recopié tel quel. */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  FORMATS, FORMAT_IDS, SAMPLE_RATES, MAX_MS, MAX_SEGMENTS, MAX_FADE_MS, MIN_SEGMENT_MS, MAX_SEGMENT_TEXT,
  formatSpec, normalizeFormat, normalizeBitrate, normalizeSampleRate, normalizeChannels,
  parseTimecode, formatTimecode, clampSegment, normalizeSegments, parseSegments, segmentsToText,
  buildFilters, buildArgs, buildProbeArgs, buildPreviewArgs,
  assertIoName, baseName, outputName, workName, estimateBytes, secs,
} from '../public/js/lib/audio-extract.js';
import { TOOLS, byId, toolName, toolDesc } from '../public/js/registry.js';
import { EN } from '../public/js/i18n/en.js';
import { FR } from '../public/js/i18n/fr.js';
import { setLang } from '../public/js/i18n.js';

const TOOL_SOURCE = readFileSync(new URL('../public/js/tools/audio-extract.js', import.meta.url), 'utf8');
const LIB_SOURCE = readFileSync(new URL('../public/js/lib/audio-extract.js', import.meta.url), 'utf8');

/** Valeur qui suit une option donnée, pour affirmer sans dépendre de l'ordre. */
const after = (args, flag) => args[args.indexOf(flag) + 1];

/* ------------------------------- horodatages ------------------------------ */

test('horodatages — les quatre écritures acceptées, et le reste refusé', () => {
  assert.equal(parseTimecode('12.345'), 12345);
  assert.equal(parseTimecode('12,345'), 12345);      // virgule décimale française
  assert.equal(parseTimecode('1500ms'), 1500);
  assert.equal(parseTimecode('01:02.500'), 62500);
  assert.equal(parseTimecode('1:00:00'), 3600000);
  assert.equal(parseTimecode('90'), 90000);
  assert.equal(parseTimecode('  30 s '), 30000);

  assert.equal(parseTimecode(''), null);
  assert.equal(parseTimecode('abc'), null);
  assert.equal(parseTimecode('01:60'), null);        // 60 secondes n'existent pas
  assert.equal(parseTimecode('99:99:99'), null);
  assert.equal(parseTimecode('-5'), null);
  assert.equal(parseTimecode(String(MAX_MS + 1)), null);
});

test('horodatages — l’aller-retour est stable à la milliseconde', () => {
  for (const ms of [0, 1, 999, 1000, 61500, 3599999, 3600000]) {
    assert.equal(parseTimecode(formatTimecode(ms)), ms, `aller-retour cassé pour ${ms}`);
  }
  assert.equal(formatTimecode(0), '00:00:00.000');
  assert.equal(formatTimecode(3661234), '01:01:01.234');
});

/* --------------------------------- formats -------------------------------- */

test('formats — quatre sorties, chacune avec un codec et un conteneur figés', () => {
  assert.deepEqual(FORMAT_IDS, ['mp3', 'aac', 'opus', 'wav']);
  for (const id of FORMAT_IDS) {
    const spec = FORMATS[id];
    assert.match(spec.codec, /^[a-z0-9_]+$/, `codec douteux pour ${id}`);
    assert.match(spec.muxer, /^[a-z0-9]+$/, `conteneur douteux pour ${id}`);
    assert.match(spec.ext, /^[a-z0-9]+$/, `extension douteuse pour ${id}`);
    assert.ok(spec.mime.startsWith('audio/'), `type MIME douteux pour ${id}`);
  }
  // WAV est le seul sans débit : c'est ce qui pilote l'interface.
  assert.deepEqual(FORMATS.wav.bitrates, []);
  assert.equal(normalizeBitrate('wav', 320), null);
});

test('formats — un identifiant inconnu retombe sur le MP3, sans jamais lever', () => {
  for (const bad of ['flac', '', null, undefined, 42, {}, '__proto__', 'constructor', 'toString']) {
    assert.equal(normalizeFormat(bad), 'mp3', `format ${String(bad)} mal ramené`);
  }
  // Le point important : la table n'est jamais consultée via la chaîne de
  // prototypes, sans quoi `constructor` désignerait une « valeur » exploitable.
  assert.equal(formatSpec('__proto__'), null);
  assert.equal(formatSpec('constructor'), null);
  assert.equal(formatSpec('hasOwnProperty'), null);
});

test('débits — la valeur est ramenée sur celles que le format propose', () => {
  assert.equal(normalizeBitrate('mp3', 192), 192);
  assert.equal(normalizeBitrate('mp3', 200), 192);       // le plus proche
  assert.equal(normalizeBitrate('mp3', 1e9), 320);       // borné en haut
  assert.equal(normalizeBitrate('mp3', -1e9), 96);       // et en bas
  assert.equal(normalizeBitrate('opus', 'beaucoup'), FORMATS.opus.defaultBitrate);
  assert.ok(FORMATS.mp3.bitrates.includes(normalizeBitrate('mp3', NaN)));
});

test('fréquence et canaux — hors liste, on garde la source', () => {
  assert.equal(normalizeSampleRate(48000), 48000);
  assert.equal(normalizeSampleRate('44100'), 44100);
  assert.equal(normalizeSampleRate(44101), 0);
  assert.equal(normalizeSampleRate('; rm -rf /'), 0);
  assert.ok(SAMPLE_RATES.includes(0));
  assert.equal(normalizeChannels(1), 1);
  assert.equal(normalizeChannels(9), 0);
  assert.equal(normalizeChannels('2'), 2);
});

/* -------------------------------- segments -------------------------------- */

test('segments — bornés au fichier, jamais plus courts qu’un déclic', () => {
  assert.deepEqual(clampSegment({ start: 100, end: 500 }, 1000), { start: 100, end: 500 });
  assert.deepEqual(clampSegment({ start: 500, end: 100 }, 1000), { start: 100, end: 500 });  // remis à l'endroit
  assert.deepEqual(clampSegment({ start: -50, end: 5000 }, 1000), { start: 0, end: 1000 });
  // Une sélection vide s'élargit au minimum plutôt que de produire un fichier nul.
  const tiny = clampSegment({ start: 400, end: 400 }, 1000);
  assert.equal(tiny.end - tiny.start, MIN_SEGMENT_MS);
  assert.equal(clampSegment({ start: 0, end: 100 }, 0), null);
  assert.equal(clampSegment(null, 1000), null);
});

test('segments — la liste est nettoyée, triée et plafonnée', () => {
  const many = Array.from({ length: MAX_SEGMENTS * 3 }, (_, i) => ({ start: i * 20, end: i * 20 + 15 }));
  const out = normalizeSegments(many, 100000);
  assert.equal(out.length, MAX_SEGMENTS);
  assert.deepEqual(out.map((s) => s.start), out.map((s) => s.start).slice().sort((a, b) => a - b));
  // Rien d'autre que start et end ne survit : un segment ne transporte pas de
  // propriété venue d'ailleurs jusqu'à la ligne de commande.
  for (const seg of out) assert.deepEqual(Object.keys(seg).sort(), ['end', 'start']);
  assert.deepEqual(normalizeSegments('pas une liste', 1000), []);
  assert.deepEqual(normalizeSegments(null, 1000), []);
});

test('segments — la saisie texte lit plusieurs bornes et signale les lignes fausses', () => {
  const { segments, errors } = parseSegments(
    '00:00:01.000 - 00:00:02.000\n# un commentaire\n3 - 4\n\nn’importe quoi\n', 10000);
  assert.deepEqual(segments, [{ start: 1000, end: 2000 }, { start: 3000, end: 4000 }]);
  assert.equal(errors.length, 1);
  assert.equal(errors[0].line, 5);
  assert.equal(segmentsToText(segments), '00:00:01.000 - 00:00:02.000\n00:00:03.000 - 00:00:04.000');
});

test('segments — entrée hostile : rien ne fige, rien ne déborde', () => {
  // Cinq mégaoctets d'un coup : refusés sans être parcourus.
  const huge = 'a'.repeat(MAX_SEGMENT_TEXT + 1);
  const big = parseSegments(huge, 10000);
  assert.deepEqual(big.segments, []);
  assert.equal(big.truncated, true);

  // Mille lignes valides : plafonnées à MAX_SEGMENTS, sans récursion.
  const lines = Array.from({ length: 1000 }, (_, i) => `${i} - ${i + 1}`).join('\n');
  const started = Date.now();
  const flood = parseSegments(lines, 10_000_000);
  assert.ok(flood.segments.length <= MAX_SEGMENTS);
  assert.equal(flood.truncated, true);
  assert.ok(Date.now() - started < 1000, 'la lecture d’un millier de lignes doit rester instantanée');

  // Pollution de prototype : `__proto__` reste une ligne illisible, pas une clé.
  parseSegments('__proto__ - polluted\nconstructor - prototype', 10000);
  assert.equal({}.polluted, undefined);
  assert.equal(Object.prototype.polluted, undefined);

  // Des chiffres non ASCII ne sont pas des chiffres.
  assert.deepEqual(parseSegments('١٢ - ٣٤', 100000).segments, []);
  assert.equal(parseTimecode('1e9999'), null);
});

/* --------------------------------- filtres -------------------------------- */

test('filtres — rien à faire, rien à écrire', () => {
  assert.equal(buildFilters({ durationMs: 5000 }), '');
  assert.equal(buildFilters({}), '');
});

test('filtres — la normalisation précède les fondus', () => {
  const chain = buildFilters({ fadeIn: 500, fadeOut: 1000, normalize: true, durationMs: 10000 });
  const parts = chain.split(',');
  assert.match(parts[0], /^loudnorm=/, 'la normalisation doit venir en premier');
  assert.equal(parts[1], 'afade=t=in:st=0:d=0.500');
  assert.equal(parts[2], 'afade=t=out:st=9.000:d=1.000');
});

test('filtres — deux fondus ne peuvent pas se chevaucher', () => {
  // 4 s de fondus demandés sur un morceau de 2 s : ils sont réduits, jamais
  // laissés à se croiser (ce qui creuserait un trou au milieu du morceau).
  const chain = buildFilters({ fadeIn: 2000, fadeOut: 2000, durationMs: 2000 });
  const [inPart, outPart] = chain.split(',');
  const d = (part) => Number(/d=([\d.]+)$/.exec(part)[1]);
  const st = Number(/st=([\d.]+):/.exec(outPart)[1]);
  assert.ok(d(inPart) + d(outPart) <= 2.001, `fondus trop longs : ${chain}`);
  assert.ok(st >= d(inPart) - 0.001, 'le fondu de sortie commence avant la fin du fondu d’entrée');
});

test('filtres — un fondu déraisonnable est borné, jamais recopié', () => {
  const chain = buildFilters({ fadeIn: 1e12, durationMs: 0 });
  assert.equal(chain, `afade=t=in:st=0:d=${secs(MAX_FADE_MS)}`);
  assert.equal(buildFilters({ fadeIn: 'DROP TABLE', durationMs: 5000 }), '');
  assert.equal(buildFilters({ fadeOut: 1000, durationMs: 0 }), '', 'sans durée connue, pas de fondu de sortie');
});

/* -------------------------------- arguments ------------------------------- */

test('arguments — la forme attendue pour un MP3 découpé', () => {
  const args = buildArgs({ output: 'out000.mp3', format: 'mp3', bitrate: 192, start: 1500, end: 4500 });
  assert.deepEqual(args, [
    '-nostdin', '-ss', '1.500', '-i', 'input', '-t', '3.000',
    '-vn', '-map', '0:a:0', '-map_metadata', '-1',
    '-c:a', 'libmp3lame', '-b:a', '192k',
    '-f', 'mp3', '-y', 'out000.mp3',
  ]);
});

test('arguments — chaque format sort avec son codec et son conteneur', () => {
  for (const [id, codec, muxer] of [['mp3', 'libmp3lame', 'mp3'], ['aac', 'aac', 'mp4'],
    ['opus', 'libopus', 'ogg'], ['wav', 'pcm_s16le', 'wav']]) {
    const args = buildArgs({ output: `o.${FORMATS[id].ext}`, format: id, start: 0, end: 1000 });
    assert.equal(after(args, '-c:a'), codec, `mauvais codec pour ${id}`);
    assert.equal(after(args, '-f'), muxer, `mauvais conteneur pour ${id}`);
    // Le WAV n'a pas de débit ; les autres en ont toujours un, pris dans la table.
    if (id === 'wav') assert.ok(!args.includes('-b:a'));
    else assert.match(after(args, '-b:a'), /^\d+k$/);
  }
});

test('arguments — la vidéo est écartée et les métadonnées ne suivent pas', () => {
  const args = buildArgs({ output: 'o.mp3', start: 0, end: 1000 });
  assert.ok(args.includes('-vn'), 'la piste vidéo doit être écartée');
  assert.deepEqual([after(args, '-map'), after(args, '-map_metadata')], ['0:a:0', '-1']);
});

test('arguments — les réglages facultatifs n’apparaissent que s’ils sont demandés', () => {
  const bare = buildArgs({ output: 'o.mp3', start: 0, end: 1000 });
  for (const flag of ['-ar', '-ac', '-af', '-threads']) {
    assert.ok(!bare.includes(flag), `${flag} ne devrait pas être là`);
  }
  assert.ok(!bare.includes('-ss'), 'pas de recherche quand le morceau part de zéro');

  const full = buildArgs({
    output: 'o.mp3', start: 0, end: 20000, sampleRate: 16000, channels: 1,
    fadeIn: 250, fadeOut: 250, normalize: true, threads: 4,
  });
  assert.equal(after(full, '-ar'), '16000');
  assert.equal(after(full, '-ac'), '1');
  assert.equal(after(full, '-threads'), '4');
  assert.match(after(full, '-af'), /^loudnorm=.*afade=t=in.*afade=t=out/);
});

test('arguments — les valeurs hors domaine sont ramenées, jamais recopiées', () => {
  const args = buildArgs({
    output: 'o.mp3', format: 'mp3', bitrate: 999999, start: 0, end: 5000,
    sampleRate: 12345, channels: 99, threads: 1e9,
  });
  assert.equal(after(args, '-b:a'), '320k');            // plafonné à la table
  assert.ok(!args.includes('-ar'), 'une fréquence inconnue est ignorée, pas transmise');
  assert.ok(!args.includes('-ac'), 'un nombre de canaux inconnu est ignoré');
  assert.equal(after(args, '-threads'), '8');
  // Aucun argument ne peut être lu comme une option surprise.
  for (const a of args) {
    assert.equal(typeof a, 'string');
    assert.doesNotMatch(a, /[\s;&|`$<>]/, `argument suspect : ${a}`);
  }
});

test('arguments — un morceau plus court qu’un déclic est refusé', () => {
  assert.throws(() => buildArgs({ output: 'o.mp3', start: 1000, end: 1001 }), /too short/);
  assert.throws(() => buildArgs({ output: 'o.mp3', start: 1000, end: 900 }), /too short/);
});

test('arguments — un fondu de sortie sans fin connue est une erreur, pas un silence', () => {
  assert.throws(() => buildArgs({ output: 'o.mp3', fadeOut: 1000 }), /end bound/);
  // Sans fin, le fichier entier est encodé : pas de `-t`.
  const whole = buildArgs({ output: 'o.mp3' });
  assert.ok(!whole.includes('-t'));
});

/* ---------------------------- entrée hostile ------------------------------ */

test('noms de fichiers — tout ce qui pourrait devenir une option est refusé', () => {
  // C'est la garantie centrale du ticket : un nom ne doit jamais pouvoir
  // introduire une option ffmpeg ni sortir du système de fichiers en mémoire.
  const hostile = [
    '-y', '--help', '-i', '-f', '../../etc/passwd', 'a/b.mp3', '/etc/passwd',
    '', ' ', 'a b.mp3', 'a;rm -rf /.mp3', 'a\nb.mp3', 'a`b`.mp3', 'a$(id).mp3',
    'x'.repeat(80), '__proto__', null, undefined, 42, {},
  ];
  for (const name of hostile) {
    assert.throws(() => assertIoName(name), /invalid/, `nom accepté à tort : ${String(name)}`);
    assert.throws(() => buildArgs({ output: name, start: 0, end: 1000 }), /invalid/,
      `sortie acceptée à tort : ${String(name)}`);
    // `undefined` vaut « garde le nom par défaut » : c'est le seul laissé-passer.
    if (name !== undefined) {
      assert.throws(() => buildArgs({ input: name, output: 'o.mp3', start: 0, end: 1000 }), /invalid/,
        `entrée acceptée à tort : ${String(name)}`);
    }
  }
  // `__proto__` est refusé aussi comme nom, alors qu'il passerait le motif :
  assert.equal(assertIoName('out000.mp3'), 'out000.mp3');
  assert.equal(assertIoName('preview.wav'), 'preview.wav');
});

test('noms de fichiers — ceux que l’outil fabrique passent toujours', () => {
  for (const id of FORMAT_IDS) {
    for (const i of [0, 7, 63, 999]) assert.doesNotThrow(() => assertIoName(workName(i, id)));
  }
  assert.equal(workName(0, 'mp3'), 'out000.mp3');
  assert.equal(workName(11, 'opus'), 'out011.opus');
  assert.equal(workName('  ', '__proto__'), 'out000.mp3');
});

test('nom de téléchargement — le nom déposé est assaini, jamais réutilisé tel quel', () => {
  assert.equal(baseName('Ma bande-son.mp4'), 'ma-bande-son');
  assert.equal(baseName('../../etc/passwd'), 'audio');      // plus rien d'exploitable
  assert.equal(baseName('<img src=x onerror=alert(1)>.wav'), 'img-src-x-onerror-alert-1');
  assert.equal(baseName(''), 'audio');
  assert.equal(baseName('.'.repeat(200)), 'audio');
  assert.ok(baseName('é'.repeat(300)).length <= 60);

  const name = outputName('Réunion du 3.m4a', { start: 1500, end: 4500 }, 'opus', 0);
  assert.equal(name, 'reunion-du-3-01-1.500-4.500.opus');
  assert.equal(outputName('a.mp4', { start: 0, end: 1000 }, 'wav'), 'a-0.000-1.000.wav');
  // Aucun nom produit ne contient de séparateur de chemin ni de guillemet.
  for (const hostile of ['a/b', 'a\\b', 'a"b', "a'b", 'a b']) {
    assert.doesNotMatch(outputName(hostile, { start: 0, end: 1000 }, 'mp3'), /[/\\"' ]/);
  }
});

/* ------------------------------- sondes ----------------------------------- */

test('sondes — lecture des métadonnées et forme d’onde, toutes deux bornées', () => {
  assert.deepEqual(buildProbeArgs(), ['-i', 'input']);
  assert.throws(() => buildProbeArgs('-i'), /invalid/);

  const prev = buildPreviewArgs();
  assert.equal(after(prev, '-ac'), '1', 'la forme d’onde se calcule en mono');
  assert.equal(after(prev, '-ar'), '8000');
  assert.equal(prev[prev.length - 1], 'preview.wav');
  // Une fréquence fantaisiste ne passe pas telle quelle dans la commande.
  assert.equal(after(buildPreviewArgs({ rate: 1e9 }), '-ar'), '8000');
  assert.equal(after(buildPreviewArgs({ rate: 16000 }), '-ar'), '16000');
});

test('estimation de poids — cohérente entre compressé et non compressé', () => {
  assert.equal(estimateBytes(60000, 'mp3', 128), 60 * 16000);
  assert.ok(estimateBytes(1000, 'wav', null, { sampleRate: 44100, channels: 2 }) > 170000);
  assert.equal(estimateBytes(-1, 'mp3', 128), 0);
  assert.equal(estimateBytes('bruit', 'mp3', 128), 0);
});

/* ------------------------- registre et catalogues ------------------------- */

test('registre — l’outil existe, en Média, et son module ne double pas les libellés', () => {
  const entry = byId('audio-extract');
  assert.ok(entry, 'audio-extract absent du catalogue');
  assert.equal(entry.category, 'media');
  assert.equal(new Set(TOOLS.map((x) => x.id)).size, TOOLS.length);
  for (const bad of [/\bname:\s*'/, /\bdesc:\s*'/, /\bkeywords:\s*\[/]) {
    assert.doesNotMatch(TOOL_SOURCE, bad, 'les libellés doivent venir des catalogues i18n');
  }
  assert.match(TOOL_SOURCE, /from '\.\.\/i18n\.js'/);
});

test('catalogues — l’outil est nommé et décrit dans les deux langues', () => {
  for (const [id, cat] of [['en', EN], ['fr', FR]]) {
    setLang(id);
    const entry = byId('audio-extract');
    assert.ok(toolName(entry).length > 3, `nom trop court en ${id}`);
    assert.ok(toolDesc(entry).length > 20, `description trop courte en ${id}`);
    // Le ticket demande que les quatre formats et le découpage soient annoncés.
    const shown = [cat['ax.intro'], cat['ax.formatHint'], toolDesc(entry)].join('\n');
    for (const word of ['MP3', 'AAC', 'Opus', 'WAV']) {
      assert.ok(shown.includes(word), `format ${word} non annoncé en ${id}`);
    }
    assert.match(cat['ax.intro'], /ffmpeg\.wasm/, `le moteur doit être nommé en ${id}`);
    assert.ok(cat['ax.engineMissing'].length > 40, `message de moteur absent trop court en ${id}`);
  }
  setLang('fr');
  assert.match(FR['ax.dropHint'], /rien ne quitte ton appareil/);
  assert.match(EN['ax.dropHint'], /nothing leaves your device/);
  // Le message « moteur absent » doit rassurer sur le reste de l'application.
  assert.match(FR['ax.engineMissing'], /autres outils fonctionnent/);
  assert.match(EN['ax.engineMissing'], /other tool/);
});

/* ------------------------------- sécurité --------------------------------- */

test('le module ne sort pas du navigateur et n’injecte pas de HTML', () => {
  for (const source of [TOOL_SOURCE, LIB_SOURCE]) {
    for (const forbidden of [/\bfetch\s*\(/, /XMLHttpRequest/, /WebSocket/, /innerHTML/, /outerHTML/,
      /insertAdjacentHTML/, /\beval\s*\(/, /new\s+Function/, /Math\.random/, /https?:\/\//]) {
      assert.doesNotMatch(source, forbidden, `motif interdit trouvé : ${forbidden}`);
    }
  }
  // Les seuls imports du module sont relatifs, et les seules URL absolues
  // employées désignent des fichiers de cette origine (`/vendor/…`, `/js/…`).
  for (const m of TOOL_SOURCE.matchAll(/import\s*\(?\s*'([^']+)'/g)) {
    assert.match(m[1], /^(\.\.?\/|\/vendor\/|\/js\/)/, `import suspect : ${m[1]}`);
  }
});

test('la ligne de commande ne concatène jamais une chaîne fournie', () => {
  // Un `-i ${…}` ou un `'-af ' +` dans la bibliothèque signalerait la faille que
  // le ticket interdit : on vérifie qu'aucun argument n'est bâti par collage.
  // On raisonne sur le code seul : les commentaires citent des options, eux.
  const code = LIB_SOURCE.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  // `'+faststart'` est un littéral, pas une concaténation : on l'écarte avant.
  const pushes = code.replace(/'\+faststart'/g, "'faststart'");
  assert.doesNotMatch(pushes, /args\.push\([^)]*\+[^)]*\)/, 'argument construit par concaténation');
  assert.doesNotMatch(code, /`-[a-zA-Z]/, 'gabarit produisant une option');
  // La seule interpolation admise porte sur des nombres que nous avons arrondis.
  for (const m of code.matchAll(/`\$\{([^}]+)\}k`/g)) assert.equal(m[1], 'kbps');
});

test('les tampons ffmpeg sont libérés et rien n’est écrit durablement', () => {
  assert.match(TOOL_SOURCE, /deleteFile\('input'\)/, 'le fichier déposé doit être retiré du système en mémoire');
  assert.match(TOOL_SOURCE, /deleteFile\(name\)/, 'chaque sortie doit être retirée après lecture');
  assert.match(TOOL_SOURCE, /revokeObjectURL/, 'les URL d’objet doivent être révoquées');
  assert.doesNotMatch(TOOL_SOURCE, /localStorage/, 'la persistance passe par store.js, pas en direct');
});
