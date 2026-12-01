/* The "Privacy" screen. It does not merely assert that nothing leaves: it
   shows the offline state live and counts the loaded resources, separating
   those that come from here from those that would come from elsewhere. */

import { h, card } from './ui.js';
import { guarantees, offlineState, summarizeRequests, verdict } from './lib/privacy.js';
import { allKeys } from './store.js';
import { offlineReady, swSupported } from './offline.js';
import { t, num } from './i18n.js';

/** Resources loaded by the page, as the browser measured them. */
function readResources() {
  try { return performance.getEntriesByType('resource'); } catch { return []; }
}

export function privacyView() {
  const root = h('div.stack');

  /* --------------------------- Offline state --------------------------- */
  const statusIcon = h('span.status-mark');
  const statusLabel = h('strong');
  const statusDetail = h('p');
  const statusBox = h('div.status-panel', {}, statusIcon, h('div', {}, statusLabel, statusDetail));

  const paintStatus = () => {
    const st = offlineState({ online: navigator.onLine, supported: swSupported(), ready: offlineReady() });
    statusBox.dataset.tone = st.tone;
    statusIcon.replaceChildren(h('span', { icon: st.tone === 'ok' ? 'shield-check' : 'wifi-off' }));
    statusLabel.textContent = st.label;
    statusDetail.textContent = st.detail;
  };
  paintStatus();

  /* --------------------------- Network monitor --------------------------- */
  const counts = h('div.grid3');
  const verdictBox = h('div.verdict');
  const hostList = h('div.row');

  const paintNetwork = () => {
    const summary = summarizeRequests(readResources(), location.origin);
    const v = verdict(summary);
    counts.replaceChildren(
      h('div.stat', {}, h('span.stat-value', { text: num(summary.own) }), h('span.stat-label', { text: t('privacy.ownFiles') })),
      h('div.stat', { dataset: { tone: summary.thirdParty ? 'danger' : 'ok' } },
        h('span.stat-value', { text: num(summary.thirdParty) }), h('span.stat-label', { text: t('privacy.thirdPartyFiles') })),
      h('div.stat', {}, h('span.stat-value', { text: num(allKeys().length) }), h('span.stat-label', { text: t('privacy.localEntries') })),
    );
    verdictBox.dataset.tone = v.tone;
    verdictBox.replaceChildren(
      h('span', { icon: v.tone === 'ok' ? 'check' : 'x' }),
      h('div', {}, h('strong', { text: v.label }), h('p', { text: v.detail })),
    );
    hostList.replaceChildren(...summary.hosts.map((host) => h('span.chip.danger', { text: host })));
  };
  paintNetwork();

  /* Observer: any resource loaded afterwards shows up immediately. */
  let observer = null;
  try {
    observer = new PerformanceObserver(() => paintNetwork());
    observer.observe({ type: 'resource', buffered: true });
  } catch { /* API missing: the count stays the one from page load */ }

  const onNet = () => { paintStatus(); paintNetwork(); };
  window.addEventListener('online', onNet);
  window.addEventListener('offline', onNet);
  root.addEventListener('sak:unmount', () => {
    observer?.disconnect();
    window.removeEventListener('online', onNet);
    window.removeEventListener('offline', onNet);
  });

  /* -------------------------------- View -------------------------------- */
  const guaranteeGrid = h('div.promise-grid', {}, ...guarantees().map((g) => h('div.promise', {},
    h('span.promise-ico', { icon: g.icon }),
    h('strong', { text: g.title }),
    h('span', { text: g.text }))));

  root.append(
    card(t('privacy.liveState'), statusBox, h('div.row', {},
      h('button.btn.sm', { type: 'button', icon: 'refresh', onclick: onNet }, t('privacy.recheck')),
      h('a.btn.sm.ghost', { href: '#/settings', icon: 'settings' }, t('privacy.seeMyData')))),

    card(t('privacy.guaranteed'), guaranteeGrid),

    card(t('privacy.networkMonitor'), counts, verdictBox, hostList,
      h('p.note', { text: t('privacy.monitorNote') })),

    card(t('privacy.checkYourself'),
      h('ul.checklist', {},
        h('li', { text: t('privacy.check1') }),
        h('li', { text: t('privacy.check2') }),
        h('li', { text: t('privacy.check3') }),
        h('li', { text: t('privacy.check4') }))),
  );

  return root;
}
