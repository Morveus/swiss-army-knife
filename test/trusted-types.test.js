/* Trusted Types : les puits d'URL de script.

   La CSP porte `require-trusted-types-for 'script'`. Sous cette directive, un
   navigateur qui applique les Trusted Types (Chrome, Edge) refuse toute
   chaîne — et tout objet `URL`, qui n'est qu'une chaîne après conversion —
   passée à `new Worker()` ou à `serviceWorker.register()`. Ces deux appels
   veulent un `TrustedScriptURL`, produit par une politique nommée dans la
   directive `trusted-types`.

   Ce fichier existe parce que la panne correspondante est silencieuse à la
   relecture : le code est correct, les tests Node passent (Node n'expose pas
   `trustedTypes`), Firefox et Safari fonctionnent, et seule la moitié
   Chromium des visiteurs voit « Impossible de charger cet outil ».

   Un test rouge ici veut dire qu'un puits d'URL de script a été ajouté sans
   politique, ou qu'une politique a disparu de la CSP. */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { scriptURL, appScript, knownScript, APP_SCRIPTS } from '../public/js/trusted.js';

const REPO = fileURLToPath(new URL('..', import.meta.url));
const read = (p) => readFileSync(join(REPO, p), 'utf8');

/* ---------------------- La politique de l'application ---------------------- */

test('appScript — les scripts de l’application sont une table figée', () => {
  // La table est courte et close : chaque entrée est un fichier du dépôt.
  assert.deepEqual([...APP_SCRIPTS].sort(),
    ['/js/workers/bcrypt-worker.js', '/js/workers/ffmpeg-class-worker.js',
     '/js/workers/paintbrush-worker.js', '/js/workers/palette-worker.js', '/js/workers/pdfjs-worker.js',
     '/js/workers/qr-worker.js', '/js/workers/regex-worker.js', '/js/workers/selective-blur-worker.js', '/js/workers/spectrogram-worker.js', '/js/workers/synthid-worker.js', '/sw.js']);
  for (const url of APP_SCRIPTS) assert.equal(appScript(url), url);
});

test('appScript — tout ce qui n’est pas dans la table est refusé', () => {
  for (const hostile of [
    'https://exemple.invalid/x.js',        // origine tierce
    '/js/workers/../../evil.js',           // traversée
    '/js/workers/regex-worker.js?x=1',     // la table compare la chaîne entière
    'javascript:alert(1)',
    '',
  ]) {
    assert.throws(() => appScript(hostile), TypeError, `${hostile} aurait dû être refusé`);
  }
});

test('scriptURL — hors navigateur, la validation s’applique quand même', () => {
  // Node n'expose pas `trustedTypes` : la politique n'existe pas et l'on
  // retombe sur la chaîne. Ce repli ne doit pas être une porte dérobée, sans
  // quoi les tests valideraient un code que le navigateur refusera.
  assert.equal(scriptURL('/sw.js'), '/sw.js');
  assert.throws(() => scriptURL('/js/evil.js'), TypeError);
});

/* ------------------------ La politique par défaut ------------------------- */

const ORIGINE = 'https://swissarmy.morve.us';

test('knownScript — les workers que ffmpeg.wasm construit lui-meme', () => {
  // ffmpeg.wasm construit ses workers seul (`new Worker(new URL(…))`) : aucun
  // appel du depot ne peut etre reecrit, d'ou la politique `default`. Elle
  // recoit des URL absolues, deja resolues par `new URL()`.
  for (const ok of [
    '/vendor/ffmpeg/worker.js',
    '/vendor/core-mt/ffmpeg-core.worker.js',   // les fils pthread du coeur
    '/js/workers/ffmpeg-class-worker.js',      // notre relais, vu comme absolu
  ]) {
    assert.equal(knownScript(`${ORIGINE}${ok}`, ORIGINE), `${ORIGINE}${ok}`);
  }
});

test('knownScript — hors table, hors /vendor/, hors origine : refus', () => {
  for (const hostile of [
    `${ORIGINE}/js/main.js`,                // un module, pas un point d'entree
    `${ORIGINE}/vendor/ffmpeg/worker.txt`,  // pas un script
    `${ORIGINE}/vendor/../js/main.js`,      // traversee, normalisee par URL()
    'https://exemple.invalid/vendor/x.js',  // origine tierce
    'blob:https://swissarmy.morve.us/abcd', // un script construit a la volee
    'pas une url',
  ]) {
    assert.throws(() => knownScript(hostile, ORIGINE), TypeError, `${hostile} aurait du etre refuse`);
  }
});

test('knownScript — sans origine connue, rien ne passe', () => {
  // Node n'a pas de `location` : faute de reference, aucune URL n'est notre.
  assert.throws(() => knownScript(`${ORIGINE}/vendor/ffmpeg/worker.js`, undefined), TypeError);
});

/* --------------------- Discipline des appels du dépôt --------------------- */

function sourcesClient(dir = 'public/js', out = []) {
  for (const nom of readdirSync(join(REPO, dir))) {
    const rel = `${dir}/${nom}`;
    if (statSync(join(REPO, rel)).isDirectory()) sourcesClient(rel, out);
    else if (extname(nom) === '.js') out.push(rel);
  }
  return out;
}

/** Blanks out comments, keeping the line count so line numbers stay true.
    Un prefixe `//` en debut de ligne ne suffit pas : ces fichiers portent de
    longs blocs `/* … *\/` dont les lignes internes commencent par du texte. */
function sansCommentaires(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (bloc) => bloc.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
}

test('client — tout puits d’URL de script passe par scriptURL()', () => {
  const PUITS = /new\s+(Shared)?Worker\(|serviceWorker\.register\(/;
  const trouves = [];
  for (const fichier of sourcesClient()) {
    sansCommentaires(read(fichier)).split('\n').forEach((ligne, i) => {
      if (PUITS.test(ligne)) trouves.push({ fichier, ligne: i + 1, texte: ligne.trim() });
    });
  }
  assert.ok(trouves.length >= 2, 'les puits attendus ont disparu du code');
  for (const { fichier, ligne, texte } of trouves) {
    assert.match(texte, /scriptURL\(/,
      `${fichier}:${ligne} — un puits d'URL de script sans politique : ${texte}`);
  }
});

test('sw.js — le module de politique fait partie du noyau mis en cache', () => {
  // Absent du cache, il manquerait hors ligne et l'application entière
  // s'arrêterait au premier import.
  const sw = read('public/sw.js');
  const core = /const CORE = \[([^\]]+)\]/.exec(sw);
  assert.ok(core, 'liste CORE introuvable dans sw.js');
  assert.match(core[1], /'\/js\/trusted\.js'/);
});

/* ------------------- Le relais de realm pour ffmpeg.wasm ------------------- */

test('ffmpeg — le worker de classe installe la politique avant d’importer', () => {
  // Les politiques Trusted Types sont propres a leur realm : celle du document
  // ne couvre pas le worker de ffmpeg, ou le coeur multi-thread engendre ses
  // fils pthread. D'ou ce relais, passe a ffmpeg via `classWorkerURL`.
  const relais = read('public/js/workers/ffmpeg-class-worker.js');
  assert.match(relais, /import\s+['"]\.\.\/trusted\.js['"]/,
    'la politique doit etre installee par un import statique, donc en premier');
  const iTrusted = relais.indexOf('trusted.js');
  const iFfmpeg = relais.indexOf('/vendor/ffmpeg/worker.js');
  assert.ok(iFfmpeg > iTrusted, 'ffmpeg ne doit etre importe qu’apres la politique');
  assert.match(relais, /await import\(/,
    'l’import de ffmpeg doit etre dynamique, sinon il est hisse avant la politique');

  // Cet import dynamique rend la main a la boucle d'evenements : le message
  // LOAD, poste des la construction du worker, arrive avant que ffmpeg n'ait
  // installe son `self.onmessage` et serait perdu — le chargement resterait
  // en attente pour toujours. Le relais doit donc mettre en attente puis
  // rejouer.
  const iEcoute = relais.indexOf('addEventListener');
  assert.ok(iEcoute !== -1 && iEcoute < iFfmpeg,
    'le relais doit ecouter les messages avant d’importer ffmpeg');
  assert.match(relais, /dispatchEvent\(new MessageEvent\(/,
    'les messages mis en attente doivent etre rejoues');

  // Sans quoi le relais ne serait jamais utilise.
  assert.match(read('public/js/tools/video-split.js'),
    /classWorkerURL:\s*[^,]*ffmpeg-class-worker\.js/);
});

/* ---------------------- Le point d'entree du worker pdf.js ---------------------- */

test('pdf.js — le worker passe par un point d’entree du depot, importe statiquement', () => {
  const relais = read('public/js/workers/pdfjs-worker.js');

  /* L'import doit rester statique, et ce n'est pas un detail de style : le
     worker de pdf.js installe son `onmessage` dans un bloc statique, a
     l'evaluation du module. Un `await import(…)` rendrait la main a la boucle
     d'evenements avant cette installation, et le message « configure » poste
     des la construction du worker serait perdu : le document resterait en
     chargement pour toujours. */
  assert.match(relais, /^import '\/vendor\/pdfjs\/pdf\.worker\.js';$/m,
    'le moteur doit etre importe statiquement, jamais construit ni charge a la demande');
  /* Le commentaire du relais parle de l’import dynamique qu’il evite : c’est
     le code qu’on interroge, pas son explication. */
  assert.doesNotMatch(sansCommentaires(relais), /await import\(|new Worker\(/,
    'ni import dynamique ni worker imbrique dans le relais');

  /* Et l'outil doit passer par ce point d'entree : `workerSrc` pointe sur
     `/vendor/`, que la politique `sak-scripts` refuse a juste titre. */
  const outil = read('public/js/tools/sign-pdf.js');
  assert.match(outil, /workerPort\s*=\s*worker/, 'pdf.js doit recevoir notre port, pas une URL');
  assert.match(outil, /scriptURL\('\/js\/workers\/pdfjs-worker\.js'\)/);
  assert.doesNotMatch(outil, /workerSrc/, 'workerSrc contournerait notre point d’entree');
});
