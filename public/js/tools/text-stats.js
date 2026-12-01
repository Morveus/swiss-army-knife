import { h } from '../ui.js';
import { store } from '../store.js';
import { t, num } from '../i18n.js';
import { workbench, wbPanes, wbPane } from '../workbench.js';

export function analyse(text) {
  const chars = [...text].length;
  const noSpaces = [...text.replace(/\s/g, '')].length;
  const words = (text.match(/[\p{L}\p{N}''-]+/gu) || []).length;
  const lines = text ? text.split('\n').length : 0;
  const paragraphs = text.trim() ? text.trim().split(/\n\s*\n/).length : 0;
  const sentences = (text.match(/[^.!?…]+[.!?…]+/g) || []).length || (text.trim() ? 1 : 0);
  return {
    chars, noSpaces, words, lines, paragraphs, sentences,
    bytes: new Blob([text]).size,
    readMin: words / 200,
    speakMin: words / 130,
    avgWord: words ? noSpaces / words : 0,
    longest: (text.match(/[\p{L}\p{N}''-]+/gu) || []).reduce((a, w) => (w.length > a.length ? w : a), ''),
  };
}

const dur = (min) => {
  const s = Math.round(min * 60);
  return s < 60 ? t('ts.durSec', { s }) : t('ts.durMin', { m: Math.floor(s / 60), s: String(s % 60).padStart(2, '0') });
};

export default {
  id: 'text-stats',
  mount(root) {
    const { s } = store('tool.text-stats', { input: '' });
    const grid = h('div.grid2');
    const freq = h('div');
    const ta = h('textarea', { class: 'tall', spellcheck: 'false', placeholder: t('ts.placeholder'), value: s.input });

    const tile = (label, value) => h('div.card', {}, h('div.card-body', { style: { padding: 'var(--sp-3) var(--sp-4)' } },
      h('div', { text: value, style: { fontSize: '22px', fontWeight: '700', letterSpacing: '-.02em' } }),
      h('div', { text: label, style: { fontSize: '12px', color: 'var(--fg-dim)' } })));

    const render = () => {
      const a = analyse(ta.value);
      grid.replaceChildren(
        tile(t('ts.chars'), num(a.chars)),
        tile(t('ts.noSpaces'), num(a.noSpaces)),
        tile(t('ts.words'), num(a.words)),
        tile(t('ts.sentences'), num(a.sentences)),
        tile(t('ts.lines'), num(a.lines)),
        tile(t('ts.paragraphs'), num(a.paragraphs)),
        tile(t('ts.bytes'), num(a.bytes)),
        tile(t('ts.read'), dur(a.readMin)),
        tile(t('ts.speak'), dur(a.speakMin)),
      );
      const counts = new Map();
      for (const w of (ta.value.toLowerCase().match(/[\p{L}\p{N}'-]{3,}/gu) || [])) counts.set(w, (counts.get(w) || 0) + 1);
      const top = [...counts.entries()].sort((x, y) => y[1] - x[1]).slice(0, 12);
      freq.replaceChildren(top.length
        ? h('div.row', {}, ...top.map(([w, n]) => h('span.chip', { text: `${w} · ${n}` })))
        : h('div.empty', { text: t('ts.notEnough') }));
    };
    ta.addEventListener('input', () => { s.input = ta.value; render(); });

    const wb = workbench({
      id: 'text-stats',
      sections: [
        { id: 'details', label: t('wb.sec.details'), icon: 'sigma', body: grid },
        { id: 'words', label: t('ts.topWordsShort'), icon: 'counter', body: h('div.stack', {}, h('p.wb-note', { text: t('ts.topWords') }), freq) },
      ],
      stage: wbPanes(wbPane(t('ts.text'), ta)),
    });
    root.append(wb.el);
    render();
  },
};
