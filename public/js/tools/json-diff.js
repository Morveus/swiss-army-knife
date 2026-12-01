/* Comparaison structurelle de deux JSON.

   Toute la logique vit dans `lib/json-diff.js`, testée hors DOM. Ici, il n'y a
   que de l'affichage : un arbre construit avec `createElement` et
   `textContent` — aucune donnée collée ne devient du HTML — et le nombre de
   lignes rendues est borné, un document énorme ne devant pas figer l'onglet. */

import { h, field, output, copy, toast, download, toggleRow, segmented, debounce } from '../ui.js';
import { store } from '../store.js';
import { t, tn, num } from '../i18n.js';
import { workbench, wbGroup, wbPanes, wbPane } from '../workbench.js';
import { parseJson, diffJson, toJsonPatch, toText, oneLine } from '../lib/json-diff.js';

/** Au-delà, on n'affiche plus : l'arbre resterait illisible et le rendu coûteux. */
const MAX_ROWS = 3000;

const TONE = {
  added: 'var(--ok)',
  removed: 'var(--danger)',
  changed: 'var(--warn)',
};

const SIGN = { added: '+', removed: '−', changed: '~', branch: '·' };

export default {
  id: 'json-diff',
  mount(root) {
    const { s } = store('tool.json-diff', {
      left: '', right: '', arrayMode: 'index', keyOrder: false, onlyDiff: true,
    });

    const ta = (value, placeholder) => h('textarea', { class: 'tall', spellcheck: 'false', placeholder, value });
    const leftIn = ta(s.left, t('jsondiff.placeholderA'));
    const rightIn = ta(s.right, t('jsondiff.placeholderB'));

    const status = h('div.row');
    const tree = h('div.out', { dataset: { empty: t('jsondiff.empty') } });
    const patchOut = output(t('jsondiff.patchEmpty'));
    const textOut = output(t('jsondiff.textEmpty'));

    // Chaque conteneur replié est retenu par son JSON Pointer : le pli survit
    // à un nouveau rendu, sans quoi la moindre frappe rouvrirait tout.
    const collapsed = new Set();
    let lastRoot = null;

    /* ------------------------------- L'arbre ------------------------------- */

    const label = (n) => {
      if (n.key === null) return t('jsondiff.root');
      return typeof n.key === 'number' ? `[${n.key}]` : String(n.key);
    };

    const valueSpan = (text, tone, strike = false) => h('span', {
      style: { color: tone, textDecoration: strike ? 'line-through' : 'none' },
      text,
    });

    const rowFor = (n, depth, budget) => {
      const wrap = h('div');
      const row = h('div.row', {
        style: {
          gap: '8px', flexWrap: 'nowrap', alignItems: 'baseline',
          paddingLeft: `${depth * 14}px`, lineHeight: '1.65',
        },
      });

      const kids = n.status === 'branch' ? visibleChildren(n) : [];
      const box = h('div');

      if (kids.length) {
        const isOpen = () => !collapsed.has(n.pointer);
        const caret = h('button.btn.sm.ghost', {
          type: 'button',
          style: { padding: '0 4px', minWidth: '18px' },
          'aria-expanded': String(isOpen()),
          title: t('jsondiff.toggleBranch'),
          text: isOpen() ? '▾' : '▸',
        });
        caret.addEventListener('click', () => {
          if (collapsed.has(n.pointer)) collapsed.delete(n.pointer); else collapsed.add(n.pointer);
          caret.textContent = isOpen() ? '▾' : '▸';
          caret.setAttribute('aria-expanded', String(isOpen()));
          box.hidden = !isOpen();
        });
        row.appendChild(caret);
        box.hidden = !isOpen();
      } else {
        row.appendChild(h('span', { style: { display: 'inline-block', minWidth: '18px' } }));
      }

      row.appendChild(h('span', {
        style: { color: TONE[n.status] || 'var(--fg-dim)', fontWeight: '700', minWidth: '10px' },
        text: SIGN[n.status] || ' ',
      }));
      row.appendChild(h('span.mono', { style: { color: 'var(--fg)', fontWeight: '600' }, text: label(n) }));

      if (n.status === 'added') row.appendChild(valueSpan(oneLine(n.right), TONE.added));
      else if (n.status === 'removed') row.appendChild(valueSpan(oneLine(n.left), TONE.removed, true));
      else if (n.status === 'changed') {
        row.appendChild(valueSpan(oneLine(n.left), 'var(--fg-dim)', true));
        row.appendChild(h('span', { style: { color: 'var(--fg-dim)' }, text: '→' }));
        row.appendChild(valueSpan(oneLine(n.right), TONE.changed));
      } else if (n.status === 'branch') {
        row.appendChild(h('span', { style: { color: 'var(--fg-dim)' }, text: n.kind === 'array' ? '[…]' : '{…}' }));
        if (n.reordered) row.appendChild(h('span.chip.warn', { text: t('jsondiff.reordered') }));
      } else {
        row.appendChild(valueSpan(oneLine(n.left), 'var(--fg-dim)'));
      }

      row.appendChild(h('span.mono', {
        style: { marginLeft: 'auto', color: 'var(--fg-dim)', fontSize: '11.5px', whiteSpace: 'nowrap' },
        text: `${n.dotted}  ${n.pointer || '/'}`,
      }));

      wrap.appendChild(row);
      for (const c of kids) {
        if (budget.left <= 0) break;
        budget.left--;
        box.appendChild(rowFor(c, depth + 1, budget));
      }
      if (kids.length) wrap.appendChild(box);
      return wrap;
    };

    const visibleChildren = (n) => (s.onlyDiff ? n.children.filter((c) => c.status !== 'same') : n.children);

    /* ------------------------------- Le rendu ------------------------------- */

    const fail = (message) => {
      status.replaceChildren(h('span.chip.danger', { text: message }));
      tree.replaceChildren();
      tree.classList.add('err');
      patchOut.set('');
      textOut.set('');
      lastRoot = null;
    };

    const render = () => {
      status.replaceChildren();
      tree.replaceChildren();
      tree.classList.remove('err');
      patchOut.set('');
      textOut.set('');
      lastRoot = null;
      if (!leftIn.value.trim() && !rightIn.value.trim()) return;

      let a, b;
      try { a = parseJson(leftIn.value); }
      catch (e) { fail(t('jsondiff.invalidA', { msg: e.message })); return; }
      try { b = parseJson(rightIn.value); }
      catch (e) { fail(t('jsondiff.invalidB', { msg: e.message })); return; }

      let result;
      try { result = diffJson(a, b, { arrayMode: s.arrayMode, keyOrder: s.keyOrder }); }
      catch (e) { fail(e.message); return; }

      lastRoot = result.root;
      const { added, removed, changed, moved } = result.counts;
      // `append` est celui du DOM, pas celui de `ui.js` : un `null` s'y
      // écrirait « null ». D'où la liste filtrée avant l'appel.
      status.append(...[
        result.total === 0
          ? h('span.chip.ok', { text: t('jsondiff.identical') })
          : h('span.chip.accent', { text: tn('jsondiff.diffs', result.total) }),
        h('span.chip.ok', { text: tn('jsondiff.add', added) }),
        h('span.chip.danger', { text: tn('jsondiff.del', removed) }),
        h('span.chip.warn', { text: tn('jsondiff.mod', changed) }),
        s.keyOrder ? h('span.chip', { text: tn('jsondiff.moved', moved) }) : null,
      ].filter(Boolean));

      const budget = { left: MAX_ROWS };
      tree.appendChild(rowFor(result.root, 0, budget));
      if (budget.left <= 0) {
        tree.appendChild(h('div', {
          style: { color: 'var(--fg-dim)', paddingTop: '6px' },
          text: t('jsondiff.tooManyRows', { n: num(MAX_ROWS) }),
        }));
      }

      patchOut.set(JSON.stringify(toJsonPatch(result.root), null, 2));
      textOut.set(toText(result.root, result.counts));
    };

    const schedule = debounce(render, 200);
    // Un document trop long est refusé par `parseJson`, qui l'annonce dans le
    // bandeau d'état : pas de bulle à chaque frappe par-dessus.
    const onInput = (input, key) => input.addEventListener('input', () => {
      s[key] = input.value;
      schedule();
    });
    onInput(leftIn, 'left');
    onInput(rightIn, 'right');

    const setAll = (fold) => {
      if (!lastRoot) return;
      collapsed.clear();
      if (fold) {
        const walk = (n) => {
          if (n.status !== 'branch') return;
          collapsed.add(n.pointer);
          for (const c of n.children) walk(c);
        };
        for (const c of lastRoot.children) walk(c);   // la racine reste ouverte
      }
      render();
    };

    const swap = () => {
      const tmp = leftIn.value;
      leftIn.value = rightIn.value;
      rightIn.value = tmp;
      s.left = leftIn.value;
      s.right = rightIn.value;
      render();
    };

    const clear = () => {
      leftIn.value = ''; rightIn.value = '';
      s.left = ''; s.right = '';
      collapsed.clear();
      render();
    };

    const dl = (name, text, mime) => (text
      ? download(name, text, mime)
      : toast(t('jsondiff.nothingToExport'), 'err'));

    // Le volet de résultat montre au choix l'arbre, le patch ou le rapport.
    const views = {
      tree: { out: tree, foot: [
        h('button.btn.sm.ghost', { type: 'button', onclick: () => setAll(false) }, t('jsondiff.expandAll')),
        h('button.btn.sm.ghost', { type: 'button', onclick: () => setAll(true) }, t('jsondiff.collapseAll')),
      ] },
      patch: { out: patchOut, foot: [
        h('button.btn.sm', { type: 'button', icon: 'copy', onclick: () => copy(patchOut.textContent) }, t('ui.copy')),
        h('button.btn.sm.ghost', {
          type: 'button', icon: 'download',
          onclick: () => dl('patch.json', patchOut.textContent, 'application/json'),
        }, t('jsondiff.download')),
      ] },
      report: { out: textOut, foot: [
        h('button.btn.sm', { type: 'button', icon: 'copy', onclick: () => copy(textOut.textContent) }, t('ui.copy')),
        h('button.btn.sm.ghost', {
          type: 'button', icon: 'download',
          onclick: () => dl('diff.txt', textOut.textContent, 'text/plain'),
        }, t('jsondiff.download')),
      ] },
    };
    if (!(s.view in views)) s.view = 'tree';
    const foot = h('div.row');
    const paintView = () => {
      for (const [key, v] of Object.entries(views)) v.out.style.display = key === s.view ? '' : 'none';
      foot.replaceChildren(...views[s.view].foot);
    };
    const viewSeg = segmented([
      { value: 'tree', label: t('jsondiff.viewTree') },
      { value: 'patch', label: t('jsondiff.viewPatch') },
      { value: 'report', label: t('jsondiff.viewReport') },
    ], s.view, (v) => { s.view = v; paintView(); });
    [...viewSeg.children].forEach((b, i) => { b.title = t(['jsondiff.tree', 'jsondiff.patch', 'jsondiff.report'][i]); });
    const resultPane = wbPane(null, tree, viewSeg, foot);
    resultPane.querySelector('.wb-pane-body').append(patchOut, textOut);
    paintView();

    const wb = workbench({
      id: 'json-diff',
      sections: [
        { id: 'options', label: t('wb.sec.options'), icon: 'settings', body: h('div.stack', {},
          wbGroup(t('jsondiff.arrayOrder'), segmented([
            { value: 'index', label: t('jsondiff.arrayIndex') },
            { value: 'bag', label: t('jsondiff.arrayBag') },
          ], s.arrayMode, (v) => { s.arrayMode = v; render(); })),
          toggleRow(t('jsondiff.keyOrder'), s, 'keyOrder', render),
          toggleRow(t('jsondiff.onlyDiff'), s, 'onlyDiff', render)) },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: () => h('p', { text: t('jsondiff.note') }) },
      ],
      actions: [
        h('button.btn', { type: 'button', icon: 'refresh', onclick: swap }, t('jsondiff.swap')),
        h('button.btn.ghost', { type: 'button', icon: 'trash', onclick: clear }, t('jsondiff.clear')),
      ],
      bar: status,
      stage: wbPanes(wbPane(t('jsondiff.a'), leftIn), wbPane(t('jsondiff.b'), rightIn), resultPane),
    });
    root.append(wb.el);

    render();
  },
};
