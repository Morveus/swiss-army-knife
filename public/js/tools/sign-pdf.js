/* Signer un PDF : apposer des signatures manuscrites sur un document, dans
   l'onglet, sans qu'il en sorte.

   Ce qu'il faut savoir de la mise en œuvre :

   - **La sortie reste vectorielle.** Le document d'origine est rechargé octet
     pour octet par pdf-lib, et les tracés y sont ajoutés comme opérateurs de
     chemin (`m`, `l`, `c`, `S`). Rien n'est rasterisé : le texte du contrat
     reste du texte, sélectionnable et cherchable, et la signature reste nette
     à toutes les échelles. C'est ce qui distingue cet outil d'une capture
     d'écran annotée.

   - **Une seule géométrie pour l'écran et pour le fichier.** Une pose est
     mémorisée dans les points de la page affichée à l'échelle 1 — pas en
     pixels d'écran, qui dépendent de la largeur de la fenêtre et de la densité
     de l'écran. L'aperçu SVG et l'export appliquent à ces mêmes nombres deux
     transformations différentes, toutes deux issues de `viewport()`
     (`lib/sign-pdf.js`). Rotation de page et CropBox décalée sont donc gérées
     une fois, au même endroit.

   - **Le set de signatures est conservé, le document non.** Les signatures
     sont des tracés, quelques kilooctets de nombres : elles vivent dans le
     `localStorage` et sont là à la prochaine visite. Le PDF, lui, est lu,
     affiché et oublié au démontage de l'outil ; aucune pose ne survit à la
     fermeture de l'onglet, parce qu'une pose sans son document ne veut rien
     dire.

   - **Le moteur de rendu est vendorisé.** pdf.js et pdf-lib sont servis depuis
     `/vendor/`, jamais depuis un CDN, et le worker de pdf.js passe par notre
     propre point d'entrée (`workers/pdfjs-worker.js`) pour respecter les
     Trusted Types. Sans l'image (voir le Dockerfile), l'outil le dit au lieu
     d'échouer en silence.

   Ce n'est pas une signature électronique : aucun certificat, aucune
   empreinte, aucune valeur probante au sens d'eIDAS. L'interface le dit, et ce
   n'est pas une clause de style : c'est la seule chose qu'un utilisateur
   risque de croire à tort. */

import { h, field, segmented, download, toast, bytes as fmtBytes } from '../ui.js';
import { workbench, wbGroup } from '../workbench.js';
import { store } from '../store.js';
import { t, tn, num } from '../i18n.js';
import { scriptURL } from '../trusted.js';
import {
  INKS, LIMITS, PEN_WIDTHS, SignError,
  checkPdf, cleanName, clampPose, makePose, newId, normalizeSet, normalizeSignature,
  normalizeSketch, pageBox, parseInk, pickPose, poseCommands, poseHeight, poseLineWidth,
  poseOperators, poseRect, resizePose, signedName, strokeCommands, svgPathData, viewport,
} from '../lib/sign-pdf.js';

const SVG = 'http://www.w3.org/2000/svg';
const PDFJS = '/vendor/pdfjs/';
const PDFLIB = '/vendor/pdf-lib/pdf-lib.js';

/** Les opérateurs de nos tuples, dans le vocabulaire de pdf-lib. */
const OPERATOR_NAMES = (N) => ({
  q: N.PushGraphicsState, Q: N.PopGraphicsState, w: N.SetLineWidth,
  J: N.SetLineCapStyle, j: N.SetLineJoinStyle, RG: N.StrokingColorRgb,
  m: N.MoveTo, l: N.LineTo, c: N.AppendBezierCurve, S: N.StrokePath,
});

const svgEl = (name, attrs = {}) => {
  const node = document.createElementNS(SVG, name);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  return node;
};

export default {
  id: 'sign-pdf',
  mount(root) {
    const { s, save } = store('tool.sign-pdf', {
      signatures: [], selected: '', pen: PEN_WIDTHS[2], ink: INKS[0], mode: 'place',
    });

    /* Le stockage n'est pas cru : c'est le seul endroit où ce qui a été déposé
       une fois revient la fois suivante. */
    s.signatures = normalizeSet(s.signatures);
    if (!s.signatures.some((x) => x.id === s.selected)) s.selected = s.signatures[0]?.id || '';
    if (!PEN_WIDTHS.includes(s.pen)) s.pen = PEN_WIDTHS[2];
    if (!parseInk(s.ink)) s.ink = INKS[0];
    if (s.mode !== 'place' && s.mode !== 'ink') s.mode = 'place';

    /* ------------------------------ l'état ------------------------------ */

    /** Le fichier déposé. Jamais écrit, jamais conservé. */
    let file = null;
    let source = null;          // Uint8Array du document d'origine
    let doc = null;             // le document pdf.js
    let worker = null;          // le worker de pdf.js, un par document
    let pages = [];             // une entrée par page rendue
    let selection = null;       // { page, id } de la pose choisie
    let busy = false;
    let observer = null;
    let padStrokes = [];        // le brouillon du pavé de dessin

    const selectedSignature = () => s.signatures.find((x) => x.id === s.selected) || null;
    const persist = () => { s.signatures = normalizeSet(s.signatures); save(); };

    /* ------------------------------- le DOM ------------------------------- */

    const status = h('div.row', { style: { flexWrap: 'wrap' } });
    const chip = (text, kind = '') => h('span.chip', { class: kind, text });
    const say = (text, kind = '') => status.replaceChildren(text ? chip(text, kind) : '');

    const fileInput = h('input', {
      type: 'file', accept: 'application/pdf,.pdf', style: { display: 'none' },
      onchange: () => { const f = fileInput.files?.[0]; fileInput.value = ''; if (f) load(f); },
    });

    const drop = h('div.wb-empty.spdf-drop', {
      role: 'button', tabindex: '0',
      onclick: () => fileInput.click(),
      onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput.click(); } },
    },
      h('span.wb-empty-icon', { icon: 'pen' }),
      h('strong', { text: t('signpdf.dropTitle') }),
      h('span.wb-empty-hint', { text: t('signpdf.dropHint') }));

    /* Les pages occupent la zone de travail, qui défile comme une liseuse ;
       le set de signatures est dans les menus, disponible avant même qu'un
       document soit là. */
    const pagesHost = h('div.spdf-pages', { style: { position: 'relative', minHeight: '100%' } }, drop);
    const listHost = h('div.stack.tight');
    const setHost = h('div.stack');

    const exportBtn = h('button.btn.primary', { type: 'button', disabled: true, onclick: doExport },
      h('span', { icon: 'download' }), t('signpdf.export'));
    const otherBtn = h('button.btn', { type: 'button', onclick: () => fileInput.click() },
      h('span', { icon: 'file' }), t('signpdf.other'));
    const clearBtn = h('button.btn', { type: 'button', disabled: true, onclick: () => { clearPoses(); } },
      h('span', { icon: 'refresh' }), t('signpdf.clearPoses'));

    const modeBox = segmented([
      { value: 'place', label: t('signpdf.modePlace') },
      { value: 'ink', label: t('signpdf.modeInk') },
    ], s.mode, (value) => {
      s.mode = value === 'ink' ? 'ink' : 'place';
      save();
      selection = null;
      paintAll();
      syncHint();
    });

    const hint = h('p.muted.spdf-hint');

    const wb = workbench({
      id: 'sign-pdf',
      sections: [
        { id: 'signatures', label: t('signpdf.drawerOpen'), icon: 'pen', body: setHost },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: h('div.stack', {},
          h('p.wb-note', { text: t('signpdf.intro') }),
          h('p.spdf-warning', {}, h('span', { icon: 'alert' }), h('span', { text: t('signpdf.notCertified') }))) },
      ],
      actions: [otherBtn, clearBtn, exportBtn],
      bar: [modeBox, hint, status],
      stage: h('div', {}, fileInput, pagesHost),
      stageScroll: 'scroll',
    });
    root.append(wb.el);

    /* ------------------------- le set de signatures ------------------------- */

    /** L'aperçu d'une signature, en SVG, dans son propre cadre. */
    function preview(sig, width = 132) {
      const height = Math.max(18, Math.round(width / sig.ratio));
      const node = svgEl('svg', {
        class: 'spdf-preview', viewBox: `0 0 1 ${1 / sig.ratio}`,
        width, height, 'aria-hidden': 'true',
      });
      for (const stroke of sig.strokes) {
        const cmds = strokeCommands(stroke, { tolerance: 0, minDistance: 0 });
        if (!cmds.length) continue;
        node.appendChild(svgEl('path', {
          d: svgPathData(cmds, 4), fill: 'none', stroke: sig.color,
          'stroke-width': sig.width, 'stroke-linecap': 'round', 'stroke-linejoin': 'round',
        }));
      }
      return node;
    }

    function renderSet() {
      const rows = s.signatures.map((sig) => {
        const chosen = sig.id === s.selected;
        const nameInput = h('input.input.spdf-name', {
          type: 'text', value: sig.name, maxlength: String(LIMITS.nameChars),
          'aria-label': t('signpdf.renameLabel'),
          onchange: () => { sig.name = cleanName(nameInput.value); nameInput.value = sig.name; persist(); renderSet(); },
        });
        return h('div.spdf-sig', { class: chosen ? 'chosen' : '' },
          h('button.spdf-sig-pick', {
            type: 'button', 'aria-pressed': chosen ? 'true' : 'false',
            onclick: () => { s.selected = sig.id; save(); renderSet(); syncHint(); },
          }, preview(sig)),
          h('div.row.spdf-sig-row', {}, nameInput,
            h('button.btn.small.danger', {
              type: 'button', title: t('signpdf.delete'), 'aria-label': t('signpdf.delete'),
              onclick: () => {
                s.signatures = s.signatures.filter((x) => x.id !== sig.id);
                if (s.selected === sig.id) s.selected = s.signatures[0]?.id || '';
                persist(); renderSet(); syncHint();
              },
            }, h('span', { icon: 'trash' }))));
      });

      listHost.replaceChildren(
        rows.length ? h('div.stack.tight', {}, ...rows) : h('p.muted', { text: t('signpdf.setEmpty') }),
      );
    }

    /* --------------------------- le pavé de dessin --------------------------- */

    /** Le pavé : on y signe à la souris, au doigt ou au stylet. */
    function padCard() {
      const pad = h('div.spdf-pad', { role: 'application', 'aria-label': t('signpdf.padLabel') });
      const surface = svgEl('svg', { class: 'spdf-pad-svg', 'aria-hidden': 'true' });
      const baseline = svgEl('line', { class: 'spdf-pad-baseline', x1: 0, x2: 0, y1: 0, y2: 0 });
      surface.appendChild(baseline);
      const inkLayer = svgEl('g', {});
      surface.appendChild(inkLayer);
      pad.append(surface, h('span.spdf-pad-hint', { text: t('signpdf.padHint') }));

      padStrokes = [];
      let live = null;

      const sizeSurface = () => {
        const box = pad.getBoundingClientRect();
        const w = Math.max(1, Math.round(box.width));
        const hgt = Math.max(1, Math.round(box.height));
        surface.setAttribute('viewBox', `0 0 ${w} ${hgt}`);
        baseline.setAttribute('x1', String(w * 0.05));
        baseline.setAttribute('x2', String(w * 0.95));
        baseline.setAttribute('y1', String(Math.round(hgt * 0.78)));
        baseline.setAttribute('y2', String(Math.round(hgt * 0.78)));
      };

      const point = (e) => {
        const box = pad.getBoundingClientRect();
        return { x: e.clientX - box.left, y: e.clientY - box.top };
      };

      const repaint = () => {
        const nodes = [];
        for (const stroke of padStrokes) {
          const cmds = strokeCommands(stroke, { tolerance: 0, minDistance: 0 });
          if (!cmds.length) continue;
          nodes.push(svgEl('path', {
            d: svgPathData(cmds, 2), fill: 'none', stroke: s.ink, 'stroke-width': s.pen,
            'stroke-linecap': 'round', 'stroke-linejoin': 'round',
          }));
        }
        inkLayer.replaceChildren(...nodes);
        padHintVisible();
      };

      const padHintVisible = () => {
        pad.classList.toggle('drawn', padStrokes.length > 0);
        saveBtn.disabled = padStrokes.length === 0;
        undoBtn.disabled = padStrokes.length === 0;
      };

      pad.addEventListener('pointerdown', (e) => {
        if (e.button !== 0 && e.pointerType === 'mouse') return;
        if (padStrokes.length >= LIMITS.strokes) return;
        // Le doigt dessine, il ne fait pas défiler la page : la capture du
        // pointeur et `touch-action: none` (app.css) s'en chargent ensemble.
        e.preventDefault();
        pad.setPointerCapture?.(e.pointerId);
        sizeSurface();
        live = [point(e)];
        padStrokes.push(live);
        repaint();
      });

      pad.addEventListener('pointermove', (e) => {
        if (!live) return;
        e.preventDefault();
        if (live.length >= LIMITS.points) return;
        /* `getCoalescedEvents` rend les positions que le navigateur a groupées
           pour ne pas nous réveiller à chaque échantillon : les ignorer perd le
           détail du geste sur un écran à haute fréquence. */
        const raw = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [];
        for (const sample of raw.length ? raw : [e]) live.push(point(sample));
        repaint();
      });

      const end = (e) => {
        if (!live) return;
        pad.releasePointerCapture?.(e.pointerId);
        live = null;
        repaint();
      };
      pad.addEventListener('pointerup', end);
      pad.addEventListener('pointercancel', end);

      const undoBtn = h('button.btn.small', {
        type: 'button', disabled: true,
        onclick: () => { padStrokes.pop(); repaint(); },
      }, h('span', { icon: 'refresh' }), t('signpdf.padUndo'));

      const saveBtn = h('button.btn.small.primary', {
        type: 'button', disabled: true,
        onclick: () => {
          if (s.signatures.length >= LIMITS.signatures) {
            toast(t('signpdf.err.tooManySignatures', { n: num(LIMITS.signatures) }), 'danger');
            return;
          }
          try {
            const sketch = normalizeSketch(padStrokes, s.pen);
            const entry = normalizeSignature({
              id: newId(), name: t('signpdf.newName', { n: num(s.signatures.length + 1) }),
              color: s.ink, ...sketch,
            });
            if (!entry) throw new SignError('emptySketch');
            s.signatures.push(entry);
            s.selected = entry.id;
            persist();
            /* Le pavé repart vide : laisser le brouillon en place invite à
               enregistrer deux fois la même signature. */
            padStrokes = [];
            repaint();
            renderSet();
            syncHint();
            toast(t('signpdf.saved'));
          } catch (err) {
            toast(errorText(err), 'danger');
          }
        },
      }, h('span', { icon: 'check' }), t('signpdf.padSave'));

      const clearPad = h('button.btn.small', {
        type: 'button', onclick: () => { padStrokes = []; repaint(); },
      }, h('span', { icon: 'x' }), t('signpdf.padClear'));

      const penBox = segmented(
        PEN_WIDTHS.map((w) => ({ value: String(w), label: `${num(w)}` })),
        String(s.pen),
        (value) => { s.pen = PEN_WIDTHS.includes(Number(value)) ? Number(value) : PEN_WIDTHS[2]; save(); repaint(); },
      );

      const inkRow = h('div.row.tight', {}, ...INKS.map((color) => h('button.spdf-ink', {
        type: 'button', class: color === s.ink ? 'chosen' : '',
        title: color, 'aria-label': t('signpdf.inkLabel', { color }),
        'aria-pressed': color === s.ink ? 'true' : 'false',
        style: { background: color },
        onclick: () => {
          s.ink = color; save();
          for (const b of inkRow.children) b.classList.remove('chosen');
          const at = INKS.indexOf(color);
          inkRow.children[at]?.classList.add('chosen');
          repaint();
        },
      })));

      requestAnimationFrame(sizeSurface);

      return h('div.spdf-padcard.stack.tight', {},
        h('h3.spdf-aside-title', { text: t('signpdf.padTitle') }),
        pad,
        field(t('signpdf.pen'), penBox),
        field(t('signpdf.ink'), inkRow),
        h('div.row.tight', {}, saveBtn, undoBtn, clearPad));
    }

    /* ------------------------------ le document ------------------------------ */

    function errorText(err) {
      if (err instanceof SignError) {
        const key = `signpdf.err.${err.code}`;
        const text = t(key, {
          max: fmtBytes(err.params?.max ?? LIMITS.fileBytes),
          n: num(err.params?.n ?? 0),
        });
        return text === key ? t('signpdf.err.unreadable') : text;
      }
      const message = String(err?.message || '');
      if (/password|encrypted/i.test(message)) return t('signpdf.err.encrypted');
      if (/No PDF header|Failed to parse/i.test(message)) return t('signpdf.err.unreadable');
      return message || t('signpdf.err.unreadable');
    }

    async function engine() {
      try {
        const pdfjs = await import(`${PDFJS}pdf.js`);
        return pdfjs;
      } catch {
        throw new SignError('engineMissing');
      }
    }

    function releaseDocument() {
      observer?.disconnect();
      observer = null;
      for (const page of pages) { page.task?.cancel?.(); page.pdfPage = null; }
      pages = [];
      pagesHost.replaceChildren(drop);
      doc?.destroy?.();
      doc = null;
      /* Un worker par document : pdf.js met en cache le `PDFWorker` construit
         autour d'un port, et le détruit avec le document. Réutiliser le port
         suivant échouerait. */
      worker?.terminate?.();
      worker = null;
      source = null;
      file = null;
      selection = null;
    }

    async function load(dropped) {
      if (busy) return;
      busy = true;
      say(t('signpdf.reading'));
      try {
        const bytes = new Uint8Array(await dropped.arrayBuffer());
        const info = checkPdf(bytes);
        const pdfjs = await engine();

        releaseDocument();
        file = dropped;
        source = bytes;

        worker = new Worker(scriptURL('/js/workers/pdfjs-worker.js'), { type: 'module' });
        pdfjs.GlobalWorkerOptions.workerPort = worker;

        /* Une copie pour pdf.js : il prend la propriété du tampon qu'on lui
           passe (il le transfère au worker), et l'export a besoin des octets
           d'origine intacts. */
        doc = await pdfjs.getDocument({
          data: bytes.slice(),
          cMapUrl: `${PDFJS}cmaps/`,
          cMapPacked: true,
          standardFontDataUrl: `${PDFJS}standard_fonts/`,
          wasmUrl: `${PDFJS}wasm/`,
          iccUrl: `${PDFJS}iccs/`,
          // Aucun script du document n'est exécuté, aucune annotation n'est
          // rendue : on affiche une page, on n'ouvre pas un document actif.
          enableScripting: false,
          enableXfa: false,
          isEvalSupported: false,
        }).promise;

        const count = Math.min(doc.numPages, LIMITS.pages);
        await buildPages(count);

        drop.style.display = 'none';
        exportBtn.disabled = false;
        clearBtn.disabled = false;

        const chips = [
          chip(dropped.name || t('signpdf.untitled')),
          chip(tn('signpdf.pageCount', doc.numPages), 'accent'),
          chip(fmtBytes(info.bytes)),
          chip(t('signpdf.pdfVersion', { v: info.version })),
        ];
        if (doc.numPages > count) chips.push(chip(t('signpdf.pagesTruncated', { n: num(count) }), 'warn'));
        status.replaceChildren(...chips);
        syncHint();
      } catch (err) {
        releaseDocument();
        drop.style.display = '';
        exportBtn.disabled = true;
        clearBtn.disabled = true;
        say(errorText(err), 'danger');
      } finally {
        busy = false;
      }
    }

    /** Construit le cadre de chaque page, et ne rend que ce qui s'approche. */
    async function buildPages(count) {
      for (let i = 1; i <= count; i++) {
        const pdfPage = await doc.getPage(i);
        const box = pageBox(pdfPage.view);
        const v = viewport({ box, rotate: pdfPage.rotate, scale: 1 });

        const canvas = h('canvas.spdf-canvas', { 'aria-hidden': 'true' });
        const overlay = svgEl('svg', {
          class: 'spdf-overlay', viewBox: `0 0 ${v.width} ${v.height}`,
          preserveAspectRatio: 'none',
        });
        const container = h('div.spdf-page', {
          role: 'application',
          'aria-label': t('signpdf.pageLabel', { n: num(i) }),
          tabindex: '0',
          style: { aspectRatio: `${v.width} / ${v.height}` },
        }, canvas, overlay);

        const page = {
          index: i, pdfPage, box, rotate: pdfPage.rotate,
          width: v.width, height: v.height, transform: v.transform,
          poses: [], canvas, overlay, container, task: null, scale: 0,
        };
        pages.push(page);
        bindPage(page);
        pagesHost.appendChild(container);
      }

      /* Rendre trois cents pages d'un coup, personne ne le demande : on rend
         ce qui approche du regard, et on oublie le reste. */
      observer = new IntersectionObserver((entries) => {
        for (const entry of entries) {
          const page = pages.find((p) => p.container === entry.target);
          if (page && entry.isIntersecting) renderPage(page);
        }
      }, { rootMargin: '600px 0px' });
      for (const page of pages) observer.observe(page.container);
    }

    const dpr = () => Math.min(2.5, Math.max(1, window.devicePixelRatio || 1));

    /* pdf.js refuse deux rendus simultanés sur le même canevas, et l'observateur
       comme le redimensionnement peuvent en demander deux coup sur coup. Les
       rendus d'une page sont donc enchaînés, jamais menés en parallèle. */
    function renderPage(page) {
      page.queue = (page.queue || Promise.resolve()).then(() => renderOnce(page)).catch(() => {});
      return page.queue;
    }

    async function renderOnce(page) {
      if (!page.pdfPage) return;
      const cssWidth = page.container.clientWidth;
      if (!cssWidth) return;
      const scale = (cssWidth / page.width) * dpr();
      // Déjà rendue à cette finesse : rien à refaire.
      if (Math.abs(scale - page.scale) < 0.01) return;
      page.scale = scale;
      try {
        const v = page.pdfPage.getViewport({ scale });
        page.canvas.width = Math.max(1, Math.round(v.width));
        page.canvas.height = Math.max(1, Math.round(v.height));
        page.task = page.pdfPage.render({ canvas: page.canvas, viewport: v });
        await page.task.promise;
        page.task = null;
        page.container.classList.add('ready');
      } catch (err) {
        page.task = null;
        page.scale = 0;
        if (err?.name !== 'RenderingCancelledException') page.container.classList.add('failed');
      }
    }

    /* --------------------------- poser, déplacer --------------------------- */

    /** Un point du pointeur, dans les points de la page à l'échelle 1. */
    function pagePoint(page, e) {
      const box = page.container.getBoundingClientRect();
      const k = box.width ? page.width / box.width : 1;
      return { x: (e.clientX - box.left) * k, y: (e.clientY - box.top) * k };
    }

    function bindPage(page) {
      let drag = null;
      let live = null;

      page.container.addEventListener('pointerdown', (e) => {
        if (e.button !== 0 && e.pointerType === 'mouse') return;
        const point = pagePoint(page, e);

        if (s.mode === 'ink') {
          e.preventDefault();
          page.container.setPointerCapture?.(e.pointerId);
          live = [point];
          drag = { mode: 'ink', strokes: [live] };
          paint(page);
          return;
        }

        const pick = pickPose(page.poses, point, 14 * (page.width / Math.max(1, page.container.clientWidth)));
        if (pick) {
          e.preventDefault();
          page.container.setPointerCapture?.(e.pointerId);
          selection = { page: page.index, id: page.poses[pick.index].id };
          const pose = page.poses[pick.index];
          drag = pick.hit === 'inside'
            ? { mode: 'move', pose, from: point, start: { x: pose.x, y: pose.y } }
            : { mode: 'resize', pose, handle: pick.hit };
          paintAll();
          return;
        }

        const sig = selectedSignature();
        if (!sig) { toast(t('signpdf.err.noSignature'), 'danger'); return; }
        if (page.poses.length >= LIMITS.poses) {
          toast(t('signpdf.err.tooManyPoses', { n: num(LIMITS.poses) }), 'danger');
          return;
        }
        const pose = makePose(sig, point, page);
        page.poses.push(pose);
        selection = { page: page.index, id: pose.id };
        paintAll();
        syncHint();
      });

      page.container.addEventListener('pointermove', (e) => {
        if (!drag) return;
        e.preventDefault();
        const point = pagePoint(page, e);
        if (drag.mode === 'ink') {
          if (live.length >= LIMITS.points) return;
          const raw = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [];
          for (const sample of raw.length ? raw : [e]) live.push(pagePoint(page, sample));
          paint(page);
          return;
        }
        if (drag.mode === 'move') {
          const moved = { ...drag.pose, x: drag.start.x + (point.x - drag.from.x), y: drag.start.y + (point.y - drag.from.y) };
          Object.assign(drag.pose, clampPose(moved, page));
        } else {
          Object.assign(drag.pose, resizePose(drag.pose, drag.handle, point, page));
        }
        paint(page);
      });

      const end = (e) => {
        if (!drag) return;
        page.container.releasePointerCapture?.(e.pointerId);
        const was = drag;
        drag = null;
        live = null;
        if (was.mode !== 'ink') { paint(page); return; }

        /* Le tracé fait à main levée devient une pose comme les autres :
           déplaçable, redimensionnable, supprimable. Son cadre est celui du
           geste, donc ses proportions sont celles du geste. */
        try {
          if (page.poses.length >= LIMITS.poses) throw new SignError('tooManyPoses', { n: LIMITS.poses });
          const sketch = normalizeSketch(was.strokes, s.pen);
          const bounds = sketchBounds(was.strokes, s.pen);
          const pose = clampPose({
            id: newId(), signatureId: '', name: t('signpdf.inkName'),
            color: s.ink, ...sketch, x: bounds.x, y: bounds.y, w: bounds.w,
          }, page);
          page.poses.push(pose);
          selection = { page: page.index, id: pose.id };
        } catch (err) {
          toast(errorText(err), 'danger');
        }
        paintAll();
        syncHint();
      };
      page.container.addEventListener('pointerup', end);
      page.container.addEventListener('pointercancel', end);

      page.container.addEventListener('keydown', (e) => {
        const pose = selection?.page === page.index
          ? page.poses.find((p) => p.id === selection.id) : null;
        if (!pose) return;
        const step = e.shiftKey ? 10 : 1;
        const moves = {
          ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step],
        };
        if (moves[e.key]) {
          e.preventDefault();
          const [dx, dy] = moves[e.key];
          Object.assign(pose, clampPose({ ...pose, x: pose.x + dx, y: pose.y + dy }, page));
          paint(page);
          return;
        }
        if (e.key === 'Delete' || e.key === 'Backspace') {
          e.preventDefault();
          removePose(page, pose.id);
        }
      });
    }

    /** Le cadre d'un geste, dans les points de la page, épaisseur comprise. */
    function sketchBounds(strokes, pen) {
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (const stroke of strokes) {
        for (const p of stroke) {
          if (p.x < minX) minX = p.x;
          if (p.x > maxX) maxX = p.x;
          if (p.y < minY) minY = p.y;
          if (p.y > maxY) maxY = p.y;
        }
      }
      const pad = pen / 2;
      return { x: minX - pad, y: minY - pad, w: (maxX - minX) + pen };
    }

    function removePose(page, id) {
      page.poses = page.poses.filter((p) => p.id !== id);
      if (selection?.id === id) selection = null;
      paint(page);
      syncHint();
    }

    function clearPoses() {
      for (const page of pages) page.poses = [];
      selection = null;
      paintAll();
      syncHint();
    }

    /** Redessine la couche SVG d'une page : les poses, et le cadre de celle qui
        est choisie. */
    function paint(page) {
      const nodes = [];
      for (const pose of page.poses) {
        const group = svgEl('g', {});
        for (const cmds of poseCommands(pose)) {
          group.appendChild(svgEl('path', {
            d: svgPathData(cmds, 2), fill: 'none', stroke: pose.color,
            'stroke-width': poseLineWidth(pose),
            'stroke-linecap': 'round', 'stroke-linejoin': 'round',
          }));
        }
        nodes.push(group);

        if (selection?.page === page.index && selection.id === pose.id) {
          const rect = poseRect(pose);
          const unit = page.width / Math.max(1, page.container.clientWidth);
          nodes.push(svgEl('rect', {
            class: 'spdf-frame', x: rect.x, y: rect.y, width: rect.w, height: rect.h,
            'stroke-width': 1.2 * unit,
          }));
          for (const [hx, hy] of [
            [rect.x, rect.y], [rect.x + rect.w, rect.y],
            [rect.x + rect.w, rect.y + rect.h], [rect.x, rect.y + rect.h],
          ]) {
            const size = 9 * unit;
            nodes.push(svgEl('rect', {
              class: 'spdf-handle', x: hx - size / 2, y: hy - size / 2,
              width: size, height: size, 'stroke-width': 1.2 * unit,
            }));
          }
        }
      }
      page.overlay.replaceChildren(...nodes);
      page.container.classList.toggle('inking', s.mode === 'ink');
    }

    const paintAll = () => { for (const page of pages) paint(page); };

    function totalPoses() {
      return pages.reduce((n, page) => n + page.poses.length, 0);
    }

    function syncHint() {
      if (!pages.length) { hint.textContent = ''; return; }
      const sig = selectedSignature();
      if (s.mode === 'ink') hint.textContent = t('signpdf.hintInk');
      else if (!sig) hint.textContent = t('signpdf.hintNoSignature');
      else hint.textContent = t('signpdf.hintPlace', { name: sig.name });
      const n = totalPoses();
      exportBtn.disabled = n === 0;
      clearBtn.disabled = n === 0;
    }

    /* ------------------------------- l'export ------------------------------- */

    async function doExport() {
      if (busy || !source) return;
      const n = totalPoses();
      if (!n) { toast(t('signpdf.err.nothingToSign'), 'danger'); return; }
      busy = true;
      exportBtn.disabled = true;
      say(t('signpdf.writing'));
      try {
        let lib;
        try {
          lib = await import(PDFLIB);
        } catch {
          throw new SignError('engineMissing');
        }
        const { PDFDocument, PDFOperator, PDFOperatorNames } = lib;
        const names = OPERATOR_NAMES(PDFOperatorNames);

        const out = await PDFDocument.load(source, { updateMetadata: false });
        const written = out.getPages();

        for (const page of pages) {
          if (!page.poses.length) continue;
          const target = written[page.index - 1];
          if (!target) throw new SignError('pageMismatch');

          /* Les deux bibliothèques lisent le même document, mais pas au même
             moment ni par le même chemin. Si elles ne s'accordent pas sur la
             boîte affichée, la signature n'irait pas là où elle a été posée :
             mieux vaut refuser que de signer de travers. */
          const media = target.getMediaBox();
          const crop = target.getCropBox();
          const box = pageBox(
            [media.x, media.y, media.x + media.width, media.y + media.height],
            [crop.x, crop.y, crop.x + crop.width, crop.y + crop.height],
          );
          const rotate = target.getRotation().angle;
          const v = viewport({ box, rotate, scale: 1 });
          if (Math.abs(v.width - page.width) > 1 || Math.abs(v.height - page.height) > 1) {
            throw new SignError('pageMismatch');
          }

          for (const pose of page.poses) {
            const ops = poseOperators(pose, v.transform);
            if (!ops.length) continue;
            target.pushOperators(...ops.map(([op, ...args]) => {
              const name = names[op];
              if (!name) throw new SignError('badOperator');
              return PDFOperator.of(name, args.map(String));
            }));
          }
        }

        const bytes = await out.save({ useObjectStreams: false });
        download(signedName(file?.name), bytes, 'application/pdf');
        say(tn('signpdf.written', n), 'ok');
      } catch (err) {
        say(errorText(err), 'danger');
      } finally {
        busy = false;
        exportBtn.disabled = totalPoses() === 0;
      }
    }

    /* ------------------------------ le dépôt ------------------------------ */

    const stop = (e) => { e.preventDefault(); e.stopPropagation(); };
    for (const target of [drop, wb.stage]) {
      target.addEventListener('dragover', (e) => { stop(e); drop.classList.add('over'); });
      target.addEventListener('dragleave', () => drop.classList.remove('over'));
      target.addEventListener('drop', (e) => {
        stop(e);
        drop.classList.remove('over');
        const dropped = [...(e.dataTransfer?.files || [])][0];
        if (dropped) load(dropped);
      });
    }

    /* Une fenêtre redimensionnée change la finesse du rendu, pas la géométrie :
       les poses sont dans les points de la page, elles ne bougent pas. */
    let resizeTimer = 0;
    const onResize = () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        for (const page of pages) if (page.scale) renderPage(page);
        paintAll();
      }, 200);
    };
    window.addEventListener('resize', onResize);
    wb.onFit(onResize);

    root.addEventListener('sak:unmount', () => {
      window.removeEventListener('resize', onResize);
      clearTimeout(resizeTimer);
      releaseDocument();
    });

    /* Le pavé de dessin est construit une fois : le reconstruire à chaque
       renommage jetterait le brouillon en cours. */
    setHost.append(
      wbGroup(t('signpdf.setTitle'), listHost, h('p.wb-note', { text: t('signpdf.setKept') })),
      padCard(),
    );

    renderSet();
    syncHint();
  },
};
