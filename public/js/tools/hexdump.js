import { h, field, copy, toast, bytes as fmtBytes } from '../ui.js';
import { store } from '../store.js';
import { t } from '../i18n.js';
import { workbench, wbGroup } from '../workbench.js';
import {
  COLUMNS, MAX_HITS, MAX_STRINGS, SEARCH_ENCODINGS, STRING_ENCODINGS,
  createStringScanner, detectSignatures, dumpRow, dumpText, findInChunk,
  formatOffset, interpret, offsetWidth, parseHexPattern, parseOffset, textToBytes,
} from '../lib/hexdump.js';

/* Hexdump : on dépose un fichier, on en lit les octets.

   Le fichier n'est jamais chargé en entier. Tout passe par `File.slice` :

   - l'affichage ne lit que les lignes réellement visibles, plus une marge ;
   - la détection de signature lit les 4 premiers kibioctets ;
   - la recherche et l'extraction de chaînes lisent par tranches d'un mébioctet,
     en rendant la main entre chaque tranche (`await`), donc sans figer l'onglet,
     et s'arrêtent sur demande.

   Un fichier de plusieurs centaines de mébioctets tient donc dans un onglet :
   ce qui est en mémoire à un instant donné, c'est la fenêtre visible et un
   petit cache de blocs, pas le fichier.

   L'affichage est purement textuel. Chaque octet devient un nœud de texte via
   `h()` : aucun contenu de fichier ne traverse `innerHTML`, et il n'existe
   dans cet outil ni `href` ni `src` construit depuis une donnée.

   Ce qui est persisté : les réglages d'affichage et les termes de recherche.
   Jamais le fichier, jamais son contenu, jamais son nom. */

/** Hauteur d'une ligne, en pixels. Fixe : c'est ce qui rend la virtualisation
    exacte plutôt qu'approchée. */
const ROW_H = 20;
/** Lignes rendues en plus de la fenêtre visible, de part et d'autre. */
const OVERSCAN = 8;
/** Un bloc de cache d'affichage. */
const BLOCK = 64 * 1024;
/** Blocs gardés (3 Mio au plus) : au-delà on oublie les plus anciens. */
const MAX_BLOCKS = 48;
/** Tranche de balayage pour la recherche et les chaînes. */
const SCAN = 1024 * 1024;
/** Lignes par page. Un navigateur refuse d'empiler un élément de plusieurs
    dizaines de millions de pixels : au lieu de mentir sur la position de la
    barre de défilement, on pagine, et un décalage reste un décalage exact. */
const PAGE_ROWS = 65536;
/** Entête lu pour la détection de type. */
const HEAD = 4096;
/** Occurrences listées : au-delà, la liste ne s'utilise plus. */
const LIST_HITS = 500;

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

export default {
  id: 'hexdump',
  mount(root) {
    const { s } = store('tool.hexdump', {
      columns: 16, minLen: 4, encodings: ['ascii', 'utf-16le'],
      searchMode: 'hex', searchEncoding: 'utf-8', query: '', goto: '',
    });
    if (!COLUMNS.includes(s.columns)) s.columns = 16;
    s.minLen = clamp(Math.floor(Number(s.minLen)) || 4, 1, 64);
    if (!Array.isArray(s.encodings)) s.encodings = ['ascii'];
    s.encodings = STRING_ENCODINGS.filter((e) => s.encodings.includes(e));
    if (s.encodings.length === 0) s.encodings = ['ascii'];
    if (s.searchMode !== 'hex' && s.searchMode !== 'text') s.searchMode = 'hex';
    if (!SEARCH_ENCODINGS.includes(s.searchEncoding)) s.searchEncoding = 'utf-8';

    /** Le fichier courant. Jamais persisté, jamais copié en entier. */
    let file = null;
    let size = 0;
    let width = 8;
    let page = 0;
    let selected = -1;
    /** Cache d'affichage : indice de bloc → octets. Une `Map` à clés
        numériques : rien de ce qui vient du fichier n'y sert de clé. */
    const cache = new Map();
    let renderJob = 0;
    let scanJob = 0;

    /* ------------------------------------------------------ la lecture */

    const cols = () => s.columns;
    const pageStart = () => page * PAGE_ROWS * cols();
    const pageCount = () => Math.max(1, Math.ceil(size / (PAGE_ROWS * cols())));
    const rowsInPage = () => Math.max(1, Math.min(PAGE_ROWS, Math.ceil((size - pageStart()) / cols())));

    /** Une plage d'octets, assemblée depuis un cache de blocs. Seul le
        nécessaire est lu, et seul le récent est gardé. */
    async function readRange(start, len) {
      if (!file) return new Uint8Array(0);
      const from = clamp(Math.floor(start), 0, size);
      const to = clamp(from + Math.max(0, Math.floor(len)), 0, size);
      const out = new Uint8Array(to - from);
      let p = from;
      while (p < to) {
        const bi = Math.floor(p / BLOCK);
        const base = bi * BLOCK;
        let block = cache.get(bi);
        if (block) cache.delete(bi);
        else block = new Uint8Array(await file.slice(base, Math.min(size, base + BLOCK)).arrayBuffer());
        cache.set(bi, block);
        while (cache.size > MAX_BLOCKS) cache.delete(cache.keys().next().value);
        const off = p - base;
        const take = Math.min(block.length - off, to - p);
        if (take <= 0) break;                        // fichier tronqué sous nos pieds
        out.set(block.subarray(off, off + take), p - from);
        p += take;
      }
      return out;
    }

    /* ------------------------------------------------------ la vue hexa */

    const sheet = h('div', { style: { position: 'absolute', top: '0', left: '0', right: '0', willChange: 'transform' } });
    const spacer = h('div', { style: { position: 'relative', width: '100%' } }, sheet);
    const scroller = h('div', {
      tabindex: '0',
      style: {
        position: 'relative', flex: '1 1 auto', minHeight: '0', overflow: 'auto', contain: 'strict',
        background: 'var(--surface-2)', fontFamily: 'var(--mono)', fontSize: '13px', lineHeight: `${ROW_H}px`,
      },
    }, spacer);


    /** Un octet : une cellule hexadécimale et son caractère ASCII, liés par le
        même décalage absolu. Le décalage vit dans un `dataset`, donc dans une
        chaîne — jamais dans une clé d'objet. */
    const cell = (text, off, isSelected, dim) => h('span', {
      text,
      dataset: off >= 0 ? { off: String(off) } : undefined,
      style: {
        display: 'inline-block', padding: '0 1px', borderRadius: '3px', cursor: off >= 0 ? 'pointer' : 'default',
        color: dim ? 'var(--fg-dim)' : 'inherit',
        background: isSelected ? 'var(--accent)' : 'transparent',
        ...(isSelected ? { color: 'var(--accent-fg)' } : null),
      },
    });

    const paint = (firstRow, buf, start) => {
      const c = cols();
      const rows = [];
      const total = rowsInPage();
      const drawn = Math.ceil(buf.length / c);
      for (let r = 0; r < drawn && r + firstRow < total; r++) {
        const rowStart = start + r * c;
        if (rowStart >= size) break;
        const slice = buf.subarray(r * c, Math.min(buf.length, r * c + c));
        const row = dumpRow(slice, rowStart, c, width);
        const hexCells = [];
        for (let i = 0; i < c; i++) {
          const off = rowStart + i;
          const present = i < slice.length;
          hexCells.push(cell(row.cells[i], present ? off : -1, present && off === selected, !present));
          /* La séparation est un vrai espace, dans son propre nœud : la
             surbrillance d'un octet ne doit pas déborder sur le suivant, et le
             texte copié doit rester celui d'un vidage. Un espace de plus tous
             les huit octets, comme le fait `hexdump`. */
          if (i !== c - 1) hexCells.push(h('span', { text: i % 8 === 7 ? '  ' : ' ' }));
        }
        const asciiCells = [];
        for (let i = 0; i < c; i++) {
          const off = rowStart + i;
          const present = i < slice.length;
          asciiCells.push(cell(row.ascii[i] ?? ' ', present ? off : -1, present && off === selected, false));
        }
        rows.push(h('div', { style: { height: `${ROW_H}px`, whiteSpace: 'pre', padding: '0 var(--sp-3)' } },
          h('span', { text: `${row.offset}  `, style: { color: 'var(--fg-dim)' } }),
          h('span', {}, ...hexCells),
          h('span', { text: ' │ ', style: { color: 'var(--border)' } }),
          h('span', {}, ...asciiCells)));
      }
      sheet.style.transform = `translateY(${firstRow * ROW_H}px)`;
      sheet.replaceChildren(...rows);
    };

    /** Rend la fenêtre visible. Chaque appel annule le précédent : un
        défilement rapide ne peint pas dix fois. */
    function draw() {
      if (!file) { sheet.replaceChildren(); return; }
      const c = cols();
      const total = rowsInPage();
      spacer.style.height = `${total * ROW_H}px`;
      const firstVisible = Math.floor(scroller.scrollTop / ROW_H);
      const first = clamp(firstVisible - OVERSCAN, 0, Math.max(0, total - 1));
      const count = Math.ceil(scroller.clientHeight / ROW_H) + OVERSCAN * 2;
      const start = pageStart() + first * c;
      const mine = ++renderJob;
      readRange(start, count * c).then((buf) => {
        if (mine !== renderJob) return;
        paint(first, buf, start);
      }).catch(() => { if (mine === renderJob) toast(t('hx.readError'), 'err'); });
    }

    scroller.addEventListener('scroll', draw, { passive: true });
    scroller.addEventListener('click', (e) => {
      const off = e.target?.dataset?.off;
      if (off === undefined) return;
      const n = Number(off);
      if (!Number.isSafeInteger(n) || n < 0 || n >= size) return;
      select(n);
    });

    /* ------------------------------------------------ l'interprétation */

    const inspectorBody = h('div.stack.tight');
    const selLabel = h('span.chip', { text: t('hx.noSelection') });

    const ROW_LABEL = {
      __proto__: null,
      i8: 'int8', u8: 'uint8', i16: 'int16', u16: 'uint16', i32: 'int32',
      u32: 'uint32', i64: 'int64', u64: 'uint64', f32: 'float32', f64: 'float64',
    };

    async function showInspector() {
      if (!file || selected < 0) {
        selLabel.textContent = t('hx.noSelection');
        inspectorBody.replaceChildren(h('p', { text: t('hx.selectHint'), style: { color: 'var(--fg-dim)', fontSize: '13px', margin: '0' } }));
        return;
      }
      selLabel.textContent = t('hx.at', { offset: `0x${formatOffset(selected, width)}`, dec: String(selected) });
      const buf = await readRange(selected, 8);
      const rows = interpret(buf, 0).map((r) => h('div.row', {
        style: { gap: 'var(--sp-2)', alignItems: 'baseline', borderBottom: '1px solid var(--border)', padding: '3px 0' },
      },
        h('span', { text: ROW_LABEL[r.id] || r.id, style: { minWidth: '82px', color: 'var(--fg-dim)', fontSize: '12.5px' } }),
        h('code', { text: r.little ?? '-', style: { flex: '1', minWidth: '0', overflowWrap: 'anywhere', fontSize: '12.5px' } }),
        h('code', { text: r.big ?? '-', style: { flex: '1', minWidth: '0', overflowWrap: 'anywhere', fontSize: '12.5px' } })));
      inspectorBody.replaceChildren(
        h('div.row', { style: { gap: 'var(--sp-2)' } },
          h('span', { text: '', style: { minWidth: '82px' } }),
          h('strong', { text: t('hx.little'), style: { flex: '1', fontSize: '12px', color: 'var(--fg-dim)' } }),
          h('strong', { text: t('hx.big'), style: { flex: '1', fontSize: '12px', color: 'var(--fg-dim)' } })),
        ...rows,
        h('div.row', { style: { gap: 'var(--sp-2)', marginTop: 'var(--sp-2)' } },
          h('span', { text: t('hx.rawBytes'), style: { minWidth: '82px', color: 'var(--fg-dim)', fontSize: '12.5px' } }),
          h('code', { text: dumpRow(buf, selected, 8, width).cells.join(' ').trim(), style: { fontSize: '12.5px' } })));
    }

    function select(off) {
      selected = off;
      draw();
      showInspector();
    }

    /* ------------------------------------------------- aller à, pagination */

    const gotoInput = h('input', {
      type: 'text', value: s.goto, spellcheck: 'false', placeholder: t('hx.gotoPlaceholder'),
      style: { fontFamily: 'var(--mono)', maxWidth: '180px' },
    });
    const pageLabel = h('span.chip', { text: '-' });

    /** Place la vue sur un décalage absolu : la bonne page, la bonne ligne. */
    function goTo(off, { pick = true } = {}) {
      if (!file) return;
      const target = clamp(Math.floor(off), 0, Math.max(0, size - 1));
      const perPage = PAGE_ROWS * cols();
      page = Math.floor(target / perPage);
      if (pick) selected = target;
      updatePage();
      const row = Math.floor((target - pageStart()) / cols());
      scroller.scrollTop = Math.max(0, row * ROW_H - scroller.clientHeight / 2 + ROW_H);
      draw();
      showInspector();
    }

    const runGoto = () => {
      if (!file) return;
      const off = parseOffset(gotoInput.value, { max: Math.max(0, size - 1) });
      if (off === null) { toast(t('hx.badOffset'), 'err'); return; }
      goTo(off);
    };
    gotoInput.addEventListener('input', () => { s.goto = gotoInput.value; });
    gotoInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); runGoto(); } });

    const updatePage = () => {
      pageLabel.textContent = t('hx.page', { n: String(page + 1), total: String(pageCount()) });
      prevBtn.disabled = page <= 0;
      nextBtn.disabled = page >= pageCount() - 1;
    };
    const turn = (delta) => {
      const next = clamp(page + delta, 0, pageCount() - 1);
      if (next === page) return;
      page = next;
      updatePage();
      scroller.scrollTop = 0;
      draw();
    };
    const prevBtn = h('button.btn.sm.ghost.icon', { type: 'button', icon: 'chevron', title: t('hx.prevPage'), style: { transform: 'rotate(90deg)' }, onclick: () => turn(-1) });
    const nextBtn = h('button.btn.sm.ghost.icon', { type: 'button', icon: 'chevron', title: t('hx.nextPage'), style: { transform: 'rotate(-90deg)' }, onclick: () => turn(1) });

    const colSeg = h('div.seg', { role: 'group', 'aria-label': t('hx.columns') },
      ...COLUMNS.map((n) => h('button', {
        type: 'button', text: String(n), 'aria-pressed': String(s.columns === n),
        onclick: (e) => {
          const keep = selected >= 0 ? selected : pageStart();
          s.columns = n;
          for (const b of e.currentTarget.parentElement.children) b.setAttribute('aria-pressed', String(b === e.currentTarget));
          goTo(keep, { pick: selected >= 0 });
        },
      })));

    const copyBtn = h('button.btn.sm.ghost', {
      type: 'button', icon: 'copy',
      onclick: async () => {
        if (!file) return;
        const first = clamp(Math.floor(scroller.scrollTop / ROW_H), 0, rowsInPage());
        const start = pageStart() + first * cols();
        const rows = Math.ceil(scroller.clientHeight / ROW_H);
        const buf = await readRange(start, rows * cols());
        copy(dumpText(buf, { columns: cols(), baseOffset: start, maxRows: rows }), t('hx.copied'));
      },
    }, t('hx.copyView'));

    /** La barre d'outils n'a rien à commander tant qu'aucun fichier n'est
        ouvert : elle n'apparaît qu'avec lui. */
    const toolbar = h('div.row', {
      style: { gap: 'var(--sp-2)', flexWrap: 'wrap', alignItems: 'center', display: 'none' },
    },
      colSeg,
      gotoInput,
      h('button.btn.sm', { type: 'button', icon: 'search', onclick: runGoto }, t('hx.go')),
      prevBtn, pageLabel, nextBtn,
      copyBtn);

    /* --------------------------------------------------- les signatures */

    const sigBody = h('div.stack.tight');

    async function detect() {
      const head = await readRange(0, HEAD);
      const found = detectSignatures(head);
      if (found.length === 0) {
        sigBody.replaceChildren(h('p', { text: t('hx.noSignature'), style: { color: 'var(--fg-dim)', fontSize: '13px', margin: '0' } }));
        return;
      }
      sigBody.replaceChildren(...found.slice(0, 12).map((f) => h('div.row', { style: { gap: 'var(--sp-2)', flexWrap: 'wrap' } },
        h('span.chip.accent', { text: f.name }),
        h('span.chip', { text: f.mime }),
        h('button.btn.sm.ghost', {
          type: 'button', title: t('hx.goToSignature'),
          onclick: () => goTo(f.offset),
        }, t('hx.atOffset', { offset: `0x${formatOffset(f.offset, 4)}` })))));
    }

    /* --------------------------------------------------- la recherche */

    const queryInput = h('input', {
      type: 'text', value: s.query, spellcheck: 'false',
      style: { fontFamily: 'var(--mono)' },
    });
    const searchSeg = h('div.seg', { role: 'group', 'aria-label': t('hx.searchMode') },
      ...[['hex', t('hx.modeHex')], ['text', t('hx.modeText')]].map(([v, label]) => h('button', {
        type: 'button', text: label, 'aria-pressed': String(s.searchMode === v),
        onclick: (e) => {
          s.searchMode = v;
          for (const b of e.currentTarget.parentElement.children) b.setAttribute('aria-pressed', String(b === e.currentTarget));
          encWrap.style.display = v === 'text' ? '' : 'none';
          queryInput.placeholder = v === 'hex' ? t('hx.hexPlaceholder') : t('hx.textPlaceholder');
        },
      })));
    const encSelect = h('select', {
      onchange: () => { s.searchEncoding = SEARCH_ENCODINGS.includes(encSelect.value) ? encSelect.value : 'utf-8'; },
    }, ...SEARCH_ENCODINGS.map((e) => h('option', { value: e, text: e, selected: s.searchEncoding === e })));
    const encWrap = h('div', { style: { display: s.searchMode === 'text' ? '' : 'none' } }, encSelect);

    const hitsBody = h('div.stack.tight');
    const searchStatus = h('span.chip', { text: '', style: { display: 'none' } });
    const searchStop = h('button.btn.sm.ghost', { type: 'button', icon: 'x', style: { display: 'none' }, onclick: () => { scanJob++; } }, t('hx.stop'));

    /** Le motif cherché, quel que soit le mode. `null` = saisie illisible. */
    const pattern = () => (s.searchMode === 'hex'
      ? parseHexPattern(queryInput.value)
      : textToBytes(queryInput.value, s.searchEncoding));

    /**
     * Balayage du fichier par tranches, avec recouvrement pour ne pas rater un
     * motif à cheval. Interruptible : `scanJob` change et la boucle sort.
     */
    async function runSearch() {
      if (!file) return;
      const needle = pattern();
      if (!needle) {
        hitsBody.replaceChildren();
        searchStatus.style.display = '';
        searchStatus.textContent = t('hx.badPattern');
        return;
      }
      const mine = ++scanJob;
      searchStop.style.display = '';
      searchStatus.style.display = '';
      hitsBody.replaceChildren();

      const hits = [];
      const overlap = needle.length - 1;
      let start = 0;
      while (start < size) {
        if (mine !== scanJob) { searchStop.style.display = 'none'; searchStatus.textContent = t('hx.stopped'); return; }
        const end = Math.min(size, start + SCAN);
        const buf = await readChunk(start, end - start);
        for (const pos of findInChunk(buf, needle, 0, MAX_HITS - hits.length)) {
          hits.push(start + pos);
          if (hits.length >= MAX_HITS) break;
        }
        if (hits.length >= MAX_HITS) break;
        searchStatus.textContent = t('hx.searching', { percent: String(Math.floor((end / Math.max(1, size)) * 100)), n: String(hits.length) });
        if (end >= size) break;
        start = end - overlap;
      }
      if (mine !== scanJob) return;
      searchStop.style.display = 'none';
      searchStatus.textContent = t('hx.hits', { n: String(hits.length) }) + (hits.length >= MAX_HITS ? ` · ${t('hx.capped')}` : '');
      hitsBody.replaceChildren(...hits.slice(0, LIST_HITS).map((off) => h('button.btn.sm.ghost', {
        type: 'button', onclick: () => goTo(off),
        style: { fontFamily: 'var(--mono)', fontSize: '12.5px' },
      }, `0x${formatOffset(off, width)}`)));
      if (hits.length > LIST_HITS) {
        hitsBody.append(h('p', { text: t('hx.moreHits', { n: String(hits.length - LIST_HITS) }), style: { color: 'var(--fg-dim)', fontSize: '12.5px', margin: '0' } }));
      }
    }

    /** Lecture d'une tranche de balayage : hors du cache d'affichage, qu'un
        parcours complet du fichier n'aurait aucune raison de remplir. */
    const readChunk = async (start, len) => new Uint8Array(await file.slice(start, start + len).arrayBuffer());

    /* ---------------------------------------------------- les chaînes */

    const minInput = h('input', {
      type: 'number', min: '1', max: '64', value: String(s.minLen), style: { maxWidth: '110px' },
      oninput: () => { s.minLen = clamp(Math.floor(Number(minInput.value)) || 4, 1, 64); },
    });
    const encBoxes = STRING_ENCODINGS.map((enc) => {
      const box = h('input', {
        type: 'checkbox', checked: s.encodings.includes(enc),
        onchange: () => {
          const set = new Set(s.encodings);
          if (box.checked) set.add(enc); else set.delete(enc);
          const next = STRING_ENCODINGS.filter((e) => set.has(e));
          if (next.length === 0) { box.checked = true; return; }   // au moins un
          s.encodings = next;
        },
      });
      return h('label.row', { style: { gap: 'var(--sp-2)', fontSize: '13px' } }, box, h('span', { text: enc }));
    });

    const stringsBody = h('div.stack.tight');
    const stringsStatus = h('span.chip', { text: '', style: { display: 'none' } });
    const stringsStop = h('button.btn.sm.ghost', { type: 'button', icon: 'x', style: { display: 'none' }, onclick: () => { scanJob++; } }, t('hx.stop'));

    async function runStrings() {
      if (!file) return;
      const mine = ++scanJob;
      stringsStop.style.display = '';
      stringsStatus.style.display = '';
      stringsBody.replaceChildren();

      const scanner = createStringScanner({ min: s.minLen, encodings: s.encodings, max: MAX_STRINGS });
      let start = 0;
      while (start < size) {
        if (mine !== scanJob) { stringsStop.style.display = 'none'; stringsStatus.textContent = t('hx.stopped'); return; }
        /* Les tranches sont de taille paire : la parité des pistes UTF-16 doit
           tenir d'une tranche à l'autre, sans quoi une chaîne sur deux
           disparaît. */
        const end = Math.min(size, start + SCAN);
        scanner.push(await readChunk(start, end - start), start);
        stringsStatus.textContent = t('hx.scanning', { percent: String(Math.floor((end / Math.max(1, size)) * 100)), n: String(scanner.count) });
        if (scanner.truncated) break;
        start = end;
      }
      if (mine !== scanJob) return;
      const { strings, truncated } = scanner.end();
      stringsStop.style.display = 'none';
      stringsStatus.textContent = t('hx.strings', { n: String(strings.length) }) + (truncated ? ` · ${t('hx.capped')}` : '');
      stringsBody.replaceChildren(...strings.slice(0, 1000).map((str) => h('div.row', { style: { gap: 'var(--sp-2)', alignItems: 'baseline' } },
        h('button.btn.sm.ghost', {
          type: 'button', onclick: () => goTo(str.offset),
          style: { fontFamily: 'var(--mono)', fontSize: '12px' },
        }, `0x${formatOffset(str.offset, width)}`),
        h('span.chip', { text: str.encoding, style: { fontSize: '11px' } }),
        /* `text` : un nœud de texte, toujours. Le contenu vient d'un fichier
           quelconque et n'a aucune raison d'être lu comme autre chose. */
        h('span', { text: str.text, style: { flex: '1', minWidth: '0', overflowWrap: 'anywhere', fontFamily: 'var(--mono)', fontSize: '12.5px' } }))));
      if (strings.length > 1000) {
        stringsBody.append(h('p', { text: t('hx.moreStrings', { n: String(strings.length - 1000) }), style: { color: 'var(--fg-dim)', fontSize: '12.5px', margin: '0' } }));
      }
    }

    const copyStrings = h('button.btn.sm.ghost', {
      type: 'button', icon: 'copy',
      onclick: () => {
        const lines = [...stringsBody.querySelectorAll('span')].filter((n) => !n.classList.contains('chip')).map((n) => n.textContent);
        if (lines.length === 0) { toast(t('hx.nothingToCopy'), 'err'); return; }
        copy(lines.join('\n'), t('hx.copied'));
      },
    }, t('hx.copyStrings'));

    /* -------------------------------------------------------- le dépôt */

    const nameChip = h('span.chip.accent', { text: '', style: { display: 'none' } });
    const sizeChip = h('span.chip', { text: '', style: { display: 'none' } });
    const fileInput = h('input', { type: 'file', style: { display: 'none' } });

    const drop = h('div.wb-empty', { role: 'button', tabindex: '0' },
      h('span.wb-empty-icon', { icon: 'binary' }),
      h('strong', { text: t('hx.dropTitle') }),
      h('span.wb-empty-hint', { text: t('hx.dropHint') }));

    function open(f) {
      if (!f) return;
      scanJob++;
      renderJob++;
      cache.clear();
      file = f;
      size = f.size;
      width = offsetWidth(size);
      page = 0;
      selected = -1;
      /* Le nom est affiché tel quel, dans un nœud de texte : il vient de
         l'utilisateur, il n'est ni un chemin ni une URL ici. */
      nameChip.textContent = f.name || t('hx.unnamed');
      nameChip.style.display = '';
      sizeChip.textContent = `${fmtBytes(size)} · ${t('hx.byteCount', { n: String(size) })}`;
      sizeChip.style.display = '';
      drop.style.display = 'none';
      scroller.style.display = '';
      toolbar.style.display = '';
      scroller.scrollTop = 0;
      updatePage();
      draw();
      detect();
      showInspector();
      hitsBody.replaceChildren();
      stringsBody.replaceChildren();
      searchStatus.style.display = 'none';
      stringsStatus.style.display = 'none';
    }

    drop.addEventListener('click', () => fileInput.click());
    drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput.click(); } });
    fileInput.addEventListener('change', () => { open(fileInput.files?.[0]); fileInput.value = ''; });

    /* ------------------------------------------------------------ la vue */

    queryInput.placeholder = s.searchMode === 'hex' ? t('hx.hexPlaceholder') : t('hx.textPlaceholder');
    queryInput.addEventListener('input', () => { s.query = queryInput.value; });
    queryInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); runSearch(); } });
    scroller.style.display = 'none';

    // La vue hexadécimale prend toute la zone de travail ; l'interprétation,
    // la recherche, les chaînes et le type détecté sont autant de menus.
    const wb = workbench({
      id: 'hexdump',
      railWidth: 340,
      sections: [
        {
          id: 'file', label: t('wb.sec.file'), icon: 'file',
          body: [
            h('div.row', { style: { gap: 'var(--sp-2)', flexWrap: 'wrap' } }, nameChip, sizeChip),
            h('div.row', {}, h('button.btn.sm', { type: 'button', icon: 'upload', onclick: () => fileInput.click() }, t('hx.openFile'))),
            h('p', { text: t('hx.dropHint') }),
            fileInput,
          ],
        },
        {
          id: 'inspector', label: t('hx.inspector'), icon: 'eye',
          body: [h('div.row', { style: { gap: 'var(--sp-2)', flexWrap: 'wrap', alignItems: 'center' } }, selLabel), inspectorBody],
        },
        {
          id: 'search', label: t('hx.search'), icon: 'search',
          body: [
            h('div.row', { style: { gap: 'var(--sp-2)', flexWrap: 'wrap', alignItems: 'center' } }, searchSeg, encWrap),
            field(t('hx.pattern'), queryInput, t('hx.patternHint')),
            h('div.row', { style: { gap: 'var(--sp-2)', flexWrap: 'wrap', alignItems: 'center' } },
              h('button.btn.sm', { type: 'button', icon: 'search', onclick: runSearch }, t('hx.find')),
              searchStop, searchStatus),
            h('div.row', { style: { gap: 'var(--sp-1)', flexWrap: 'wrap' } }, hitsBody),
          ],
        },
        {
          id: 'strings', label: t('hx.stringsTitle'), icon: 'type',
          body: [
            field(t('hx.minLen'), minInput),
            h('div.row', { style: { gap: 'var(--sp-3)', flexWrap: 'wrap', alignItems: 'center' } }, ...encBoxes),
            h('div.row', { style: { gap: 'var(--sp-2)', flexWrap: 'wrap', alignItems: 'center' } },
              h('button.btn.sm', { type: 'button', icon: 'terminal', onclick: runStrings }, t('hx.extract')),
              stringsStop, copyStrings, stringsStatus),
            stringsBody,
          ],
        },
        {
          id: 'signatures', label: t('hx.signatures'), icon: 'binary',
          body: wbGroup(null, h('p', { text: t('hx.signaturesHint') }), sigBody),
        },
      ],
      bar: toolbar,
      stage: h('div', { style: { display: 'contents' } }, drop, scroller),
    });
    root.append(wb.el);

    // Un fichier se dépose n'importe où sur la zone de travail, ouvert ou non.
    const target = wb.stage;
    for (const ev of ['dragenter', 'dragover']) target.addEventListener(ev, (e) => { e.preventDefault(); wb.el.classList.add('is-drop'); });
    for (const ev of ['dragleave', 'drop']) target.addEventListener(ev, (e) => { e.preventDefault(); wb.el.classList.remove('is-drop'); });
    target.addEventListener('drop', (e) => open(e.dataTransfer?.files?.[0]));

    updatePage();
    showInspector();
    sigBody.replaceChildren(h('p', { text: t('hx.noFile'), style: { color: 'var(--fg-dim)', fontSize: '13px', margin: '0' } }));
  },
};
