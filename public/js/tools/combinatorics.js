/* Combinatoire : les dénombrements, et la probabilité au tirage.

   Les nombres exacts viennent de `lib/combinatorics.js` en `BigInt`, les
   probabilités des logarithmes de factorielles. Ici on saisit, on met en
   forme, et rien de plus. */

import { h, field, copy } from '../ui.js';
import { mathWorkbench, note } from '../math-ui.js';
import { store } from '../store.js';
import { t, num } from '../i18n.js';
import { parseNum, MAX_INPUT_LENGTH } from '../lib/numparse.js';
import {
  factorial, permutations, combinations, permutationsRepeat, combinationsRepeat,
  lottery, atLeastOne, collision, bigText, MAX_FACTORIAL,
} from '../lib/combinatorics.js';

const MODES = ['count', 'lottery', 'chance'];

const prob = (p) => (Number.isFinite(p) ? `${num(Number((p * 100).toPrecision(4)))} %` : '-');
const oneIn = (p) => (Number.isFinite(p) && p > 0 ? t('comb.oneIn', { n: num(Math.round(1 / p)) }) : '-');

export default {
  id: 'combinatorics',
  mount(root) {
    const { s } = store('tool.combinatorics', {
      mode: 'count',
      n: '49', k: '6',
      trials: '100', p: '1',
      space: '365', draws: '23',
    });
    if (!MODES.includes(s.mode)) s.mode = 'count';
    for (const key of Object.keys(s)) {
      if (key === 'mode') continue;
      s[key] = typeof s[key] === 'string' ? s[key].slice(0, MAX_INPUT_LENGTH) : '';
    }

    let render = () => {};
    const fields = [];
    const input = (key, placeholder, suffix = '') => {
      const el = h('input', {
        type: 'text', inputmode: 'decimal', spellcheck: 'false', autocomplete: 'off',
        maxlength: String(MAX_INPUT_LENGTH), placeholder, value: s[key],
      });
      el.style.fontVariantNumeric = 'tabular-nums';
      el.style.flex = '1';
      el.style.minWidth = '0';
      el.addEventListener('input', () => { s[key] = el.value; render(); });
      fields.push({ key, el });
      if (!suffix) return el;
      return h('div.row', { style: { gap: 'var(--sp-2)', alignItems: 'center', flexWrap: 'nowrap' } },
        el, h('span', { text: suffix, style: { color: 'var(--fg-muted)', fontWeight: '600' } }));
    };

    const cards = [];
    // Chaque mode est un menu de l'établi : ses champs à gauche, son résultat à droite.
    const card = (mode, title, controls, body) => { cards.push({ mode, title, controls, body }); };

    const bigLine = () => h('div', {
      style: {
        fontSize: 'clamp(24px, 4.5vw, 38px)', fontWeight: '750', letterSpacing: '-.02em',
        fontVariantNumeric: 'tabular-nums', overflowWrap: 'anywhere',
      },
    });

    /* --------------------------- Les dénombrements --------------------------- */
    const countOut = h('div.stack');
    card('count', t('comb.count.title'), [
      h('div.row', { style: { gap: 'var(--sp-3)', alignItems: 'flex-end' } },
        h('div', { style: { flex: '1', minWidth: '110px' } }, field('n', input('n', '49'), t('comb.nHint'))),
        h('div', { style: { flex: '1', minWidth: '110px' } }, field('k', input('k', '6'), t('comb.kHint'))),
      ),
    ], countOut);

    const renderCount = () => {
      countOut.replaceChildren();
      const n = parseNum(s.n); const k = parseNum(s.k);
      if (n === null || k === null || !Number.isInteger(n) || !Number.isInteger(k) || n < 0 || k < 0) {
        countOut.appendChild(h('p.note', { text: t('comb.err.integers') }));
        return;
      }
      const rows = [
        ['factorialN', factorial(n), `${n}!`],
        ['permutations', permutations(n, k), `A(${n}, ${k})`],
        ['combinations', combinations(n, k), `C(${n}, ${k})`],
        ['permutationsRepeat', permutationsRepeat(n, k), `${n}^${k}`],
        ['combinationsRepeat', combinationsRepeat(n, k), `C(${n}+${k}−1, ${k})`],
      ];
      const table = h('table.tbl', {},
        h('thead', {}, h('tr', {},
          h('th', { text: t('comb.col.what') }),
          h('th', { text: t('comb.col.formula') }),
          h('th', { text: t('comb.col.value') }))),
        h('tbody', {}, ...rows.map(([id, value, formula]) => h('tr', {},
          h('td', { text: t(`comb.row.${id}`) }),
          h('td.mono', { text: formula }),
          h('td.mono', { text: value === null ? t('comb.tooLarge') : bigText(value) }),
        ))));
      const line = bigLine();
      const c = combinations(n, k);
      line.textContent = c === null ? t('comb.tooLarge') : bigText(c);
      countOut.append(
        line,
        h('span.chip.accent', { text: t('comb.combinationsChip', { n: num(n), k: num(k) }) }),
        h('div.scroll-x', {}, table),
        h('p', { style: { fontSize: '12px', color: 'var(--fg-dim)', margin: '0' }, text: t('comb.exactHint', { max: num(MAX_FACTORIAL) }) }),
        h('button.btn.sm.ghost', {
          type: 'button',
          text: t('ui.copy'),
          onclick: () => copy(rows.map(([id, v, f]) => `${t(`comb.row.${id}`)}\t${f}\t${v === null ? '-' : v}`).join('\n')),
        }),
      );
    };

    /* -------------------------------- Loterie -------------------------------- */
    const lotOut = h('div.stack');
    card('lottery', t('comb.lottery.title'), [
      h('div.row', { style: { gap: 'var(--sp-3)', alignItems: 'flex-end' } },
        h('div', { style: { flex: '1', minWidth: '110px' } }, field(t('comb.lottery.pool'), input('n', '49'))),
        h('div', { style: { flex: '1', minWidth: '110px' } }, field(t('comb.lottery.picks'), input('k', '6'))),
      ),
    ], lotOut);

    const renderLottery = () => {
      lotOut.replaceChildren();
      const n = parseNum(s.n); const k = parseNum(s.k);
      const r = lottery({ n: Number.isInteger(n) ? n : NaN, k: Number.isInteger(k) ? k : NaN });
      if (!r.ok) { lotOut.appendChild(h('p.note', { text: t(`comb.err.${r.reason}`) })); return; }
      const top = r.ranks[0];
      const line = bigLine();
      line.textContent = oneIn(top.probability);
      const table = h('table.tbl', {},
        h('thead', {}, h('tr', {},
          h('th', { text: t('comb.col.matched') }),
          h('th', { text: t('comb.col.ways') }),
          h('th', { text: t('comb.col.probability') }),
          h('th', { text: t('comb.col.oneIn') }))),
        h('tbody', {}, ...r.ranks.map((x) => h('tr', {},
          h('td.mono', { text: num(x.matched) }),
          h('td.mono', { text: bigText(x.ways) }),
          h('td.mono', { text: prob(x.probability) }),
          h('td.mono', { text: x.oneIn === null ? '-' : num(Math.round(x.oneIn)) }),
        ))));
      lotOut.append(
        line,
        h('div.row', {},
          h('span.chip.accent', { text: t('comb.lottery.total', { n: bigText(r.total) }) }),
          h('span.chip.warn', { text: t('comb.lottery.warn') }),
        ),
        h('div.scroll-x', {}, table),
      );
    };

    /* ------------------------- Au moins un succès ------------------------- */
    const chanceOut = h('div.stack');
    card('chance', t('comb.chance.title'), [
      h('div.row', { style: { gap: 'var(--sp-3)', alignItems: 'flex-end' } },
        h('div', { style: { flex: '1', minWidth: '130px' } },
          field(t('comb.chance.p'), input('p', '1', '%'), t('comb.chance.pHint'))),
        h('div', { style: { flex: '1', minWidth: '130px' } },
          field(t('comb.chance.trials'), input('trials', '100'))),
      ),
      h('div.row', { style: { gap: 'var(--sp-3)', alignItems: 'flex-end' } },
        h('div', { style: { flex: '1', minWidth: '130px' } },
          field(t('comb.chance.space'), input('space', '365'), t('comb.chance.spaceHint'))),
        h('div', { style: { flex: '1', minWidth: '130px' } },
          field(t('comb.chance.draws'), input('draws', '23'))),
      ),
    ], chanceOut);

    const renderChance = () => {
      chanceOut.replaceChildren();
      const p = parseNum(s.p); const trials = parseNum(s.trials);
      const line = bigLine();
      const r = atLeastOne({
        p: p === null ? NaN : p / 100,
        trials: Number.isInteger(trials) ? trials : NaN,
      });
      if (!r.ok) {
        line.textContent = '-';
        chanceOut.append(line, h('p.note', { text: t(`comb.err.${r.reason}`) }));
      } else {
        line.textContent = prob(r.probability);
        chanceOut.append(
          line,
          h('code', {
            style: { display: 'block', fontSize: '13.5px', color: 'var(--fg-muted)' },
            text: `1 − (1 − ${num(p / 100)})^${num(trials)} = ${num(Number(r.probability.toPrecision(6)))}`,
          }),
          h('div.row', {},
            h('span.chip', { text: t('comb.chance.expected', { n: num(Number(r.expected.toPrecision(4))) }) }),
            r.trialsForHalf !== null
              ? h('span.chip.accent', { text: t('comb.chance.half', { n: num(r.trialsForHalf) }) })
              : null,
          ),
        );
      }

      const space = parseNum(s.space); const draws = parseNum(s.draws);
      const col = collision({
        n: Number.isInteger(space) ? space : NaN,
        k: Number.isInteger(draws) ? draws : NaN,
      });
      chanceOut.append(h('div.stack.tight', {},
        h('h4', { text: t('comb.chance.collisionTitle'), style: { margin: 'var(--sp-3) 0 0', fontSize: '14px' } }),
        col.ok
          ? h('div.row', {},
            h('span.chip.accent', { text: t('comb.chance.collision', { n: prob(col.probability) }) }),
            h('span.chip', { text: t('comb.chance.collisionHint') }))
          : h('p.note', { text: t('comb.err.range') }),
      ));
    };

    const renderers = { count: renderCount, lottery: renderLottery, chance: renderChance };

    render = () => {
      for (const { key, el } of fields) if (document.activeElement !== el) el.value = s[key];
      const mode = MODES.includes(s.mode) ? s.mode : 'count';
      renderers[mode]();
    };

    const ICONS = { count: 'hash', lottery: 'dice', chance: 'percent' };
    const initial = s.mode;
    const wb = mathWorkbench('combinatorics', {
      calcs: cards.map((c) => ({
        id: c.mode, label: c.title, tab: t(`comb.tab.${c.mode}`), icon: ICONS[c.mode],
        inputs: c.controls, result: [c.body],
      })),
      help: [note(t('comb.hint')), note(t('math.privacy'))],
      onSelect: (mode) => { if (MODES.includes(mode) && s.mode !== mode) { s.mode = mode; render(); } },
    });
    wb.select(MODES.includes(initial) ? initial : 'count');
    root.append(wb.el);

    render();
  },
};
