/* DOM factory and small shared utilities.
   Security rule: `h()` never inserts HTML. The only HTML sink in the whole
   application is reserved for static icon markup (icons.js), and it goes
   through `iconHTML()` — the Trusted Types policy the CSP requires. */

import { iconHTML } from './icons.js';
import { t } from './i18n.js';

/**
 * Minimal hyperscript.
 * h('div.card#id', { onclick, class: [...], style: {...}, dataset: {...} }, ...children)
 * A string child becomes a text node: nothing is ever interpreted as HTML.
 */
export function h(spec, props, ...children) {
  const [tagPart, ...classParts] = String(spec).split('.');
  const [tag, id] = tagPart.split('#');
  const node = document.createElement(tag || 'div');
  if (id) node.id = id;
  for (const c of classParts) if (c) node.classList.add(c);

  if (props && (typeof props !== 'object' || props.nodeType || Array.isArray(props))) {
    children.unshift(props); props = null;
  }
  for (const [k, v] of Object.entries(props || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') node.className += (node.className ? ' ' : '') + (Array.isArray(v) ? v.join(' ') : v);
    else if (k === 'style' && typeof v === 'object') Object.assign(node.style, v);
    else if (k === 'dataset') for (const [dk, dv] of Object.entries(v)) node.dataset[dk] = dv;
    else if (k === 'text') node.textContent = v;
    else if (k === 'icon') node.insertAdjacentHTML('beforeend', iconHTML(v));
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
    else if (k === 'value' || k === 'checked' || k === 'disabled' || k === 'selected') node[k] = v;
    else node.setAttribute(k, v === true ? '' : v);
  }
  append(node, children);
  return node;
}

export function append(parent, children) {
  for (const c of children.flat(4)) {
    if (c === null || c === undefined || c === false || c === true) continue;
    parent.appendChild(c.nodeType ? c : document.createTextNode(String(c)));
  }
  return parent;
}

export const clear = (node) => { while (node.firstChild) node.removeChild(node.firstChild); return node; };
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

/* --------------------------------- Toasts --------------------------------- */
let toastHost = null;
export function toast(message, kind = '') {
  if (!toastHost) { toastHost = h('div.toasts', { role: 'status', 'aria-live': 'polite' }); document.body.appendChild(toastHost); }
  const node = h('div.toast', { class: kind, text: message });
  toastHost.appendChild(node);
  setTimeout(() => { node.style.opacity = '0'; node.style.transition = 'opacity 180ms'; }, 1900);
  setTimeout(() => node.remove(), 2150);
}

/* ------------------------------- Clipboard ------------------------------- */
export async function copy(text, label = null) {
  const value = String(text ?? '');
  const done = label ?? t('ui.copied');
  if (!value) { toast(t('ui.nothingToCopy'), 'err'); return false; }
  try {
    if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(value);
    else throw new Error('indisponible');
    toast(done);
    return true;
  } catch {
    // Fallback outside a secure context (http://): select inside a hidden textarea.
    const ta = h('textarea', { style: { position: 'fixed', opacity: '0', pointerEvents: 'none' }, value });
    document.body.appendChild(ta); ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    ta.remove();
    toast(ok ? done : t('ui.copyRefused'), ok ? '' : 'err');
    return ok;
  }
}

export function copyBtn(getText, { label = null, small = false } = {}) {
  const b = h(`button.btn${small ? '.sm' : ''}`, { type: 'button', title: t('ui.copy'), onclick: () => copy(getText()) }, h('span', { icon: 'copy' }), label ?? t('ui.copy'));
  return b;
}

/* -------------------------------- Download -------------------------------- */
export function download(filename, content, mime = 'application/octet-stream') {
  const blob = content instanceof Blob ? content : new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: filename });
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

/* --------------------------------- Forms --------------------------------- */
export function field(labelText, control, hint) {
  return h('label.field', {}, labelText, hint ? h('span.hint', { text: hint }) : null, control);
}

/** Wires a control onto persistent state: every keystroke is saved. */
export function bind(control, state, key, onChange) {
  const isCheck = control.type === 'checkbox';
  const isNum = control.type === 'number' || control.type === 'range';
  const current = state[key];
  if (current !== undefined && current !== null) {
    if (isCheck) control.checked = !!current; else control.value = String(current);
  }
  const handler = () => {
    state[key] = isCheck ? control.checked : (isNum ? Number(control.value) : control.value);
    onChange?.(state[key]);
  };
  control.addEventListener(isCheck || control.tagName === 'SELECT' ? 'change' : 'input', handler);
  if (!isCheck && control.tagName !== 'SELECT') control.addEventListener('change', handler);
  return control;
}

export function switchBox(labelText, checked, onchange) {
  const input = h('input', { type: 'checkbox', checked, onchange: (e) => onchange(e.target.checked) });
  return h('label.switch', {}, input, h('span.track', {}, h('span.thumb')), h('span', { text: labelText }));
}

export function segmented(options, value, onpick) {
  const wrap = h('div.seg', { role: 'group' });
  for (const o of options) {
    wrap.appendChild(h('button', {
      type: 'button', 'aria-pressed': String(o.value === value), text: o.label,
      onclick: () => {
        for (const b of wrap.children) b.setAttribute('aria-pressed', 'false');
        wrap.children[options.indexOf(o)].setAttribute('aria-pressed', 'true');
        onpick(o.value);
      },
    }));
  }
  return wrap;
}

export function card(title, ...body) {
  return h('section.card', {}, title ? h('header.card-head', { text: title }) : null, h('div.card-body.stack', {}, ...body));
}

/** Monospace output area, with an optional copy button. */
export function output(placeholder = null) {
  placeholder = placeholder ?? t('ui.outputPlaceholder');
  const pre = h('div.out', { dataset: { empty: placeholder } });
  pre.set = (text, isError = false) => { pre.textContent = text ?? ''; pre.classList.toggle('err', !!isError); return pre; };
  return pre;
}

/* -------------------------------- Sundries -------------------------------- */
export function debounce(fn, ms = 180) {
  let timer; return (...a) => { clearTimeout(timer); timer = setTimeout(() => fn(...a), ms); };
}

export function bytes(n) {
  if (!Number.isFinite(n)) return '-';
  const u = t('unit.bytes'); let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return `${n < 10 && i > 0 ? n.toFixed(1) : Math.round(n)} ${u[i]}`;
}

/** Switch wired onto persistent state (there is no "save" button). */
export function toggleRow(label, state, key, onchange) {
  const input = h('input', { type: 'checkbox', checked: !!state[key], onchange: (e) => { state[key] = e.target.checked; onchange?.(e.target.checked); } });
  return h('label.switch', {}, input, h('span.track', {}, h('span.thumb')), h('span', { text: label }));
}
