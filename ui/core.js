// Differ - shared UI plumbing: DOM helpers, icons, popovers, storage, the
// bridge to the native host and file encoding handling.
'use strict';

const $ = (sel, root) => (root || document).querySelector(sel);

// h('div.a.b', { onclick, title, dataset: {...}, style: {...} }, ...children)
function h(spec, attrs, ...kids) {
  const parts = spec.split('.');
  const el = document.createElement(parts[0] || 'div');
  if (parts.length > 1) el.className = parts.slice(1).join(' ');
  if (attrs) {
    for (const k of Object.keys(attrs)) {
      const v = attrs[k];
      if (v == null) continue;
      // false means "leave it out" - except for an on/off property such as spellcheck, where false is the value
      if (v === false && !(k in el && typeof el[k] === 'boolean')) continue;
      if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
      else if (k === 'dataset') Object.assign(el.dataset, v);
      else if (k === 'style') Object.assign(el.style, v);
      else if (k === 'class') el.className += (el.className ? ' ' : '') + v;
      else if (k in el && k !== 'list') el[k] = v;
      else el.setAttribute(k, v === true ? '' : v);
    }
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid == null || kid === false) continue;
    el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

// ------------------------------------------------------------------- icons
// 24x24 stroke icons. "gear" is from Feather Icons (MIT); the rest are drawn for this app.
const ICONS = {
  plus: '<path d="M12 5v14M5 12h14"/>',
  x: '<path d="M6 6l12 12M18 6L6 18"/>',
  chevDown: '<path d="M6 9l6 6 6-6"/>',
  chevRight: '<path d="M9 6l6 6-6 6"/>',
  chevsLeft: '<path d="M11 7l-5 5 5 5M18 7l-5 5 5 5"/>',
  chevsRight: '<path d="M6 7l5 5-5 5M13 7l5 5-5 5"/>',
  updown: '<path d="M8 10l4-4 4 4M8 14l4 4 4-4"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>',
  sliders: '<path d="M6 4v5M6 14v6M12 4v2M12 11v9M18 4v9M18 18v2"/><circle cx="6" cy="11.5" r="2.2"/><circle cx="12" cy="8.5" r="2.2"/><circle cx="18" cy="15.5" r="2.2"/>',
  history: '<path d="M3.5 12a8.5 8.5 0 1 0 2.6-6.1L3.5 8.5"/><path d="M3.5 4v4.5H8"/><path d="M12 7.5V12l3 2"/>',
  upload: '<path d="M12 15V4M7.5 8.5L12 4l4.5 4.5"/><path d="M4.5 14.5v4A1.5 1.5 0 0 0 6 20h12a1.5 1.5 0 0 0 1.5-1.5v-4"/>',
  save: '<path d="M12 4v11M7.5 10.5L12 15l4.5-4.5"/><path d="M4.5 14.5v4A1.5 1.5 0 0 0 6 20h12a1.5 1.5 0 0 0 1.5-1.5v-4"/>',
  minusCircle: '<circle cx="12" cy="12" r="8.5"/><path d="M8 12h8"/>',
  plusCircle: '<circle cx="12" cy="12" r="8.5"/><path d="M8 12h8M12 8v8"/>',
  checkCircle: '<circle cx="12" cy="12" r="8.5"/><path d="M8 12.4l2.8 2.8L16 9.6"/>',
  swap: '<path d="M4 8h13M13.5 4.5L17 8l-3.5 3.5"/><path d="M20 16H7M10.5 12.5L7 16l3.5 3.5"/>',
  arrowUp: '<path d="M12 19V5M6 11l6-6 6 6"/>',
  arrowDown: '<path d="M12 5v14M6 13l6 6 6-6"/>',
  arrowRight: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  arrowLeft: '<path d="M19 12H5M11 6l-6 6 6 6"/>',
  goto: '<circle cx="12" cy="12" r="8.5"/><path d="M8 12h8M12.5 8.5L16 12l-3.5 3.5"/>',
  pencil: '<path d="M4 20l1-4.5L15.5 5a2.1 2.1 0 0 1 3 3L8 18.5 4 20z"/><path d="M14 6.5l3 3"/>',
  copy: '<rect x="8.5" y="8.5" width="11" height="11" rx="2"/><path d="M5.5 15.5h-1a1 1 0 0 1-1-1v-10a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/>',
  file: '<path d="M13.5 3.5h-7A1.5 1.5 0 0 0 5 5v14a1.5 1.5 0 0 0 1.5 1.5h11A1.5 1.5 0 0 0 19 19V9z"/><path d="M13.5 3.5V9H19"/>',
  printer: '<path d="M7 9V4h10v5"/><rect x="4" y="9" width="16" height="8" rx="1.5"/><rect x="7" y="14" width="10" height="6"/>',
  trash: '<path d="M4.5 7h15M9.5 7V4.5h5V7M6.5 7l1 12.5h9l1-12.5"/>',
  undo: '<path d="M8 5L4 9l4 4"/><path d="M4 9h10a5.5 5.5 0 0 1 0 11h-3"/>',
  redo: '<path d="M16 5l4 4-4 4"/><path d="M20 9H10a5.5 5.5 0 0 0 0 11h3"/>',
  fold: '<path d="M8 9l4-4 4 4M8 15l4 4 4-4"/>',
  text: '<path d="M6 19l6-14 6 14M8.5 14h7"/>',
  info: '<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5M12 8v.5"/>',
  keyboard: '<rect x="3" y="6" width="18" height="12" rx="2"/><path d="M7 10h.5M11 10h.5M15 10h.5M7.5 14h9"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
  plug: '<path d="M9 7V3M15 7V3M7 7h10v4.5a5 5 0 0 1-10 0V7zM12 16.5V21"/>',
};
// The app mark (same geometry as tools/mkicon.c): two overlapping rounded
// squares. The overlap is white and carries a delta; what only the slanted
// square covers (left, bottom) is red, what only the upright one covers
// (top, right) is green. Each instance gets its own clip id.
let logoSeq = 0;
function logoSvg(sizePx) {
  const id = 'logo-clip-' + (++logoSeq);
  const slanted = 'x="3" y="4.3" width="16.4" height="16.4" rx="4" transform="rotate(-7 11.2 12.5)"';
  const upright = 'x="5.7" y="1.6" width="16.4" height="16.4" rx="4"';
  return '<svg class="logo" viewBox="0 0 24 24"' + (sizePx ? ' style="width:' + sizePx + 'px;height:' + sizePx + 'px"' : '') + '>' +
    '<defs><clipPath id="' + id + '"><rect ' + upright + '/></clipPath></defs>' +
    '<rect ' + slanted + ' fill="#e54d2e"/>' +
    '<rect ' + upright + ' fill="#12a594"/>' +
    '<g clip-path="url(#' + id + ')"><rect ' + slanted + ' fill="#fff"/></g>' +
    '<path d="M12.55 7.3L16.85 14.8H8.25Z" fill="none" stroke="#1a211e" stroke-width="2" stroke-linejoin="round"/></svg>';
}
const WC_SVG = {
  min: '<svg viewBox="0 0 10 10"><path d="M0 5.5h10"/></svg>',
  max: '<svg viewBox="0 0 10 10"><rect x=".5" y=".5" width="9" height="9"/></svg>',
  restore: '<svg viewBox="0 0 10 10"><path d="M2.5 2.5v-2h7v7h-2"/><rect x=".5" y="2.5" width="7" height="7"/></svg>',
  close: '<svg viewBox="0 0 10 10"><path d="M0 0l10 10M10 0L0 10"/></svg>',
};

function svg(markup) {
  const t = document.createElement('template');
  t.innerHTML = markup;   // static, app-authored markup only
  return t.content.firstChild;
}
function icon(name) {
  return svg('<svg class="ic" viewBox="0 0 24 24">' + ICONS[name] + '</svg>');
}

// ----------------------------------------------------------------- helpers
function debounce(fn, ms) {
  let t = 0;
  const d = (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
  d.cancel = () => clearTimeout(t);
  return d;
}
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const plural = (n, word) => n.toLocaleString() + ' ' + word + (n === 1 ? '' : 's');
const baseName = (p) => (p || '').replace(/^.*[\\/]/, '');

function timeAgo(ts) {
  const s = Math.max(0, (Date.now() - ts) / 1000);
  if (s < 45) return 'just now';
  if (s < 90) return '1 minute ago';
  if (s < 3600) return Math.round(s / 60) + ' minutes ago';
  if (s < 5400) return '1 hour ago';
  if (s < 86400) return Math.round(s / 3600) + ' hours ago';
  if (s < 172800) return 'yesterday';
  return Math.round(s / 86400) + ' days ago';
}
function fmtDate(ts) {
  return new Date(ts).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

function toast(msg, o) {
  o = o || {};
  const el = h('div.toast' + (o.error ? '.err' : ''), null, msg);
  if (o.action) el.append(h('button', { onclick: () => { o.action.run(); el.remove(); } }, o.action.label));
  $('#toasts').append(el);
  setTimeout(() => el.remove(), o.ms || (o.error ? 6000 : 3200));
  return el;
}

// Renders `text` into `el`, wrapping changed ranges in .hl and syntax tokens
// in .tk-* spans. `ranges` is [start, end, ...]; `toks` is [start, end, cls, ...].
function fillCode(el, text, ranges, toks, wrapTx) {
  const target = wrapTx ? el.appendChild(h('span.tx')) : el;
  const nr = ranges ? ranges.length : 0, nt = toks ? toks.length : 0;
  if (!nr && !nt) { if (text) target.append(text); return; }
  let ti = 0;
  // appends text[s, e) to `parent`, split by syntax tokens
  const emit = (parent, s, e) => {
    while (s < e) {
      while (ti < nt && toks[ti + 1] <= s) ti += 3;
      if (ti < nt && toks[ti] <= s) {
        const end = Math.min(e, toks[ti + 1]);
        const sp = document.createElement('span');
        sp.className = 'tk-' + toks[ti + 2];
        sp.textContent = text.slice(s, end);
        parent.appendChild(sp);
        s = end;
      } else {
        const end = ti < nt ? Math.min(e, toks[ti]) : e;
        parent.appendChild(document.createTextNode(text.slice(s, end)));
        s = end;
      }
    }
  };
  let pos = 0;
  for (let i = 0; i < nr; i += 2) {
    const s = ranges[i], e = ranges[i + 1];
    if (s > pos) emit(target, pos, s);
    const hl = document.createElement('span');
    hl.className = 'hl';
    emit(hl, s, e);
    target.appendChild(hl);
    pos = e;
  }
  if (pos < text.length) emit(target, pos, text.length);
}

// --------------------------------------------------------- popovers / menus
const Pop = {
  current: null,
  // Opens `content` next to `anchor`. place: 'below' | 'right' | 'below-end'
  open(anchor, content, o) {
    o = o || {};
    this.close();
    const el = h('div.pop', null, content);
    if (o.cls) el.classList.add(...o.cls.split(' '));
    $('#layer').append(el);
    const a = anchor.getBoundingClientRect();
    const w = el.offsetWidth, ht = el.offsetHeight;
    let x, y;
    if (o.place === 'right') { x = a.right + 10; y = a.top - 8; }
    else if (o.place === 'below-end') { x = a.right - w; y = a.bottom + 4; }
    else { x = a.left; y = a.bottom + 4; }
    if (y + ht > innerHeight - 8) y = Math.max(8, innerHeight - 8 - ht);
    if (x + w > innerWidth - 8) x = Math.max(8, innerWidth - 8 - w);
    el.style.left = Math.round(Math.max(8, x)) + 'px';
    el.style.top = Math.round(Math.max(44, y)) + 'px';
    anchor.classList.add('open');
    this.current = { el, anchor, onClose: o.onClose };
    return el;
  },
  close() {
    const c = this.current;
    if (!c) return;
    this.current = null;
    c.el.remove();
    c.anchor.classList.remove('open');
    if (c.onClose) c.onClose();
  },
  isOpenFor(anchor) { return !!this.current && this.current.anchor === anchor; },
};
document.addEventListener('mousedown', (e) => {
  const c = Pop.current;
  if (c && !c.el.contains(e.target) && !c.anchor.contains(e.target)) Pop.close();
}, true);
window.addEventListener('blur', () => Pop.close());
window.addEventListener('resize', () => Pop.close());

// items: { label, sub, on, icon, run, path } | { sep: true } | { header: 'text' }
function openMenu(anchor, items, o) {
  if (Pop.isOpenFor(anchor)) { Pop.close(); return; }
  const list = h('div.menu');
  for (const it of items) {
    if (it.sep) { list.append(h('div.menu-sep')); continue; }
    if (it.header) { list.append(h('div.menu-label', null, it.header)); continue; }
    if (it.empty) { list.append(h('div.menu-empty', null, it.empty)); continue; }
    const b = h('button.menu-item' + (it.on ? '.on' : '') + (it.path || it.note ? '.col' : ''), {
      onclick: () => { Pop.close(); it.run(); },
    });
    if (it.icon) b.append(icon(it.icon));
    b.append(h('span', null, it.label));
    if (it.path) b.append(h('span.mi-path', null, '‎' + it.path));
    if (it.note) b.append(h('span.mi-note', null, it.note));
    if (it.sub) b.append(h('span.mi-sub', null, it.sub));
    list.append(b);
  }
  Pop.open(anchor, list, o);
  const on = $('.menu-item.on', list);
  if (on) on.scrollIntoView({ block: 'center' });
}

function openModal(title, body, foot) {
  Pop.close();
  const before = document.activeElement;
  const close = () => {
    ov.remove();
    document.removeEventListener('keydown', onKey, true);
    if (before && before.isConnected && before.focus) before.focus({ preventScroll: true });
  };
  const onKey = (e) => {
    if (e.key === 'Escape') { e.stopPropagation(); close(); }
    // Tab stays inside the dialog
    else if (e.key === 'Tab') {
      const items = Array.from(ov.querySelectorAll('button, input, select, textarea, [tabindex]')).filter((x) => !x.disabled && x.tabIndex >= 0);
      if (!items.length) return;
      const first = items[0], last = items[items.length - 1];
      if (!ov.contains(document.activeElement) || (e.shiftKey && document.activeElement === first)) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
  };
  const ov = h('div.overlay', { onmousedown: (e) => { if (e.target === ov) close(); } },
    h('div.modal', null,
      h('div.modal-head', null, h('h3', null, title), h('button.btn.ghost.icon', { onclick: close, title: 'Close' }, icon('x'))),
      h('div.modal-body', null, body),
      foot ? h('div.modal-foot', null, foot) : null));
  $('#layer').append(ov);
  document.addEventListener('keydown', onKey, true);
  // The dialog takes the keyboard: Enter must not press whatever was focused underneath it again.
  const main = ov.querySelector('.modal-foot .btn.primary') || ov.querySelector('.modal-foot .btn:not(.danger)') || ov.querySelector('.modal-head button');
  if (main) main.focus({ preventScroll: true });
  return { close, el: ov };
}

// ----------------------------------------------------------------- storage
const DEFAULT_PREFS = {
  theme: 'system',          // system | light | dark
  palette: 'classic',       // classic | accessible
  fontSize: 12,
  tabSize: 4,
  contextLines: 3,
  restoreSession: true,
  keepHistory: true,
  sidebarMin: false,
  // defaults for new comparisons
  layout: 'split',          // split | unified
  precision: 'smart',       // smart | word | char
  hideUnchanged: false,
  ignoreWhitespace: false,
  nowrap: false,
  syntax: 'auto',           // auto | none | <language id>
  algorithm: 'smart',       // smart | patience | histogram | myers | lcs
  recent: [],
};

const Prefs = {
  data: Object.assign({}, DEFAULT_PREFS),
  listeners: [],
  // Only values that are valid for their key; anything else stays at its default.
  clean(raw) {
    const out = Object.assign({}, DEFAULT_PREFS);
    if (!raw || typeof raw !== 'object') return out;
    const oneOf = { theme: ['system', 'light', 'dark'], palette: ['classic', 'accessible'], layout: ['split', 'unified'], precision: ['smart', 'word', 'char'] };
    const range = { fontSize: [9, 24], tabSize: [1, 8], contextLines: [0, 20] };
    for (const k of Object.keys(DEFAULT_PREFS)) {
      const v = raw[k], d = DEFAULT_PREFS[k];
      if (v == null || typeof v !== typeof d || Array.isArray(v) !== Array.isArray(d)) continue;
      if (oneOf[k] && !oneOf[k].includes(v)) continue;
      if (range[k]) { if (Number.isFinite(v)) out[k] = Math.min(range[k][1], Math.max(range[k][0], Math.round(v))); continue; }
      out[k] = v;
    }
    out.recent = out.recent.filter((x) => typeof x === 'string').slice(0, 12);
    return out;
  },
  load() {
    try { this.data = this.clean(JSON.parse(localStorage.getItem('differ.prefs') || '{}')); } catch (e) { /* keep defaults */ }
    this.apply();
  },
  set(key, value) {
    if (this.data[key] === value) return;
    this.data[key] = value;
    try { localStorage.setItem('differ.prefs', JSON.stringify(this.data)); } catch (e) { /* storage full */ }
    if (key !== 'recent' && key !== 'sidebarMin') this.apply();
    for (const fn of this.listeners) fn(key, value);
  },
  get dark() {
    return this.data.theme === 'dark' || (this.data.theme === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  },
  apply() {
    const d = this.data, root = document.documentElement;
    root.dataset.theme = this.dark ? 'dark' : 'light';
    root.dataset.palette = d.palette;
    root.style.setProperty('--mono-fs', d.fontSize + 'px');
    root.style.setProperty('--lh', Math.round(d.fontSize * 1.67) + 'px');
    root.style.setProperty('--tab', String(d.tabSize));
    Metrics.update();
    Host.post('theme:' + (this.dark ? 'dark:#101211' : 'light:#eef1f0'));
  },
};
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { Prefs.apply(); for (const fn of Prefs.listeners) fn('theme', Prefs.data.theme); });
// Every window writes the preferences as a whole. A window that hears of a
// change made in another one takes it over - otherwise its next write would
// put its own, older copy back.
window.addEventListener('storage', (e) => {
  if (e.key !== 'differ.prefs' || !e.newValue) return;
  let next;
  try { next = Prefs.clean(JSON.parse(e.newValue)); } catch (x) { return; }
  const changed = Object.keys(next).filter((k) => JSON.stringify(next[k]) !== JSON.stringify(Prefs.data[k]));
  if (!changed.length) return;
  Prefs.data = next;
  Prefs.apply();
  for (const k of changed) for (const fn of Prefs.listeners) fn(k, next[k]);
});

// Font metrics of the monospace face, needed for virtual layout.
const Metrics = {
  lh: 20, chW: 7.03,
  update() {
    const fs = Prefs.data.fontSize;
    this.lh = Math.round(fs * 1.67);
    const ctx = (this._c || (this._c = document.createElement('canvas'))).getContext('2d');
    ctx.font = fs + 'px ' + getComputedStyle(document.documentElement).getPropertyValue('--font-mono');
    this.chW = ctx.measureText('0000000000').width / 10 || fs * 0.6;
  },
};

// Small key-value store on IndexedDB (session and history can be large).
const KV = {
  _p: null,
  open() {
    return this._p || (this._p = new Promise((res, rej) => {
      const r = indexedDB.open('differ', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('kv');
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    }));
  },
  async get(key) {
    try {
      const db = await this.open();
      return await new Promise((res, rej) => {
        const q = db.transaction('kv').objectStore('kv').get(key);
        q.onsuccess = () => res(q.result);
        q.onerror = () => rej(q.error);
      });
    } catch (e) { return undefined; }
  },
  async keys() {
    try {
      const db = await this.open();
      return await new Promise((res, rej) => {
        const q = db.transaction('kv').objectStore('kv').getAllKeys();
        q.onsuccess = () => res(q.result);
        q.onerror = () => rej(q.error);
      });
    } catch (e) { return []; }
  },
  async set(key, val) {
    try {
      const db = await this.open();
      await new Promise((res, rej) => {
        const tx = db.transaction('kv', 'readwrite');
        tx.objectStore('kv').put(val, key);
        tx.oncomplete = res;
        tx.onerror = () => rej(tx.error);
        tx.onabort = () => rej(tx.error);
      });
      return true;
    } catch (e) { return false; }
  },
  async del(key) {
    try {
      const db = await this.open();
      await new Promise((res, rej) => {
        const tx = db.transaction('kv', 'readwrite');
        tx.objectStore('kv').delete(key);
        tx.oncomplete = res;
        tx.onerror = () => rej(tx.error);
      });
    } catch (e) { /* ignore */ }
  },
};

// -------------------------------------------------------------- native host
const Host = {
  native: !!(window.chrome && window.chrome.webview),
  handlers: {},
  post(msg) { if (this.native) window.chrome.webview.postMessage(msg); },
  on(type, fn) { (this.handlers[type] || (this.handlers[type] = [])).push(fn); },
  url(path, params) {
    let u = '/api/' + path;
    if (params) {
      const q = Object.keys(params).filter((k) => params[k] != null).map((k) => k + '=' + encodeURIComponent(params[k])).join('&');
      if (q) u += '?' + q;
    }
    return u;
  },
  async json(path, params, init) {
    const r = await fetch(this.url(path, params), init);
    let j = {};
    try { j = await r.json(); } catch (e) { /* empty body */ }
    if (!r.ok) throw new Error(j.error || 'Request failed (' + r.status + ')');
    return j;
  },
};
if (Host.native) {
  window.chrome.webview.addEventListener('message', (e) => {
    const d = e.data;
    if (d && d.type && Host.handlers[d.type]) for (const fn of Host.handlers[d.type]) fn(d);
  });
}

// ------------------------------------------------------------------- files
const Files = {
  _cp1252: null,

  // Bytes -> text with encoding detection (BOM, strict UTF-8, UTF-16 guess, then Windows-1252).
  decode(buf) {
    const u8 = new Uint8Array(buf);
    const n = u8.length;
    let text, encoding = 'utf-8', bom = false;
    if (n >= 3 && u8[0] === 0xEF && u8[1] === 0xBB && u8[2] === 0xBF) { text = new TextDecoder('utf-8').decode(u8.subarray(3)); bom = true; }
    else if (n >= 2 && u8[0] === 0xFF && u8[1] === 0xFE) { text = new TextDecoder('utf-16le').decode(u8.subarray(2)); encoding = 'utf-16le'; bom = true; }
    else if (n >= 2 && u8[0] === 0xFE && u8[1] === 0xFF) { text = new TextDecoder('utf-16be').decode(u8.subarray(2)); encoding = 'utf-16be'; bom = true; }
    else {
      // UTF-16 without BOM: plain text has a zero in every other byte.
      const sample = Math.min(n & ~1, 4096);
      let evenZero = 0, oddZero = 0;
      for (let i = 0; i < sample; i += 2) { if (u8[i] === 0) evenZero++; if (u8[i + 1] === 0) oddZero++; }
      const pairs = sample / 2;
      if (pairs >= 8 && oddZero > pairs * 0.4 && evenZero < pairs * 0.05) { text = new TextDecoder('utf-16le').decode(u8); encoding = 'utf-16le'; }
      else if (pairs >= 8 && evenZero > pairs * 0.4 && oddZero < pairs * 0.05) { text = new TextDecoder('utf-16be').decode(u8); encoding = 'utf-16be'; }
      else {
        try { text = new TextDecoder('utf-8', { fatal: true }).decode(u8); }
        catch (e) { text = new TextDecoder('windows-1252').decode(u8); encoding = 'windows-1252'; }
      }
    }
    const binary = text.slice(0, 20000).includes('\u0000');
    return { text, encoding, bom, binary };
  },

  // Whether `text` can be written in `encoding`. Only Windows-1252 can fail (encode() then writes UTF-8).
  fits(text, encoding) {
    if (encoding !== 'windows-1252') return true;
    this.encode('', encoding);   // builds the table
    for (let i = 0; i < text.length; i++) { const c = text.charCodeAt(i); if (c >= 128 && !this._cp1252.has(c)) return false; }
    return true;
  },

  encode(text, encoding, bom) {
    if (encoding === 'utf-16le' || encoding === 'utf-16be') {
      const le = encoding === 'utf-16le';
      const out = new Uint8Array(text.length * 2 + (bom ? 2 : 0));
      let p = 0;
      if (bom) { out[p++] = le ? 0xFF : 0xFE; out[p++] = le ? 0xFE : 0xFF; }
      for (let i = 0; i < text.length; i++) {
        const c = text.charCodeAt(i);
        out[p++] = le ? c & 255 : c >> 8;
        out[p++] = le ? c >> 8 : c & 255;
      }
      return out;
    }
    if (encoding === 'windows-1252') {
      if (!this._cp1252) {
        this._cp1252 = new Map();
        const hi = new Uint8Array(128).map((_, i) => i + 128);
        const s = new TextDecoder('windows-1252').decode(hi);
        for (let i = 0; i < 128; i++) this._cp1252.set(s.charCodeAt(i), i + 128);
      }
      const out = new Uint8Array(text.length);
      let ok = true;
      for (let i = 0; i < text.length; i++) {
        const c = text.charCodeAt(i);
        if (c < 128) out[i] = c;
        else { const b = this._cp1252.get(c); if (b === undefined) { ok = false; break; } out[i] = b; }
      }
      if (ok) return out;   // otherwise fall through to UTF-8
    }
    const body = new TextEncoder().encode(text);
    if (!bom) return body;
    const out = new Uint8Array(body.length + 3);
    out.set([0xEF, 0xBB, 0xBF]);
    out.set(body, 3);
    return out;
  },

  // Turns decoded file content into a "side" (text normalised to \n line ends).
  toSide(dec, path, name) {
    const info = DiffEngine.splitLines(dec.text.length > 4000000 ? dec.text.slice(0, 4000000) : dec.text);
    return {
      text: dec.text.indexOf('\r') === -1 ? dec.text : dec.text.replace(/\r\n?/g, '\n'),
      name: name || baseName(path), path: path || '',
      encoding: dec.encoding, bom: dec.bom, eol: info.eolChars, eolKind: info.eol,
    };
  },

  async read(path) {
    const r = await fetch(Host.url('read', { path }));
    if (!r.ok) {
      let msg = 'Could not read the file';
      try { msg = (await r.json()).error || msg; } catch (e) { /* ignore */ }
      throw new Error(msg);
    }
    const dec = this.decode(await r.arrayBuffer());
    const side = this.toSide(dec, path);
    side.binary = dec.binary;
    return side;
  },

  async pick(multi, title) {
    const j = await Host.json('dialog/open', { multi: multi ? 1 : 0, title });
    return j.paths || [];
  },
  async saveDialog(o) {
    const j = await Host.json('dialog/save', o);
    return j.path || null;
  },
  async write(path, bytes) {
    return Host.json('write', { path }, { method: 'POST', body: bytes });
  },
  // Text of a side as it should be written back to disk.
  sideBytes(side) {
    let t = side.text;
    if (side.eol && side.eol !== '\n') t = t.replace(/\n/g, side.eol);
    return this.encode(t, side.encoding || 'utf-8', !!side.bom);
  },
};
