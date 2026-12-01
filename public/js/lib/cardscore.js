/* Tarot and belote: the count nobody remembers.

   This is the Maths utiles criterion applied to cards — an arithmetic everyone
   redoes, does in their head, and does wrong — so it is treated the same way:
   the result comes with the formula, values already substituted, line by line.
   The point is not only to know who won; it is to end the argument.

   Two things need saying up front, because card scoring is a field of
   variants and a tool that hides which one it implements is useless:

   - **Tarot** follows the Fédération française de tarot count. The attack's
     score is `(25 + |gap| + petit au bout) × contract + handful + slam`, the
     petit au bout and the handful going to whichever side won the deal, never
     to whoever announced them. That last rule is the one that surprises a
     table: a handful declared by a defender is scored for the attack when the
     attack makes its contract.
   - **Belote** is offered in its two usual counts: the plain game, where each
     side simply keeps what it took, and the coinche, where the taking side
     announces a target and misses everything if it falls short. Both are named
     in the interface, so nobody is scored under a rule they did not agree to. */

import { t } from '../i18n.js';

/* --------------------------------- Tarot ---------------------------------- */

/** Contracts and what they multiply. */
export const CONTRACTS = [
  { id: 'prise', mult: 1 },
  { id: 'garde', mult: 2 },
  { id: 'gardeSans', mult: 4 },
  { id: 'gardeContre', mult: 6 },
];

/** Points to reach, by number of oudlers held. Three oudlers, and 36 is enough. */
export const THRESHOLDS = [56, 51, 41, 36];

/** A handful is worth a flat bonus, never multiplied by the contract. */
export const HANDFULS = { none: 0, single: 20, double: 30, triple: 40 };

/** The petit au bout is worth ten points, and those ten are multiplied. */
export const PETIT_AU_BOUT = 10;

/** All the card points of a tarot deck. */
export const TAROT_TOTAL = 91;

export const contractById = (id) => CONTRACTS.find((c) => c.id === id) || CONTRACTS[0];

/**
 * Scores one tarot deal.
 *
 * `points` are the attack's card points (halves allowed: tarot counts in
 * halves and rounding them early is how a deal ends up one point out).
 * `bouts` is 0 to 3. `petitAuBout` is `'none'`, `'attack'` or `'defence'`.
 * `slam` is `'none'`, `'announcedMade'`, `'silentMade'` or `'announcedFailed'`.
 *
 * The result carries `attack`, the score of the deal seen from the attacking
 * side — that is, what **one** defender pays or receives — plus `seats`, where
 * that unit is spread over the actual table, and the substituted formula.
 * Keeping the two apart matters: the unit is what a tarot player quotes ("she
 * went down 36"), while `seats` is what goes on the score sheet.
 */
export function scoreTarot({
  contract = 'prise', points = 0, bouts = 0, petitAuBout = 'none',
  handful = 'none', slam = 'none', players = 4, withPartner = false,
} = {}) {
  const c = contractById(contract);
  const seats = [3, 4, 5].includes(Number(players)) ? Number(players) : 4;
  const b = Math.min(Math.max(Math.round(Number(bouts) || 0), 0), 3);

  const raw = Number(points);
  if (!Number.isFinite(raw) || raw < 0 || raw > TAROT_TOTAL) throw new Error(t('cs.err.tarotPoints', { n: TAROT_TOTAL }));
  /* Halves only: 40.5 is a real tarot score, 40.3 is a typo. */
  const scored = Math.round(raw * 2) / 2;

  const threshold = THRESHOLDS[b];
  const gap = scored - threshold;
  const made = gap >= 0;

  /* The petit au bout and the handful reward the side that won the deal. A
     defender's handful when the attack goes down is worth its points *to the
     defence*, which the attack's negative score already expresses. */
  const pbSide = petitAuBout === 'attack' ? 1 : petitAuBout === 'defence' ? -1 : 0;
  const pbForWinner = pbSide === 0 ? 0 : (made ? pbSide : -pbSide) * PETIT_AU_BOUT;
  const handfulValue = HANDFULS[handful] ?? 0;

  const magnitude = (25 + Math.abs(gap) + pbForWinner) * c.mult + handfulValue;
  const signed = made ? magnitude : -magnitude;

  const slamValue = slam === 'announcedMade' ? 400
    : slam === 'silentMade' ? 200
      : slam === 'announcedFailed' ? -200 : 0;

  const attack = signed + slamValue;

  /* Everyone at the table settles against the attack, so the deal always sums
     to zero. With a called partner the taker carries two shares and the
     partner one, which is what makes a five-handed deal add up. */
  const defenders = withPartner && seats === 5 ? 3 : seats - 1;
  const seatsScores = withPartner && seats === 5
    ? { taker: attack * 2, partner: attack, defender: -attack }
    : { taker: attack * defenders, partner: null, defender: -attack };

  const steps = [
    { key: 'cs.step.threshold', expr: `${b} → ${threshold}`, value: threshold },
    { key: 'cs.step.gap', expr: `${scored} − ${threshold}`, value: gap },
    { key: 'cs.step.base', expr: `25 + ${Math.abs(gap)}${pbForWinner ? ` ${pbForWinner > 0 ? '+' : '−'} ${Math.abs(pbForWinner)}` : ''}`, value: 25 + Math.abs(gap) + pbForWinner },
    { key: 'cs.step.mult', expr: `(${25 + Math.abs(gap) + pbForWinner}) × ${c.mult}`, value: (25 + Math.abs(gap) + pbForWinner) * c.mult },
  ];
  if (handfulValue) steps.push({ key: 'cs.step.handful', expr: `+ ${handfulValue}`, value: magnitude });
  steps.push({ key: 'cs.step.sign', expr: made ? `+${magnitude}` : `−${magnitude}`, value: signed });
  if (slamValue) steps.push({ key: 'cs.step.slam', expr: `${signed} ${slamValue > 0 ? '+' : '−'} ${Math.abs(slamValue)}`, value: attack });

  return {
    made, gap, threshold, points: scored, contract: c.id, mult: c.mult,
    handful: handfulValue, petitAuBout: pbForWinner, slam: slamValue,
    attack, defenders, seats: seatsScores, steps,
  };
}

/* --------------------------------- Belote --------------------------------- */

/** Card points of a belote deal, before the last trick. */
export const BELOTE_CARDS = 152;
/** The last trick, "dix de der". */
export const DIX_DE_DER = 10;
/** Belote and rebelote, king and queen of trumps in the same hand. */
export const BELOTE_PAIR = 20;
/** All the tricks: the taking side scores the lot. */
export const CAPOT = 252;
/** Total of an ordinary deal, the dix de der included. */
export const BELOTE_TOTAL = BELOTE_CARDS + DIX_DE_DER;

/** Contract values a coinche accepts. */
export const MIN_BID = 80;
export const MAX_BID = 180;

/**
 * Scores one belote deal.
 *
 * `mode` is `'classic'` or `'coinche'`.
 *
 * Classic: each side keeps what it took. The taking side is "dedans" when it
 * holds strictly fewer points than the defence, in which case the defence
 * takes everything; equality — 81 against 81 — is a "litige": the taking
 * side's points are held over to the next deal rather than scored, which is
 * the one case where a deal does not settle.
 *
 * Coinche: the taking side announced a target. Reaching it scores the contract
 * plus what was taken; missing it gives the defence 160 plus the contract, and
 * the taking side nothing — except its own belote, which always stays with
 * whoever held it. `coinched` doubles the stake, `surcoinched` quadruples it.
 */
export function scoreBelote({
  mode = 'classic', takerPoints = 0, lastTrick = 'taker',
  beloteSide = 'none', announcements = 0, defenceAnnouncements = 0,
  capot = false, bid = 80, coinche = 'none',
} = {}) {
  const kind = mode === 'coinche' ? 'coinche' : 'classic';
  const raw = Number(takerPoints);
  if (!Number.isFinite(raw) || raw < 0 || raw > BELOTE_CARDS) throw new Error(t('cs.err.belotePoints', { n: BELOTE_CARDS }));
  const cards = Math.round(raw);

  const takerDer = lastTrick === 'taker';
  const annTaker = Math.max(0, Math.round(Number(announcements) || 0));
  const annDefence = Math.max(0, Math.round(Number(defenceAnnouncements) || 0));
  const beloteTaker = beloteSide === 'taker' ? BELOTE_PAIR : 0;
  const beloteDefence = beloteSide === 'defence' ? BELOTE_PAIR : 0;

  const baseTaker = capot ? CAPOT : cards + (takerDer ? DIX_DE_DER : 0);
  const baseDefence = capot ? 0 : (BELOTE_CARDS - cards) + (takerDer ? 0 : DIX_DE_DER);

  const takerTotal = baseTaker + annTaker + beloteTaker;
  const defenceTotal = baseDefence + annDefence + beloteDefence;

  const steps = [
    { key: 'cs.step.tricks', expr: `${cards}${capot ? '' : ` ${takerDer ? '+' : ''}${takerDer ? ` ${DIX_DE_DER}` : ''}`}`, value: baseTaker },
  ];
  if (annTaker || beloteTaker) {
    steps.push({ key: 'cs.step.extras', expr: `${baseTaker}${annTaker ? ` + ${annTaker}` : ''}${beloteTaker ? ` + ${beloteTaker}` : ''}`, value: takerTotal });
  }

  if (kind === 'classic') {
    const litige = !capot && takerTotal === defenceTotal;
    const made = takerTotal > defenceTotal;
    steps.push({ key: 'cs.step.compare', expr: `${takerTotal} / ${defenceTotal}`, value: made ? 1 : 0 });
    if (litige) {
      return {
        mode: kind, made: false, litige: true,
        taker: 0, defence: defenceTotal, held: takerTotal,
        takerTotal, defenceTotal, steps,
      };
    }
    return {
      mode: kind, made, litige: false,
      taker: made ? takerTotal : beloteTaker,
      defence: made ? defenceTotal : defenceTotal + baseTaker + annTaker,
      held: 0, takerTotal, defenceTotal, steps,
    };
  }

  const target = Math.min(Math.max(Math.round(Number(bid) || MIN_BID), MIN_BID), capot ? CAPOT : MAX_BID);
  const factor = coinche === 'surcoinche' ? 4 : coinche === 'coinche' ? 2 : 1;
  const made = takerTotal >= target;
  steps.push({ key: 'cs.step.bid', expr: `${takerTotal} ≥ ${target}`, value: made ? 1 : 0 });

  const taker = made ? (target + takerTotal) * factor : beloteTaker;
  const defence = made ? defenceTotal : (BELOTE_TOTAL + target) * factor + annDefence + beloteDefence;
  if (factor > 1) steps.push({ key: 'cs.step.coinche', expr: `× ${factor}`, value: made ? taker : defence });

  return { mode: kind, made, litige: false, taker, defence, held: 0, takerTotal, defenceTotal, target, factor, steps };
}
