import { h, field, output, copy, toast, clear, download } from '../ui.js';
import { store } from '../store.js';
import { enc, dec } from '../lib/codec.js';
import { split, combine, parseShare, fingerprint, MIN_K, MAX_N } from '../lib/shamir.js';
import { qrSvg, svgToString, svgToPng } from '../lib/qr-svg.js';
import { t } from '../i18n.js';
import { workbench, wbPanes, wbPane } from '../workbench.js';

/* Deliberate exception to the rule that governs the rest of the application,
   where everything is written to localStorage as you type: NEITHER the secret
   NOR the parts are ever persisted, exactly like the HMAC key and the JWT
   secret. `store` below holds k and n, and nothing else — please do not
   "fix" that by binding the text areas onto it. Everything else lives in
   memory and is wiped when the tool is left (`sak:unmount`). */
const PERSISTED = { k: 3, n: 5 };

/* Masking a textarea has no portable answer: `-webkit-text-security` is the
   real one where it exists, and a transparent text under its own shadow is
   the fallback — unreadable either way, which is what matters here. */
const maskClass = () => {
  try {
    if (CSS.supports('-webkit-text-security', 'disc')) return 'mask-dots';
  } catch { /* CSS.supports is missing: fall through */ }
  return 'mask-blur';
};

/** Eye button masking a text area through CSS, without touching its value. */
function revealToggle(node, { revealed = false } = {}) {
  const cls = maskClass();
  let shown = revealed;
  const btn = h('button.btn.sm.ghost', { type: 'button' });
  const paint = () => {
    node.classList.toggle(cls, !shown);
    clear(btn).append(h('span', { icon: 'eye' }), shown ? t('shamir.hide') : t('shamir.show'));
    btn.setAttribute('aria-pressed', String(shown));
  };
  btn.addEventListener('click', () => { shown = !shown; paint(); });
  paint();
  return btn;
}

/* The recovered secret is masked the only way that owes nothing to CSS
   support: while it is hidden, it is simply not in the document. */
function outputToggle(out, getText) {
  let shown = false;
  const btn = h('button.btn.sm.ghost', { type: 'button' });
  const paint = () => {
    const text = getText();
    out.set(shown ? text : '•'.repeat(Math.min(64, [...text].length)));
    clear(btn).append(h('span', { icon: 'eye' }), shown ? t('shamir.hide') : t('shamir.show'));
    btn.setAttribute('aria-pressed', String(shown));
  };
  btn.addEventListener('click', () => { shown = !shown; paint(); });
  paint();
  return btn;
}

/* The split costs one field multiplication per byte, per part, per degree:
   at 255 parts and a 255 threshold, a secret of a few kilobytes is already
   hundreds of millions of operations, and the tab freezes. Nothing legitimate
   comes near this ceiling — a part carrying 4 kB of secret is 6600 characters
   to copy out by hand — so it is a guard rail, not a limit anyone will meet. */
const MAX_SECRET_BYTES = 4096;

/* Correction d'erreur des QR : « Q » récupère un quart du symbole abîmé. Une
   part se range dans un tiroir, se photocopie et se photographie à la va-vite
   — c'est exactement la situation où les 25 % servent, et une part reste assez
   courte pour que le symbole ne gonfle pas pour autant. */
const QR_EC = 'Q';

/**
 * Panneau QR d'une part : le symbole, puis de quoi l'emporter. Il n'existe
 * dans le document que tant qu'il est affiché — comme le reste de cet outil,
 * rien n'en survit à un « Vider » ni au départ de l'outil.
 */
function qrPanel(line, { setId, index }) {
  const box = h('div.stack.tight');
  let svg = null;
  try {
    ({ svg } = qrSvg(line, { ec: QR_EC, margin: 4, scale: 8 }));
  } catch {
    // Un secret volumineux donne une part qu'aucune version de QR ne porte :
    // on le dit, plutôt que d'afficher un symbole tronqué et illisible.
    box.appendChild(h('div.out.err', { text: t('shamir.qrTooLong') }));
    return box;
  }
  svg.style.maxWidth = '260px';
  svg.style.width = '100%';
  svg.style.height = 'auto';
  svg.style.borderRadius = 'var(--r-md)';
  const name = `shamir-${setId}-part${index}`;
  box.append(
    h('div', { style: { display: 'grid', placeItems: 'center', padding: 'var(--sp-3)', background: 'var(--surface-2)', borderRadius: 'var(--r-lg)', border: '1px solid var(--border-soft)' } }, svg),
    h('div.row', {},
      h('button.btn.sm.ghost', { type: 'button', icon: 'download', onclick: () => download(`${name}.svg`, svgToString(svg), 'image/svg+xml') }, 'SVG'),
      h('button.btn.sm.ghost', {
        type: 'button',
        icon: 'image',
        onclick: () => svgToPng(svg)
          .then((blob) => download(`${name}.png`, blob, 'image/png'))
          .catch(() => toast(t('shamir.qrPngFailed'), 'err')),
      }, 'PNG'),
    ),
    h('p', { class: 'hint', style: { fontSize: '12px', color: 'var(--fg-dim)' }, text: t('shamir.qrHint') }),
  );
  return box;
}

/** Bouton qui montre et cache le QR d'une part, caché au départ. */
function qrToggle(host, line, parsed) {
  let shown = false;
  const btn = h('button.btn.sm.ghost', { type: 'button' });
  const paint = () => {
    clear(btn).append(h('span', { icon: 'qr' }), shown ? t('shamir.qrHide') : t('shamir.qrShow'));
    btn.setAttribute('aria-pressed', String(shown));
    clear(host);
    if (shown) host.appendChild(qrPanel(line, parsed));
  };
  btn.addEventListener('click', () => { shown = !shown; paint(); });
  paint();
  return btn;
}

const clampInt = (value, min, max, fallback) => {
  const n = Number(value);
  return Number.isInteger(n) ? Math.min(max, Math.max(min, n)) : fallback;
};

export default {
  id: 'shamir',
  mount(root) {
    const { s } = store('tool.shamir', PERSISTED);
    /* Each mode is a menu of the workbench: its form in that menu, its
       result in the work area, its buttons in the pinned actions. Switching
       mode wipes and rebuilds the pane: no share or secret survives it. */
    const hosts = { split: h('div.stack'), combine: h('div.stack') };
    const stage = h('div.wb-host');
    let actionsHost = null;
    let mode = '';
    let wipeCurrent = () => {};

    const show = (which) => {
      wipeCurrent();
      mode = which;
      const pane = which === 'combine' ? combinePane() : splitPane();
      for (const [key, host] of Object.entries(hosts)) host.replaceChildren(...(key === which ? pane.form : []));
      stage.replaceChildren(pane.result);
      actionsHost?.replaceChildren(...pane.actions);
    };

    /* ------------------------------ Split ------------------------------- */
    function splitPane() {
      const secret = h('textarea', { spellcheck: 'false', autocomplete: 'off', rows: '3', placeholder: t('shamir.secretPlaceholder') });
      const kIn = h('input', { type: 'number', min: String(MIN_K), max: String(MAX_N), value: String(clampInt(s.k, MIN_K, MAX_N, 3)) });
      const nIn = h('input', { type: 'number', min: String(MIN_K), max: String(MAX_N), value: String(clampInt(s.n, MIN_K, MAX_N, 5)) });
      const results = h('div.stack.tight');
      const status = h('div.row');
      let shares = [];

      const wipe = () => { secret.value = ''; shares = []; clear(results); clear(status); };

      const run = async () => {
        clear(results); clear(status);
        shares = [];
        const k = clampInt(kIn.value, MIN_K, MAX_N, 3);
        const n = clampInt(nIn.value, MIN_K, MAX_N, 5);
        kIn.value = String(k); nIn.value = String(n);
        s.k = k; s.n = n;
        if (k > n) { status.appendChild(h('span.chip.danger', { text: t('shamir.kOverN') })); return; }
        if (!secret.value) { status.appendChild(h('span.chip.warn', { text: t('shamir.noSecret') })); return; }

        const bytes = enc.encode(secret.value);
        if (bytes.length > MAX_SECRET_BYTES) {
          status.appendChild(h('span.chip.danger', { text: t('shamir.tooBig', { max: MAX_SECRET_BYTES, size: bytes.length }) }));
          return;
        }
        try { shares = split(bytes, k, n); }
        catch (e) { status.appendChild(h('span.chip.danger', { text: e.message })); return; }

        status.append(
          h('span.chip.accent', { text: t('shamir.setId', { id: parseShare(shares[0]).setId }) }),
          h('span.chip', { text: t('shamir.recap', { k, n }) }),
        );

        for (const line of shares) {
          const parsed = parseShare(line);
          const out = output();
          out.set(line);
          const qrHost = h('div');
          results.appendChild(h('section.card', {}, h('div.card-body.stack.tight', {},
            h('div.row', {},
              h('span.chip.accent', { text: t('shamir.partNo', { index: parsed.index, n }) }),
              h('span.chip', { text: t('shamir.check', { code: parsed.checksum }) }),
              h('button.btn.sm.ghost', { type: 'button', icon: 'copy', onclick: () => copy(line) }, t('ui.copy')),
              qrToggle(qrHost, line, parsed),
            ),
            out,
            qrHost,
          )));
        }

        results.appendChild(h('div.row', {},
          h('button.btn.sm', { type: 'button', icon: 'copy', onclick: () => copy(shares.join('\n')) }, t('shamir.copyAll')),
        ));

        // Offered, never imposed: whoever holds the fingerprint can confirm a
        // guessed secret. It is a minor leak, taken on knowingly, in exchange
        // for the only real proof that the right secret came back.
        const fpOut = output(t('shamir.fpHidden'));
        const fpBtn = h('button.btn.sm.ghost', { type: 'button', icon: 'eye' }, t('shamir.showFp'));
        fpBtn.addEventListener('click', async () => {
          fpOut.set(await fingerprint(bytes));
          fpBtn.remove();
        }, { once: true });
        results.appendChild(h('section.card', {}, h('div.card-body.stack.tight', {},
          field(t('shamir.fingerprint'), fpOut, t('shamir.fpHint')),
          h('div.row', {}, fpBtn),
        )));
      };

      const form = [
        h('div.stack.tight', {},
          field(t('shamir.secret'), secret, t('shamir.secretHint')),
          h('div.row', {}, revealToggle(secret)),
        ),
        h('div.grid2', {},
          field(t('shamir.threshold'), kIn, t('shamir.thresholdHint')),
          field(t('shamir.total'), nIn, t('shamir.totalHint')),
        ),
        h('p.wb-note', { text: t('shamir.integrityWarning') }),
      ];
      const actions = [
        h('button.btn.primary', { type: 'button', icon: 'scissors', onclick: run }, t('shamir.doSplit')),
        h('button.btn.ghost', { type: 'button', icon: 'trash', onclick: () => { wipe(); toast(t('shamir.wiped')); } }, t('shamir.wipe')),
      ];
      const result = h('div.wb-scroll.stack', {}, status, results);
      wipeCurrent = wipe;
      return { form, result, actions };
    }

    /* ----------------------------- Combine ------------------------------ */
    function combinePane() {
      const input = h('textarea', { spellcheck: 'false', autocomplete: 'off', rows: '6', placeholder: t('shamir.pastePlaceholder') });
      const lines = h('div.row');
      const status = h('div.row');
      const out = output(t('shamir.secretHidden'));
      const actions = h('div.row');
      let secretText = '';

      const wipe = () => { input.value = ''; secretText = ''; out.set(''); clear(lines); clear(status); clear(actions); };

      const render = async () => {
        clear(lines); clear(status); clear(actions);
        secretText = '';
        out.set('');
        const raw = input.value.split(/[\r\n]+/).map((l) => l.trim()).filter(Boolean);
        if (!raw.length) return;

        // Every line is validated before anything is computed: a share whose
        // checksum does not land is refused straight away rather than folded
        // into a plausible-looking wrong secret.
        const parsed = [];
        for (const line of raw) {
          try {
            const p = parseShare(line);
            parsed.push(p);
            lines.appendChild(h('span.chip.ok', { text: t('shamir.lineOk', { index: p.index, code: p.checksum }) }));
          } catch (e) {
            lines.appendChild(h('span.chip.danger', { text: e.message }));
          }
        }
        if (parsed.length !== raw.length) { status.appendChild(h('span.chip.danger', { text: t('shamir.someRefused') })); return; }

        let result;
        try { result = combine(raw); }
        catch (e) { status.appendChild(h('span.chip.danger', { text: e.message })); return; }

        try { secretText = dec.decode(result.bytes); }
        catch { status.appendChild(h('span.chip.danger', { text: t('shamir.notUtf8') })); return; }

        status.append(
          h('span.chip.accent', { text: t('shamir.setId', { id: result.setId }) }),
          h('span.chip', { text: t('shamir.usedParts', { list: result.used.join(', '), k: result.k }) }),
          result.crossChecked.length
            ? h('span.chip.ok', { text: t('shamir.crossChecked', { n: result.crossChecked.length }) })
            : h('span.chip.warn', { text: t('shamir.noCrossCheck') }),
        );
        actions.append(
          outputToggle(out, () => secretText),
          h('button.btn.sm.ghost', { type: 'button', icon: 'copy', onclick: () => copy(secretText) }, t('ui.copy')),
          h('button.btn.sm.ghost', {
            type: 'button', icon: 'hash',
            onclick: async (e) => { status.appendChild(h('span.chip', { text: t('shamir.fpIs', { fp: await fingerprint(result.bytes) }) })); e.currentTarget.remove(); },
          }, t('shamir.showFp')),
        );
      };

      input.addEventListener('input', render);

      const form = [
        h('p.wb-note', { text: t('shamir.partsHint') }),
        h('p.wb-note', { text: t('shamir.unverifiedWarning') }),
      ];
      const pinned = [
        h('button.btn.ghost', { type: 'button', icon: 'trash', onclick: () => { wipe(); toast(t('shamir.wiped')); } }, t('shamir.wipe')),
      ];
      const result = wbPanes(
        wbPane(t('shamir.parts'), input, null, lines),
        wbPane(t('shamir.recovered'), h('div.wb-scroll.stack.tight', {}, status, out, actions)),
      );
      wipeCurrent = wipe;
      return { form, result, actions: pinned };
    }

    let wb = null;
    wb = workbench({
      id: 'shamir',
      sections: [
        { id: 'split', label: t('shamir.tabSplit'), icon: 'scissors', body: hosts.split },
        { id: 'combine', label: t('shamir.tabCombine'), icon: 'duplicate', body: hosts.combine },
      ],
      onSelect: (id) => { if (wb && id !== mode) show(id); },
      actions: [],
      stage,
    });
    actionsHost = wb.rail.querySelector('.wb-actions');
    root.append(wb.el);
    show(wb.current === 'combine' ? 'combine' : 'split');

    // Leaving the tool empties it: nothing survives in memory either.
    root.addEventListener('sak:unmount', () => { wipeCurrent(); wipeCurrent = () => {}; });
  },
};
