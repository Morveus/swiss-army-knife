/* Fuseaux horaires : comparer une heure, et trouver le créneau qui va à tout
   le monde.

   Rien n'est calculé ici : l'arithmétique des fuseaux vit dans
   `lib/timezones.js`, qui ne connaît qu'`Intl`. Ce module ne fait que la
   mettre à l'écran — et il le fait avec `createElement` et `textContent`,
   jamais avec du HTML : les noms de fuseaux viennent du navigateur, mais un
   nom reste du texte. */

import { h, field, copy, toast } from '../ui.js';
import { store } from '../store.js';
import { t, locale } from '../i18n.js';
import {
  MAX_ZONES, CURSOR_STEP,
  listZones, localZone, isValidZone, sanitizeZones, searchZones,
  cityOf, regionOf, offsetMinutes, formatOffset, formatClock, formatDayOffset,
  parseIsoDate, formatIsoDate, startOfDay, hoursInDay, zoneParts,
  buildGrid, commonSlots, nextTransition, clampCursor,
} from '../lib/timezones.js';
import { workbench, wbGroup } from '../workbench.js';

/** Ce qu'on propose quand personne n'a encore rien choisi. */
const SUGGESTED = ['UTC', 'Europe/Paris', 'America/New_York', 'Asia/Tokyo'];

const HOUR_MS = 3600000;

/** La date d'aujourd'hui, telle que la lit le fuseau de référence. */
function todayIn(zone) {
  const p = zoneParts(zone, Date.now());
  return { year: p.year, month: p.month, day: p.day };
}

export default {
  id: 'timezones',
  mount(root) {
    const home = localZone();
    const { s, save } = store('tool.timezones', {
      zones: [], reference: '', date: '', cursor: 9 * 60,
      bizStart: 9, bizEnd: 18, hour12: false,
    });

    /* Tout ce qui sort du `localStorage` est relu : la liste est validée par
       `Intl`, la référence doit faire partie des fuseaux retenus, et les
       bornes d'heures ouvrables sont ramenées dans [0, 24]. */
    let zones = sanitizeZones(s.zones);
    if (zones.length === 0) {
      zones = sanitizeZones([home, ...SUGGESTED.filter((z) => z !== home)].slice(0, 4));
    }
    let reference = isValidZone(s.reference) && zones.includes(s.reference) ? s.reference : zones[0];
    let date = parseIsoDate(s.date) || todayIn(reference);
    let cursor = clampCursor(s.cursor, { hours: hoursInDay(reference, date) });
    const bizStart = Number.isInteger(s.bizStart) && s.bizStart >= 0 && s.bizStart <= 24 ? s.bizStart : 9;
    const bizEnd = Number.isInteger(s.bizEnd) && s.bizEnd >= 0 && s.bizEnd <= 24 ? s.bizEnd : 18;
    let hour12 = !!s.hour12;

    const persist = () => {
      s.zones = zones.slice();
      s.reference = reference;
      s.date = formatIsoDate(date);
      s.cursor = cursor;
      s.hour12 = hour12;
      save();
    };

    /* ------------------------------- Contrôles ------------------------------- */

    const refSelect = h('select', { onchange: () => { reference = refSelect.value; syncCursorBounds(); render(); } });
    const dateInput = h('input', {
      type: 'date', value: formatIsoDate(date),
      onchange: () => {
        const parsed = parseIsoDate(dateInput.value);
        if (!parsed) { dateInput.value = formatIsoDate(date); return; }
        date = parsed;
        syncCursorBounds();
        render();
      },
    });
    const cursorInput = h('input', {
      type: 'range', min: '0', max: String(24 * 60 - CURSOR_STEP), step: String(CURSOR_STEP), value: String(cursor),
      oninput: () => { cursor = clampCursor(cursorInput.value, { hours: hoursInDay(reference, date) }); render(); },
    });
    const bizStartInput = h('input', { type: 'number', min: '0', max: '24', step: '1', value: String(bizStart) });
    const bizEndInput = h('input', { type: 'number', min: '0', max: '24', step: '1', value: String(bizEnd) });
    for (const input of [bizStartInput, bizEndInput]) {
      input.addEventListener('input', () => {
        s.bizStart = clampBiz(bizStartInput.value, 9);
        s.bizEnd = clampBiz(bizEndInput.value, 18);
        render();
      });
    }
    const hour12Input = h('input', {
      type: 'checkbox', checked: hour12,
      onchange: () => { hour12 = hour12Input.checked; render(); },
    });

    const searchInput = h('input', {
      type: 'search', spellcheck: 'false', autocomplete: 'off',
      placeholder: t('tz.searchPlaceholder'),
      oninput: () => renderSearch(),
    });
    const searchResults = h('div.tz-results');

    const summary = h('div.row');
    const grid = h('div.tz-grid');
    const slots = h('div.row');

    /* ----------------------------- Le catalogue ----------------------------- */

    // `Intl.supportedValuesOf` rend quelques centaines d'identifiants : on ne
    // le redemande pas à chaque frappe.
    const catalogue = listZones();

    function clampBiz(value, fallback) {
      const n = Math.trunc(Number(value));
      return Number.isFinite(n) && n >= 0 && n <= 24 ? n : fallback;
    }

    function syncCursorBounds() {
      const span = hoursInDay(reference, date);
      cursorInput.max = String(span * 60 - CURSOR_STEP);
      cursor = clampCursor(cursor, { hours: span });
      cursorInput.value = String(cursor);
    }

    function addZone(zone) {
      if (!isValidZone(zone)) { toast(t('tz.unknownZone'), 'err'); return; }
      if (zones.includes(zone)) { toast(t('tz.alreadyThere')); return; }
      if (zones.length >= MAX_ZONES) { toast(t('tz.limitReached', { n: MAX_ZONES }), 'err'); return; }
      zones = [...zones, zone];
      searchInput.value = '';
      render();
    }

    function removeZone(zone) {
      zones = zones.filter((z) => z !== zone);
      if (!zones.includes(reference)) reference = zones[0] || home;
      render();
    }

    function moveZone(zone, delta) {
      const i = zones.indexOf(zone);
      const j = i + delta;
      if (i === -1 || j < 0 || j >= zones.length) return;
      const next = zones.slice();
      [next[i], next[j]] = [next[j], next[i]];
      zones = next;
      render();
    }

    /* -------------------------------- Rendus -------------------------------- */

    function renderSearch() {
      const query = searchInput.value;
      searchResults.replaceChildren();
      if (!query.trim()) return;
      const found = searchZones(catalogue, query, { limit: 24 });
      if (found.length === 0) {
        searchResults.appendChild(h('div.empty', { text: t('tz.noZoneMatch') }));
        return;
      }
      for (const zone of found) {
        const already = zones.includes(zone);
        searchResults.appendChild(h('button.tz-result', {
          type: 'button', disabled: already, onclick: () => addZone(zone),
        },
          h('span.tz-result-city', { text: cityOf(zone) }),
          h('span.tz-result-region', { text: regionOf(zone) || zone }),
          h('span.chip', { text: formatOffset(offsetMinutes(zone, Date.now())) })));
      }
    }

    /* La colonne des libellés est étroite : la pastille dit l'essentiel, et
       l'attribut `title` porte la phrase entière. */
    function transitionChip(zone, atMs) {
      const next = nextTransition(zone, atMs);
      if (!next) return h('span.chip', { text: t('tz.noDst') });
      const when = new Intl.DateTimeFormat(locale(), { timeZone: zone, dateStyle: 'medium' }).format(new Date(next.at));
      const hours = Math.abs(next.delta) / 60;
      return h('span.chip.warn', {
        text: t('tz.dstShort', { sign: next.delta > 0 ? '+' : '−', h: hours, date: when }),
        title: t(next.delta > 0 ? 'tz.dstForward' : 'tz.dstBack', { h: hours, date: when }),
      });
    }

    function render() {
      const span = hoursInDay(reference, date);
      const dayStart = startOfDay(reference, date);
      const cursorAt = dayStart + cursor * 60000;
      const business = { start: clampBiz(bizStartInput.value, 9), end: clampBiz(bizEndInput.value, 18) };
      const model = buildGrid({ zones, reference, dayStartMs: dayStart, atMs: cursorAt, hours: span, business });
      const cursorColumn = Math.min(Math.floor(cursor / 60), span - 1);

      /* Le sélecteur de référence suit la liste des fuseaux retenus. */
      refSelect.replaceChildren(...zones.map((zone) => h('option', {
        value: zone, selected: zone === reference, text: `${cityOf(zone)} · ${zone}`,
      })));

      /* Le bandeau du haut : l'instant choisi, dit dans le fuseau de référence. */
      const refParts = zoneParts(reference, cursorAt);
      summary.replaceChildren(...[
        h('span.chip.accent', { text: formatClock(refParts.hour, refParts.minute, { hour12 }) }),
        h('span.chip', {
          text: new Intl.DateTimeFormat(locale(), { timeZone: reference, dateStyle: 'full' }).format(new Date(cursorAt)),
        }),
        h('span.chip', { text: formatOffset(offsetMinutes(reference, cursorAt)) }),
        span === 24 ? null : h('span.chip.warn', { text: t('tz.shortDay', { n: span }) }),
        h('button.btn.sm.ghost', {
          type: 'button', icon: 'clock', onclick: () => {
            date = todayIn(reference);
            dateInput.value = formatIsoDate(date);
            const nowStart = startOfDay(reference, date);
            cursor = clampCursor(Math.round((Date.now() - nowStart) / 60000), { hours: hoursInDay(reference, date) });
            syncCursorBounds();
            render();
          },
        }, t('tz.now')),
        h('button.btn.sm.ghost', {
          type: 'button', icon: 'copy', onclick: () => copy(zones.map((zone) => {
            const p = zoneParts(zone, cursorAt);
            return `${zone}\t${formatClock(p.hour, p.minute, { hour12 })}\t${formatOffset(offsetMinutes(zone, cursorAt))}`;
          }).join('\n')),
        }, t('tz.copyAll')),
      // `replaceChildren`, contrairement à `h()`, écrirait « null » en toutes
      // lettres : la liste est filtrée avant d'y entrer.
      ].filter(Boolean));

      /* La bande : une ligne d'en-tête (les heures de la référence), puis une
         ligne par fuseau. */
      grid.replaceChildren();
      if (zones.length === 0) {
        grid.appendChild(h('div.empty', { text: t('tz.noZones') }));
      } else {
        const stripStyle = { gridTemplateColumns: `repeat(${span}, minmax(0, 1fr))` };

        const head = h('div.tz-strip.tz-head', { style: stripStyle });
        for (const col of model.columns) {
          const p = zoneParts(reference, col.at);
          head.appendChild(h('div.tz-cell.tz-hour', {
            class: [model.commonHours[col.index] ? 'common' : '', col.index === cursorColumn ? 'cursor' : ''],
            text: String(p.hour).padStart(2, '0'),
          }));
        }
        grid.appendChild(h('div.tz-row', {},
          h('div.tz-label.tz-label-head', { text: t('tz.hoursIn', { zone: cityOf(reference) }) }), head));

        for (const row of model.rows) {
          const strip = h('div.tz-strip', { style: stripStyle });
          const stamp = new Intl.DateTimeFormat(locale(), { timeZone: row.zone, dateStyle: 'medium', timeStyle: 'short' });
          row.cells.forEach((cell, i) => {
            const node = h('div.tz-cell', {
              class: [cell.business ? 'biz' : '', cell.transition ? 'dst' : '', i === cursorColumn ? 'cursor' : ''],
              title: cell.transition
                ? t('tz.cellDst', { time: stamp.format(new Date(cell.transition.at)) })
                : stamp.format(new Date(model.columns[i].at)),
            }, h('span.tz-cell-h', { text: String(cell.hour).padStart(2, '0') }));
            // Minutes et décalage de date vont sur une seconde ligne : accolés
            // à l'heure, ils feraient déborder la cellule sur sa voisine.
            const shift = formatDayOffset(cell.dayOffset);
            const minutes = cell.minute === 0 ? '' : `:${String(cell.minute).padStart(2, '0')}`;
            if (minutes || shift) {
              node.appendChild(h('span.tz-cell-sub', {}, minutes ? h('span', { text: minutes }) : null,
                shift ? h('span.tz-cell-d', { text: shift }) : null));
            }
            strip.appendChild(node);
          });

          const at = zoneParts(row.zone, cursorAt);
          const dayShift = formatDayOffset(
            Math.round((Date.UTC(at.year, at.month - 1, at.day)
              - Date.UTC(refParts.year, refParts.month - 1, refParts.day)) / 86400000),
          );
          const inDay = row.cells.some((c) => c.transition);

          const label = h('div.tz-label', {},
            h('div.tz-name', {},
              h('strong', { text: cityOf(row.zone) }),
              h('span.tz-zone', { text: row.zone, title: row.zone }),
              h('button.btn.sm.ghost.icon.tz-up', { type: 'button', icon: 'chevron', title: t('tz.moveUp'), disabled: zones.indexOf(row.zone) === 0, onclick: () => moveZone(row.zone, -1) }),
              h('button.btn.sm.ghost.icon', { type: 'button', icon: 'x', title: t('tz.remove'), onclick: () => removeZone(row.zone) })),
            h('div.tz-time', {},
              h('span.tz-clock', { text: formatClock(at.hour, at.minute, { hour12 }) }),
              dayShift ? h('span.tz-day', { text: dayShift }) : null,
              h('span.chip', { text: formatOffset(row.offsetMinutes) }),
              h('span.chip', {
                class: row.deltaMinutes === 0 ? '' : 'accent',
                text: row.deltaMinutes === 0
                  ? t('tz.sameAsRef')
                  : t(row.deltaMinutes > 0 ? 'tz.ahead' : 'tz.behind', { d: formatOffset(Math.abs(row.deltaMinutes), { utcPrefix: false }).slice(1) }),
              })),
            h('div.tz-dstline', {},
              transitionChip(row.zone, cursorAt),
              inDay ? h('span.chip.danger', { text: t('tz.dstToday') }) : null),
          );

          grid.appendChild(h('div.tz-row', {}, label, strip));
        }
      }

      /* Les créneaux communs, en clair. */
      const found = commonSlots(model.commonHours);
      slots.replaceChildren(h('span.tz-slots-label', { text: t('tz.commonSlots') }));
      if (zones.length === 0) slots.appendChild(h('span.chip', { text: t('tz.noZones') }));
      else if (found.length === 0) slots.appendChild(h('span.chip.danger', { text: t('tz.noCommonSlot') }));
      else {
        for (const slot of found) {
          const from = zoneParts(reference, model.columns[slot.from].at);
          const to = zoneParts(reference, model.columns[slot.to].at + HOUR_MS);
          slots.appendChild(h('button.chip.ok.tz-slot', {
            type: 'button',
            text: `${formatClock(from.hour, from.minute, { hour12 })} → ${formatClock(to.hour, to.minute, { hour12 })}`,
            title: t('tz.jumpToSlot'),
            onclick: () => { cursor = clampCursor(slot.from * 60, { hours: span }); cursorInput.value = String(cursor); render(); },
          }));
        }
      }

      renderSearch();
      persist();
    }

    const wb = workbench({
      id: 'timezones',
      sections: [
        {
          id: 'input', label: t('wb.sec.input'), icon: 'globe',
          body: [field(t('tz.addZone'), searchInput, t('tz.addZoneHint')), searchResults],
        },
        {
          id: 'options', label: t('wb.sec.options'), icon: 'settings',
          body: [
            field(t('tz.reference'), refSelect, t('tz.referenceHint')),
            field(t('tz.date'), dateInput),
            wbGroup(t('tz.business'), h('div.tz-biz', {}, bizStartInput, h('span', { text: '→' }), bizEndInput)),
            h('label.switch', {}, hour12Input, h('span.track', {}, h('span.thumb')), h('span', { text: t('tz.hour12') })),
          ],
        },
      ],
      bar: summary,
      stage: h('div.stack', {},
        field(t('tz.cursor'), cursorInput),
        h('div.scroll-x', {}, grid),
        slots),
      stageScroll: 'scroll',
    });
    root.append(wb.el);

    syncCursorBounds();
    render();
  },
};
