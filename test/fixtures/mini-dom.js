/* Un DOM minuscule, juste assez pour monter un outil sous Node.

   Le dépôt n'a aucune dépendance npm : pas de jsdom, donc pas de moyen de
   vérifier qu'un module d'outil s'exécute — jusqu'ici, une faute de frappe
   dans `mount()` ne se voyait qu'en ouvrant la page. Ce fichier comble le
   trou : il implémente exactement ce que `js/ui.js` demande d'un document,
   et rien de plus.

   Ce n'est pas un navigateur. Il n'y a ni mise en page, ni cascade, ni
   événements réels — seulement des nœuds, des attributs et du texte. Ce qu'il
   attrape, c'est la faute franche : symbole non défini, appel d'une méthode
   absente, clé de traduction manquante à l'appel. */

const TEXT_NODE = 3;
const ELEMENT_NODE = 1;

/* Un `style` qui accepte les deux écritures : l'affectation directe
   (`el.style.width = '3px'`) et `setProperty`, la seule que laisse passer la CSP
   du dépôt, qui interdit `style-src-attr` et donc `setAttribute('style', …)`.
   Les méthodes sont non énumérables : `Object.keys(el.style)` ne rend que les
   propriétés réellement posées. */
function makeStyle() {
  const decl = {};
  const define = (name, fn) => Object.defineProperty(decl, name, { value: fn, enumerable: false });
  define('setProperty', (prop, value) => { decl[prop] = String(value); });
  define('getPropertyValue', (prop) => decl[prop] ?? '');
  define('removeProperty', (prop) => { const v = decl[prop] ?? ''; delete decl[prop]; return v; });
  return decl;
}

class MiniNode {
  constructor(tag, ns = null) {
    this.tagName = String(tag).toUpperCase();
    this.namespaceURI = ns;
    this.nodeType = ELEMENT_NODE;
    this.childNodes = [];
    this.attributes = new Map();
    this.listeners = new Map();
    this.dataset = {};
    this.style = makeStyle();
    this.className = '';
    this.classList = {
      add: (c) => { this.className = `${this.className} ${c}`.trim(); },
      toggle: (c, on) => { if (on) this.classList.add(c); },
      contains: (c) => this.className.split(/\s+/).includes(c),
    };
  }

  get children() { return this.childNodes.filter((c) => c.nodeType === ELEMENT_NODE); }
  get firstChild() { return this.childNodes[0] ?? null; }

  get textContent() {
    return this.childNodes.map((c) => c.textContent ?? '').join('');
  }

  set textContent(value) {
    this.childNodes = value === '' || value === null || value === undefined
      ? []
      : [new MiniText(String(value))];
  }

  appendChild(node) { this.childNodes.push(node); return node; }
  append(...nodes) { for (const n of nodes) if (n !== null && n !== undefined && n !== false) this.appendChild(n); }
  removeChild(node) { this.childNodes = this.childNodes.filter((c) => c !== node); return node; }
  remove() { }
  /* Aucun ancêtre n'est connu ici : l'établi cherche sa zone qui défile
     (`.main`) et s'en passe. */
  closest() { return null; }
  replaceChildren(...nodes) { this.childNodes = []; this.append(...nodes); }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  getAttribute(name) { return this.attributes.has(name) ? this.attributes.get(name) : null; }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(fn);
  }

  /** Déclenche les auditeurs d'un type, pour les tests d'interaction. */
  fire(type, event = {}) {
    for (const fn of this.listeners.get(type) ?? []) fn({ target: this, ...event });
  }

  // Le seul puits HTML de l'application : le balisage d'icône, figé.
  insertAdjacentHTML(_position, markup) { this.appendChild(new MiniText(String(markup))); }

  /** Tous les nœuds de la sous-arborescence, l'élément lui-même compris. */
  walk(out = []) {
    out.push(this);
    for (const c of this.childNodes) if (c.walk) c.walk(out);
    return out;
  }
}

class MiniText {
  constructor(text) { this.nodeType = TEXT_NODE; this.textContent = text; }
}

/** Installe le document minimal sur `globalThis`, et rend de quoi le retirer. */
export function installMiniDom() {
  const previous = {
    document: globalThis.document,
    localStorage: globalThis.localStorage,
    window: globalThis.window,
    requestAnimationFrame: globalThis.requestAnimationFrame,
    cancelAnimationFrame: globalThis.cancelAnimationFrame,
  };

  const doc = {
    createElement: (tag) => new MiniNode(tag),
    createElementNS: (ns, tag) => new MiniNode(tag, ns),
    createTextNode: (text) => new MiniText(String(text)),
    activeElement: null,
    body: new MiniNode('body'),
  };
  globalThis.document = doc;

  /* L'établi (js/workbench.js) écoute le redimensionnement de la fenêtre et
     se mesure à l'image suivante. Sans mise en page, aucune image ne vient :
     la mesure n'a jamais lieu, seul le montage est vérifié. */
  if (!globalThis.window) globalThis.window = { addEventListener() {}, removeEventListener() {}, innerHeight: 800, innerWidth: 1280 };
  if (!globalThis.requestAnimationFrame) globalThis.requestAnimationFrame = () => 0;
  if (!globalThis.cancelAnimationFrame) globalThis.cancelAnimationFrame = () => {};

  // Un stockage en mémoire : les outils persistent au fil de la frappe, et on
  // ne veut ni écrire sur le disque ni faire échouer `store()`.
  const memory = new Map();
  globalThis.localStorage = {
    getItem: (k) => (memory.has(k) ? memory.get(k) : null),
    setItem: (k, v) => memory.set(k, String(v)),
    removeItem: (k) => memory.delete(k),
    key: (i) => [...memory.keys()][i] ?? null,
    get length() { return memory.size; },
  };

  return {
    document: doc,
    storage: memory,
    uninstall() {
      globalThis.document = previous.document;
      globalThis.localStorage = previous.localStorage;
      globalThis.window = previous.window;
      globalThis.requestAnimationFrame = previous.requestAnimationFrame;
      globalThis.cancelAnimationFrame = previous.cancelAnimationFrame;
    },
  };
}

/** Le texte rendu par une sous-arborescence, espaces normalisés. */
export function textOf(node) {
  return node.textContent.replace(/\s+/g, ' ').trim();
}

export { MiniNode, MiniText };
