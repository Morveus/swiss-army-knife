import { h, field, output, copy } from '../ui.js';
import { enc, dec, b64ToBytes } from '../lib/codec.js';
import { t, locale } from '../i18n.js';
import { workbench, wbPanes, wbPane } from '../workbench.js';

const HASH = { HS256: 'SHA-256', HS384: 'SHA-384', HS512: 'SHA-512' };

export function decodeJwt(token) {
  const parts = token.trim().split('.');
  if (parts.length !== 3) throw new Error(t('jwt.threeParts'));
  const part = (i, name) => {
    let json;
    try { json = dec.decode(b64ToBytes(parts[i])); }
    catch { throw new Error(t('jwt.badB64', { name })); }
    try { return JSON.parse(json); }
    catch { throw new Error(t('jwt.notJson', { name })); }
  };
  return { header: part(0, 'header'), payload: part(1, 'payload'), parts };
}

const TIME_CLAIMS = ['exp', 'iat', 'nbf'];

export default {
  id: 'jwt',
  mount(root) {
    // A JWT is a bearer token: deliberately not persisted, unlike the rest of
    // the app, so it is not left lying around in the storage of a shared
    // machine.
    const ta = h('textarea', { spellcheck: 'false', placeholder: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9…' });
    const header = output(t('jwt.header')); const payload = output(t('jwt.payload'));
    const meta = h('div.row'); const verify = h('div.row');
    const secret = h('input', { type: 'password', autocomplete: 'off', placeholder: t('jwt.secretPlaceholder') });

    let current = null;
    const render = () => {
      meta.replaceChildren(); verify.replaceChildren(); current = null;
      const v = ta.value.trim();
      if (!v) { header.set(''); payload.set(''); return; }
      let d;
      try { d = decodeJwt(v); } catch (e) { header.set(e.message, true); payload.set(''); return; }
      current = d;
      header.set(JSON.stringify(d.header, null, 2));
      payload.set(JSON.stringify(d.payload, null, 2));

      const now = Math.floor(Date.now() / 1000);
      meta.appendChild(h('span.chip.accent', { text: `alg ${d.header.alg ?? '?'}` }));
      if (d.header.typ) meta.appendChild(h('span.chip', { text: `typ ${d.header.typ}` }));
      if (d.header.kid) meta.appendChild(h('span.chip', { text: `kid ${String(d.header.kid).slice(0, 24)}` }));
      for (const claim of TIME_CLAIMS) {
        const at = d.payload?.[claim];
        if (typeof at !== 'number') continue;
        const date = new Date(at * 1000).toLocaleString(locale());
        const bad = (claim === 'exp' && at < now) || (claim === 'nbf' && at > now);
        meta.appendChild(h('span.chip', { class: bad ? 'danger' : '', text: `${t(`jwt.${claim}`)} ${date}` }));
      }
      if (typeof d.payload?.exp === 'number') {
        meta.appendChild(d.payload.exp < now
          ? h('span.chip.danger', { text: t('jwt.expired') })
          : h('span.chip.ok', { text: t('jwt.stillValid') }));
      }
      checkSignature();
    };

    let token = 0;
    const checkSignature = async () => {
      const mine = ++token;
      verify.replaceChildren();
      if (!current || !secret.value) return;
      const alg = current.header?.alg;
      if (!HASH[alg]) { verify.appendChild(h('span.chip.warn', { text: t('jwt.cannotVerify', { alg: alg ?? t('jwt.unknownAlg') }) })); return; }
      try {
        const key = await crypto.subtle.importKey('raw', enc.encode(secret.value), { name: 'HMAC', hash: HASH[alg] }, false, ['verify']);
        const sig = b64ToBytes(current.parts[2]);
        const data = enc.encode(`${current.parts[0]}.${current.parts[1]}`);
        const ok = await crypto.subtle.verify('HMAC', key, sig, data);
        if (mine !== token) return;
        verify.appendChild(ok ? h('span.chip.ok', { text: t('jwt.validSig') }) : h('span.chip.danger', { text: t('jwt.invalidSig') }));
      } catch (e) { verify.appendChild(h('span.chip.danger', { text: t('jwt.error', { msg: e.message }) })); }
    };

    ta.addEventListener('input', render);
    secret.addEventListener('input', checkSignature);

    const wb = workbench({
      id: 'jwt',
      sections: [
        { id: 'verify', label: t('wb.sec.verify'), icon: 'shield-check', body: [
          field(t('jwt.verify'), secret, t('jwt.verifyHint')),
          verify,
        ] },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: h('p.wb-note', { text: t('jwt.tokenHint') }) },
      ],
      actions: [
        h('button.btn', { type: 'button', icon: 'copy', onclick: () => copy(header.textContent) }, t('jwt.copyHeader')),
        h('button.btn', { type: 'button', icon: 'copy', onclick: () => copy(payload.textContent) }, t('jwt.copyPayload')),
      ],
      bar: meta,
      stage: wbPanes(
        wbPane(t('jwt.token'), ta),
        wbPane(t('wb.sec.output'), h('div.wb-scroll.stack.tight', {},
          field(t('jwt.header'), header),
          field(t('jwt.payload'), payload))),
      ),
    });
    root.append(wb.el);
    render();
  },
};
