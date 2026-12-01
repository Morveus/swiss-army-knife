import { h, field, output, copy, toast, segmented, bytes as humanBytes } from '../ui.js';
import { store } from '../store.js';
import { t, tn, num } from '../i18n.js';
import { workbench, wbGroup, wbPanes, wbPane } from '../workbench.js';
import {
  parseInput, detectFormat, decode, toText, stats, toHex, LIMITS, ProtobufError,
} from '../lib/protobuf.js';

const FORMATS = ['auto', 'hex', 'base64'];
const VIEWS = ['tree', 'text'];

/* Un fichier déposé est du binaire quelconque : on le borne avant de le lire,
   et on le retranscrit en hexadécimal, seule forme que la zone de saisie sait
   représenter sans perte. Le plafond est bien plus bas que celui du décodeur
   (`LIMITS.maxBytes`) parce que la contrainte n'est pas la même : deux
   caractères par octet finissent dans une zone de saisie et dans le stockage
   local, réécrits à chaque frappe. Un message protobuf qu'on inspecte à la
   main tient très largement là-dedans. */
const MAX_FILE = 128 * 1024;

/* Le décodeur accepte bien plus de champs que l'œil n'en lit : au-delà, on
   arrête de fabriquer des nœuds plutôt que de figer l'onglet. La vue texte,
   elle, reste complète. */
const MAX_NODES = 2000;

/** Message lisible d'une erreur du décodeur. Les autres erreurs restent
    affichées telles quelles, sans jamais devenir du HTML. */
function explain(e) {
  if (e instanceof ProtobufError) {
    const label = t(e.code, e.params);
    return e.offset > 0 ? `${label} · ${t('pb.atOffset', { n: num(e.offset) })}` : label;
  }
  return e && e.message ? e.message : String(e);
}

export default {
  id: 'protobuf',
  mount(root) {
    const { s } = store('tool.protobuf', { input: '', format: 'auto', view: 'tree' });
    if (!FORMATS.includes(s.format)) s.format = 'auto';
    if (!VIEWS.includes(s.view)) s.view = 'tree';

    const status = h('div.row');
    const tree = h('div.stack.tight');
    const out = output(t('pb.empty'));
    const ta = h('textarea', { class: 'tall', spellcheck: 'false', value: s.input, placeholder: t('pb.placeholder') });

    /* ------------------------------- Arbre ------------------------------- */

    const chip = (text, cls = '') => h('span.chip', { class: cls, text });

    /** Une valeur possible : le nom de la lecture, puis la valeur en
        monospace. `textContent` partout, y compris pour une chaîne décodée. */
    function valueRow(v) {
      return h('div.row', { style: { gap: 'var(--sp-2)', alignItems: 'baseline', flexWrap: 'wrap' } },
        h('span', {
          text: t(`pb.kind.${v.kind}`),
          style: { fontSize: '11.5px', color: 'var(--fg-dim)', minWidth: '92px' },
        }),
        h('span', {
          text: v.value,
          style: {
            fontFamily: 'var(--font-mono)', fontSize: '12.5px', wordBreak: 'break-all', whiteSpace: 'pre-wrap',
          },
        }),
        h('button.btn.sm.ghost.icon', {
          type: 'button', icon: 'copy', title: t('ui.copy'), onclick: () => copy(v.value),
        }));
    }

    function head(f) {
      return h('div.row', { style: { gap: 'var(--sp-2)', alignItems: 'center', flexWrap: 'wrap' } },
        h('strong', { text: t('pb.fieldNumber', { n: f.number }), style: { fontFamily: 'var(--font-mono)' } }),
        chip(t(`pb.wire.${f.wireTypeName}`)),
        chip(t('pb.offset', { n: num(f.offset) })),
        chip(t('pb.len', { n: num(f.length) })));
    }

    /** Rend une liste de champs. La profondeur est déjà plafonnée par le
        décodeur : cette récursion ne peut pas dépasser `LIMITS.maxDepth`. */
    function renderFields(fields, budget) {
      const nodes = [];
      for (const f of fields) {
        if (budget.left <= 0) break;
        budget.left -= 1;
        const nested = f.message || f.group;
        const body = h('div.stack.tight', {
          style: { paddingLeft: 'var(--sp-3)', borderLeft: '2px solid var(--border)', marginTop: 'var(--sp-2)' },
        });
        for (const v of f.values) body.appendChild(valueRow(v));
        if (nested) {
          body.appendChild(h('div', {
            text: tn(f.group ? 'pb.groupOf' : 'pb.messageOf', nested.length),
            style: { fontSize: '11.5px', color: 'var(--fg-dim)', marginTop: 'var(--sp-1)' },
          }));
          for (const child of renderFields(nested, budget)) body.appendChild(child);
        }
        nodes.push(h('details', {
          open: true,
          style: { border: '1px solid var(--border)', borderRadius: 'var(--r-md)', padding: 'var(--sp-2)' },
        }, h('summary', { style: { cursor: 'pointer' } }, head(f)), body));
      }
      return nodes;
    }

    /* ------------------------------- Rendu -------------------------------- */

    let lastText = '';

    const render = () => {
      status.replaceChildren();
      tree.replaceChildren();
      out.set('');
      lastText = '';

      const text = ta.value.trim();
      if (!text) return;

      let buf;
      try {
        buf = parseInput(ta.value, s.format);
      } catch (e) {
        status.appendChild(chip(t('pb.badInput'), 'danger'));
        out.set(explain(e), true);
        tree.appendChild(h('p', { text: explain(e), style: { color: 'var(--danger)' } }));
        return;
      }

      if (buf.length === 0) return;

      let result;
      try {
        result = decode(buf);
      } catch (e) {
        status.append(chip(t('pb.invalid'), 'danger'), chip(tn('pb.bytes', buf.length)));
        const msg = explain(e);
        out.set(msg, true);
        tree.appendChild(h('p', { text: msg, style: { color: 'var(--danger)' } }));
        return;
      }

      const st = stats(result.fields);
      const detected = s.format === 'auto' ? detectFormat(ta.value) : s.format;
      status.append(
        chip(t('pb.valid'), 'ok'),
        chip(t(`pb.format.${detected === 'unknown' ? 'hex' : detected}`)),
        chip(tn('pb.bytes', buf.length)),
        chip(tn('pb.fields', st.count)),
        chip(t('pb.depth', { n: num(st.depth) })),
      );

      lastText = toText(result.fields);
      out.set(lastText);
      if (result.fields.length === 0) {
        tree.appendChild(h('p', { text: t('pb.noField'), style: { color: 'var(--fg-dim)' } }));
      } else {
        const budget = { left: MAX_NODES };
        for (const node of renderFields(result.fields, budget)) tree.appendChild(node);
        if (budget.left <= 0) {
          tree.appendChild(h('p', {
            text: t('pb.truncatedView', { n: num(MAX_NODES) }),
            style: { fontSize: '12px', color: 'var(--fg-dim)' },
          }));
        }
      }
    };

    const apply = () => {
      tree.hidden = s.view !== 'tree';
      textPane.hidden = s.view !== 'text';
      render();
    };

    /* ------------------------------ Fichier ------------------------------- */

    const fileInput = h('input', { type: 'file', hidden: true });
    const drop = h('div', {
      style: {
        display: 'grid', placeItems: 'center', gap: 'var(--sp-1)', padding: 'var(--sp-4)', textAlign: 'center',
        border: '2px dashed var(--border)', borderRadius: 'var(--r-lg)', background: 'var(--surface-2)', cursor: 'pointer',
      },
    }, h('strong', { text: t('pb.dropTitle') }),
      h('span', { text: t('pb.dropHint'), style: { fontSize: '13px', color: 'var(--fg-dim)' } }));

    async function fromFile(file) {
      if (!file) return;
      if (file.size > MAX_FILE) { toast(t('pb.fileTooBig', { n: humanBytes(MAX_FILE) }), 'err'); return; }
      try {
        const buf = new Uint8Array(await file.arrayBuffer());
        ta.value = toHex(buf);
        s.input = ta.value;
        s.format = 'hex';
        const fresh = buildFormatSeg();
        formatSeg.replaceWith(fresh);
        formatSeg = fresh;
        apply();
      } catch { toast(t('pb.fileError'), 'err'); }
    }

    drop.addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', () => { fromFile(fileInput.files?.[0]); fileInput.value = ''; });
    for (const ev of ['dragenter', 'dragover']) {
      drop.addEventListener(ev, (e) => { e.preventDefault(); drop.style.borderColor = 'var(--accent)'; });
    }
    for (const ev of ['dragleave', 'drop']) {
      drop.addEventListener(ev, (e) => { e.preventDefault(); drop.style.borderColor = 'var(--border)'; });
    }
    drop.addEventListener('drop', (e) => fromFile(e.dataTransfer?.files?.[0]));

    /* ------------------------------ Câblage ------------------------------- */

    ta.addEventListener('input', () => { s.input = ta.value; render(); });

    const buildFormatSeg = () => segmented(
      FORMATS.map((f) => ({ value: f, label: t(`pb.format.${f}`) })),
      s.format,
      (v) => { s.format = v; render(); },
    );
    let formatSeg = buildFormatSeg();

    const viewSeg = segmented(
      VIEWS.map((v) => ({ value: v, label: t(`pb.view.${v}`) })),
      s.view,
      (v) => { s.view = v; apply(); },
    );

    // Le volet de droite montre l'arbre ou le texte, selon la vue choisie.
    const textPane = out;
    Object.assign(tree.style, { flex: '1 1 auto', minHeight: '0', overflow: 'auto' });
    const resultPane = wbPane(null, tree, [viewSeg,
      h('button.btn.sm', {
        type: 'button', icon: 'copy', onclick: () => (lastText ? copy(lastText) : toast(t('pb.nothingToCopy'), 'err')),
      }, t('ui.copy'))]);
    resultPane.querySelector('.wb-pane-body').append(out);

    const wb = workbench({
      id: 'protobuf',
      sections: [
        { id: 'options', label: t('wb.sec.options'), icon: 'settings', body: wbGroup(t('pb.inputFormat'), formatSeg) },
        { id: 'file', label: t('wb.sec.file'), icon: 'file', body: h('div.stack', {}, drop, fileInput) },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: () => [
          ['about', undefined],
          ['ambiguity', undefined],
          ['safety', { depth: num(LIMITS.maxDepth), fields: num(LIMITS.maxFields) }],
        ].map(([key, params]) => h('p', { text: t(`pb.${key}`, params) })) },
      ],
      bar: status,
      stage: wbPanes(
        wbPane(t('pb.source'), ta, h('button.btn.sm.ghost', {
          type: 'button', icon: 'trash',
          onclick: () => { ta.value = ''; s.input = ''; apply(); ta.focus(); },
        }, t('pb.clear'))),
        resultPane),
    });
    root.append(wb.el);

    apply();
  },
};
