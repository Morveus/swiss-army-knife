/* Game picker: the shelf, filtered by who is here and how long there is.

   The library is typed once and kept in the `localStorage` — it is the one
   list in this family worth keeping, since it describes a shelf rather than a
   hand. It exports and re-imports as JSON, which is what makes it survive a
   change of phone without a server anywhere in the picture.

   An imported file is hostile input like any other: it may have been edited by
   hand, produced by an older version, or simply be the wrong file. Nothing is
   trusted, every field is read for what it should be, and what does not parse
   is dropped rather than patched up. */

import { t } from '../i18n.js';
import { randomInt, shuffle } from './draw.js';

export const MAX_GAMES = 500;
export const MAX_NAME = 60;
export const MAX_TAGS = 12;
export const MAX_TAG = 24;
/** A game lasting more than a day is a campaign, not an evening. */
export const MAX_MINUTES = 1440;
export const MAX_SEATS = 99;

/** One entry of the shelf, read from anything. */
export function sanitizeGame(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const name = typeof raw.name === 'string' ? raw.name.trim().slice(0, MAX_NAME) : '';
  if (!name) return null;
  const int = (v, lo, hi, fallback) => {
    const n = Math.round(Number(v));
    return Number.isFinite(n) ? Math.min(Math.max(n, lo), hi) : fallback;
  };
  const min = int(raw.min, 1, MAX_SEATS, 2);
  const max = int(raw.max, 1, MAX_SEATS, Math.max(min, 4));
  return {
    name,
    min: Math.min(min, max),
    max: Math.max(min, max),
    minutes: int(raw.minutes, 1, MAX_MINUTES, 45),
    rating: int(raw.rating, 0, 5, 0),
    tags: Array.isArray(raw.tags)
      ? raw.tags.map((x) => String(x).trim().slice(0, MAX_TAG)).filter(Boolean).slice(0, MAX_TAGS)
      : [],
    playedAt: Number.isFinite(Number(raw.playedAt)) && Number(raw.playedAt) > 0 ? Number(raw.playedAt) : 0,
  };
}

/** A whole library, from a parsed JSON value. */
export function sanitizeLibrary(raw) {
  const list = Array.isArray(raw) ? raw : Array.isArray(raw?.games) ? raw.games : null;
  if (!list) return null;
  const out = [];
  for (const entry of list.slice(0, MAX_GAMES)) {
    const game = sanitizeGame(entry);
    if (game) out.push(game);
  }
  return out;
}

/**
 * Reads an exported file.
 *
 * `JSON.parse` on text of unknown origin is safe (it evaluates nothing), but
 * what it returns is not: the object could carry `__proto__` or any other key.
 * Nothing here is ever spread onto an existing object — every field is copied
 * out by name — so there is no path from the file to the prototype chain.
 */
export function importLibrary(text) {
  let parsed;
  try { parsed = JSON.parse(String(text ?? '')); } catch { throw new Error(t('gp.err.badJson')); }
  const games = sanitizeLibrary(parsed);
  if (!games) throw new Error(t('gp.err.badShape'));
  if (!games.length) throw new Error(t('gp.err.empty'));
  return games;
}

export function exportLibrary(games) {
  return JSON.stringify({ kind: 'sak.game-picker.v1', games }, null, 2);
}

/**
 * What fits tonight.
 *
 * A game is kept when the head count sits inside its range and its length fits
 * in the time available. `players` or `minutes` left empty means "do not
 * filter on that", which is how a table that has not decided yet still gets a
 * usable list.
 */
export function filterGames(games, { players = null, minutes = null, tag = null } = {}) {
  const n = Number.isFinite(Number(players)) && Number(players) > 0 ? Math.round(Number(players)) : null;
  const time = Number.isFinite(Number(minutes)) && Number(minutes) > 0 ? Math.round(Number(minutes)) : null;
  const wanted = typeof tag === 'string' && tag.trim() ? tag.trim().slice(0, MAX_TAG).toLowerCase() : null;
  return games.filter((g) => {
    if (n !== null && (n < g.min || n > g.max)) return false;
    if (time !== null && g.minutes > time) return false;
    if (wanted !== null && !g.tags.some((x) => x.toLowerCase() === wanted)) return false;
    return true;
  });
}

/** One game at random among those that fit. */
export function pick(games, rand = randomInt) {
  if (!games.length) throw new Error(t('gp.err.noneLeft'));
  return games[rand(games.length)];
}

/**
 * Successive elimination: each player in turn strikes one game off, until one
 * is left standing. The order of the strikes is shuffled so the same person
 * does not always go first.
 */
export function eliminationOrder(games, rand = randomInt) {
  if (games.length < 2) throw new Error(t('gp.err.noneLeft'));
  return shuffle(games.map((_, i) => i), rand);
}

/** All the tags of a library, sorted, for the filter. */
export function allTags(games) {
  const seen = new Map();
  for (const g of games) {
    for (const tag of g.tags) {
      const key = tag.toLowerCase();
      if (!seen.has(key)) seen.set(key, tag);
    }
  }
  return [...seen.values()].sort((a, b) => a.localeCompare(b));
}

/** Days since a game was last played; null when it never was. */
export function daysSince(game, now) {
  if (!game.playedAt) return null;
  const ms = Number(now) - game.playedAt;
  return ms < 0 ? 0 : Math.floor(ms / 86400000);
}

/**
 * Sorts a shelf so that what has not come out in a while floats up — the point
 * of keeping a "played on" date at all being not to bring out the same game
 * three Fridays running.
 */
export function byFreshness(games, now) {
  return games.slice().sort((a, b) => {
    const da = a.playedAt || 0;
    const db = b.playedAt || 0;
    return da - db || b.rating - a.rating || a.name.localeCompare(b.name);
  });
}
