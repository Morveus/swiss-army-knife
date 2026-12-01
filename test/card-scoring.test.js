/* Les barèmes de tarot et de belote.

   Les donnes ci-dessous sont réelles et leur résultat connu. Deux cas
   litigieux sont testés nommément, parce que ce sont ceux qui font discuter
   une table : le petit au bout réalisé par un camp qui chute, et la poignée
   annoncée par un défenseur quand c'est l'attaque qui gagne. */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  scoreTarot, scoreBelote, CONTRACTS, THRESHOLDS, HANDFULS,
  TAROT_TOTAL, BELOTE_CARDS, BELOTE_TOTAL, DIX_DE_DER, BELOTE_PAIR, CAPOT,
} from '../public/js/lib/cardscore.js';
import { TOOLS } from '../public/js/registry.js';
import { EN } from '../public/js/i18n/en.js';
import { FR } from '../public/js/i18n/fr.js';
import { setLang } from '../public/js/i18n.js';

setLang('fr');

/* --------------------------------- Tarot ---------------------------------- */

test('tarot — les seuils par nombre de bouts', () => {
  assert.deepEqual(THRESHOLDS, [56, 51, 41, 36]);
  assert.deepEqual(CONTRACTS.map((c) => c.mult), [1, 2, 4, 6]);
  for (let bouts = 0; bouts <= 3; bouts++) {
    const r = scoreTarot({ contract: 'prise', points: THRESHOLDS[bouts], bouts });
    assert.equal(r.gap, 0);
    assert.equal(r.made, true, `${bouts} bouts : pile au seuil, le contrat passe`);
    assert.equal(r.attack, 25, 'le score de la donne est ce que paie un défenseur');
    assert.equal(r.seats.taker, 25 * 3, 'à 4 joueurs, trois défenseurs paient 25 chacun');
  }
});

test('tarot — une garde réussie de 7 points', () => {
  // Garde (×2), 2 bouts → seuil 41, 48 points réalisés : écart +7.
  const r = scoreTarot({ contract: 'garde', points: 48, bouts: 2 });
  assert.equal(r.threshold, 41);
  assert.equal(r.gap, 7);
  assert.equal(r.made, true);
  // (25 + 7) × 2 = 64 pour chaque défenseur.
  assert.equal(r.seats.defender, -64);
  assert.equal(r.seats.taker, 192);
  assert.equal(r.attack, 64, 'le score de la donne est celui d’un défenseur');
});

test('tarot — une prise chutée', () => {
  // Prise (×1), 1 bout → seuil 51, 40 réalisés : écart −11.
  const r = scoreTarot({ contract: 'prise', points: 40, bouts: 1 });
  assert.equal(r.made, false);
  assert.equal(r.gap, -11);
  assert.equal(r.seats.defender, 36, 'chaque défenseur encaisse 25 + 11');
  assert.equal(r.seats.taker, -108);
});

test('tarot — les demi-points sont des points', () => {
  const r = scoreTarot({ contract: 'garde', points: 41.5, bouts: 2 });
  assert.equal(r.gap, 0.5);
  assert.equal(r.made, true);
  assert.equal(r.seats.taker, (25 + 0.5) * 2 * 3);
  // Un point qui n'est ni entier ni demi est une faute de frappe : arrondi au demi.
  assert.equal(scoreTarot({ contract: 'garde', points: 41.3, bouts: 2 }).points, 41.5);
  assert.throws(() => scoreTarot({ points: -1 }), /0 à 91/);
  assert.throws(() => scoreTarot({ points: TAROT_TOTAL + 1 }), /0 à 91/);
});

test('tarot — le petit au bout suit celui qui l’a fait, pas le vainqueur', () => {
  const base = { contract: 'garde', points: 48, bouts: 2 };
  const plain = scoreTarot(base).attack;

  // Attaque gagnante qui fait le petit au bout : +10 × 2 par défenseur.
  const forAttack = scoreTarot({ ...base, petitAuBout: 'attack' });
  assert.equal(forAttack.attack, plain + 10 * 2);

  // Défense qui le fait alors que l'attaque gagne : autant en moins.
  const forDefence = scoreTarot({ ...base, petitAuBout: 'defence' });
  assert.equal(forDefence.attack, plain - 10 * 2);
});

test('tarot — cas litigieux : petit au bout du camp qui chute', () => {
  /* L'attaque chute de 11 mais a réalisé le petit au bout : ses dix points
     multipliés viennent en déduction de ce qu'elle perd, ils ne s'ajoutent
     pas à sa chute. */
  const down = scoreTarot({ contract: 'garde', points: 30, bouts: 2 });   // écart −11
  assert.equal(down.seats.defender, (25 + 11) * 2);

  const withPetit = scoreTarot({ contract: 'garde', points: 30, bouts: 2, petitAuBout: 'attack' });
  assert.equal(withPetit.made, false);
  assert.equal(withPetit.seats.defender, (25 + 11 - 10) * 2, 'le petit au bout allège la chute');
  assert.ok(Math.abs(withPetit.attack) < Math.abs(down.attack));

  // Et une défense qui fait le petit au bout tout en gagnant l'alourdit.
  const defencePetit = scoreTarot({ contract: 'garde', points: 30, bouts: 2, petitAuBout: 'defence' });
  assert.equal(defencePetit.seats.defender, (25 + 11 + 10) * 2);
});

test('tarot — cas litigieux : poignée annoncée par un défenseur', () => {
  /* La poignée revient au camp qui gagne la donne, quel que soit celui qui
     l'a annoncée — c'est la règle qui surprend le plus une table. */
  const madeWithHandful = scoreTarot({ contract: 'garde', points: 48, bouts: 2, handful: 'single' });
  const madePlain = scoreTarot({ contract: 'garde', points: 48, bouts: 2 });
  assert.equal(madeWithHandful.seats.defender, madePlain.seats.defender - 20,
    'attaque gagnante : la poignée lui profite, d’où qu’elle vienne');

  const downWithHandful = scoreTarot({ contract: 'garde', points: 30, bouts: 2, handful: 'single' });
  const downPlain = scoreTarot({ contract: 'garde', points: 30, bouts: 2 });
  assert.equal(downWithHandful.seats.defender, downPlain.seats.defender + 20,
    'attaque chutée : la poignée profite à la défense');

  // Et elle n'est jamais multipliée par le contrat.
  const cheap = scoreTarot({ contract: 'prise', points: 52, bouts: 1, handful: 'triple' });
  const dear = scoreTarot({ contract: 'gardeContre', points: 52, bouts: 1, handful: 'triple' });
  assert.equal(cheap.handful, HANDFULS.triple);
  assert.equal(dear.handful, HANDFULS.triple);
  assert.equal(dear.attack - HANDFULS.triple, (25 + 1) * 6);
});

test('tarot — le chelem s’ajoute après le signe', () => {
  const base = { contract: 'garde', points: 48, bouts: 2 };
  assert.equal(scoreTarot({ ...base, slam: 'announcedMade' }).attack, scoreTarot(base).attack + 400);
  assert.equal(scoreTarot({ ...base, slam: 'silentMade' }).attack, scoreTarot(base).attack + 200);
  const failed = scoreTarot({ contract: 'garde', points: 30, bouts: 2, slam: 'announcedFailed' });
  assert.equal(failed.slam, -200);
  assert.ok(failed.attack < 0);
});

test('tarot — la donne se solde toujours à zéro, à trois, quatre et cinq', () => {
  for (const seats of [3, 4, 5]) {
    const r = scoreTarot({ contract: 'garde', points: 48, bouts: 2, players: seats });
    const total = r.seats.taker + r.seats.defender * r.defenders;
    assert.equal(total, 0, `la donne à ${seats} ne se solde pas à zéro`);
    assert.equal(r.defenders, seats - 1);
  }
  // À cinq avec un appelé : deux parts au preneur, une à l'appelé, trois payeurs.
  const called = scoreTarot({ contract: 'garde', points: 48, bouts: 2, players: 5, withPartner: true });
  assert.equal(called.defenders, 3);
  assert.equal(called.seats.taker, called.seats.partner * 2);
  assert.equal(called.seats.taker + called.seats.partner + called.seats.defender * 3, 0);
});

test('tarot — la formule est rendue, valeurs substituées', () => {
  const r = scoreTarot({ contract: 'garde', points: 48, bouts: 2, handful: 'single', petitAuBout: 'attack' });
  const keys = r.steps.map((s) => s.key);
  assert.ok(keys.includes('cs.step.threshold'));
  assert.ok(keys.includes('cs.step.gap'));
  assert.ok(keys.includes('cs.step.mult'));
  assert.ok(keys.includes('cs.step.handful'));
  for (const step of r.steps) {
    assert.ok(typeof step.expr === 'string' && step.expr.length > 0, 'chaque ligne porte son écriture');
    assert.ok(Number.isFinite(step.value));
    assert.ok(FR[step.key] && EN[step.key], `${step.key} manque dans un catalogue`);
  }
});

/* --------------------------------- Belote --------------------------------- */

test('belote simple — chaque camp garde ce qu’il a pris', () => {
  const r = scoreBelote({ mode: 'classic', takerPoints: 90, lastTrick: 'taker' });
  assert.equal(r.made, true);
  assert.equal(r.taker, 100, '90 de plis + 10 de der');
  assert.equal(r.defence, 62);
  assert.equal(r.taker + r.defence, BELOTE_TOTAL);
});

test('belote simple — dedans : la défense prend tout', () => {
  const r = scoreBelote({ mode: 'classic', takerPoints: 60, lastTrick: 'defence' });
  assert.equal(r.made, false);
  assert.equal(r.taker, 0);
  assert.equal(r.defence, BELOTE_TOTAL, 'la défense marque les 162 points');
});

test('belote simple — le litige à 81 partout met les points de côté', () => {
  const r = scoreBelote({ mode: 'classic', takerPoints: 71, lastTrick: 'taker' });
  assert.equal(r.takerTotal, 81);
  assert.equal(r.defenceTotal, 81);
  assert.equal(r.litige, true);
  assert.equal(r.taker, 0);
  assert.equal(r.held, 81, 'les points du preneur attendent la donne suivante');
  assert.equal(r.defence, 81);
});

test('belote — la belote reste à celui qui la tient, même dedans', () => {
  const r = scoreBelote({ mode: 'classic', takerPoints: 40, lastTrick: 'defence', beloteSide: 'taker' });
  assert.equal(r.made, false);
  assert.equal(r.taker, BELOTE_PAIR, 'vingt points de belote restent au preneur');
  const defence = scoreBelote({ mode: 'classic', takerPoints: 120, lastTrick: 'taker', beloteSide: 'defence' });
  assert.equal(defence.defence, BELOTE_CARDS - 120 + BELOTE_PAIR);
});

test('belote — le capot rafle tout', () => {
  const r = scoreBelote({ mode: 'classic', takerPoints: 152, lastTrick: 'taker', capot: true });
  assert.equal(r.takerTotal, CAPOT);
  assert.equal(r.defence, 0);
  assert.equal(r.made, true);
});

test('belote — le dix de der va bien au camp qui prend le dernier pli', () => {
  const forTaker = scoreBelote({ mode: 'classic', takerPoints: 82, lastTrick: 'taker' });
  const forDefence = scoreBelote({ mode: 'classic', takerPoints: 82, lastTrick: 'defence' });
  assert.equal(forTaker.takerTotal - forDefence.takerTotal, DIX_DE_DER);
  assert.equal(forDefence.defenceTotal - forTaker.defenceTotal, DIX_DE_DER);
});

test('coinche — contrat rempli, contrat dedans, et la coinche', () => {
  const made = scoreBelote({ mode: 'coinche', takerPoints: 100, lastTrick: 'taker', bid: 100 });
  assert.equal(made.takerTotal, 110);
  assert.equal(made.made, true);
  assert.equal(made.taker, 100 + 110, 'contrat plus points réalisés');

  const down = scoreBelote({ mode: 'coinche', takerPoints: 70, lastTrick: 'taker', bid: 110 });
  assert.equal(down.made, false);
  assert.equal(down.taker, 0);
  assert.equal(down.defence, BELOTE_TOTAL + 110);

  const coinched = scoreBelote({ mode: 'coinche', takerPoints: 70, lastTrick: 'taker', bid: 110, coinche: 'coinche' });
  assert.equal(coinched.defence, (BELOTE_TOTAL + 110) * 2);
  const sur = scoreBelote({ mode: 'coinche', takerPoints: 70, lastTrick: 'taker', bid: 110, coinche: 'surcoinche' });
  assert.equal(sur.defence, (BELOTE_TOTAL + 110) * 4);
});

test('coinche — les annonces comptent dans le contrat à atteindre', () => {
  const without = scoreBelote({ mode: 'coinche', takerPoints: 80, lastTrick: 'taker', bid: 110 });
  assert.equal(without.made, false, '90 ne suffit pas pour un contrat à 110');
  const withAnnounce = scoreBelote({ mode: 'coinche', takerPoints: 80, lastTrick: 'taker', bid: 110, announcements: 20 });
  assert.equal(withAnnounce.takerTotal, 110);
  assert.equal(withAnnounce.made, true, 'les annonces montent le total du preneur');
});

test('belote — les points de plis hors bornes sont refusés', () => {
  assert.throws(() => scoreBelote({ takerPoints: -1 }), /0 à 152/);
  assert.throws(() => scoreBelote({ takerPoints: BELOTE_CARDS + 1 }), /0 à 152/);
  assert.throws(() => scoreBelote({ takerPoints: 'beaucoup' }), /0 à 152/);
});

test('registre et catalogues — l’outil est déclaré des deux côtés', () => {
  const tool = TOOLS.find((x) => x.id === 'card-scoring');
  assert.ok(tool);
  assert.equal(tool.category, 'boardgames');
  for (const suffix of ['name', 'desc', 'keywords']) {
    assert.ok(EN[`tool.card-scoring.${suffix}`]);
    assert.ok(FR[`tool.card-scoring.${suffix}`]);
  }
});
