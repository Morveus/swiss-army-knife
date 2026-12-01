import { h, field, output, copy, toast, clear, debounce } from '../ui.js';
import { store } from '../store.js';
import { bytesToHex, hexToBytes } from '../lib/codec.js';
import {
  WORD_COUNTS, ENTROPY_BYTES, DEFAULT_WORDS, MAX_PHRASE_CHARS,
  randomEntropy, entropyToWords, checkPhrase, phraseToSeed,
} from '../lib/bip39.js';
import { LANGUAGES, loadWords, cachedWords } from '../lib/wordlists.js';
import { t } from '../i18n.js';
import { workbench } from '../workbench.js';

/* Same deliberate exception as Shamir, HMAC and JWT: NOTHING sensitive is
   persisted. The phrase, the entropy, the passphrase and the seed live in
   memory and are wiped when the tool is left. `store` below holds the shape
   of the request — how many words, in which language — and nothing else.
   Please do not "fix" that by binding the fields onto it.

   English by default, and deliberately so — unlike the passphrase tool next
   door, which follows the browser. A passphrase is read by a human, so its
   language is a matter of taste; a mnemonic is read by a wallet, and the
   English list is the one they all understand. The other five stay one
   selector away for whoever knows what they are doing. */
const PERSISTED = { mode: 'generate', words: DEFAULT_WORDS, lang: 'en', ownEntropy: false };

/* Masking a text field has no portable answer; the same two-step fallback as
   Shamir, for the same reason. */
const maskClass = () => {
  try {
    if (CSS.supports('-webkit-text-security', 'disc')) return 'mask-dots';
  } catch { /* CSS.supports is missing: fall through */ }
  return 'mask-blur';
};

/** Eye button masking a field through CSS, without touching its value. */
function revealToggle(node, label) {
  const cls = maskClass();
  let shown = false;
  const btn = h('button.btn.sm.ghost', { type: 'button', 'aria-label': label });
  const paint = () => {
    node.classList.toggle(cls, !shown);
    clear(btn).append(h('span', { icon: 'eye' }), shown ? t('bip39.hide') : t('bip39.show'));
    btn.setAttribute('aria-pressed', String(shown));
  };
  btn.addEventListener('click', () => { shown = !shown; paint(); });
  paint();
  return btn;
}

/** The phrase, word by word, numbered. `bad` marks the ones out of the list. */
function wordGrid(words, bad = new Set()) {
  const wrap = h('div.row', { style: { flexWrap: 'wrap', gap: 'var(--sp-2)' } });
  words.forEach((word, i) => {
    wrap.appendChild(h('span.chip', { class: bad.has(i) ? 'danger' : '' },
      h('span', { text: String(i + 1), style: { color: 'var(--fg-dim)', marginRight: '.4em', fontVariantNumeric: 'tabular-nums' } }),
      h('code', { text: word })));
  });
  return wrap;
}

export default {
  id: 'bip39',
  mount(root) {
    const { s } = store('tool.bip39', PERSISTED);
    // A setting read back from localStorage is not necessarily a known language.
    if (!LANGUAGES.some((l) => l.id === s.lang)) s.lang = PERSISTED.lang;
    if (!WORD_COUNTS.includes(s.words)) s.words = DEFAULT_WORDS;

    /* Each mode is a menu of the workbench: its form goes in that menu, its
       result in the work area, its buttons in the pinned actions. Switching
       mode rebuilds the pane, so nothing of the previous one survives. */
    const hosts = { generate: h('div.stack'), verify: h('div.stack') };
    const stage = h('div.stack');
    let actionsHost = null;
    let wipeCurrent = () => {};

    const show = (which) => {
      wipeCurrent();
      wipeCurrent = () => {};
      s.mode = which;
      const pane = which === 'verify' ? verifyPane() : generatePane();
      for (const [key, host] of Object.entries(hosts)) host.replaceChildren(...(key === which ? pane.form : []));
      stage.replaceChildren(pane.result);
      actionsHost?.replaceChildren(...pane.actions);
    };

    /* A language selector wired to the shared setting. Each list is some
       fifteen kilobytes, downloaded when the tool opens and when the language
       changes — never all six. */
    const langSelect = (onchange) => {
      const sel = h('select', {}, ...LANGUAGES.map((l) => h('option', { value: l.id, text: l.label, selected: s.lang === l.id })));
      sel.addEventListener('change', () => { s.lang = sel.value; onchange(); });
      return sel;
    };

    const withList = (onready, onfail) => {
      const wanted = s.lang;
      if (cachedWords(wanted)) { onready(cachedWords(wanted)); return; }
      loadWords(wanted)
        .then((list) => { if (s.lang === wanted) onready(list); })
        .catch(() => { toast(t('bip39.dictUnavailable'), 'err'); onfail?.(); });
    };

    /* ---------------------------- Seed panel ---------------------------- */

    /* Shared by both panes: the passphrase — the standard's optional 25th
       word — and the seed it produces. Both are secrets, so neither is
       persisted, and `wipe` empties them when the pane goes away. */
    function seedPanel(getPhrase) {
      const pass = h('input', { type: 'text', autocomplete: 'off', spellcheck: 'false', placeholder: t('bip39.passphrasePlaceholder'), maxlength: String(MAX_PHRASE_CHARS) });
      const out = output(t('bip39.seedPlaceholder'));
      let seedHex = '';
      let run = 0;

      const compute = async () => {
        const token = ++run;
        const phrase = getPhrase();
        seedHex = '';
        if (!phrase) { out.set(''); return; }
        try {
          const seed = await phraseToSeed(phrase, pass.value);
          if (token !== run) return;                     // a later keystroke won already
          seedHex = bytesToHex(seed);
          out.set(seedHex);
        } catch (e) {
          if (token !== run) return;
          out.set(e.message, true);
        }
      };
      const recompute = debounce(compute, 200);
      pass.addEventListener('input', recompute);

      const form = h('div.stack', {},
        /* The eye button sits beside the field rather than inside it: a
           `<label>` wrapping a button hands the button the label's click. */
        h('div.row', { style: { gap: 'var(--sp-2)', alignItems: 'flex-end' } },
          h('div', { style: { flex: '1' } }, field(t('bip39.passphrase'), pass, t('bip39.passphraseHint'))),
          revealToggle(pass, t('bip39.passphrase'))));
      const node = h('div.stack.tight', {},
        h('div.row', { style: { justifyContent: 'space-between', alignItems: 'center' } },
          h('span.note', { text: t('bip39.seedLabel') }),
          h('button.btn.sm.ghost.icon', { type: 'button', icon: 'copy', title: t('ui.copy'), onclick: () => (seedHex ? copy(seedHex) : toast(t('bip39.nothingYet'), 'err')) })),
        out,
      );
      return { form, node, refresh: compute, wipe: () => { pass.value = ''; seedHex = ''; out.set(''); } };
    }

    /* ---------------------------- Generate ------------------------------ */

    function generatePane() {
      const info = h('div.row', { style: { flexWrap: 'wrap' } });
      const list = h('div');
      const entropyOut = output(t('bip39.entropyPlaceholder'));
      const hexInput = h('input', { type: 'text', autocomplete: 'off', spellcheck: 'false', placeholder: t('bip39.ownEntropyPlaceholder'), maxlength: '160' });
      const hexRow = h('div.stack.tight');
      let phrase = '';
      let entropyHex = '';

      const seed = seedPanel(() => phrase);

      const render = async (entropy, listWords) => {
        const words = await entropyToWords(entropy, listWords);
        phrase = words.join(' ');
        entropyHex = bytesToHex(entropy);
        entropyOut.set(entropyHex);
        clear(list).appendChild(wordGrid(words));
        const bits = entropy.length * 8;
        info.replaceChildren(
          h('span.chip.ok', { text: t('bip39.checksumOk') }),
          h('span.chip', { text: t('bip39.entropyBits', { n: bits }) }),
          h('span.chip', { text: t('bip39.checksumBits', { n: bits / 32 }) }),
          h('span.chip', { text: t('bip39.wordCount', { n: words.length }) }));
        await seed.refresh();
      };

      const fromOwn = (listWords) => {
        const raw = hexInput.value.trim();
        if (!raw) { clear(list); info.replaceChildren(h('span.chip', { text: t('bip39.ownEntropyWaiting') })); phrase = ''; entropyOut.set(''); seed.refresh(); return; }
        let bytes;
        try { bytes = hexToBytes(raw); }
        catch (e) { info.replaceChildren(h('span.chip.danger', { text: e.message })); clear(list); phrase = ''; entropyOut.set(''); seed.refresh(); return; }
        if (!ENTROPY_BYTES.includes(bytes.length)) {
          info.replaceChildren(h('span.chip.danger', { text: t('bip39.badEntropySize', { n: bytes.length, sizes: ENTROPY_BYTES.join(', ') }) }));
          clear(list); phrase = ''; entropyOut.set(''); seed.refresh(); return;
        }
        render(bytes, listWords).catch(() => toast(t('bip39.failed'), 'err'));
      };

      const draw = () => {
        info.replaceChildren(h('span.chip', { text: t('bip39.dictLoading') }));
        withList((listWords) => {
          if (s.ownEntropy) fromOwn(listWords);
          else render(randomEntropy(s.words), listWords).catch(() => toast(t('bip39.failed'), 'err'));
        }, () => info.replaceChildren(h('span.chip.danger', { text: t('bip39.dictUnavailable') })));
      };

      hexInput.addEventListener('input', debounce(() => { if (s.ownEntropy) withList(fromOwn); }, 200));

      const countSel = h('select', {}, ...WORD_COUNTS.map((n) => h('option', { value: String(n), text: t('bip39.nWords', { n }), selected: s.words === n })));
      countSel.addEventListener('change', () => {
        s.words = Number(countSel.value);
        hexInput.placeholder = t('bip39.ownEntropyPlaceholder');
        draw();
      });

      const own = h('input', { type: 'checkbox', checked: !!s.ownEntropy });
      own.addEventListener('change', () => {
        s.ownEntropy = own.checked;
        hexRow.style.display = own.checked ? '' : 'none';
        draw();
      });
      hexRow.append(field(t('bip39.ownEntropyLabel'), hexInput, t('bip39.ownEntropyHint', { sizes: ENTROPY_BYTES.join(', ') })));
      hexRow.style.display = s.ownEntropy ? '' : 'none';

      const form = [
        h('div.grid2', {},
          field(t('bip39.length'), countSel),
          field(t('bip39.dictionary'), langSelect(draw)),
          /* Not a `label.field`: the control here is itself a `<label>`, and
             nesting two of them would give the switch two labels. */
          h('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '12.5px', color: 'var(--fg-muted)', fontWeight: '600' } },
            h('span', { text: t('bip39.entropySource') }),
            h('label.switch', {}, own, h('span.track', {}, h('span.thumb')), h('span', { text: t('bip39.ownEntropy') })))),
        hexRow,
        seed.form,
      ];
      const actions = [
        h('button.btn.primary', { type: 'button', icon: 'refresh', onclick: draw }, t('bip39.regenerate')),
        h('button.btn.ghost', { type: 'button', icon: 'copy', onclick: () => (phrase ? copy(phrase, t('bip39.phraseCopied')) : toast(t('bip39.nothingYet'), 'err')) }, t('bip39.copyPhrase')),
      ];
      const result = h('div.stack', {},
        h('section.card', {}, h('div.card-body.stack', {}, list, info)),
        h('div.row', { style: { justifyContent: 'space-between', alignItems: 'center' } },
          h('span.note', { text: t('bip39.entropyLabel') }),
          h('button.btn.sm.ghost.icon', { type: 'button', icon: 'copy', title: t('ui.copy'), onclick: () => (entropyHex ? copy(entropyHex) : toast(t('bip39.nothingYet'), 'err')) })),
        entropyOut,
        seed.node,
      );

      wipeCurrent = () => {
        phrase = ''; entropyHex = '';
        hexInput.value = ''; entropyOut.set(''); clear(list); seed.wipe();
      };
      draw();
      return { form, result, actions };
    }

    /* ----------------------------- Verify ------------------------------- */

    function verifyPane() {
      const input = h('textarea', { rows: '3', autocomplete: 'off', spellcheck: 'false', placeholder: t('bip39.verifyPlaceholder'), maxlength: String(MAX_PHRASE_CHARS) });
      const info = h('div.row', { style: { flexWrap: 'wrap' } });
      const list = h('div');
      const entropyOut = output(t('bip39.entropyPlaceholder'));
      let entropyHex = '';
      let goodPhrase = '';

      const seed = seedPanel(() => goodPhrase);

      const clearAll = () => { entropyHex = ''; goodPhrase = ''; entropyOut.set(''); clear(list); seed.refresh(); };

      const run = async (listWords) => {
        let res;
        try { res = await checkPhrase(input.value, listWords); }
        catch (e) { info.replaceChildren(h('span.chip.danger', { text: e.message })); clearAll(); return; }

        if (!res.count) { info.replaceChildren(h('span.chip', { text: t('bip39.verifyWaiting') })); clearAll(); return; }

        const bad = new Set(res.unknown.map((u) => u.at));
        clear(list).appendChild(wordGrid(res.words, bad));

        const chips = [h('span.chip', { class: res.countOk ? '' : 'danger', text: t('bip39.wordCount', { n: res.count }) })];
        // Three failures, three messages: a word out of the list, a wrong
        // count and a wrong checksum call for three different corrections.
        if (!res.countOk) chips.push(h('span.chip.danger', { text: t('bip39.badWordCount', { sizes: WORD_COUNTS.join(', ') }) }));
        if (res.unknown.length) chips.push(h('span.chip.danger', { text: t('bip39.unknownWords', { list: res.unknown.map((u) => u.word).join(', ') }) }));
        if (res.countOk && !res.unknown.length) {
          chips.push(res.checksumOk
            ? h('span.chip.ok', { text: t('bip39.checksumOk') })
            : h('span.chip.danger', { text: t('bip39.checksumBad') }));
        }
        info.replaceChildren(...chips);

        if (res.entropy) { entropyHex = bytesToHex(res.entropy); entropyOut.set(entropyHex); }
        else { entropyHex = ''; entropyOut.set(''); }
        // The seed of a phrase whose checksum is wrong would be a wrong seed
        // shown without a word of warning: it is simply not computed.
        goodPhrase = res.ok ? res.words.join(' ') : '';
        await seed.refresh();
      };

      const recheck = debounce(() => withList((listWords) => run(listWords).catch(() => toast(t('bip39.failed'), 'err'))), 200);
      input.addEventListener('input', recheck);

      const form = [
        field(t('bip39.dictionary'), langSelect(recheck)),
        field(t('bip39.verifyLabel'), input, t('bip39.verifyHint')),
        seed.form,
      ];
      const actions = [
        h('button.btn.ghost', { type: 'button', icon: 'trash', onclick: () => { input.value = ''; recheck(); } }, t('bip39.wipe')),
      ];
      const result = h('div.stack', {},
        h('section.card', {}, h('div.card-body.stack', {}, list, info)),
        h('div.row', { style: { justifyContent: 'space-between', alignItems: 'center' } },
          h('span.note', { text: t('bip39.entropyLabel') }),
          h('button.btn.sm.ghost.icon', { type: 'button', icon: 'copy', title: t('ui.copy'), onclick: () => (entropyHex ? copy(entropyHex) : toast(t('bip39.nothingYet'), 'err')) })),
        entropyOut,
        seed.node,
      );

      wipeCurrent = () => { input.value = ''; clearAll(); clear(info); seed.wipe(); };
      recheck();
      return { form, result, actions };
    }

    /* ------------------------------ Frame ------------------------------- */

    let wb = null;
    wb = workbench({
      id: 'bip39',
      sections: [
        { id: 'generate', label: t('bip39.tabGenerate'), icon: 'dice', body: hosts.generate },
        { id: 'verify', label: t('bip39.tabVerify'), icon: 'check', body: hosts.verify },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: [
          h('p.wb-note', { text: t('bip39.warning1') }),
          h('p.wb-note', { text: t('bip39.warning2') }),
          h('p.wb-note', { text: t('bip39.note') }),
        ] },
      ],
      onSelect: (id) => { if (wb && (id === 'generate' || id === 'verify') && id !== s.mode) show(id); },
      actions: [],
      /* The warning stays visible above the work area: a phrase drawn in a
         tab, by a page one did not audit, on a machine one does not know, is
         a demonstration — not somewhere to put money. The details are in Help. */
      bar: h('button.chip.danger', {
        type: 'button', text: t('bip39.warningTitle'), title: t('bip39.warning1'),
        onclick: () => wb.select('help'),
      }),
      stage,
      stageScroll: 'scroll',
    });
    actionsHost = wb.rail.querySelector('.wb-actions');
    root.append(wb.el);

    root.addEventListener('sak:unmount', () => { wipeCurrent(); wipeCurrent = () => {}; });
    const start = wb.current === 'verify' || wb.current === 'generate' ? wb.current : s.mode;
    show(start === 'verify' ? 'verify' : 'generate');
  },
};
