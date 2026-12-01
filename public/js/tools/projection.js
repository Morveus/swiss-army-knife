/* Calculatrice de vidéoprojection : dimensionner une installation.

   Trois modes sur les mêmes entrées — recul vers image, image vers recul,
   recul et image vers rapport de projection — et, dans tous les cas, ce qui
   décide vraiment de l'installation : où tombent le bord haut et le bord bas
   de l'image, si la trame se verra depuis le canapé, et si la toile sera assez
   lumineuse.

   Toute la géométrie est dans `lib/projection.js` ; il ne reste ici que la
   mise en mots, le schéma et la persistance. Aucun champ n'est vide au
   premier chargement : chaque valeur arrive avec une moyenne plausible.

   Le schéma en coupe est construit en SVG par le code : aucune image, aucune
   ressource externe, et c'est lui qui rend une erreur de saisie évidente. */

import { h, field, copy, segmented } from '../ui.js';
import { store } from '../store.js';
import { t, locale } from '../i18n.js';
import { workbench, wbGroup } from '../workbench.js';
import {
  ASPECTS, RESOLUTIONS, DEFAULTS, MODES, CM_PER_INCH,
  compute, roundTo,
} from '../lib/projection.js';

const SVG = 'http://www.w3.org/2000/svg';

/** Les champs de saisie libre, tous bornés à la relecture du stockage. */
const TEXT_FIELDS = ['distanceM', 'diagonalIn', 'throwMin', 'throwMax', 'customW', 'customH', 'shiftPct', 'lensHeightCm', 'lumens', 'gain'];

/** Un nombre mis en mots : deux décimales au plus, séparateurs de la langue. */
const fmt = (value, max = 2) => Number(value).toLocaleString(locale(), { maximumFractionDigits: max });

/** Une longueur, toujours dans les trois unités : « 2,67 m · 267 cm · 105″ ». */
const fmtLength = (cm) => {
  const n = Number(cm);
  if (!Number.isFinite(n)) return '-';
  return `${fmt(n / 100, 2)} m · ${fmt(n, 1)} cm · ${fmt(n / CM_PER_INCH, 1)}″`;
};

/** Une plage de longueurs, réduite à une valeur unique quand elle en est une. */
const fmtLengthRange = (a, b) => (Math.abs(a - b) < 1e-9
  ? fmtLength(a)
  : `${fmtLength(a)}  →  ${fmtLength(b)}`);

export default {
  id: 'projection',
  mount(root) {
    const { s } = store('tool.projection', { ...DEFAULTS });

    // Ce qui sort du stockage peut avoir été trafiqué : chaque champ libre est
    // ramené à une chaîne bornée, et chaque liste à un identifiant connu.
    for (const key of TEXT_FIELDS) {
      s[key] = typeof s[key] === 'string' ? s[key].slice(0, 24) : String(DEFAULTS[key]);
    }
    if (!MODES.includes(s.mode)) s.mode = DEFAULTS.mode;
    if (s.aspect !== 'custom' && !ASPECTS.some((a) => a.id === s.aspect)) s.aspect = DEFAULTS.aspect;
    if (!RESOLUTIONS.some((r) => r.id === s.resolution)) s.resolution = DEFAULTS.resolution;

    const textInput = (key, placeholder, { signed = false } = {}) => {
      const el = h('input', {
        type: 'text', inputmode: signed ? 'text' : 'decimal', spellcheck: 'false',
        autocomplete: 'off', maxlength: '24', placeholder, value: s[key],
      });
      el.style.fontVariantNumeric = 'tabular-nums';
      el.addEventListener('input', () => { s[key] = el.value; render(); });
      return el;
    };

    /* ------------------------------- Saisies ------------------------------- */
    const distanceInput = textInput('distanceM', DEFAULTS.distanceM);
    const diagonalInput = textInput('diagonalIn', DEFAULTS.diagonalIn);
    const throwMinInput = textInput('throwMin', DEFAULTS.throwMin);
    const throwMaxInput = textInput('throwMax', DEFAULTS.throwMax);
    const customWInput = textInput('customW', DEFAULTS.customW);
    const customHInput = textInput('customH', DEFAULTS.customH);
    const shiftInput = textInput('shiftPct', DEFAULTS.shiftPct, { signed: true });
    const lensInput = textInput('lensHeightCm', DEFAULTS.lensHeightCm);
    const lumensInput = textInput('lumens', DEFAULTS.lumens);
    const gainInput = textInput('gain', DEFAULTS.gain);

    const aspectSelect = h('select', {},
      ...ASPECTS.map((a) => h('option', {
        value: a.id, selected: a.id === s.aspect, text: t(`proj.aspect.${a.id}`),
      })),
      h('option', { value: 'custom', selected: s.aspect === 'custom', text: t('proj.aspect.custom') }));
    aspectSelect.addEventListener('change', () => { s.aspect = aspectSelect.value; render(); });

    const resolutionSelect = h('select', {},
      ...RESOLUTIONS.map((r) => h('option', {
        value: r.id, selected: r.id === s.resolution, text: t(`proj.resolution.${r.id}`),
      })));
    resolutionSelect.addEventListener('change', () => { s.resolution = resolutionSelect.value; render(); });

    const customRow = h('div.row', { style: { gap: 'var(--sp-2)', alignItems: 'flex-end' } },
      h('div', { style: { flex: '1', minWidth: '90px' } }, field(t('proj.customW'), customWInput)),
      h('div', { style: { flex: '1', minWidth: '90px' } }, field(t('proj.customH'), customHInput)));

    const distanceField = h('div', { style: { flex: '1', minWidth: '150px' } },
      field(t('proj.distance'), distanceInput, t('proj.distanceHint')));
    const diagonalField = h('div', { style: { flex: '1', minWidth: '150px' } },
      field(t('proj.diagonal'), diagonalInput, t('proj.diagonalHint')));

    const modeRow = segmented(
      MODES.map((id) => ({ value: id, label: t(`proj.mode.${id}`) })),
      s.mode,
      (value) => { s.mode = value; render(); },
    );

    /* ------------------------------ Résultats ------------------------------ */
    /** Une ligne de résultat : intitulé, valeur, et la formule employée. */
    const resultRow = () => {
      const label = h('div', { style: { fontSize: '12.5px', color: 'var(--fg-muted)', fontWeight: '600' } });
      const value = h('div', { style: { fontSize: '16px', fontWeight: '650', fontVariantNumeric: 'tabular-nums' } });
      const formula = h('div', { style: { fontSize: '12px', color: 'var(--fg-dim)' } });
      const node = h('div.stack.tight', { style: { gap: '2px' } }, label, value, formula);
      node.set = (l, v, f) => {
        label.textContent = l;
        value.textContent = v;
        formula.textContent = f || '';
        return node;
      };
      return node;
    };

    const mainTitle = h('h3', { style: { margin: '0', fontSize: '15px' } });
    const rows = {
      a: resultRow(), b: resultRow(), c: resultRow(),
      nearest: resultRow(),
      edges: resultRow(), center: resultRow(),
      density: resultRow(), acuity: resultRow(),
      light: resultRow(),
    };
    const notes = h('div.row', { style: { flexWrap: 'wrap', gap: 'var(--sp-2)' } });
    const errorLine = h('p', { style: { margin: '0', fontSize: '13px', color: 'var(--danger, var(--fg))' } });

    let summary = '';
    const summaryCopy = h('button.btn.sm.ghost.icon', {
      type: 'button', icon: 'copy', title: t('ui.copy'), onclick: () => copy(summary),
    });

    /* -------------------------------- Schéma ------------------------------- */
    const diagram = document.createElementNS(SVG, 'svg');
    diagram.setAttribute('role', 'img');
    diagram.setAttribute('viewBox', '0 0 640 300');
    diagram.setAttribute('preserveAspectRatio', 'xMidYMid meet');
    diagram.style.width = '100%';
    diagram.style.maxWidth = '640px';
    diagram.style.height = 'auto';
    diagram.style.display = 'block';

    const svgEl = (name, attrs, text) => {
      const node = document.createElementNS(SVG, name);
      for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
      if (text !== undefined) node.textContent = String(text);
      return node;
    };

    /**
     * Le schéma en coupe : le mur à gauche, le projecteur à droite, le sol,
     * le faisceau, et la position des deux bords de l'image.
     * Rien n'est saisi ici : toutes les valeurs viennent déjà bornées de
     * `compute`, et chaque texte passe par `textContent`.
     */
    const drawDiagram = (r) => {
      while (diagram.firstChild) diagram.removeChild(diagram.firstChild);
      if (!r || r.status !== 'ok' || !r.geometry) return;

      const W = 640; const H = 300;
      const padL = 70; const padR = 34; const padT = 22; const padB = 42;
      const distance = Math.max(r.distance.max, 1);
      const heights = [r.geometry.top, r.geometry.bottom, r.lensHeight, 0];
      const maxY = Math.max(...heights, 1) * 1.12;
      const minY = Math.min(...heights, 0);
      const spanY = Math.max(maxY - minY, 1);

      const sx = (cm) => padL + (cm / distance) * (W - padL - padR);
      const sy = (cm) => H - padB - ((cm - minY) / spanY) * (H - padT - padB);

      const floorY = sy(0);
      const wallX = sx(0);
      const lensX = sx(distance);
      const lensY = sy(r.lensHeight);
      const topY = sy(r.geometry.top);
      const bottomY = sy(r.geometry.bottom);

      // Le sol, puis le mur : les deux repères qui rendent une saisie fausse
      // immédiatement visible (une image qui passe sous le sol, par exemple).
      diagram.appendChild(svgEl('line', {
        x1: padL - 44, y1: floorY, x2: W - 8, y2: floorY,
        stroke: 'var(--fg-dim)', 'stroke-width': 1.5,
      }));
      diagram.appendChild(svgEl('text', {
        x: padL - 46, y: floorY + 14, 'text-anchor': 'end', fill: 'var(--fg-dim)', 'font-size': 11,
      }, t('proj.diagram.floor')));

      diagram.appendChild(svgEl('line', {
        x1: wallX, y1: padT - 6, x2: wallX, y2: floorY,
        stroke: 'var(--border)', 'stroke-width': 2,
      }));

      // Le faisceau, du centre de l'objectif vers les deux bords de l'image.
      const beam = svgEl('polygon', {
        points: `${lensX},${lensY} ${wallX},${topY} ${wallX},${bottomY}`,
        fill: 'var(--accent-soft)', stroke: 'var(--accent)',
        'stroke-width': 1, 'stroke-dasharray': '4 3',
      });
      diagram.appendChild(beam);

      // L'image elle-même, sur le mur.
      diagram.appendChild(svgEl('line', {
        x1: wallX, y1: topY, x2: wallX, y2: bottomY,
        stroke: 'var(--accent)', 'stroke-width': 5, 'stroke-linecap': 'round',
      }));

      // Le projecteur, ramené à un rectangle : c'est un schéma, pas un dessin.
      diagram.appendChild(svgEl('rect', {
        x: lensX - 26, y: lensY - 9, width: 30, height: 18, rx: 3,
        fill: 'var(--surface-3)', stroke: 'var(--fg-muted)', 'stroke-width': 1.5,
      }));

      // Le pied du projecteur, quand il est posé en hauteur.
      if (r.lensHeight > 0) {
        diagram.appendChild(svgEl('line', {
          x1: lensX - 11, y1: lensY + 9, x2: lensX - 11, y2: floorY,
          stroke: 'var(--fg-dim)', 'stroke-width': 1, 'stroke-dasharray': '3 3',
        }));
      }

      // L'axe de l'objectif : c'est par rapport à lui que se lit le décalage.
      diagram.appendChild(svgEl('line', {
        x1: wallX, y1: lensY, x2: lensX - 26, y2: lensY,
        stroke: 'var(--fg-dim)', 'stroke-width': 1, 'stroke-dasharray': '2 4',
      }));

      const label = (x, y, text, anchor = 'start') => diagram.appendChild(svgEl('text', {
        x, y, 'text-anchor': anchor, fill: 'var(--fg-muted)', 'font-size': 11,
      }, text));

      label(wallX - 6, topY - 6, t('proj.diagram.top', { n: `${fmt(r.geometry.top, 0)} cm` }), 'end');
      label(wallX - 6, bottomY + 14, t('proj.diagram.bottom', { n: `${fmt(r.geometry.bottom, 0)} cm` }), 'end');
      label(wallX + 8, lensY - 6, t('proj.diagram.lens', { n: `${fmt(r.lensHeight, 0)} cm` }));

      // La cote de recul, au ras du sol.
      const dimY = floorY + 22;
      diagram.appendChild(svgEl('line', {
        x1: wallX, y1: dimY, x2: lensX - 11, y2: dimY,
        stroke: 'var(--fg-muted)', 'stroke-width': 1,
      }));
      const tick = (x) => diagram.appendChild(svgEl('line', {
        x1: x, y1: dimY - 4, x2: x, y2: dimY + 4, stroke: 'var(--fg-muted)', 'stroke-width': 1,
      }));
      tick(wallX); tick(lensX - 11);
      const dimText = r.distance.single || Math.abs(r.distance.max - r.distance.min) < 1e-9
        ? `${fmt(r.distance.max / 100, 2)} m`
        : `${fmt(r.distance.min / 100, 2)} – ${fmt(r.distance.max / 100, 2)} m`;
      diagram.appendChild(svgEl('text', {
        x: (wallX + lensX) / 2, y: dimY - 8, 'text-anchor': 'middle',
        fill: 'var(--fg-muted)', 'font-size': 11,
      }, dimText));

      // La hauteur d'image, en cote verticale contre le mur.
      diagram.appendChild(svgEl('text', {
        x: wallX + 10, y: (topY + bottomY) / 2, fill: 'var(--accent)', 'font-size': 11,
      }, t('proj.diagram.image', { n: `${fmt(r.image.h, 0)} cm` })));

      diagram.setAttribute('aria-label', t('proj.diagram.alt', {
        d: fmt(r.distance.max / 100, 2),
        w: fmt(r.image.w, 0),
        h: fmt(r.image.h, 0),
        b: fmt(r.geometry.bottom, 0),
        tp: fmt(r.geometry.top, 0),
      }));
    };

    /* -------------------------------- Rendu -------------------------------- */
    const render = () => {
      customRow.style.display = s.aspect === 'custom' ? '' : 'none';
      distanceField.style.display = s.mode === 'diagonal' ? 'none' : '';
      diagonalField.style.display = s.mode === 'distance' ? 'none' : '';

      const r = compute({
        mode: s.mode,
        distanceM: s.distanceM,
        diagonalIn: s.diagonalIn,
        throwMin: s.throwMin,
        throwMax: s.throwMax,
        aspect: s.aspect,
        customW: s.customW,
        customH: s.customH,
        shiftPct: s.shiftPct,
        lensHeightCm: s.lensHeightCm,
        resolution: s.resolution,
        lumens: s.lumens,
        gain: s.gain,
      });

      notes.replaceChildren();
      mainTitle.textContent = t(`proj.result.${s.mode}`);

      if (r.status !== 'ok') {
        errorLine.textContent = t(`proj.invalid.${r.reason}`);
        for (const row of Object.values(rows)) row.set('', '-', '');
        summary = '';
        drawDiagram(null);
        return;
      }
      errorLine.textContent = '';

      if (s.mode === 'distance') {
        const small = r.imageSmall; const large = r.imageLarge;
        rows.a.set(t('proj.out.width'), fmtLengthRange(small.w, large.w), t('proj.formula.width'));
        rows.b.set(t('proj.out.height'), fmtLengthRange(small.h, large.h), t('proj.formula.height'));
        rows.c.set(t('proj.out.diagonal'), fmtLengthRange(small.diag, large.diag), t('proj.formula.diagonal'));
      } else if (s.mode === 'diagonal') {
        rows.a.set(t('proj.out.distanceMin'), fmtLength(r.distance.min), t('proj.formula.distance'));
        rows.b.set(t('proj.out.distanceMax'), fmtLength(r.distance.max), t('proj.formula.distance'));
        rows.c.set(t('proj.out.imageSize'), `${fmtLength(r.image.w)} × ${fmt(r.image.h, 1)} cm`, t('proj.formula.height'));
      } else {
        rows.a.set(t('proj.out.ratio'), `${fmt(r.ratio.min, 3)}:1`, t('proj.formula.ratio'));
        rows.b.set(t('proj.out.imageWidth'), fmtLength(r.image.w), t('proj.formula.widthFromDiagonal'));
        rows.c.set(t('proj.out.imageHeight'), fmtLength(r.image.h), t('proj.formula.height'));
        if (r.reachable === true) notes.appendChild(h('span.chip.accent', { text: t('proj.reachable') }));
        if (r.reachable === false) notes.appendChild(h('span.chip.warn', { text: t('proj.unreachable') }));
      }

      if (r.nearest) {
        rows.nearest.set(t('proj.out.nearest'),
          t('proj.nearestValue', { n: fmt(r.nearest.inches, 0), d: fmt(Math.abs(r.nearest.delta), 1) }),
          t('proj.formula.nearest'));
      } else {
        rows.nearest.set(t('proj.out.nearest'), '-', '');
      }

      const g = r.geometry;
      rows.edges.set(t('proj.out.edges'),
        `${t('proj.bottom')} ${fmt(g.bottom, 1)} cm · ${t('proj.top')} ${fmt(g.top, 1)} cm`,
        t('proj.formula.edges'));
      rows.center.set(t('proj.out.center'),
        `${fmtLength(g.center)} (${t('proj.offset', { n: fmt(g.offset, 1) })})`,
        t('proj.formula.center'));
      if (g.belowFloor) notes.appendChild(h('span.chip.warn', { text: t('proj.belowFloor') }));

      const d = r.density;
      if (d) {
        rows.density.set(t('proj.out.density'),
          t('proj.densityValue', { ppi: fmt(d.ppi, 1), pitch: fmt(d.pitchMm, 2) }),
          t('proj.formula.density'));
        rows.acuity.set(t('proj.out.acuity'), fmtLength(d.minDistanceCm), t('proj.formula.acuity'));
      } else {
        rows.density.set(t('proj.out.density'), '-', '');
        rows.acuity.set(t('proj.out.acuity'), '-', '');
      }

      const l = r.light;
      if (l) {
        rows.light.set(t('proj.out.luminance'),
          t('proj.luminanceValue', { nits: fmt(l.nits, 0), fl: fmt(l.footLamberts, 1) }),
          t('proj.formula.luminance'));
        notes.appendChild(h('span.chip', { text: t(`proj.light.${l.level}`) }));
      } else {
        rows.light.set(t('proj.out.luminance'), '-', t('proj.formula.luminance'));
      }

      if (r.range && r.range.swapped) notes.appendChild(h('span.chip', { text: t('proj.zoomSwapped') }));
      if (r.bounded) notes.appendChild(h('span.chip', { text: t('proj.referenceLargest') }));

      summary = t('proj.summary', {
        d: fmtLength(r.distance.max),
        w: fmt(r.image.w, 1),
        h: fmt(r.image.h, 1),
        diag: fmt(r.image.diag / CM_PER_INCH, 1),
        r: fmt(r.ratio.min, 3),
        b: fmt(g.bottom, 1),
        tp: fmt(g.top, 1),
      });

      drawDiagram(r);
    };

    /* ------------------------------- Montage ------------------------------- */
    const wb = workbench({
      id: 'projection',
      sections: [
        {
          id: 'input', label: t('wb.sec.input'), icon: 'ruler',
          body: [
            modeRow, distanceField, diagonalField,
            wbGroup(null,
              h('div.grid2', {}, field(t('proj.throwMin'), throwMinInput), field(t('proj.throwMax'), throwMaxInput)),
              field(t('proj.aspect'), aspectSelect),
              customRow),
          ],
        },
        {
          id: 'options', label: t('wb.sec.options'), icon: 'settings',
          body: [
            wbGroup(t('proj.section.geometry'),
              field(t('proj.shift'), shiftInput, t('proj.shiftHint')),
              field(t('proj.lensHeight'), lensInput)),
            wbGroup(t('proj.section.quality'),
              field(t('proj.resolution'), resolutionSelect),
              field(t('proj.lumens'), lumensInput),
              field(t('proj.gain'), gainInput, t('proj.gainHint'))),
          ],
        },
        {
          id: 'help', label: t('wb.sec.help'), icon: 'book',
          body: [h('p', { text: t('proj.frontalOnly') }), h('p', { text: t('proj.hint') })],
        },
      ],
      stage: h('div.stack', {},
        h('section.card', {}, h('div.card-body.stack', {},
          h('div.row', { style: { justifyContent: 'space-between', alignItems: 'center' } },
            mainTitle, summaryCopy),
          errorLine,
          h('div.row', { style: { gap: 'var(--sp-4)', flexWrap: 'wrap' } }, rows.a, rows.b, rows.c),
          rows.nearest,
          notes,
        )),

        h('section.card', {}, h('div.card-body.stack', {},
          h('h3', { text: t('proj.section.diagram'), style: { margin: '0', fontSize: '15px' } }),
          diagram,
        )),

        h('section.card', {}, h('div.card-body.stack', {},
          h('h3', { text: t('proj.section.geometry'), style: { margin: '0', fontSize: '15px' } }),
          h('div.row', { style: { gap: 'var(--sp-4)', flexWrap: 'wrap' } }, rows.edges, rows.center),
        )),

        h('section.card', {}, h('div.card-body.stack', {},
          h('h3', { text: t('proj.section.quality'), style: { margin: '0', fontSize: '15px' } }),
          h('div.row', { style: { gap: 'var(--sp-4)', flexWrap: 'wrap' } }, rows.density, rows.acuity, rows.light),
        ))),
      stageScroll: 'scroll',
    });
    root.append(wb.el);

    render();
  },
};

export { fmt, fmtLength, fmtLengthRange };
