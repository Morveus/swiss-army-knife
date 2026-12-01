import { h, field, copy, toast, bytes as fmtBytes } from '../ui.js';
import { store } from '../store.js';
import { t } from '../i18n.js';
import { workbench, wbGroup } from '../workbench.js';
import {
  ALGOS, CHUNK, hashBlob, isAlgo, isWeak, matchChecksums,
  parseChecksumFile, parseExpected, sameDigest,
} from '../lib/digest-stream.js';

/* Vérification d'empreinte : on dépose un fichier, on colle ce que l'éditeur
   annonce, on obtient oui ou non.

   Ce qui est persisté : le mode, l'algorithme forcé, l'empreinte annoncée et
   le fichier de sommes. Une empreinte publiée par un éditeur n'est pas un
   secret — c'est même le contraire, elle est faite pour être recopiée. Rien
   d'autre ne sort de la mémoire : les fichiers déposés ne quittent jamais
   l'onglet, et le calcul se fait sur place, morceau par morceau.

   Tout l'affichage passe par `h()` / `textContent`. Un nom de fichier venu
   d'un fichier de sommes hostile n'est jamais interprété, jamais mis dans un
   `href`, jamais recollé dans du HTML. */

/** Au-delà, le calcul dure trop longtemps pour un onglet : on refuse plutôt
    que de faire semblant. */
const MAX_FILE = 8 * 1024 * 1024 * 1024;
/** Un lot raisonnable : le reste serait de la patience, pas de l'outillage. */
const MAX_FILES = 200;
/** Un fichier de sommes déposé : quelques mégaoctets suffisent largement. */
const MAX_SUMS_FILE = 4 * 1024 * 1024;

const AUTO = 'auto';

export default {
  id: 'file-verify',
  mount(root) {
    const { s } = store('tool.file-verify', { mode: 'single', algo: AUTO, expected: '', sums: '' });
    if (s.mode !== 'single' && s.mode !== 'list') s.mode = 'single';
    if (s.algo !== AUTO && !isAlgo(s.algo)) s.algo = AUTO;

    /** Le lot courant : des `File`, plus l'empreinte calculée quand elle
        l'est. Jamais persisté. */
    let files = [];
    let job = 0;                     // le calcul en cours ; l'incrémenter l'annule
    let running = false;

    /* ------------------------------------------------------------ verdict */

    const verdict = h('div', {
      role: 'status', 'aria-live': 'polite',
      style: {
        display: 'none', padding: 'var(--sp-4)', borderRadius: 'var(--r-lg)',
        border: '1px solid var(--border)', textAlign: 'center', fontWeight: '700',
      },
    });
    const KINDS = {
      __proto__: null,
      ok: { fg: 'var(--ok)', icon: 'check' },
      danger: { fg: 'var(--danger)', icon: 'x' },
      neutral: { fg: 'var(--fg-muted)', icon: 'shield' },
    };
    /** Le verdict, et rien d'autre : une seule ligne, un seul état, aucune
        formulation intermédiaire. */
    const say = (kind, title, detail = '') => {
      const k = KINDS[kind] || KINDS.neutral;
      verdict.style.display = '';
      verdict.style.color = k.fg;
      verdict.style.borderColor = kind === 'neutral' ? 'var(--border)' : `color-mix(in srgb, ${k.fg} 45%, transparent)`;
      verdict.style.background = kind === 'neutral' ? 'var(--surface-2)' : `color-mix(in srgb, ${k.fg} 12%, transparent)`;
      verdict.replaceChildren(
        h('div.row', { style: { justifyContent: 'center', gap: 'var(--sp-2)' } },
          h('span', { icon: k.icon }),
          h('strong', { text: title, style: { fontSize: '17px', letterSpacing: '.01em' } })),
        detail ? h('div', { text: detail, style: { marginTop: 'var(--sp-2)', fontSize: '13px', fontWeight: '500', color: 'var(--fg-dim)' } }) : null,
      );
    };
    const hideVerdict = () => { verdict.style.display = 'none'; verdict.replaceChildren(); };

    /* -------------------------------------------------------- l'entête */

    const weakNote = h('p', {
      style: { display: 'none', margin: '0', fontSize: '12px', color: 'var(--warn)' },
    });
    const showWeak = (algo) => {
      const weak = isWeak(algo);
      weakNote.style.display = weak ? '' : 'none';
      weakNote.textContent = weak ? t('fv.weak', { algo }) : '';
    };

    const algoSeg = h('div.seg', { role: 'group', 'aria-label': t('fv.algo') },
      ...[[AUTO, t('fv.auto')], ...ALGOS.map((a) => [a, a])].map(([v, label]) =>
        h('button', {
          type: 'button', text: label, 'aria-pressed': String(s.algo === v),
          onclick: (e) => {
            s.algo = v;
            for (const b of e.currentTarget.parentElement.children) b.setAttribute('aria-pressed', String(b === e.currentTarget));
            run();
          },
        })));

    const modeSeg = h('div.seg', { role: 'group', 'aria-label': t('fv.mode') },
      ...[['single', t('fv.modeSingle')], ['list', t('fv.modeList')]].map(([v, label]) =>
        h('button', {
          type: 'button', text: label, 'aria-pressed': String(s.mode === v),
          onclick: (e) => {
            s.mode = v;
            for (const b of e.currentTarget.parentElement.children) b.setAttribute('aria-pressed', String(b === e.currentTarget));
            layout();
            run();
          },
        })));

    /* ------------------------------------------------------- les entrées */

    const expected = h('textarea', {
      spellcheck: 'false', rows: '2', placeholder: t('fv.expectedPlaceholder'), value: s.expected,
      style: { fontFamily: 'var(--mono)', fontSize: '13px' },
    });
    const sums = h('textarea', {
      spellcheck: 'false', rows: '6', placeholder: t('fv.sumsPlaceholder'), value: s.sums,
      style: { fontFamily: 'var(--mono)', fontSize: '12.5px' },
    });

    const fileInput = h('input', { type: 'file', multiple: true, style: { display: 'none' } });
    const sumsInput = h('input', { type: 'file', style: { display: 'none' } });

    const drop = h('div', {
      role: 'button', tabindex: '0',
      style: {
        display: 'grid', placeItems: 'center', gap: 'var(--sp-2)', padding: 'var(--sp-6)', textAlign: 'center',
        border: '2px dashed var(--border)', borderRadius: 'var(--r-lg)', background: 'var(--surface-2)', cursor: 'pointer',
      },
    }, h('span', { icon: 'shield-check', style: { color: 'var(--accent)' } }),
      h('strong', { text: t('fv.dropTitle') }),
      h('span', { text: t('fv.dropHint'), style: { fontSize: '13px', color: 'var(--fg-dim)' } }));

    const list = h('div.stack.tight');
    const stopBtn = h('button.btn.sm.ghost', {
      type: 'button', icon: 'x', style: { display: 'none' },
      onclick: () => { job++; running = false; stopBtn.style.display = 'none'; },
    }, t('fv.stop'));
    const clearBtn = h('button.btn.sm.ghost', {
      type: 'button', icon: 'trash',
      onclick: () => { job++; running = false; files = []; stopBtn.style.display = 'none'; draw(); hideVerdict(); },
    }, t('fv.clear'));

    /* ------------------------------------------------------- l'affichage */

    const bar = (ratio) => {
      const fill = h('div', {
        style: {
          height: '6px', borderRadius: 'var(--r-pill)', background: 'var(--accent)',
          width: `${Math.round(Math.min(1, Math.max(0, ratio)) * 100)}%`, transition: 'width 120ms',
        },
      });
      return h('div', { style: { height: '6px', borderRadius: 'var(--r-pill)', background: 'var(--surface-3)', overflow: 'hidden' } }, fill);
    };

    const STATUS_CHIP = {
      __proto__: null,
      match: ['ok', 'fv.st.match'], mismatch: ['danger', 'fv.st.mismatch'],
      missing: ['warn', 'fv.st.missing'], extra: ['', 'fv.st.extra'],
    };

    const fileRow = (f) => {
      const head = h('div.row', { style: { gap: 'var(--sp-2)', flexWrap: 'wrap' } },
        h('span.chip.accent', { text: f.name }),
        h('span.chip', { text: fmtBytes(f.size) }),
        f.algo ? h('span.chip', { text: f.algo }) : null,
        f.status ? (() => { const [k, key] = STATUS_CHIP[f.status] || ['', 'fv.st.extra']; return h('span.chip', { class: k, text: t(key) }); })() : null,
      );
      const body = [head];
      if (f.error) {
        body.push(h('div', { text: f.error, style: { fontSize: '12.5px', color: 'var(--danger)' } }));
      } else if (f.hex) {
        body.push(h('div.row', { style: { gap: 'var(--sp-2)' } },
          h('code', { text: f.hex, style: { flex: '1', minWidth: '0', overflowWrap: 'anywhere', fontSize: '12.5px' } }),
          h('button.btn.sm.ghost.icon', {
            type: 'button', icon: 'copy', title: t('fv.copy'),
            onclick: () => copy(f.hex, t('fv.copied')),
          })));
      } else {
        body.push(bar(f.progress || 0));
      }
      return h('section.card', {}, h('div.card-body.stack.tight', {}, ...body));
    };

    const draw = () => {
      if (files.length === 0) { list.replaceChildren(); return; }
      list.replaceChildren(...files.map(fileRow));
    };

    /* --------------------------------------------------------- le calcul */

    /** L'algorithme réellement employé : celui qu'on force, sinon celui que
        la longueur de l'empreinte annoncée désigne, sinon SHA-256. */
    const pickAlgo = (hint) => (isAlgo(s.algo) ? s.algo : (hint || 'SHA-256'));

    async function run() {
      const mine = ++job;
      running = true;
      hideVerdict();

      const wanted = s.mode === 'single' ? parseExpected(expected.value) : null;
      const parsedSums = s.mode === 'list' ? parseChecksumFile(sums.value) : null;

      const algo = pickAlgo(s.mode === 'single'
        ? wanted?.algo
        : parsedSums?.entries.find((e) => e.algo)?.algo);
      showWeak(algo);

      if (files.length === 0) {
        draw();
        running = false;
        stopBtn.style.display = 'none';
        return;
      }

      for (const f of files) { f.hex = null; f.error = null; f.status = null; f.progress = 0; f.algo = algo; }
      draw();
      stopBtn.style.display = '';

      for (const f of files) {
        if (mine !== job) return;
        if (f.size > MAX_FILE) {
          f.error = t('fv.tooBig');
          draw();
          continue;
        }
        try {
          f.hex = await hashBlob(algo, f.file, {
            chunkSize: CHUNK,
            shouldStop: () => mine !== job,
            onProgress: (done, total) => {
              if (mine !== job) return;
              f.progress = total > 0 ? done / total : 1;
              draw();
            },
          });
        } catch (e) {
          if (mine !== job) return;
          f.error = e?.name === 'AbortError' ? t('fv.stopped') : t('fv.readError');
        }
        if (mine !== job) return;
        draw();
      }

      stopBtn.style.display = 'none';
      running = false;
      if (mine !== job) return;
      conclude(wanted, parsedSums, algo);
    }

    /** Le verdict, une fois tout calculé. Binaire dans les deux modes. */
    function conclude(wanted, parsedSums, algo) {
      const done = files.filter((f) => f.hex);
      if (s.mode === 'single') {
        if (!wanted) {
          if (expected.value.trim() !== '') say('neutral', t('fv.noExpected'), t('fv.noExpectedHint'));
          draw();
          return;
        }
        let hits = 0;
        for (const f of files) {
          if (!f.hex) continue;
          f.status = sameDigest(f.hex, wanted.hex) ? 'match' : 'mismatch';
          if (f.status === 'match') hits++;
        }
        draw();
        if (done.length === 0) return;
        const named = wanted.name ? t('fv.forName', { name: wanted.name }) : '';
        const detail = [t('fv.detailAlgo', { algo }), named].filter(Boolean).join(' · ');
        /* Un lot mélangé n'est pas un « oui » : il n'y a de correspondance que
           si tout ce qui a été calculé correspond. */
        if (hits === done.length) say('ok', t('fv.match'), detail);
        else if (hits === 0) say('danger', t('fv.mismatch'), detail);
        else say('danger', t('fv.someFail'), detail);
        return;
      }

      const report = matchChecksums(done.map((f) => ({ name: f.name, hex: f.hex })), parsedSums.entries);
      const byName = new Map(report.rows.map((r) => [r.name, r]));
      for (const f of files) f.status = byName.get(f.name)?.status ?? null;
      draw();
      sumsReport.replaceChildren(...report.rows.map((r) => {
        const [kind, key] = STATUS_CHIP[r.status] || ['', 'fv.st.extra'];
        return h('div.row', { style: { gap: 'var(--sp-2)' } },
          h('span.chip', { class: kind, text: t(key), style: { minWidth: '96px', justifyContent: 'center' } }),
          h('span', { text: r.name, style: { flex: '1', minWidth: '0', overflowWrap: 'anywhere', fontSize: '13px' } }));
      }));
      if (parsedSums.entries.length === 0) {
        say('neutral', t('fv.noSums'), t('fv.noSumsHint'));
        return;
      }
      const detail = [
        t('fv.detailAlgo', { algo }),
        t('fv.counts', {
          matched: report.matched, mismatched: report.mismatched,
          missing: report.missing, extra: report.extra,
        }),
        parsedSums.errors.length ? t('fv.badLines', { n: parsedSums.errors.length }) : '',
        parsedSums.truncated ? t('fv.truncated') : '',
      ].filter(Boolean).join(' · ');
      say(report.ok ? 'ok' : 'danger', report.ok ? t('fv.allMatch') : t('fv.someFail'), detail);
    }

    const sumsReport = h('div.stack.tight');

    /* --------------------------------------------------------- le dépôt */

    const accept = (fileList) => {
      const picked = [...(fileList || [])].slice(0, MAX_FILES);
      if (picked.length === 0) return;
      files = picked.map((file) => ({ file, name: file.name, size: file.size, hex: null, error: null, status: null, progress: 0, algo: null }));
      run();
    };

    drop.addEventListener('click', () => fileInput.click());
    drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput.click(); } });
    fileInput.addEventListener('change', () => { accept(fileInput.files); fileInput.value = ''; });
    for (const ev of ['dragenter', 'dragover']) drop.addEventListener(ev, (e) => { e.preventDefault(); drop.style.borderColor = 'var(--accent)'; });
    for (const ev of ['dragleave', 'drop']) drop.addEventListener(ev, (e) => { e.preventDefault(); drop.style.borderColor = 'var(--border)'; });
    drop.addEventListener('drop', (e) => accept(e.dataTransfer?.files));

    sumsInput.addEventListener('change', async () => {
      const f = sumsInput.files?.[0];
      sumsInput.value = '';
      if (!f) return;
      if (f.size > MAX_SUMS_FILE) { toast(t('fv.sumsTooBig'), 'err'); return; }
      try {
        sums.value = await f.text();
        s.sums = sums.value;
        run();
      } catch { toast(t('fv.readError'), 'err'); }
    });

    expected.addEventListener('input', () => { s.expected = expected.value; run(); });
    sums.addEventListener('input', () => { s.sums = sums.value; run(); });

    /* ----------------------------------------------------------- la vue */

    const singlePane = h('div.stack', {}, field(t('fv.expected'), expected, t('fv.expectedHint')));
    const listPane = h('div.stack', {},
      h('div.row', {},
        h('button.btn.sm', { type: 'button', icon: 'file', onclick: () => sumsInput.click() }, t('fv.loadSums')), sumsInput),
      field(t('fv.sums'), sums, t('fv.sumsHint')),
      sumsReport);

    const layout = () => {
      singlePane.style.display = s.mode === 'single' ? '' : 'none';
      listPane.style.display = s.mode === 'list' ? '' : 'none';
    };
    layout();

    const wb = workbench({
      id: 'file-verify',
      sections: [
        { id: 'verify', label: t('wb.sec.verify'), icon: 'shield-check', body: [
          wbGroup(t('fv.mode'), modeSeg),
          singlePane,
          listPane,
        ] },
        { id: 'options', label: t('wb.sec.options'), icon: 'settings', body: wbGroup(t('fv.algo'), algoSeg) },
      ],
      actions: [stopBtn, clearBtn],
      bar: weakNote,
      stage: h('div.stack', {}, verdict, drop, fileInput, list),
      stageScroll: 'scroll',
    });
    root.append(wb.el);

    showWeak(pickAlgo(parseExpected(expected.value)?.algo));
  },
};
