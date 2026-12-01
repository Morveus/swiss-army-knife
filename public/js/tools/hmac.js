import { h, field, output, copy } from '../ui.js';
import { store } from '../store.js';
import { enc, bytesToHex, bytesToB64 } from '../lib/codec.js';
import { t } from '../i18n.js';
import { workbench, wbPanes, wbPane } from '../workbench.js';

const ALGOS = ['SHA-256', 'SHA-1', 'SHA-384', 'SHA-512'];

export default {
  id: 'hmac',
  mount(root) {
    const { s } = store('tool.hmac', { message: '', algo: 'SHA-256', format: 'hex' });
    const out = output(t('hmac.empty'));
    const msg = h('textarea', { spellcheck: 'false', placeholder: t('hmac.msgPlaceholder'), value: s.message });
    // The key is never persisted: it disappears when the page is reloaded.
    const key = h('input', { type: 'password', autocomplete: 'off', placeholder: t('hmac.keyPlaceholder') });
    const algo = h('select', {}, ...ALGOS.map((a) => h('option', { value: a, text: a, selected: s.algo === a })));
    const fmt = h('select', {}, ...[['hex', 'hmac.hex'], ['b64', 'hmac.b64']].map(([v, key2]) => h('option', { value: v, text: t(key2), selected: s.format === v })));

    let token = 0;
    const render = async () => {
      const mine = ++token;
      if (!key.value) { out.set(''); return; }
      try {
        const ck = await crypto.subtle.importKey('raw', enc.encode(key.value), { name: 'HMAC', hash: s.algo }, false, ['sign']);
        const sig = new Uint8Array(await crypto.subtle.sign('HMAC', ck, enc.encode(msg.value)));
        if (mine !== token) return;
        out.set(s.format === 'b64' ? bytesToB64(sig) : bytesToHex(sig));
      } catch (e) { out.set(t('hmac.failed', { msg: e.message }), true); }
    };

    msg.addEventListener('input', () => { s.message = msg.value; render(); });
    key.addEventListener('input', render);
    algo.addEventListener('change', () => { s.algo = algo.value; render(); });
    fmt.addEventListener('change', () => { s.format = fmt.value; render(); });

    const wb = workbench({
      id: 'hmac',
      sections: [
        { id: 'options', label: t('wb.sec.options'), icon: 'settings', body: [
          field(t('hmac.key'), key, t('hmac.keyHint')),
          field(t('hmac.algo'), algo),
          field(t('hmac.outFormat'), fmt),
        ] },
      ],
      actions: h('button.btn.primary', { type: 'button', icon: 'copy', onclick: () => copy(out.textContent) }, t('ui.copy')),
      stage: wbPanes(
        wbPane(t('hmac.message'), msg),
        wbPane(t('hmac.signature'), out),
      ),
    });
    root.append(wb.el);
  },
};
