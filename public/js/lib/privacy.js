/* Privacy and offline behaviour: pure functions only, so that the promise
   shown on screen is covered by the tests. This module touches neither the DOM
   nor `navigator`: the caller passes in the state it observed. Only the
   catalogue is read, to keep the advertised tool count from drifting every
   time one is added. */

import { TOOLS } from '../registry.js';
import { t, tn } from '../i18n.js';

const GUARANTEE_ICONS = [
  ['no-upload', 'shield-check'],
  ['offline', 'wifi-off'],
  ['local-storage', 'lock'],
  ['no-account', 'eye'],
];

/**
 * The guarantees advertised on the home screen and on the Privacy screen.
 * A function rather than a constant: the labels follow the language, which can
 * change at any moment without a reload.
 */
export const guarantees = () => GUARANTEE_ICONS.map(([id, icon]) => ({
  id,
  icon,
  title: t(`guarantee.${id}.title`),
  text: t(`guarantee.${id}.text`),
}));

/**
 * Label for the offline status, derived from what the caller observed.
 * @param {{online?: boolean, supported?: boolean, ready?: boolean}} state
 *   `supported`: the browser handles service workers (and the origin is secure).
 *   `ready`    : the app is already cached, hence usable without a network.
 * @returns {{id: string, tone: 'ok'|'warn'|'muted', label: string, detail: string}}
 */
export function offlineState({ online = true, supported = true, ready = false } = {}) {
  const state = (id, tone, params) => ({
    id, tone, label: t(`offline.${id}.label`), detail: t(`offline.${id}.detail`, params),
  });
  if (!supported) return state('local-only', 'ok');
  if (ready && online) return state('ready', 'ok');
  if (ready && !online) return state('offline-ready', 'ok', { n: TOOLS.length });
  if (!ready && online) return state('installing', 'muted');
  return state('offline-cold', 'warn');
}

const LOCAL_SCHEMES = new Set(['data:', 'blob:', 'about:', 'javascript:', 'filesystem:']);

/**
 * Did a resource reach out to an origin other than ours?
 * The `data:` and `blob:` schemes never leave the browser: they count as local.
 */
export function isThirdParty(url, origin) {
  if (typeof url !== 'string' || !url) return false;
  const scheme = url.slice(0, url.indexOf(':') + 1).toLowerCase();
  if (LOCAL_SCHEMES.has(scheme)) return false;
  try {
    return new URL(url, origin).origin !== origin;
  } catch {
    return false;                       // unreadable URL: nothing to hold against it
  }
}

/**
 * Summary of the resources loaded since the page was opened.
 * @param {Array<{name?: string}>} entries `performance` entries of type resource
 * @param {string} origin the page origin
 * @returns {{total: number, own: number, thirdParty: number, hosts: string[]}}
 */
export function summarizeRequests(entries, origin) {
  const hosts = new Set();
  let total = 0;
  let thirdParty = 0;
  for (const entry of entries || []) {
    const name = typeof entry === 'string' ? entry : entry?.name;
    if (typeof name !== 'string' || !name) continue;
    total++;
    if (!isThirdParty(name, origin)) continue;
    thirdParty++;
    try { hosts.add(new URL(name, origin).host); } catch { /* already counted */ }
  }
  return { total, own: total - thirdParty, thirdParty, hosts: [...hosts].sort() };
}

/** Readable verdict from the network monitor. */
export function verdict(summary) {
  if (!summary || summary.thirdParty === 0) {
    return { tone: 'ok', label: t('privacy.verdictOk'), detail: t('privacy.verdictOkDetail') };
  }
  return {
    tone: 'danger',
    label: tn('privacy.verdictBad', summary.thirdParty),
    detail: t('privacy.verdictBadDetail', { hosts: summary.hosts.join(', ') }),
  };
}
