/**
 * Fabrique les polices de bannière dérivées de la matrice de points.
 *
 *   node scripts/gen-banner-fonts.mjs
 *
 * Ce n'est pas une étape de construction : les fichiers produits
 * (`public/js/lib/figfonts/<id>.js`) sont commités, et ce qui est servi reste
 * exactement ce qui est écrit dans `public/`. Le script n'existe que pour que
 * la matrice reste la source unique — corriger un glyphe se fait ici, une
 * fois, et non dans cinq polices à la main.
 *
 * La matrice ci-dessous est une police à points de 5 colonnes sur 7 lignes,
 * écrite en clair : `#` un point allumé, `.` un point éteint. Chaque police
 * n'est ensuite qu'une manière de peindre ces points (encre pleine, dièse,
 * demi-blocs, braille, ombre portée).
 *
 * La police « standard », elle, n'est pas dérivée de la matrice : elle est
 * dessinée à la main dans `public/js/lib/figfonts/standard.js`.
 */

import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const OUT = fileURLToPath(new URL('../public/js/lib/figfonts/', import.meta.url));

/* --------------------------- La matrice de points -------------------------- */

const DOTS = {
  A: '.###.|#...#|#...#|#####|#...#|#...#|#...#',
  B: '####.|#...#|#...#|####.|#...#|#...#|####.',
  C: '.###.|#...#|#....|#....|#....|#...#|.###.',
  D: '####.|#...#|#...#|#...#|#...#|#...#|####.',
  E: '#####|#....|#....|####.|#....|#....|#####',
  F: '#####|#....|#....|####.|#....|#....|#....',
  G: '.###.|#...#|#....|#.###|#...#|#...#|.###.',
  H: '#...#|#...#|#...#|#####|#...#|#...#|#...#',
  I: '#####|..#..|..#..|..#..|..#..|..#..|#####',
  J: '..###|...#.|...#.|...#.|...#.|#..#.|.##..',
  K: '#...#|#..#.|#.#..|##...|#.#..|#..#.|#...#',
  L: '#....|#....|#....|#....|#....|#....|#####',
  M: '#...#|##.##|#.#.#|#...#|#...#|#...#|#...#',
  N: '#...#|##..#|#.#.#|#..##|#...#|#...#|#...#',
  O: '.###.|#...#|#...#|#...#|#...#|#...#|.###.',
  P: '####.|#...#|#...#|####.|#....|#....|#....',
  Q: '.###.|#...#|#...#|#...#|#.#.#|#..#.|.##.#',
  R: '####.|#...#|#...#|####.|#.#..|#..#.|#...#',
  S: '.####|#....|#....|.###.|....#|....#|####.',
  T: '#####|..#..|..#..|..#..|..#..|..#..|..#..',
  U: '#...#|#...#|#...#|#...#|#...#|#...#|.###.',
  V: '#...#|#...#|#...#|#...#|#...#|.#.#.|..#..',
  W: '#...#|#...#|#...#|#...#|#.#.#|##.##|#...#',
  X: '#...#|#...#|.#.#.|..#..|.#.#.|#...#|#...#',
  Y: '#...#|#...#|.#.#.|..#..|..#..|..#..|..#..',
  Z: '#####|....#|...#.|..#..|.#...|#....|#####',
  0: '.###.|#...#|#..##|#.#.#|##..#|#...#|.###.',
  1: '..#..|.##..|..#..|..#..|..#..|..#..|.###.',
  2: '.###.|#...#|....#|...#.|..#..|.#...|#####',
  3: '#####|...#.|..#..|...#.|....#|#...#|.###.',
  4: '...#.|..##.|.#.#.|#..#.|#####|...#.|...#.',
  5: '#####|#....|####.|....#|....#|#...#|.###.',
  6: '..##.|.#...|#....|####.|#...#|#...#|.###.',
  7: '#####|....#|...#.|..#..|.#...|.#...|.#...',
  8: '.###.|#...#|#...#|.###.|#...#|#...#|.###.',
  9: '.###.|#...#|#...#|.####|....#|...#.|.##..',
  '.': '.....|.....|.....|.....|.....|.##..|.##..',
  ',': '.....|.....|.....|.....|.##..|.##..|#....',
  '!': '..#..|..#..|..#..|..#..|..#..|.....|..#..',
  '?': '.###.|#...#|....#|...#.|..#..|.....|..#..',
  ':': '.....|.##..|.##..|.....|.##..|.##..|.....',
  ';': '.....|.##..|.##..|.....|.##..|.##..|#....',
  "'": '..#..|..#..|.....|.....|.....|.....|.....',
  '"': '.#.#.|.#.#.|.....|.....|.....|.....|.....',
  '-': '.....|.....|.....|#####|.....|.....|.....',
  '+': '.....|..#..|..#..|#####|..#..|..#..|.....',
  '=': '.....|.....|#####|.....|#####|.....|.....',
  _: '.....|.....|.....|.....|.....|.....|#####',
  '/': '....#|....#|...#.|..#..|.#...|#....|#....',
  '\\': '#....|#....|.#...|..#..|...#.|....#|....#',
  '(': '...#.|..#..|.#...|.#...|.#...|..#..|...#.',
  ')': '.#...|..#..|...#.|...#.|...#.|..#..|.#...',
  '[': '.###.|.#...|.#...|.#...|.#...|.#...|.###.',
  ']': '.###.|...#.|...#.|...#.|...#.|...#.|.###.',
  '{': '...##|..#..|..#..|.#...|..#..|..#..|...##',
  '}': '##...|..#..|..#..|...#.|..#..|..#..|##...',
  '<': '...#.|..#..|.#...|#....|.#...|..#..|...#.',
  '>': '.#...|..#..|...#.|....#|...#.|..#..|.#...',
  '*': '.....|#.#.#|.###.|#####|.###.|#.#.#|.....',
  '#': '.#.#.|.#.#.|#####|.#.#.|#####|.#.#.|.#.#.',
  '@': '.###.|#...#|#.###|#.#.#|#.###|#....|.###.',
  '&': '.##..|#..#.|#.#..|.#...|#.#.#|#..#.|.##.#',
  '%': '##..#|##.#.|..#..|.#...|#..##|.#.##|#....',
  $: '..#..|.####|#.#..|.###.|..#.#|####.|..#..',
  '|': '..#..|..#..|..#..|..#..|..#..|..#..|..#..',
  '~': '.....|.....|.##.#|#.#.#|#.##.|.....|.....',
  '^': '..#..|.#.#.|#...#|.....|.....|.....|.....',
};

/** Le glyphe de remplacement : ce qui s'affiche pour un caractère absent. */
const MISSING = '#####|#...#|#...#|#...#|#...#|#...#|#####';

const rows = (spec) => spec.split('|').map((r) => [...r].map((c) => c === '#'));
const WIDTH = 5;
const HEIGHT = 7;

/* ------------------------------- Les encres ------------------------------- */

/** Encre pleine, une cellule par caractère (ou deux, pour corriger le rapport). */
const inked = (on, off, repeat = 1) => (grid) =>
  grid.map((row) => row.map((c) => (c ? on : off).repeat(repeat)).join(''));

/** Ombre portée : la forme, puis la même forme décalée d'une cellule. */
function shadowed(grid) {
  const w = WIDTH + 1;
  const h = HEIGHT + 1;
  const out = [];
  for (let y = 0; y < h; y++) {
    let line = '';
    for (let x = 0; x < w; x++) {
      const solid = y < HEIGHT && x < WIDTH && grid[y][x];
      const shade = y > 0 && x > 0 && grid[y - 1][x - 1];
      line += solid ? '█' : shade ? '░' : ' ';
    }
    out.push(line);
  }
  return out;
}

/** Demi-blocs : deux lignes de points par ligne de texte. */
function halfBlocks(grid) {
  const out = [];
  for (let y = 0; y < HEIGHT; y += 2) {
    let line = '';
    for (let x = 0; x < WIDTH; x++) {
      const top = grid[y][x];
      const bottom = y + 1 < HEIGHT && grid[y + 1][x];
      line += top && bottom ? '█' : top ? '▀' : bottom ? '▄' : ' ';
    }
    out.push(line);
  }
  return out;
}

/** Braille : deux colonnes sur quatre lignes de points par caractère. */
const BRAILLE_BIT = [
  [0x01, 0x08],
  [0x02, 0x10],
  [0x04, 0x20],
  [0x40, 0x80],
];
function braille(grid) {
  const out = [];
  for (let y = 0; y < HEIGHT; y += 4) {
    let line = '';
    for (let x = 0; x < WIDTH; x += 2) {
      let bits = 0;
      for (let dy = 0; dy < 4; dy++) {
        for (let dx = 0; dx < 2; dx++) {
          if (y + dy < HEIGHT && x + dx < WIDTH && grid[y + dy][x + dx]) bits |= BRAILLE_BIT[dy][dx];
        }
      }
      line += String.fromCodePoint(0x2800 + bits);
    }
    out.push(line);
  }
  return out;
}

/* ------------------------------ Les polices ------------------------------- */

const FONTS = [
  { id: 'block', paint: inked('█', ' ', 2), space: 6, kern: 1, ascii: false,
    note: 'Encre pleine, colonnes doublées pour rétablir le rapport hauteur / largeur.' },
  { id: 'banner', paint: inked('#', ' '), space: 4, kern: 1, ascii: true,
    note: 'Le dièse du `banner` d\'Unix : sept lignes d\'ASCII pur, rien qu\'un terminal ne sache afficher.' },
  { id: 'shadow', paint: shadowed, space: 4, kern: 1, ascii: false,
    note: 'La même forme, doublée d\'une ombre portée d\'une cellule.' },
  { id: 'compact', paint: halfBlocks, space: 3, kern: 1, ascii: false,
    note: 'Demi-blocs : deux lignes de points par ligne de texte, donc quatre lignes en tout.' },
  { id: 'braille', paint: braille, space: 2, kern: 1, ascii: false,
    note: 'Braille : huit points par caractère, la bannière la plus compacte possible.' },
];

const quote = (s) => `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;

for (const font of FONTS) {
  const paint = (spec) => font.paint(rows(spec));
  const height = paint(MISSING).length;
  const lines = [];
  lines.push(`/* Police de bannière « ${font.id} ».`);
  lines.push(' *');
  lines.push(` * ${font.note}`);
  lines.push(' *');
  lines.push(' * Fichier produit par `node scripts/gen-banner-fonts.mjs` depuis la matrice de');
  lines.push(' * points qui y est écrite : ne pas le corriger à la main, corriger la matrice.');
  lines.push(' * Le format est décrit dans `public/js/lib/figlet.js`. */');
  lines.push('');
  lines.push('export default {');
  lines.push(`  id: ${quote(font.id)},`);
  lines.push(`  height: ${height},`);
  lines.push(`  space: ${font.space},`);
  lines.push(`  kern: ${font.kern},`);
  lines.push(`  ascii: ${font.ascii},`);
  lines.push(`  missing: [${paint(MISSING).map(quote).join(', ')}],`);
  lines.push('  glyphs: {');
  for (const [ch, spec] of Object.entries(DOTS)) {
    lines.push(`    ${quote(ch)}: [${paint(spec).map(quote).join(', ')}],`);
  }
  lines.push('  },');
  lines.push('};');
  writeFileSync(`${OUT + font.id}.js`, `${lines.join('\n')}\n`);
  console.log(`${font.id}.js — hauteur ${height}, ${Object.keys(DOTS).length} glyphes`);
}
