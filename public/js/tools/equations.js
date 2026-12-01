/* Équations : second degré avec sa parabole, et système linéaire 2×2.

   La logique est dans `lib/equations.js`, qui rend un `kind` stable — `two`,
   `double`, `complex`, `linear`, `none`, `any`, `unique`, `parallel`,
   `coincident`. Ce module ne fait que traduire ce `kind` et dessiner. Le
   tracé est un SVG construit nœud par nœud, sans ressource externe. */

import { h, field, copy } from '../ui.js';
import { mathWorkbench, note } from '../math-ui.js';
import { store } from '../store.js';
import { t, num } from '../i18n.js';
import { parseNum, MAX_INPUT_LENGTH } from '../lib/numparse.js';
import {
  quadratic, linear2x2, rootText, parabolaPoints, parabolaWindow,
} from '../lib/equations.js';

const SVG = 'http://www.w3.org/2000/svg';
const MODES = ['quadratic', 'system'];

const fmt = (n) => (Number.isFinite(n) ? num(Number(n.toFixed(6))) : '-');

/** Un terme signé, pour que l'équation s'écrive « − 3x » et non « + -3x ». */
const term = (n, symbol) => (Number.isFinite(n) && n < 0
  ? `− ${fmt(-n)}${symbol}`
  : `+ ${fmt(n)}${symbol}`);

/** La parabole, ses racines et son sommet, tracés dans une fenêtre calculée. */
function parabolaSvg(coeffs, result) {
  const w = 480; const hgt = 300;
  const win = parabolaWindow(result, coeffs);
  const sx = (x) => (x - win.xMin) / (win.xMax - win.xMin) * w;
  const sy = (y) => hgt - (y - win.yMin) / (win.yMax - win.yMin) * hgt;

  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', `0 0 ${w} ${hgt}`);
  svg.setAttribute('role', 'img');
  svg.style.width = '100%';
  svg.style.display = 'block';
  const title = document.createElementNS(SVG, 'title');
  title.textContent = t('eq.svgTitle');
  svg.appendChild(title);

  const line = (x1, y1, x2, y2, stroke, width, dash) => {
    const el = document.createElementNS(SVG, 'line');
    el.setAttribute('x1', String(x1)); el.setAttribute('y1', String(y1));
    el.setAttribute('x2', String(x2)); el.setAttribute('y2', String(y2));
    el.setAttribute('stroke', stroke); el.setAttribute('stroke-width', String(width));
    if (dash) el.setAttribute('stroke-dasharray', dash);
    return el;
  };

  // Les axes, quand ils tombent dans la fenêtre.
  if (win.yMin < 0 && win.yMax > 0) svg.appendChild(line(0, sy(0), w, sy(0), 'var(--border)', 1));
  if (win.xMin < 0 && win.xMax > 0) svg.appendChild(line(sx(0), 0, sx(0), hgt, 'var(--border)', 1));

  const pts = parabolaPoints(coeffs, win.xMin, win.xMax, 160);
  const path = document.createElementNS(SVG, 'path');
  path.setAttribute('d', pts.map((p, i) => `${i ? 'L' : 'M'} ${sx(p.x).toFixed(2)} ${sy(p.y).toFixed(2)}`).join(' '));
  path.setAttribute('fill', 'none');
  path.setAttribute('stroke', 'var(--accent)');
  path.setAttribute('stroke-width', '2.2');
  svg.appendChild(path);

  const dot = (x, y, fill) => {
    const c = document.createElementNS(SVG, 'circle');
    c.setAttribute('cx', String(sx(x))); c.setAttribute('cy', String(sy(y)));
    c.setAttribute('r', '4.5'); c.setAttribute('fill', fill);
    return c;
  };
  for (const r of result.roots ?? []) if (!r.im) svg.appendChild(dot(r.re, 0, 'var(--accent)'));
  if (result.vertex) svg.appendChild(dot(result.vertex.x, result.vertex.y, 'var(--fg-dim)'));
  return svg;
}

export default {
  id: 'equations',
  mount(root) {
    const { s } = store('tool.equations', {
      mode: 'quadratic',
      a: '1', b: '-3', c: '2',
      sa: '2', sb: '1', se: '5', sc: '1', sd: '-1', sf: '1',
    });
    if (!MODES.includes(s.mode)) s.mode = 'quadratic';
    for (const key of Object.keys(s)) {
      if (key === 'mode') continue;
      s[key] = typeof s[key] === 'string' ? s[key].slice(0, MAX_INPUT_LENGTH) : '';
    }

    let render = () => {};
    const input = (key, placeholder) => {
      const el = h('input', {
        type: 'text', inputmode: 'decimal', spellcheck: 'false', autocomplete: 'off',
        maxlength: String(MAX_INPUT_LENGTH), placeholder, value: s[key],
      });
      el.style.fontVariantNumeric = 'tabular-nums';
      el.addEventListener('input', () => { s[key] = el.value; render(); });
      return el;
    };

    /* ------------------------------ Second degré ------------------------------ */
    const qBig = h('div', {
      style: {
        fontSize: 'clamp(22px, 4vw, 34px)', fontWeight: '750', letterSpacing: '-.02em',
        fontVariantNumeric: 'tabular-nums', overflowWrap: 'anywhere',
      },
    });
    const qChips = h('div.row');
    const qFormula = h('code', {
      style: { display: 'block', fontSize: '13.5px', color: 'var(--fg-muted)', overflowWrap: 'anywhere', lineHeight: '1.6' },
    });
    const qPlot = h('div');

    const quadIn = [
      h('div.row', { style: { gap: 'var(--sp-3)', alignItems: 'flex-end' } },
        h('div', { style: { flex: '1', minWidth: '90px' } }, field('a', input('a', '1'))),
        h('div', { style: { flex: '1', minWidth: '90px' } }, field('b', input('b', '-3'))),
        h('div', { style: { flex: '1', minWidth: '90px' } }, field('c', input('c', '2'))),
      ),
    ];
    const quadOut = [
      h('div.row', { style: { justifyContent: 'space-between', alignItems: 'center' } },
        qBig,
        h('button.btn.sm.ghost.icon', {
          type: 'button', icon: 'copy', title: t('ui.copy'), onclick: () => copy(qFormula.textContent),
        })),
      qChips, qFormula, qPlot,
    ];

    const renderQuad = () => {
      const a = parseNum(s.a); const b = parseNum(s.b); const c = parseNum(s.c);
      qChips.replaceChildren();
      qPlot.replaceChildren();
      const r = quadratic({ a: a ?? NaN, b: b ?? NaN, c: c ?? NaN });
      if (!r.ok) { qBig.textContent = '-'; qFormula.textContent = t('eq.err.missing'); return; }

      const roots = r.roots.map((x) => rootText(x, fmt));
      qBig.textContent = roots.length ? roots.join('   ·   ') : t(`eq.kind.${r.kind}`);
      qChips.append(h('span.chip.accent', { text: t(`eq.kind.${r.kind}`) }));
      if (r.discriminant !== null) {
        qChips.append(h('span.chip', { text: t('eq.discriminant', { n: fmt(r.discriminant) }) }));
      }
      if (r.vertex) {
        qChips.append(h('span.chip', { text: t('eq.vertex', { x: fmt(r.vertex.x), y: fmt(r.vertex.y) }) }));
      }
      if (r.degraded) qChips.append(h('span.chip.warn', { text: t('eq.degraded') }));

      const lines = [`${fmt(a)}x² ${term(b, 'x')} ${term(c, '')} = 0`];
      if (r.discriminant !== null) lines.push(`Δ = ${fmt(b)}² − 4 × ${fmt(a)} × ${fmt(c)} = ${fmt(r.discriminant)}`);
      if (r.canonical) {
        lines.push(t('eq.canonical', {
          a: fmt(r.canonical.a), alpha: fmt(r.canonical.alpha), beta: fmt(r.canonical.beta),
        }));
      }
      for (const [i, txt] of roots.entries()) lines.push(`x${roots.length > 1 ? i + 1 : ''} = ${txt}`);
      qFormula.textContent = lines.join('\n');
      qFormula.style.whiteSpace = 'pre-wrap';

      if (r.vertex) qPlot.appendChild(parabolaSvg({ a, b, c }, r));
    };

    /* --------------------------- Système linéaire --------------------------- */
    const sysBig = h('div', {
      style: {
        fontSize: 'clamp(22px, 4vw, 34px)', fontWeight: '750', letterSpacing: '-.02em',
        fontVariantNumeric: 'tabular-nums',
      },
    });
    const sysChips = h('div.row');
    const sysFormula = h('code', {
      style: { display: 'block', fontSize: '13.5px', color: 'var(--fg-muted)', whiteSpace: 'pre-wrap', lineHeight: '1.6' },
    });

    const eqRow = (k1, k2, k3, labelSuffix) => h('div.row', { style: { gap: 'var(--sp-2)', alignItems: 'flex-end', flexWrap: 'wrap' } },
      h('div', { style: { flex: '1', minWidth: '80px' } }, field(`a${labelSuffix}`, input(k1, '2'))),
      h('span', { text: 'x +', style: { paddingBottom: '10px', color: 'var(--fg-muted)' } }),
      h('div', { style: { flex: '1', minWidth: '80px' } }, field(`b${labelSuffix}`, input(k2, '1'))),
      h('span', { text: 'y =', style: { paddingBottom: '10px', color: 'var(--fg-muted)' } }),
      h('div', { style: { flex: '1', minWidth: '80px' } }, field(`c${labelSuffix}`, input(k3, '5'))),
    );

    const sysIn = [eqRow('sa', 'sb', 'se', '₁'), eqRow('sc', 'sd', 'sf', '₂')];
    const sysOut = [
      h('div.row', { style: { justifyContent: 'space-between', alignItems: 'center' } },
        sysBig,
        h('button.btn.sm.ghost.icon', {
          type: 'button', icon: 'copy', title: t('ui.copy'), onclick: () => copy(sysFormula.textContent),
        })),
      sysChips, sysFormula,
    ];

    const renderSys = () => {
      sysChips.replaceChildren();
      const v = ['sa', 'sb', 'se', 'sc', 'sd', 'sf'].map((k) => parseNum(s[k]) ?? NaN);
      const [a, b, e, c, d, f] = v;
      const r = linear2x2({ a, b, e, c, d, f });
      if (!r.ok) { sysBig.textContent = '-'; sysFormula.textContent = t('eq.err.missing'); return; }
      sysChips.append(h(
        r.kind === 'unique' ? 'span.chip.ok' : r.kind === 'coincident' ? 'span.chip.accent' : 'span.chip.warn',
        { text: t(`eq.kind.${r.kind}`) },
      ));
      sysChips.append(h('span.chip', { text: t('eq.determinant', { n: fmt(r.determinant) }) }));
      sysBig.textContent = r.kind === 'unique'
        ? `x = ${fmt(r.x)}   ·   y = ${fmt(r.y)}`
        : t(`eq.kind.${r.kind}`);
      sysFormula.textContent = [
        `${fmt(a)}x ${term(b, 'y')} = ${fmt(e)}`,
        `${fmt(c)}x ${term(d, 'y')} = ${fmt(f)}`,
        `det = ${fmt(a)} × ${fmt(d)} − ${fmt(b)} × ${fmt(c)} = ${fmt(r.determinant)}`,
        r.kind === 'unique'
          ? `x = ${fmt(r.detX)} ÷ ${fmt(r.determinant)} = ${fmt(r.x)}\ny = ${fmt(r.detY)} ÷ ${fmt(r.determinant)} = ${fmt(r.y)}`
          : t(`eq.explain.${r.kind}`),
      ].join('\n');
    };

    render = () => {
      const mode = MODES.includes(s.mode) ? s.mode : 'quadratic';
      if (mode === 'quadratic') renderQuad(); else renderSys();
    };

    // Chaque mode est un menu de l'établi, synchronisé avec `s.mode`.
    const initial = s.mode;
    const wb = mathWorkbench('equations', {
      calcs: [
        { id: 'quadratic', label: t('eq.quad.title'), tab: t('eq.mode.quadratic'), icon: 'activity', inputs: quadIn, result: quadOut },
        { id: 'system', label: t('eq.sys.title'), tab: t('eq.mode.system'), icon: 'grip', inputs: sysIn, result: sysOut },
      ],
      help: [note(t('eq.hint')), note(t('math.privacy'))],
      railWidth: 360,
      onSelect: (mode) => { if (MODES.includes(mode) && s.mode !== mode) { s.mode = mode; render(); } },
    });
    wb.select(MODES.includes(initial) ? initial : 'quadratic');
    root.append(wb.el);

    render();
  },
};
