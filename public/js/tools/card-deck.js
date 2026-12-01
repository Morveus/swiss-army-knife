import { h, field, segmented, toggleRow, toast } from '../ui.js';
import { store } from '../store.js';
import { keepAwake, buzz } from '../lib/table.js';
import { buildDeck, newTable, reshuffle, drawCards, deal, remaining, DECKS, RED, MAX_PLAYERS } from '../lib/cards.js';
import { seededRand, normalizeSeed } from '../lib/prng.js';
import { randomInt } from '../lib/draw.js';
import { t, num } from '../i18n.js';
import { workbench } from '../workbench.js';

/* A deck of cards, for the evening a box turns up three cards short.

   The cards are drawn as SVG rather than shipped as images: sharp at any
   size, a few hundred bytes each, and — the rule that decides it — nothing to
   download. The pips are placed by the same table of coordinates a real card
   uses, so a seven looks like a seven and not like a number in a box. */

const SVG = 'http://www.w3.org/2000/svg';

const PIP = { spades: '♠', hearts: '♥', diamonds: '♦', clubs: '♣' };

/* Pip positions, in a 0–1 box, for the numbered cards. The layout is the
   classic one: two columns, a middle column for the odd pip. */
const LAYOUT = {
  1: [[0.5, 0.5]],
  2: [[0.5, 0.22], [0.5, 0.78]],
  3: [[0.5, 0.22], [0.5, 0.5], [0.5, 0.78]],
  4: [[0.3, 0.22], [0.7, 0.22], [0.3, 0.78], [0.7, 0.78]],
  5: [[0.3, 0.22], [0.7, 0.22], [0.5, 0.5], [0.3, 0.78], [0.7, 0.78]],
  6: [[0.3, 0.22], [0.7, 0.22], [0.3, 0.5], [0.7, 0.5], [0.3, 0.78], [0.7, 0.78]],
  7: [[0.3, 0.22], [0.7, 0.22], [0.5, 0.36], [0.3, 0.5], [0.7, 0.5], [0.3, 0.78], [0.7, 0.78]],
  8: [[0.3, 0.22], [0.7, 0.22], [0.5, 0.36], [0.3, 0.5], [0.7, 0.5], [0.5, 0.64], [0.3, 0.78], [0.7, 0.78]],
  9: [[0.3, 0.2], [0.7, 0.2], [0.3, 0.4], [0.7, 0.4], [0.5, 0.5], [0.3, 0.6], [0.7, 0.6], [0.3, 0.8], [0.7, 0.8]],
  10: [[0.3, 0.2], [0.7, 0.2], [0.5, 0.3], [0.3, 0.4], [0.7, 0.4], [0.3, 0.6], [0.7, 0.6], [0.5, 0.7], [0.3, 0.8], [0.7, 0.8]],
};

function cardSvg(card) {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 100 150');
  svg.setAttribute('class', `bg-card-svg${card.suit && RED.has(card.suit) ? ' red' : ''}`);
  svg.setAttribute('role', 'img');

  const rect = document.createElementNS(SVG, 'rect');
  rect.setAttribute('x', '1'); rect.setAttribute('y', '1');
  rect.setAttribute('width', '98'); rect.setAttribute('height', '148');
  rect.setAttribute('rx', '8');
  rect.setAttribute('class', 'bg-card-face');
  svg.appendChild(rect);

  const text = (value, x, y, size, anchor = 'middle') => {
    const node = document.createElementNS(SVG, 'text');
    node.setAttribute('x', String(x));
    node.setAttribute('y', String(y));
    node.setAttribute('font-size', String(size));
    node.setAttribute('text-anchor', anchor);
    node.setAttribute('class', 'bg-card-text');
    node.textContent = value;
    svg.appendChild(node);
  };

  const pipChar = card.suit ? PIP[card.suit] : '';
  const corner = card.kind === 'trump' ? card.label : card.kind === 'excuse' ? '★' : card.label ?? '';

  if (card.kind === 'custom') {
    text(card.label.slice(0, 14), 50, 80, card.label.length > 8 ? 11 : 15);
    return svg;
  }

  text(corner, 12, 20, 16, 'start');
  if (pipChar) text(pipChar, 12, 34, 13, 'start');

  if (card.kind === 'suit' && LAYOUT[Number(card.rank)]) {
    for (const [x, y] of LAYOUT[Number(card.rank)]) text(pipChar, x * 100, y * 130 + 22, 16);
  } else if (card.kind === 'suit') {
    text(card.rank, 50, 88, 40);
  } else if (card.kind === 'trump') {
    text(card.label, 50, 88, 38);
  } else {
    text('★', 50, 88, 40);
  }
  return svg;
}

export default {
  id: 'card-deck',
  mount(root) {
    const { s } = store('tool.card-deck', {
      kind: 'deck52', jokers: false, custom: '', seed: '', drawCount: 1, players: 4, perPlayer: 5,
    });
    if (!DECKS.includes(s.kind)) s.kind = 'deck52';

    keepAwake(root);

    const spread = h('div.bg-cards');
    const info = h('p.note');
    const hands = h('div.stack.tight');

    let table = null;

    const source = () => (s.seed ? seededRand(s.seed) : randomInt);

    const build = () => {
      try {
        table = newTable(buildDeck({ kind: s.kind, jokers: !!s.jokers, custom: s.custom }), source());
        hands.replaceChildren();
        paint([]);
      } catch (e) {
        table = null;
        spread.replaceChildren(h('div.out.err', { text: e.message }));
      }
    };

    const paint = (cards) => {
      if (!table) return;
      /* Nothing on the table yet: the work area invites to draw. */
      if (!cards.length && !hands.firstChild) {
        spread.replaceChildren(h('button.wb-empty', { type: 'button', onclick: () => pull(1) },
          h('span.wb-empty-icon', { icon: 'dice' }), h('span', { text: t('cd.drawOne') })));
      } else {
        spread.replaceChildren(...cards.map((c) => h('div.bg-card-slot', {}, cardSvg(c))));
      }
      info.textContent = t('cd.remaining', { n: num(remaining(table)), total: num(table.size), discard: num(table.discard.length) });
    };

    const pull = (n) => {
      if (!table) return;
      try {
        const step = drawCards(table, n);
        table = step.state;
        buzz(20);
        paint(step.cards);
      } catch (e) { toast(e.message, 'err'); }
    };

    const dealHands = () => {
      if (!table) return;
      try {
        const step = deal(table, s.players, s.perPlayer);
        table = step.state;
        hands.replaceChildren(...step.hands.map((hand, i) => h('div.stack.tight', {},
          h('strong', { text: t('cd.hand', { n: i + 1 }) }),
          h('div.bg-cards.small', {}, ...hand.map((c) => h('div.bg-card-slot', {}, cardSvg(c)))))));
        paint([]);
      } catch (e) { toast(e.message, 'err'); }
    };

    const numberInput = (key, min, max) => {
      const i = h('input', { type: 'number', min: String(min), max: String(max), value: String(s[key]) });
      i.addEventListener('input', () => { s[key] = Number(i.value) || min; });
      return i;
    };

    const customInput = h('textarea', { rows: '4', spellcheck: 'false', value: s.custom, placeholder: t('cd.customPlaceholder') });
    customInput.addEventListener('input', () => { s.custom = customInput.value; });

    const seedInput = h('input', { type: 'text', maxlength: '200', value: s.seed, placeholder: t('cd.seedPlaceholder'), spellcheck: 'false' });
    seedInput.addEventListener('input', () => { s.seed = normalizeSeed(seedInput.value); });

    const wb = workbench({
      id: 'card-deck',
      sections: [
        { id: 'options', label: t('cd.deck'), icon: 'settings', body: [
          field(t('cd.deck'), segmented(DECKS.map((d) => ({ value: d, label: t(`cd.deck.${d}`) })), s.kind, (v) => { s.kind = v; build(); })),
          toggleRow(t('cd.jokers'), s, 'jokers', build),
          field(t('cd.drawCount'), numberInput('drawCount', 1, 52)),
          field(t('cd.seed'), seedInput, t('cd.seedHint')),
          field(t('cd.custom'), customInput, t('cd.customHint')),
        ] },
        { id: 'deal', label: t('cd.deal'), icon: 'checklist', body: [
          h('div.grid2', {},
            field(t('cd.players'), numberInput('players', 1, MAX_PLAYERS)),
            field(t('cd.perPlayer'), numberInput('perPlayer', 1, 20))),
          h('button.btn', { type: 'button', icon: 'checklist', onclick: dealHands }, t('cd.deal')),
        ] },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: h('p.note', { text: t('cd.note') }) },
      ],
      actions: [
        h('button.btn.primary', { type: 'button', icon: 'dice', onclick: () => pull(1) }, t('cd.drawOne')),
        h('button.btn', { type: 'button', icon: 'dice', onclick: () => pull(s.drawCount) }, t('cd.drawN', { n: s.drawCount })),
        h('button.btn.ghost', {
          type: 'button', icon: 'refresh',
          /* Le paquet peut n'avoir jamais été construit — un paquet
             personnalisé refusé, par exemple : on le rebâtit plutôt que de
             remélanger ce qui n'existe pas. */
          onclick: () => {
            if (!table) { build(); return; }
            table = reshuffle(table, source());
            hands.replaceChildren();
            paint([]);
          },
        }, t('cd.reshuffle')),
      ],
      bar: info,
      stage: h('div.stack', {}, spread, hands),
      stageScroll: 'scroll',
    });
    root.append(wb.el);

    build();
  },
};
