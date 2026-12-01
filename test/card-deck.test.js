/* Le paquet de cartes.

   La pioche est vraiment une pioche : une carte tirée en sort, donc « il reste
   n cartes » est un fait et non une estimation. C'est ce que ces tests
   épuisent, jusqu'à la dernière carte. */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  buildDeck, newTable, reshuffle, drawCards, deal, remaining,
  SUITS, RED, RANKS_52, RANKS_32, RANKS_78, DECKS, MAX_CUSTOM,
} from '../public/js/lib/cards.js';
import { seededRand } from '../public/js/lib/prng.js';
import { TOOLS } from '../public/js/registry.js';
import { EN } from '../public/js/i18n/en.js';
import { FR } from '../public/js/i18n/fr.js';
import { setLang } from '../public/js/i18n.js';

setLang('fr');

test('buildDeck — les trois paquets ont le bon compte et aucun doublon', () => {
  const d52 = buildDeck({ kind: 'deck52' });
  assert.equal(d52.length, 52);
  assert.equal(new Set(d52.map((c) => c.id)).size, 52);
  assert.equal(d52.filter((c) => c.suit === 'spades').length, 13);

  assert.equal(buildDeck({ kind: 'deck32' }).length, 32);
  assert.equal(buildDeck({ kind: 'deck52', jokers: true }).length, 54);
  assert.equal(buildDeck({ kind: 'deck32', jokers: true }).length, 34);

  const tarot = buildDeck({ kind: 'tarot78' });
  assert.equal(tarot.length, 78);
  assert.equal(tarot.filter((c) => c.kind === 'trump').length, 21);
  assert.equal(tarot.filter((c) => c.kind === 'excuse').length, 1);
  assert.equal(tarot.filter((c) => c.kind === 'suit').length, 56, 'quatre couleurs de quatorze cartes');
  assert.equal(new Set(tarot.map((c) => c.id)).size, 78);
});

test('buildDeck — les rangs et les couleurs sont ceux attendus', () => {
  assert.deepEqual(SUITS, ['spades', 'hearts', 'diamonds', 'clubs']);
  assert.deepEqual([...RED].sort(), ['diamonds', 'hearts']);
  assert.equal(RANKS_52.length, 13);
  assert.equal(RANKS_32.length, 8);
  assert.ok(!RANKS_32.includes('2'), 'le paquet de 32 commence au sept');
  assert.ok(RANKS_78.includes('C'), 'le tarot a son cavalier');
  assert.equal(RANKS_78.length, 14);
});

test('buildDeck — le paquet personnalisé, et son refus', () => {
  const custom = buildDeck({ kind: 'custom', custom: 'Feu\nEau\n\n  Terre  \nAir' });
  assert.deepEqual(custom.map((c) => c.label), ['Feu', 'Eau', 'Terre', 'Air']);
  assert.ok(custom.every((c) => c.kind === 'custom'));
  assert.throws(() => buildDeck({ kind: 'custom', custom: 'Une seule' }), /au moins deux cartes/);
  assert.throws(() => buildDeck({ kind: 'custom', custom: '' }), /au moins deux cartes/);
  assert.equal(buildDeck({ kind: 'custom', custom: Array.from({ length: 500 }, (_, i) => `c${i}`).join('\n') }).length, MAX_CUSTOM);
  // Un type de paquet inconnu retombe sur le jeu de 52.
  assert.equal(buildDeck({ kind: '__proto__' }).length, 52);
});

test('la pioche s’épuise, exactement', () => {
  let table = newTable(buildDeck({ kind: 'deck52' }), seededRand('pioche'));
  assert.equal(remaining(table), 52);
  const seen = new Set();
  for (let i = 52; i > 0; i--) {
    const step = drawCards(table, 1);
    table = step.state;
    assert.equal(remaining(table), i - 1);
    assert.equal(step.cards.length, 1);
    assert.ok(!seen.has(step.cards[0].id), `${step.cards[0].id} est sortie deux fois`);
    seen.add(step.cards[0].id);
  }
  assert.equal(seen.size, 52);
  assert.equal(table.discard.length, 52, 'tout ce qui est tiré est visible à la défausse');
  assert.throws(() => drawCards(table, 1), /Il ne reste que 0/);
});

test('drawCards — plusieurs cartes d’un coup, dans l’ordre de la pioche', () => {
  const table = newTable(buildDeck({ kind: 'deck32' }), seededRand('trois'));
  const expected = table.draw.slice(0, 3).map((c) => c.id);
  const step = drawCards(table, 3);
  assert.deepEqual(step.cards.map((c) => c.id), expected);
  assert.equal(remaining(step.state), 29);
  // La dernière tirée est au-dessus de la défausse.
  assert.equal(step.state.discard[0].id, expected[2]);
  assert.throws(() => drawCards(step.state, 40), /Il ne reste que 29/);
});

test('deal — la distribution tourne, une carte à la fois', () => {
  const table = newTable(buildDeck({ kind: 'deck52' }), seededRand('donne'));
  const pile = table.draw.map((c) => c.id);
  const { state, hands } = deal(table, 4, 5);
  assert.equal(hands.length, 4);
  assert.ok(hands.every((hand) => hand.length === 5));
  // La donne se fait dans le sens de la table : 1re, 2e, 3e, 4e, puis on recommence.
  assert.deepEqual(hands.map((hand) => hand[0].id), pile.slice(0, 4));
  assert.deepEqual(hands[0].map((c) => c.id), [pile[0], pile[4], pile[8], pile[12], pile[16]]);
  assert.equal(remaining(state), 32);
  // Aucune carte n'est distribuée deux fois.
  const dealt = hands.flat().map((c) => c.id);
  assert.equal(new Set(dealt).size, 20);
  assert.throws(() => deal(state, 12, 20), /il n’en reste que 32/);
});

test('reshuffle — tout revient dans la pioche, mains comprises', () => {
  let table = newTable(buildDeck({ kind: 'deck52' }), seededRand('remélange'));
  table = deal(table, 4, 5).state;
  table = drawCards(table, 6).state;
  assert.equal(remaining(table), 26);
  const before = table.draw.map((c) => c.id);

  table = reshuffle(table, seededRand('remélange2'));
  assert.equal(remaining(table), 52, 'les 52 cartes doivent être revenues');
  assert.equal(table.discard.length, 0);
  assert.equal(table.hands.length, 0);
  assert.equal(new Set(table.draw.map((c) => c.id)).size, 52);
  assert.notDeepEqual(table.draw.slice(0, 26).map((c) => c.id), before);
});

test('le mélange est reproductible avec une graine, différent sans', () => {
  const deck = buildDeck({ kind: 'deck52' });
  assert.deepEqual(
    newTable(deck, seededRand('table')).draw.map((c) => c.id),
    newTable(deck, seededRand('table')).draw.map((c) => c.id),
  );
  assert.notDeepEqual(
    newTable(deck, seededRand('table')).draw.map((c) => c.id),
    newTable(deck, seededRand('autre')).draw.map((c) => c.id),
  );
  // Et le mélange reste un mélange : rien ne se perd.
  const ids = deck.map((c) => c.id).sort();
  assert.deepEqual(newTable(deck, seededRand('table')).draw.map((c) => c.id).sort(), ids);
});

test('les cartes sont dessinées en SVG, rien n’est téléchargé', () => {
  const src = readFileSync(new URL('../public/js/tools/card-deck.js', import.meta.url), 'utf8');
  assert.match(src, /createElementNS/, 'les cartes doivent être construites en SVG');
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(code, /new Image\(|<img|\.png|\.jpg|\.webp/i, 'aucune image bitmap');
  assert.doesNotMatch(code, /\bfetch\s*\(/);
});

test('registre et catalogues — l’outil est déclaré des deux côtés', () => {
  const tool = TOOLS.find((x) => x.id === 'card-deck');
  assert.ok(tool);
  assert.equal(tool.category, 'boardgames');
  for (const suffix of ['name', 'desc', 'keywords']) {
    assert.ok(EN[`tool.card-deck.${suffix}`]);
    assert.ok(FR[`tool.card-deck.${suffix}`]);
  }
  for (const kind of DECKS) assert.ok(FR[`cd.deck.${kind}`] && EN[`cd.deck.${kind}`]);
});
