import { h, card, copy, toast } from '../ui.js';
import { t, num } from '../i18n.js';
import { readSnapshot, toMarkdown } from '../lib/device.js';
import { workbench } from '../workbench.js';

/* What the browser knows about the current machine, on one screen.

   This tool reads and shows; it keeps nothing. There is no `store()` call
   here on purpose: persisting a snapshot would turn a diagnostic page into a
   stored fingerprint, which the tool exists not to be. Every value goes to
   the page through `textContent`, and nothing leaves the tab. */

/** A value that could not be read. */
const DASH = '-';

const yesNo = (v) => (typeof v === 'boolean' ? t(v ? 'di.yes' : 'di.no') : DASH);
const number = (v) => (v === null ? DASH : num(v));
const pair = (a, b) => (a === null || b === null ? DASH : `${num(a)} × ${num(b)}`);
const unit = (v, key) => (v === null ? DASH : t(key, { n: num(v) }));

/** Native orientation names ("portrait-primary") reduce to the two words a
    reader cares about; anything unexpected is shown as the browser said it. */
function orientationLabel(value) {
  if (!value) return DASH;
  if (value.startsWith('portrait')) return t('di.orient.portrait');
  if (value.startsWith('landscape')) return t('di.orient.landscape');
  return value;
}

/** A translated label for a known keyword, the keyword itself otherwise. */
const keyword = (value, prefix) => {
  if (!value) return DASH;
  const key = `${prefix}.${value}`;
  const label = t(key);
  return label === key ? value : label;
};

/** Turns a snapshot into the sections shown on screen and copied as Markdown.
    Order matters: it is the order of the bug report. */
export function sections(snap) {
  const { screen: s, window: w, browser: b, prefs: p, capabilities } = snap;
  return [
    {
      id: 'screen',
      title: t('di.screen'),
      rows: [
        [t('di.resolution'), pair(s.width, s.height)],
        [t('di.available'), pair(s.availWidth, s.availHeight)],
        [t('di.pixelRatio'), number(s.pixelRatio)],
        [t('di.orientation'), orientationLabel(s.orientation)],
        [t('di.colorDepth'), unit(s.colorDepth, 'di.bits')],
        [t('di.dynamicRange'), keyword(s.dynamicRange, 'di.range')],
      ],
    },
    {
      id: 'window',
      title: t('di.window'),
      rows: [
        [t('di.inner'), pair(w.innerWidth, w.innerHeight)],
        [t('di.outer'), pair(w.outerWidth, w.outerHeight)],
      ],
    },
    {
      id: 'browser',
      title: t('di.browser'),
      rows: [
        [t('di.userAgent'), b.userAgent || DASH],
        [t('di.languages'), b.languages.length ? b.languages.join(', ') : DASH],
        [t('di.platform'), b.platform || DASH],
        [t('di.cores'), number(b.cores)],
        [t('di.memory'), unit(b.memoryGb, 'di.gb')],
        [t('di.online'), yesNo(b.online)],
        [t('di.effectiveType'), b.effectiveType || DASH],
        [t('di.downlink'), unit(b.downlink, 'di.mbps')],
        [t('di.rtt'), unit(b.rtt, 'di.ms')],
      ],
    },
    {
      id: 'prefs',
      title: t('di.prefs'),
      rows: [
        [t('di.colorScheme'), keyword(p.colorScheme, 'di.scheme')],
        [t('di.reducedMotion'), yesNo(p.reducedMotion)],
        [t('di.contrast'), keyword(p.contrast, 'di.contrastValue')],
        [t('di.reducedData'), yesNo(p.reducedData)],
        [t('di.saveData'), yesNo(p.saveData)],
      ],
    },
    {
      id: 'capabilities',
      title: t('di.capabilities'),
      rows: capabilities.map(({ id, ok }) => [t(`di.cap.${id}`), yesNo(ok)]),
    },
  ];
}

const table = (rows) => h('div.scroll-x', {}, h('table.tbl', {}, h('tbody', {},
  ...rows.map(([label, value]) => h('tr', {},
    h('td', { text: label }),
    h('td.mono', { text: value }),
  )))));

export default {
  id: 'device-info',
  mount(root) {
    // Les cartes se rangent en colonnes quand la zone de travail est large.
    const host = h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(340px, 100%), 1fr))', gap: 'var(--sp-3)', alignItems: 'start' } });
    let current = [];

    const render = () => {
      current = sections(readSnapshot(window));
      host.replaceChildren(...current.map((section) => card(section.title, table(section.rows))));
    };

    // The window figures must follow the frame as it is dragged. Reading the
    // whole environment again is a handful of property reads and media
    // queries: cheap enough to do on every resize, and it also catches a
    // window moved onto a screen with a different pixel ratio.
    const onResize = () => render();
    window.addEventListener('resize', onResize);
    window.addEventListener('orientationchange', onResize);
    window.addEventListener('online', onResize);
    window.addEventListener('offline', onResize);
    root.addEventListener('sak:unmount', () => {
      window.removeEventListener('resize', onResize);
      window.removeEventListener('orientationchange', onResize);
      window.removeEventListener('online', onResize);
      window.removeEventListener('offline', onResize);
      current = [];
    });

    const copyMarkdown = () => {
      const text = toMarkdown(current, { title: t('di.reportTitle') });
      if (!text) { toast(t('di.nothingToCopy'), 'err'); return; }
      copy(text);
    };

    const wb = workbench({
      id: 'device-info',
      sections: [{ id: 'help', label: t('wb.sec.help'), icon: 'book', body: h('p', { text: t('di.notice') }) }],
      actions: [
        h('button.btn.sm', { type: 'button', icon: 'copy', onclick: copyMarkdown }, t('di.copyMarkdown')),
        h('button.btn.sm.ghost', { type: 'button', icon: 'refresh', onclick: render }, t('di.refresh')),
      ],
      stage: host,
      stageScroll: 'scroll',
    });
    root.append(wb.el);

    render();
  },
};
