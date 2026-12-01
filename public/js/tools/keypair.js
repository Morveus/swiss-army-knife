import { h, append, field, output, copy, toast, download, clear } from '../ui.js';
import { store } from '../store.js';
import { t } from '../i18n.js';
import { workbench, wbPanes, wbPane } from '../workbench.js';
import {
  RSA_SIZES, CURVES, RSA_ALGOS, EC_ALGOS, HASHES,
  PUBLIC_LABEL, PRIVATE_LABEL,
  generateParams, toPem, parsePem, looksLikePem, readKeyInfo, importArgs,
  parseJwk, describeJwk, jwkThumbprint, bytesToB64Url, colonHex, fileName,
} from '../lib/keypair.js';

/* Même exception délibérée que HMAC, JWT, Shamir et BIP-0039 : rien de secret
   n'est persisté. La clé privée générée vit dans la fermeture ci-dessous, elle
   n'est jamais écrite dans le `localStorage`, jamais mise dans l'URL, jamais
   dans le titre du document, jamais journalisée — et elle disparaît au
   changement d'outil, puisque la vue est démontée. `store` ne garde que la
   *forme* de la demande : quelle famille, quelle taille, quel usage.
   Merci de ne pas « corriger » cela en y branchant les champs de sortie. */
const PERSISTED = { kind: 'EC', rsaAlgo: 'RSASSA-PKCS1-v1_5', ecAlgo: 'ECDSA', bits: 3072, curve: 'P-256', hash: 'SHA-256' };

/* Masquer un champ n'a pas de réponse portable : même repli en deux temps que
   Shamir et BIP-0039, pour la même raison. */
const maskClass = () => {
  try {
    if (CSS.supports('-webkit-text-security', 'disc')) return 'mask-dots';
  } catch { /* CSS.supports absent : on retombe sur le flou */ }
  return 'mask-blur';
};

/** Bouton œil qui masque un nœud par CSS, sans jamais toucher à son contenu. */
function revealToggle(nodes, onShow) {
  const cls = maskClass();
  let shown = false;
  const btn = h('button.btn.sm.ghost', { type: 'button' });
  const paint = () => {
    for (const n of nodes) n.classList.toggle(cls, !shown);
    clear(btn).append(h('span', { icon: 'eye' }), shown ? t('keypair.hide') : t('keypair.reveal'));
    btn.setAttribute('aria-pressed', String(shown));
  };
  btn.addEventListener('click', () => { shown = !shown; if (shown) onShow?.(); paint(); });
  paint();
  return btn;
}

const select = (options, value, onchange) => h(
  'select',
  { onchange: (e) => onchange(e.target.value) },
  ...options.map((o) => h('option', { value: o.value, text: o.label, selected: o.value === value })),
);

const plain = (values) => values.map((v) => ({ value: v, label: v }));

/* `append` d'ui.js, et non celui du DOM : le nôtre laisse tomber les `null`
   là où l'autre écrirait « null » en toutes lettres. */
const put = (node, ...kids) => append(node, kids);

export default {
  id: 'keypair',
  mount(root) {
    const { s } = store('tool.keypair', PERSISTED);
    // Un réglage relu du stockage n'est pas forcément un réglage connu : une
    // valeur trafiquée ne doit pas devenir un paramètre de génération.
    if (!['RSA', 'EC'].includes(s.kind)) s.kind = PERSISTED.kind;
    if (!RSA_ALGOS.includes(s.rsaAlgo)) s.rsaAlgo = PERSISTED.rsaAlgo;
    if (!EC_ALGOS.includes(s.ecAlgo)) s.ecAlgo = PERSISTED.ecAlgo;
    if (!RSA_SIZES.includes(Number(s.bits))) s.bits = PERSISTED.bits;
    if (!CURVES.includes(s.curve)) s.curve = PERSISTED.curve;
    if (!HASHES.includes(s.hash)) s.hash = PERSISTED.hash;

    /* ----------------------------- Génération ---------------------------- */

    const params = h('div.grid2');
    const status = h('div.row');
    const results = h('div.stack');
    const genBtn = h('button.btn.primary', { type: 'button', icon: 'key' }, t('keypair.generate'));

    const paintParams = () => {
      clear(params);
      put(params,
        field(t('keypair.kind'), select(
          [{ value: 'RSA', label: t('keypair.kindRsa') }, { value: 'EC', label: t('keypair.kindEc') }],
          s.kind,
          (v) => { s.kind = v; paintParams(); },
        )),
        s.kind === 'RSA'
          ? field(t('keypair.bits'), select(RSA_SIZES.map((b) => ({ value: String(b), label: `${b} bits` })), String(s.bits), (v) => { s.bits = Number(v); }), t('keypair.bitsHint'))
          : field(t('keypair.curve'), select(plain(CURVES), s.curve, (v) => { s.curve = v; }), t('keypair.curveHint')),
        s.kind === 'RSA'
          ? field(t('keypair.usage'), select(plain(RSA_ALGOS), s.rsaAlgo, (v) => { s.rsaAlgo = v; }))
          : field(t('keypair.usage'), select(plain(EC_ALGOS), s.ecAlgo, (v) => { s.ecAlgo = v; })),
        s.kind === 'RSA' ? field(t('keypair.hash'), select(plain(HASHES), s.hash, (v) => { s.hash = v; })) : null,
      );
    };

    /** Une sortie monospace avec ses boutons. `secret` ajoute la confirmation. */
    const block = (label, text, file, mime, { secret = false } = {}) => {
      const out = output('');
      out.set(text);
      const dl = h('button.btn.sm.ghost', {
        type: 'button',
        icon: 'download',
        onclick: () => {
          // Un fichier de clé privée quitte la mémoire pour le disque : cela
          // se demande explicitement, une fois par téléchargement.
          if (secret && !confirm(t('keypair.confirmDownload'))) return;
          download(file, text, mime);
        },
      }, t('keypair.download'));
      const cp = h('button.btn.sm.ghost', {
        type: 'button',
        icon: 'copy',
        onclick: () => { if (secret && !confirm(t('keypair.confirmCopy'))) return; copy(text); },
      }, t('ui.copy'));
      return { node: h('div.stack.tight', {}, field(label, out), h('div.row', {}, cp, dl)), out };
    };

    const chip = (text, kind = '') => h('span.chip', { class: kind || null, text });

    const generate = async () => {
      clear(results); clear(status);
      let spec;
      try {
        spec = generateParams({
          kind: s.kind,
          algo: s.kind === 'RSA' ? s.rsaAlgo : s.ecAlgo,
          bits: s.bits,
          curve: s.curve,
          hash: s.hash,
        });
      } catch (e) { status.appendChild(chip(e.message, 'danger')); return; }

      genBtn.disabled = true;
      status.appendChild(chip(t('keypair.working')));
      try {
        const pair = await crypto.subtle.generateKey(spec.algorithm, true, spec.usages);
        const pubJwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
        const prvJwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
        const spki = new Uint8Array(await crypto.subtle.exportKey('spki', pair.publicKey));
        const pkcs8 = new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey));
        const thumb = await jwkThumbprint(pubJwk);
        const spkiDigest = new Uint8Array(await crypto.subtle.digest('SHA-256', spki));

        clear(status);
        put(status,
          chip(spec.algorithm.name, 'accent'),
          chip(s.kind === 'RSA' ? `${s.bits} bits` : s.curve),
          s.kind === 'RSA' ? chip(s.hash) : null,
          chip(t('keypair.memoryOnly'), 'ok'),
        );

        const base = s.kind === 'RSA' ? `rsa-${s.bits}` : s.curve;
        const pubPem = toPem(PUBLIC_LABEL, spki);
        const prvPem = toPem(PRIVATE_LABEL, pkcs8);
        const pubJwkText = JSON.stringify(pubJwk, null, 2);
        const prvJwkText = JSON.stringify(prvJwk, null, 2);

        const fp = output('');
        fp.set(`${t('keypair.thumbprint')}: ${bytesToB64Url(thumb)}\nSHA-256 (SPKI): ${colonHex(spkiDigest)}`);

        const prvJwkBlock = block(t('keypair.privateJwk'), prvJwkText, fileName(`${base}-private`, 'jwk.json'), 'application/jwk+json', { secret: true });
        const prvPemBlock = block(t('keypair.privatePem'), prvPem, fileName(`${base}-private`, 'pem'), 'application/x-pem-file', { secret: true });
        const reveal = revealToggle([prvJwkBlock.out, prvPemBlock.out]);

        put(results,
          h('h3', { text: t('keypair.publicTitle'), style: { margin: '0', fontSize: '15px' } }),
          h('div.stack.tight', {}, field(t('keypair.fingerprint'), fp), h('div.row', {},
            h('button.btn.sm.ghost', { type: 'button', icon: 'copy', onclick: () => copy(fp.textContent) }, t('ui.copy')))),
          block(t('keypair.publicJwk'), pubJwkText, fileName(`${base}-public`, 'jwk.json'), 'application/jwk+json').node,
          block(t('keypair.publicPem'), pubPem, fileName(`${base}-public`, 'pem'), 'application/x-pem-file').node,
          h('h3', { text: t('keypair.privateTitle'), style: { margin: '0', fontSize: '15px' } }),
          h('p.hint', { text: t('keypair.privateWarning') }),
          h('div.row', {}, reveal),
          prvJwkBlock.node,
          prvPemBlock.node,
        );
      } catch (e) {
        clear(status);
        status.appendChild(chip(t('keypair.errGenerate', { msg: e.message }), 'danger'));
      } finally {
        genBtn.disabled = false;
      }
    };

    genBtn.addEventListener('click', generate);

    /* ------------------------------- Import ------------------------------ */

    /* Ce qui est collé ici peut être une clé privée : le champ n'est donc pas
       persisté, contrairement au reste de l'application. */
    const paste = h('textarea', { spellcheck: 'false', rows: '6', placeholder: t('keypair.importPlaceholder') });
    const importChips = h('div.row');
    const importOut = output(t('keypair.importEmpty'));

    let job = 0;
    const analyse = async () => {
      const mine = ++job;
      clear(importChips);
      const text = paste.value.trim();
      if (!text) { importOut.set(''); return; }
      try {
        let jwk;
        let source = 'JWK';
        if (looksLikePem(text)) {
          const { label, bytes } = parsePem(text);
          const info = readKeyInfo(label, bytes);
          const args = importArgs(info);
          const key = await crypto.subtle.importKey(args.format, bytes, args.algorithm, true, args.usages);
          jwk = await crypto.subtle.exportKey('jwk', key);
          source = label === PRIVATE_LABEL ? 'PEM (PKCS#8)' : 'PEM (SPKI)';
        } else {
          jwk = parseJwk(text);
        }
        const d = describeJwk(jwk);
        const thumb = await jwkThumbprint(jwk);
        if (mine !== job) return;

        put(importChips,
          chip(source, 'accent'),
          chip(d.kty === 'RSA' ? `RSA ${d.bits} bits` : `EC ${d.curve}`),
          chip(d.isPrivate ? t('keypair.isPrivate') : t('keypair.isPublic'), d.isPrivate ? 'warn' : 'ok'),
          d.alg ? chip(`alg ${d.alg}`) : null,
          d.use ? chip(`use ${d.use}`) : null,
        );
        const lines = [
          `${t('keypair.kind')}: ${d.kty}`,
          d.kty === 'RSA' ? `${t('keypair.bits')}: ${d.bits}` : `${t('keypair.curve')}: ${d.curve}`,
          d.keyOps ? `key_ops: ${d.keyOps.join(', ')}` : null,
          `${t('keypair.thumbprint')}: ${bytesToB64Url(thumb)}`,
          `${t('keypair.thumbprintHex')}: ${colonHex(thumb)}`,
        ].filter(Boolean);
        importOut.set(lines.join('\n'));
      } catch (e) {
        if (mine !== job) return;
        importOut.set(e.message, true);
      }
    };

    paste.addEventListener('input', analyse);

    paintParams();
    const importCopy = h('button.btn', {
      type: 'button',
      icon: 'copy',
      onclick: () => { if (importOut.textContent) copy(importOut.textContent); else toast(t('keypair.importEmpty')); },
    }, t('ui.copy'));

    /* Two activities, two menus: each one shows its own view in the work
       area and its own button in the pinned actions. Nothing is rebuilt. */
    const genView = h('div.wb-scroll.stack', {}, status, results);
    const importView = wbPanes(
      wbPane(t('keypair.importLabel'), paste, null, h('span.wb-note', { text: t('keypair.importHint') })),
      wbPane(t('keypair.importResult'), h('div.wb-scroll.stack.tight', {}, importChips, importOut)));
    const showView = (id) => {
      if (id !== 'generate' && id !== 'import') return;
      genView.style.display = id === 'generate' ? '' : 'none';
      genBtn.style.display = id === 'generate' ? '' : 'none';
      importView.style.display = id === 'import' ? '' : 'none';
      importCopy.style.display = id === 'import' ? '' : 'none';
    };
    showView('generate');

    const wb = workbench({
      id: 'keypair',
      sections: [
        { id: 'generate', label: t('keypair.sec.generate'), icon: 'key', body: [
          h('p.wb-note', { text: t('keypair.intro') }),
          params,
        ] },
        { id: 'import', label: t('keypair.sec.import'), icon: 'search', body: h('p.wb-note', { text: t('keypair.importTitle') }) },
      ],
      onSelect: showView,
      actions: [genBtn, importCopy],
      stage: h('div.wb-host', {}, genView, importView),
    });
    root.append(wb.el);
  },
};
