import { h, field, output, copy, toast } from '../ui.js';
import { store } from '../store.js';
import { scriptURL } from '../trusted.js';
import {
  MIN_COST, MAX_RUN_COST, DEFAULT_COST, WEAK_COST_BELOW, MAX_PASSWORD_BYTES,
  isTruncated, parseHash,
} from '../lib/bcrypt.js';
import { t } from '../i18n.js';
import { workbench } from '../workbench.js';

/* Ce qui persiste : le coût et l'onglet, rien d'autre. Le mot de passe et
   l'empreinte ne sont jamais écrits dans le `localStorage`, jamais mis dans
   l'URL, jamais journalisés — un secret déposé quelque part est un secret
   qui traîne. */

/** Messages d'erreur du worker → clés i18n. Une clé inconnue retombe sur un
    message générique : rien de ce qui vient de l'entrée n'est affiché tel quel. */
const ERRORS = new Set([
  'bcrypt.badChar', 'bcrypt.tooShort', 'bcrypt.notAString', 'bcrypt.badLength',
  'bcrypt.badPrefix', 'bcrypt.badCost', 'bcrypt.costRange', 'bcrypt.badSalt',
  'bcrypt.costTooHigh', 'bcrypt.badOp', 'bcrypt.cancelled',
]);

export default {
  id: 'bcrypt',
  mount(root) {
    const { s } = store('tool.bcrypt', { cost: DEFAULT_COST, mode: 'hash' });

    let worker = null;
    let job = 0;

    const kill = () => { worker?.terminate(); worker = null; };
    const spawn = () => {
      kill();
      worker = new Worker(scriptURL('/js/workers/bcrypt-worker.js'), { type: 'module' });
      return worker;
    };

    /* -------------------------------------------------------- progression */
    /** Une barre par onglet : elle vit à côté du bouton qui la remplit. */
    const makeBar = () => {
      const fill = h('div', { style: { height: '6px', borderRadius: 'var(--r-pill)', background: 'var(--accent)', width: '0%', transition: 'width 120ms' } });
      const wrap = h('div', { style: { height: '6px', borderRadius: 'var(--r-pill)', background: 'var(--surface-3)', overflow: 'hidden', display: 'none' } }, fill);
      wrap.busy = (on) => { wrap.style.display = on ? '' : 'none'; if (on) fill.style.width = '0%'; };
      wrap.at = (ratio) => { fill.style.width = `${Math.min(100, Math.max(0, ratio * 100))}%`; };
      return wrap;
    };
    const bars = [];
    /** Abandonne le calcul en cours, s'il y en a un : le worker est tué net,
        la promesse est rompue, et l'onglet reprend la main tout de suite. */
    let abort = null;
    const stopAll = () => {
      job++; kill();
      for (const b of bars) b.busy(false);
      const a = abort; abort = null;
      a?.(new Error('bcrypt.cancelled'));
    };

    /** Lance le worker et rend une promesse. Un seul calcul à la fois : le
        précédent est abandonné, pas mis en file. */
    const run = (message, bar) => new Promise((resolve, reject) => {
      const mine = ++job;
      const w = spawn();
      abort = reject;
      bar.busy(true);
      w.onmessage = (e) => {
        const d = e.data || {};
        if (mine !== job) return;
        if (d.kind === 'progress') { bar.at(d.ratio); return; }
        bar.at(1);
        bar.busy(false);
        kill();
        abort = null;
        if (d.kind === 'done') resolve(d);
        else reject(new Error(ERRORS.has(d.error) ? d.error : 'bcrypt.failed'));
      };
      w.onerror = () => { if (mine !== job) return; bar.busy(false); kill(); abort = null; reject(new Error('bcrypt.failed')); };
      w.postMessage({ id: mine, ...message });
    });

    const failed = (e, target) => {
      const key = ERRORS.has(e.message) ? e.message : 'bcrypt.failed';
      target(t(key, { max: MAX_RUN_COST }));
    };

    /* --------------------------------------------------------- onglet 1 : hacher */
    const pw = h('input', { type: 'password', autocomplete: 'new-password', spellcheck: 'false', placeholder: t('bcrypt.passwordPlaceholder') });
    const costInput = h('input', { type: 'range', min: String(MIN_COST), max: String(MAX_RUN_COST), value: String(s.cost), style: { width: '100%' } });
    const costChip = h('span.chip');
    const costNote = h('p', { style: { fontSize: '12px', color: 'var(--fg-dim)', margin: '0' } });
    const warn = h('div.row');
    const out = output(t('bcrypt.hashEmpty'));
    const hashInfo = h('div.row');
    const goHash = h('button.btn.primary', { type: 'button', icon: 'shield' }, t('bcrypt.compute'));
    const hashBar = makeBar(); bars.push(hashBar);

    /** Ordre de grandeur du calcul : 2^coût tours, calibré sur ce qu'on vient
        de mesurer si on a déjà calculé une fois. */
    let msPerRound = null;
    const estimate = (cost) => {
      const per = msPerRound ?? 0.24;                 // ordre de grandeur d'un portable de 2024
      const ms = per * 2 ** cost;
      return ms < 1000 ? t('bcrypt.estMs', { n: Math.max(1, Math.round(ms)) }) : t('bcrypt.estS', { n: (ms / 1000).toFixed(ms < 10000 ? 1 : 0) });
    };

    const refreshCost = () => {
      const cost = Number(costInput.value);
      costChip.textContent = t('bcrypt.costValue', { n: cost });
      costChip.className = `chip ${cost < WEAK_COST_BELOW ? 'danger' : cost >= 12 ? 'ok' : 'warn'}`;
      costNote.textContent = t('bcrypt.rounds', { n: 2 ** cost, est: estimate(cost) });
      warn.replaceChildren(...(cost < WEAK_COST_BELOW
        ? [h('span.chip.danger', { text: t('bcrypt.tooWeak', { n: WEAK_COST_BELOW }) })]
        : []));
    };

    const lengthNote = h('span.chip.warn', { text: t('bcrypt.truncated', { n: MAX_PASSWORD_BYTES }) });
    const refreshLength = (value, host) => {
      host.replaceChildren(...(isTruncated(value) ? [lengthNote.cloneNode(true)] : []));
    };
    const pwNote = h('div.row');

    costInput.addEventListener('input', () => { s.cost = Number(costInput.value); refreshCost(); });
    pw.addEventListener('input', () => refreshLength(pw.value, pwNote));

    /** Le bouton d'action bascule en « Annuler » tant que le worker tourne :
        à coût 18 le calcul dure une minute, et l'attendre ne doit jamais être
        la seule option. */
    const running = (button, on, label) => {
      const icon = button.querySelector('svg');          // posé par `h({ icon })`
      button.replaceChildren(...(icon ? [icon] : []), on ? t('bcrypt.cancel') : label);
      button.classList.toggle('primary', !on);
      button.classList.toggle('ghost', on);
    };

    goHash.addEventListener('click', async () => {
      if (abort) { stopAll(); return; }
      if (!pw.value) { toast(t('bcrypt.noPassword'), 'err'); return; }
      running(goHash, true, t('bcrypt.compute'));
      out.set(t('bcrypt.working'));
      hashInfo.replaceChildren();
      const started = performance.now();
      try {
        const cost = Number(costInput.value);
        const d = await run({ op: 'hash', password: pw.value, cost }, hashBar);
        msPerRound = (performance.now() - started) / 2 ** cost;
        out.set(d.hash);
        hashInfo.replaceChildren(
          h('span.chip.accent', { text: t('bcrypt.costValue', { n: cost }) }),
          h('button.btn.sm.ghost', { type: 'button', icon: 'copy', onclick: () => copy(d.hash, t('bcrypt.copied')) }, t('ui.copy')),
        );
        refreshCost();
      } catch (e) { failed(e, (m) => out.set(m, true)); }
      finally { running(goHash, false, t('bcrypt.compute')); }
    });

    const hashForm = [
      field(t('bcrypt.password'), pw, t('bcrypt.passwordHint')),
      pwNote,
      h('div.stack.tight', {},
        h('div.row', {}, h('span', { text: t('bcrypt.cost') }), costChip),
        costInput, costNote, warn),
    ];
    const hashPane = h('div.stack', {},
      hashBar,
      field(t('bcrypt.hash'), out),
      hashInfo,
    );

    /* ------------------------------------------------------- onglet 2 : vérifier */
    const vPw = h('input', { type: 'password', autocomplete: 'off', spellcheck: 'false', placeholder: t('bcrypt.passwordPlaceholder') });
    const vPwNote = h('div.row');
    const vHash = h('textarea', { spellcheck: 'false', autocapitalize: 'off', autocorrect: 'off', rows: '2', placeholder: '$2b$12$…' });
    const verdict = h('div.row');
    const verifyBar = makeBar(); bars.push(verifyBar);
    const goVerify = h('button.btn.primary', { type: 'button', icon: 'check' }, t('bcrypt.verify'));

    /** Verdict binaire, aussi lisible que possible : une seule ligne, une
        seule couleur, aucune ambiguïté sur le sens. */
    const say = (kind, text, extra = []) => {
      verdict.replaceChildren(
        h('span.chip', {
          class: kind, text,
          style: { fontSize: '15px', fontWeight: '600', padding: 'var(--sp-2) var(--sp-3)' },
        }),
        ...extra,
      );
    };

    vHash.addEventListener('input', () => verdict.replaceChildren());
    vPw.addEventListener('input', () => { verdict.replaceChildren(); refreshLength(vPw.value, vPwNote); });

    goVerify.addEventListener('click', async () => {
      if (abort) { stopAll(); return; }
      const candidate = vHash.value.trim();
      if (!candidate) { toast(t('bcrypt.noHash'), 'err'); return; }
      // Lecture du format d'abord, sur le fil principal : c'est borné et
      // instantané, et ça dit tout de suite si la chaîne n'est pas une
      // empreinte bcrypt, sans démarrer un calcul de plusieurs secondes.
      let parsed;
      try { parsed = parseHash(candidate); }
      catch (e) { failed(e, (m) => say('danger', m)); return; }
      if (parsed.cost > MAX_RUN_COST) { say('danger', t('bcrypt.costTooHigh', { max: MAX_RUN_COST })); return; }

      running(goVerify, true, t('bcrypt.verify'));
      say('', t('bcrypt.working'));
      try {
        const d = await run({ op: 'verify', password: vPw.value, hash: candidate }, verifyBar);
        say(d.valid ? 'ok' : 'danger', d.valid ? t('bcrypt.match') : t('bcrypt.noMatch'), [
          h('span.chip', { text: d.prefix }),
          h('span.chip', { text: t('bcrypt.costValue', { n: d.cost }) }),
        ]);
      } catch (e) { failed(e, (m) => say('danger', m)); }
      finally { running(goVerify, false, t('bcrypt.verify')); }
    });

    const verifyForm = [
      field(t('bcrypt.password'), vPw, t('bcrypt.passwordHint')),
      vPwNote,
      field(t('bcrypt.knownHash'), vHash, t('bcrypt.knownHashHint')),
    ];
    const verifyPane = h('div.stack', {},
      verifyBar,
      verdict,
    );

    /* ------------------------------------------------------------- montage */
    // Les deux modes sont deux menus de l'établi : ouvrir l'un bascule le mode.
    const show = (mode) => {
      s.mode = mode;
      stopAll();                                      // abandonne un calcul en cours
      running(goHash, false, t('bcrypt.compute'));
      running(goVerify, false, t('bcrypt.verify'));
      hashPane.style.display = mode === 'hash' ? '' : 'none';
      verifyPane.style.display = mode === 'verify' ? '' : 'none';
      goHash.style.display = mode === 'hash' ? '' : 'none';
      goVerify.style.display = mode === 'verify' ? '' : 'none';
    };

    const wb = workbench({
      id: 'bcrypt',
      sections: [
        { id: 'hash', label: t('bcrypt.tabHash'), icon: 'shield', body: hashForm },
        { id: 'verify', label: t('bcrypt.tabVerify'), icon: 'shield-check', body: verifyForm },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: h('p.wb-note', { text: t('bcrypt.note') }) },
      ],
      onSelect: (id) => { if ((id === 'hash' || id === 'verify') && id !== s.mode) show(id); },
      actions: [goHash, goVerify],
      stage: h('div.stack', {}, hashPane, verifyPane),
      stageScroll: 'scroll',
    });
    root.append(wb.el);

    refreshCost();
    show(s.mode === 'verify' ? 'verify' : 'hash');
  },
};
