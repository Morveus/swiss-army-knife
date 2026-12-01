/* Rendu d'un QR code en SVG, sans DOM là où ça n'en demande pas.

   Ce fichier est né du dédoublement : l'outil QR code fabriquait son SVG dans
   son coin, et l'outil Shamir a eu besoin du même. Plutôt que
   deux encodeurs, un seul, découpé en trois étages :

     `qrMatrix`   — le calcul, pur : un texte entre, une grille de modules sort ;
     `qrPathData` — la géométrie, pure : une grille entre, un `d` de <path> sort ;
     `qrSvg`      — l'assemblage, et lui seul touche au document.

   Les deux premiers se testent sous Node, ce qui est tout l'intérêt de la
   coupure : la partie qui peut se tromper ne dépend pas d'un navigateur. */

import qrcode from '../../vendor/qrcode.js';

qrcode.stringToBytes = qrcode.stringToBytesFuncs['UTF-8'];

export const EC_LEVELS = ['L', 'M', 'Q', 'H'];

/* Le mode alphanumérique du QR ne connaît que 0-9, A-Z et neuf ponctuations.
   Il code deux caractères sur onze bits là où le mode octet en dépense seize :
   une part Shamir, qui n'est faite que de majuscules, de chiffres et de
   tirets, y gagne près de la moitié de la place. On ne le force jamais — on
   le choisit quand le texte s'y prête, sinon on retombe sur les octets. */
const ALNUM = /^[0-9A-Z $%*+\-./:]*$/;

export const isAlphanumeric = (text) => ALNUM.test(String(text ?? ''));

/**
 * Encode `text` et rend la grille de modules.
 * @param {string} text
 * @param {{ec?: string, mode?: 'auto'|'Byte'|'Alphanumeric'}} [opts]
 * @returns {{count: number, isDark: (r: number, c: number) => boolean, mode: string}}
 */
export function qrMatrix(text, { ec = 'M', mode = 'auto' } = {}) {
  const level = EC_LEVELS.includes(ec) ? ec : 'M';
  const chosen = mode === 'auto'
    ? (isAlphanumeric(text) ? 'Alphanumeric' : 'Byte')
    : mode;
  const qr = qrcode(0, level);            // 0 = version choisie toute seule
  qr.addData(String(text ?? ''), chosen);
  qr.make();
  const count = qr.getModuleCount();
  return { count, isDark: (r, c) => qr.isDark(r, c), mode: chosen };
}

/**
 * Le `d` d'un <path> qui couvre tous les modules noirs, un carré par module.
 * Aucun DOM : c'est une chaîne, sérialisable et comparable.
 */
export function qrPathData({ count, isDark }, { margin = 4, scale = 8 } = {}) {
  let d = '';
  for (let r = 0; r < count; r++) {
    for (let c = 0; c < count; c++) {
      if (isDark(r, c)) d += `M${(c + margin) * scale} ${(r + margin) * scale}h${scale}v${scale}h-${scale}z`;
    }
  }
  return d;
}

/** Côté du SVG, marge comprise, en unités du viewBox. */
export const qrSide = (count, margin = 4, scale = 8) => (count + margin * 2) * scale;

/**
 * Assemble le SVG, un `<path>` pour tout le noir. Jamais d'`innerHTML` :
 * le texte encodé peut venir de n'importe où, il ne doit jamais devenir du
 * balisage.
 * @returns {{svg: SVGSVGElement, modules: number, size: number, mode: string}}
 */
export function qrSvg(text, { ec = 'M', margin = 4, fg = '#000000', bg = '#ffffff', scale = 8, mode = 'auto' } = {}) {
  const matrix = qrMatrix(text, { ec, mode });
  const size = qrSide(matrix.count, margin, scale);
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('xmlns', NS);
  svg.setAttribute('viewBox', `0 0 ${size} ${size}`);
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('shape-rendering', 'crispEdges');
  const rect = document.createElementNS(NS, 'rect');
  rect.setAttribute('width', String(size));
  rect.setAttribute('height', String(size));
  rect.setAttribute('fill', bg);
  svg.appendChild(rect);
  const path = document.createElementNS(NS, 'path');
  path.setAttribute('d', qrPathData(matrix, { margin, scale }));
  path.setAttribute('fill', fg);
  svg.appendChild(path);
  return { svg, modules: matrix.count, size, mode: matrix.mode };
}

/** Sérialise un SVG rendu par `qrSvg`, pour le téléchargement ou le presse-papiers. */
export const svgToString = (svg) => (svg ? new XMLSerializer().serializeToString(svg) : '');

/**
 * Rasterise un SVG de QR en PNG carré de `side` pixels, sans lissage — un
 * module doit rester un carré net, sinon plus rien ne se relit.
 * @returns {Promise<Blob>}
 */
export function svgToPng(svg, side = 1024) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(new Blob([svgToString(svg)], { type: 'image/svg+xml' }));
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = side; canvas.height = side;
      const ctx = canvas.getContext('2d');
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(img, 0, 0, side, side);
      canvas.toBlob((blob) => {
        URL.revokeObjectURL(url);
        blob ? resolve(blob) : reject(new Error('canvas'));
      }, 'image/png');
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('svg')); };
    img.src = url;
  });
}
