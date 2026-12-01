/* Les rôles secrets.

   Deux choses sont vérifiées ici que le reste du dépôt ne vérifie pas : la
   cohérence d'une composition est *dite* plutôt que corrigée en silence, et
   la distribution ne passe par aucune source d'aléa à graine — un rôle secret
   tiré d'une graine n'est plus un rôle secret. */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  GAMES, CAMPS, gameById, presetFor, checkComposition, deal, campTally,
  MIN_PLAYERS, MAX_PLAYERS,
} from '../public/js/lib/roles.js';
import { TOOLS } from '../public/js/registry.js';
import { EN } from '../public/js/i18n/en.js';
import { FR } from '../public/js/i18n/fr.js';
import { setLang } from '../public/js/i18n.js';

setLang('fr');

/** Une source scriptée, pour vérifier une distribution exacte. */
const scripted = (values) => {
  let i = 0;
  return (n) => values[i++ % values.length] % n;
};

test('les jeux et leurs rôles sont des données lisibles', () => {
  assert.deepEqual(GAMES.map((g) => g.id), ['werewolf', 'mafia', 'avalon', 'undercover']);
  for (const game of GAMES) {
    assert.equal(game.roles.filter((r) => r.fill).length, 1, `${game.id} doit avoir un rôle de remplissage`);
    for (const role of game.roles) {
      assert.ok(CAMPS.includes(role.camp), `${game.id}/${role.id} : camp inconnu`);
      assert.ok(FR[`sr.role.${game.id}.${role.id}`], `sr.role.${game.id}.${role.id} manque en français`);
      assert.ok(EN[`sr.role.${game.id}.${role.id}`], `sr.role.${game.id}.${role.id} manque en anglais`);
    }
    for (const id of Object.keys(game.preset)) {
      assert.ok(game.roles.some((r) => r.id === id), `${game.id} : préréglage sur un rôle inconnu ${id}`);
    }
  }
  assert.equal(gameById('inconnu').id, 'werewolf');
  assert.equal(gameById('__proto__').id, 'werewolf');
});

test('presetFor — la composition type tombe toujours juste', () => {
  for (const game of GAMES) {
    for (let n = MIN_PLAYERS; n <= 20; n++) {
      const counts = presetFor(game.id, n);
      const total = Object.values(counts).reduce((a, b) => a + b, 0);
      assert.equal(total, n, `${game.id} à ${n} joueurs : ${total} rôles`);
      assert.ok(Object.values(counts).every((v) => v >= 0));
      // Un village de trois n'est pas fait que de loups.
      const filler = game.roles.find((r) => r.fill);
      assert.ok(counts[filler.id] >= 1, `${game.id} à ${n} : plus aucun ${filler.id}`);
    }
  }
});

test('presetFor — les bornes de la table', () => {
  assert.equal(Object.values(presetFor('werewolf', 1)).reduce((a, b) => a + b, 0), MIN_PLAYERS);
  assert.equal(Object.values(presetFor('werewolf', 999)).reduce((a, b) => a + b, 0), MAX_PLAYERS);
});

test('checkComposition — un compte faux est dit, pas corrigé', () => {
  const ok = checkComposition({ villager: 5, wolf: 2, seer: 1 }, 8);
  assert.equal(ok.ok, true);
  assert.match(ok.message, /8/);

  const tooMany = checkComposition({ villager: 5, wolf: 3, seer: 1 }, 8);
  assert.equal(tooMany.ok, false);
  assert.match(tooMany.message, /1 rôle/, 'le surplus doit être chiffré');

  const tooFew = checkComposition({ villager: 3, wolf: 2 }, 8);
  assert.equal(tooFew.ok, false);
  assert.match(tooFew.message, /manque 3/);

  assert.equal(checkComposition({ villager: 2 }, 2).ok, false, 'moins de trois joueurs');
  assert.equal(checkComposition({}, 40).ok, false, 'plus de trente joueurs');
  // Une composition illisible ne fait pas planter le contrôle.
  assert.equal(checkComposition(null, 8).ok, false);
  assert.equal(checkComposition({ wolf: 'deux' }, 8).ok, false);
});

test('deal — chaque siège reçoit un rôle, et la composition est respectée', () => {
  const counts = { villager: 5, wolf: 2, seer: 1 };
  const dealt = deal(counts, 8, scripted([0, 3, 1, 5, 2, 4, 0, 1]));
  assert.equal(dealt.length, 8);
  const tally = dealt.reduce((acc, id) => ({ ...acc, [id]: (acc[id] || 0) + 1 }), {});
  assert.deepEqual(tally, counts, 'la distribution doit être exactement la composition');
});

test('deal — une composition incohérente est refusée avant de distribuer', () => {
  assert.throws(() => deal({ villager: 5, wolf: 3, seer: 1 }, 8), /rôle/);
  assert.throws(() => deal({ villager: 1 }, 1), /au moins 3 joueurs/);
});

test('deal — la distribution est bien mélangée', () => {
  /* Sans mélange, les deux loups seraient toujours aux mêmes sièges. On tire
     beaucoup de fois et on regarde où le loup tombe. */
  const counts = { villager: 5, wolf: 2, seer: 1 };
  const seats = new Array(8).fill(0);
  for (let i = 0; i < 8000; i++) {
    const dealt = deal(counts, 8);
    dealt.forEach((id, seat) => { if (id === 'wolf') seats[seat]++; });
  }
  // Deux loups sur huit sièges : chaque siège devrait en voir un quart du temps.
  for (const count of seats) assert.ok(Math.abs(count - 2000) < 200, `sièges déséquilibrés : ${seats}`);
});

test('campTally — le rappel de fin compte les camps', () => {
  const dealt = ['villager', 'villager', 'wolf', 'seer', 'whiteWolf'];
  assert.deepEqual(campTally('werewolf', dealt), { village: 3, wolves: 1, solo: 1 });
  // Un identifiant inconnu ne compte pour personne, et ne casse rien.
  assert.deepEqual(campTally('werewolf', ['inexistant']), { village: 0, wolves: 0, solo: 0 });
});

test('rien de ce qui est secret ne peut être rejoué à partir d’une graine', () => {
  const src = readFileSync(new URL('../public/js/lib/roles.js', import.meta.url), 'utf8');
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  assert.doesNotMatch(code, /prng|seededRand/i, 'la distribution ne doit pas accepter de graine');
  assert.match(src, /import \{ randomInt, shuffle \} from '\.\/draw\.js'/);
});

test('registre et catalogues — l’outil est déclaré des deux côtés', () => {
  const tool = TOOLS.find((x) => x.id === 'secret-roles');
  assert.ok(tool);
  assert.equal(tool.category, 'boardgames');
  for (const suffix of ['name', 'desc', 'keywords']) {
    assert.ok(EN[`tool.secret-roles.${suffix}`]);
    assert.ok(FR[`tool.secret-roles.${suffix}`]);
  }
  for (const camp of CAMPS) assert.ok(FR[`sr.camp.${camp}`] && EN[`sr.camp.${camp}`]);
  for (const game of GAMES) assert.ok(FR[`sr.game.${game.id}`] && EN[`sr.game.${game.id}`]);
});
