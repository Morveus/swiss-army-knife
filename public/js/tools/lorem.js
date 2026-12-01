import { h, field, copy, toggleRow } from '../ui.js';
import { store } from '../store.js';
import { t } from '../i18n.js';
import { workbench, wbPanes, wbPane } from '../workbench.js';

const LATIN = ('lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor incididunt ut labore et ' +
  'dolore magna aliqua enim ad minim veniam quis nostrud exercitation ullamco laboris nisi aliquip ex ea commodo ' +
  'consequat duis aute irure in reprehenderit voluptate velit esse cillum eu fugiat nulla pariatur excepteur sint ' +
  'occaecat cupidatat non proident sunt culpa qui officia deserunt mollit anim id est laborum').split(' ');

const FRENCH = ('le vent se lève il faut tenter de vivre la mer toujours recommencée récompense après une pensée un ' +
  'regard sur le calme des dieux midi là-haut compose de feux la mer sans cesse ô récompense un long regard sur ce ' +
  'toit tranquille où marchent les colombes entre les pins palpite entre les tombes').split(' ');

const rnd = (n) => Math.floor(Math.random() * n);

function sentence(pool, min = 6, max = 16) {
  const n = min + rnd(max - min);
  const w = Array.from({ length: n }, () => pool[rnd(pool.length)]);
  return w.join(' ').replace(/^./, (c) => c.toUpperCase()) + '.';
}

export function generate({ unit, count, pool, startLorem }) {
  const words = pool === 'fr' ? FRENCH : LATIN;
  if (unit === 'words') {
    const out = Array.from({ length: count }, () => words[rnd(words.length)]);
    if (startLorem && pool === 'la') out.splice(0, 2, 'lorem', 'ipsum');
    return out.join(' ');
  }
  if (unit === 'sentences') return Array.from({ length: count }, () => sentence(words)).join(' ');
  return Array.from({ length: count }, (_, i) => {
    const p = Array.from({ length: 3 + rnd(4) }, () => sentence(words)).join(' ');
    return (i === 0 && startLorem && pool === 'la') ? p.replace(/^\S+\s\S+/, 'Lorem ipsum') : p;
  }).join('\n\n');
}

export default {
  id: 'lorem',
  mount(root) {
    const { s } = store('tool.lorem', { unit: 'paragraphs', count: 3, pool: 'la', startLorem: true });
    const out = h('div.out', { dataset: { empty: '…' }, style: { fontFamily: 'var(--font-ui)' } });

    const render = () => {
      out.textContent = generate({ unit: s.unit, count: Math.min(200, Math.max(1, Number(s.count) || 1)), pool: s.pool, startLorem: s.startLorem });
    };
    const sel = (key, options) => {
      const el = h('select', {}, ...options.map(([v, l]) => h('option', { value: v, text: l, selected: s[key] === v })));
      el.addEventListener('change', () => { s[key] = el.value; render(); });
      return el;
    };
    const count = h('input', { type: 'number', min: '1', max: '200', value: String(s.count) });
    count.addEventListener('input', () => { s.count = Number(count.value) || 1; render(); });

    const wb = workbench({
      id: 'lorem',
      sections: [
        { id: 'options', label: t('wb.sec.options'), icon: 'settings', body: [
          field(t('lo.unit'), sel('unit', [['paragraphs', t('lo.paragraphs')], ['sentences', t('lo.sentences')], ['words', t('lo.words')]])),
          field(t('lo.quantity'), count),
          field(t('lo.vocab'), sel('pool', [['la', t('lo.latin')], ['fr', t('lo.french')]])),
          toggleRow(t('lo.startLorem'), s, 'startLorem', render),
        ] },
      ],
      actions: [
        h('button.btn.primary', { type: 'button', icon: 'refresh', onclick: render }, t('lo.regenerate')),
        h('button.btn', { type: 'button', icon: 'copy', onclick: () => copy(out.textContent) }, t('ui.copy')),
      ],
      stage: wbPanes(wbPane(t('wb.sec.output'), out)),
    });
    root.append(wb.el);
    render();
  },
};
