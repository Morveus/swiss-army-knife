import { h, field, download, toast, copy, toggleRow } from '../ui.js';
import { workbench, wbGroup } from '../workbench.js';
import { store } from '../store.js';
import { t, num } from '../i18n.js';
import { encode, bars, inGuard, SYMBOLOGIES, MAX_INPUT } from '../lib/barcode.js';

const NS = 'http://www.w3.org/2000/svg';
const el = (name, attrs) => {
  const node = document.createElementNS(NS, name);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  return node;
};

const clamp = (v, lo, hi, fallback) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : fallback;
};

/** Dessine l'encodage. Chaque barre est un `<rect>` créé par `createElementNS`,
    chaque groupe de texte un `<text>` rempli en `textContent` : aucune donnée
    de l'utilisateur ne passe par une chaîne de balisage. */
function buildSvg(res, opts) {
  const { module: mw, height, quiet, showText, bearer } = opts;
  const fontSize = Math.max(8, Math.round(mw * 7));
  const textGap = showText ? Math.round(fontSize * 0.35) : 0;
  const textBand = showText ? fontSize + textGap : 0;
  const guardDrop = res.guards.length && showText ? Math.round(fontSize * 0.7) : 0;
  const pad = bearer ? Math.max(2, mw * 2) : 0;

  const width = (res.modules.length + quiet * 2) * mw + pad * 2;
  const barTop = pad;
  // Le bas des barres, gardes descendantes comprises ; puis le bas du cadre
  // porteur, sous lequel — et non dedans — se pose le texte lisible.
  const barBottom = pad + height + guardDrop;
  const frameBottom = barBottom + pad;
  const svgHeight = frameBottom + textBand;

  const svg = el('svg', {
    xmlns: NS,
    viewBox: `0 0 ${width} ${svgHeight}`,
    width, height: svgHeight,
    'shape-rendering': 'crispEdges',
    role: 'img',
  });
  const title = document.createElementNS(NS, 'title');
  title.textContent = t('bc.svgTitle', { sym: t(`bc.sym.${res.symbology}`), value: res.text });
  svg.appendChild(title);
  svg.appendChild(el('rect', { x: 0, y: 0, width, height: svgHeight, fill: '#ffffff' }));

  const originX = pad + quiet * mw;
  const group = el('g', { fill: '#000000' });
  for (const bar of bars(res.modules)) {
    const drops = inGuard(res.guards, bar.x) ? guardDrop : 0;
    group.appendChild(el('rect', {
      x: originX + bar.x * mw,
      y: barTop,
      width: bar.width * mw,
      height: height + drops,
    }));
  }
  svg.appendChild(group);

  if (bearer) {
    // ITF-14 : le cadre porteur, qui empêche une lecture partielle du code.
    svg.appendChild(el('rect', { x: 0, y: 0, width, height: pad, fill: '#000000' }));
    svg.appendChild(el('rect', { x: 0, y: barBottom, width, height: pad, fill: '#000000' }));
    svg.appendChild(el('rect', { x: 0, y: 0, width: pad, height: frameBottom, fill: '#000000' }));
    svg.appendChild(el('rect', { x: width - pad, y: 0, width: pad, height: frameBottom, fill: '#000000' }));
  }

  if (showText) {
    const baseline = frameBottom + textGap + fontSize;
    for (const part of res.hri) {
      const node = el('text', {
        x: originX + ((part.from + part.to) / 2) * mw,
        y: baseline,
        'text-anchor': 'middle',
        'font-family': 'monospace',
        'font-size': fontSize,
        fill: '#000000',
        'xml:space': 'preserve',
      });
      node.textContent = part.text;
      svg.appendChild(node);
    }
  }
  return { svg, width, height: svgHeight };
}

const DEFAULTS = {
  ean13: '4006381333931',
  ean8: '96385074',
  upca: '036000291452',
  code128: 'SWISS-ARMY-KNIFE-2026',
  code39: 'SWISS ARMY KNIFE',
  itf14: '15400141288763',
};

export default {
  id: 'barcode',
  mount(root) {
    const { s } = store('tool.barcode', {
      symbology: 'ean13',
      data: DEFAULTS.ean13,
      module: 2,
      height: 80,
      quiet: 0,
      showText: true,
      checksum: false,
      ratio: 2,
      bearer: true,
    });
    if (!SYMBOLOGIES.includes(s.symbology)) s.symbology = 'ean13';

    // Le dessin porte son propre fond blanc : il se lit quel que soit le thème.
    const preview = h('div.wb-center');
    const info = h('div.row');
    let currentSvg = null;

    const data = h('input', { type: 'text', spellcheck: 'false', value: s.data, maxlength: String(MAX_INPUT) });
    const symbology = h('select', {}, ...SYMBOLOGIES
      .map((id) => h('option', { value: id, text: t(`bc.sym.${id}`), selected: s.symbology === id })));
    const module = h('input', { type: 'number', min: '1', max: '8', value: String(s.module) });
    const height = h('input', { type: 'number', min: '20', max: '300', step: '5', value: String(s.height) });
    const quiet = h('input', { type: 'number', min: '0', max: '20', value: String(s.quiet) });
    const ratio = h('select', {}, ...[2, 3]
      .map((r) => h('option', { value: String(r), text: t(`bc.ratio${r}`), selected: Number(s.ratio) === r })));

    const hint = h('p.hint');
    const wideRow = field(t('bc.ratio'), ratio);
    const checksumRow = toggleRow(t('bc.checksum'), s, 'checksum', () => render());
    const bearerRow = toggleRow(t('bc.bearer'), s, 'bearer', () => render());
    const textRow = toggleRow(t('bc.showText'), s, 'showText', () => render());

    const render = () => {
      const sym = s.symbology;
      hint.textContent = t(`bc.hint.${sym}`);
      wideRow.hidden = !(sym === 'code39' || sym === 'itf14');
      checksumRow.hidden = sym !== 'code39';
      bearerRow.hidden = sym !== 'itf14';

      preview.replaceChildren();
      info.replaceChildren();
      currentSvg = null;

      const res = encode(sym, data.value, { ratio: Number(s.ratio), checksum: s.checksum === true });
      if (!res.ok) {
        preview.appendChild(h('div.out.err', { text: res.reason }));
        return;
      }
      const opts = {
        module: clamp(s.module, 1, 8, 2),
        height: clamp(s.height, 20, 300, 80),
        // Zéro veut dire « la marge minimale de la symbologie », qui est la
        // seule valeur dont un lecteur ait réellement besoin.
        quiet: clamp(s.quiet, 0, 20, 0) || res.quiet,
        showText: s.showText !== false,
        bearer: sym === 'itf14' && s.bearer !== false,
      };
      const drawn = buildSvg(res, opts);
      // Agrandi pour la lecture à l'écran, sans dépasser trois fois sa taille ni la zone.
      drawn.svg.classList.add('wb-fit');
      drawn.svg.style.width = `min(100%, ${drawn.width * 3}px)`;
      drawn.svg.style.borderRadius = 'var(--r-md)';
      currentSvg = drawn.svg;
      preview.appendChild(drawn.svg);

      // `append` d'un `null` écrirait le mot « null » : on n'ajoute que ce qui existe.
      info.append(...[
        h('span.chip.accent', { text: t(`bc.sym.${sym}`) }),
        h('span.chip', { text: t('bc.chipValue', { v: res.text }) }),
        res.check === null ? null : h('span.chip', { text: t('bc.chipCheck', { c: String(res.check) }) }),
        h('span.chip', { text: t('bc.chipModules', { n: num(res.modules.length) }) }),
        h('span.chip', { text: t('bc.chipSize', { w: num(drawn.width), h: num(drawn.height) }) }),
      ].filter(Boolean));
    };

    const svgText = () => (currentSvg ? new XMLSerializer().serializeToString(currentSvg) : '');

    const savePng = () => {
      if (!currentSvg) return toast(t('bc.nothingToExport'), 'err');
      const src = svgText();
      const box = currentSvg.viewBox.baseVal;
      const scale = Math.min(6, Math.max(1, Math.round(1200 / Math.max(1, box.width))));
      const url = URL.createObjectURL(new Blob([src], { type: 'image/svg+xml' }));
      const img = new Image();
      img.onload = () => {
        const canvas = h('canvas', { width: Math.round(box.width * scale), height: Math.round(box.height * scale) });
        const ctx = canvas.getContext('2d');
        ctx.imageSmoothingEnabled = false;
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        canvas.toBlob((blob) => {
          if (blob) download(`${s.symbology}.png`, blob, 'image/png');
          URL.revokeObjectURL(url);
        }, 'image/png');
      };
      img.onerror = () => { URL.revokeObjectURL(url); toast(t('bc.pngFailed'), 'err'); };
      img.src = url;
    };

    data.addEventListener('input', () => { s.data = data.value; render(); });
    symbology.addEventListener('change', () => {
      s.symbology = symbology.value;
      // Changer de symbologie sans changer de donnée ne montrerait qu'un refus :
      // on repart de l'exemple de la nouvelle symbologie.
      s.data = DEFAULTS[s.symbology];
      data.value = s.data;
      render();
    });
    for (const [node, key] of [[module, 'module'], [height, 'height'], [quiet, 'quiet'], [ratio, 'ratio']]) {
      const apply = () => { s[key] = Number(node.value); render(); };
      node.addEventListener('input', apply);
      node.addEventListener('change', apply);
    }

    const codePanel = h('div.stack', {},
      field(t('bc.symbology'), symbology),
      field(t('bc.data'), data),
      hint);
    const stylePanel = h('div.stack', {},
      wbGroup(null, h('div.grid3', {}, field(t('bc.module'), module), field(t('bc.height'), height), field(t('bc.quiet'), quiet)), wideRow),
      wbGroup(null, h('div.stack', {}, textRow, checksumRow, bearerRow)));

    const wb = workbench({
      id: 'barcode',
      sections: [
        { id: 'input', label: t('wb.sec.input'), icon: 'barcode', body: codePanel },
        { id: 'style', label: t('wb.sec.style'), icon: 'ruler', body: stylePanel },
      ],
      actions: [
        h('button.btn.primary', {
          type: 'button',
          icon: 'download',
          onclick: () => (currentSvg
            ? download(`${s.symbology}.svg`, svgText(), 'image/svg+xml')
            : toast(t('bc.nothingToExport'), 'err')),
        }, 'SVG'),
        h('button.btn', { type: 'button', icon: 'image', onclick: savePng }, t('bc.png')),
        h('button.btn.ghost', { type: 'button', icon: 'copy', onclick: () => copy(svgText(), t('bc.svgCopied')) }, t('bc.copySvg')),
      ],
      bar: info,
      stage: preview,
    });
    root.append(wb.el);
    render();
  },
};
