import { h, field, switchBox, download, toast, segmented } from '../ui.js';
import { workbench, wbGroup } from '../workbench.js';
import { t } from '../i18n.js';
import { blobDraft, blobGet } from '../blob-store.js';
import {
  DEVICES, THEMES, NETWORKS, RECEIPTS, LIMIT, initials, newId, newScenario,
  mediaLength, moveEntry, readScenario, scenarioFile, viewportOffset,
} from '../lib/conversation.js';
import { IMAGE_ACCEPT, embedImage, screenImages, verifyScenarioImages } from '../conversation-images.js';
import { layoutScreen, paintScreen } from '../conversation-screen.js';

const STORAGE = 'tool.conversation';
const l = (key, vars) => t(`chatSim.${key}`, vars);

const button = (label, icon, onclick, style = '') => h('button.btn', {
  type: 'button', icon, onclick, class: style,
}, label);
const iconButton = (label, icon, onclick) => h('button.btn.icon.ghost', {
  type: 'button', title: label, 'aria-label': label, icon, onclick,
});
const row = (...children) => h('div.cs-controls', {}, ...children);
const grid = (...children) => h('div.grid2', {}, ...children);

function selectBox(label, value, options, update) {
  const select = h('select', {
    'aria-label': label, onchange: (e) => update(e.currentTarget.value),
  }, options.map(([key, name]) => h('option', { value: key, text: name })));
  select.value = String(value);
  return field(label, select);
}

function textBox(label, value, update, options = {}) {
  const { multiline, ...attrs } = options;
  return field(label, h(multiline ? 'textarea' : 'input', {
    type: multiline ? null : 'text', value, autocomplete: 'off', dir: 'auto',
    oninput: (e) => update(e.currentTarget.value), ...attrs,
  }));
}

function numberBox(label, value, min, max, update) {
  const control = h('input', { type: 'number', min, max, value, inputmode: 'numeric' });
  control.addEventListener('input', () => {
    if (control.value && control.validity.valid) update(control.valueAsNumber);
  });
  control.addEventListener('change', () => {
    const next = control.value ? Math.min(max, Math.max(min, Math.round(control.valueAsNumber))) : value;
    control.value = String(next);
    value = next;
    update(next);
  });
  return field(label, control);
}

const labeled = (values, prefix) => values.map((value) => [value, l(`${prefix}.${value}`)]);

const words = () => ({
  mark: l('mark'), group: l('group'), people: (n) => l('peopleCount', { n }),
  unnamed: (n) => l('unnamed', { n }), thread: l('thread'), compose: l('compose'),
  typing: (name) => l('typingLabel', { name }),
  receipts: Object.fromEntries(RECEIPTS.map((key) => [key, l(`status.${key}`)])),
});

export default {
  id: 'conversation',
  mount(root) {
    const copyWords = words();
    const sample = Object.fromEntries(
      ['me', 'contact', 'date', 'hello', 'reply', 'place'].map((key) => [key, l(`sample.${key}`)]),
    );
    let state = newScenario(sample);
    let revision = 0;
    let disposed = false;
    let frame = 0;
    let scene = null;
    let selected = '';
    let expanded = false;
    let exporting = false;
    let importRevision = 0;
    let drag = null;

    const canvas = h('canvas.cs-screen', { role: 'img', 'aria-label': l('preview') });
    const stage = h('div.cs-preview', {}, canvas);
    const dimensions = h('span.cs-dimensions');
    const range = h('input.cs-range', {
      type: 'range', min: 0, value: 0, hidden: true, 'aria-label': l('position'),
      oninput: () => {
        state.offset = Number(range.value) === Number(range.max) ? null : Number(range.value);
        changed(false);
      },
    });
    const zoomLabel = h('span', { text: l('expand') });
    const zoom = h('button.btn.sm', {
      type: 'button', icon: 'fit', 'aria-pressed': 'false',
      onclick: () => {
        expanded = !expanded;
        wb.el.classList.toggle('cs-expanded', expanded);
        zoom.setAttribute('aria-pressed', String(expanded));
        zoomLabel.textContent = l(expanded ? 'reduce' : 'expand');
        wb.fit();
        drawSoon();
      },
    }, zoomLabel);

    const draft = blobDraft(STORAGE, () => scenarioFile(state));
    const images = screenImages(() => drawSoon());
    const measure = document.createElement('canvas').getContext('2d');

    function changed(invalidate = true) {
      revision++;
      if (invalidate) scene = null;
      draft.schedule();
      drawSoon();
    }

    function update(target, key, value) {
      if (target[key] === value) return;
      target[key] = value;
      changed();
    }

    function drawSoon() {
      if (!disposed && !frame) frame = requestAnimationFrame(draw);
    }

    function draw() {
      frame = 0;
      scene ??= layoutScreen(measure, state, copyWords);
      const { width, height, overflow } = scene;
      const availableWidth = Math.max(1, stage.clientWidth - 20);
      const availableHeight = Math.max(1, stage.clientHeight - 20);
      const fit = Math.min(availableWidth / width, availableHeight / height, 1);
      const displayScale = expanded && !wb.el.classList.contains('is-compact') ? 1 : fit;
      canvas.style.width = `${Math.floor(width * displayScale)}px`;
      canvas.style.height = `${Math.floor(height * displayScale)}px`;
      paintScreen(canvas, scene, state.offset, Math.min(3, displayScale * devicePixelRatio), images.get);
      dimensions.textContent = l('pixels', { width: width * state.scale, height: height * state.scale });
      range.hidden = overflow === 0;
      range.max = String(overflow);
      range.value = String(viewportOffset(state.offset, overflow));
    }

    const names = () => state.people.map((p, i) => [p.id, p.name.trim() || copyWords.unnamed(i + 1)]);
    const personName = (id) => names().find(([key]) => key === id)?.[1] ?? '';
    const bindText = (key, label, attrs) => textBox(l(label), state[key], (value) => update(state, key, value), attrs);
    const bindSelect = (key, label, options) => selectBox(l(label), state[key], options, (value) => update(state, key, value));
    const appearance = h('div.stack');
    const screenSettings = h('div.stack');
    const peoplePanel = h('div.stack');
    const messageList = h('ol.cs-message-list');
    const messageEditor = h('div.cs-message-editor');
    const typingPicker = h('div');
    const messageRows = new Map();

    function renderAppearance() {
      appearance.replaceChildren(
        wbGroup(null,
          bindSelect('theme', 'theme', labeled(THEMES, 'theme')),
          segmented(labeled(['light', 'dark'], 'mode').map(([value, label]) => ({ value, label })),
            state.mode, (value) => update(state, 'mode', value)),
          bindText('title', 'title', { maxlength: LIMIT.name }),
          bindText('subtitle', 'subtitle', { maxlength: LIMIT.name }),
          switchBox(l('group'), state.group, (value) => update(state, 'group', value))),
        wbGroup(l('composer'), bindText('draft', 'draft', { maxlength: LIMIT.name }), typingPicker),
      );
      renderTyping();
    }

    function renderScreenSettings() {
      const customSize = grid(
        numberBox(l('width'), state.width, 320, 1024, (value) => update(state, 'width', value)),
        numberBox(l('height'), state.height, 520, 1400, (value) => update(state, 'height', value)),
      );
      customSize.hidden = state.device !== 'custom';
      const presets = Object.entries(DEVICES).map(([id, [width, height]]) => [
        id, `${l(`device.${id}`)} · ${width} × ${height}`,
      ]);
      screenSettings.replaceChildren(
        wbGroup(l('device'),
          selectBox(l('format'), state.device, [...presets, ['custom', l('device.custom')]], (value) => {
            update(state, 'device', value);
            customSize.hidden = value !== 'custom';
          }),
          customSize,
          selectBox(l('scale'), state.scale, [1, 2, 3].map((n) => [n, `${n}×`]),
            (value) => update(state, 'scale', Number(value)))),
        wbGroup(l('statusBar'),
          grid(bindText('clock', 'time', { type: 'time' }), bindText('carrier', 'carrier', { maxlength: 24 })),
          grid(
            numberBox(l('battery'), state.battery, 0, 100, (value) => update(state, 'battery', value)),
            numberBox(l('signal'), state.signal, 0, 4, (value) => update(state, 'signal', value))),
          bindSelect('network', 'network', NETWORKS.map((value) => [
            value, ['wifi', 'offline'].includes(value) ? l(`network.${value}`) : value,
          ]))),
        wbGroup(l('scenario'),
          row(button(l('save'), 'download', saveJson), button(l('open'), 'upload', () => jsonInput.click()),
            button(l('new'), 'file', newBlankScenario)),
          h('p.wb-note', { text: l('local') })),
      );
    }

    function renderTyping() {
      typingPicker.replaceChildren(bindSelect('typing', 'typing', [['', l('nobody')], ...names()]));
    }

    const pendingImages = new WeakMap();

    function mediaPicker(target, avatar = false) {
      const title = l(avatar ? 'avatar' : 'attachment');
      const selection = h('input', {
        type: 'file', accept: IMAGE_ACCEPT, 'aria-label': title, class: 'cs-file',
        onchange: () => {
          const [file] = selection.files;
          selection.value = '';
          if (file) loadImage(file, target, avatar, sync);
        },
      });
      const thumb = h('span.cs-thumb', { 'aria-hidden': 'true' });
      const remove = iconButton(l('removeImage'), 'x', () => {
        pendingImages.delete(target);
        update(target, 'image', null);
        images.retain(state);
        sync();
      });
      function sync() {
        remove.hidden = !target.image;
        thumb.replaceChildren(target.image
          ? h('img', { src: target.image.data, alt: '' })
          : avatar ? initials(target.name) || '•' : h('span', { icon: 'image' }));
        syncRow(target);
      }
      sync();
      return {
        el: row(thumb, h('label.btn.sm.cs-pick', {}, h('span', { icon: 'upload' }), title, selection), remove),
        sync,
      };
    }

    async function loadImage(file, target, avatar, refresh) {
      const key = Symbol();
      pendingImages.set(target, key);
      const isCurrent = () => !disposed && pendingImages.get(target) === key
        && (avatar ? state.people : state.entries).includes(target);
      try {
        const image = await embedImage(file, avatar);
        if (!isCurrent()) return;
        if (mediaLength(state) - (target.image?.data.length ?? 0) + image.data.length > LIMIT.mediaLength) {
          toast(l('imageBudget'), 'err');
          return;
        }
        update(target, 'image', image);
        images.retain(state);
        refresh();
      } catch {
        if (isCurrent()) toast(l('imageError'), 'err');
      } finally {
        if (pendingImages.get(target) === key) pendingImages.delete(target);
      }
    }

    const addPerson = button(l('addPerson'), 'plus', () => {
      if (state.people.length >= LIMIT.people) return;
      const person = { id: newId(), name: copyWords.unnamed(state.people.length + 1), image: null };
      state.people.push(person);
      state.group = true;
      changed();
      renderPeople();
      renderAppearance();
      renderMessages();
      peoplePanel.querySelector(`[data-person="${person.id}"] input[type="text"]`)?.focus();
    });

    function renderPeople() {
      const people = state.people.map((person, i) => {
        const media = mediaPicker(person, true);
        const nickname = textBox(l(i === 0 ? 'yourName' : 'nickname'), person.name, (value) => {
          update(person, 'name', value);
          media.sync();
          renderTyping();
          renderMessages();
        }, { maxlength: LIMIT.name });
        const remove = i < 2 ? null : button(l('removePerson'), 'trash', () => {
          if (state.entries.some((e) => e.from === person.id)) return;
          state.people.splice(state.people.indexOf(person), 1);
          if (state.typing === person.id) state.typing = '';
          images.retain(state);
          changed();
          renderPeople();
          renderTyping();
          renderMessages();
          addPerson.focus();
        }, 'sm');
        if (remove) {
          remove.disabled = state.entries.some((e) => e.from === person.id);
          if (remove.disabled) remove.title = l('personUsed');
        }
        const panel = wbGroup(null, nickname, media.el, remove);
        panel.dataset.person = person.id;
        return panel;
      });
      addPerson.disabled = state.people.length >= LIMIT.people;
      peoplePanel.replaceChildren(...people, addPerson);
    }

    const addMessage = button(l('addMessage'), 'plus', () => addEntry('message'), 'sm');
    const addDate = button(l('addDate'), 'calendar', () => addEntry('date'), 'sm');
    const moveUp = button(l('moveUp'), null, () => step(-1), 'sm');
    const moveDown = button(l('moveDown'), null, () => step(1), 'sm');

    function addEntry(kind) {
      if (state.entries.length >= LIMIT.entries) return;
      const id = newId();
      const lastMessage = state.entries.findLast((e) => e.kind === 'message');
      state.entries.push(kind === 'date'
        ? { id, kind, text: l('sample.date') }
        : {
          id, kind, from: lastMessage?.from === state.people[0].id ? state.people[1].id : state.people[0].id,
          text: '', time: state.clock, reaction: '', status: 'none', image: null,
        });
      state.offset = null;
      changed();
      chooseEntry(id, true);
    }

    function step(direction) {
      const index = state.entries.findIndex(({ id }) => id === selected);
      reorder(selected, state.entries[index + direction]?.id);
      if (direction === -1 && moveUp.disabled) moveDown.focus();
      if (direction === 1 && moveDown.disabled) moveUp.focus();
    }

    function reorder(from, to) {
      if (!moveEntry(state.entries, from, to)) return;
      changed();
      renderList();
    }

    function chooseEntry(id, focusText = false) {
      selected = selected === id && !focusText ? '' : id;
      renderList();
      renderEntryEditor();
      if (selected) {
        const first = messageEditor.querySelector('input,textarea');
        if (focusText) first?.focus({ preventScroll: true });
        reveal(messageEditor);
      } else {
        messageRows.get(id)?.button.focus();
      }
    }

    function reveal(node) {
      const scroller = node.closest('.wb-panels');
      if (!scroller) return;
      scroller.scrollTop += node.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 12;
    }

    function syncRow(entry) {
      const refs = messageRows.get(entry.id);
      if (!refs) return;
      const { title, who } = refs;
      who.textContent = entry.kind === 'date' ? l('date') : personName(entry.from);
      title.textContent = entry.text.trim() || l(entry.image ? 'attachment' : 'emptyMessage');
    }

    function updateEntry(entry, key, value) {
      update(entry, key, value);
      syncRow(entry);
    }

    function renderEntryEditor() {
      const entry = state.entries.find(({ id }) => id === selected);
      messageEditor.hidden = !entry;
      if (!entry) {
        messageEditor.replaceChildren();
        return;
      }
      const isDate = entry.kind === 'date';
      const text = textBox(l(isDate ? 'dateLabel' : 'message'), entry.text, (v) => updateEntry(entry, 'text', v),
        { maxlength: isDate ? LIMIT.name : LIMIT.text, multiline: !isDate, rows: 3 });
      const by = (value) => {
        updateEntry(entry, 'from', value);
        receipt.hidden = value !== state.people[0].id;
        renderPeople();
      };
      const receipt = isDate ? null : selectBox(l('receipt'), entry.status, labeled(RECEIPTS, 'status'),
        (value) => updateEntry(entry, 'status', value));
      if (receipt) receipt.hidden = entry.from !== state.people[0].id;
      const remove = button(l('deleteEntry'), 'trash', () => {
        state.entries.splice(state.entries.indexOf(entry), 1);
        selected = '';
        images.retain(state);
        changed();
        renderMessages();
        renderPeople();
        addMessage.focus();
      }, 'sm');
      messageEditor.replaceChildren(
        h('div.cs-editor-title', {}, l(isDate ? 'editDate' : 'editMessage'),
          iconButton(l('closeEditor'), 'x', () => chooseEntry(entry.id))),
        text,
        ...(isDate ? [] : [
          grid(selectBox(l('author'), entry.from, names(), by),
            textBox(l('time'), entry.time, (v) => updateEntry(entry, 'time', v), { type: 'time' })),
          grid(receipt, textBox(l('reaction'), entry.reaction, (v) => updateEntry(entry, 'reaction', v), { maxlength: LIMIT.reaction })),
          mediaPicker(entry).el,
        ]),
        row(moveUp, moveDown, remove),
      );
    }

    function renderList() {
      messageRows.clear();
      messageList.replaceChildren(...state.entries.map((entry) => {
        const grip = h('span.cs-grip', {
          icon: 'grip', title: l('drag'), 'aria-hidden': 'true',
          onpointerdown: (event) => startDrag(event, entry.id),
        });
        const who = h('span.cs-author');
        const title = h('span.cs-message-text', { dir: 'auto' });
        const btn = h('button.cs-entry-button', {
          type: 'button', 'aria-expanded': String(entry.id === selected),
          onclick: () => chooseEntry(entry.id),
        }, who, title);
        const item = h('li.cs-entry', { dataset: { entry: entry.id } }, grip, btn);
        messageRows.set(entry.id, { item, who, title, button: btn });
        syncRow(entry);
        return item;
      }));
      const index = state.entries.findIndex(({ id }) => id === selected);
      moveUp.disabled = index <= 0;
      moveDown.disabled = index < 0 || index >= state.entries.length - 1;
      addDate.disabled = addMessage.disabled = state.entries.length >= LIMIT.entries;
    }

    function renderMessages() {
      renderList();
      renderEntryEditor();
    }

    function markDrop(x, y) {
      const target = document.elementFromPoint(x, y)?.closest('.cs-entry');
      drag.target?.classList.remove('cs-drop');
      drag.target = target && messageList.contains(target) && target.dataset.entry !== drag.id ? target : null;
      drag.target?.classList.add('cs-drop');
    }

    function dragScroll() {
      if (!drag) return;
      const { scroller, y, x } = drag;
      const bounds = scroller.getBoundingClientRect();
      if (y < bounds.top + 30) scroller.scrollTop -= 8;
      if (y > bounds.bottom - 30) scroller.scrollTop += 8;
      markDrop(x, y);
      drag.frame = requestAnimationFrame(dragScroll);
    }

    function startDrag(event, id) {
      if (event.button !== 0 || drag) return;
      const scroller = messageList.closest('.wb-panels');
      drag = {
        id, scroller, pointer: event.pointerId, x: event.clientX, y: event.clientY,
        target: null, frame: requestAnimationFrame(dragScroll),
      };
      event.preventDefault();
      event.currentTarget.setPointerCapture(event.pointerId);
      messageRows.get(id).item.classList.add('cs-dragging');
    }

    function endDrag(event) {
      if (!drag || (event && event.pointerId !== drag.pointer)) return;
      const { id, target } = drag;
      cancelAnimationFrame(drag.frame);
      target?.classList.remove('cs-drop');
      messageRows.get(id)?.item.classList.remove('cs-dragging');
      drag = null;
      if (event?.type === 'pointerup' && target) reorder(id, target.dataset.entry);
    }
    messageList.addEventListener('pointermove', (event) => {
      if (drag?.pointer === event.pointerId) {
        drag.x = event.clientX;
        drag.y = event.clientY;
        markDrop(drag.x, drag.y);
      }
    });
    for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) messageList.addEventListener(name, endDrag);

    function saveJson() {
      download('conversation.json', JSON.stringify(scenarioFile(state), null, 2), 'application/json');
    }

    function newBlankScenario() {
      if (!window.confirm(l('confirmNew'))) return;
      const next = newScenario(sample);
      for (const key of ['theme', 'mode', 'device', 'width', 'height', 'scale']) next[key] = state[key];
      next.entries = [];
      importRevision++;
      replaceScenario(next);
      changed();
    }

    function replaceScenario(next) {
      endDrag();
      state = next;
      selected = '';
      images.retain(state);
      renderAppearance();
      renderScreenSettings();
      renderPeople();
      renderMessages();
      scene = null;
      drawSoon();
    }

    async function importJson(file) {
      const token = ++importRevision;
      try {
        if (file.size > LIMIT.jsonBytes) throw new Error('json-size');
        const next = readScenario(JSON.parse(await file.text()));
        await verifyScenarioImages(next);
        if (disposed || token !== importRevision) return;
        replaceScenario(next);
        changed();
        toast(l('opened'));
      } catch {
        if (!disposed && token === importRevision) toast(l('openError'), 'err');
      }
    }

    const jsonInput = h('input', {
      type: 'file', accept: '.json,application/json', hidden: true,
      'aria-label': l('open'),
      onchange: () => {
        const [file] = jsonInput.files;
        jsonInput.value = '';
        if (file) importJson(file);
      },
    });

    function renderPng() {
      const snapshot = structuredClone(state);
      const output = document.createElement('canvas');
      const capture = layoutScreen(measure, snapshot, copyWords);
      return images.output(output, capture, (getImage) => {
        paintScreen(output, capture, snapshot.offset, snapshot.scale, getImage);
      });
    }

    async function exportPng(copy) {
      if (exporting) return;
      exporting = true;
      pngButton.disabled = copyButton.disabled = true;
      try {
        if (copy && (!navigator.clipboard?.write || typeof ClipboardItem !== 'function')) {
          toast(l('clipboardError'), 'err');
          return;
        }
        const png = renderPng();
        if (copy) {
          try {
            // Keep the clipboard write in the original click, including on Safari.
            await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
          } catch {
            await png.catch(() => {});
            throw new Error('clipboard');
          }
          toast(t('ui.copied'));
        } else {
          download('conversation.png', await png, 'image/png');
        }
      } catch {
        toast(l(copy ? 'clipboardError' : 'exportError'), 'err');
      } finally {
        exporting = false;
        pngButton.disabled = copyButton.disabled = false;
      }
    }
    const pngButton = button(l('png'), 'download', () => exportPng(false), 'primary');
    const copyButton = button(l('copy'), 'copy', () => exportPng(true));

    const wb = workbench({
      id: 'conversation', railWidth: 350,
      sections: [
        { id: 'appearance', label: l('appearance'), icon: 'palette', body: appearance },
        { id: 'people', label: l('people'), icon: 'smile', body: peoplePanel },
        { id: 'messages', label: l('messages'), icon: 'type', body: h('div.stack', {},
          row(addMessage, addDate), messageEditor, messageList) },
        { id: 'screen', label: l('screen'), icon: 'phone', body: screenSettings },
      ],
      actions: [pngButton, copyButton],
      bar: h('div.cs-toolbar', {}, dimensions, range, zoom),
      stage,
    });
    wb.onFit(drawSoon);
    root.append(wb.el, jsonInput);

    renderAppearance();
    renderScreenSettings();
    renderPeople();
    renderMessages();
    drawSoon();

    blobGet(STORAGE).then((saved) => {
      if (!saved || disposed || revision) return;
      let next;
      try { next = readScenario(saved); } catch { return; }
      replaceScenario(next);
    });

    root.addEventListener('sak:unmount', () => {
      disposed = true;
      cancelAnimationFrame(frame);
      endDrag();
      images.clear();
      draft.dispose();
    }, { once: true });
  },
};
