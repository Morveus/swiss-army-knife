/* Courbes cubic-bezier et dégradés CSS.

   Deux choses sont en jeu ici, et une seule est de l'arithmétique :

   - la courbe, dont on vérifie qu'elle rend bien les valeurs connues (une
     courbe linéaire est l'identité, une courbe symétrique passe par 0,5 à
     mi-course) et que le solveur reste borné quoi qu'on lui donne ;
   - le dégradé, dont la sortie est un *texte* qui finira dans une propriété
     de style typée. C'est là que se joue la sécurité de l'outil : une couleur
     qui n'entre pas dans la grammaire fermée du module ne doit jamais
     ressortir dans le CSS produit, sans quoi un `url(...)` collé par un tiers
     deviendrait une requête réseau que l'application ne fait jamais. */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  LIMITS, CurveError, CURVE_PRESETS, COLOR_SPACES, POSITIONS,
  clampCurve, curvePoint, makeEasing, curveSamples, formatCurve, matchPreset,
  parseCurve, transitionCss,
  defaultGradient, normalizeGradient, sortedStops, formatGradient, gradientCss,
  parseGradient, isSafeColor,
} from '../public/js/lib/bezier-gradient.js';

/* ------------------------------- la courbe ------------------------------- */

test('clampCurve — x tenu dans [0, 1], y borné, entrée absurde remplacée', () => {
  assert.deepEqual(clampCurve([0.4, 0, 0.2, 1]), [0.4, 0, 0.2, 1]);
  assert.deepEqual(clampCurve([-3, 9, 42, -9]), [0, 2, 1, -2]);
  // Ni tableau, ni nombres : on retombe sur la courbe par défaut plutôt que
  // sur des NaN qui contamineraient tout le rendu.
  assert.deepEqual(clampCurve(null), [0.25, 0.1, 0.25, 1]);
  assert.deepEqual(clampCurve(['a', {}, Infinity, NaN]), [0.25, 0.1, 0.25, 1]);
  // Le zéro négatif est ramené à zéro : `-0` se sérialiserait « -0 » en CSS.
  assert.ok(Object.is(clampCurve([0, -0.0001, 0, 0])[1], 0));
});

test('makeEasing — linéaire, symétrie et bornes', () => {
  const linear = makeEasing([0, 0, 1, 1]);
  for (const x of [0, 0.13, 0.5, 0.77, 1]) assert.ok(Math.abs(linear(x) - x) < 1e-9);

  // ease-in-out est symétrique autour de (0.5, 0.5).
  const inOut = makeEasing([0.42, 0, 0.58, 1]);
  assert.ok(Math.abs(inOut(0.5) - 0.5) < 1e-6);
  assert.ok(Math.abs(inOut(0.25) + inOut(0.75) - 1) < 1e-6);

  // ease-in reste sous la diagonale, ease-out au-dessus.
  assert.ok(makeEasing([0.42, 0, 1, 1])(0.5) < 0.5);
  assert.ok(makeEasing([0, 0, 0.58, 1])(0.5) > 0.5);

  // Les extrémités sont exactes, et l'entrée est ramenée dans [0, 1].
  assert.equal(inOut(0), 0);
  assert.equal(inOut(1), 1);
  assert.equal(inOut(-5), 0);
  assert.equal(inOut(5), 1);
  assert.equal(inOut('bonjour'), 0);
});

test('makeEasing — un dépassement reste un dépassement', () => {
  const back = makeEasing([0.34, 1.56, 0.64, 1]);
  const peak = Math.max(...Array.from({ length: 101 }, (_, i) => back(i / 100)));
  assert.ok(peak > 1, 'la courbe « élan » doit dépasser 1 en chemin');
  assert.equal(back(1), 1);
});

test('makeEasing — une courbe plate ne fait pas boucler le solveur', () => {
  // x1 = x2 = 0 : la pente s'effondre, Newton décroche et la bissection prend
  // la main. Le contrat est simplement que l'appel rende un nombre fini.
  const flat = makeEasing([0, 1, 0, 1]);
  for (const x of [0.001, 0.25, 0.5, 0.999]) assert.ok(Number.isFinite(flat(x)));
  const other = makeEasing([1, 0, 1, 0]);
  for (const x of [0.001, 0.5, 0.999]) assert.ok(Number.isFinite(other(x)));
});

test('curvePoint et curveSamples — bornés et croissants en x', () => {
  assert.deepEqual(curvePoint([0, 0, 1, 1], 0), { x: 0, y: 0 });
  assert.deepEqual(curvePoint([0, 0, 1, 1], 1), { x: 1, y: 1 });
  assert.deepEqual(curvePoint([0, 0, 1, 1], 99), { x: 1, y: 1 });

  const pts = curveSamples([0.25, 0.1, 0.25, 1], 32);
  assert.equal(pts.length, 33);
  for (let i = 1; i < pts.length; i++) assert.ok(pts[i].x >= pts[i - 1].x);
  // Le nombre d'échantillons est plafonné : on ne dessine pas un million de
  // points parce qu'un état persistant le demandait.
  assert.equal(curveSamples([0, 0, 1, 1], 1e9).length, LIMITS.samples + 1);
  assert.equal(curveSamples([0, 0, 1, 1], 'beaucoup').length, 65);
});

test('formatCurve et matchPreset — chaque préréglage se reconnaît', () => {
  assert.equal(formatCurve([0.25, 0.1, 0.25, 1]), 'cubic-bezier(0.25, 0.1, 0.25, 1)');
  assert.equal(formatCurve([0.3333333, 1, 0.68, 1]), 'cubic-bezier(0.333, 1, 0.68, 1)');
  for (const preset of CURVE_PRESETS) assert.equal(matchPreset(preset.p)?.id, preset.id);
  assert.equal(matchPreset([0.11, 0.22, 0.33, 0.44]), null);
  assert.equal(new Set(CURVE_PRESETS.map((p) => p.id)).size, CURVE_PRESETS.length);
});

test('parseCurve — mots-clés, nombres, et ce qui est refusé', () => {
  assert.deepEqual(parseCurve('ease-in-out'), [0.42, 0, 0.58, 1]);
  assert.deepEqual(parseCurve('  EASE  '), [0.25, 0.1, 0.25, 1]);
  assert.deepEqual(parseCurve('cubic-bezier(.4, 0, .2, 1);'), [0.4, 0, 0.2, 1]);
  assert.deepEqual(parseCurve('transition-timing-function: cubic-bezier(0, 0, 1, 1)'), [0, 0, 1, 1]);
  assert.deepEqual(parseCurve('cubic-bezier(0.34, 1.56e0, 0.64, 1)'), [0.34, 1.56, 0.64, 1]);

  const refuses = (input, code) => {
    assert.throws(() => parseCurve(input), (e) => e instanceof CurveError && e.code === code, input);
  };
  refuses('', 'empty');
  refuses('   ', 'empty');
  refuses('steps(4, end)', 'badCurve');
  refuses('cubic-bezier(1, 2, 3)', 'badCurve');
  refuses('cubic-bezier(0, 0, 1, 1) ; color: red', 'badCurve');
  refuses('cubic-bezier(-0.2, 0, 1, 1)', 'xRange');
  refuses('cubic-bezier(0, 0, 1.5, 1)', 'xRange');
  refuses('cubic-bezier(0,0,1,1)'.repeat(40), 'tooLong');
});

test('transitionCss — durée et propriété bornées, mot-clé préféré', () => {
  assert.equal(transitionCss([0.25, 0.1, 0.25, 1], { duration: 400, property: 'transform' }),
    'transition: transform 400ms ease;');
  assert.equal(transitionCss([0.11, 0.22, 0.33, 0.44], { duration: 250 }),
    'transition: all 250ms cubic-bezier(0.11, 0.22, 0.33, 0.44);');
  // Une propriété hostile ne peut pas sortir de la grammaire d'un identifiant.
  assert.equal(transitionCss([0, 0, 1, 1], { property: 'all; background: url(http://x)' }),
    'transition: all 600ms linear;');
  assert.match(transitionCss([0, 0, 1, 1], { duration: 1e9 }), /60000ms/);
  assert.match(transitionCss([0, 0, 1, 1], { duration: NaN }), /600ms/);
});

/* ------------------------------ les couleurs ----------------------------- */

test('isSafeColor — la grammaire fermée laisse passer ce qui est une couleur', () => {
  for (const ok of ['#fff', '#ffff', '#a1b2c3', '#a1b2c3d4', 'red', 'rebeccapurple',
                    'transparent', 'currentcolor', 'rgb(1 2 3)', 'rgba(1, 2, 3, .5)',
                    'hsl(210 40% 50%)', 'oklch(0.7 0.15 250)', 'color(display-p3 1 0 0)']) {
    assert.ok(isSafeColor(ok), ok);
  }
});

test('isSafeColor — ce qui ferait sortir une requête ou une déclaration est refusé', () => {
  for (const bad of [
    'url(https://exemple.invalid/x.png)',
    'url("data:text/html,<script>")',
    'image-set(url(a.png) 1x)',
    'var(--fuite)',
    'rgb(0,0,0); background-image: url(https://exemple.invalid/x)',
    'rgb(calc(1 + 1) 0 0)',                   // parenthèse imbriquée
    'red}',
    'red "x"',
    '#ff',
    '#1234567',
    'javascript:alert(1)',
    'a'.repeat(LIMITS.color + 1),
    '',
    null,
    undefined,
    {},
  ]) {
    assert.equal(isSafeColor(bad), false, String(bad));
  }
});

/* ------------------------------ les dégradés ----------------------------- */

test('formatGradient — les trois familles, avec leur en-tête', () => {
  const base = defaultGradient();
  assert.equal(formatGradient(base), 'linear-gradient(90deg, #6366f1 0%, #ec4899 100%)');
  assert.equal(formatGradient({ ...base, angle: 45, repeating: true }),
    'repeating-linear-gradient(45deg, #6366f1 0%, #ec4899 100%)');
  assert.equal(formatGradient({ ...base, type: 'radial', shape: 'ellipse', extent: 'closest-side', position: 'top left' }),
    'radial-gradient(ellipse closest-side at top left, #6366f1 0%, #ec4899 100%)');
  assert.equal(formatGradient({ ...base, type: 'conic', angle: 0 }),
    'conic-gradient(#6366f1 0%, #ec4899 100%)');
  assert.equal(formatGradient({ ...base, type: 'conic', angle: 30, position: 'bottom right' }),
    'conic-gradient(from 30deg at bottom right, #6366f1 0%, #ec4899 100%)');
  assert.equal(formatGradient({ ...base, space: 'oklch', hue: 'longer' }),
    'linear-gradient(90deg in oklch longer hue, #6366f1 0%, #ec4899 100%)');
  // Un chemin de teinte n'a de sens qu'en espace polaire : il tombe ailleurs.
  assert.equal(formatGradient({ ...base, space: 'oklab', hue: 'longer' }),
    'linear-gradient(90deg in oklab, #6366f1 0%, #ec4899 100%)');
  assert.equal(gradientCss(base), 'background-image: linear-gradient(90deg, #6366f1 0%, #ec4899 100%);');
});

test('formatGradient — les arrêts sortent dans l’ordre des positions', () => {
  const css = formatGradient({ ...defaultGradient(), stops: [{ color: 'blue', pos: 80 }, { color: 'red', pos: 10 }] });
  assert.equal(css, 'linear-gradient(90deg, red 10%, blue 80%)');
  assert.deepEqual(sortedStops({ stops: [{ color: 'a', pos: 5 }, { color: 'b', pos: 1 }] }).map((s) => s.pos), [1, 5]);
});

test('normalizeGradient — tout champ inconnu retombe sur une valeur sûre', () => {
  const m = normalizeGradient({
    type: 'spirale', angle: '1000', shape: 'triangle', extent: 'ailleurs',
    position: 'nulle part', space: 'cmyk', hue: 'diagonale', repeating: 'oui',
    stops: [{ color: 'url(http://x)', pos: 0 }],
  });
  assert.equal(m.type, 'linear');
  assert.equal(m.angle, 280);                     // 1000 deg ramené dans [0, 360)
  assert.equal(m.shape, 'circle');
  assert.equal(m.extent, 'farthest-corner');
  assert.equal(m.position, 'center');
  assert.equal(m.space, '');
  assert.equal(m.hue, '');
  assert.equal(m.repeating, false);               // seul `true` vaut vrai
  // Le seul arrêt fourni est refusé : on retombe sur le dégradé par défaut
  // plutôt que sur un dégradé à un seul arrêt, que CSS n'accepte pas.
  assert.deepEqual(m.stops, defaultGradient().stops);
  assert.equal(normalizeGradient(m).angle, 280);  // idempotent
  for (const space of COLOR_SPACES) assert.equal(normalizeGradient({ space }).space, space);
  for (const pos of POSITIONS) assert.equal(normalizeGradient({ position: pos }).position, pos);
});

test('normalizeGradient — un angle négatif tourne dans le bon sens', () => {
  assert.equal(normalizeGradient({ angle: -90 }).angle, 270);
  assert.equal(normalizeGradient({ angle: -450 }).angle, 270);
  assert.equal(normalizeGradient({ angle: 360 }).angle, 0);
});

test('normalizeGradient — pas de pollution de prototype', () => {
  const hostile = JSON.parse('{"__proto__": {"pollue": 1}, "constructor": {"x": 1}, "type": "conic", "stops": [{"__proto__": {"z": 1}, "color": "red", "pos": 0}, {"color": "blue", "pos": 100}]}');
  const m = normalizeGradient(hostile);
  assert.equal(m.type, 'conic');
  assert.equal(m.stops.length, 2);
  assert.equal({}.pollue, undefined);
  assert.equal(Object.prototype.pollue, undefined);
  assert.equal(({}).z, undefined);
  // Le modèle rendu ne porte que les champs attendus, pas ceux de l'entrée.
  assert.deepEqual(Object.keys(m).sort(),
    ['angle', 'extent', 'hue', 'position', 'repeating', 'shape', 'space', 'stops', 'type']);
});

test('normalizeGradient — le nombre d’arrêts est plafonné', () => {
  const many = Array.from({ length: 500 }, (_, i) => ({ color: 'red', pos: i }));
  assert.equal(normalizeGradient({ stops: many }).stops.length, LIMITS.stops);
});

/* -------------------------- relire un dégradé ---------------------------- */

test('parseGradient — aller-retour sur ce que l’outil produit', () => {
  const models = [
    defaultGradient(),
    { ...defaultGradient(), angle: 217, repeating: true },
    { ...defaultGradient(), type: 'radial', shape: 'ellipse', extent: 'closest-corner', position: 'bottom' },
    { ...defaultGradient(), type: 'conic', angle: 120, position: 'top right' },
    { ...defaultGradient(), space: 'oklch', hue: 'longer' },
    { ...defaultGradient(), space: 'lab' },
  ];
  for (const model of models) {
    const css = formatGradient(model);
    assert.equal(formatGradient(parseGradient(css).model), css, css);
  }
});

test('parseGradient — les formes que le CSS écrit à la main prend', () => {
  const { model } = parseGradient('linear-gradient(to right, red, #fff 50%, blue)');
  assert.equal(model.angle, 90);
  assert.deepEqual(model.stops, [{ color: 'red', pos: 0 }, { color: '#fff', pos: 50 }, { color: 'blue', pos: 100 }]);

  assert.equal(parseGradient('linear-gradient(to bottom left, red, blue)').model.angle, 225);
  assert.equal(parseGradient('linear-gradient(0.5turn, red, blue)').model.angle, 180);
  assert.equal(parseGradient('linear-gradient(200grad, red, blue)').model.angle, 180);
  assert.equal(Math.round(parseGradient('linear-gradient(3.14159rad, red, blue)').model.angle), 180);

  // Sans en-tête, c'est la valeur par défaut de CSS qui vaut, pas celle de
  // l'éditeur : un dégradé linéaire descend, un dégradé conique part du haut.
  assert.equal(parseGradient('linear-gradient(red, blue)').model.angle, 180);
  assert.equal(parseGradient('conic-gradient(red, blue)').model.angle, 0);
  assert.equal(formatGradient(parseGradient('conic-gradient(red, blue)').model),
    'conic-gradient(red 0%, blue 100%)');

  // La déclaration entière, telle qu'on la copie depuis un navigateur.
  assert.equal(parseGradient('background-image: linear-gradient(45deg, red, blue);').model.angle, 45);
  assert.equal(parseGradient('background: linear-gradient(45deg, red, blue)').model.angle, 45);

  // Sans position, les arrêts se répartissent comme le navigateur le fait.
  assert.deepEqual(parseGradient('linear-gradient(90deg, red, blue, lime, teal)').model.stops.map((s) => s.pos),
    [0, 33.3, 66.7, 100]);
  // La double position est une abréviation pour deux arrêts.
  assert.deepEqual(parseGradient('linear-gradient(90deg, red, blue 20% 60%, lime)').model.stops.map((s) => s.pos),
    [0, 20, 60, 100]);

  const radial = parseGradient('radial-gradient(circle closest-side at top left, red, blue)').model;
  assert.equal(radial.type, 'radial');
  assert.equal(radial.shape, 'circle');
  assert.equal(radial.extent, 'closest-side');
  assert.equal(radial.position, 'top left');

  const conic = parseGradient('repeating-conic-gradient(from 0.25turn in oklch shorter hue, red, blue)').model;
  assert.equal(conic.type, 'conic');
  assert.equal(conic.repeating, true);
  assert.equal(conic.angle, 90);
  assert.equal(conic.space, 'oklch');
  assert.equal(conic.hue, 'shorter');
});

test('parseGradient — ce qui n’est pas compris est signalé, pas avalé', () => {
  const { model, unknown } = parseGradient('linear-gradient(90deg 42px wat, red, blue)');
  assert.equal(model.angle, 90);
  assert.deepEqual(unknown, ['42px', 'wat']);
  assert.ok(unknown.length <= 8);
});

test('parseGradient — entrée hostile : refus propre, jamais de fuite', () => {
  const refuses = (input, code) => {
    assert.throws(() => parseGradient(input), (e) => e instanceof CurveError && e.code === code, String(input).slice(0, 60));
  };

  // Ce qui ferait sortir une requête, ou glisser une seconde déclaration.
  refuses('linear-gradient(90deg, url(https://exemple.invalid/pixel.png), blue)', 'badColor');
  // Ici la parenthèse fermante de trop est vue avant même les couleurs : le
  // lecteur refuse la structure, ce qui est le bon moment pour refuser.
  refuses('linear-gradient(90deg, red, blue), url(https://exemple.invalid/x)', 'unbalanced');
  refuses('linear-gradient(90deg, red, blue); background: url(https://exemple.invalid/x)', 'unbalanced');
  refuses('linear-gradient(90deg, red, blue) , conic-gradient(red, blue)', 'unbalanced');
  refuses('linear-gradient(90deg, image-set(url(a.png) 1x), blue)', 'badColor');
  refuses('linear-gradient(90deg, var(--vol), blue)', 'badColor');

  // Ce qui est simplement cassé.
  refuses('', 'empty');
  refuses(null, 'empty');
  refuses('bonjour', 'notGradient');
  refuses('linear-gradient(90deg, red', 'notGradient');
  refuses('linear-gradient(90deg, red))', 'unbalanced');
  refuses('linear-gradient(90deg, red)', 'tooFewStops');
  refuses('linear-gradient(to nulle part, red, blue)', 'badAngle');
  refuses('conic-gradient(in cmyk, red, blue)', 'badSpace');
  refuses(`linear-gradient(90deg, ${'red, '.repeat(200)}blue)`, 'tooManyStops');
  refuses(`linear-gradient(90deg, red, ${'#'.repeat(LIMITS.css)})`, 'tooLong');
  refuses(`linear-gradient(90deg, red ${'9'.repeat(20)}% 1% 2%, blue)`, 'badStop');

  // Une imbrication profonde ne fait pas récurser le lecteur : elle est
  // refusée à la profondeur 5, quelle que soit la longueur de la chaîne.
  refuses(`linear-gradient(90deg, ${'rgb('.repeat(60)}${')'.repeat(60)}, blue)`, 'tooDeep');
});

test('parseGradient — un gros dégradé plausible reste instantané', () => {
  const stops = Array.from({ length: LIMITS.stops }, (_, i) => `#${(i * 7 % 16).toString(16).repeat(6)} ${(i * 100 / (LIMITS.stops - 1)).toFixed(1)}%`);
  const css = `linear-gradient(90deg, ${stops.join(', ')})`;
  const started = Date.now();
  const { model } = parseGradient(css);
  assert.equal(model.stops.length, LIMITS.stops);
  assert.ok(Date.now() - started < 500, 'la relecture ne doit pas figer l’onglet');
});

test('parseGradient — le modèle rendu est toujours formatable', () => {
  for (const css of [
    'linear-gradient(red, blue)',
    'radial-gradient(red, blue)',
    'conic-gradient(red, blue)',
    'linear-gradient(90deg, RED 0%, BLUE 100%)',
    'LINEAR-GRADIENT(90deg, red, blue)',
    'linear-gradient(   90deg   ,   red   ,   blue   )',
  ]) {
    const { model } = parseGradient(css);
    assert.match(formatGradient(model), /^(?:repeating-)?(?:linear|radial|conic)-gradient\(/);
    assert.ok(model.stops.length >= LIMITS.minStops);
  }
});
