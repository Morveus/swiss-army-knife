/* Présentation commune aux outils de la famille « Maths utiles ».

   Les dix outils partagent une grammaire d'affichage, et elle tient en trois
   pièces : un champ numérique persistant qui recalcule à la frappe, une grille
   de résultats nommés, et la ligne de formule sous le résultat — la règle de
   la famille étant qu'un calcul montre son opération, valeurs substituées.

   Rien ici ne calcule : tout ce qui a une réponse juste ou fausse vit dans
   `js/lib/`, où les tests l'atteignent. Ce module ne fait que du DOM, et il en
   fait par `createElement` et `textContent` : aucune donnée de l'utilisateur
   ne passe par une chaîne interprétée comme du balisage. */

import { h, field, copy } from './ui.js';
import { t, locale } from './i18n.js';
import { MAX_INPUT_LENGTH } from './lib/mathcore.js';
import { workbench } from './workbench.js';

/**
 * L'établi de la famille : les données à gauche, le résultat et sa formule à
 * droite, sans faire défiler la page.
 *
 *   const wb = mathWorkbench('ohm', {
 *     calcs: [
 *       { id: 'ohm', label: t('ohm.title'), tab: t('ohm.tab.ohm'), icon: 'calculator',
 *         inputs: [fields…], result: [grille, formule…] },
 *       …
 *     ],
 *     help: [note(…), note(t('math.privacy'))],
 *   });
 *   root.append(wb.el);
 *
 * Chaque calcul est un menu : ses champs dans le panneau de gauche, son
 * résultat dans la zone de droite, qui suit le menu ouvert. L'« Aide »
 * laisse en place le dernier résultat affiché. Un outil à un seul calcul
 * omet `tab` : son menu s'appelle « Entrée ». Sans `label`, la zone n'a pas
 * de titre. Un calcul sans `result` est un
 * menu de réglages partagés (la zone garde le résultat affiché) ; `extra`
 * ajoute de tels menus entre les calculs et l'aide. Un outil à modes (le
 * mode persisté dans son état) passe `onSelect` pour suivre le menu ouvert,
 * puis rouvre son mode par `wb.select(mode)`.
 */
export function mathWorkbench(id, { calcs, help = [], extra = [], actions = null, bar = null, railWidth = 330, onSelect = null }) {
  const multi = calcs.length > 1;
  const boxes = new Map();
  const stage = h('div.math-stage');
  for (const c of calcs) {
    if (!c.result) continue; // un menu de réglages partagés : pas de résultat propre
    const box = h('div.math-result', {},
      multi && c.label ? h('h3.math-result-title', { text: c.label }) : null,
      ...c.result.filter(Boolean));
    boxes.set(c.id, box);
    stage.append(box);
  }
  const show = (sectionId) => {
    if (!boxes.has(sectionId)) return;
    for (const [key, box] of boxes) box.hidden = key !== sectionId;
    onSelect?.(sectionId);
  };
  show(calcs.find((c) => c.result)?.id);
  const sections = [
    ...calcs.map((c) => ({
      id: c.id,
      label: c.tab || (multi ? c.label : t('wb.sec.input')),
      icon: c.icon || 'calculator',
      body: c.inputs.filter(Boolean),
    })),
    ...extra,
    { id: 'help', label: t('wb.sec.help'), icon: 'book', body: help.filter(Boolean) },
  ];
  const wb = workbench({ id, sections, actions, bar, stage, stageScroll: 'scroll', railWidth, onSelect: show });
  wb.el.classList.add('is-math');
  return wb;
}

/** Une grille de champs pour le panneau de l'établi. */
export const fieldGrid = (...cells) => h('div.math-fields', {}, ...cells.flat().filter(Boolean));

/** Un nombre lisible : la locale de l'interface, six décimales au plus. */
export function num(n, digits = 6) {
  if (n === null || n === undefined || !Number.isFinite(n)) return '-';
  return n.toLocaleString(locale(), { maximumFractionDigits: digits });
}

/** Un nombre à décimales fixes, pour les montants. */
export function money(n, digits = 2) {
  if (!Number.isFinite(n)) return '-';
  return n.toLocaleString(locale(), { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

/**
 * Une probabilité, écrite de façon lisible dans les deux régimes : en clair
 * quand elle est courante, en notation scientifique quand elle est minuscule —
 * et c'est justement là qu'un « 0 » serait un mensonge.
 */
export function probability(p) {
  if (!Number.isFinite(p)) return '-';
  if (p === 0) return '0';
  if (p >= 0.0001) return `${num(p * 100, 4)} %`;
  return `${p.toExponential(3)}`;
}

/**
 * Un champ numérique persistant. La valeur est écrite dans l'état au fil de la
 * frappe — il n'y a de bouton « enregistrer » nulle part dans l'application —
 * et le rendu est redéclenché à chaque touche.
 */
export function numInput(state, key, { label = '', placeholder = '', suffix = '', hint = '', onInput } = {}) {
  const input = h('input', {
    type: 'text',
    inputmode: 'decimal',
    spellcheck: 'false',
    autocomplete: 'off',
    maxlength: String(MAX_INPUT_LENGTH),
    placeholder,
    value: typeof state[key] === 'string' ? state[key] : '',
  });
  input.style.fontVariantNumeric = 'tabular-nums';
  input.addEventListener('input', () => { state[key] = input.value; onInput?.(); });

  let control = input;
  if (suffix) {
    input.style.flex = '1';
    input.style.minWidth = '0';
    control = h('div.row', { style: { gap: 'var(--sp-2)', alignItems: 'center', flexWrap: 'nowrap' } },
      input,
      h('span', { text: suffix, style: { color: 'var(--fg-muted)', fontWeight: '600', whiteSpace: 'nowrap' } }));
  }

  const el = label ? field(label, control, hint || undefined) : control;
  return { el, input, set: (v) => { input.value = v; state[key] = v; } };
}

/** Une case de résultat nommée : la valeur, et sous elle ce qu'elle est. */
export function stat(label, value, tone = '') {
  return h('div.stat', tone ? { dataset: { tone } } : {},
    h('div.stat-value', { text: value }),
    h('div.stat-label', { text: label }));
}

/** Une grille de cases de résultat. */
export const statGrid = (...cells) => h('div.grid3', {}, ...cells.flat().filter(Boolean));

/** Une pastille. */
export const chip = (text, kind = '') => h(`span.chip${kind ? `.${kind}` : ''}`, { text });

/**
 * La ligne de formule, avec son bouton de copie. C'est la règle de la
 * famille : un outil de calcul qui ne montre pas son opération demande une
 * confiance qu'il n'a pas méritée.
 */
export function formulaLine() {
  const code = h('code', {
    style: {
      display: 'block', fontSize: '13.5px', color: 'var(--fg-muted)',
      overflowWrap: 'anywhere', lineHeight: '1.55',
    },
  });
  const el = h('div.stack.tight', { style: { gap: '4px' } },
    h('div.row', { style: { justifyContent: 'space-between', alignItems: 'center', gap: 'var(--sp-2)' } },
      h('span', {
        text: t('math.formula'),
        style: {
          fontSize: '11.5px', letterSpacing: '.06em', textTransform: 'uppercase',
          color: 'var(--fg-dim)', fontWeight: '700',
        },
      }),
      h('button.btn.sm.ghost.icon', {
        type: 'button', icon: 'copy', title: t('ui.copy'),
        onclick: () => copy(code.textContent),
      })),
    code);
  return { el, set: (text) => { code.textContent = text || '-'; } };
}

/** Un bandeau d'erreur discret : le calcul n'a pas abouti, et on dit pourquoi. */
export function errorLine() {
  const el = h('p', { style: { margin: '0', fontSize: '13px', color: 'var(--warn, var(--fg-muted))' } });
  return {
    el,
    set: (text) => {
      el.textContent = text || '';
      el.style.display = text ? '' : 'none';
    },
  };
}

/** Une note de bas de carte : hypothèse, avertissement, ordre de grandeur. */
export const note = (text) => h('p.note', { text, style: { margin: '0' } });

/** Un tableau simple, construit nœud par nœud : aucune donnée ne passe en HTML. */
export function table(headers, rows) {
  const thead = h('thead', {}, h('tr', {}, ...headers.map((label) => h('th', {
    text: label,
    style: { textAlign: 'left', padding: '6px 10px', fontSize: '11.5px', color: 'var(--fg-dim)', whiteSpace: 'nowrap' },
  }))));
  const tbody = h('tbody', {}, ...rows.map((cells) => h('tr', {}, ...cells.map((c) => h('td', {
    text: String(c),
    style: { padding: '5px 10px', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' },
  })))));
  return h('div.scroll-x', {}, h('table', { style: { borderCollapse: 'collapse', width: '100%', fontSize: '13px' } }, thead, tbody));
}

/**
 * Nettoie l'état relu du stockage : ce qui en sort a pu être trafiqué. Les
 * valeurs à choix fermé sont ramenées dans leur domaine, les chaînes
 * tronquées, et tout le reste remis à vide.
 */
export function sanitizeState(state, enums = {}, { maxLength = MAX_INPUT_LENGTH } = {}) {
  for (const [key, allowed] of Object.entries(enums)) {
    if (!allowed.includes(state[key])) state[key] = allowed[0];
  }
  for (const key of Object.keys(state)) {
    if (Object.hasOwn(enums, key)) continue;
    if (typeof state[key] === 'boolean') continue;
    state[key] = typeof state[key] === 'string' ? state[key].slice(0, maxLength) : '';
  }
  return state;
}
