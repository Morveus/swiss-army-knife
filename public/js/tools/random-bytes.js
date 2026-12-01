/* Générateur d'octets aléatoires : la logique est dans `lib/random-bytes.js`,
   ce module ne fait que du DOM.

   Les valeurs produites sont des secrets par construction : elles ne passent
   ni par le `localStorage`, ni par l'URL, ni par la console. Seuls les
   réglages (longueur, quantité, format) sont persistés, comme chez les
   voisins `password` et `uuid`. */

import { h, field, copy, download, toast } from '../ui.js';
import { store } from '../store.js';
import { t, num } from '../i18n.js';
import { workbench } from '../workbench.js';
import {
  FORMATS, MAX_BYTES, MAX_COUNT, PREVIEW_CHARS,
  clampCount, clampLength, entropyBits, format, level, normalizeFormat, preview, randomBytes,
} from '../lib/random-bytes.js';

const PRESETS = [16, 24, 32, 64];

export default {
  id: 'random-bytes',
  mount(root) {
    const { s } = store('tool.random-bytes', { length: 32, count: 1, kind: 'hex' });

    /** Les octets tirés ne vivent que le temps de l'affichage. */
    let values = [];

    const list = h('div.stack.tight');
    const info = h('div.row');

    const lengthInput = h('input', { type: 'number', min: '1', max: String(MAX_BYTES), value: String(clampLength(s.length)) });
    const countInput = h('input', { type: 'number', min: '1', max: String(MAX_COUNT), value: String(clampCount(s.count, s.length)) });
    const kindSelect = h('select', {}, ...FORMATS.map((f) => h('option', {
      value: f, text: t(`rb.fmt.${f}`), selected: normalizeFormat(s.kind) === f,
    })));

    const allText = () => values.map((v) => v.text).join('\n');

    const row = (value, i) => h('div.row', { style: { gap: 'var(--sp-2)' } },
      h('code', {
        text: preview(value.text),
        style: { flex: '1', minWidth: '0', overflowWrap: 'anywhere', whiteSpace: 'pre-wrap', fontSize: '13px' },
      }),
      value.text.length > PREVIEW_CHARS ? h('span.chip', { text: t('rb.truncated', { n: num(PREVIEW_CHARS) }) }) : null,
      h('button.btn.sm.ghost.icon', { type: 'button', icon: 'copy', title: t('ui.copy'), onclick: () => copy(value.text) }),
      h('button.btn.sm.ghost.icon', {
        type: 'button', icon: 'download', title: t('rb.downloadBinary'),
        onclick: () => download(t('rb.binFilename', { n: i + 1 }),
          new Blob([value.bytes], { type: 'application/octet-stream' }), 'application/octet-stream'),
      }),
    );

    const render = () => {
      const bits = entropyBits(s.length);
      info.replaceChildren(
        h('span.chip', { class: level(bits), text: t('rb.entropy', { n: num(bits) }) }),
        h('span.chip', { text: t('rb.bytes', { n: num(s.length) }) }),
        h('span.chip', { text: t('rb.encodedLength', { n: num(values[0] ? values[0].text.length : 0) }) }),
      );
      list.replaceChildren(...values.map(row));
    };

    /* Une saisie hors bornes est ramenée dans l'intervalle, mais le champ
       n'est réécrit que s'il diffère, pour ne pas couper la frappe. */
    const sync = (input, value) => { if (input.value !== String(value)) input.value = String(value); };

    const generate = () => {
      s.length = clampLength(lengthInput.value, 32);
      s.count = clampCount(countInput.value, s.length, 1);
      s.kind = normalizeFormat(kindSelect.value);
      values = Array.from({ length: s.count }, () => {
        const bytes = randomBytes(s.length);
        return { bytes, text: format(bytes, s.kind) };
      });
      render();
    };

    lengthInput.addEventListener('input', () => {
      generate();
      sync(countInput, s.count);
    });
    countInput.addEventListener('input', generate);

    /* Changer de format ne retire pas : ce sont les mêmes octets, relus
       autrement — sans quoi une valeur déjà notée quelque part serait perdue. */
    kindSelect.addEventListener('change', () => {
      s.kind = normalizeFormat(kindSelect.value);
      values = values.map((v) => ({ bytes: v.bytes, text: format(v.bytes, s.kind) }));
      render();
    });

    const preset = (bytes) => h('button.btn.sm.ghost', {
      type: 'button',
      onclick: () => { lengthInput.value = String(bytes); generate(); sync(countInput, s.count); },
    }, String(bytes));

    const wb = workbench({
      id: 'random-bytes',
      sections: [
        { id: 'options', label: t('wb.sec.options'), icon: 'settings', body: [
          field(t('rb.length'), lengthInput, t('rb.lengthHint', { n: num(MAX_BYTES) })),
          h('div.row', {},
            h('span', { text: t('rb.presets'), style: { fontSize: '12.5px', color: 'var(--fg-muted)' } }),
            ...PRESETS.map(preset)),
          field(t('rb.quantity'), countInput),
          field(t('rb.format'), kindSelect),
        ] },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: h('p.wb-note', { text: t('rb.note') }) },
      ],
      actions: [
        h('button.btn.primary', { type: 'button', icon: 'refresh', onclick: generate }, t('rb.regenerate')),
        h('button.btn', { type: 'button', icon: 'copy', onclick: () => (values.length ? copy(allText(), t('rb.listCopied')) : toast(t('rb.nothingToExport'), 'err')) }, t('rb.copyAll')),
        h('button.btn.ghost', { type: 'button', icon: 'download', onclick: () => (values.length ? download(t('rb.filename'), allText(), 'text/plain') : toast(t('rb.nothingToExport'), 'err')) }, t('rb.export')),
      ],
      bar: info,
      stage: list,
      stageScroll: 'scroll',
    });
    root.append(wb.el);

    generate();
  },
};
