/* Empreinte d'une clé publique SSH : ce module ne fait que brancher
   `lib/sshkey.js` sur le DOM. Tout passe par `h()` et `textContent`, donc rien
   de ce qui est collé n'est jamais interprété comme du balisage.

   Ce que l'on colle ici est une clé *publique* et l'empreinte que publie un
   serveur : ni l'une ni l'autre n'est un secret, elles sont donc persistées au
   fil de la frappe comme dans les outils voisins. Une clé privée n'a rien à
   faire ici, et l'aide le dit. */

import { h, field, copy } from '../ui.js';
import { store } from '../store.js';
import { t, num } from '../i18n.js';
import { md5 } from '../lib/md5.js';
import { analyse, MAX_INPUT } from '../lib/sshkey.js';
import { workbench, wbPanes, wbPane } from '../workbench.js';

const mono = { fontFamily: 'var(--font-mono)', overflowWrap: 'anywhere' };

/* Un exemple jetable, engendré pour la documentation : sa moitié privée
   n'existe plus et n'a jamais ouvert quoi que ce soit. */
const SAMPLE = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIDzG5bKogY444XNeEuUpHuqUvhM8eUP687vJBAIGZnVf exemple@swissarmy';

/* Ce qui se dit d'une famille de clés, une fois lue. */
const FAMILY = {
  rsa: 'RSA', dsa: 'DSA', ed25519: 'Ed25519', ecdsa: 'ECDSA',
  'ed25519-sk': 'Ed25519-SK', 'ecdsa-sk': 'ECDSA-SK',
};

export default {
  id: 'ssh-key',
  mount(root) {
    const { s } = store('tool.ssh-key', { key: '', expected: '' });

    const input = h('textarea', {
      spellcheck: 'false', autocapitalize: 'off', autocomplete: 'off', rows: '4',
      placeholder: t('sshk.placeholder'), value: s.key,
    });
    input.style.fontFamily = 'var(--font-mono)';

    const expected = h('input', {
      type: 'text', spellcheck: 'false', autocapitalize: 'off', autocomplete: 'off',
      placeholder: t('sshk.expectedPlaceholder'), value: s.expected,
    });
    expected.style.fontFamily = 'var(--font-mono)';

    const summary = h('div.stack.tight');
    const prints = h('div.stack.tight');
    const verdict = h('div');

    /* ------------------------------ Rendu ------------------------------ */

    const row = (label, value, title) => h('div.row', { style: { gap: 'var(--sp-3)' } },
      h('span.chip', { text: label, style: { minWidth: '96px', justifyContent: 'center' } }),
      h('code', { text: value, style: { ...mono, flex: '1', minWidth: '0', fontSize: '12.5px' } }),
      h('button.btn.sm.ghost.icon', {
        type: 'button', icon: 'copy', title,
        onclick: () => copy(value, t('sshk.copied', { algo: label })),
      }));

    const detail = (label, value) => h('tr', {},
      h('td', { text: label, style: { color: 'var(--fg-dim)', paddingRight: 'var(--sp-3)' } }),
      h('td.mono', { text: value, style: mono }));

    const clear = () => { summary.replaceChildren(); prints.replaceChildren(); verdict.replaceChildren(); };

    let token = 0;
    const render = async () => {
      const mine = ++token;
      if (!input.value.trim()) { clear(); return; }

      let res;
      try {
        res = await analyse(input.value, md5, expected.value);
      } catch (e) {
        if (mine !== token) return;
        prints.replaceChildren();
        verdict.replaceChildren();
        // `e.message` vient de la table i18n, jamais de l'entrée : les valeurs
        // interpolées sont posées en `textContent` par `h()`.
        summary.replaceChildren(h('div.row', {}, h('span.chip.danger', { text: t('sshk.unreadable') }),
          h('span', { text: e.message, style: { color: 'var(--fg-dim)' } })));
        return;
      }
      if (mine !== token) return;

      const { key, fingerprints: fp, check } = res;
      const rows = [
        detail(t('sshk.family'), FAMILY[key.family] ?? key.family),
        detail(t('sshk.type'), key.type),
        detail(t('sshk.size'), t('sshk.bits', { n: num(key.bits) })),
      ];
      if (key.curve) rows.push(detail(t('sshk.curve'), key.curve));
      if (key.application) rows.push(detail(t('sshk.application'), key.application));
      rows.push(detail(t('sshk.comment'), key.comment || t('sshk.noComment')));

      summary.replaceChildren(h('table', { style: { width: '100%', borderCollapse: 'collapse' } },
        h('tbody', {}, ...rows)));

      prints.replaceChildren(
        row('SHA256', fp.sha256, t('sshk.copyAlgo', { algo: 'SHA256' })),
        row('MD5', fp.md5, t('sshk.copyAlgo', { algo: 'MD5' })),
        h('p', { text: t('sshk.md5Warning'), style: { fontSize: '12px', color: 'var(--fg-dim)', margin: '0' } }),
      );

      /* Le verdict est binaire. « unreadable » ne dit pas que ça pourrait
         correspondre : il dit que la chaîne collée n'est pas une empreinte. */
      if (!check) { verdict.replaceChildren(); return; }
      const label = check.verdict === 'match' ? t('sshk.match')
        : check.verdict === 'mismatch' ? t('sshk.mismatch')
          : t('sshk.notAFingerprint');
      const kind = check.verdict === 'match' ? 'ok' : check.verdict === 'mismatch' ? 'danger' : '';
      verdict.replaceChildren(h('div.row', {},
        h('span.chip', { class: kind, text: label }),
        check.algo ? h('span', { text: check.algo === 'sha256' ? 'SHA-256' : 'MD5', style: { color: 'var(--fg-dim)' } }) : null,
      ));
    };

    input.addEventListener('input', () => {
      if (input.value.length > MAX_INPUT) input.value = input.value.slice(0, MAX_INPUT);
      s.key = input.value;
      render();
    });
    expected.addEventListener('input', () => { s.expected = expected.value; render(); });

    const sampleBtn = h('button.btn.sm', {
      type: 'button', icon: 'key',
      onclick: () => { input.value = SAMPLE; s.key = SAMPLE; render(); },
    }, t('sshk.sample'));
    const wb = workbench({
      id: 'ssh-key',
      sections: [
        { id: 'verify', label: t('wb.sec.verify'), icon: 'shield-check', body: [
          field(t('sshk.expected'), expected, t('sshk.expectedHint')),
          verdict,
        ] },
        { id: 'help', label: t('wb.sec.help'), icon: 'book', body: h('p.wb-note', { text: t('sshk.publicKeyHint') }) },
      ],
      stage: wbPanes(
        wbPane(t('sshk.publicKey'), input, sampleBtn),
        wbPane(t('wb.sec.output'), h('div.wb-scroll.stack.tight', {}, summary, prints)),
      ),
    });
    root.append(wb.el);

    render();
  },
};
