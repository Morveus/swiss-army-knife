/* Décibels : addition de niveaux, atténuation, rapports, échelles.

   Le calcul est dans `lib/decibels.js`. Les repères de niveaux sont affichés
   comme des ordres de grandeur, et l'outil le dit : ce ne sont pas des seuils
   réglementaires. */

import { h, field, segmented, copy } from '../ui.js';
import { mathWorkbench, note } from '../math-ui.js';
import { store } from '../store.js';
import { t, num } from '../i18n.js';
import { parseNum, splitList, MAX_INPUT_LENGTH } from '../lib/numparse.js';
import {
  sumLevels, averageLevels, subtractLevels, distanceAttenuation,
  powerRatio, voltageRatio, fromDb, convertScale,
  LANDMARKS, SCALES, MAX_SOURCES,
} from '../lib/decibels.js';

const MODES = ['sum', 'distance', 'ratio', 'scales'];

const db = (n) => (Number.isFinite(n) ? `${num(Number(n.toFixed(2)))} dB` : '-');

export default {
  id: 'decibels',
  mount(root) {
    const { s } = store('tool.decibels', {
      mode: 'sum',
      levels: '60 60',
      total: '63', background: '60',
      level: '90', from: '1', to: '10',
      p1: '1', p2: '2', v1: '1', v2: '2', dbValue: '6',
      scaleValue: '4', scaleFrom: 'dBu', scaleTo: 'dBV', headroom: '18', impedance: '600',
    });
    if (!MODES.includes(s.mode)) s.mode = 'sum';
    if (!SCALES.includes(s.scaleFrom)) s.scaleFrom = 'dBu';
    if (!SCALES.includes(s.scaleTo)) s.scaleTo = 'dBV';
    for (const key of Object.keys(s)) {
      if (['mode', 'scaleFrom', 'scaleTo'].includes(key)) continue;
      s[key] = typeof s[key] === 'string' ? s[key].slice(0, 256) : '';
    }

    let render = () => {};
    const input = (key, placeholder, suffix = '') => {
      const el = h('input', {
        type: 'text', inputmode: 'decimal', spellcheck: 'false', autocomplete: 'off',
        maxlength: String(MAX_INPUT_LENGTH), placeholder, value: s[key],
      });
      el.style.fontVariantNumeric = 'tabular-nums';
      el.style.flex = '1';
      el.style.minWidth = '0';
      el.addEventListener('input', () => { s[key] = el.value; render(); });
      if (!suffix) return el;
      return h('div.row', { style: { gap: 'var(--sp-2)', alignItems: 'center', flexWrap: 'nowrap' } },
        el, h('span', { text: suffix, style: { color: 'var(--fg-muted)', fontWeight: '600' } }));
    };

    const cards = [];
    // Chaque mode est un menu de l'établi : ses champs à gauche, son résultat à droite.
    const card = (mode, title, controls, body) => { cards.push({ mode, title, controls, body }); };

    const bigLine = () => h('div', {
      style: {
        fontSize: 'clamp(26px, 5vw, 42px)', fontWeight: '750', letterSpacing: '-.03em',
        fontVariantNumeric: 'tabular-nums',
      },
    });

    /* ---------------------------- Addition de niveaux ---------------------------- */
    const sumOut = h('div.stack');
    const levelsInput = h('textarea', { rows: '2', spellcheck: 'false', maxlength: '256', placeholder: '60 60' });
    levelsInput.value = s.levels;
    levelsInput.style.fontFamily = 'var(--font-mono)';
    levelsInput.addEventListener('input', () => { s.levels = levelsInput.value; render(); });
    card('sum', t('db.sum.title'), [
      field(t('db.sum.levels'), levelsInput, t('db.sum.levelsHint', { max: num(MAX_SOURCES) })),
      h('div.row', { style: { gap: 'var(--sp-3)', alignItems: 'flex-end' } },
        h('div', { style: { flex: '1', minWidth: '120px' } }, field(t('db.sub.total'), input('total', '63', 'dB'))),
        h('div', { style: { flex: '1', minWidth: '120px' } }, field(t('db.sub.background'), input('background', '60', 'dB'))),
      ),
    ], sumOut);

    const renderSum = () => {
      sumOut.replaceChildren();
      const tokens = splitList(s.levels, { maxLength: 256, maxItems: MAX_SOURCES });
      const levels = tokens.map(parseNum);
      const line = bigLine();
      if (!levels.length || levels.some((x) => x === null)) {
        line.textContent = '-';
        sumOut.append(line, h('p.note', { text: t('db.err.levels') }));
      } else {
        const r = sumLevels(levels);
        const avg = averageLevels(levels);
        if (!r.ok) {
          line.textContent = '-';
          sumOut.append(line, h('p.note', { text: t(`db.err.${r.reason}`) }));
        } else {
          line.textContent = db(r.level);
          sumOut.append(
            line,
            h('code', {
              style: { display: 'block', fontSize: '13.5px', color: 'var(--fg-muted)', overflowWrap: 'anywhere' },
              text: `10 log₁₀(${levels.map((l) => `10^(${num(l)}/10)`).join(' + ')}) = ${num(Number(r.level.toFixed(3)))} dB`,
            }),
            h('div.row', {},
              h('span.chip.accent', { text: t('db.chip.gain', { n: db(r.gainOverLoudest) }) }),
              h('span.chip', { text: t('db.chip.loudest', { n: db(r.loudest) }) }),
              h('span.chip', { text: t('db.chip.average', { n: db(avg.level) }) }),
              h('span.chip', { text: t('db.chip.sources', { n: num(r.count) }) }),
            ),
            h('button.btn.sm.ghost', { type: 'button', text: t('ui.copy'), onclick: () => copy(db(r.level)) }),
          );
        }
      }

      const total = parseNum(s.total); const background = parseNum(s.background);
      const sub = subtractLevels({ total: total ?? NaN, background: background ?? NaN });
      sumOut.append(h('div.stack.tight', {},
        h('h4', { text: t('db.sub.title'), style: { margin: 'var(--sp-3) 0 0', fontSize: '14px' } }),
        sub.ok
          ? h('div.row', {},
            h('span.chip.accent', { text: t('db.sub.result', { n: db(sub.level) }) }),
            sub.unreliable ? h('span.chip.warn', { text: t('db.sub.unreliable') }) : null)
          : h('p.note', { text: t(`db.err.${sub.reason}`) }),
      ));
    };

    /* -------------------------------- Distance -------------------------------- */
    const distOut = h('div.stack');
    card('distance', t('db.dist.title'), [
      h('div.row', { style: { gap: 'var(--sp-3)', alignItems: 'flex-end' } },
        h('div', { style: { flex: '1', minWidth: '110px' } }, field(t('db.dist.level'), input('level', '90', 'dB'))),
        h('div', { style: { flex: '1', minWidth: '110px' } }, field(t('db.dist.from'), input('from', '1', 'm'))),
        h('div', { style: { flex: '1', minWidth: '110px' } }, field(t('db.dist.to'), input('to', '10', 'm'))),
      ),
    ], distOut);

    const renderDistance = () => {
      distOut.replaceChildren();
      const r = distanceAttenuation({
        level: parseNum(s.level) ?? NaN,
        from: parseNum(s.from) ?? NaN,
        to: parseNum(s.to) ?? NaN,
      });
      const line = bigLine();
      if (!r.ok) { line.textContent = '-'; distOut.append(line, h('p.note', { text: t(`db.err.${r.reason}`) })); return; }
      line.textContent = db(r.level);
      distOut.append(
        line,
        h('code', {
          style: { display: 'block', fontSize: '13.5px', color: 'var(--fg-muted)' },
          text: `${num(parseNum(s.level))} − 20 log₁₀(${num(parseNum(s.to))} / ${num(parseNum(s.from))}) = ${num(Number(r.level.toFixed(3)))} dB`,
        }),
        h('div.row', {},
          h('span.chip.accent', { text: t('db.dist.attenuation', { n: db(r.attenuation) }) }),
          h('span.chip', { text: t('db.dist.doublings', { n: num(Number(r.doublings.toFixed(2))) }) }),
        ),
        h('p', { style: { margin: '0', fontSize: '12px', color: 'var(--fg-dim)' }, text: t('db.dist.hint') }),
      );
    };

    /* --------------------------------- Rapports --------------------------------- */
    const ratioOut = h('div.stack');
    card('ratio', t('db.ratio.title'), [
      h('div.row', { style: { gap: 'var(--sp-3)', alignItems: 'flex-end' } },
        h('div', { style: { flex: '1', minWidth: '110px' } }, field(t('db.ratio.p1'), input('p1', '1'))),
        h('div', { style: { flex: '1', minWidth: '110px' } }, field(t('db.ratio.p2'), input('p2', '2'))),
      ),
      h('div.row', { style: { gap: 'var(--sp-3)', alignItems: 'flex-end' } },
        h('div', { style: { flex: '1', minWidth: '110px' } }, field(t('db.ratio.v1'), input('v1', '1'))),
        h('div', { style: { flex: '1', minWidth: '110px' } }, field(t('db.ratio.v2'), input('v2', '2'))),
      ),
      h('div.row', { style: { gap: 'var(--sp-3)', alignItems: 'flex-end' } },
        h('div', { style: { flex: '1', minWidth: '110px' } }, field(t('db.ratio.db'), input('dbValue', '6', 'dB'))),
      ),
    ], ratioOut);

    const renderRatio = () => {
      ratioOut.replaceChildren();
      const p = powerRatio(parseNum(s.p1) ?? NaN, parseNum(s.p2) ?? NaN);
      const v = voltageRatio(parseNum(s.v1) ?? NaN, parseNum(s.v2) ?? NaN);
      const f = fromDb(parseNum(s.dbValue) ?? NaN);
      ratioOut.append(h('div.scroll-x', {}, h('table.tbl', {}, h('tbody', {},
        h('tr', {},
          h('td', { text: t('db.ratio.powerRow') }),
          h('td.mono', { text: p.ok ? db(p.db) : '-' })),
        h('tr', {},
          h('td', { text: t('db.ratio.voltageRow') }),
          h('td.mono', { text: v.ok ? db(v.db) : '-' })),
        h('tr', {},
          h('td', { text: t('db.ratio.powerFactor') }),
          h('td.mono', { text: f.ok ? `× ${num(Number(f.power.toPrecision(6)))}` : '-' })),
        h('tr', {},
          h('td', { text: t('db.ratio.amplitudeFactor') }),
          h('td.mono', { text: f.ok ? `× ${num(Number(f.amplitude.toPrecision(6)))}` : '-' })),
      ))));
      ratioOut.append(h('p', { style: { margin: '0', fontSize: '12px', color: 'var(--fg-dim)' }, text: t('db.ratio.hint') }));
    };

    /* --------------------------------- Échelles --------------------------------- */
    const scaleOut = h('div.stack');
    const fromSeg = segmented(SCALES.map((x) => ({ value: x, label: x })), s.scaleFrom,
      (x) => { s.scaleFrom = x; render(); });
    const toSeg = segmented(SCALES.map((x) => ({ value: x, label: x })), s.scaleTo,
      (x) => { s.scaleTo = x; render(); });
    card('scales', t('db.scale.title'), [
      h('div.row', { style: { gap: 'var(--sp-3)', alignItems: 'flex-end' } },
        h('div', { style: { flex: '1', minWidth: '110px' } }, field(t('db.scale.value'), input('scaleValue', '4'))),
        h('div', { style: { flex: '1', minWidth: '110px' } }, field(t('db.scale.headroom'), input('headroom', '18', 'dBu'))),
        h('div', { style: { flex: '1', minWidth: '110px' } }, field(t('db.scale.impedance'), input('impedance', '600', 'Ω'))),
      ),
      h('div.stack.tight', {},
        h('span', { text: t('db.scale.from'), style: { fontSize: '12px', color: 'var(--fg-muted)' } }), fromSeg,
        h('span', { text: t('db.scale.to'), style: { fontSize: '12px', color: 'var(--fg-muted)' } }), toSeg),
    ], scaleOut);

    const renderScales = () => {
      scaleOut.replaceChildren();
      const r = convertScale({
        value: parseNum(s.scaleValue) ?? NaN,
        from: s.scaleFrom, to: s.scaleTo,
        headroomDbu: parseNum(s.headroom) ?? NaN,
        impedance: parseNum(s.impedance) ?? NaN,
      });
      const line = bigLine();
      if (!r.ok) { line.textContent = '-'; scaleOut.append(line, h('p.note', { text: t(`db.err.${r.reason}`) })); return; }
      line.textContent = `${num(Number(r.value.toFixed(3)))} ${s.scaleTo}`;
      scaleOut.append(
        line,
        h('div.row', {},
          h('span.chip.accent', { text: t('db.scale.dbu', { n: num(Number(r.dbu.toFixed(3))) }) }),
          h('span.chip', { text: t('db.scale.volts', { n: num(Number(r.volts.toPrecision(5))) }) }),
        ),
        h('p', { style: { margin: '0', fontSize: '12px', color: 'var(--fg-dim)' }, text: t('db.scale.hint') }),
      );
    };

    const renderers = { sum: renderSum, distance: renderDistance, ratio: renderRatio, scales: renderScales };

    render = () => {
      const mode = MODES.includes(s.mode) ? s.mode : 'sum';
      renderers[mode]();
    };

    /* Les repères, présentés comme tels : des ordres de grandeur. */
    const landmarks = h('div.scroll-x', {}, h('table.tbl', {}, h('tbody', {}, ...LANDMARKS.map((l) => h('tr', {},
      h('td.mono', { text: `${num(l.level)} dB` }),
      h('td', { text: t(`db.landmark.${l.id}`) }),
    )))));

    const ICONS = { sum: 'plus', distance: 'ruler', ratio: 'percent', scales: 'activity' };
    const initial = s.mode;
    const wb = mathWorkbench('decibels', {
      calcs: [
        ...cards.map((c) => ({
          id: c.mode, label: c.title, tab: t(`db.tab.${c.mode}`), icon: ICONS[c.mode],
          inputs: c.controls, result: [c.body],
        })),
        {
          id: 'landmarks', label: t('db.landmarks.title'), tab: t('db.tab.landmarks'), icon: 'book',
          inputs: [note(t('db.landmarks.hint'))], result: [landmarks],
        },
      ],
      help: [note(t('math.privacy'))],
      railWidth: 400,
      onSelect: (mode) => { if (MODES.includes(mode) && s.mode !== mode) { s.mode = mode; render(); } },
    });
    wb.select(MODES.includes(initial) ? initial : 'sum');
    root.append(wb.el);

    render();
  },
};
