/* A deck of cards, for the evening a box turns up three cards short.

   The deck is described here — what is in it, what has been drawn, what is on
   the discard pile — and drawn in the tool as SVG. Vector rather than bitmap
   for three reasons that all point the same way: it is sharp at any size, on a
   phone as on a tablet lying flat; it weighs a few hundred bytes instead of a
   sprite sheet; and it keeps the rule that nothing is downloaded, because
   there is nothing to download.

   The shuffle is the Fisher-Yates of `lib/draw.js`, so it inherits the
   unbiased draw and, when the table asks for it, the seeded one. */

import { t } from '../i18n.js';
import { randomInt, shuffle } from './draw.js';

/** The four suits, in the order a hand is usually fanned. */
export const SUITS = ['spades', 'hearts', 'diamonds', 'clubs'];
/** Red suits, which is all the colour information a card needs. */
export const RED = new Set(['hearts', 'diamonds']);

/** Ranks of a 52-card deck, low to high. */
export const RANKS_52 = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
/** The 32-card deck: sevens and up, the belote and manille pack. */
export const RANKS_32 = ['7', '8', '9', '10', 'J', 'Q', 'K', 'A'];
/** The tarot pack adds the cavalier between knave and queen. */
export const RANKS_78 = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'C', 'Q', 'K'];

export const DECKS = ['deck52', 'deck32', 'tarot78', 'custom'];
export const MAX_CUSTOM = 200;
export const MAX_LABEL = 40;
export const MAX_PLAYERS = 12;

const card = (id, extra) => ({ id, ...extra });

/**
 * Builds a deck.
 *
 * `jokers` adds two to the 52 and the 32 — the tarot pack has its excuse and
 * needs none. A custom deck is a pasted list, one card per line: it is the
 * escape hatch for games this file will never know about.
 */
export function buildDeck({ kind = 'deck52', jokers = false, custom = '' } = {}) {
  const type = DECKS.includes(kind) ? kind : 'deck52';

  if (type === 'custom') {
    const lines = String(custom ?? '')
      .split(/\r?\n/)
      .map((l) => l.trim().slice(0, MAX_LABEL))
      .filter(Boolean)
      .slice(0, MAX_CUSTOM);
    if (lines.length < 2) throw new Error(t('cd.err.custom'));
    return lines.map((label, i) => card(`c${i}`, { kind: 'custom', label, suit: null, rank: null }));
  }

  if (type === 'tarot78') {
    const out = [];
    for (const suit of SUITS) {
      for (const rank of RANKS_78) out.push(card(`${suit}-${rank}`, { kind: 'suit', suit, rank, label: `${rank}` }));
    }
    /* The twenty-one trumps and the excuse. The excuse is not a trump and is
       not numbered, which is why it carries its own kind. */
    for (let n = 1; n <= 21; n++) out.push(card(`trump-${n}`, { kind: 'trump', suit: null, rank: String(n), label: String(n) }));
    out.push(card('excuse', { kind: 'excuse', suit: null, rank: null, label: '★' }));
    return out;
  }

  const ranks = type === 'deck32' ? RANKS_32 : RANKS_52;
  const out = [];
  for (const suit of SUITS) {
    for (const rank of ranks) out.push(card(`${suit}-${rank}`, { kind: 'suit', suit, rank, label: rank }));
  }
  if (jokers) {
    out.push(card('joker-red', { kind: 'joker', suit: 'hearts', rank: null, label: '★' }));
    out.push(card('joker-black', { kind: 'joker', suit: 'spades', rank: null, label: '★' }));
  }
  return out;
}

/** A fresh, shuffled table state. */
export function newTable(deck, rand = randomInt) {
  const cards = Array.from(deck || []);
  if (cards.length < 2) throw new Error(t('cd.err.custom'));
  return { draw: shuffle(cards, rand), discard: [], hands: [], size: cards.length };
}

/** Puts everything back and shuffles again. */
export function reshuffle(state, rand = randomInt) {
  const all = [...state.draw, ...state.discard, ...state.hands.flat()];
  return { draw: shuffle(all, rand), discard: [], hands: [], size: state.size };
}

/** Cards left in the pile — an exact figure, since a drawn card leaves it. */
export const remaining = (state) => state.draw.length;

/**
 * Draws `n` cards onto the discard pile, which is what "turning a card over"
 * means: the card is out of the pile and everyone can see it.
 */
export function drawCards(state, n = 1) {
  const count = Math.min(Math.max(Math.round(Number(n) || 0), 1), 100);
  if (state.draw.length < count) throw new Error(t('cd.err.tooFew', { n: state.draw.length }));
  const taken = state.draw.slice(0, count);
  return {
    state: { ...state, draw: state.draw.slice(count), discard: [...taken.slice().reverse(), ...state.discard] },
    cards: taken,
  };
}

/**
 * Deals `perPlayer` cards to `players` hands, one at a time and round the
 * table — the way a deal actually happens, which matters as soon as anyone
 * looks at the order the cards came off the pile.
 */
export function deal(state, players = 2, perPlayer = 5) {
  const p = Math.min(Math.max(Math.round(Number(players) || 0), 1), MAX_PLAYERS);
  const each = Math.min(Math.max(Math.round(Number(perPlayer) || 0), 1), 100);
  if (state.draw.length < p * each) throw new Error(t('cd.err.tooFewDeal', { n: p * each, have: state.draw.length }));
  const hands = Array.from({ length: p }, () => []);
  const pile = state.draw.slice();
  for (let i = 0; i < each; i++) {
    for (let j = 0; j < p; j++) hands[j].push(pile.shift());
  }
  return { state: { ...state, draw: pile, hands }, hands };
}
