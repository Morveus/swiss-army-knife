/* Chiffres romains, dans les deux sens.
   Toute la logique vit dans js/lib/roman.js ; ce module ne fait que la relier
   au DOM — par `h()`, donc rien n'est jamais interprété comme du HTML. */

import { h, field, output, copy, toast } from '../ui.js';
import { store } from '../store.js';
import { t, num } from '../i18n.js';
import { workbench, wbGroup } from '../workbench.js';
import {
  toRoman, fromRoman, PAIRS, SUBTRACTIVE, bar, unbar,
  MAX_PLAIN, MAX_VINCULUM, MAX_INPUT,
} from '../lib/roman.js';

const MODES = ['write', 'read'];

export default {
  id: 'roman',
  mount(root) {
    const { s } = store('tool.roman', {
      number: '1994', roman: 'MCMXCIV', mode: 'write', vinculum: false,
    });
    if (!MODES.includes(s.mode)) s.mode = 'write';

    const out = output(t('rm.outEmpty'));
    const note = h('p.note');
    const table = h('div.stack.tight');

    const numberInput = h('input', {
      type: 'text', inputmode: 'numeric', spellcheck: 'false', autocomplete: 'off',
      maxlength: '12', placeholder: t('rm.placeholderWrite'),
      value: typeof s.number === 'string' ? s.number : '',
    });

    const romanInput = h('input', {
      type: 'text', spellcheck: 'false', autocomplete: 'off', autocapitalize: 'characters',
      maxlength: String(MAX_INPUT), placeholder: t('rm.placeholderRead'),
      value: typeof s.roman === 'string' ? s.roman : '',
    });
    romanInput.style.fontFamily = 'var(--font-mono)';

    const vincInput = h('input', { type: 'checkbox', checked: !!s.vinculum });
    const vincField = h('label.switch', {}, vincInput,
      h('span.track', {}, h('span.thumb')),
      h('span', { text: t('rm.vinculum') }));

    const writeField = field(t('rm.number'), numberInput, t('rm.numberHint'));
    const readField = field(t('rm.roman'), romanInput, t('rm.romanHint'));

    /** Le refus, dit en toutes lettres : la raison, jamais un code brut. */
    const why = (r) => t(`rm.bad.${r.reason}`, {
      input: r.input ?? '',
      char: r.char ?? '',
      symbol: r.symbol ?? '',
      pair: r.pair ?? '',
      n: num(r.n ?? 0),
      max: num(r.max ?? 0),
      value: num(r.value ?? 0),
      canonical: r.canonical ?? '',
    });

    /** La décomposition, une brique par ligne, somme à droite. */
    const renderParts = (parts, total) => {
      if (!parts.length) { table.replaceChildren(); return; }
      const rows = parts.map((p) => h('div.row', {
        style: { gap: 'var(--sp-3)', flexWrap: 'nowrap', alignItems: 'baseline' },
      },
        h('code', { text: p.symbol, style: { minWidth: '54px', fontSize: '15px' } }),
        h('span', { text: '=', style: { color: 'var(--fg-dim)' } }),
        h('span', { text: num(p.value), style: { fontVariantNumeric: 'tabular-nums' } }),
        p.scale === 1000
          ? h('span', { text: t('rm.timesThousand'), style: { fontSize: '12px', color: 'var(--fg-dim)' } })
          : null,
      ));
      rows.push(h('div.row', {
        style: {
          gap: 'var(--sp-3)', flexWrap: 'nowrap', alignItems: 'baseline', fontWeight: '600',
          borderTop: '1px solid var(--border)', paddingTop: 'var(--sp-2)', marginTop: 'var(--sp-1)',
        },
      },
        h('code', { text: '', style: { minWidth: '54px', fontSize: '15px' } }),
        h('span', { text: '=', style: { color: 'var(--fg-dim)' } }),
        h('span', { text: num(total), style: { fontVariantNumeric: 'tabular-nums' } }),
      ));
      table.replaceChildren(h('div.stack.tight', {}, ...rows));
    };

    const render = () => {
      const writing = s.mode === 'write';
      writeField.style.display = writing ? '' : 'none';
      readField.style.display = writing ? 'none' : '';
      vincField.style.display = writing ? '' : 'none';

      if (writing) {
        const raw = numberInput.value.trim();
        if (!raw) { out.set('', false); note.textContent = ''; table.replaceChildren(); return; }
        const r = toRoman(raw, { vinculum: vincInput.checked });
        if (!r.ok) {
          out.set(why(r), true);
          note.textContent = '';
          table.replaceChildren();
          return;
        }
        out.set(r.text, false);
        note.textContent = [
          t('rm.statWrite', { n: num(r.value), letters: num(unbar(r.text).length) }),
          r.vinculum ? t('rm.usedVinculum') : '',
        ].filter(Boolean).join(' ');
        renderParts(r.parts, r.value);
        return;
      }

      const raw = romanInput.value.trim();
      if (!raw) { out.set('', false); note.textContent = ''; table.replaceChildren(); return; }
      const r = fromRoman(raw);
      if (!r.ok) {
        out.set(why(r), true);
        note.textContent = '';
        table.replaceChildren();
        return;
      }
      out.set(String(r.value), false);
      note.textContent = [
        t('rm.statRead', { roman: r.canonical, n: num(r.value) }),
        r.vinculum ? t('rm.usedVinculum') : '',
      ].filter(Boolean).join(' ');
      renderParts(r.parts, r.value);
    };

    numberInput.addEventListener('input', () => { s.number = numberInput.value; render(); });
    romanInput.addEventListener('input', () => { s.roman = romanInput.value; render(); });
    vincInput.addEventListener('change', () => { s.vinculum = vincInput.checked; render(); });

    const modeSeg = h('div.seg', { role: 'group', 'aria-label': t('rm.mode') }, ...MODES.map((m) =>
      h('button', {
        type: 'button', text: t(`rm.mode.${m}`), 'aria-pressed': String(s.mode === m),
        onclick: (e) => {
          s.mode = m;
          for (const b of e.currentTarget.parentElement.children) {
            b.setAttribute('aria-pressed', String(b === e.currentTarget));
          }
          render();
        },
      })));

    const actions = [
      h('button.btn', { type: 'button', icon: 'copy', onclick: () => copy(out.textContent) }, t('conv.copy')),
      h('button.btn.ghost', {
        type: 'button', icon: 'refresh',
        // Faire passer le résultat dans l'autre sens : c'est la vérification la
        // plus parlante, l'aller-retour doit rendre l'entrée de départ.
        onclick: () => {
          if (out.classList.contains('err') || !out.textContent) return toast(t('rm.nothingToSwap'), 'err');
          if (s.mode === 'write') {
            romanInput.value = out.textContent;
            s.roman = romanInput.value;
            s.mode = 'read';
          } else {
            numberInput.value = out.textContent;
            s.number = numberInput.value;
            s.mode = 'write';
          }
          for (const b of modeSeg.children) {
            b.setAttribute('aria-pressed', String(b.textContent === t(`rm.mode.${s.mode}`)));
          }
          render();
        },
      }, t('rm.swap')),
      h('button.btn.ghost', {
        type: 'button', icon: 'trash',
        onclick: () => {
          if (s.mode === 'write') { numberInput.value = ''; s.number = ''; numberInput.focus(); }
          else { romanInput.value = ''; s.roman = ''; romanInput.focus(); }
          render();
        },
      }, t('conv.clear')),
    ];

    /* ------------------------------ Aide-mémoire ---------------------------- */
    const legend = h('div.stack.tight', {}, ...PAIRS.map(([value, symbol]) =>
      h('div.row', { style: { gap: 'var(--sp-3)', flexWrap: 'nowrap', alignItems: 'baseline' } },
        h('code', { text: symbol, style: { minWidth: '54px', fontSize: '14px' } }),
        h('span', { text: num(value), style: { fontVariantNumeric: 'tabular-nums' } }),
        SUBTRACTIVE.includes(symbol)
          ? h('span', { text: t('rm.subtractive'), style: { fontSize: '12px', color: 'var(--fg-dim)' } })
          : null,
      )));

    out.style.fontSize = '22px';
    const wb = workbench({
      id: 'roman',
      sections: [
        { id: 'input', label: t('wb.sec.input'), icon: 'type', body: h('div.stack', {}, modeSeg, writeField, readField, vincField) },
        { id: 'legend', label: t('rm.legend'), icon: 'checklist', body: legend },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: () => h('p', {
          text: t('rm.note', { plain: num(MAX_PLAIN), vinculum: num(MAX_VINCULUM), example: bar('V') }),
        }) },
      ],
      actions,
      stage: h('div.stack', {},
        wbGroup(t('rm.output'), out, note),
        wbGroup(t('rm.breakdown'), table, h('p.note', { text: t('rm.breakdownNote') }))),
      stageScroll: 'scroll',
    });
    root.append(wb.el);

    render();
  },
};
