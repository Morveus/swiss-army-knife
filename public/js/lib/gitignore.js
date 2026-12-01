/**
 * Générateur de `.gitignore` : catalogue, fusion et déduplication.
 *
 * Les gabarits sont **embarqués dans le dépôt**, jamais récupérés en ligne :
 * l'application ne contacte personne, et un `.gitignore` composé hors ligne
 * doit l'être aussi en avion. Ils vivent sous `gitignore/<famille>.js`, un
 * fichier par famille, sous la forme d'un objet littéral derrière un
 * `export default` — c'est du JSON et rien d'autre, mais un module ES se
 * charge par `import()` sans `fetch` et se relit tel quel sous Node.
 *
 * Origine et licence des gabarits : ils reprennent la collection publique
 * `github/gitignore`, placée dans le domaine public sous CC0 1.0. La
 * procédure de mise à jour manuelle est décrite dans le README, section
 * « Générateur de .gitignore » — sans elle, les gabarits pourrissent en
 * silence.
 *
 * L'index (`INDEX`) reste ici, minuscule : la recherche et la sélection
 * fonctionnent sans avoir chargé la moindre règle. Seules les familles
 * réellement sélectionnées sont importées.
 *
 * Tout ce qui est ici est pur et testé (`test/gitignore.test.js`) ; le rendu
 * vit dans `tools/gitignore.js`.
 */

export const GROUPS = ['lang', 'framework', 'editor', 'system'];

/** Bornes de lecture. Les données sont les nôtres et la saisie ne l'est pas ;
    les deux passent par les mêmes bornes, parce qu'un état restauré du
    `localStorage` ou un bloc collé n'est pas plus sûr qu'un fichier déposé. */
export const LIMITS = {
  templates: 40,       // gabarits sélectionnables d'un coup
  rulesPerTemplate: 300,
  totalRules: 6000,
  line: 200,           // longueur d'une règle
  customChars: 20000,  // taille du bloc de règles personnelles
  customLines: 500,
  query: 100,
  tokens: 8,
};

/**
 * L'index du catalogue : identifiant, famille, nom affiché (un nom propre,
 * donc non traduit) et mots-clés de recherche. Aucune règle ici.
 */
export const INDEX = [
  /* ------------------------------- Langages ------------------------------- */
  { id: 'node', group: 'lang', name: 'Node', keywords: 'javascript js npm yarn pnpm bun' },
  { id: 'typescript', group: 'lang', name: 'TypeScript', keywords: 'ts tsc types' },
  { id: 'python', group: 'lang', name: 'Python', keywords: 'py pip venv poetry pytest' },
  { id: 'java', group: 'lang', name: 'Java', keywords: 'jvm class jar' },
  { id: 'kotlin', group: 'lang', name: 'Kotlin', keywords: 'jvm kt' },
  { id: 'scala', group: 'lang', name: 'Scala', keywords: 'jvm sbt' },
  { id: 'go', group: 'lang', name: 'Go', keywords: 'golang' },
  { id: 'rust', group: 'lang', name: 'Rust', keywords: 'cargo crate' },
  { id: 'c', group: 'lang', name: 'C', keywords: 'gcc object make' },
  { id: 'cpp', group: 'lang', name: 'C++', keywords: 'cxx gcc clang' },
  { id: 'csharp', group: 'lang', name: 'C#', keywords: 'dotnet net csproj visual studio' },
  { id: 'ruby', group: 'lang', name: 'Ruby', keywords: 'gem bundler rb' },
  { id: 'php', group: 'lang', name: 'PHP', keywords: 'composer' },
  { id: 'swift', group: 'lang', name: 'Swift', keywords: 'apple spm package' },
  { id: 'dart', group: 'lang', name: 'Dart', keywords: 'pub flutter' },
  { id: 'elixir', group: 'lang', name: 'Elixir', keywords: 'mix erlang beam' },
  { id: 'erlang', group: 'lang', name: 'Erlang', keywords: 'rebar beam otp' },
  { id: 'haskell', group: 'lang', name: 'Haskell', keywords: 'stack cabal ghc' },
  { id: 'perl', group: 'lang', name: 'Perl', keywords: 'cpan pl' },
  { id: 'r', group: 'lang', name: 'R', keywords: 'rstudio rdata statistiques' },
  { id: 'lua', group: 'lang', name: 'Lua', keywords: 'luarocks' },
  { id: 'zig', group: 'lang', name: 'Zig', keywords: 'cache build' },
  { id: 'tex', group: 'lang', name: 'TeX', keywords: 'latex bibtex pdflatex' },

  /* ------------------------------ Cadriciels ------------------------------ */
  { id: 'react', group: 'framework', name: 'React / Next.js', keywords: 'next vite jsx' },
  { id: 'vue', group: 'framework', name: 'Vue / Nuxt', keywords: 'nuxt vite' },
  { id: 'angular', group: 'framework', name: 'Angular', keywords: 'ng cli' },
  { id: 'svelte', group: 'framework', name: 'Svelte / SvelteKit', keywords: 'kit vite' },
  { id: 'astro', group: 'framework', name: 'Astro', keywords: 'statique site' },
  { id: 'django', group: 'framework', name: 'Django', keywords: 'python sqlite migrations' },
  { id: 'flask', group: 'framework', name: 'Flask', keywords: 'python instance' },
  { id: 'rails', group: 'framework', name: 'Ruby on Rails', keywords: 'ruby activerecord' },
  { id: 'laravel', group: 'framework', name: 'Laravel', keywords: 'php artisan' },
  { id: 'symfony', group: 'framework', name: 'Symfony', keywords: 'php composer' },
  { id: 'wordpress', group: 'framework', name: 'WordPress', keywords: 'php cms uploads' },
  { id: 'android', group: 'framework', name: 'Android', keywords: 'gradle apk java kotlin' },
  { id: 'flutter', group: 'framework', name: 'Flutter', keywords: 'dart mobile' },
  { id: 'unity', group: 'framework', name: 'Unity', keywords: 'jeu game csharp' },
  { id: 'godot', group: 'framework', name: 'Godot', keywords: 'jeu game gd' },
  { id: 'gradle', group: 'framework', name: 'Gradle', keywords: 'java build wrapper' },
  { id: 'maven', group: 'framework', name: 'Maven', keywords: 'java build pom' },
  { id: 'terraform', group: 'framework', name: 'Terraform', keywords: 'hcl tfstate infra' },
  { id: 'docker', group: 'framework', name: 'Docker', keywords: 'compose override' },
  { id: 'jekyll', group: 'framework', name: 'Jekyll', keywords: 'ruby statique site' },
  { id: 'hugo', group: 'framework', name: 'Hugo', keywords: 'go statique site' },

  /* -------------------------------- Éditeurs ------------------------------- */
  { id: 'vscode', group: 'editor', name: 'Visual Studio Code', keywords: 'vs code editeur' },
  { id: 'jetbrains', group: 'editor', name: 'JetBrains', keywords: 'intellij webstorm pycharm idea' },
  { id: 'vim', group: 'editor', name: 'Vim', keywords: 'neovim swap' },
  { id: 'emacs', group: 'editor', name: 'Emacs', keywords: 'elisp sauvegarde' },
  { id: 'sublime', group: 'editor', name: 'Sublime Text', keywords: 'workspace project' },
  { id: 'xcode', group: 'editor', name: 'Xcode', keywords: 'apple swift objective-c' },
  { id: 'eclipse', group: 'editor', name: 'Eclipse', keywords: 'java ide' },
  { id: 'zed', group: 'editor', name: 'Zed', keywords: 'editeur' },

  /* ------------------------------- Systèmes ------------------------------- */
  { id: 'macos', group: 'system', name: 'macOS', keywords: 'apple ds_store finder' },
  { id: 'windows', group: 'system', name: 'Windows', keywords: 'thumbs desktop microsoft' },
  { id: 'linux', group: 'system', name: 'Linux', keywords: 'corbeille trash fuse' },
  { id: 'archives', group: 'system', name: 'Archives', keywords: 'zip tar gz rar 7z' },
  { id: 'backup', group: 'system', name: 'Fichiers temporaires', keywords: 'backup bak tmp swap sauvegarde' },
  { id: 'dotenv', group: 'system', name: 'dotenv / direnv', keywords: 'env secrets environnement' },
];

const BY_ID = new Map(INDEX.map((entry) => [entry.id, entry]));

export const templateById = (id) => BY_ID.get(id) ?? null;
export const templatesOfGroup = (group) => INDEX.filter((entry) => entry.group === group);

/* -------------------------------- Recherche -------------------------------- */

/** Minuscules sans accents : « éditeur » se trouve en tapant « editeur ». */
export function normalize(text) {
  return String(text ?? '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/\s+/g, ' ').trim();
}

const HAY = new Map(INDEX.map((e) => [e.id, normalize(`${e.id} ${e.name} ${e.keywords}`)]));

/** Découpe une recherche en mots, bornée en longueur comme en nombre. */
export function queryTokens(query) {
  const clean = normalize(String(query ?? '').slice(0, LIMITS.query));
  if (!clean) return [];
  return clean.split(' ').filter(Boolean).slice(0, LIMITS.tokens);
}

/** Les gabarits qui portent *tous* les mots cherchés, dans l'ordre du catalogue. */
export function searchTemplates(query, { group = 'all' } = {}) {
  const tokens = queryTokens(query);
  return INDEX.filter((entry) => {
    if (group !== 'all' && entry.group !== group) return false;
    const hay = HAY.get(entry.id) ?? '';
    return tokens.every((tok) => hay.includes(tok));
  });
}

/**
 * Remet une sélection en ordre de catalogue, sans doublon, bornée, et purgée
 * de ce qui n'existe pas. C'est le filtre par lequel passe tout ce qui vient
 * du `localStorage` : une sélection restaurée n'est pas une sélection sûre.
 */
export function sanitizeSelection(ids) {
  const wanted = new Set();
  if (Array.isArray(ids)) {
    for (const id of ids) {
      if (typeof id !== 'string') continue;
      if (BY_ID.has(id)) wanted.add(id);
      if (wanted.size >= LIMITS.templates) break;
    }
  }
  return INDEX.filter((entry) => wanted.has(entry.id)).map((entry) => entry.id);
}

/** Les familles qu'il faut avoir chargées pour composer cette sélection. */
export const groupsNeeded = (ids) =>
  [...new Set(sanitizeSelection(ids).map((id) => BY_ID.get(id).group))];

/* ------------------------------- Les données ------------------------------- */

/** Une règle : une ligne, sans caractère de contrôle, bornée en longueur. */
const RULE = /^[^\u0000-\u001f\u007f]{1,200}$/;
const ID = /^[a-z0-9][a-z0-9-]{0,32}$/;

/**
 * Relit un module de gabarits : structure, bornes, et rien que les champs
 * attendus. Lève plutôt que de rendre une famille à moitié lue — un gabarit
 * tronqué produirait un `.gitignore` faux, c'est-à-dire des fichiers publiés
 * par erreur.
 */
export function validateGroupModule(raw, group) {
  if (!GROUPS.includes(group)) throw new Error(`famille inconnue : ${group}`);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('famille illisible');
  if (raw.group !== group) throw new Error('famille mal étiquetée');

  const templates = Array.isArray(raw.templates) ? raw.templates : null;
  if (!templates || templates.length === 0) throw new Error('famille sans gabarit');

  // Une Map, pas un objet littéral : aucune clé venue des données ne peut
  // atteindre un prototype (`__proto__`, `constructor`, `prototype`).
  const out = new Map();
  const expected = new Set(templatesOfGroup(group).map((e) => e.id));

  for (const entry of templates) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new Error('gabarit illisible');
    const id = typeof entry.id === 'string' ? entry.id : '';
    if (!ID.test(id)) throw new Error(`identifiant de gabarit invalide : ${id}`);
    if (!expected.has(id)) throw new Error(`gabarit hors index : ${id}`);
    if (out.has(id)) throw new Error(`gabarit en double : ${id}`);

    const rules = Array.isArray(entry.rules) ? entry.rules : null;
    if (!rules || rules.length === 0) throw new Error(`gabarit sans règle : ${id}`);
    if (rules.length > LIMITS.rulesPerTemplate) throw new Error(`gabarit trop long : ${id}`);

    const clean = [];
    const seen = new Set();
    for (const rule of rules) {
      if (typeof rule !== 'string' || !RULE.test(rule) || rule.trim() !== rule) {
        throw new Error(`règle invalide dans ${id}`);
      }
      if (seen.has(rule)) throw new Error(`règle en double dans ${id} : ${rule}`);
      seen.add(rule);
      clean.push(rule);
    }
    out.set(id, clean);
  }

  for (const id of expected) {
    if (!out.has(id)) throw new Error(`gabarit manquant dans ${group} : ${id}`);
  }
  return out;
}

/* -------------------------- Chargement à la demande -------------------------- */

const cache = new Map();

/**
 * Importe une famille de gabarits. Le nom est validé contre `GROUPS` avant de
 * toucher au chemin : rien de ce qui vient de l'interface n'entre tel quel
 * dans un `import()`.
 */
export function loadGroup(group) {
  if (!GROUPS.includes(group)) return Promise.reject(new Error(`famille inconnue : ${group}`));
  if (!cache.has(group)) {
    cache.set(group, import(`./gitignore/${group}.js`)
      .then((m) => validateGroupModule(m.default, group))
      .catch((e) => { cache.delete(group); throw e; }));
  }
  return cache.get(group);
}

/* ------------------------------ Règles saisies ------------------------------ */

/** Caractères de contrôle, retirés avant toute chose : une règle est une ligne. */
const CONTROL = /[\u0000-\u001f\u007f]/g;

/**
 * Relit le bloc de règles personnelles. Ce qui est collé ici peut être
 * n'importe quoi : la lecture est bornée en caractères, en lignes et en
 * longueur de ligne, les caractères de contrôle sont retirés, et rien n'est
 * jamais utilisé comme clé d'objet.
 */
export function parseCustomRules(text) {
  const whole = String(text ?? '');
  const source = whole.slice(0, LIMITS.customChars);
  let truncated = source.length < whole.length;
  const out = [];
  for (const rawLine of source.split(/\r?\n/)) {
    if (out.length >= LIMITS.customLines) { truncated = true; break; }
    const line = rawLine.replace(CONTROL, '').replace(/\t/g, ' ').trim();
    if (!line) continue;
    out.push(line.length > LIMITS.line ? line.slice(0, LIMITS.line) : line);
  }
  return { rules: out, truncated };
}

/* --------------------------------- Fusion --------------------------------- */

const isComment = (line) => line.startsWith('#');

const oneLine = (value) => String(value ?? '')
  .replace(CONTROL, ' ').replace(/\s+/g, ' ').slice(0, LIMITS.line).trim();

/**
 * Fusionne des sections en un `.gitignore`.
 *
 * `sections` : `[{ title, rules }]`, dans l'ordre voulu. Les titres et les
 * lignes d'en-tête viennent de l'appelant, donc du catalogue de traduction :
 * cette fonction ne connaît aucune langue.
 *
 * Déduplication : une règle déjà écrite plus haut n'est pas réécrite, quelle
 * que soit la section. Les commentaires, eux, ne se dédupliquent pas — ils ne
 * changent rien à ce que git ignore. Une section entièrement dédupliquée
 * disparaît du fichier, en-tête compris : un titre suivi de rien n'apprend
 * rien à personne.
 */
export function mergeSections(sections, { header = [] } = {}) {
  const lines = [];
  for (const line of (Array.isArray(header) ? header : []).slice(0, 8)) {
    lines.push(`# ${oneLine(line)}`);
  }

  const seen = new Set();
  const report = [];
  let total = 0;
  let duplicates = 0;
  let capped = false;

  for (const section of Array.isArray(sections) ? sections : []) {
    const title = oneLine(section?.title) || '…';
    const rules = Array.isArray(section?.rules) ? section.rules : [];
    const kept = [];
    for (const rule of rules) {
      if (typeof rule !== 'string') continue;
      const line = rule.replace(CONTROL, '').trim();
      if (!line) continue;
      if (isComment(line)) { kept.push(line.slice(0, LIMITS.line)); continue; }
      if (seen.has(line)) { duplicates += 1; continue; }
      if (total >= LIMITS.totalRules) { capped = true; break; }
      seen.add(line);
      total += 1;
      kept.push(line.slice(0, LIMITS.line));
    }
    report.push({ title, kept: kept.length, dropped: rules.length - kept.length });
    if (kept.length) {
      if (lines.length) lines.push('');
      lines.push(`# --- ${title} ---`, ...kept);
    }
    if (capped) break;
  }

  const text = lines.length ? `${lines.join('\n')}\n` : '';
  return { text, sections: report, rules: total, duplicates, capped };
}

/**
 * Le fichier complet, depuis une sélection et les familles déjà chargées.
 *
 * `loaded` : `Map<famille, Map<id, règles>>`. `header` et `customTitle` sont
 * les textes traduits fournis par l'interface.
 */
export function buildGitignore(ids, { loaded, custom = '', header = [], customTitle = 'Custom' } = {}) {
  const selection = sanitizeSelection(ids);
  const sections = [];
  const missing = [];
  for (const id of selection) {
    const entry = BY_ID.get(id);
    // `loaded` vient de l'appelant : on n'en attend rien d'autre que des Map.
    const bank = loaded instanceof Map ? loaded.get(entry.group) : null;
    const rules = bank instanceof Map ? bank.get(id) : null;
    if (!rules) { missing.push(id); continue; }
    sections.push({ title: entry.name, rules });
  }
  const { rules: customRules, truncated } = parseCustomRules(custom);
  if (customRules.length) sections.push({ title: customTitle, rules: customRules });

  const merged = mergeSections(sections, { header });
  return { ...merged, selection, missing, customCount: customRules.length, truncated };
}

/** Le nom du fichier téléchargé : toujours celui-ci, jamais rien de saisi. */
export const FILENAME = '.gitignore';
