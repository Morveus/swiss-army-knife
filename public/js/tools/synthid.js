/* Détecteur SynthID heuristique : une image, et ce qu'on peut en dire sans
   le détecteur de Google, qui n'est pas public.

   Trois volets, tous calculés dans cet onglet :

   - la provenance déclarée : Content Credentials (C2PA), XMP, EXIF et blocs
     texte PNG, lus par `lib/c2pa.js` ;
   - l'analyse spectrale : l'image ramenée à 512 × 512 passe par trois FFT
     2D dans `workers/synthid-worker.js`, qui mesure la phase et la saillance
     des fréquences porteuses relevées par la rétro-ingénierie publique du
     filigrane (`lib/synthid.js`) ;
   - les cartes : spectre en log-magnitude, résidu de bruit et fréquences
     suspectes, à côté de l'image, avec les porteuses cerclées.

   L'avertissement est toujours à l'écran, pas dans une aide qu'on ouvre :
   ce n'est pas le détecteur officiel, l'indice se trompe dans les deux
   sens, et il n'a été ajusté que sur des images de Google.

   L'image n'est gardée nulle part : ni envoyée, ni stockée. Seul le choix
   de la carte affichée l'est. Tout texte tiré du fichier est posé en
   `textContent` : une métadonnée est écrite par l'auteur du fichier. */

import { h, append, download, toast, segmented, bytes as fmtBytes } from '../ui.js';
import { workbench, wbGroup } from '../workbench.js';
import { store } from '../store.js';
import { t, num, locale } from '../i18n.js';
import { scriptURL } from '../trusted.js';
import { MAGMA } from '../lib/spectrogram.js';
import { detectFormat, checkSize, MAX_FILE, MAX_DIMENSION, MAX_PIXELS } from '../lib/image-meta.js';
import { SIZE, BANDS, colorize, mapPoint, inputWarnings } from '../lib/synthid.js';

/** Les cartes, dans l'ordre du sélecteur. */
export const VIEWS = ['spectrum', 'residual', 'suspect'];

export default {
  id: 'synthid',
  mount(root) {
    const { s } = store('tool.synthid', { view: 'spectrum', carriers: true });
    if (!VIEWS.includes(s.view)) s.view = 'spectrum';
    s.carriers = s.carriers !== false;

    root.closest('.view')?.classList.add('wide');

    let worker = null;
    let job = 0;
    let current = null;          // { name, size, width, height, format, url }
    let result = null;           // { spectral, provenance }
    let disposed = false;

    /* -------------------------------- DOM -------------------------------- */
    const fileInput = h('input', { type: 'file', accept: 'image/*', hidden: true });
    const pick = () => fileInput.click();

    const chip = (text, kind = '') => h('span.chip', { class: kind, text });
    // Remplace le contenu d'un nœud en sautant les absents (`null`), que
    // `replaceChildren` écrirait en toutes lettres.
    const fill = (el, ...kids) => { el.replaceChildren(); append(el, kids); };
    const status = h('div.row.sid-status', { role: 'status', 'aria-live': 'polite' });
    const say = (text, kind = '') => status.replaceChildren(...(text ? [chip(text, kind)] : []));
    const progress = h('progress.sid-progress', { max: '1', value: '0', hidden: true });

    const empty = h('div.wb-empty', { role: 'button', tabindex: '0', onclick: pick,
      onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } } },
    h('span.wb-empty-icon', { icon: 'eye' }),
    h('strong', { text: t('sid.dropTitle') }),
    h('span.wb-empty-hint', { text: t('sid.dropHint') }),
    h('span.wb-empty-hint', { text: t('sid.privacy') }));

    const photo = h('img.sid-img', { alt: t('sid.imageAlt'), hidden: true });
    const mapCanvas = h('canvas.sid-map', { width: String(SIZE), height: String(SIZE), role: 'img', 'aria-label': t('sid.mapAlt') });
    const mapCaption = h('figcaption.sid-caption');
    const legend = h('div.sid-legend');

    const viewPicker = segmented(VIEWS.map((id) => ({ value: id, label: t(`sid.view.${id}`) })), s.view,
      (id) => { s.view = id; drawMap(); });
    const carriersBox = h('input', { type: 'checkbox', checked: s.carriers,
      onchange: () => { s.carriers = carriersBox.checked; drawMap(); } });
    const carriersSwitch = h('label.switch', {}, carriersBox, h('span.track', {}, h('span.thumb')), h('span', { text: t('sid.showCarriers') }));

    const figures = h('div.sid-figures', { hidden: true },
      h('figure.sid-figure', {}, h('div.sid-frame', {}, photo), h('figcaption.sid-caption', { text: t('sid.original') })),
      h('figure.sid-figure', {}, h('div.sid-frame', {}, mapCanvas), mapCaption));
    const stage = h('div.sid-stage', {}, empty, figures, fileInput);

    /* Le résultat, à gauche. */
    const disclaimer = h('div.sid-disclaimer', { role: 'note' },
      h('span.sid-disclaimer-icon', { icon: 'alert' }),
      h('p', { text: t('sid.disclaimer') }));
    const verdictBox = h('div.sid-verdict');
    const indicators = h('div.sid-indicators');
    const warnings = h('div.row.sid-warnings');
    const provenanceBox = h('div.sid-provenance');

    const resultPanel = h('div.stack', {}, disclaimer, verdictBox, warnings,
      wbGroup(t('sid.indicators'), indicators),
      wbGroup(t('sid.mapGroup'), viewPicker, carriersSwitch, legend));
    const helpPanel = h('div.stack', {},
      disclaimer.cloneNode(true),
      ...['help1', 'help2', 'help3', 'help4', 'help5'].map((k) => h('p.wb-note', { text: t(`sid.${k}`) })));

    const openBtn = h('button.btn.primary', { type: 'button', icon: 'image', onclick: pick }, t('sid.open'));
    const pasteBtn = h('button.btn', { type: 'button', icon: 'clipboard', onclick: () => readClipboard() }, t('sid.paste'));
    const exportBtn = h('button.btn', { type: 'button', icon: 'download', disabled: true, onclick: () => exportMap() }, t('sid.export'));

    const wb = workbench({
      id: 'synthid',
      sections: [
        { id: 'result', label: t('sid.sec.result'), icon: 'activity', body: resultPanel },
        { id: 'provenance', label: t('sid.sec.provenance'), icon: 'shield-check', body: provenanceBox },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: helpPanel },
      ],
      actions: [openBtn, pasteBtn, exportBtn],
      bar: [status, progress],
      stage,
      railWidth: 340,
    });
    wb.el.classList.add('sid-app');
    // L'état de l'analyse, lisible par une technologie d'assistance et par le
    // parcours navigateur : occupé, puis le nombre d'analyses rendues.
    let analyses = 0;
    const busy = (on) => wb.el.setAttribute('aria-busy', String(on));
    busy(false);
    wb.el.dataset.analyses = '0';
    root.append(wb.el);

    /* ---------------------------- chargement ----------------------------- */
    function reset() {
      if (current?.url) URL.revokeObjectURL(current.url);
      current = null;
      result = null;
      figures.hidden = true;
      empty.hidden = false;
      photo.hidden = true;
      photo.removeAttribute('src');
      exportBtn.disabled = true;
    }

    async function load(file) {
      if (!file || disposed) return;
      const mine = ++job;
      try {
        if (file.size > MAX_FILE) { say(t('sid.err.tooBig', { size: fmtBytes(file.size) }), 'danger'); return; }
        const bytes = new Uint8Array(await file.arrayBuffer());
        const format = detectFormat(bytes);
        if (!format) { say(t('sid.err.notImage'), 'danger'); return; }
        let bitmap;
        try { bitmap = await createImageBitmap(new Blob([bytes], { type: file.type || 'application/octet-stream' })); }
        catch { say(t('sid.err.decode'), 'danger'); return; }
        const guard = checkSize({ bytes: file.size, width: bitmap.width, height: bitmap.height });
        if (!guard.ok) {
          bitmap.close?.();
          say(t(`ic.guard.${guard.reason}`, { max: num(MAX_DIMENSION), px: num(Math.round(MAX_PIXELS / 1e6)) }), 'danger');
          return;
        }
        if (mine !== job) { bitmap.close?.(); return; }
        reset();
        current = {
          name: file.name || 'image', size: file.size, width: bitmap.width, height: bitmap.height, format,
          url: URL.createObjectURL(new Blob([bytes], { type: file.type || 'image/png' })),
        };
        photo.src = current.url;
        photo.hidden = false;
        empty.hidden = true;
        figures.hidden = false;
        verdictBox.replaceChildren();
        indicators.replaceChildren();
        provenanceBox.replaceChildren(h('p.wb-note', { text: t('sid.computing') }));

        // Le carré d'analyse : l'image entière, étirée, comme pour les relevés publics.
        const canvas = document.createElement('canvas');
        canvas.width = SIZE; canvas.height = SIZE;
        const g = canvas.getContext('2d', { willReadFrequently: true });
        g.imageSmoothingEnabled = true;
        g.imageSmoothingQuality = 'high';
        g.drawImage(bitmap, 0, 0, SIZE, SIZE);
        bitmap.close?.();
        const rgba = g.getImageData(0, 0, SIZE, SIZE).data;
        start(mine, rgba.buffer, bytes.buffer);
      } catch {
        if (mine === job) say(t('sid.err.failed'), 'danger');
      }
    }

    /* ------------------------------- worker ------------------------------ */
    function kill() { if (worker) { worker.terminate(); worker = null; } }

    function start(mine, rgba, bytes) {
      if (!worker) {
        worker = new Worker(scriptURL('/js/workers/synthid-worker.js'), { type: 'module' });
        worker.onerror = () => { kill(); busy(false); progress.hidden = true; say(t('sid.err.failed'), 'danger'); };
        worker.onmessage = (e) => {
          const m = e.data || {};
          if (m.id !== job || disposed) return;
          if (m.kind === 'progress') {
            progress.hidden = false;
            progress.value = m.ratio;
            say(t('sid.computing'));
            return;
          }
          progress.hidden = true;
          busy(false);
          if (m.kind !== 'done') { say(t('sid.err.failed'), 'danger'); return; }
          result = { spectral: m.spectral, provenance: m.provenance };
          showResult();
          showProvenance();
          drawMap();
          exportBtn.disabled = false;
          showSummary();
          wb.el.dataset.analyses = String(++analyses);
        };
      }
      progress.hidden = false;
      progress.value = 0;
      busy(true);
      say(t('sid.computing'));
      worker.postMessage({ kind: 'analyse', id: mine, rgba, size: SIZE, bytes }, [rgba, bytes]);
    }

    /* ------------------------------ résultat ----------------------------- */
    const pct = (p) => `${num(Math.round(p * 100))} %`;
    const fixed = (v, d = 2) => (Number.isFinite(v) ? v.toLocaleString(locale(), { minimumFractionDigits: d, maximumFractionDigits: d }) : '-');

    function showResult() {
      const { spectral, provenance } = result;
      const p = spectral.probability;
      const tone = { low: 'ok', uncertain: 'warn', high: 'danger' }[spectral.band];
      const meter = h('div.sid-meter', { role: 'meter', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(Math.round(p * 100)), 'aria-label': t('sid.score') },
        h('span.sid-meter-fill', { class: tone, style: { width: `${Math.max(2, Math.round(p * 100))}%` } }),
        h('span.sid-meter-mark', { style: { left: `${BANDS.low * 100}%` } }),
        h('span.sid-meter-mark', { style: { left: `${BANDS.high * 100}%` } }));

      const declared = provenance?.verdict === 'declared-ai';
      fill(verdictBox,
        h('div.sid-score-head', {},
          h('span.sid-score-label', { text: t('sid.score') }),
          h('strong.sid-score', { text: pct(p) })),
        meter,
        h('div.row', {}, chip(t(`sid.band.${spectral.band}`), tone),
          declared ? chip(t('sid.declaredAi'), 'danger') : null,
          provenance?.verdict === 'c2pa' ? chip(t('sid.c2paPresent'), 'accent') : null,
          provenance?.verdict === 'c2pa-missing' ? chip(t('sid.c2paMissing'), 'warn') : null),
        h('p.wb-note', { text: t(`sid.read.${spectral.band}`) }),
        declared ? h('p.wb-note', { text: t('sid.read.declared') }) : null,
      );

      const { phase, grid, axis } = spectral.features;
      const row = (key, value, ref) => h('div.sid-indicator', {},
        h('div.sid-indicator-head', {}, h('span', { text: t(`sid.ind.${key}`) }), h('strong', { text: value })),
        h('p.wb-note', { text: t(`sid.ind.${key}.hint`, { ref }) }));
      indicators.replaceChildren(
        row('phase', fixed(phase), fixed(0.5)),
        row('grid', fixed(grid, 1), fixed(1.2, 1)),
        row('axis', fixed(axis, 1), fixed(0.5, 1)),
        h('div.sid-indicator', {},
          h('div.sid-indicator-head', {}, h('span', { text: t('sid.ind.peaks') }), h('strong', { text: num(spectral.peakCount) })),
          h('p.wb-note', { text: t('sid.ind.peaks.hint') })));

      fill(warnings, ...inputWarnings(current).map((w) => chip(t(`sid.warn.${w}`), 'warn')),
        ...(current.format === 'jpeg' ? [chip(t('sid.warn.jpeg'), '')] : []));
    }

    /* L'indice reste visible au-dessus des images, même panneau replié ou
       défilé : sur un téléphone, c'est la seule ligne qu'on lit à coup sûr. */
    function showSummary() {
      const { spectral, provenance } = result;
      const tone = { low: 'ok', uncertain: 'warn', high: 'danger' }[spectral.band];
      fill(status,
        chip(t('sid.summary', { pct: pct(spectral.probability), level: t(`sid.level.${spectral.band}`) }), tone),
        provenance?.verdict === 'declared-ai' ? chip(t('sid.declaredAi'), 'danger') : null);
    }

    function showProvenance() {
      const prov = result.provenance;
      if (!prov) { provenanceBox.replaceChildren(h('p.wb-note', { text: t('sid.prov.failed') })); return; }
      const tone = { 'declared-ai': 'danger', c2pa: 'accent', 'c2pa-missing': 'warn', none: '' }[prov.verdict];
      const parts = [
        h('div.row', {}, chip(t(`sid.prov.${prov.verdict}`), tone),
          ...prov.generators.map((g) => chip(t(`sid.gen.${g}`), 'danger'))),
        h('p.wb-note', { text: t(`sid.prov.${prov.verdict}.hint`) }),
      ];
      const m = prov.c2pa?.active;
      if (m) {
        const line = (label, value) => (value ? h('tr', {}, h('th', { text: label }), h('td', { text: value })) : null);
        parts.push(wbGroup(t('sid.prov.manifest'),
          h('div.tbl-wrap', {}, h('table.table.sid-table', {}, h('tbody', {},
            line(t('sid.prov.generator'), m.generator),
            line(t('sid.prov.signer'), m.signer ? [m.signer.organization, m.signer.name].filter(Boolean).join(' · ') : ''),
            line(t('sid.prov.issuer'), m.signer?.issuer || ''),
            line(t('sid.prov.title'), m.title),
            line(t('sid.prov.manifests'), num(prov.c2pa.manifests.length)),
            line(t('sid.prov.ingredients'), m.ingredients ? num(m.ingredients) : ''),
            ...m.actions.slice(0, 12).map((a) => line(a.action || t('sid.prov.action'),
              [a.softwareAgent, a.digitalSourceType.split('/').pop()].filter(Boolean).join(' · ')))))),
          h('p.wb-note', { text: t('sid.prov.unverified') })));
      }
      const clues = prov.clues.filter((c) => c.source !== 'c2pa');
      if (clues.length) {
        parts.push(wbGroup(t('sid.prov.fields'),
          h('div.tbl-wrap', {}, h('table.table.sid-table', {}, h('tbody', {},
            ...clues.slice(0, 40).map((c) => h('tr', {},
              h('th', { text: `${c.source.toUpperCase()} · ${c.label}` }),
              h('td', {}, h('span', { text: c.value }), c.generator || c.kind === 'ai-source' || c.kind === 'ai-params'
                ? h('span.chip.danger.sid-inline', { text: t('sid.prov.flag') }) : null))))))));
      }
      if (!m && !clues.length) parts.push(h('p.wb-note', { text: t('sid.prov.nothing') }));
      fill(provenanceBox, ...parts);
    }

    /* -------------------------------- cartes ----------------------------- */
    const KIND_COLORS = { phase: 'hsl(190 95% 60%)', grid: 'hsl(140 80% 55%)', axis: 'hsl(48 100% 60%)' };

    function drawMap() {
      const g = mapCanvas.getContext('2d');
      mapCaption.textContent = t(`sid.caption.${s.view}`);
      legend.replaceChildren();
      if (!result) { g.clearRect(0, 0, SIZE, SIZE); return; }
      const maps = result.spectral.maps;
      const bytes = maps[s.view];
      const rgba = colorize(bytes, s.view === 'residual' ? null : MAGMA);
      g.putImageData(new ImageData(rgba, SIZE, SIZE), 0, 0);
      if (s.view === 'residual' || !s.carriers) {
        legend.append(h('p.wb-note', { text: t(`sid.legend.${s.view}`) }));
        return;
      }
      g.lineWidth = 1.5;
      for (const c of result.spectral.carriers) {
        const { x, y } = mapPoint(c.fy, c.fx, SIZE);
        g.strokeStyle = KIND_COLORS[c.kind];
        g.globalAlpha = c.z >= 3 ? 1 : 0.45;
        g.beginPath();
        g.arc(x + 0.5, y + 0.5, c.z >= 3 ? 6 : 4, 0, Math.PI * 2);
        g.stroke();
      }
      g.globalAlpha = 1;
      if (s.view === 'suspect') {
        g.strokeStyle = 'hsl(330 100% 65%)';
        for (const pk of result.spectral.peaks.slice(0, 40)) {
          for (const sign of [1, -1]) {
            const { x, y } = mapPoint(sign * pk.fy, sign * pk.fx, SIZE);
            g.strokeRect(x - 3, y - 3, 7, 7);
          }
        }
      }
      const key = (color, text) => h('span.sid-key', {}, h('span.sid-swatch', { style: { borderColor: color } }), h('span', { text }));
      legend.append(
        h('p.wb-note', { text: t(`sid.legend.${s.view}`) }),
        h('div.sid-keys', {},
          key(KIND_COLORS.phase, t('sid.key.phase')),
          key(KIND_COLORS.grid, t('sid.key.grid')),
          key(KIND_COLORS.axis, t('sid.key.axis')),
          s.view === 'suspect' ? key('hsl(330 100% 65%)', t('sid.key.peak')) : null));
    }

    function exportMap() {
      if (!result) return;
      mapCanvas.toBlob((blob) => {
        if (!blob) { toast(t('sid.err.failed'), 'danger'); return; }
        const stem = String(current?.name || 'image').replace(/\.[^.]*$/, '').replace(/[^\p{L}\p{N} ._-]+/gu, '-').slice(0, 60) || 'image';
        download(`${stem}-synthid-${s.view}.png`, blob, 'image/png');
      }, 'image/png');
    }

    /* ------------------------------ entrées ------------------------------ */
    async function readClipboard() {
      try {
        if (!navigator.clipboard?.read) throw new Error('clipboard');
        for (const item of await navigator.clipboard.read()) {
          const type = item.types.find((x) => x.startsWith('image/'));
          if (type) { await load(new File([await item.getType(type)], `image.${type.split('/')[1] || 'png'}`, { type })); return; }
        }
        say(t('sid.err.noImage'), 'danger');
      } catch { say(t('sid.err.clipboard'), 'danger'); }
    }

    const onPaste = (e) => {
      if (e.target?.closest?.('input[type="text"], input[type="search"], textarea, [contenteditable="true"]')) return;
      const item = [...(e.clipboardData?.items || [])].find((it) => it.kind === 'file' && it.type.startsWith('image/'));
      const file = item?.getAsFile();
      if (file) { e.preventDefault(); load(file); }
    };
    document.addEventListener('paste', onPaste);

    fileInput.addEventListener('change', () => { load(fileInput.files?.[0]); fileInput.value = ''; });
    const target = wb.stage;
    for (const ev of ['dragenter', 'dragover']) target.addEventListener(ev, (e) => { e.preventDefault(); wb.el.classList.add('is-drop'); });
    for (const ev of ['dragleave', 'drop']) target.addEventListener(ev, (e) => { e.preventDefault(); wb.el.classList.remove('is-drop'); });
    target.addEventListener('drop', (e) => load(e.dataTransfer?.files?.[0]));

    root.addEventListener('sak:unmount', () => {
      disposed = true;
      kill();
      document.removeEventListener('paste', onPaste);
      reset();
    });

    drawMap();
  },
};
