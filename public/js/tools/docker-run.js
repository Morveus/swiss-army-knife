import { h, field, output, copy, toast, download, segmented } from '../ui.js';
import { store } from '../store.js';
import { t, tn } from '../i18n.js';
import { parseDockerRun, toCompose } from '../lib/docker-run.js';
import { workbench, wbPanes, wbPane } from '../workbench.js';

/* A `docker run` copied from a documentation page routinely carries
   `-e POSTGRES_PASSWORD=…` or `-e API_TOKEN=…`. The command is therefore the
   one thing this tool does not write to localStorage — the same choice as
   `curl → fetch`, and for the same reason. The display settings do persist.

   Nothing here is executed: the command is read lexically and the result
   reaches the page through `textContent`, never as markup. */

const INDENTS = ['2', '4'];

export default {
  id: 'docker-run',
  mount(root) {
    const { s } = store('tool.docker-run', { indent: '2' });
    if (!INDENTS.includes(s.indent)) s.indent = '2';

    const ta = h('textarea', {
      class: 'tall', spellcheck: 'false', autocomplete: 'off',
      placeholder: t('docker.placeholder'),
    });

    const chips = h('div.row');
    const notes = h('div.stack.tight', { style: { flex: '1 1 100%', maxHeight: '10em', overflowY: 'auto', fontSize: '12.5px', color: 'var(--fg-muted)' } });
    const out = output(t('docker.empty'));

    const indentPicker = segmented(
      INDENTS.map((n) => ({ value: n, label: t('docker.indentN', { n }) })),
      s.indent,
      (value) => { s.indent = value; render(); },
    );

    const render = () => {
      chips.replaceChildren();
      notes.replaceChildren();

      const source = ta.value.trim();
      if (!source) { out.set(''); return; }

      let result;
      try {
        result = parseDockerRun(source);
      } catch (e) {
        out.set(e.message, true);
        return;
      }

      out.set(toCompose(result, { indent: Number(s.indent) }));

      const service = result.compose.services[result.service];
      chips.append(
        h('span.chip.accent', { text: result.service }),
        h('span.chip', { text: result.image }),
      );
      if (service.ports) chips.append(h('span.chip', { text: tn('docker.portCount', service.ports.length) }));
      if (service.volumes) chips.append(h('span.chip', { text: tn('docker.volumeCount', service.volumes.length) }));
      if (service.environment) chips.append(h('span.chip', { text: tn('docker.envCount', service.environment.length) }));
      if (service.privileged) chips.append(h('span.chip.warn', { text: t('docker.privilegedChip') }));

      if (result.notes.length) {
        // The callout the spec asks for: an option without an equivalent is
        // named here, never dropped in silence.
        notes.appendChild(h('div.hint', { text: t('docker.notesTitle') }));
        const list = h('ul.stack.tight');
        for (const n of result.notes) list.appendChild(h('li', { text: t(`docker.note.${n.key}`, n.params) }));
        notes.appendChild(list);
      }
      if (result.ignored.length) {
        notes.appendChild(h('div.hint', { text: t('docker.ignored', { options: result.ignored.join(' ') }) }));
      }
    };

    ta.addEventListener('input', render);

    const copyBtn = h('button.btn.sm', {
      type: 'button', icon: 'copy',
      onclick: () => (out.textContent ? copy(out.textContent) : toast(t('ui.nothingToCopy'), 'err')),
    }, t('ui.copy'));
    const downloadBtn = h('button.btn.sm.ghost', {
      type: 'button', icon: 'download',
      onclick: () => (out.textContent
        ? download('compose.yaml', out.textContent, 'application/yaml')
        : toast(t('ui.nothingToCopy'), 'err')),
    }, t('docker.download'));

    // Les remarques de conversion (options sans équivalent) restent au pied
    // du résultat, sous les yeux : jamais rangées dans un menu fermé.
    const wb = workbench({
      id: 'docker-run',
      sections: [
        { id: 'options', label: t('wb.sec.options'), icon: 'settings', body: field(t('docker.indent'), indentPicker) },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: h('p', { text: t('docker.commandHint') }) },
      ],
      actions: [
        h('button.btn.sm.ghost', { type: 'button', icon: 'terminal', onclick: () => { ta.value = t('docker.example'); render(); } }, t('docker.loadExample')),
        h('button.btn.sm.ghost', { type: 'button', icon: 'trash', onclick: () => { ta.value = ''; render(); } }, t('docker.clear')),
      ],
      bar: chips,
      stage: wbPanes(
        wbPane(t('docker.command'), ta),
        wbPane(t('docker.output'), out, [copyBtn, downloadBtn], notes)),
    });
    root.append(wb.el);
    render();
  },
};
