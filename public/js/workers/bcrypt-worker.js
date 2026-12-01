/* Calcule bcrypt hors du fil principal.

   À coût 12 c'est 4096 tours de key schedule, soit près d'une seconde de
   calcul serré : sur le fil principal l'onglet se fige, la frappe ne rend plus
   la main et le navigateur propose de tuer la page. Ici il ne fige que ce
   worker, que l'onglet peut d'ailleurs abandonner en cours de route.

   Le worker remonte une progression (`{ kind: 'progress' }`) puis un unique
   résultat (`{ kind: 'done' }` ou `{ kind: 'error' }`). Rien n'est conservé
   entre deux messages : ni le mot de passe, ni l'empreinte. */

import { hash, verify, MAX_RUN_COST } from '../lib/bcrypt.js';

/** Remontées de progression espacées : au-delà, le postMessage coûte plus que
    le calcul entre deux appels. */
const PROGRESS_MS = 80;

self.onmessage = (e) => {
  const msg = e.data || {};
  const id = msg.id;
  let last = 0;
  const onProgress = (done, total) => {
    const now = Date.now();
    if (now - last < PROGRESS_MS) return;
    last = now;
    self.postMessage({ kind: 'progress', id, ratio: done / total });
  };

  try {
    if (msg.op === 'hash') {
      const out = hash(msg.password, msg.cost, null, onProgress);
      self.postMessage({ kind: 'done', id, op: 'hash', hash: out });
    } else if (msg.op === 'verify') {
      const res = verify(msg.password, msg.hash, onProgress);
      self.postMessage({ kind: 'done', id, op: 'verify', valid: res.valid, cost: res.cost, prefix: res.prefix });
    } else {
      self.postMessage({ kind: 'error', id, error: 'bcrypt.badOp' });
    }
  } catch (err) {
    // Le message d'erreur est une clé i18n de notre cru, jamais du texte venu
    // de l'entrée : rien de ce qui est collé ne ressort par ce canal.
    self.postMessage({ kind: 'error', id, error: String(err?.message || 'bcrypt.failed'), maxCost: MAX_RUN_COST });
  }
};
