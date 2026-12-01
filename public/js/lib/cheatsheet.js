/**
 * Aides-mémoire Git et expressions régulières.
 *
 * Le contenu est du JSON embarqué dans le dépôt : un fichier par aide-mémoire
 * et par langue, sous `cheatsheets/<fiche>.<langue>.js`. C'est du JSON et rien
 * d'autre — un objet littéral derrière un `export default` — parce que le
 * dépôt n'a pas d'étape de build et que l'application ne contacte personne :
 * un `.json` demanderait un `fetch`, là où l'ES module se charge par
 * `import()` et se relit tel quel sous Node dans les tests.
 *
 * Chaque fiche n'est importée qu'au premier besoin, et seulement dans la
 * langue affichée : ouvrir un autre outil ne charge rien d'ici.
 *
 * Tout ce qui est ici est pur et testé (`test/cheatsheet.test.js`) ; le rendu
 * vit dans `tools/cheatsheet.js`.
 */

export const SHEETS = ['git', 'regex'];
export const SHEET_LANGS = ['fr', 'en'];

/** Bornes de relecture. Les données sont les nôtres, mais un lecteur sans
    borne est un lecteur qu'on finira par nourrir avec autre chose. */
export const MAX_GROUPS = 32;
export const MAX_ENTRIES = 500;
export const MAX_FIELD = 400;
export const MAX_QUERY = 200;
export const MAX_TOKENS = 8;

/** Les champs lus, par aide-mémoire. Rien d'autre n'est recopié : une clé
    inattendue (`__proto__`, `constructor`…) n'entre jamais dans l'objet. */
const FIELDS = {
  git: { required: ['id', 'cmd', 'what'], optional: ['destroys', 'back'] },
  regex: { required: ['id', 'token', 'what', 'pattern', 'subject', 'match'], optional: ['flags'] },
};

const ID = /^[a-z0-9][a-z0-9-]{0,48}$/;

const str = (v) => (typeof v === 'string' ? v : null);

/** Minuscules sans accents : « réécrire » se trouve en tapant « reecrire ». */
export function normalize(text) {
  return String(text ?? '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/\s+/g, ' ').trim();
}

/**
 * Relit une fiche venue d'un module de données : structure, bornes, et rien
 * que les champs attendus. Lève plutôt que de rendre une fiche à moitié lue —
 * un aide-mémoire faux est pire qu'un aide-mémoire absent.
 */
export function validateSheet(raw, { sheet, lang } = {}) {
  if (!SHEETS.includes(sheet)) throw new Error(`fiche inconnue : ${sheet}`);
  if (!SHEET_LANGS.includes(lang)) throw new Error(`langue inconnue : ${lang}`);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('fiche illisible');
  if (raw.sheet !== sheet || raw.lang !== lang) throw new Error('fiche mal étiquetée');

  const groups = Array.isArray(raw.groups) ? raw.groups : null;
  if (!groups || groups.length === 0) throw new Error('fiche sans groupe');
  if (groups.length > MAX_GROUPS) throw new Error('trop de groupes');

  const spec = FIELDS[sheet];
  const seen = new Set();
  let count = 0;
  const out = [];

  for (const group of groups) {
    if (!group || typeof group !== 'object' || Array.isArray(group)) throw new Error('groupe illisible');
    const gid = str(group.id);
    if (!gid || !ID.test(gid)) throw new Error(`identifiant de groupe invalide : ${gid}`);
    if (seen.has(gid)) throw new Error(`groupe en double : ${gid}`);
    seen.add(gid);

    const entries = Array.isArray(group.entries) ? group.entries : null;
    if (!entries || entries.length === 0) throw new Error(`groupe vide : ${gid}`);

    const rows = [];
    for (const entry of entries) {
      if (++count > MAX_ENTRIES) throw new Error('trop de lignes');
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new Error('ligne illisible');
      const row = Object.create(null);
      for (const field of spec.required) {
        const value = str(entry[field]);
        if (!value || value.length > MAX_FIELD) throw new Error(`champ ${field} invalide dans ${gid}`);
        row[field] = value;
      }
      for (const field of spec.optional) {
        const value = str(entry[field]);
        if (value === null) continue;
        if (!value || value.length > MAX_FIELD) throw new Error(`champ ${field} invalide dans ${gid}`);
        row[field] = value;
      }
      if (!ID.test(row.id)) throw new Error(`identifiant de ligne invalide : ${row.id}`);
      if (seen.has(`${gid}/${row.id}`)) throw new Error(`ligne en double : ${row.id}`);
      seen.add(`${gid}/${row.id}`);
      row.sheet = sheet;
      row.group = gid;
      row.haystack = normalize(Object.values(row).join(' '));
      // Recopié dans un objet ordinaire : ce qui sort d'ici se manipule comme
      // n'importe quel objet de l'application, sans prototype emprunté.
      rows.push({ ...row });
    }
    out.push({ id: gid, sheet, entries: rows });
  }
  return { sheet, lang, groups: out, count };
}

/** Découpe une recherche en mots. Bornée des deux côtés : longueur du texte,
    et nombre de mots retenus. */
export function queryTokens(query) {
  const clean = normalize(String(query ?? '').slice(0, MAX_QUERY));
  if (!clean) return [];
  return clean.split(' ').filter(Boolean).slice(0, MAX_TOKENS);
}

/** Une ligne répond si elle porte *tous* les mots cherchés. */
export const entryMatches = (entry, tokens) => tokens.every((tok) => entry.haystack.includes(tok));

/**
 * Filtre une ou plusieurs fiches déjà relues. Rend des groupes de même forme,
 * les vides retirés, plus le compte de lignes retenues.
 */
export function filterSheets(sheets, query) {
  const tokens = queryTokens(query);
  const groups = [];
  let count = 0;
  for (const sheet of sheets) {
    if (!sheet) continue;
    for (const group of sheet.groups) {
      const entries = tokens.length ? group.entries.filter((e) => entryMatches(e, tokens)) : group.entries;
      if (!entries.length) continue;
      count += entries.length;
      groups.push({ id: group.id, sheet: sheet.sheet, entries });
    }
  }
  return { groups, count, tokens };
}

/** Ce que copie le bouton d'une ligne : la commande, ou le motif. */
export const copyText = (entry) => (entry?.sheet === 'regex' ? entry.pattern : entry?.cmd) ?? '';

/* ------------------------- Chargement à la demande ------------------------- */

const cache = new Map();

/**
 * Importe une fiche dans une langue. L'identifiant et la langue sont validés
 * contre les listes ci-dessus avant de toucher au chemin : rien de ce qui
 * vient de l'interface n'entre tel quel dans un `import()`.
 */
export function loadSheet(sheet, lang) {
  if (!SHEETS.includes(sheet)) return Promise.reject(new Error(`fiche inconnue : ${sheet}`));
  const use = SHEET_LANGS.includes(lang) ? lang : 'en';
  const key = `${sheet}.${use}`;
  if (!cache.has(key)) {
    cache.set(key, import(`./cheatsheets/${sheet}.${use}.js`)
      .then((m) => validateSheet(m.default, { sheet, lang: use }))
      .catch((e) => { cache.delete(key); throw e; }));
  }
  return cache.get(key);
}
