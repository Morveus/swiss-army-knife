/* Arithmétique des entiers : PGCD, PPCM, factorisation, primalité, diviseurs,
   crible.

   Tout le calcul est dans `lib/integers.js`, en `BigInt` et sous budget. Ici,
   la saisie est bornée à la lecture, et l'affichage se construit nœud par
   nœud : rien de ce qui est collé n'est interprété comme du balisage. */

import { h, field, copy } from '../ui.js';
import { mathWorkbench, note } from '../math-ui.js';
import { store } from '../store.js';
import { t, num } from '../i18n.js';
import { splitList } from '../lib/numparse.js';
import {
  parseBigInt, gcdAll, lcmAll, isPrime, factorize, factorText,
  divisors, primesUpTo, reduceFraction,
  MAX_DIGITS, MAX_LIST, MAX_SIEVE, MAX_DIVISORS,
} from '../lib/integers.js';

const MODES = ['gcd', 'factor', 'divisors', 'primes', 'fraction'];

/** Une saisie de liste, bornée avant toute chose. */
const MAX_TEXT = 1024;

/** L'icône du menu de chaque mode. */
const ICONS = { gcd: 'hash', factor: 'grip', divisors: 'diff', primes: 'star', fraction: 'percent' };

export default {
  id: 'integers',
  mount(root) {
    const { s } = store('tool.integers', {
      mode: 'gcd',
      list: '48 180 210',
      number: '360',
      limit: '100',
      numerator: '1071', denominator: '462',
    });
    if (!MODES.includes(s.mode)) s.mode = 'gcd';
    for (const key of ['list', 'number', 'limit', 'numerator', 'denominator']) {
      s[key] = typeof s[key] === 'string' ? s[key].slice(0, MAX_TEXT) : '';
    }

    let render = () => {};
    // Deux cartes partagent le même champ `number` : on les tient synchronisées
    // au rendu, sans jamais écraser celui qui a le curseur.
    const inputs = [];
    const textInput = (key, placeholder, { area = false } = {}) => {
      const el = area
        ? h('textarea', { rows: '2', spellcheck: 'false', maxlength: String(MAX_TEXT), placeholder })
        : h('input', {
          type: 'text', inputmode: 'numeric', spellcheck: 'false', autocomplete: 'off',
          maxlength: String(MAX_TEXT), placeholder,
        });
      el.value = s[key];
      el.style.fontFamily = 'var(--font-mono)';
      el.addEventListener('input', () => { s[key] = el.value; render(); });
      inputs.push({ key, el });
      return el;
    };

    const cards = [];

    const bigLine = () => h('div', {
      style: {
        fontSize: 'clamp(20px, 3.4vw, 30px)', fontWeight: '750', letterSpacing: '-.02em',
        fontVariantNumeric: 'tabular-nums', overflowWrap: 'anywhere',
      },
    });

    // Chaque mode est un menu de l'établi : ses champs à gauche, son résultat à droite.
    const card = (mode, title, controls, body) => { cards.push({ mode, title, controls, body }); };

    /* --------------------------- PGCD et PPCM --------------------------- */
    const gcdOut = h('div.stack');
    card('gcd', t('int.gcd.title'), [
      field(t('int.gcd.list'), textInput('list', '48 180 210', { area: true }),
        t('int.gcd.listHint', { max: num(MAX_LIST) })),
    ], gcdOut);

    const renderGcd = () => {
      gcdOut.replaceChildren();
      const tokens = splitList(s.list, { maxLength: MAX_TEXT, maxItems: MAX_LIST });
      const values = tokens.map(parseBigInt);
      if (!values.length || values.some((v) => v === null)) {
        gcdOut.appendChild(h('p.note', { text: t('int.err.list') }));
        return;
      }
      const g = gcdAll(values);
      const l = lcmAll(values);
      const line = bigLine();
      line.textContent = `${t('int.gcd.short')} ${g}`;
      gcdOut.append(
        line,
        h('code', {
          style: { display: 'block', fontSize: '13.5px', color: 'var(--fg-muted)', overflowWrap: 'anywhere' },
          text: `${t('int.gcd.short')}(${values.join(', ')}) = ${g}`,
        }),
        h('div.row', {},
          h('span.chip.accent', { text: t('int.lcm.chip', { n: l === null ? t('int.lcm.tooBig') : String(l) }) }),
          h('span.chip', { text: t('int.count', { n: num(values.length) }) }),
          g === 1n ? h('span.chip.warn', { text: t('int.coprime') }) : null,
        ),
        h('button.btn.sm.ghost', {
          type: 'button', text: t('ui.copy'),
          onclick: () => copy(`${t('int.gcd.short')} = ${g}\n${t('int.lcm.short')} = ${l ?? '-'}`),
        }),
      );
    };

    /* --------------------------- Factorisation --------------------------- */
    const factorOut = h('div.stack');
    card('factor', t('int.factor.title'), [
      field(t('int.number'), textInput('number', '360'), t('int.numberHint', { max: num(MAX_DIGITS) })),
    ], factorOut);

    const renderFactor = () => {
      factorOut.replaceChildren();
      const n = parseBigInt(s.number);
      if (n === null) { factorOut.appendChild(h('p.note', { text: t('int.err.number') })); return; }
      const f = factorize(n);
      if (!f.ok) { factorOut.appendChild(h('p.note', { text: t(`int.err.${f.reason}`) })); return; }
      const line = bigLine();
      line.textContent = factorText(f) || String(n);
      const prime = isPrime(n < 0n ? -n : n);
      factorOut.append(
        line,
        h('code', {
          style: { display: 'block', fontSize: '13.5px', color: 'var(--fg-muted)', overflowWrap: 'anywhere' },
          text: `${n} = ${factorText(f)}`,
        }),
        h('div.row', {},
          prime
            ? h('span.chip.ok', { text: t('int.isPrime') })
            : h('span.chip', { text: t('int.isComposite') }),
          h('span.chip', { text: t('int.factorCount', { n: num(f.factors.reduce((a, x) => a + x.power, 0)) }) }),
          f.exhausted ? h('span.chip.warn', { text: t('int.err.exhausted') }) : null,
        ),
      );
    };

    /* ------------------------------ Diviseurs ------------------------------ */
    const divOut = h('div.stack');
    card('divisors', t('int.divisors.title'), [
      field(t('int.number'), textInput('number', '360'), t('int.numberHint', { max: num(MAX_DIGITS) })),
    ], divOut);

    const renderDivisors = () => {
      divOut.replaceChildren();
      const n = parseBigInt(s.number);
      if (n === null) { divOut.appendChild(h('p.note', { text: t('int.err.number') })); return; }
      const d = divisors(n, { max: MAX_DIVISORS });
      if (!d.ok) {
        divOut.appendChild(h('p.note', {
          text: d.reason === 'tooMany' ? t('int.err.tooMany', { n: num(d.count) }) : t(`int.err.${d.reason}`),
        }));
        return;
      }
      const line = bigLine();
      line.textContent = t('int.divisors.count', { n: num(d.count) });
      divOut.append(
        line,
        h('code', {
          style: { display: 'block', fontSize: '13px', color: 'var(--fg-muted)', overflowWrap: 'anywhere', lineHeight: '1.6' },
          text: d.list.join(' · '),
        }),
        h('div.row', {},
          h('span.chip', { text: t('int.divisors.sum', { n: String(d.sum) }) }),
          h('span.chip', { text: t('int.divisors.proper', { n: String(d.sum - (n < 0n ? -n : n)) }) }),
        ),
        h('button.btn.sm.ghost', { type: 'button', text: t('ui.copy'), onclick: () => copy(d.list.join('\n')) }),
      );
    };

    /* -------------------------------- Crible -------------------------------- */
    const primesOut = h('div.stack');
    card('primes', t('int.primes.title'), [
      field(t('int.limit'), textInput('limit', '100'), t('int.limitHint', { max: num(MAX_SIEVE) })),
    ], primesOut);

    const renderPrimes = () => {
      primesOut.replaceChildren();
      const raw = parseBigInt(s.limit);
      const n = raw === null ? null : Number(raw);
      if (n === null || !Number.isSafeInteger(n) || n < 0) {
        primesOut.appendChild(h('p.note', { text: t('int.err.limit') }));
        return;
      }
      const p = primesUpTo(n);
      if (!p.ok) { primesOut.appendChild(h('p.note', { text: t('int.err.tooLarge') })); return; }
      const line = bigLine();
      line.textContent = t('int.primes.count', { n: num(p.count) });
      const shown = p.list.slice(0, 2000);
      primesOut.append(...[
        line,
        h('code', {
          style: { display: 'block', fontSize: '13px', color: 'var(--fg-muted)', overflowWrap: 'anywhere', lineHeight: '1.6' },
          text: shown.join(' · '),
        }),
        p.list.length > shown.length
          ? h('span.chip.warn', { text: t('int.primes.truncated', { n: num(shown.length) }) })
          : null,
        h('button.btn.sm.ghost', { type: 'button', text: t('ui.copy'), onclick: () => copy(p.list.join('\n')) }),
      ].filter(Boolean));
    };

    /* ------------------------------- Fraction ------------------------------- */
    const fracOut = h('div.stack');
    card('fraction', t('int.fraction.title'), [
      h('div.row', { style: { gap: 'var(--sp-3)', alignItems: 'flex-end' } },
        h('div', { style: { flex: '1', minWidth: '120px' } },
          field(t('int.fraction.numerator'), textInput('numerator', '1071'))),
        h('div', { style: { flex: '1', minWidth: '120px' } },
          field(t('int.fraction.denominator'), textInput('denominator', '462'))),
      ),
    ], fracOut);

    const renderFraction = () => {
      fracOut.replaceChildren();
      const a = parseBigInt(s.numerator);
      const b = parseBigInt(s.denominator);
      if (a === null || b === null) { fracOut.appendChild(h('p.note', { text: t('int.err.number') })); return; }
      const r = reduceFraction(a, b);
      if (!r.ok) { fracOut.appendChild(h('p.note', { text: t('int.err.zeroDenominator') })); return; }
      const line = bigLine();
      line.textContent = `${r.numerator} / ${r.denominator}`;
      fracOut.append(...[
        line,
        h('code', {
          style: { display: 'block', fontSize: '13.5px', color: 'var(--fg-muted)', overflowWrap: 'anywhere' },
          text: `${a} / ${b} = ${r.numerator} / ${r.denominator}   (${t('int.gcd.short')} ${r.gcd})`,
        }),
        r.gcd === 1n ? h('span.chip.ok', { text: t('int.alreadyReduced') }) : null,
      ].filter(Boolean));
    };

    const renderers = {
      gcd: renderGcd, factor: renderFactor, divisors: renderDivisors,
      primes: renderPrimes, fraction: renderFraction,
    };

    render = () => {
      for (const { key, el } of inputs) if (document.activeElement !== el) el.value = s[key];
      const mode = MODES.includes(s.mode) ? s.mode : 'gcd';
      renderers[mode]();
    };

    const initial = s.mode;
    const wb = mathWorkbench('integers', {
      calcs: cards.map((c) => ({
        id: c.mode, label: c.title, tab: t(`int.tab.${c.mode}`), icon: ICONS[c.mode],
        inputs: c.controls, result: [c.body],
      })),
      help: [note(t('int.hint')), note(t('math.privacy'))],
      railWidth: 400,
      onSelect: (mode) => { if (MODES.includes(mode) && s.mode !== mode) { s.mode = mode; render(); } },
    });
    wb.select(MODES.includes(initial) ? initial : 'gcd');
    root.append(wb.el);

    render();
  },
};
