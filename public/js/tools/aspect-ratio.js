/* Ratio d'aspect et dimensions : la règle de trois qu'on refait à la main
   tous les jours.

   Trois cartes, trois questions. Quel rapport font ces deux dimensions ;
   quelle est la quatrième valeur quand trois sont connues ; que faut-il
   rogner ou ajouter pour passer d'un rapport à un autre. Toute l'arithmétique
   est dans `lib/aspect.js` ; il ne reste ici que la mise en mots, l'aperçu et
   la persistance.

   L'aperçu est fait de rectangles imbriqués, dimensionnés en pourcentage :
   pas de canvas, pas d'image, rien à télécharger. */

import { h, field, copy } from '../ui.js';
import { store } from '../store.js';
import { t, locale } from '../i18n.js';
import { workbench, wbGroup } from '../workbench.js';
import {
  PRESETS, presetById, parseDimension, describeRatio, solveFourth,
  convertRatio, formatRatio, roundTo,
} from '../lib/aspect.js';

const FIELDS = ['w1', 'h1', 'w2', 'h2'];

/** Un nombre mis en mots : entier quand il l'est, deux décimales sinon. */
const fmt = (value, max = 2) => Number(value).toLocaleString(locale(), { maximumFractionDigits: max });

/** Un pourcentage lisible : « 55 % », « 0,4 % ». */
const pct = (fraction) => {
  const v = Number(fraction) * 100;
  return `${v.toLocaleString(locale(), { maximumFractionDigits: Math.abs(v) < 10 ? 1 : 0 })} %`;
};

/** Le rectangle d'aperçu, mis à l'échelle d'une boîte de 300 × 170. */
function boxSize(w, h, maxW = 300, maxH = 170) {
  const ratio = w / h;
  let width = maxW;
  let height = maxW / ratio;
  if (height > maxH) { height = maxH; width = maxH * ratio; }
  return { width: Math.max(8, width), height: Math.max(8, height) };
}

export default {
  id: 'aspect-ratio',
  mount(root) {
    const { s } = store('tool.aspect-ratio', {
      width: '1920',
      height: '1080',
      w1: '1920',
      h1: '1080',
      w2: '1280',
      h2: '',
      targetPreset: '4-5',
      targetW: '4',
      targetH: '5',
    });

    // Ce qui sort du stockage peut avoir été trafiqué : chaque valeur est
    // ramenée à une chaîne bornée, et le préréglage à un identifiant connu.
    for (const key of ['width', 'height', 'w1', 'h1', 'w2', 'h2', 'targetW', 'targetH']) {
      s[key] = typeof s[key] === 'string' ? s[key].slice(0, 24) : '';
    }
    if (s.targetPreset !== 'custom' && !presetById(s.targetPreset)) s.targetPreset = '4-5';

    const textInput = (key, placeholder) => {
      const el = h('input', {
        type: 'text', inputmode: 'decimal', spellcheck: 'false', autocomplete: 'off',
        maxlength: '24', placeholder, value: s[key],
      });
      el.style.fontVariantNumeric = 'tabular-nums';
      el.addEventListener('input', () => { s[key] = el.value; render(); });
      return el;
    };

    /* --------------------------- Carte « ratio » --------------------------- */
    const widthInput = textInput('width', '1920');
    const heightInput = textInput('height', '1080');

    const swap = () => {
      const w = s.width;
      s.width = s.height; s.height = w;
      widthInput.value = s.width; heightInput.value = s.height;
      render();
    };

    const bigRatio = h('div', {
      style: {
        fontSize: 'clamp(34px, 9vw, 72px)', fontWeight: '750', letterSpacing: '-.04em',
        lineHeight: '1.04', fontVariantNumeric: 'tabular-nums',
      },
    });
    const decimalLine = h('div', { style: { fontSize: '17px', color: 'var(--fg)', fontWeight: '600' } });
    const ratioChips = h('div.row');
    const ratioCopy = h('button.btn.sm.ghost.icon', {
      type: 'button', icon: 'copy', title: t('ui.copy'), onclick: () => copy(ratioSummary),
    });
    let ratioSummary = '';

    const previewBox = h('div', {
      role: 'presentation',
      style: {
        background: 'var(--accent-soft)', border: '2px solid var(--accent)',
        borderRadius: 'var(--r-sm)', width: '0px', height: '0px', transition: 'width 180ms, height 180ms',
      },
    });
    const previewLabel = h('div', { style: { fontSize: '12px', color: 'var(--fg-dim)', fontWeight: '600' } });
    const preview = h('div', {
      style: {
        display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
        gap: 'var(--sp-2)', minHeight: '190px', minWidth: 'min(320px, 100%)',
      },
    }, previewBox, previewLabel);

    const presetRow = h('div.row', { style: { flexWrap: 'wrap', gap: 'var(--sp-2)' } });
    for (const p of PRESETS) {
      presetRow.appendChild(h('button.btn.sm', {
        type: 'button', title: t(`aspect.preset.${p.id}`),
        onclick: () => {
          // Un préréglage applique le rapport en gardant la hauteur en place
          // quand elle est lisible : on cherche des dimensions, pas un dessin.
          const base = parseDimension(s.height) ?? 1080;
          s.height = String(roundTo(base, 2));
          s.width = String(roundTo((base * p.w) / p.h, 2));
          widthInput.value = s.width; heightInput.value = s.height;
          render();
        },
      }, p.label));
    }

    /* ----------------------- Carte « règle de trois » ---------------------- */
    const solveInputs = {};
    for (const key of FIELDS) solveInputs[key] = textInput(key, t('aspect.blank'));
    const solveLine = h('div', { style: { fontSize: '15px', fontWeight: '600' } });
    // L'intitulé du bouton change à chaque rendu ; l'icône, elle, reste en
    // place, d'où un nœud de texte à part plutôt qu'un `replaceChildren`.
    const solveApplyLabel = h('span');
    const solveApply = h('button.btn.sm', { type: 'button', icon: 'check', onclick: () => applySolved() }, solveApplyLabel);
    let solved = null;

    const applySolved = () => {
      if (!solved || !FIELDS.includes(solved.key)) return;
      s[solved.key] = String(roundTo(solved.value, 2));
      solveInputs[solved.key].value = s[solved.key];
      render();
    };

    /* ------------------- Carte « passer d'un ratio à l'autre » ------------- */
    const targetSelect = h('select', {},
      ...PRESETS.map((p) => h('option', {
        value: p.id, selected: p.id === s.targetPreset, text: t(`aspect.preset.${p.id}`),
      })),
      h('option', { value: 'custom', selected: s.targetPreset === 'custom', text: t('aspect.custom') }));
    targetSelect.addEventListener('change', () => { s.targetPreset = targetSelect.value; render(); });

    const targetWInput = textInput('targetW', '4');
    const targetHInput = textInput('targetH', '5');
    const customRow = h('div.row', { style: { gap: 'var(--sp-2)', alignItems: 'flex-end' } },
      h('div', { style: { flex: '1', minWidth: '90px' } }, field(t('aspect.targetW'), targetWInput)),
      h('div', { style: { flex: '1', minWidth: '90px' } }, field(t('aspect.targetH'), targetHInput)));

    const cropLine = h('div', { style: { fontSize: '15px', fontWeight: '650', fontVariantNumeric: 'tabular-nums' } });
    const cropNote = h('div', { style: { fontSize: '13px', color: 'var(--fg-muted)' } });
    const padLine = h('div', { style: { fontSize: '15px', fontWeight: '650', fontVariantNumeric: 'tabular-nums' } });
    const padNote = h('div', { style: { fontSize: '13px', color: 'var(--fg-muted)' } });
    const barsNote = h('div', { style: { fontSize: '13px', color: 'var(--fg-dim)' } });
    const convertCopy = h('button.btn.sm.ghost.icon', {
      type: 'button', icon: 'copy', title: t('ui.copy'), onclick: () => copy(convertSummary),
    });
    let convertSummary = '';

    // Trois rectangles concentriques : le remplissage, la source, le recadrage.
    const cropRect = h('div', {
      style: {
        position: 'absolute', border: '2px dashed var(--accent)', borderRadius: '2px',
        background: 'var(--accent-soft)', boxSizing: 'border-box',
      },
    });
    const srcRect = h('div', {
      style: {
        position: 'absolute', border: '2px solid var(--fg-muted)', borderRadius: '2px',
        boxSizing: 'border-box',
      },
    }, cropRect);
    const padRect = h('div', {
      style: {
        position: 'relative', border: '2px dotted var(--border)', borderRadius: 'var(--r-sm)',
        background: 'var(--surface-3)', boxSizing: 'border-box',
      },
    }, srcRect);
    const convertPreview = h('div', {
      role: 'presentation',
      style: {
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        minHeight: '200px', minWidth: 'min(320px, 100%)',
      },
    }, padRect);

    /* -------------------------------- Rendu -------------------------------- */
    const render = () => {
      renderRatio();
      renderSolve();
      renderConvert();
    };

    const renderRatio = () => {
      const d = describeRatio(s.width, s.height);
      ratioChips.replaceChildren();
      if (d.status !== 'ok') {
        bigRatio.textContent = '-';
        decimalLine.textContent = t('aspect.needDimensions');
        previewBox.style.width = '0px';
        previewBox.style.height = '0px';
        previewLabel.textContent = '';
        ratioSummary = '';
        return;
      }

      bigRatio.textContent = formatRatio(d.simple);
      decimalLine.textContent = t('aspect.decimal', { n: fmt(d.decimal, 4) });

      if (d.simple.approximate) {
        ratioChips.appendChild(h('span.chip.warn', { text: t('aspect.approx', { r: formatRatio(d.exact) }) }));
      }
      if (d.preset) ratioChips.appendChild(h('span.chip.accent', { text: t(`aspect.preset.${d.preset.id}`) }));
      ratioChips.appendChild(h('span.chip', { text: t(`aspect.orientation.${d.orientation}`) }));
      ratioChips.appendChild(h('span.chip', { text: t('aspect.megapixels', { n: fmt(d.megapixels, 2) }) }));

      const box = boxSize(d.width, d.height);
      previewBox.style.width = `${roundTo(box.width, 1)}px`;
      previewBox.style.height = `${roundTo(box.height, 1)}px`;
      previewLabel.textContent = `${fmt(d.width)} × ${fmt(d.height)}`;

      ratioSummary = t('aspect.summary', {
        w: fmt(d.width), h: fmt(d.height), r: formatRatio(d.simple), n: fmt(d.decimal, 4),
      });
    };

    const renderSolve = () => {
      const r = solveFourth({ w1: s.w1, h1: s.h1, w2: s.w2, h2: s.h2 });
      solved = null;
      solveApply.style.display = 'none';
      for (const key of FIELDS) solveInputs[key].placeholder = t('aspect.blank');

      if (r.status === 'ok') {
        solved = { key: r.missing, value: r.value };
        const shown = fmt(roundTo(r.value, 2));
        solveInputs[r.missing].placeholder = shown;
        solveLine.textContent = t('aspect.solved', { label: t(`aspect.label.${r.missing}`), value: shown });
        solveApply.style.display = '';
        solveApplyLabel.textContent = t('aspect.apply', { value: shown });
        return;
      }
      if (r.status === 'complete') {
        const a = describeRatio(s.w1, s.h1);
        const b = describeRatio(s.w2, s.h2);
        solveLine.textContent = (a.status === 'ok' && b.status === 'ok' && Math.abs(a.decimal - b.decimal) < 1e-9)
          ? t('aspect.sameRatio', { r: formatRatio(a.simple) })
          : t('aspect.differentRatio');
        return;
      }
      solveLine.textContent = r.status === 'invalid' ? t('aspect.solveInvalid') : t('aspect.solveNeedThree');
    };

    const renderConvert = () => {
      const custom = s.targetPreset === 'custom';
      customRow.style.display = custom ? '' : 'none';
      const preset = custom ? null : presetById(s.targetPreset);
      const rw = custom ? parseDimension(s.targetW) : preset.w;
      const rh = custom ? parseDimension(s.targetH) : preset.h;

      const r = (rw === null || rh === null) ? { status: 'invalid' } : convertRatio(s.width, s.height, rw, rh);
      if (r.status !== 'ok') {
        cropLine.textContent = '-';
        cropNote.textContent = '';
        padLine.textContent = '-';
        padNote.textContent = '';
        barsNote.textContent = t('aspect.needDimensions');
        padRect.style.width = '0px';
        padRect.style.height = '0px';
        convertSummary = '';
        return;
      }

      cropLine.textContent = `${fmt(roundTo(r.crop.w, 2))} × ${fmt(roundTo(r.crop.h, 2))}`;
      cropNote.textContent = r.crop.lost < 1e-9
        ? t('aspect.cropNone')
        : t('aspect.cropLost', { pct: pct(r.crop.lost), x: fmt(roundTo(r.crop.x, 2)), y: fmt(roundTo(r.crop.y, 2)) });

      padLine.textContent = `${fmt(roundTo(r.pad.w, 2))} × ${fmt(roundTo(r.pad.h, 2))}`;
      padNote.textContent = r.pad.added < 1e-9
        ? t('aspect.padNone')
        : t('aspect.padAdded', { pct: pct(r.pad.added) });

      const barSize = r.bars === 'sides' ? roundTo(r.pad.x, 2) : roundTo(r.pad.y, 2);
      barsNote.textContent = r.bars === 'none'
        ? t('aspect.barsNone')
        : t(r.bars === 'sides' ? 'aspect.barsSides' : 'aspect.barsTopBottom', { n: fmt(barSize) });

      // L'aperçu est mis à l'échelle du plus grand rectangle, celui du
      // remplissage : les trois cadres restent alors comparables entre eux.
      const box = boxSize(r.pad.w, r.pad.h, 300, 190);
      const scale = box.width / r.pad.w;
      padRect.style.width = `${roundTo(box.width, 1)}px`;
      padRect.style.height = `${roundTo(r.pad.h * scale, 1)}px`;
      srcRect.style.width = `${roundTo(r.source.w * scale, 1)}px`;
      srcRect.style.height = `${roundTo(r.source.h * scale, 1)}px`;
      srcRect.style.left = `${roundTo(r.pad.x * scale, 1)}px`;
      srcRect.style.top = `${roundTo(r.pad.y * scale, 1)}px`;
      cropRect.style.width = `${roundTo(r.crop.w * scale, 1)}px`;
      cropRect.style.height = `${roundTo(r.crop.h * scale, 1)}px`;
      cropRect.style.left = `${roundTo(r.crop.x * scale, 1)}px`;
      cropRect.style.top = `${roundTo(r.crop.y * scale, 1)}px`;

      convertSummary = t('aspect.convertSummary', {
        w: fmt(r.source.w), h: fmt(r.source.h), r: formatRatio({ w: rw, h: rh }),
        cw: fmt(roundTo(r.crop.w, 2)), ch: fmt(roundTo(r.crop.h, 2)),
        pw: fmt(roundTo(r.pad.w, 2)), ph: fmt(roundTo(r.pad.h, 2)),
      });
    };

    /* ------------------------------- Montage ------------------------------- */
    const legend = (color, dashed, label) => h('span.row', { style: { gap: 'var(--sp-2)', alignItems: 'center' } },
      h('span', {
        style: {
          width: '18px', height: '12px', borderRadius: '2px', display: 'inline-block',
          border: `2px ${dashed} ${color}`,
        },
      }),
      h('span', { text: label, style: { fontSize: '12.5px', color: 'var(--fg-muted)' } }));

    // Les saisies se rangent en trois menus ; les trois résultats restent
    // ensemble à droite, car le changement de rapport part des dimensions.
    const wb = workbench({
      id: 'aspect-ratio',
      sections: [
        {
          id: 'input', label: t('wb.sec.input'), icon: 'ruler',
          body: [
            field(t('aspect.width'), widthInput),
            field(t('aspect.height'), heightInput),
            h('div.row', {}, h('button.btn.sm', { type: 'button', icon: 'refresh', onclick: swap }, t('aspect.swap'))),
            presetRow,
          ],
        },
        {
          id: 'solve', label: t('aspect.tab.solve'), icon: 'calculator',
          body: wbGroup(t('aspect.section.solve'),
            h('p', { text: t('aspect.solveHint') }),
            h('div.grid2', {},
              field(t('aspect.label.w1'), solveInputs.w1),
              field(t('aspect.label.h1'), solveInputs.h1),
              field(t('aspect.label.w2'), solveInputs.w2),
              field(t('aspect.label.h2'), solveInputs.h2))),
        },
        {
          id: 'convert', label: t('aspect.tab.convert'), icon: 'scissors',
          body: wbGroup(t('aspect.section.convert'), field(t('aspect.target'), targetSelect), customRow),
        },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: h('p', { text: t('aspect.hint') }) },
      ],
      stage: h('div.stack', {},
        h('section.card', {}, h('div.card-body', {},
          h('div.row', { style: { gap: 'var(--sp-4)', alignItems: 'center', justifyContent: 'space-between' } },
            h('div.stack.tight', { style: { gap: '4px', minWidth: '200px' } },
              h('div.row', { style: { alignItems: 'flex-start', gap: 'var(--sp-2)' } }, bigRatio, ratioCopy),
              decimalLine, ratioChips),
            preview))),

        h('section.card', {}, h('div.card-body.stack', {},
          h('h3', { text: t('aspect.section.solve'), style: { margin: '0', fontSize: '15px' } }),
          h('div.row', { style: { gap: 'var(--sp-3)', alignItems: 'center' } }, solveLine, solveApply))),

        h('section.card', {}, h('div.card-body.stack', {},
          h('div.row', { style: { justifyContent: 'space-between', alignItems: 'center' } },
            h('h3', { text: t('aspect.section.convert'), style: { margin: '0', fontSize: '15px' } }),
            convertCopy),
          h('div.row', { style: { gap: 'var(--sp-4)', alignItems: 'center', justifyContent: 'space-between' } },
            h('div.stack', { style: { gap: 'var(--sp-3)', minWidth: '220px' } },
              h('div.stack.tight', { style: { gap: '2px' } },
                h('div', { text: t('aspect.crop'), style: { fontSize: '12.5px', color: 'var(--fg-muted)', fontWeight: '600' } }),
                cropLine, cropNote),
              h('div.stack.tight', { style: { gap: '2px' } },
                h('div', { text: t('aspect.pad'), style: { fontSize: '12.5px', color: 'var(--fg-muted)', fontWeight: '600' } }),
                padLine, padNote),
              barsNote),
            convertPreview),
          h('div.row', { style: { gap: 'var(--sp-4)', flexWrap: 'wrap' } },
            legend('var(--fg-muted)', 'solid', t('aspect.legend.source')),
            legend('var(--accent)', 'dashed', t('aspect.legend.crop')),
            legend('var(--border)', 'dotted', t('aspect.legend.pad')))))),
      stageScroll: 'scroll',
    });
    root.append(wb.el);

    render();
  },
};

export { fmt, pct, boxSize };
