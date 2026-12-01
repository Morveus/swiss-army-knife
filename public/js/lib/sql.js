/* Mise en forme d'une requête SQL. Un formateur de texte, rien d'autre : le
   module ne comprend pas le SQL, il le découpe et le réindente. Aucune requête
   n'est exécutée, aucun sens n'est prêté aux identifiants, et le texte rendu
   n'est jamais réinterprété.

   Tout est pur : le tokeniseur fait une seule passe, sans récursion, avec des
   bornes explicites sur la taille de l'entrée, le nombre de jetons et la
   profondeur d'imbrication. Une requête tronquée — chaîne jamais refermée,
   commentaire de bloc laissé ouvert, parenthèse orpheline — se formate quand
   même : le jeton court jusqu'à la fin du texte et la boucle se termine. */

/** Bornes. Une entrée hostile ne doit ni figer l'onglet ni épuiser la mémoire ;
    au-delà, on refuse proprement plutôt que de ramer. */
export const LIMITS = {
  input: 400000,     // caractères acceptés
  tokens: 200000,    // jetons produits
  depth: 64,         // parenthèses ou CASE réellement imbriqués
  indent: 32,        // niveaux d'indentation effectivement écrits
};

export const DIALECTS = ['standard', 'postgres', 'mysql', 'sqlite'];
export const KEYWORD_CASES = ['upper', 'lower', 'preserve'];

/* --------------------------------- Lexique -------------------------------- */

/* Mots réservés communs. La liste ne sert qu'à deux choses : la casse des
   mots-clés et leur coloration. Un mot absent reste un identifiant, ce qui est
   sans conséquence sur la structure du texte produit. */
const STANDARD = `
ABS ADD ALL ALTER AND ANY ARRAY AS ASC AT AUTHORIZATION AVG BEGIN BETWEEN BIGINT
BINARY BIT BOOLEAN BOTH BY CALL CASCADE CASE CAST CHAR CHARACTER CHECK COALESCE
COLLATE COLUMN COMMIT CONSTRAINT CONVERT COUNT CREATE CROSS CUBE CURRENT
CURRENT_DATE CURRENT_TIME CURRENT_TIMESTAMP CURRENT_USER CURSOR CYCLE DATE DAY
DEALLOCATE DEC DECIMAL DECLARE DEFAULT DELETE DENSE_RANK DESC DESCRIBE DISTINCT
DOUBLE DROP EACH ELSE END ESCAPE EXCEPT EXECUTE EXISTS EXP EXTERNAL EXTRACT
FALSE FETCH FILTER FIRST FIRST_VALUE FLOAT FOLLOWING FOR FOREIGN FROM FULL
FUNCTION GRANT GROUP GROUPING HAVING HOUR IDENTITY IF IN INDEX INNER INOUT
INSERT INT INTEGER INTERSECT INTERVAL INTO IS JOIN KEY LAG LANGUAGE LARGE LAST
LAST_VALUE LATERAL LEAD LEADING LEFT LENGTH LEVEL LIKE LIMIT LOCAL LOWER MATCH
MAX MERGE MIN MINUTE MOD MONTH NATURAL NCHAR NEW NEXT NO NOT NTH_VALUE NTILE
NULL NULLIF NULLS NUMERIC OF OFFSET OLD ON ONLY OPEN OR ORDER OUT OUTER OVER
OVERLAPS PARTITION PERCENT_RANK PLACING POSITION PRECEDING PRECISION PREPARE
PRIMARY PROCEDURE RANGE RANK REAL RECURSIVE REFERENCES RELEASE RENAME REPLACE
RESTRICT RETURN RETURNING RETURNS REVOKE RIGHT ROLLBACK ROLLUP ROUND ROW
ROW_NUMBER ROWS SAVEPOINT SCHEMA SECOND SELECT SESSION_USER SET SETS SIMILAR
SMALLINT SOME SQRT START STATIC SUBSTRING SUM SYMMETRIC TABLE TEMPORARY THEN
TIES TIME TIMESTAMP TO TRAILING TRANSACTION TRIGGER TRIM TRUE TRUNCATE TYPE
UNBOUNDED UNION UNIQUE UNKNOWN UNNEST UPDATE UPPER USAGE USER USING VALUE VALUES
VARCHAR VARYING VIEW WHEN WHERE WHILE WINDOW WITH WITHIN WITHOUT YEAR ZONE
`;

const EXTRA = {
  standard: '',
  postgres: `
    ANALYZE CONCURRENTLY CONFLICT COPY CTID DO EXCLUDED EXPLAIN GENERATED ILIKE
    INHERITS JSONB MATERIALIZED NOTHING NOWAIT OIDS OWNER PLPGSQL REFRESH
    REINDEX RESET SEQUENCE SERIAL STORED TABLESAMPLE TEXT TSQUERY TSVECTOR
    UNLOGGED UUID VACUUM VARIADIC XML
  `,
  mysql: `
    AUTO_INCREMENT BLOB CHANGE CHARSET COLLATION DATABASE DATABASES DATETIME
    DELAYED DIV DUPLICATE ENGINE ENUM EXPLAIN FIELDS FULLTEXT HIGH_PRIORITY
    IGNORE INDEXES KEYS KILL LOCK LONGBLOB LONGTEXT MEDIUMINT MEDIUMTEXT MODIFY
    OPTIMIZE REGEXP RLIKE SEPARATOR SHOW SIGNED SPATIAL STRAIGHT_JOIN TEXT
    TINYINT TINYTEXT UNLOCK UNSIGNED USE XOR ZEROFILL
  `,
  sqlite: `
    ABORT ATTACH AUTOINCREMENT BLOB CONFLICT DEFERRED DETACH EXCLUSIVE EXPLAIN
    FAIL GLOB IMMEDIATE INDEXED INSTEAD ISNULL NOTNULL PRAGMA RAISE REGEXP
    REINDEX TEMP TEXT VACUUM VIRTUAL
  `,
};

const wordSet = (text) => new Set(text.split(/\s+/).filter(Boolean));

/* Un Map figé, construit une fois au chargement et jamais depuis une entrée :
   rien ici n'est indexé par une clé venue de l'utilisateur, donc rien n'ouvre
   la porte à une pollution de prototype. */
const KEYWORDS = new Map(DIALECTS.map((d) => [d, wordSet(`${STANDARD} ${EXTRA[d]}`)]));

export const normalizeDialect = (d) => (KEYWORDS.has(d) ? d : 'standard');

/** Les mots réservés d'un dialecte, en majuscules. */
export const keywords = (dialect) => KEYWORDS.get(normalizeDialect(dialect));

const isKeyword = (word, dialect) => keywords(dialect).has(word.toUpperCase());

/** Refus borné. Le message est une clé i18n, jamais une phrase en dur. */
export class SqlLimitError extends Error {
  constructor(key, params = {}) {
    super(key);
    this.name = 'SqlLimitError';
    this.key = key;
    this.params = params;
  }
}

/* -------------------------------- Tokeniseur ------------------------------- */

/* Opérateurs de plus d'un caractère, les plus longs d'abord : sans cet ordre,
   `<=` se lirait `<` puis `=`. */
const OPERATORS = [
  '!~~*', '<=>', '->>', '#>>', '!~*', '~~*', '<<=', '>>=', '||/',
  '::', '<>', '!=', '<=', '>=', '||', '->', '#>', '<@', '@>', '<<', '>>',
  ':=', '=>', '!~', '~*', '&&', '^@', '|/', '@@',
];

const SPACE = new Set([' ', '\t', '\n', '\r', '\f', '']);
const isDigit = (c) => c >= '0' && c <= '9';
const WORD_START = /[A-Za-z_À-￿]/;
const WORD_PART = /[A-Za-z0-9_$#À-￿]/;

/**
 * Découpe le texte en jetons. Chaque jeton porte son texte d'origine intact :
 * recoller les `value` bout à bout rend exactement l'entrée.
 *
 * Types : `ws`, `comment`, `string`, `ident`, `number`, `word`, `param`,
 * `punct`. Les jetons `string`, `ident` et `comment` ne sont jamais réécrits.
 */
export function tokenize(sql, dialect = 'standard') {
  const src = String(sql ?? '');
  if (src.length > LIMITS.input) throw new SqlLimitError('sql.err.tooLong', { max: LIMITS.input });

  const d = normalizeDialect(dialect);
  const backtick = d === 'mysql' || d === 'sqlite';
  const bracket = d === 'sqlite';
  const doubleIsString = d === 'mysql';        // sans ANSI_QUOTES, "…" est une chaîne
  const backslashEscapes = d === 'mysql';

  const out = [];
  const n = src.length;
  let i = 0;

  const push = (type, value, extra) => {
    if (out.length >= LIMITS.tokens) throw new SqlLimitError('sql.err.tooManyTokens', { max: LIMITS.tokens });
    out.push(extra ? { type, value, ...extra } : { type, value });
  };

  /* Chaque tour consomme au moins un caractère : `i` croît strictement, la
     boucle se termine donc toujours sur une entrée bornée. */
  while (i < n) {
    const start = i;
    const c = src[i];

    if (SPACE.has(c)) {
      while (i < n && SPACE.has(src[i])) i++;
      push('ws', src.slice(start, i));
      continue;
    }

    // Commentaire en ligne : -- … et, sous MySQL, # …
    if ((c === '-' && src[i + 1] === '-') || (d === 'mysql' && c === '#')) {
      while (i < n && src[i] !== '\n') i++;
      push('comment', src.slice(start, i), { block: false });
      continue;
    }

    // Commentaire en bloc ; non refermé, il court jusqu'à la fin.
    if (c === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2);
      i = end === -1 ? n : end + 2;
      push('comment', src.slice(start, i), { block: true, unterminated: end === -1 });
      continue;
    }

    // Chaîne citée en dollar de PostgreSQL : $$…$$ ou $étiquette$…$étiquette$.
    if (c === '$' && d === 'postgres') {
      const tag = /^\$(?:[A-Za-z_À-￿][A-Za-z0-9_À-￿]*)?\$/.exec(src.slice(i, i + 130));
      if (tag) {
        const end = src.indexOf(tag[0], i + tag[0].length);
        i = end === -1 ? n : end + tag[0].length;
        push('string', src.slice(start, i), { dollar: true, unterminated: end === -1 });
        continue;
      }
    }

    // Chaîne littérale, préfixée ou non : E'…', N'…', X'…', B'…'.
    const prefixed = /^[eEnNbBxX]'/.test(src.slice(i, i + 2));
    if (c === "'" || prefixed) {
      const escapes = backslashEscapes || (prefixed && (c === 'e' || c === 'E'));
      let j = i + (prefixed ? 2 : 1);
      let unterminated = true;
      while (j < n) {
        if (escapes && src[j] === '\\') { j += 2; continue; }
        if (src[j] === "'") {
          if (src[j + 1] === "'") { j += 2; continue; }     // '' : apostrophe échappée
          j++; unterminated = false; break;
        }
        j++;
      }
      i = Math.min(j, n);
      push('string', src.slice(start, i), { unterminated });
      continue;
    }

    // Identifiant cité.
    if (c === '"' || (backtick && c === '`') || (bracket && c === '[')) {
      const close = c === '[' ? ']' : c;
      let j = i + 1;
      let unterminated = true;
      while (j < n) {
        if (src[j] === close) {
          if (close !== ']' && src[j + 1] === close) { j += 2; continue; }
          j++; unterminated = false; break;
        }
        j++;
      }
      i = Math.min(j, n);
      push(c === '"' && doubleIsString ? 'string' : 'ident', src.slice(start, i), { unterminated });
      continue;
    }

    // Nombre.
    if (isDigit(c) || (c === '.' && isDigit(src[i + 1]))) {
      const m = /^(?:0[xX][0-9a-fA-F]+|\d+(?:\.\d*)?(?:[eE][+-]?\d+)?|\.\d+(?:[eE][+-]?\d+)?)/.exec(src.slice(i, i + 64));
      i += m ? m[0].length : 1;
      push('number', src.slice(start, i));
      continue;
    }

    // Paramètre lié : ?, ?3, $1, :nom, @var. Jamais interprété, jamais résolu.
    if (c === '?' || (c === '$' && isDigit(src[i + 1]))
        || (c === ':' && src[i + 1] !== ':' && WORD_START.test(src[i + 1] || ''))
        || (c === '@' && WORD_START.test(src[i + 1] || ''))) {
      i++;
      while (i < n && WORD_PART.test(src[i])) i++;
      push('param', src.slice(start, i));
      continue;
    }

    // Mot : mot-clé ou identifiant nu.
    if (WORD_START.test(c)) {
      while (i < n && WORD_PART.test(src[i])) i++;
      push('word', src.slice(start, i));
      continue;
    }

    // Opérateur ou ponctuation.
    const rest = src.slice(i, i + 4);
    const op = OPERATORS.find((o) => rest.startsWith(o));
    i += op ? op.length : 1;
    push('punct', src.slice(start, i));
  }

  return out;
}

/* ------------------------------- Coloration -------------------------------- */

/* Ce que l'interface peint. Une fonction pure qui rend des morceaux
   `{ kind, text }` : l'affichage se contente d'un `createElement` par morceau
   et d'un `textContent`. Rien n'est jamais interprété comme du HTML. */
export function highlight(sql, dialect = 'standard') {
  const d = normalizeDialect(dialect);
  const out = [];
  for (const tok of tokenize(sql, d)) {
    const kind = kindOf(tok, d);
    const last = out[out.length - 1];
    if (last && last.kind === kind) last.text += tok.value;    // moins de nœuds à peindre
    else out.push({ kind, text: tok.value });
  }
  return out;
}

function kindOf(tok, dialect) {
  switch (tok.type) {
    case 'comment': return 'comment';
    case 'string': return 'string';
    case 'number': return 'number';
    case 'param': return 'param';
    case 'punct': return 'punct';
    case 'word': return isKeyword(tok.value, dialect) ? 'keyword' : 'ident';
    default: return 'ident';                                   // ident cité, espaces
  }
}

/* -------------------------------- Formatage -------------------------------- */

/* Mots-clés qui ouvrent une clause, donc une nouvelle ligne au niveau courant. */
const CLAUSES = new Set([
  'SELECT', 'FROM', 'WHERE', 'HAVING', 'WINDOW', 'RETURNING', 'VALUES', 'SET',
  'LIMIT', 'OFFSET', 'FETCH', 'WITH', 'GROUP', 'ORDER',
  'INSERT', 'UPDATE', 'DELETE', 'CREATE', 'ALTER', 'DROP', 'TRUNCATE',
]);
const SET_OPS = new Set(['UNION', 'EXCEPT', 'INTERSECT']);
const JOIN_MODS = new Set(['INNER', 'LEFT', 'RIGHT', 'FULL', 'CROSS', 'NATURAL', 'OUTER', 'LATERAL']);
/* Parenthèse qui mérite son propre bloc indenté : celle d'une sous-requête. */
const BLOCK_OPENERS = new Set(['SELECT', 'WITH', 'VALUES', 'INSERT', 'UPDATE', 'DELETE']);

/* Après ces mots-clés, la parenthèse est un groupe et prend une espace ; après
   tout autre mot elle est un appel de fonction et se colle (`count(*)`). */
const SPACE_BEFORE_PAREN = new Set([
  'ALL', 'AND', 'ANY', 'AS', 'BETWEEN', 'BY', 'CASE', 'CHECK', 'DEFAULT',
  'DELETE', 'DISTINCT', 'ELSE', 'EXCEPT', 'EXISTS', 'FILTER', 'FROM', 'GROUP',
  'HAVING', 'IN', 'INSERT', 'INTERSECT', 'INTO', 'IS', 'JOIN', 'KEY', 'LATERAL',
  'LIKE', 'LIMIT', 'NOT', 'OFFSET', 'ON', 'OR', 'ORDER', 'OVER', 'PARTITION',
  'PRIMARY', 'REFERENCES', 'RETURNING', 'SELECT', 'SET', 'SOME', 'TABLE',
  'THEN', 'UNION', 'UNIQUE', 'UPDATE', 'USING', 'VALUES', 'WHEN', 'WHERE',
  'WITH', 'WITHIN',
]);

const NO_SPACE_BEFORE = new Set([',', ';', ')', ']', '.', '::']);
const NO_SPACE_AFTER = new Set(['(', '[', '.', '::']);

const applyCase = (word, mode) => (mode === 'upper' ? word.toUpperCase() : mode === 'lower' ? word.toLowerCase() : word);

const readOptions = (opts) => ({
  dialect: normalizeDialect(opts.dialect),
  unit: opts.tabs ? '\t' : ' '.repeat(Number.isFinite(opts.indent) ? Math.min(8, Math.max(0, Math.trunc(opts.indent))) : 2),
  kwCase: KEYWORD_CASES.includes(opts.keywordCase) ? opts.keywordCase : 'upper',
});

/** Table des jetons signifiants suivants, en une passe : `next[k]` est l'indice
    du premier jeton après `k` qui n'est ni une espace ni un commentaire. */
function nextSignificant(toks) {
  const next = new Array(toks.length).fill(-1);
  let seen = -1;
  for (let k = toks.length - 1; k >= 0; k--) {
    next[k] = seen;
    const t = toks[k].type;
    if (t !== 'ws' && t !== 'comment') seen = k;
  }
  return next;
}

/**
 * Réindente une requête.
 *
 * @param {string} sql texte quelconque, réputé hostile
 * @param {{dialect?:string, indent?:number, tabs?:boolean, keywordCase?:string}} opts
 * @returns {string}
 */
export function format(sql, opts = {}) {
  const { dialect, unit, kwCase } = readOptions(opts);
  const toks = tokenize(sql, dialect);
  const next = nextSignificant(toks);

  const lines = [];
  let buf = '';
  let ind = 0;
  const pad = (level) => unit.repeat(Math.min(LIMITS.indent, Math.max(0, level)));
  const flush = () => { if (buf) lines.push(pad(ind) + buf); buf = ''; };
  const br = (level) => { flush(); ind = level; };

  let clause = 0;          // niveau des mots-clés de clause
  let list = 1;            // niveau des éléments d'une liste (après une virgule)
  let cond = 1;            // niveau des conjonctions (AND / OR / ON)
  let inline = 0;          // parenthèses gardées sur une seule ligne
  let between = 0;         // BETWEEN … AND … en cours : ce AND-là ne coupe pas
  let columnList = false;  // la prochaine parenthèse est celle d'un CREATE TABLE
  let creating = false;    // un CREATE est en cours : le TABLE qui suit est le sien
  const parens = [];       // { block, base, saved }
  const cases = [];        // CASE … END ouverts : { base }

  let prev = '';           // texte du dernier jeton signifiant émis
  let prevType = '';       // son type
  let prevWord = '';       // s'il s'agissait d'un mot, sa forme majuscule
  let prevSelect = false;  // le mot précédent était SELECT
  let prevSetOp = '';      // … ou un opérateur ensembliste

  const wordAt = (k) => {
    const idx = next[k];
    if (idx === -1) return null;
    const tok = toks[idx];
    return tok.type === 'word' ? tok.value.toUpperCase() : null;
  };

  const spaced = (text) => {
    if (!buf) return false;
    if (NO_SPACE_BEFORE.has(text)) return false;
    if (NO_SPACE_AFTER.has(prev)) return false;
    if (text === '(') {
      if (columnList) return true;                 // CREATE TABLE t (…), pas t(…)
      return prevType === 'word' ? SPACE_BEFORE_PAREN.has(prevWord) : prevType !== 'ident';
    }
    return true;
  };

  const emit = (text, type, word = '') => {
    buf += (spaced(text) ? ' ' : '') + text;
    prev = text;
    prevType = type;
    prevWord = word;
  };

  const setClause = (level, listLevel = level + 1) => {
    clause = level;
    list = listLevel;
    cond = level + 1;
  };

  /** La parenthèse ouverte en `k` mérite-t-elle son propre bloc indenté ? */
  const opensBlock = (k) => {
    const word = wordAt(k);
    return (word !== null && BLOCK_OPENERS.has(word)) || columnList;
  };

  /** Les mots d'une jointure commencent-ils en `k` ? (`LEFT OUTER JOIN`…) */
  const joinStartsAt = (k) => {
    let idx = k;
    for (let step = 0; step < 4 && idx !== -1; step++) {
      const tok = toks[idx];
      if (tok.type !== 'word') return false;
      const up = tok.value.toUpperCase();
      if (up === 'JOIN') return true;
      if (!JOIN_MODS.has(up)) return false;
      idx = next[idx];
    }
    return false;
  };

  const endStatement = () => {
    flush();
    lines.push('');
    ind = 0; clause = 0; list = 1; cond = 1; inline = 0; between = 0;
    columnList = false; creating = false;
    parens.length = 0;
    cases.length = 0;
    prev = ''; prevType = ''; prevWord = '';
  };

  for (let k = 0; k < toks.length; k++) {
    const tok = toks[k];
    if (tok.type === 'ws') continue;

    if (tok.type === 'comment') {
      // Un commentaire en ligne emporte la fin de sa ligne : ce qui suit doit
      // donc repartir à la ligne, sans quoi la requête changerait de sens.
      emit(tok.value, 'comment');
      if (!tok.block) br(ind);
      continue;
    }

    if (tok.type === 'punct') {
      const text = tok.value;

      if (text === '(') {
        // Une liste de colonnes n'a pas de SELECT pour descendre d'un cran :
        // ses éléments s'écrivent directement au niveau du bloc.
        const columns = inline === 0 && columnList;
        const block = columns || (inline === 0 && opensBlock(k));
        const frame = { block, base: ind, saved: { clause, list, cond } };
        if (parens.length >= LIMITS.depth) throw new SqlLimitError('sql.err.tooDeep', { max: LIMITS.depth });
        parens.push(frame);
        emit(text, 'punct');
        columnList = false;
        if (block) {
          br(frame.base + 1);
          setClause(frame.base + 1, frame.base + (columns ? 1 : 2));
        } else inline++;
        continue;
      }

      if (text === ')') {
        const frame = parens.pop();
        if (frame && frame.block) {
          br(frame.base);
          ({ clause, list, cond } = frame.saved);
        } else if (inline > 0) inline--;
        if (frame && !frame.block) ({ clause, list, cond } = frame.saved);
        emit(text, 'punct');
        continue;
      }

      if (text === ',') {
        emit(text, 'punct');
        if (inline === 0) br(list);
        continue;
      }

      if (text === ';') {
        emit(text, 'punct');
        endStatement();
        continue;
      }

      emit(text, 'punct');
      continue;
    }

    if (tok.type === 'word') {
      const up = tok.value.toUpperCase();

      if (inline === 0) {
        if (up === 'BETWEEN') between++;
        else if (up === 'AND' && between > 0) between--;
        else if (up === 'CASE') {
          if (cases.length >= LIMITS.depth) throw new SqlLimitError('sql.err.tooDeep', { max: LIMITS.depth });
          cases.push({ base: ind });
        } else if ((up === 'WHEN' || up === 'ELSE') && cases.length) br(cases[cases.length - 1].base + 1);
        else if (up === 'END' && cases.length) br(cases.pop().base);
        else if (joinStartsAt(k) && !JOIN_MODS.has(prevWord)) br(clause);
        else if (up === 'ON' && prevWord !== 'CONFLICT') br(cond);
        else if (up === 'AND' || up === 'OR') br(cond);
        else if (SET_OPS.has(up)) br(clause);
        else if (CLAUSES.has(up) && startsClause(up, k)) {
          br(clause);
          if (up === 'WITH') setClause(clause, clause);    // les CTE s'alignent sur WITH
          else setClause(clause);
        }
      }

      emit(isKeyword(tok.value, dialect) ? applyCase(tok.value, kwCase) : tok.value, 'word', up);

      /* `DROP TABLE t` ou `ALTER TABLE t` n'ouvrent pas de liste de colonnes ;
         seul le TABLE d'un CREATE le fait, fût-il précédé de TEMPORARY. */
      if (up === 'CREATE') creating = true;
      else if (up === 'TABLE') { columnList = creating; creating = false; }
      else if (CLAUSES.has(up)) creating = false;

      if (inline === 0) {
        // Après SELECT, les colonnes descendent une par ligne ; après un
        // opérateur ensembliste, la requête suivante repart au niveau de clause.
        if (up === 'SELECT' && !isModifier(wordAt(k))) br(list);
        else if ((up === 'DISTINCT' || up === 'ALL') && prevSelect) br(list);
        else if (SET_OPS.has(up) && !isSetModifier(wordAt(k))) br(clause);
        else if ((up === 'ALL' || up === 'DISTINCT') && SET_OPS.has(prevSetOp)) br(clause);
      }
      prevSelect = up === 'SELECT';
      prevSetOp = SET_OPS.has(up) ? up : '';
      continue;
    }

    // string, ident, number, param : recopiés tels quels, jamais réécrits.
    emit(tok.value, tok.type);
  }

  flush();
  return lines.join('\n').replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').trim();

  /* `prevSelect` / `prevSetOp` vivent ici pour rester lisibles depuis la
     boucle sans traverser une fermeture supplémentaire. */
  function isModifier(word) { return word === 'DISTINCT' || word === 'ALL' || word === 'TOP'; }
  function isSetModifier(word) { return word === 'ALL' || word === 'DISTINCT'; }

  /** Écarte les mots-clés de clause employés ailleurs qu'en tête de clause. */
  function startsClause(up, k) {
    if (up === 'GROUP' || up === 'ORDER') return wordAt(k) === 'BY';
    if (up === 'FROM' && (prevWord === 'DELETE' || prevWord === 'DISTINCT')) return false;
    if (up === 'SET' && prevWord === 'CHARACTER') return false;
    if (up === 'VALUES' && prevWord === 'DEFAULT') return false;
    return true;
  }
}

/* -------------------------------- Minification ----------------------------- */

/**
 * L'opération inverse : une seule ligne, espaces réduits au strict nécessaire.
 * Les commentaires sont retirés — un commentaire en ligne conservé avalerait
 * tout ce qui suit une fois la requête repliée sur une ligne.
 */
export function minify(sql, opts = {}) {
  const { dialect, kwCase } = readOptions(opts);
  let out = '';
  let prev = '';
  let prevType = '';
  let prevWord = '';

  for (const tok of tokenize(sql, dialect)) {
    if (tok.type === 'comment') { prev = ' '; prevType = 'ws'; prevWord = ''; continue; }
    if (tok.type === 'ws') { if (out) { prev = ' '; prevType = 'ws'; prevWord = ''; } continue; }

    const text = tok.type === 'word' && isKeyword(tok.value, dialect)
      ? applyCase(tok.value, kwCase) : tok.value;

    /* Mêmes règles que `format` : un opérateur reçoit ses espaces, que l'entrée
       en ait mis ou non. Sans quoi `a>1` et `a > 1` ne se minifient pas pareil. */
    let space = out !== '';
    if (NO_SPACE_BEFORE.has(text) || NO_SPACE_AFTER.has(prev)) space = false;
    else if (text === '(') space = prevType === 'word' ? SPACE_BEFORE_PAREN.has(prevWord) : prevType !== 'ident';

    out += (space ? ' ' : '') + text;
    prev = text;
    prevType = tok.type;
    prevWord = tok.type === 'word' ? tok.value.toUpperCase() : '';
  }
  return out.trim();
}
