/* Découpage de l'accueil en sections. Uniquement des fonctions pures : ce qui
   décide quels outils sont affichés — donc ce qui peut silencieusement perdre
   une famille ou un favori — reste testable sans navigateur.

   Le filtre textuel n'est pas réimplémenté ici : c'est `search()` du catalogue,
   floue, pondérée et bilingue. */

import { TOOLS, CATEGORIES, search } from '../registry.js';

/** Identifiant de la section des favoris, distinct de toute famille. */
export const FAVORITES = 'favorites';

/**
 * Sections de l'accueil, dans l'ordre où elles s'écoulent en colonnes.
 * Les favoris passent en tête quand il y en a, comme dans la barre latérale ;
 * un outil favori apparaît donc deux fois, une fois là et une fois dans sa
 * famille — c'est voulu, la section des favoris est un raccourci, pas un tri.
 *
 * Les sections vides sont conservées : la barre d'onglets a besoin de leur
 * compte pour montrer qu'une famille existe mais ne contient rien qui
 * corresponde au filtre. C'est à l'affichage de les écarter du listing.
 *
 * @param {{query?: string, favorites?: string[]}} options
 * @returns {Array<{id: string, tools: object[]}>}
 */
export function homeSections({ query = '', favorites = [] } = {}) {
  const kept = new Set(search(query).map((tool) => tool.id));
  const sections = [];
  if (favorites.length) {
    sections.push({ id: FAVORITES, tools: TOOLS.filter((x) => favorites.includes(x.id) && kept.has(x.id)) });
  }
  for (const cat of CATEGORIES) {
    sections.push({ id: cat, tools: TOOLS.filter((x) => x.category === cat && kept.has(x.id)) });
  }
  return sections;
}

/** Restreint à une famille. Une famille vide (`''`) veut dire « toutes ». */
export const pickFamily = (sections, family) => (family ? sections.filter((s) => s.id === family) : sections);

/** Sections réellement affichables, c'est-à-dire non vides. */
export const nonEmpty = (sections) => sections.filter((s) => s.tools.length);

/** Outils affichés, à plat, dans l'ordre de parcours au clavier. */
export const flatten = (sections) => sections.flatMap((s) => s.tools);
