/* L'arbitrage du buzzer.

   Tout l'outil tient dans une décision : qui a touché en premier. Elle se
   prend sur l'horodatage que le navigateur pose sur l'événement pointeur, pas
   sur le moment où le gestionnaire s'exécute — un `Date.now()` dans le
   gestionnaire mesure quand la boucle d'événements a bien voulu s'en occuper,
   ce qui n'a rien à voir. Les tests fournissent donc les horodatages
   directement, y compris le cas que produit vraiment un écran : deux appuis à
   la même milliseconde. */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { arbitrate, clampZones, clampCountdown, zoneName, MIN_ZONES, MAX_ZONES, MAX_COUNTDOWN } from '../public/js/lib/buzzer.js';
import { TOOLS } from '../public/js/registry.js';
import { EN } from '../public/js/i18n/en.js';
import { FR } from '../public/js/i18n/fr.js';
import { setLang } from '../public/js/i18n.js';

setLang('fr');

test('arbitrate — le premier horodatage gagne, quel que soit l’ordre d’arrivée', () => {
  /* Les appuis sont donnés dans le désordre exprès : si l'arbitrage se faisait
     sur l'ordre du tableau — c'est-à-dire sur l'ordre où les gestionnaires ont
     tourné — la zone 2 gagnerait. */
  const r = arbitrate([
    { zone: 2, at: 1040.5 },
    { zone: 0, at: 1002.1 },
    { zone: 1, at: 1011.9 },
  ]);
  assert.equal(r.winner, 0);
  assert.equal(r.tie, false);
  assert.deepEqual(r.order.map((o) => o.zone), [0, 1, 2]);
  assert.deepEqual(r.order.map((o) => o.rank), [1, 2, 3]);
});

test('arbitrate — l’écart annoncé se compte depuis le premier appui', () => {
  const r = arbitrate([{ zone: 0, at: 90000 }, { zone: 1, at: 90040 }, { zone: 2, at: 90135 }]);
  assert.deepEqual(r.order.map((o) => o.delta), [0, 40, 135]);
  // Et non depuis l'origine de la page, qui ne dirait rien à une table.
  assert.notEqual(r.order[1].delta, 90040);
});

test('arbitrate — deux appuis à la même milliseconde sont un ex æquo, pas un vainqueur', () => {
  /* La résolution de `timeStamp` est volontairement grossie par les
     navigateurs : un écart réel de 0,3 ms peut revenir à 0. Trancher sur
     l'ordre d'arrivée reviendrait à laisser la boucle d'événements désigner le
     gagnant — on le dit plutôt. */
  const r = arbitrate([{ zone: 1, at: 500 }, { zone: 3, at: 500 }, { zone: 0, at: 520 }]);
  assert.equal(r.tie, true);
  assert.equal(r.winner, null);
  assert.deepEqual(r.tied.slice().sort(), [1, 3]);
  assert.deepEqual(r.order.map((o) => o.tied), [true, true, false]);
  assert.equal(r.order[2].zone, 0);
});

test('arbitrate — un ex æquo à trois est dit à trois', () => {
  const r = arbitrate([{ zone: 0, at: 10 }, { zone: 1, at: 10 }, { zone: 2, at: 10 }]);
  assert.equal(r.tie, true);
  assert.deepEqual(r.tied.slice().sort(), [0, 1, 2]);
});

test('arbitrate — marteler son buzzer n’achète pas une meilleure place', () => {
  const r = arbitrate([
    { zone: 1, at: 100 }, { zone: 1, at: 101 }, { zone: 1, at: 102 },
    { zone: 0, at: 105 },
  ]);
  assert.equal(r.order.length, 2, 'une zone n’apparaît qu’une fois');
  assert.equal(r.winner, 1);
  assert.deepEqual(r.order.map((o) => o.zone), [1, 0]);
});

test('arbitrate — les entrées douteuses sont écartées, pas interprétées', () => {
  const r = arbitrate([
    null, undefined, 'x', { zone: -1, at: 5 }, { zone: 1.5, at: 5 },
    { zone: 0, at: NaN }, { zone: 0, at: Infinity }, { zone: 0, at: 'tard' },
    { zone: 0, at: 10 },
  ]);
  assert.equal(r.order.length, 1);
  assert.equal(r.winner, 0);
  assert.deepEqual(arbitrate([]), { order: [], winner: null, tie: false, tied: [] });
  assert.deepEqual(arbitrate(null).order, []);
});

test('arbitrate — un horodatage à zéro reste un horodatage', () => {
  const r = arbitrate([{ zone: 0, at: 0 }, { zone: 1, at: 4 }]);
  assert.equal(r.winner, 0);
  assert.equal(r.order[1].delta, 4);
});

test('clampZones et clampCountdown — les bornes tiennent sur n’importe quoi', () => {
  assert.equal(clampZones(1), MIN_ZONES);
  assert.equal(clampZones(99), MAX_ZONES);
  assert.equal(clampZones('4'), 4);
  assert.equal(clampZones('bonjour'), 4, 'illisible : on retombe sur le défaut');
  // `null` se lit comme zéro, donc comme « moins que le minimum » : on borne.
  assert.equal(clampZones(null), MIN_ZONES);
  assert.equal(clampCountdown(-5), 0);
  assert.equal(clampCountdown(0), 0);
  assert.equal(clampCountdown(999), MAX_COUNTDOWN);
  assert.equal(clampCountdown('7'), 7);
  assert.equal(clampCountdown(undefined), 0);
});

test('zoneName — une zone sans nom porte sa lettre', () => {
  assert.equal(zoneName('  Rouge  ', 0), 'Rouge');
  assert.equal(zoneName('', 0), 'Zone A');
  assert.equal(zoneName('   ', 2), 'Zone C');
  assert.equal(zoneName(null, 1), 'Zone B');
  assert.equal(zoneName(42, 1), 'Zone B');
  assert.equal(zoneName('x'.repeat(200), 0).length, 24);
});

test('l’outil lit bien l’horodatage de l’événement, pas l’heure du gestionnaire', () => {
  const src = readFileSync(new URL('../public/js/tools/buzzer.js', import.meta.url), 'utf8');
  assert.match(src, /e\.timeStamp/, 'l’arbitrage doit venir de event.timeStamp');
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(code, /Date\.now\(\)/, 'un Date.now() dans le gestionnaire fausserait l’arbitrage');
});

test('registre et catalogues — l’outil est déclaré des deux côtés', () => {
  const tool = TOOLS.find((x) => x.id === 'buzzer');
  assert.ok(tool, 'buzzer manque au catalogue');
  assert.equal(tool.category, 'boardgames');
  for (const suffix of ['name', 'desc', 'keywords']) {
    assert.ok(EN[`tool.buzzer.${suffix}`]);
    assert.ok(FR[`tool.buzzer.${suffix}`]);
  }
});
