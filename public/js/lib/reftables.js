/**
 * Tables de référence du développeur : statuts HTTP, types MIME, signaux
 * POSIX, codes de sortie, ports bien connus, table ASCII et codes de touches.
 *
 * Le contenu est du JSON embarqué dans le dépôt : un fichier par table et par
 * langue, sous `reftables/<table>.<langue>.js`. C'est du JSON et rien d'autre
 * — un objet littéral derrière un `export default` — parce que le dépôt n'a
 * pas d'étape de build et que l'application ne contacte personne : un `.json`
 * demanderait un `fetch`, là où l'ES module se charge par `import()` et se
 * relit tel quel sous Node dans les tests.
 *
 * Chaque table n'est importée qu'au premier besoin, et seulement dans la
 * langue affichée : ouvrir un autre outil ne charge rien d'ici.
 *
 * Tout ce qui est ici est pur et testé (`test/reftables.test.js`) ; le rendu
 * vit dans `tools/ref-tables.js`.
 */

export const TABLES = ['http', 'mime', 'signal', 'exit', 'port', 'ascii', 'key'];
export const TABLE_LANGS = ['fr', 'en'];

/** Bornes de relecture. Les données sont les nôtres, mais un lecteur sans
    borne est un lecteur qu'on finira par nourrir avec autre chose. */
export const MAX_GROUPS = 16;
export const MAX_ROWS = 400;
export const MAX_FIELD = 300;
export const MAX_QUERY = 200;
export const MAX_TOKENS = 8;

/** Les champs lus, par table. Rien d'autre n'est recopié : une clé inattendue
    (`__proto__`, `constructor`…) n'entre jamais dans la ligne. `nums` liste
    les champs qui doivent être des entiers, pas du texte. */
const FIELDS = {
  http: { nums: ['code'], required: ['id', 'label', 'what'], optional: ['use'] },
  mime: { nums: [], required: ['id', 'type', 'ext', 'what'], optional: [] },
  signal: { nums: ['num'], required: ['id', 'name', 'action', 'what'], optional: [] },
  exit: { nums: [], required: ['id', 'code', 'name', 'what'], optional: [] },
  port: { nums: [], required: ['id', 'port', 'proto', 'name', 'what'], optional: [] },
  ascii: { nums: ['dec'], required: ['id', 'hex', 'oct', 'char', 'what'], optional: ['seq'] },
  key: { nums: ['keycode'], required: ['id', 'key', 'code', 'what'], optional: [] },
};

/** L'ordre des colonnes à l'écran. L'en-tête de chacune est traduit sous
    `reftables.col.<table>.<champ>` : « code » ne veut pas dire la même chose
    pour un statut HTTP et pour une touche du clavier. */
export const COLUMNS = {
  http: ['code', 'label', 'what', 'use'],
  mime: ['type', 'ext', 'what'],
  signal: ['num', 'name', 'action', 'what'],
  exit: ['code', 'name', 'what'],
  port: ['port', 'proto', 'name', 'what'],
  ascii: ['dec', 'hex', 'oct', 'char', 'seq', 'what'],
  key: ['key', 'code', 'keycode', 'what'],
};

/** Les colonnes rendues en chasse fixe : ce sont des valeurs qu'on recopie. */
export const MONO = new Set(['code', 'type', 'ext', 'num', 'name', 'port', 'dec', 'hex', 'oct', 'char', 'seq', 'key', 'keycode']);

/** Ce que copie le bouton d'une ligne : la valeur qu'on est venu chercher. */
const COPY_FIELD = {
  http: 'code', mime: 'type', signal: 'name', exit: 'code',
  port: 'port', ascii: 'char', key: 'code',
};

const ID = /^[a-z0-9][a-z0-9-]{0,48}$/;

const str = (v) => (typeof v === 'string' ? v : null);

/** Minuscules sans accents : « clé » se trouve en tapant « cle ». */
export function normalize(text) {
  return String(text ?? '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/\s+/g, ' ').trim();
}

/**
 * Relit une table venue d'un module de données : structure, bornes, et rien
 * que les champs attendus. Lève plutôt que de rendre une table à moitié lue —
 * une table de référence fausse est pire qu'une table absente.
 */
export function validateTable(raw, { table, lang } = {}) {
  if (!TABLES.includes(table)) throw new Error(`table inconnue : ${table}`);
  if (!TABLE_LANGS.includes(lang)) throw new Error(`langue inconnue : ${lang}`);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('table illisible');
  if (raw.table !== table || raw.lang !== lang) throw new Error('table mal étiquetée');

  const groups = Array.isArray(raw.groups) ? raw.groups : null;
  if (!groups || groups.length === 0) throw new Error('table sans groupe');
  if (groups.length > MAX_GROUPS) throw new Error('trop de groupes');

  const spec = FIELDS[table];
  const seen = new Set();
  let count = 0;
  const out = [];

  for (const group of groups) {
    if (!group || typeof group !== 'object' || Array.isArray(group)) throw new Error('groupe illisible');
    const gid = str(group.id);
    if (!gid || !ID.test(gid)) throw new Error(`identifiant de groupe invalide : ${gid}`);
    if (seen.has(gid)) throw new Error(`groupe en double : ${gid}`);
    seen.add(gid);

    const entries = Array.isArray(group.rows) ? group.rows : null;
    if (!entries || entries.length === 0) throw new Error(`groupe vide : ${gid}`);

    const rows = [];
    for (const entry of entries) {
      if (++count > MAX_ROWS) throw new Error('trop de lignes');
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new Error('ligne illisible');
      const row = Object.create(null);
      for (const name of spec.required) {
        const value = str(entry[name]);
        if (!value || value.length > MAX_FIELD) throw new Error(`champ ${name} invalide dans ${gid}`);
        row[name] = value;
      }
      for (const name of spec.nums) {
        const value = entry[name];
        if (!Number.isSafeInteger(value) || value < 0 || value > 65535) {
          throw new Error(`champ ${name} invalide dans ${gid}`);
        }
        row[name] = value;
      }
      for (const name of spec.optional) {
        const value = str(entry[name]);
        if (value === null) continue;
        if (!value || value.length > MAX_FIELD) throw new Error(`champ ${name} invalide dans ${gid}`);
        row[name] = value;
      }
      if (!ID.test(row.id)) throw new Error(`identifiant de ligne invalide : ${row.id}`);
      if (seen.has(`${gid}/${row.id}`)) throw new Error(`ligne en double : ${row.id}`);
      seen.add(`${gid}/${row.id}`);
      row.table = table;
      row.group = gid;
      row.haystack = normalize(Object.values(row).join(' '));
      // Recopié dans un objet ordinaire : ce qui sort d'ici se manipule comme
      // n'importe quel objet de l'application, sans prototype emprunté.
      rows.push({ ...row });
    }
    out.push({ id: gid, table, rows });
  }
  return { table, lang, groups: out, count };
}

/** Découpe une recherche en mots. Bornée des deux côtés : longueur du texte,
    et nombre de mots retenus. */
export function queryTokens(query) {
  const clean = normalize(String(query ?? '').slice(0, MAX_QUERY));
  if (!clean) return [];
  return clean.split(' ').filter(Boolean).slice(0, MAX_TOKENS);
}

/** Une ligne répond si elle porte *tous* les mots cherchés. */
export const rowMatches = (row, tokens) => tokens.every((tok) => row.haystack.includes(tok));

/**
 * Filtre une ou plusieurs tables déjà relues. Rend des groupes de même forme,
 * les vides retirés, plus le compte de lignes retenues.
 */
export function filterTables(tables, query) {
  const tokens = queryTokens(query);
  const groups = [];
  let count = 0;
  for (const table of tables) {
    if (!table) continue;
    for (const group of table.groups) {
      const rows = tokens.length ? group.rows.filter((r) => rowMatches(r, tokens)) : group.rows;
      if (!rows.length) continue;
      count += rows.length;
      groups.push({ id: group.id, table: table.table, rows });
    }
  }
  return { groups, count, tokens };
}

/** La valeur que copie le bouton d'une ligne : celle qu'on est venu chercher. */
export const copyText = (row) => {
  const name = COPY_FIELD[row?.table];
  return name ? String(row[name] ?? '') : '';
};

/* ------------------------- Chargement à la demande ------------------------- */

const cache = new Map();

/**
 * Importe une table dans une langue. L'identifiant et la langue sont validés
 * contre les listes ci-dessus avant de toucher au chemin : rien de ce qui
 * vient de l'interface n'entre tel quel dans un `import()`.
 */
export function loadTable(table, lang) {
  if (!TABLES.includes(table)) return Promise.reject(new Error(`table inconnue : ${table}`));
  const use = TABLE_LANGS.includes(lang) ? lang : 'en';
  const key = `${table}.${use}`;
  if (!cache.has(key)) {
    cache.set(key, import(`./reftables/${table}.${use}.js`)
      .then((m) => validateTable(m.default, { table, lang: use }))
      .catch((e) => { cache.delete(key); throw e; }));
  }
  return cache.get(key);
}
