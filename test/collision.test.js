/* Probabilité de collision : le paradoxe des anniversaires appliqué aux
   identifiants du couteau suisse.

   L'essentiel de ces tests porte sur l'arithmétique. Une implémentation
   paresseuse répond `0` dès que la probabilité descend sous 1e−16, et
   `Infinity` ou `NaN` dès que l'espace dépasse 2^1024 : c'est précisément le
   régime intéressant, donc c'est celui qu'on vérifie. */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  spaceLog, logToBits, collisionProbability, drawsForProbability,
  PRESETS, MAX_BITS, MAX_DRAWS,
} from '../public/js/lib/collision.js';

const close = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} ≠ ${b}`);
const relClose = (a, b, rel = 1e-3) => assert.ok(Math.abs(a - b) <= rel * Math.abs(b), `${a} ≠ ${b}`);

test('spaceLog — un espace se donne en bits ou en nombre de valeurs', () => {
  close(spaceLog({ bits: 8 }), 8 * Math.LN2);
  close(spaceLog({ count: 256 }), Math.log(256));
  close(logToBits(spaceLog({ bits: 128 })), 128, 1e-9);

  assert.equal(spaceLog({ bits: 0 }), null);
  assert.equal(spaceLog({ bits: -1 }), null);
  assert.equal(spaceLog({ bits: MAX_BITS + 1 }), null);
  assert.equal(spaceLog({ count: 1 }), null, 'un espace d’une valeur n’est pas un espace');
  assert.equal(spaceLog({}), null);
  assert.equal(spaceLog({ bits: Number.NaN }), null);
});

test('anniversaires — la démonstration classique, au chiffre près', () => {
  const logN = spaceLog({ count: 365 });
  close(collisionProbability({ logN, draws: 23 }).p, 0.5072972343, 1e-9);
  close(collisionProbability({ logN, draws: 50 }).p, 0.9703735796, 1e-9);
  close(collisionProbability({ logN, draws: 1 }).p, 0);
  close(collisionProbability({ logN, draws: 2 }).p, 1 / 365, 1e-12);

  // Principe des tiroirs : plus de tirages que de valeurs, c'est certain.
  const sure = collisionProbability({ logN, draws: 366 });
  assert.equal(sure.p, 1);
  assert.equal(sure.certain, true);
});

test('grands espaces — une implémentation paresseuse répondrait zéro', () => {
  const logN = spaceLog({ bits: 128 });

  // n = 2, espace de 2^128 : la probabilité est 2^−128 ≈ 2,9e−39. Une écriture
  // en `1 − Π(1 − k/N)` rendrait exactement 0.
  const two = collisionProbability({ logN, draws: 2 });
  assert.ok(two.p > 0, 'la probabilité ne doit pas s’effondrer à zéro');
  relClose(two.p, Math.pow(2, -128), 1e-6);

  // Un milliard d'UUID v4 : de l'ordre de 1e−19, et toujours pas zéro.
  const uuid = collisionProbability({ logN: spaceLog({ bits: 122 }), draws: 1e9 });
  assert.ok(uuid.p > 0 && uuid.p < 1e-15, `probabilité inattendue : ${uuid.p}`);
  relClose(uuid.p, 1e18 / (2 * Math.pow(2, 122)), 1e-3);
});

test('espaces démesurés — 2^4096 ne déborde pas, parce qu’on reste en logarithmes', () => {
  const logN = spaceLog({ bits: 4096 });
  const r = collisionProbability({ logN, draws: 1000000 });
  assert.ok(r.ok);
  assert.ok(Number.isFinite(r.lnQ), 'le logarithme reste fini là où N ne l’est plus');
  assert.ok(r.p >= 0 && r.p < 1e-300, `probabilité inattendue : ${r.p}`);
});

test('petits tirages, très petites probabilités : rien n’est arrondi à zéro', () => {
  // 2^100, deux tirages : 7,9e−31, très en dessous de ce qu’une soustraction
  // naïve saurait représenter.
  const r = collisionProbability({ logN: spaceLog({ bits: 100 }), draws: 2 });
  relClose(r.p, Math.pow(2, -100), 1e-6);
  assert.ok(r.p > 1e-31 && r.p < 1e-29, `probabilité inattendue : ${r.p}`);
});

test('la somme exacte et le développement asymptotique se rejoignent', () => {
  const logN = spaceLog({ bits: 64 });
  const exact = collisionProbability({ logN, draws: 200000 });
  const asymptotic = collisionProbability({ logN, draws: 200001 });
  assert.equal(exact.method, 'exact');
  assert.equal(asymptotic.method, 'asymptotic');
  relClose(asymptotic.p, exact.p, 1e-4);
});

test('collisionProbability — refus nommés et bornes de saisie', () => {
  assert.equal(collisionProbability({ logN: 0, draws: 10 }).reason, 'space');
  assert.equal(collisionProbability({ logN: Number.NaN, draws: 10 }).reason, 'space');
  assert.equal(collisionProbability({ logN: 10, draws: 0 }).reason, 'draws');
  assert.equal(collisionProbability({ logN: 10, draws: 2.5 }).reason, 'draws');
  assert.equal(collisionProbability({ logN: 10, draws: MAX_DRAWS * 10 }).reason, 'draws');
  assert.equal(collisionProbability({ logN: 10, draws: Number.NaN }).reason, 'draws');
});

test('la question inverse : combien d’éléments avant telle probabilité', () => {
  // Le classique : 50 % de collision sur 365 jours, c'est 23 personnes.
  const birthday = drawsForProbability({ logN: spaceLog({ count: 365 }), p: 0.5 });
  assert.equal(birthday.rounded, 23);

  // Un identifiant court de 8 caractères alphanumériques, et une collision sur
  // un million : quelques dizaines de milliers d'identifiants suffisent.
  const short = drawsForProbability({ logN: spaceLog({ count: Math.pow(62, 8) }), p: 1e-6 });
  assert.ok(short.draws > 1e4 && short.draws < 1e6, `n inattendu : ${short.draws}`);

  // Aller-retour : la probabilité du n rendu doit retomber sur la cible.
  const logN = spaceLog({ bits: 64 });
  for (const p of [1e-12, 1e-6, 0.01, 0.5, 0.9]) {
    const n = drawsForProbability({ logN, p });
    const back = collisionProbability({ logN, draws: Math.round(n.draws) });
    relClose(back.p, p, 1e-3);
  }
});

test('la question inverse — précision jusqu’à 1e−30, et refus au-delà du domaine', () => {
  const logN = spaceLog({ bits: 128 });
  const n = drawsForProbability({ logN, p: 1e-30 });
  assert.ok(Number.isFinite(n.draws) && n.draws > 1, `n inattendu : ${n.draws}`);
  relClose(n.draws, 0.5 + Math.sqrt(0.25 + 2 * Math.pow(2, 128) * 1e-30), 1e-9);

  assert.equal(drawsForProbability({ logN, p: 0 }).reason, 'probability');
  assert.equal(drawsForProbability({ logN, p: 1 }).reason, 'probability');
  assert.equal(drawsForProbability({ logN, p: -0.5 }).reason, 'probability');
  assert.equal(drawsForProbability({ logN: 0, p: 0.5 }).reason, 'space');
});

test('les préréglages nomment des espaces réels et calculables', () => {
  assert.ok(PRESETS.length >= 6);
  for (const preset of PRESETS) {
    const logN = spaceLog(preset);
    assert.ok(Number.isFinite(logN) && logN > 0, `préréglage inutilisable : ${preset.id}`);
    assert.ok(collisionProbability({ logN, draws: 1000 }).ok);
  }
  assert.ok(PRESETS.some((p) => p.id === 'uuid4' && p.bits === 122));
});
