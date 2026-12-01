/* Taux de rafraîchissement et taux de sondage.

   L'outil lui-même a besoin d'un navigateur : un écran qui envoie des images,
   une souris qui envoie des rapports, un clavier qui répète. Ce qui se teste
   ici est la couche du dessous, et c'est exactement là que les fautes se
   feraient — une horloge qui recule, un onglet qui part en arrière-plan, une
   préférence relue depuis un `localStorage` trafiqué.

   Quatre affirmations de l'outil méritent d'être clouées ici plutôt que
   vérifiées à l'œil sur un écran :

   — qu'un onglet en arrière-plan invalide la mesure au lieu de rendre 0 Hz ;
   — qu'une image sautée est comptée comme une image manquante, et qu'elle
     apparaît comme un deuxième pic à l'intervalle double ;
   — que la médiane tient là où la moyenne se laisse tirer ;
   — qu'une souris à 1000 Hz vue à travers le regroupement par image donne
     bien les deux chiffres, celui de la souris et celui de l'écran. */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  BIN_STEPS, COMMON_POLL_RATES, COMMON_RATES, DEFAULTS, DROP_FACTOR,
  JITTERY_PCT, KEY_MAX_MS, KEY_MIN_MS, LOAD_LEVELS, LOAD_SPRITES, MAX_SAMPLES,
  MIN_DURATION_MS, MIN_SAMPLES, STEADY_PCT, WINDOWS,
  autoBin, bounded, clampInt, clockGranularity, clockNote, coalescing, finite,
  formatHz, formatMs, formatPct, histogram, histogramRange, hzOf, intervals,
  keyRepeatStats, mean, median, modes, msOf, normalizeSettings, percentile,
  pushBounded, rateStats, snapRate, spriteCount, stdev, steadiness, validity,
  windowSamples,
} from '../public/js/lib/refresh-rate.js';
import { EN } from '../public/js/i18n/en.js';
import { FR } from '../public/js/i18n/fr.js';
import { TOOLS, CATEGORIES, byId, search } from '../public/js/registry.js';
import { ICON_NAMES } from '../public/js/icons.js';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

/** Une suite d'horodatages réguliers, en millisecondes. */
const stamps = (n, step, from = 1000) => Array.from({ length: n }, (_, i) => from + i * step);

/* --------------------------------- Bornes --------------------------------- */

test('bounded — un nombre fini dans l’intervalle, sinon rien', () => {
  assert.equal(bounded(16.7, 0, 100), 16.7);
  assert.equal(bounded(0, 0, 100), 0);
  // Hors bornes : `null`, pas une valeur ramenée de force. Un intervalle de
  // 4 secondes n'est pas un intervalle de 100 ms.
  assert.equal(bounded(4000, 0, 100), null);
  assert.equal(bounded(-1, 0, 100), null);
  // Et aucune coercition : « 16.7 » est une chaîne, pas une mesure.
  for (const junk of ['16.7', null, undefined, NaN, Infinity, -Infinity, {}, []]) {
    assert.equal(bounded(junk, 0, 100), null, `${String(junk)} a franchi la frontière`);
  }
});

test('clampInt — un réglage hors bornes est ramené, pas rejeté', () => {
  // Une préférence relue est corrompue, pas mesurée : la ramener au plus
  // proche légal est le bon geste, contrairement à une mesure.
  assert.equal(clampInt(2, 0, 4, 0), 2);
  assert.equal(clampInt(9, 0, 4, 0), 4);
  assert.equal(clampInt(-3, 0, 4, 0), 0);
  assert.equal(clampInt(1.6, 0, 4, 0), 2);
  assert.equal(clampInt('3', 0, 4, 0), 0);       // aucune coercition
  assert.equal(clampInt(NaN, 0, 4, 1), 1);
});

test('pushBounded — l’anneau garde les derniers échantillons', () => {
  let ring = [];
  for (let i = 0; i < 10; i += 1) ring = pushBounded(ring, i, 4);
  assert.deepEqual(ring, [6, 7, 8, 9]);
  assert.deepEqual(pushBounded(null, 1, 3), [1]);
});

/* ------------------------------ Statistiques ------------------------------ */

test('finite, median, mean — ce qui n’est pas un nombre est jeté, pas mis à zéro', () => {
  assert.deepEqual(finite([1, NaN, 2, null, '3', Infinity, 4]), [1, 2, 4]);
  assert.equal(median([]), null);
  assert.equal(median([5]), 5);
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 3, 2]), 2.5);
  assert.equal(mean([1, 2, 3]), 2);
  assert.equal(mean([]), null);
});

test('la médiane tient là où la moyenne se laisse tirer', () => {
  // Soixante images à 16,7 ms et un long décrochage : c'est le cas qui
  // justifie tout le fichier. La moyenne perd plus d'un hertz, la médiane ne
  // bouge pas d'un pas.
  const clean = Array.from({ length: 60 }, () => 16.7);
  const stalled = clean.concat([500]);
  assert.equal(median(stalled), 16.7);
  assert.ok(mean(stalled) > 24, `moyenne trop peu déplacée : ${mean(stalled)}`);
  assert.equal(rateStats(stalled).hzRounded, 60);
});

test('stdev — écart-type d’échantillon, et rien en dessous de deux valeurs', () => {
  assert.equal(stdev([]), null);
  assert.equal(stdev([5]), null);                 // pas 0 : il n’y a pas de dispersion à dire
  assert.equal(stdev([2, 4]), Math.SQRT2);
  assert.ok(Math.abs(stdev([2, 4, 4, 4, 5, 5, 7, 9]) - 2.13809) < 1e-4);
});

test('percentile — interpolation linéaire, bornes comprises', () => {
  const v = [1, 2, 3, 4, 5];
  assert.equal(percentile(v, 0), 1);
  assert.equal(percentile(v, 1), 5);
  assert.equal(percentile(v, 0.5), 3);
  assert.equal(percentile(v, 0.25), 2);
  assert.equal(percentile([], 0.5), null);
});

test('intervals — une horloge qui recule ne produit pas d’intervalle négatif', () => {
  assert.deepEqual(intervals([0, 10, 25]), [10, 15]);
  // Un saut d'horloge en arrière n'est pas une image servie avant l'autre.
  assert.deepEqual(intervals([0, 10, 5, 20]), [10, 15]);
  assert.deepEqual(intervals([0, NaN, 10]), []);
  assert.deepEqual(intervals([5]), []);
  assert.deepEqual(intervals(null), []);
});

/* -------------------------------- Fréquence ------------------------------- */

test('hzOf et msOf — l’un est l’inverse de l’autre, zéro compris', () => {
  assert.ok(Math.abs(hzOf(16.666) - 60) < 0.01);
  assert.ok(Math.abs(msOf(144) - 6.944) < 0.001);
  assert.equal(hzOf(0), null);
  assert.equal(hzOf(-1), null);
  assert.equal(msOf(null), null);
});

test('snapRate — une fréquence annoncée, ou rien du tout', () => {
  assert.equal(snapRate(59.94), 60);
  assert.equal(snapRate(143.2), 144);
  assert.equal(snapRate(164.1), 165);
  // 87 Hz n'est pas un 90 Hz qui s'arrondit mal : c'est un écran qui fait
  // autre chose, et nommer un nombre rond cacherait exactement cela.
  assert.equal(snapRate(87), null);
  assert.equal(snapRate(0), null);
  assert.equal(snapRate(NaN), null);
  // La tolérance est relative : 2 Hz d'écart ne pèsent pas pareil à 60 et à 540.
  assert.equal(snapRate(62), null);
  assert.equal(snapRate(538), 540);
  assert.equal(snapRate(998, COMMON_POLL_RATES, 0.12), 1000);
  assert.ok(COMMON_RATES.includes(144) && COMMON_RATES.includes(60));
});

/* ------------------------------- Histogramme ------------------------------ */

test('autoBin — des largeurs de barre lisibles, prises dans la liste', () => {
  assert.ok(BIN_STEPS.includes(autoBin(40)));
  assert.ok(autoBin(40, 48) <= 1);
  assert.equal(autoBin(0), BIN_STEPS[0]);
  assert.equal(autoBin(null), BIN_STEPS[0]);
  assert.equal(autoBin(1e9), BIN_STEPS[BIN_STEPS.length - 1]);
});

test('histogramRange — l’axe part de zéro et va au-delà du double', () => {
  const v = Array.from({ length: 100 }, () => 16.7);
  const r = histogramRange(v);
  assert.equal(r.from, 0);
  // Le deuxième pic est tout l'intérêt du dessin : l'axe doit l'atteindre.
  assert.ok(r.to >= 16.7 * 2, `axe trop court : ${r.to}`);
  assert.deepEqual(histogramRange([]), { from: 0, to: 1 });
});

test('histogram — un décrochage isolé est compté hors échelle, pas fondu dans la dernière barre', () => {
  const v = Array.from({ length: 200 }, () => 16.7).concat([4000]);
  const hist = histogram(v);
  assert.equal(hist.total, 201);
  assert.equal(hist.outliers, 1, 'le décrochage de 4 s a été absorbé par une barre');
  assert.ok(hist.to < 100, `un seul point aberrant a étiré tout l’axe : ${hist.to}`);
  assert.equal(hist.peakCount, 200);
  const peak = hist.bins[hist.peak];
  assert.ok(peak.from <= 16.7 && peak.to > 16.7);
  // La somme des barres et des hors-échelle rend bien tous les échantillons.
  const summed = hist.bins.reduce((a, b) => a + b.count, 0) + hist.outliers;
  assert.equal(summed, hist.total);
});

test('modes — une image sautée est un deuxième pic à l’intervalle double', () => {
  // Cent images à 16,7 ms, vingt à 33,4 ms : exactement la forme que prend
  // une image perdue sur un histogramme, et la raison de le dessiner.
  const v = Array.from({ length: 100 }, () => 16.7).concat(Array.from({ length: 20 }, () => 33.4));
  const found = modes(histogram(v, { centre: 16.7 }), { minShare: 0.05 });
  assert.equal(found.length, 2, `pics trouvés : ${found.map((f) => f.centre.toFixed(1)).join(', ')}`);
  const [first, second] = found;
  assert.ok(Math.abs(first.centre - 16.7) < 1.5, `premier pic à ${first.centre}`);
  assert.ok(Math.abs(second.centre - 33.4) < 1.5, `deuxième pic à ${second.centre}`);
  assert.ok(Math.abs(second.centre / first.centre - 2) < 0.15, 'le rapport n’est pas le double');
  assert.ok(Math.abs(second.share - 20 / 120) < 0.02);
});

test('modes — un pic large reste un seul pic', () => {
  const v = [];
  for (let i = 0; i < 300; i += 1) v.push(16.4 + (i % 7) * 0.1);
  const found = modes(histogram(v, { centre: 16.7 }));
  assert.equal(found.length, 1, `un pic étalé compté ${found.length} fois`);
  assert.deepEqual(modes(null), []);
  assert.deepEqual(modes(histogram([])), []);
});

/* ------------------------------ rateStats --------------------------------- */

test('rateStats — rien n’est annoncé sous le minimum d’échantillons', () => {
  const short = rateStats([16.7, 16.7, 16.7]);
  assert.equal(short.enough, false);
  assert.equal(short.hz, null, 'une fréquence a été annoncée sur trois images');
  assert.equal(short.medianMs, null);
  assert.equal(short.jitterMs, null);
  assert.equal(short.count, 3);
  assert.ok(MIN_SAMPLES >= 12);
});

test('rateStats — un écran à 144 Hz parfait', () => {
  const v = Array.from({ length: 300 }, () => 1000 / 144);
  const st = rateStats(v);
  assert.equal(st.enough, true);
  assert.ok(Math.abs(st.hz - 144) < 0.001);
  assert.equal(st.hzRounded, 144);
  assert.equal(st.dropped, 0);
  assert.equal(st.droppedPct, 0);
  // Le calcul reste en flottants : « aucune gigue » vaut le bruit du dernier
  // bit, pas un zéro exact — et l'affichage l'arrondit à 0,0000 ms.
  assert.ok(st.jitterMs < 1e-9, `gigue inattendue : ${st.jitterMs}`);
  assert.ok(st.jitterPct < 1e-9);
  assert.equal(formatMs(st.jitterMs), '0.0000');
  assert.equal(steadiness(st), 'steady');
});

test('rateStats — une image perdue est une image manquante, pas une image lente', () => {
  // Cinquante intervalles nominaux, deux doubles et un triple : ce sont
  // 2 × 1 + 1 × 2 = 4 images qui ne sont jamais arrivées.
  const base = 1000 / 60;
  const v = Array.from({ length: 50 }, () => base).concat([base * 2, base * 2, base * 3]);
  const st = rateStats(v);
  assert.equal(st.dropped, 4, 'le compte des images perdues est faux');
  assert.equal(st.expected, 57);
  assert.ok(Math.abs(st.droppedPct - (4 / 57) * 100) < 1e-9);
  // La médiane, elle, reste celle du 60 Hz.
  assert.equal(st.hzRounded, 60);
  assert.ok(DROP_FACTOR > 1 && DROP_FACTOR < 2);
});

test('rateStats — une image un peu en retard n’est pas une image perdue', () => {
  const base = 1000 / 60;
  const v = Array.from({ length: 60 }, (_, i) => (i % 10 === 0 ? base * 1.3 : base));
  assert.equal(rateStats(v).dropped, 0, 'un retard de 30 % a été compté comme une perte');
});

test('steadiness — un mot pour la dispersion, jamais une note', () => {
  const steady = rateStats(Array.from({ length: 60 }, (_, i) => 16.7 + (i % 2) * 0.1));
  assert.equal(steadiness(steady), 'steady');
  // Un écran à fréquence variable balaie de 48 à 120 Hz : c'est irrégulier,
  // et ce n'est pas une panne — d'où un mot, pas un verdict.
  const vrr = rateStats(Array.from({ length: 60 }, (_, i) => (i % 2 ? 8.3 : 20.8)));
  assert.equal(steadiness(vrr), 'erratic');
  assert.equal(steadiness(rateStats([16, 17])), 'unknown');
  assert.equal(steadiness(null), 'unknown');
  assert.ok(STEADY_PCT < JITTERY_PCT);
});

/* -------------------------------- Validité -------------------------------- */

test('validity — un onglet en arrière-plan invalide la mesure au lieu de rendre 0 Hz', () => {
  // C'est le point de vigilance du cahier des charges : `requestAnimationFrame` est
  // suspendu, les échantillons ne ralentissent pas, ils s'arrêtent. Diviser
  // ce qui a été collecté par l'horloge murale afficherait un 3 Hz sûr de lui.
  const hidden = validity({ hidden: true, samples: 500, elapsedMs: 9000 });
  assert.deepEqual(hidden, { ok: false, reason: 'hidden' });
  // Et au retour, la fenêtre à cheval sur la pause est jetée, pas moyennée.
  assert.equal(validity({ hiddenSeen: true, samples: 500, elapsedMs: 9000 }).reason, 'wasHidden');
});

test('validity — trop peu, trop court, pas d’API : chaque refus a sa raison', () => {
  assert.equal(validity({ supported: false, samples: 900, elapsedMs: 9000 }).reason, 'unsupported');
  assert.equal(validity({ samples: 3, elapsedMs: 9000, running: true }).reason, 'warming');
  assert.equal(validity({ samples: 3, elapsedMs: 9000, running: false }).reason, 'tooFew');
  assert.equal(validity({ samples: 60, elapsedMs: 200 }).reason, 'warming');
  assert.deepEqual(validity({ samples: 60, elapsedMs: 1000 }), { ok: true, reason: null });
  assert.ok(MIN_DURATION_MS >= 500);
  // Sans argument du tout, rien n'est validé par accident.
  assert.equal(validity().ok, false);
});

/* ------------------------------- L’horloge -------------------------------- */

test('clockGranularity et clockNote — la gigue de l’horloge n’est pas celle du matériel', () => {
  // Hors contexte isolé, `performance.now()` est arrondi : à 1000 Hz ce pas
  // est de la taille de ce qu'on mesure, et le dire vaut mieux qu'un chiffre.
  assert.equal(clockGranularity([1, 2, 3]), 1);
  assert.ok(Math.abs(clockGranularity([1.1, 2.4, 3.7]) - 0.1) < 1e-9);
  assert.equal(clockGranularity([]), null);

  assert.equal(clockNote({ granularityMs: 1, medianMs: 1 }).level, 'coarse');
  assert.equal(clockNote({ granularityMs: 0.1, medianMs: 1 }).level, 'limited');
  assert.equal(clockNote({ granularityMs: 0.1, medianMs: 16.7 }).level, 'fine');
  assert.equal(clockNote({ isolated: true }).level, 'fine');
  assert.equal(clockNote({}).level, 'unknown');
});

/* ------------------------- Le regroupement par image ---------------------- */

test('coalescing — les deux chiffres côte à côte, celui de la souris et celui de l’écran', () => {
  // Une souris à 1000 Hz vue par un écran à 60 Hz : le navigateur appelle
  // l'écouteur soixante fois et lui remet mille rapports. Sans les événements
  // coalescés, on mesurerait l'écran en croyant mesurer la souris.
  const g = coalescing({ delivered: 60, coalesced: 1000 });
  assert.equal(g.grouped, true);
  assert.ok(Math.abs(g.perDelivery - 16.667) < 0.01);
  assert.equal(g.hidden, 940);
  // Un pavé tactile qui ne dépasse pas la fréquence de l'écran ne regroupe rien.
  const flat = coalescing({ delivered: 60, coalesced: 60 });
  assert.equal(flat.grouped, false);
  assert.equal(flat.hidden, 0);
  assert.equal(coalescing({}).perDelivery, null);
  assert.equal(coalescing({ delivered: -5, coalesced: NaN }).delivered, 0);
});

test('une souris à 1000 Hz se lit à 1000 Hz sur les rapports coalescés', () => {
  const iv = intervals(stamps(400, 1));
  const st = rateStats(iv, { rates: COMMON_POLL_RATES, tolerance: 0.12 });
  assert.equal(st.hzRounded, 1000);
  // La table des fréquences annoncées appartient à l'appelant : un écran se
  // vend à 144 Hz, une souris à 1000, et lire l'un dans la liste de l'autre
  // inventerait une promesse que personne n'a faite.
  assert.equal(rateStats(iv).hzRounded, null);
  // Le même geste compté à l'appel d'écouteur rend la fréquence de l'écran.
  const perFrame = rateStats(intervals(stamps(60, 1000 / 60)));
  assert.equal(perFrame.hzRounded, 60);
});

/* ----------------------------- Le clavier --------------------------------- */

test('keyRepeatStats — le délai n’est jamais fondu dans la cadence', () => {
  // Un clavier réglé au plus courant : 500 ms d'attente, puis 30 répétitions
  // par seconde. Compter le délai comme une répétition tirerait la médiane
  // d'un facteur dix.
  const at = [0, 500];
  for (let i = 1; i <= 20; i += 1) at.push(500 + i * 33.3);
  const r = keyRepeatStats(at);
  assert.equal(r.delayMs, 500);
  assert.equal(r.repeats, 20);
  assert.ok(Math.abs(r.stats.medianMs - 33.3) < 0.001);
  assert.ok(Math.abs(r.hz - 30.03) < 0.05);
});

test('keyRepeatStats — rien à dire tant que la touche n’a pas répété', () => {
  const none = keyRepeatStats([1000]);
  assert.equal(none.delayMs, null);
  assert.equal(none.hz, null);
  assert.equal(none.repeats, 0);
  // Une répétition à 5 secondes d'écart n'est pas une cadence : hors bornes.
  assert.equal(keyRepeatStats([0, 5000]).delayMs, null);
  assert.ok(KEY_MIN_MS > 0 && KEY_MAX_MS <= 2000);
});

/* -------------------------------- Réglages -------------------------------- */

test('normalizeSettings — un stockage trafiqué ne décide de rien', () => {
  assert.deepEqual(normalizeSettings(DEFAULTS), { ...DEFAULTS });
  assert.deepEqual(normalizeSettings(null), { ...DEFAULTS });
  assert.deepEqual(normalizeSettings({ window: 7 }).window, DEFAULTS.window);
  assert.equal(normalizeSettings({ window: '10' }).window, DEFAULTS.window);
  assert.equal(normalizeSettings({ window: 10 }).window, 10);
  assert.equal(normalizeSettings({ load: 99 }).load, LOAD_LEVELS.length - 1);
  assert.equal(normalizeSettings({ load: -2 }).load, 0);
  assert.equal(normalizeSettings({ coalesced: false }).coalesced, false);
  assert.equal(normalizeSettings({ coalesced: 'oui' }).coalesced, true);
  assert.ok(WINDOWS.includes(DEFAULTS.window));
});

test('spriteCount et windowSamples — la charge et l’anneau restent bornés', () => {
  assert.equal(spriteCount(0), 0);
  assert.equal(spriteCount(LOAD_LEVELS.length - 1), LOAD_SPRITES[LOAD_SPRITES.length - 1]);
  assert.equal(spriteCount(999), LOAD_SPRITES[LOAD_SPRITES.length - 1]);
  assert.equal(spriteCount('2'), 0);
  // Trente secondes à 8000 Hz feraient un quart de million de nombres pour un
  // chiffre pris sur leur médiane : le plafond tient.
  assert.equal(windowSamples(30, 8000), MAX_SAMPLES);
  assert.equal(windowSamples(5, 60), 300);
  assert.equal(windowSamples(null, null), MAX_SAMPLES);
});

/* ------------------------------- Formatage -------------------------------- */

test('formatHz, formatMs, formatPct — un tiret plutôt qu’un zéro trompeur', () => {
  assert.equal(formatHz(null), '-');
  assert.equal(formatHz(0), '-');
  assert.equal(formatHz(59.94), '59.94');
  assert.equal(formatHz(143.87), '143.9');
  assert.equal(formatHz(1000), '1000');
  assert.equal(formatMs(null), '-');
  assert.equal(formatMs(16.666), '16.67');
  assert.equal(formatMs(1.0004), '1.000');
  assert.equal(formatMs(0.9876), '0.9876');
  assert.equal(formatMs(500.44), '500.4');
  assert.equal(formatPct(null), '-');
  assert.equal(formatPct(2.345), '2.3');
});

/* ------------------------------- Catalogue -------------------------------- */

test('l’outil est au catalogue, dans la famille Entrées et sorties', () => {
  const tool = byId('refresh-rate');
  assert.ok(tool, 'refresh-rate absent du catalogue');
  assert.equal(tool.category, 'io');
  assert.ok(CATEGORIES.includes('io'));
  assert.ok(ICON_NAMES.includes(tool.icon), `icône inconnue : ${tool.icon}`);
  assert.equal(new Set(TOOLS.map((x) => x.id)).size, TOOLS.length);
  for (const suffix of ['name', 'desc', 'keywords']) {
    assert.ok(EN[`tool.refresh-rate.${suffix}`], `manque en anglais : ${suffix}`);
    assert.ok(FR[`tool.refresh-rate.${suffix}`], `manque en français : ${suffix}`);
  }
});

test('la recherche mène à l’outil, dans les deux langues', () => {
  for (const query of ['taux de rafraîchissement', 'refresh rate', 'polling rate', 'hz', '144']) {
    assert.ok(search(query).some((x) => x.id === 'refresh-rate'), `introuvable : ${query}`);
  }
});

test('toutes les clés employées par l’outil sont traduites des deux côtés', () => {
  const source = read('public/js/tools/refresh-rate.js');
  const keys = new Set([...source.matchAll(/t\('(rr\.[a-zA-Z0-9.]+)'/g)].map((m) => m[1]));
  // Les clés construites au vol : les états, les niveaux de charge, les
  // refus, l'horloge. Elles n'apparaissent pas en clair dans la source.
  for (const word of ['steady', 'jittery', 'erratic', 'unknown']) keys.add(`rr.steady.${word}`);
  for (const level of LOAD_LEVELS) keys.add(`rr.load${level}`);
  for (const reason of ['unsupported', 'hidden', 'wasHidden', 'warming', 'tooFew']) keys.add(`rr.invalid.${reason}`);
  for (const level of ['coarse', 'limited', 'fine', 'unknown']) keys.add(`rr.clock.${level}`);
  assert.ok(keys.size > 40, `trop peu de clés relevées : ${keys.size}`);
  for (const key of keys) {
    assert.ok(EN[key], `clé absente du catalogue anglais : ${key}`);
    assert.ok(FR[key], `clé absente du catalogue français : ${key}`);
  }
});

test('le piège des événements coalescés est énoncé d’emblée, dans les deux langues', () => {
  // Le cahier des charges en fait une exigence : sans `getCoalescedEvents()`, on mesure
  // l'écran et on conclut faussement que la souris est bridée.
  assert.match(FR['rr.trap'], /getCoalescedEvents/);
  assert.match(EN['rr.trap'], /getCoalescedEvents/);
  assert.match(FR['rr.trap'], /regroupe/i);
  assert.match(EN['rr.trap'], /group/i);
  const source = read('public/js/tools/refresh-rate.js');
  assert.match(source, /getCoalescedEvents/, 'les événements coalescés ne sont pas lus');
  assert.match(source, /pointerrawupdate/, 'pointerrawupdate n’est pas écouté');
  // Les deux chiffres sont montrés côte à côte, pas l'un à la place de l'autre.
  assert.ok(FR['rr.mouseRate'] && FR['rr.deliveryRate']);
  assert.ok(EN['rr.mouseRate'] && EN['rr.deliveryRate']);
});

test('l’onglet en arrière-plan est traité dans l’outil, pas seulement dans la bibliothèque', () => {
  const source = read('public/js/tools/refresh-rate.js');
  assert.match(source, /visibilitychange/, 'le passage en arrière-plan n’est pas détecté');
  assert.match(source, /visibilityState === 'hidden'/, 'l’état caché n’est pas lu');
  assert.match(source, /wasHidden = true/, 'la fenêtre à cheval sur la pause n’est pas invalidée');
  for (const catalogue of [FR, EN]) {
    assert.ok(catalogue['rr.invalid.hidden'].length > 40, 'le refus n’explique rien');
  }
  assert.match(FR['rr.invalid.hidden'], /0 Hz/);
  assert.match(EN['rr.invalid.hidden'], /0 Hz/);
});

test('rien n’est enregistré hors des réglages, et rien ne sort de l’onglet', () => {
  const source = read('public/js/tools/refresh-rate.js');
  // Le seul stockage est celui des réglages, par `store()` comme partout.
  assert.doesNotMatch(source, /localStorage/, 'le stockage est touché directement');
  assert.doesNotMatch(source, /sessionStorage|indexedDB/i, 'aucun autre stockage non plus');
  assert.doesNotMatch(source, /fetch\(|XMLHttpRequest|WebSocket|sendBeacon/, 'un appel réseau s’est glissé dans l’outil');
  assert.doesNotMatch(source, /toDataURL|toBlob/, 'aucune image de la mesure n’est extraite');
  assert.match(source, /store\('tool\.refresh-rate'/);
});

test('l’outil se démonte proprement : boucle arrêtée, écouteurs retirés', () => {
  const source = read('public/js/tools/refresh-rate.js');
  assert.match(source, /sak:unmount/, 'aucun nettoyage au démontage');
  assert.match(source, /cancelAnimationFrame\(raf\)/, 'la boucle de rendu continue après la sortie');
  assert.match(source, /removeEventListener\('visibilitychange'/, 'l’écouteur de visibilité survit à l’outil');
  assert.match(source, /removeEventListener\('pointermove'/, 'l’écouteur de pointeur survit à l’outil');
  assert.match(source, /removeEventListener\('keydown'/, 'l’écouteur de clavier survit à l’outil');
});

test('la zone du clavier ne prend que les touches nues', () => {
  // Une zone qui avalerait Ctrl+F, ⌘R ou les ⌥1–0 de l'application prendrait
  // tout le navigateur en otage pour une mesure ; Tab reste libre pour que le
  // focus puisse toujours ressortir.
  const source = read('public/js/tools/refresh-rate.js');
  const guard = /const measurable = \(ev\) => ([^;]+);/.exec(source);
  assert.ok(guard, 'aucune garde sur les touches interceptées');
  for (const modifier of ['ctrlKey', 'metaKey', 'altKey']) {
    assert.match(guard[1], new RegExp(`!ev\\.${modifier}`), `${modifier} n’est pas laissé passer`);
  }
  assert.match(guard[1], /ev\.key !== 'Tab'/, 'Tab est intercepté : le focus ne peut plus sortir');
  // Et la garde décide des deux sens, pas seulement de l'appui.
  assert.equal((source.match(/if \(!measurable\(ev\)\) return;/g) || []).length, 2);
});

test('la zone de mesure reprend les gestes au navigateur', () => {
  // Sans cela, un balayage au doigt fait défiler la page au lieu d'émettre
  // les rapports qu'on est précisément en train de compter.
  const css = read('public/css/app.css');
  const block = /\.rr-pad, \.rr-key \{[^}]*\}/.exec(css);
  assert.ok(block, 'la zone de mesure n’a pas de style');
  assert.match(block[0], /touch-action:\s*none/, 'les gestes du navigateur ne sont pas neutralisés');
  assert.match(block[0], /overscroll-behavior:\s*contain/, 'le tirage vers le bas rechargerait la page');
  assert.match(css, /\.rr-hist\b/);
  assert.match(css, /\.rr-value\b/);
  // Aucune couleur en dur : le thème clair et le thème sombre sont servis par
  // les mêmes variables que le reste de l'application.
  const ours = css.slice(css.indexOf('.rr-hero'));
  assert.doesNotMatch(ours, /#[0-9a-f]{3,8}\b/i, 'une couleur en dur dans le style de l’outil');
});
