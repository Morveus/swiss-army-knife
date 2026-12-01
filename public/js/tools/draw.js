import { h, field, copy, download, toast, segmented, toggleRow } from '../ui.js';
import { store } from '../store.js';
import {
  parseList, shuffle, drawItems, randomInt,
  randomInRange, flipCoins, makeGroups,
  MAX_ITEMS, MAX_ITEM_LEN,
} from '../lib/draw.js';
import { seededRand, normalizeSeed, nextSeed } from '../lib/prng.js';
import { parseExpr, rollAll, exprLabel, distribution, TRAY } from '../lib/dice.js';
import { t, num } from '../i18n.js';
import { workbench } from '../workbench.js';

/* The history is the history *of the session*: it lives in this closure and
   dies with the tab. A draw can be a decision someone would rather not leave
   written down on the machine, and nothing about it is worth persisting. The
   inputs (the list, the settings) are persisted, like everywhere else. */
const MAX_HISTORY = 50;

const MODES = ['list', 'dice', 'coin', 'range', 'shuffle', 'groups'];

const SVG = 'http://www.w3.org/2000/svg';

export default {
  id: 'draw',
  mount(root) {
    const { s } = store('tool.draw', {
      mode: 'list',
      list: '',
      separator: 'lines',
      dedupe: false,
      count: 1,
      replacement: false,
      dice: '2d6',
      coins: 1,
      min: 1,
      max: 100,
      rangeCount: 1,
      unique: false,
      groupMode: 'groups',
      groupN: 2,
      seed: '',
    });
    if (!MODES.includes(s.mode)) s.mode = 'list';
    if (typeof s.seed !== 'string') s.seed = '';

    const history = [];
    const panel = h('div.stack');
    const out = h('div.stack.tight');
    const info = h('div.row');
    const historyBox = h('div.stack.tight');

    /* ------------------------------- Seed -------------------------------- */

    /* An empty seed keeps the cryptographic draw, which stays the default of
       the whole application. A filled one swaps in the generator of
       `lib/prng.js`, built afresh at every draw so that the same seed always
       gives the same result — that being the entire point.

       Nothing about it is hidden: the banner says, in as many words, that a
       reproducible draw is not a secret draw. Someone who has the seed has the
       sequence, and a table sharing a seed to replay a round has to know it. */
    const seedInput = h('input', {
      type: 'text', maxlength: '200', value: s.seed,
      placeholder: t('draw.seed.placeholder'), spellcheck: 'false',
    });
    const seedNote = h('p.note');
    let lastRun = null;

    const source = () => (s.seed ? seededRand(s.seed) : randomInt);

    const paintSeed = () => {
      seedNote.textContent = s.seed ? t('draw.seed.on', { seed: s.seed }) : t('draw.seed.off');
      seedNote.classList.toggle('warn', !!s.seed);
    };

    seedInput.addEventListener('input', () => {
      s.seed = normalizeSeed(seedInput.value);
      paintSeed();
    });

    const again = () => { if (lastRun) lastRun(); else toast(t('draw.nothingYet'), 'err'); };
    const bumpSeed = () => {
      if (!s.seed) { toast(t('draw.seed.needSeed'), 'err'); return; }
      s.seed = nextSeed(s.seed);
      seedInput.value = s.seed;
      paintSeed();
      again();
    };

    const seedBox = h('div.stack', {},
        field(t('draw.seed.label'), seedInput, t('draw.seed.hint')),
        h('div.row', { style: { flexWrap: 'wrap' } },
          h('button.btn.sm', { type: 'button', icon: 'refresh', onclick: again }, t('draw.seed.replay')),
          h('button.btn.sm', { type: 'button', icon: 'forward', onclick: bumpSeed }, t('draw.seed.next')),
          h('button.btn.sm.ghost', {
            type: 'button', icon: 'x',
            onclick: () => { s.seed = ''; seedInput.value = ''; paintSeed(); },
          }, t('draw.seed.clear'))),
        seedNote);

    /* ------------------------------ History ------------------------------ */
    const remember = (label, values) => {
      history.unshift({ label, values, at: new Date(), seed: s.seed });
      if (history.length > MAX_HISTORY) history.length = MAX_HISTORY;
      renderHistory();
    };

    const timeOf = (d) => {
      try { return d.toLocaleTimeString(); } catch { return ''; }
    };

    const renderHistory = () => {
      if (!history.length) {
        historyBox.replaceChildren(h('p', { style: { color: 'var(--fg-dim)', fontSize: '13px' }, text: t('draw.historyEmpty') }));
        return;
      }
      historyBox.replaceChildren(...history.map((entry) => h('div.row', { style: { gap: 'var(--sp-2)', alignItems: 'baseline' } },
        h('span.chip', { text: entry.label }),
        entry.seed ? h('span.chip.warn', { text: entry.seed }) : null,
        h('code', { text: entry.values.join(' · '), style: { flex: '1', overflowWrap: 'anywhere', fontSize: '13px' } }),
        h('span', { text: timeOf(entry.at), style: { color: 'var(--fg-dim)', fontSize: '12px', fontVariantNumeric: 'tabular-nums' } }),
        h('button.btn.sm.ghost.icon', { type: 'button', icon: 'copy', title: t('ui.copy'), onclick: () => copy(entry.values.join('\n')) }),
      )));
    };

    /* ------------------------------- Output ------------------------------- */
    let lastLines = [];

    const showError = (err) => {
      lastLines = [];
      out.replaceChildren(h('div.out.err', { text: err && err.message ? err.message : String(err) }));
    };

    const showValues = (values, { label, big = false } = {}) => {
      lastLines = values.map(String);
      out.replaceChildren(...values.map((v, i) => h('div.row', { style: { gap: 'var(--sp-2)' } },
        h('span.chip.accent', { text: String(i + 1) }),
        h('code', {
          text: String(v),
          style: {
            flex: '1', overflowWrap: 'anywhere',
            fontSize: big ? 'clamp(20px, 5vw, 34px)' : '15px',
            fontWeight: big ? '700' : '500',
          },
        }),
      )));
      if (label) remember(label, lastLines);
    };

    const showGroups = (groups, label) => {
      lastLines = groups.map((g, i) => `${t('draw.groups.team', { n: i + 1 })}: ${g.join(', ')}`);
      out.replaceChildren(h('div.grid2', {}, ...groups.map((g, i) => h('section.card', {},
        h('div.card-body.stack.tight', {},
          h('div.row', {},
            h('strong', { text: t('draw.groups.team', { n: i + 1 }) }),
            h('span.chip', { text: t('draw.groups.members', { n: g.length }), style: { marginLeft: 'auto' } })),
          ...g.map((x) => h('code', { text: x, style: { overflowWrap: 'anywhere', fontSize: '13.5px' } })),
        )))));
      remember(label, [t('draw.groups.summary', { n: groups.length, sizes: groups.map((g) => g.length).join('/') })]);
    };

    /* -------------------------------- List -------------------------------- */
    const listInput = h('textarea', {
      rows: '8', spellcheck: 'false', value: s.list,
      placeholder: t('draw.listPlaceholder'),
    });
    listInput.addEventListener('input', () => { s.list = listInput.value; refreshInfo(); });

    const currentList = () => parseList(s.list, { separator: s.separator, dedupe: s.dedupe });

    const refreshInfo = () => {
      const { items, truncated, cut } = currentList();
      /* `replaceChildren` is not `h()`: a null slipped in there would become the
         text "null". Everything conditional is filtered out beforehand. */
      info.replaceChildren(...[
        h('span.chip', { text: t('draw.itemsCount', { n: num(items.length) }) }),
        truncated ? h('span.chip.warn', { text: t('draw.truncated', { n: num(MAX_ITEMS) }) }) : null,
        cut ? h('span.chip.warn', { text: t('draw.cutEntries', { n: num(cut), len: num(MAX_ITEM_LEN) }) }) : null,
      ].filter(Boolean));
    };

    const numberInput = (key, min, max, onchange) => {
      const i = h('input', { type: 'number', min: String(min), max: String(max), value: String(s[key]) });
      i.addEventListener('input', () => { s[key] = Number(i.value) || min; onchange?.(); });
      return i;
    };

    const listPanel = () => {
      const sep = h('select', {}, ...[
        ['lines', t('draw.sep.lines')], ['commas', t('draw.sep.commas')], ['spaces', t('draw.sep.spaces')],
      ].map(([v, label]) => h('option', { value: v, text: label, selected: s.separator === v })));
      sep.addEventListener('change', () => { s.separator = sep.value; refreshInfo(); });

      const run = () => {
        try {
          const { items } = currentList();
          const values = drawItems(items, s.count, { replacement: s.replacement }, source());
          showValues(values, { label: t('draw.label.pick', { n: values.length }), big: values.length === 1 });
        } catch (e) { showError(e); }
      };
      lastRun = run;

      return h('div.stack', {},
        field(t('draw.list'), listInput),
        h('div.grid3', {},
          field(t('draw.separator'), sep),
          field(t('draw.count'), numberInput('count', 1, 1000)),
        ),
        h('div.row', {},
          toggleRow(t('draw.dedupe'), s, 'dedupe', refreshInfo),
          toggleRow(t('draw.replacement'), s, 'replacement'),
        ),
        info,
        h('div.row', {}, h('button.btn.primary', { type: 'button', icon: 'dice', onclick: run }, t('draw.pick'))),
      );
    };

    /* -------------------------------- Dice -------------------------------- */

    /* The full notation of `lib/dice.js`: keep and drop, advantage,
       explosions, counted successes, several rolls at once. The detail of each
       die is shown, discarded dice included and struck through where they
       fell: a total on its own settles nothing, and a table that cannot see
       which die was dropped does not believe the total. */
    const dicePanel = () => {
      const notation = h('input', {
        type: 'text', maxlength: '40', value: s.dice, placeholder: '4d6kh3',
        spellcheck: 'false', autocapitalize: 'off', autocomplete: 'off',
      });
      notation.addEventListener('input', () => { s.dice = notation.value; });

      const chart = h('div.bg-chart');

      const dieRow = (roll) => h('div.row', { style: { flexWrap: 'wrap', gap: 'var(--sp-1)' } },
        ...roll.dice.slice(0, 120).map((d) => h('span', {
          class: `bg-die${d.kept ? '' : ' dropped'}${d.exploded ? ' boom' : ''}`,
          text: d.rolls.length > 1 ? `${d.value} (${d.rolls.join('+')})` : String(d.value),
        })),
        roll.dice.length > 120 ? h('span.chip', { text: t('draw.dice.more', { n: num(roll.dice.length - 120) }) }) : null);

      const run = () => {
        try {
          const spec = parseExpr(s.dice);
          const rolls = rollAll(spec, source());
          const label = exprLabel(spec);
          lastLines = rolls.map((r) => String(r.total));
          out.replaceChildren(
            h('div.bg-big', {
              text: rolls.length === 1 ? String(rolls[0].total) : rolls.map((r) => r.total).join(' · '),
              style: { fontSize: rolls.length === 1 ? 'clamp(40px, 14vw, 120px)' : 'clamp(22px, 6vw, 48px)' },
            }),
            ...rolls.slice(0, 20).map((roll) => h('div.stack.tight', {},
              dieRow(roll),
              h('p.note', {
                text: spec.success
                  ? t('draw.dice.successes', { n: num(roll.successes), total: num(roll.dice.length) })
                  : t('draw.dice.detail', {
                    sum: num(roll.sum),
                    mod: roll.modifier >= 0 ? `+${roll.modifier}` : String(roll.modifier),
                    total: num(roll.total),
                  }),
              }),
              roll.explodeCapped ? h('p.note.warn', { text: t('draw.dice.capped') }) : null)),
          );
          remember(label, lastLines);
        } catch (e) { showError(e); }
      };
      lastRun = run;

      const drawChart = () => {
        try {
          const spec = parseExpr(s.dice);
          const dist = distribution(spec, {}, randomInt);
          const w = 520;
          const hgt = 160;
          const peak = dist.bars.reduce((m, b) => Math.max(m, b.share), 0) || 1;
          const step = w / Math.max(1, dist.bars.length);
          const svg = document.createElementNS(SVG, 'svg');
          svg.setAttribute('viewBox', `0 0 ${w} ${hgt + 22}`);
          svg.setAttribute('role', 'img');
          svg.setAttribute('aria-label', t('draw.dice.distributionOf', { expr: exprLabel(spec) }));
          dist.bars.forEach((b, i) => {
            const bar = document.createElementNS(SVG, 'rect');
            const bh = Math.max(1, (b.share / peak) * hgt);
            bar.setAttribute('x', String(i * step + step * 0.12));
            bar.setAttribute('y', String(hgt - bh));
            bar.setAttribute('width', String(Math.max(1, step * 0.76)));
            bar.setAttribute('height', String(bh));
            bar.setAttribute('class', 'bg-bar');
            svg.appendChild(bar);
          });
          /* Only the ends and the peak are labelled: a hundred numbers under a
             histogram is a hundred numbers nobody reads. */
          const mark = (value, x) => {
            const text = document.createElementNS(SVG, 'text');
            text.setAttribute('x', String(x));
            text.setAttribute('y', String(hgt + 16));
            text.setAttribute('class', 'bg-bar-label');
            text.setAttribute('text-anchor', 'middle');
            text.textContent = String(value);
            svg.appendChild(text);
          };
          const top = dist.bars.reduce((best, b) => (b.share > best.share ? b : best), dist.bars[0]);
          mark(dist.min, step * 0.5);
          if (top && top.value !== dist.min && top.value !== dist.max) {
            mark(top.value, (dist.bars.indexOf(top) + 0.5) * step);
          }
          mark(dist.max, w - step * 0.5);
          chart.replaceChildren(
            svg,
            h('p.note', { text: t('draw.dice.distributionNote', { n: num(dist.samples), mean: dist.mean.toFixed(2) }) }),
          );
        } catch (e) {
          chart.replaceChildren(h('div.out.err', { text: e.message }));
        }
      };

      const preset = (label) => h('button.btn.sm.ghost', {
        type: 'button', onclick: () => { s.dice = label; notation.value = label; run(); },
      }, label);

      const trayButton = (faces) => h('button.btn.bg-die-btn', {
        type: 'button',
        onclick: () => { s.dice = `d${faces}`; notation.value = s.dice; run(); },
      }, `d${faces}`);

      return h('div.stack', {},
        field(t('draw.dice.notation'), notation, t('draw.dice.hint')),
        h('div.bg-tray', {}, ...TRAY.map(trayButton)),
        h('div.row', { style: { flexWrap: 'wrap' } },
          ...['2d6', '4d6kh3', '2d20kh1', '2d20kl1', 'd6!', '10d10>7', '3x d20'].map(preset)),
        h('div.row', { style: { flexWrap: 'wrap' } },
          h('button.btn.primary', { type: 'button', icon: 'dice', onclick: run }, t('draw.dice.roll')),
          h('button.btn.ghost', { type: 'button', icon: 'activity', onclick: drawChart }, t('draw.dice.distribution'))),
        chart,
      );
    };

    /* -------------------------------- Coin -------------------------------- */
    const coinPanel = () => {
      const run = () => {
        try {
          const { flips, heads, tails } = flipCoins(s.coins, source());
          const faces = flips.map((f) => (f ? t('draw.coin.heads') : t('draw.coin.tails')));
          lastLines = faces;
          out.replaceChildren(...[
            h('div.bg-big', {
              text: faces.length === 1 ? faces[0] : t('draw.coin.tally', { heads: num(heads), tails: num(tails) }),
              style: { fontSize: 'clamp(28px, 9vw, 88px)' },
            }),
            faces.length > 1 ? h('div.row', { style: { flexWrap: 'wrap', gap: 'var(--sp-1)' } },
              ...faces.slice(0, 200).map((f) => h('span.chip', { text: f }))) : null,
          ].filter(Boolean));
          remember(t('draw.label.coin'), faces.length === 1 ? faces : [t('draw.coin.tally', { heads: num(heads), tails: num(tails) })]);
        } catch (e) { showError(e); }
      };
      lastRun = run;

      return h('div.stack', {},
        h('div.grid3', {}, field(t('draw.coin.count'), numberInput('coins', 1, 1000))),
        h('div.row', {}, h('button.btn.primary', { type: 'button', icon: 'refresh', onclick: run }, t('draw.coin.flip'))),
      );
    };

    /* ------------------------------- Range -------------------------------- */
    const rangePanel = () => {
      const run = () => {
        try {
          const values = randomInRange(s.min, s.max, s.rangeCount, { unique: s.unique }, source());
          showValues(values.map((v) => num(v)), {
            label: t('draw.label.range', { min: num(Math.floor(Number(s.min))), max: num(Math.floor(Number(s.max))) }),
            big: values.length === 1,
          });
        } catch (e) { showError(e); }
      };
      lastRun = run;

      return h('div.stack', {},
        h('div.grid3', {},
          field(t('draw.range.min'), numberInput('min', -9007199254740991, 9007199254740991)),
          field(t('draw.range.max'), numberInput('max', -9007199254740991, 9007199254740991)),
          field(t('draw.count'), numberInput('rangeCount', 1, 1000)),
        ),
        h('div.row', {}, toggleRow(t('draw.range.unique'), s, 'unique')),
        h('div.row', {}, h('button.btn.primary', { type: 'button', icon: 'dice', onclick: run }, t('draw.range.draw'))),
      );
    };

    /* ------------------------------ Shuffle ------------------------------- */
    const shufflePanel = () => {
      const run = () => {
        try {
          const { items } = currentList();
          if (!items.length) throw new Error(t('draw.err.emptyList'));
          showValues(shuffle(items, source()), { label: t('draw.label.shuffle', { n: items.length }) });
        } catch (e) { showError(e); }
      };
      lastRun = run;

      return h('div.stack', {},
        field(t('draw.list'), listInput),
        info,
        h('div.row', {},
          toggleRow(t('draw.dedupe'), s, 'dedupe', refreshInfo),
          h('button.btn.primary', { type: 'button', icon: 'refresh', onclick: run, style: { marginLeft: 'auto' } }, t('draw.shuffle.run'))),
      );
    };

    /* ------------------------------- Groups ------------------------------- */
    const groupsPanel = () => {
      const modeSel = segmented([
        { value: 'groups', label: t('draw.groups.byCount') },
        { value: 'size', label: t('draw.groups.bySize') },
      ], s.groupMode, (v) => { s.groupMode = v; });

      const run = () => {
        try {
          const { items } = currentList();
          const groups = makeGroups(items, { mode: s.groupMode, n: s.groupN }, source());
          showGroups(groups, t('draw.label.groups', { n: groups.length }));
        } catch (e) { showError(e); }
      };
      lastRun = run;

      return h('div.stack', {},
        field(t('draw.list'), listInput),
        h('div.grid2', {},
          field(t('draw.groups.mode'), modeSel),
          field(t('draw.groups.n'), numberInput('groupN', 1, 500)),
        ),
        info,
        h('div.row', {}, h('button.btn.primary', { type: 'button', icon: 'checklist', onclick: run }, t('draw.groups.make'))),
      );
    };

    const PANELS = {
      list: listPanel, dice: dicePanel, coin: coinPanel,
      range: rangePanel, shuffle: shufflePanel, groups: groupsPanel,
    };

    const showPanel = () => {
      lastRun = null;
      panel.replaceChildren(PANELS[s.mode]());
      /* Nothing drawn yet: the work area invites to run the current mode. */
      out.replaceChildren(h('button.wb-empty', { type: 'button', onclick: again },
        h('span.wb-empty-icon', { icon: 'dice' }), h('span', { text: t(`draw.mode.${s.mode}`) })));
      lastLines = [];
      refreshInfo();
    };

    const tabs = segmented(MODES.map((m) => ({ value: m, label: t(`draw.mode.${m}`) })), s.mode, (v) => {
      s.mode = v; showPanel();
    });

    const wb = workbench({
      id: 'draw',
      railWidth: 340,
      sections: [
        { id: 'input', label: t('wb.sec.input'), icon: 'dice', body: [tabs, panel] },
        { id: 'seed', label: t('draw.seed.title'), icon: 'key', body: seedBox },
        { id: 'history', label: t('wb.sec.history'), icon: 'clock', body: [
          h('div.row', {}, h('button.btn.sm.ghost', {
            type: 'button', icon: 'trash',
            style: { marginLeft: 'auto' },
            onclick: () => { history.length = 0; renderHistory(); },
          }, t('draw.clearHistory'))),
          historyBox,
        ] },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: h('p.note', { text: t('draw.note') }) },
      ],
      actions: [
        h('button.btn.ghost', { type: 'button', icon: 'copy', onclick: () => (lastLines.length ? copy(lastLines.join('\n')) : toast(t('draw.nothingYet'), 'err')) }, t('draw.copyResult')),
        h('button.btn.ghost', {
          type: 'button', icon: 'download',
          onclick: () => (lastLines.length ? download(t('draw.filename'), lastLines.join('\n'), 'text/plain') : toast(t('draw.nothingYet'), 'err')),
        }, t('draw.export')),
      ],
      stage: out,
      stageScroll: 'scroll',
    });
    root.append(wb.el);

    showPanel();
    paintSeed();
    renderHistory();
  },
};
