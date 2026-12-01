/* Party words: Time's Up, Taboo, charades, drawing, Undercover.

   The lists are embedded, in both languages, and versioned with the
   repository — like the `.gitignore` templates and the passphrase word lists.
   Nothing is fetched, nothing is generated: a word game that needs the network
   is a word game that stops working on the train.

   Origin and licence: every word below was written for this repository. They
   are ordinary common nouns, verbs, jobs and public-domain figures, chosen for
   how well they mime rather than copied from a published set — the boxed games
   these lists serve are still someone's property, and their card decks with
   them.

   The reserve is the mechanic that matters: over one evening a word must not
   come back. `drawWord` therefore takes a pool and gives back a smaller one,
   which makes "42 words left" an exact figure rather than a guess. */

import { t } from '../i18n.js';
import { randomInt, shuffle } from './draw.js';

/** The six drawers of the box, plus the one the table fills itself. */
export const CATEGORIES = ['objects', 'people', 'verbs', 'sayings', 'jobs', 'films'];
/** Three difficulties: what a child mimes, what an adult mimes, what nobody mimes. */
export const LEVELS = [1, 2, 3];

export const MAX_CUSTOM = 2000;
export const MAX_WORD = 60;
/** Default length of a round, in seconds. */
export const DEFAULT_ROUND = 30;
export const MAX_ROUND = 300;

const FR = {
  objects: {
    1: ['chaise', 'parapluie', 'brosse à dents', 'valise', 'ballon', 'lampe', 'cuillère', 'échelle'],
    2: ['tire-bouchon', 'boussole', 'sablier', 'enclume', 'trampoline', 'métronome', 'passoire', 'harmonica'],
    3: ['diapason', 'astrolabe', 'sèche-cheveux', 'presse-agrumes', 'niveau à bulle', 'pince à épiler', 'rouleau à pâtisserie', 'paratonnerre'],
  },
  people: {
    1: ['facteur', 'clown', 'pirate', 'chevalier', 'astronaute', 'sorcière', 'roi', 'bébé'],
    2: ['Cléopâtre', 'Napoléon', 'Sherlock Holmes', 'Robin des Bois', 'Jeanne d’Arc', 'Dracula', 'Ulysse', 'Molière'],
    3: ['Marie Curie', 'Léonard de Vinci', 'Christophe Colomb', 'Vercingétorix', 'Ada Lovelace', 'Galilée', 'Cyrano de Bergerac', 'Toutânkhamon'],
  },
  verbs: {
    1: ['courir', 'dormir', 'nager', 'chanter', 'pleurer', 'grimper', 'éternuer', 'applaudir'],
    2: ['chuchoter', 'bâiller', 'trébucher', 'ronronner', 'gribouiller', 'zigzaguer', 'marchander', 'somnoler'],
    3: ['tergiverser', 'ratiociner', 'esquiver', 'jubiler', 'ronchonner', 'décortiquer', 'tituber', 's’esclaffer'],
  },
  sayings: {
    1: ['avoir un chat dans la gorge', 'tomber dans les pommes', 'poser un lapin', 'être dans la lune', 'avoir la tête ailleurs', 'mettre les pieds dans le plat', 'donner sa langue au chat', 'casser les pieds'],
    2: ['découvrir le pot aux roses', 'filer à l’anglaise', 'noyer le poisson', 'tirer les vers du nez', 'prendre la mouche', 'jeter l’éponge', 'avoir le bras long', 'mettre la charrue avant les bœufs'],
    3: ['ne pas être sorti de l’auberge', 'passer du coq à l’âne', 'faire d’une pierre deux coups', 'avoir d’autres chats à fouetter', 'être au four et au moulin', 'chercher midi à quatorze heures', 'reprendre du poil de la bête', 'battre le fer tant qu’il est chaud'],
  },
  jobs: {
    1: ['boulanger', 'pompier', 'médecin', 'coiffeur', 'jardinier', 'pilote', 'plombier', 'professeur'],
    2: ['vétérinaire', 'archéologue', 'sommelier', 'bibliothécaire', 'ébéniste', 'apiculteur', 'horloger', 'costumier'],
    3: ['taxidermiste', 'accordeur de pianos', 'cartographe', 'funambule', 'restaurateur de tableaux', 'souffleur de verre', 'chef opérateur', 'greffier'],
  },
  films: {
    1: ['un western', 'un film de zombies', 'un dessin animé', 'un film muet', 'une comédie romantique', 'un film de pirates', 'un péplum', 'un film catastrophe'],
    2: ['une course-poursuite', 'un braquage de banque', 'un procès', 'un naufrage', 'une évasion de prison', 'un duel au soleil', 'une scène de bal', 'un atterrissage d’urgence'],
    3: ['un plan-séquence', 'un retournement final', 'un générique de fin', 'une bande-annonce', 'un doublage raté', 'un film d’auteur en noir et blanc', 'une scène post-générique', 'un remake inutile'],
  },
};

const EN = {
  objects: {
    1: ['chair', 'umbrella', 'toothbrush', 'suitcase', 'balloon', 'lamp', 'spoon', 'ladder'],
    2: ['corkscrew', 'compass', 'hourglass', 'anvil', 'trampoline', 'metronome', 'colander', 'harmonica'],
    3: ['tuning fork', 'astrolabe', 'hairdryer', 'lemon squeezer', 'spirit level', 'tweezers', 'rolling pin', 'lightning rod'],
  },
  people: {
    1: ['postman', 'clown', 'pirate', 'knight', 'astronaut', 'witch', 'king', 'baby'],
    2: ['Cleopatra', 'Napoleon', 'Sherlock Holmes', 'Robin Hood', 'Joan of Arc', 'Dracula', 'Odysseus', 'Shakespeare'],
    3: ['Marie Curie', 'Leonardo da Vinci', 'Christopher Columbus', 'Boudica', 'Ada Lovelace', 'Galileo', 'Don Quixote', 'Tutankhamun'],
  },
  verbs: {
    1: ['run', 'sleep', 'swim', 'sing', 'cry', 'climb', 'sneeze', 'clap'],
    2: ['whisper', 'yawn', 'stumble', 'purr', 'doodle', 'zigzag', 'haggle', 'doze'],
    3: ['procrastinate', 'quibble', 'dodge', 'gloat', 'grumble', 'dissect', 'stagger', 'guffaw'],
  },
  sayings: {
    1: ['a frog in your throat', 'to faint away', 'to stand someone up', 'to have your head in the clouds', 'miles away', 'to put your foot in it', 'to give up guessing', 'a pain in the neck'],
    2: ['to let the cat out of the bag', 'to take French leave', 'to muddy the waters', 'to worm it out of someone', 'to take offence', 'to throw in the towel', 'to have friends in high places', 'to put the cart before the horse'],
    3: ['not out of the woods yet', 'to go off on a tangent', 'to kill two birds with one stone', 'to have bigger fish to fry', 'to be in two places at once', 'to split hairs', 'to bounce back', 'to strike while the iron is hot'],
  },
  jobs: {
    1: ['baker', 'firefighter', 'doctor', 'hairdresser', 'gardener', 'pilot', 'plumber', 'teacher'],
    2: ['vet', 'archaeologist', 'sommelier', 'librarian', 'cabinetmaker', 'beekeeper', 'watchmaker', 'costume designer'],
    3: ['taxidermist', 'piano tuner', 'cartographer', 'tightrope walker', 'painting restorer', 'glassblower', 'cinematographer', 'court clerk'],
  },
  films: {
    1: ['a western', 'a zombie film', 'a cartoon', 'a silent film', 'a romantic comedy', 'a pirate film', 'a sword-and-sandal epic', 'a disaster movie'],
    2: ['a car chase', 'a bank heist', 'a courtroom scene', 'a shipwreck', 'a prison break', 'a shootout at noon', 'a ballroom scene', 'an emergency landing'],
    3: ['a single-take shot', 'a final twist', 'the closing credits', 'a trailer', 'a bad dub', 'a black-and-white art film', 'a post-credits scene', 'a pointless remake'],
  },
};

/** Undercover pairs: one word for the table, a neighbour for the impostor. */
const PAIRS_FR = [
  ['café', 'thé'], ['chien', 'loup'], ['plage', 'désert'], ['guitare', 'banjo'],
  ['pizza', 'quiche'], ['vélo', 'trottinette'], ['montre', 'réveil'], ['lune', 'soleil'],
  ['train', 'métro'], ['bibliothèque', 'librairie'], ['pluie', 'brouillard'], ['savon', 'shampoing'],
  ['pinceau', 'crayon'], ['fromage', 'yaourt'], ['château', 'palais'], ['écharpe', 'foulard'],
  ['dentiste', 'chirurgien'], ['piscine', 'lac'], ['clavier', 'piano'], ['bougie', 'lampe'],
  ['fourchette', 'baguettes'], ['sirop', 'miel'], ['théâtre', 'cinéma'], ['ancre', 'aimant'],
];

const PAIRS_EN = [
  ['coffee', 'tea'], ['dog', 'wolf'], ['beach', 'desert'], ['guitar', 'banjo'],
  ['pizza', 'quiche'], ['bicycle', 'scooter'], ['watch', 'alarm clock'], ['moon', 'sun'],
  ['train', 'underground'], ['library', 'bookshop'], ['rain', 'fog'], ['soap', 'shampoo'],
  ['brush', 'pencil'], ['cheese', 'yoghurt'], ['castle', 'palace'], ['scarf', 'shawl'],
  ['dentist', 'surgeon'], ['swimming pool', 'lake'], ['keyboard', 'piano'], ['candle', 'lamp'],
  ['fork', 'chopsticks'], ['syrup', 'honey'], ['theatre', 'cinema'], ['anchor', 'magnet'],
];

const CATALOGUE = { fr: FR, en: EN };
const PAIRS = { fr: PAIRS_FR, en: PAIRS_EN };

/** Words of a language, filtered by category and by difficulty. */
export function wordsFor({ lang = 'fr', categories = CATEGORIES, levels = LEVELS } = {}) {
  const source = CATALOGUE[lang] || CATALOGUE.fr;
  const cats = (Array.isArray(categories) ? categories : []).filter((c) => CATEGORIES.includes(c));
  const lvls = (Array.isArray(levels) ? levels : []).map(Number).filter((l) => LEVELS.includes(l));
  const out = [];
  for (const cat of cats.length ? cats : CATEGORIES) {
    for (const level of lvls.length ? lvls : LEVELS) {
      for (const word of source[cat][level]) out.push({ word, category: cat, level });
    }
  }
  return out;
}

/** Pairs of a language, for Undercover. */
export const pairsFor = (lang = 'fr') => (PAIRS[lang] || PAIRS.fr).map(([a, b]) => [a, b]);

/**
 * A pasted list becomes a category of its own; nothing is interpreted.
 * Only text is read: a number or an object out of a tampered `localStorage`
 * is not a list of words, and coercing it into one would invent a word.
 */
export function parseCustom(text) {
  if (typeof text !== 'string') return [];
  return text
    .split(/\r?\n/)
    .map((line) => line.trim().slice(0, MAX_WORD))
    .filter(Boolean)
    .slice(0, MAX_CUSTOM)
    .map((word) => ({ word, category: 'custom', level: 2 }));
}

/* --------------------------------- Reserve -------------------------------- */

/**
 * A reserve for the evening: the words, shuffled once, drawn one by one.
 *
 * Shuffling up front rather than drawing at random each time is what makes the
 * "no repeats" guarantee exact and the remaining count honest. Resetting is an
 * explicit act — a reserve that refilled itself silently would let the same
 * word come round twice and nobody would know why.
 */
export function createPool(entries, rand = randomInt) {
  const list = Array.from(entries || []);
  return { queue: shuffle(list, rand), used: [], size: list.length };
}

export const remaining = (pool) => pool.queue.length;

/** The next word, and the pool that is left. Empty means empty, and says so. */
export function drawWord(pool) {
  if (!pool.queue.length) throw new Error(t('pw.err.empty'));
  const [next, ...rest] = pool.queue;
  return { entry: next, pool: { queue: rest, used: [...pool.used, next], size: pool.size } };
}

/** Puts a word back at the end — the "passed" pile of Time's Up. */
export function passWord(pool, entry) {
  return { queue: [...pool.queue, entry], used: pool.used, size: pool.size };
}
