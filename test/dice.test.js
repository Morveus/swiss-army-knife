/* La notation de dés complète.

   Les tests s'appuient sur une source d'aléa injectée : c'est ce qui permet de
   vérifier *quels* dés sont gardés et *dans quel ordre* les relances tombent,
   plutôt qu'une propriété statistique qui ne dirait rien de la sélection. */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  parseExpr, exprLabel, rollExpr, rollAll, distribution, isSuccess, TRAY,
  MAX_EXPLODE_PER_DIE, MAX_EXPLODE_TOTAL, MAX_REPEAT, MAX_EXPR,
} from '../public/js/lib/dice.js';
import { seededRand } from '../public/js/lib/prng.js';
import { setLang } from '../public/js/i18n.js';

setLang('fr');

/** Une source qui rend exactement la suite donnée, puis recommence. */
const scripted = (values) => {
  let i = 0;
  return (n) => {
    const v = values[i++ % values.length];
    return ((v % n) + n) % n;
  };
};

/** Les dés attendus : la source rend `value - 1` pour un dé qui fait `value`. */
const faces = (...values) => scripted(values.map((v) => v - 1));

test('parseExpr — les formes usuelles, et leur écriture canonique', () => {
  assert.equal(exprLabel(parseExpr('2d6')), '2d6');
  assert.equal(exprLabel(parseExpr('d20')), '1d20');
  assert.equal(exprLabel(parseExpr('4d6+2')), '4d6+2');
  assert.equal(exprLabel(parseExpr('3 d 10 - 2')), '3d10-2');
  assert.equal(exprLabel(parseExpr('d%')), '1d100');
  assert.equal(exprLabel(parseExpr('4d6kh3')), '4d6kh3');
  assert.equal(exprLabel(parseExpr('2d20kh1')), '2d20kh1');
  assert.equal(exprLabel(parseExpr('2d20kl')), '2d20kl1', 'un kh/kl nu vaut 1');
  assert.equal(exprLabel(parseExpr('4d6dl1')), '4d6dl1');
  assert.equal(exprLabel(parseExpr('d6!')), '1d6!');
  assert.equal(exprLabel(parseExpr('10d10>7')), '10d10>7');
  assert.equal(exprLabel(parseExpr('6d10>=8')), '6d10>=8');
  assert.equal(exprLabel(parseExpr('3x 4d6kh3')), '3x4d6kh3');
  assert.equal(exprLabel(parseExpr('D20')), '1d20', 'la casse est indifférente');
  /* Le « ! » s'écrit des deux côtés de la sélection dans la nature ; les deux
     formes se lisent, et se réécrivent de la même façon. */
  assert.equal(exprLabel(parseExpr('2d6!kh1')), exprLabel(parseExpr('2d6kh1!')));
  assert.equal(exprLabel(parseExpr('2d6!kh1')), '2d6kh1!');
});

test('parseExpr — les expressions invalides sont refusées proprement', () => {
  for (const bad of ['', '   ', 'bonjour', '2d', 'd', '2x', 'd6kx2', '2d6++1', '2d6>', 'd6 d6']) {
    assert.throws(() => parseExpr(bad), /dés|dice|Expression|expression/i, `« ${bad} » aurait dû être refusé`);
  }
  assert.throws(() => parseExpr(null), /./);
  assert.throws(() => parseExpr('d'.repeat(MAX_EXPR + 10)), /./);
  // Les bornes du dé lui-même.
  assert.throws(() => parseExpr('d1'), /deux faces/);
  assert.throws(() => parseExpr('5000d6'), /Trop de dés/);
  assert.throws(() => parseExpr('d99999999'), /./);
  assert.throws(() => parseExpr(`${MAX_REPEAT + 1}x d6`), /Trop de jets/);
});

test('parseExpr — garder ou retirer plus de dés qu’il n’en est lancé', () => {
  assert.throws(() => parseExpr('4d6kh5'), /garder plus de dés/);
  assert.throws(() => parseExpr('3d6dl3'), /n’en laisse aucun/);
  assert.throws(() => parseExpr('4d6kh0'), /au moins un dé/);
  // 4d6dl2 laisse deux dés : c'est licite.
  assert.equal(exprLabel(parseExpr('4d6dl2')), '4d6dl2');
});

test('parseExpr — un seuil de succès inatteignable est dit, sauf si le dé explose', () => {
  assert.throws(() => parseExpr('2d20>20'), /jamais être atteint/);
  assert.throws(() => parseExpr('2d6<1'), /jamais être atteint/);
  // Un dé explosif peut dépasser son maximum : le refus ne s'applique plus.
  assert.equal(exprLabel(parseExpr('2d6!>6')), '2d6!>6');
});

test('rollExpr — kh, kl, dh, dl gardent bien les bons dés', () => {
  const kh3 = rollExpr(parseExpr('4d6kh3'), faces(3, 6, 1, 5));
  assert.deepEqual(kh3.dice.map((d) => d.value), [3, 6, 1, 5]);
  assert.deepEqual(kh3.dice.map((d) => d.kept), [true, true, false, true]);
  assert.equal(kh3.total, 14);

  const kl1 = rollExpr(parseExpr('4d6kl1'), faces(3, 6, 1, 5));
  assert.deepEqual(kl1.kept, [1]);
  assert.equal(kl1.total, 1);

  const dh1 = rollExpr(parseExpr('4d6dh1'), faces(3, 6, 1, 5));
  assert.deepEqual(dh1.kept, [3, 1, 5], 'dh1 retire le plus haut');
  assert.equal(dh1.total, 9);

  const dl1 = rollExpr(parseExpr('4d6dl1'), faces(3, 6, 1, 5));
  assert.deepEqual(dl1.kept, [3, 6, 5], 'dl1 retire le plus bas');
  assert.equal(dl1.total, 14);
});

test('rollExpr — avantage et désavantage', () => {
  assert.equal(rollExpr(parseExpr('2d20kh1'), faces(4, 17)).total, 17);
  assert.equal(rollExpr(parseExpr('2d20kl1'), faces(4, 17)).total, 4);
  // Le modificateur s'ajoute après la sélection, une seule fois.
  assert.equal(rollExpr(parseExpr('2d20kh1+3'), faces(4, 17)).total, 20);
});

test('rollExpr — l’ordre est bien lancer, puis garder, puis additionner', () => {
  /* Si la sélection se faisait avant les relances explosives, un 6 relancé en
     4 (donc 10) serait jugé sur son 6. Le test le distingue : le dé explosif
     vaut 10 et doit être gardé devant le 8. */
  const roll = rollExpr(parseExpr('2d6!kh1'), faces(6, 4, 5));
  assert.deepEqual(roll.dice.map((d) => d.value), [10, 5]);
  assert.equal(roll.total, 10);
});

test('rollExpr — les dés explosifs cumulent, et restent bornés', () => {
  const once = rollExpr(parseExpr('d6!'), faces(6, 6, 2));
  assert.deepEqual(once.dice[0].rolls, [6, 6, 2]);
  assert.equal(once.dice[0].value, 14);
  assert.ok(once.dice[0].exploded);

  // Un dé qui ferait toujours son maximum ne fige pas l'onglet.
  const forever = rollExpr(parseExpr('d6!'), () => 5);
  assert.equal(forever.dice[0].rolls.length, MAX_EXPLODE_PER_DIE);
  assert.ok(forever.dice[0].rolls.length <= MAX_EXPLODE_PER_DIE);

  // Et l'expression entière porte sa propre borne, signalée à l'appelant.
  const many = rollExpr(parseExpr('100d6!'), () => 5);
  assert.ok(many.explodeCapped, 'la borne globale doit être annoncée');
  const added = many.dice.reduce((a, d) => a + d.rolls.length - 1, 0);
  assert.ok(added <= MAX_EXPLODE_TOTAL, `${added} relances au delà de la borne`);
});

test('rollExpr — les succès sont comptés, jamais additionnés', () => {
  const roll = rollExpr(parseExpr('5d10>7'), faces(8, 7, 10, 2, 9));
  assert.equal(roll.successes, 3);
  assert.equal(roll.total, 3, 'le total d’un jet à succès est le nombre de succès');
  assert.equal(roll.modifier, 0, 'un modificateur plat n’a pas de sens sur des succès');

  assert.equal(rollExpr(parseExpr('5d10>=7'), faces(8, 7, 10, 2, 9)).successes, 4);
  assert.equal(rollExpr(parseExpr('5d10<3'), faces(8, 7, 10, 2, 9)).successes, 1);
  assert.equal(rollExpr(parseExpr('5d10<=2'), faces(8, 7, 10, 2, 9)).successes, 1);

  // Les succès se comptent parmi les dés gardés, pas parmi tous.
  assert.equal(rollExpr(parseExpr('4d10kh2>5'), faces(9, 8, 2, 1)).successes, 2);
});

test('isSuccess — les quatre comparaisons', () => {
  assert.equal(isSuccess(8, { op: '>', value: 7 }), true);
  assert.equal(isSuccess(7, { op: '>', value: 7 }), false);
  assert.equal(isSuccess(7, { op: '>=', value: 7 }), true);
  assert.equal(isSuccess(2, { op: '<', value: 3 }), true);
  assert.equal(isSuccess(3, { op: '<=', value: 3 }), true);
  assert.equal(isSuccess(3, null), false);
});

test('rollAll — plusieurs jets d’un coup, chacun complet', () => {
  const rolls = rollAll(parseExpr('3x 2d6'), faces(1, 2, 3, 4, 5, 6));
  assert.equal(rolls.length, 3);
  assert.deepEqual(rolls.map((r) => r.total), [3, 7, 11]);
  assert.equal(rollAll(parseExpr('2d6')).length, 1);
});

test('distribution — 4d6kh3 penche bien vers le haut', () => {
  const dist = distribution(parseExpr('4d6kh3'), { samples: 40000 }, seededRand('distribution'));
  assert.equal(dist.min >= 3, true);
  assert.equal(dist.max <= 18, true);
  // L'espérance connue de 4d6 garder les 3 plus hauts vaut ≈ 12,24.
  assert.ok(Math.abs(dist.mean - 12.24) < 0.15, `moyenne inattendue : ${dist.mean}`);
  const share = (v) => (dist.bars.find((b) => b.value === v)?.share ?? 0);
  assert.ok(share(12) > share(3) * 10, 'le milieu doit sortir bien plus souvent que le minimum');
  assert.ok(share(11) > share(18) * 5);
  assert.equal(dist.bars.reduce((a, b) => a + b.count, 0), dist.samples);
  // Le nombre d'échantillons rendu est celui réellement tiré, jamais celui demandé.
  const wide = distribution(parseExpr('1000d6'), { samples: 100000 });
  assert.ok(wide.samples < 100000, 'une expression large doit réduire l’échantillonnage');
});

test('le plateau tactile propose les dés usuels, dans l’ordre attendu', () => {
  assert.deepEqual(TRAY, [4, 6, 8, 10, 100, 12, 20]);
  for (const f of TRAY) assert.equal(parseExpr(`d${f}`).faces, f);
});
