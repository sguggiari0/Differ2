// Differ - application shell: tabs, the input and result views, tools,
// merging, export, history, preferences and session handling.
'use strict';

ICONS.chevLeft = '<path d="M15 6l-6 6 6 6"/>';

// ------------------------------------------------------------------ engine
// Diffs run in a Web Worker so the window never freezes on large inputs.
const Engine = {
  worker: null, url: null, cur: null, seq: 0,
  async init() {
    try {
      const src = await (await fetch('diff.js')).text();
      this.url = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
      this.spawn();
    } catch (e) { this.worker = null; }
  },
  spawn() {
    this.worker = new Worker(this.url);
    this.worker.onmessage = (e) => {
      const c = this.cur, d = e.data;
      if (!c || c.id !== d.id) return;
      this.cur = null;
      if (d.error) c.rej(new Error(d.error)); else c.res(d);
    };
    this.worker.onerror = (e) => {
      e.preventDefault();
      const c = this.cur;
      this.cur = null;
      try { this.worker.terminate(); } catch (x) { /* already gone */ }
      this.spawn();
      if (c) c.rej(new Error('The comparison engine stopped unexpectedly'));
    };
  },
  // `owner` is whoever asks (a tab). A newer request of the same owner supersedes
  // its request in flight; a request of another owner waits for its turn, so one
  // tab never throws away the comparison another one is waiting for.
  compute(left, right, opts, owner) {
    if (!this.worker) return Promise.resolve().then(() => DiffEngine.compute(left, right, opts));
    if (this.cur && this.cur.owner !== owner) return this.cur.settled.then(() => this.compute(left, right, opts, owner));
    if (this.cur) {
      const c = this.cur;
      this.cur = null;
      this.worker.terminate();
      this.spawn();
      c.rej(new Error('cancelled'));
    }
    const cur = { id: ++this.seq, owner };
    const p = new Promise((res, rej) => { cur.res = res; cur.rej = rej; });
    cur.settled = p.then(() => {}, () => {});
    this.cur = cur;
    this.worker.postMessage({ id: cur.id, left, right, opts });
    return p;
  },
};

// -------------------------------------------------------------------- model
let tabSeq = 1;
const DIFF_KEYS = ['algorithm', 'ignoreWhitespace', 'ignoreCase', 'ignoreBlankLines', 'ignoreQuotes', 'ignoreDashes', 'ignoreRules'];

function newSide() {
  return { text: '', name: '', path: '', encoding: 'utf-8', bom: false, eol: '\n', eolKind: '' };
}
function defaultOpts() {
  const p = Prefs.data;
  return fixOpts({
    layout: p.layout, precision: p.precision, hideUnchanged: p.hideUnchanged, ignoreWhitespace: p.ignoreWhitespace,
    nowrap: p.nowrap, syntax: p.syntax, realtime: false, algorithm: p.algorithm,
    ignoreCase: false, ignoreBlankLines: false, ignoreQuotes: false, ignoreDashes: false, ignoreRules: [],
    context: null,   // unchanged lines kept around a change when hiding; null = the preference
  });
}
// Options that came with a launch (Differ.exe a b --unified ...): they apply to that comparison only.
function applyLaunchOpts(tab, o) {
  if (!o) return;
  const t = tab.opts;
  if (o.layout === 'split' || o.layout === 'unified') t.layout = o.layout;
  if (typeof o.hideUnchanged === 'boolean') t.hideUnchanged = o.hideUnchanged;
  if (typeof o.ignoreWhitespace === 'boolean') t.ignoreWhitespace = o.ignoreWhitespace;
  if (typeof o.ignoreCase === 'boolean') t.ignoreCase = o.ignoreCase;
  // an unknown name leaves the algorithm as it is
  if (typeof o.algorithm === 'string') {
    const id = o.algorithm.toLowerCase() === 'minimal' ? 'lcs' : o.algorithm.toLowerCase();
    if (DiffEngine.ALGORITHMS.some((x) => x.id === id)) t.algorithm = id;
  }
  if (typeof o.precision === 'string' && ['smart', 'word', 'char'].includes(o.precision.toLowerCase())) t.precision = o.precision.toLowerCase();
  if (Number.isInteger(o.context) && o.context >= 0) t.context = Math.min(o.context, 1000);
  if (typeof o.title === 'string' && o.title) tab.label = o.title;
}
const contextOf = (tab) => (tab.opts.context != null ? tab.opts.context : Prefs.data.contextLines);
function newTab(kind) {
  return {
    id: tabSeq++, kind: kind || 'diff', view: 'input', left: newSide(), right: newSide(), opts: defaultOpts(),
    res: null, L: null, R: null, prep: null, lang: null, statesL: null, statesR: null,
    sel: -1, undo: [], redo: [], sideTab: 'tools', histId: null, computing: false, runToken: 0,
  };
}
function diffOpts(o) {
  const out = {};
  for (const k of DIFF_KEYS) out[k] = o[k];
  out.precision = o.precision;   // the unit of the whole-text LCS; display-only for the other algorithms
  return out;
}
// Options saved by earlier versions: "minimal" used to name what is now "lcs".
function fixOpts(o) {
  if (o.algorithm === 'minimal' || !DiffEngine.ALGORITHMS.some((x) => x.id === o.algorithm)) o.algorithm = o.algorithm === 'minimal' ? 'lcs' : 'smart';
  // anything else that is not a valid value (stored by another version, or damaged) goes back to its default
  if (o.layout !== 'split' && o.layout !== 'unified') o.layout = 'split';
  if (!['smart', 'word', 'char'].includes(o.precision)) o.precision = 'smart';
  if (typeof o.syntax !== 'string') o.syntax = 'auto';
  if (!Array.isArray(o.ignoreRules)) o.ignoreRules = [];
  o.ignoreRules = o.ignoreRules.filter((x) => typeof x === 'string');
  if (!(Number.isInteger(o.context) && o.context >= 0)) o.context = null;
  return o;
}
function ignoreCount(o) {
  return (o.ignoreCase ? 1 : 0) + (o.ignoreBlankLines ? 1 : 0) + (o.ignoreQuotes ? 1 : 0) + (o.ignoreDashes ? 1 : 0) + o.ignoreRules.length;
}
function sideLabel(s) {
  if (s.name) return s.name;
  const m = /\S[^\n]*/.exec(s.text.slice(0, 400));
  return m ? m[0].trim().slice(0, 40) : '';
}
function tabTitle(t) {
  if (t.kind === 'prefs') return ['Preferences'];
  if (t.kind === 'merge') return ['Merge: ' + (t.merge.name || 'result')];
  if (t.label) return [t.label];
  const a = sideLabel(t.left), b = sideLabel(t.right);
  if ((!a && !b) || (t.view === 'input' && !t.left.name && !t.right.name)) return ['New comparison'];
  return [a || 'Empty', b || 'Empty'];
}
function blockOfRow(res, r) {
  const blocks = res.blocks;
  let lo = 0, hi = blocks.length / 6 - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (r < blocks[mid * 6]) hi = mid - 1;
    else if (r >= blocks[mid * 6 + 1]) lo = mid + 1;
    else return mid;
  }
  return -1;
}

function resolveSyntax(tab) {
  const s = tab.opts.syntax;
  let lang = null;
  if (s === 'auto') {
    lang = Highlighter.byName(tab.right.name);
    if (lang == null) lang = Highlighter.byName(tab.left.name);
    if (lang == null) lang = Highlighter.detect(tab.right.text || tab.left.text);
    lang = lang || null;   // '' means "known plain text"
  } else if (s !== 'none') lang = s;
  if (tab.L && tab.L.length + tab.R.length > 1500000) lang = null;
  tab.lang = lang;
  tab.statesL = lang && tab.L ? Highlighter.scan(lang, tab.L) : null;
  tab.statesR = lang && tab.R ? Highlighter.scan(lang, tab.R) : null;
}

async function runDiff(tab, o) {
  o = o || {};
  const left = tab.left.text, right = tab.right.text;
  const opts = diffOpts(tab.opts);
  const token = ++tab.runToken;
  tab.computing = true;
  setTimeout(() => {
    if (tab.computing && tab.runToken === token && App.active === tab && App.view.renderNotes) App.view.renderNotes();
  }, 250);
  let res;
  try {
    res = await Engine.compute(left, right, opts, tab);
  } catch (e) {
    if (tab.runToken === token) {
      tab.computing = false;
      if (e.message !== 'cancelled') toast('Comparison failed: ' + e.message, { error: true });
    }
    return false;
  }
  if (tab.runToken !== token) return false;
  tab.computing = false;
  tab.L = DiffEngine.splitLines(left).lines;
  tab.R = DiffEngine.splitLines(right).lines;
  tab.res = res;
  tab.srcL = left; tab.srcR = right;   // the texts this result describes
  tab.prep = DiffEngine.makePrep(opts);
  resolveSyntax(tab);
  const nb = res.blocks.length / 6;
  if (tab.sel >= nb) tab.sel = nb - 1;
  if (App.active === tab && tab.view === 'result' && App.view.onResult) App.view.onResult(!!o.keep);
  return true;
}

// ------------------------------------------------------------------ history
const History = {
  list: [],
  async load() { this.list = (await KV.get('hist-index')) || []; },
  sig(l, r) {
    let hsh = 2166136261 ^ l.length;
    // every character counts: two texts that differ in one digit are two entries
    const mix = (s) => { for (let i = 0; i < s.length; i++) hsh = Math.imul(hsh ^ s.charCodeAt(i), 16777619); };
    mix(l);
    hsh = Math.imul(hsh ^ r.length, 16777619);
    mix(r);
    return (hsh >>> 0).toString(36) + ':' + l.length + ':' + r.length;
  },
  async add(tab) {
    if (!Prefs.data.keepHistory || !tab.res || App.info.transient) return;
    const l = tab.left.text, r = tab.right.text;
    if ((!l && !r) || l.length + r.length > 8000000) return;
    const sig = this.sig(l, r);
    const meta = {
      id: 'h' + Date.now().toString(36) + Math.floor(Math.random() * 1e4).toString(36), ts: Date.now(), sig,
      leftName: sideLabel(tab.left), rightName: sideLabel(tab.right), removed: tab.res.removed, added: tab.res.added,
    };
    const dupe = this.list.findIndex((x) => x.sig === sig);
    if (dupe !== -1) { meta.id = this.list[dupe].id; this.list.splice(dupe, 1); }
    else if (!(await KV.set('hist:' + meta.id, { left: Object.assign({}, tab.left), right: Object.assign({}, tab.right) }))) return;
    this.list.unshift(meta);
    while (this.list.length > 40) { const old = this.list.pop(); KV.del('hist:' + old.id); }
    tab.histId = meta.id;
    await KV.set('hist-index', this.list);
    if (App.view && App.view.renderSide && App.active === tab) App.view.renderSide();
  },
  get(id) { return KV.get('hist:' + id); },
  async clear() {
    for (const it of this.list) KV.del('hist:' + it.id);
    this.list = [];
    await KV.set('hist-index', []);
  },
};

// ------------------------------------------------------------------ session
const Session = {
  pack(s) {
    const o = Object.assign({}, s);
    if (o.text.length > 3000000 && o.path) { o.text = ''; o.reload = true; }
    return o;
  },
  async saveNow() {
    if (App.info.transient) return;   // a window opened for another program leaves the saved session alone
    if (!Prefs.data.restoreSession) { await KV.del('session'); return; }
    const tabs = App.tabs.filter((t) => t.kind === 'diff');
    await KV.set('session', {
      active: tabs.indexOf(App.active),
      tabs: tabs.map((t) => ({ view: t.view, left: this.pack(t.left), right: this.pack(t.right), opts: t.opts, histId: t.histId })),
    });
  },
  async restore() {
    if (!Prefs.data.restoreSession || App.info.transient) return;
    const data = await KV.get('session');
    if (!data || !Array.isArray(data.tabs)) return;
    for (const st of data.tabs) {
      const t = newTab();
      Object.assign(t.left, st.left);
      Object.assign(t.right, st.right);
      if (typeof t.left.text !== 'string' || typeof t.right.text !== 'string') continue;
      fixOpts(Object.assign(t.opts, st.opts || {}));
      t.opts.realtime = false;
      t.view = st.view === 'result' ? 'result' : 'input';
      t.histId = st.histId || null;
      for (const side of ['left', 'right']) {
        if (t[side].reload) {
          delete t[side].reload;
          try { Object.assign(t[side], await Files.read(t[side].path)); } catch (e) { /* file is gone */ }
        }
      }
      App.tabs.push(t);
    }
    App.active = App.tabs[clamp(data.active | 0, 0, App.tabs.length - 1)] || null;
  },
};
Session.save = debounce(() => Session.saveNow(), 700);

// ------------------------------------------------------------------ actions
function addRecent(path) {
  if (!path) return;
  const list = Prefs.data.recent.filter((p) => p.toLowerCase() !== path.toLowerCase());
  list.unshift(path);
  Prefs.set('recent', list.slice(0, 12));
}

async function loadPath(tab, side, path) {
  try {
    const s = await Files.read(path);
    if (s.binary) toast(s.name + ' looks like a binary file. Showing it as text.');
    delete s.binary;
    Object.assign(tab[side], s);
    addRecent(path);
    return true;
  } catch (e) {
    toast(baseName(path) + ': ' + e.message, { error: true });
    return false;
  }
}

// Called after a side's content was replaced from outside the editors.
function sideChanged(tab) {
  tab.sel = -1;
  Session.save();
  renderTabs();
  if (App.active !== tab) { tab.res = null; return; }
  if (tab.view === 'input') App.view.syncFromTab();
  else { if (App.view.syncPanes) App.view.syncPanes(); runDiff(tab); }
}

async function openInto(tab, side) {
  const paths = await Files.pick(false, side === 'left' ? 'Open original file' : 'Open changed file');
  if (!paths.length) return;
  if (await loadPath(tab, side, paths[0])) sideChanged(tab);
}

// Opens one or two files: two files become a ready-made comparison.
let openQueue = Promise.resolve();
function openPaths(paths, launch) {
  // one after the other: the "is the current tab empty" test below must not be
  // made while an earlier open is still reading its files into that tab
  openQueue = openQueue.then(() => openPathsNow(paths, launch)).catch(() => {});
  return openQueue;
}
async function openPathsNow(paths, launch) {
  if (!paths || !paths.length) return;
  let tab = App.active;
  const empty = tab && tab.kind === 'diff' && !tab.left.text && !tab.right.text;
  if (!empty) tab = App.addTab(null, false);
  applyLaunchOpts(tab, launch);
  const okL = await loadPath(tab, 'left', paths[0]);
  const okR = paths.length > 1 ? await loadPath(tab, 'right', paths[1]) : false;
  if (okL && okR) { tab.view = 'result'; tab.res = null; }
  if (App.active === tab) App.show(); else App.activate(tab);
  if (okL && okR) History.addWhenReady(tab);
  Session.save();
}
History.addWhenReady = (tab) => {
  let tries = 0;
  const wait = () => { if (tab.res && !tab.computing) History.add(tab); else if (App.tabs.includes(tab) && ++tries < 400) setTimeout(wait, 150); };
  setTimeout(wait, 150);
};

async function openFilesDialog() {
  const paths = await Files.pick(true, 'Open one or two files to compare');
  if (paths.length) openPaths(paths.slice(0, 2));
}

const pendingDrops = new Map();
Host.on('drop', (d) => { const r = pendingDrops.get(d.token); if (r) { pendingDrops.delete(d.token); r(d.paths || []); } });

async function handleDrop(tab, side, dt) {
  const files = Array.from(dt.files || []);
  if (!files.length) return;
  let paths = [];
  if (Host.native && window.chrome.webview.postMessageWithAdditionalObjects) {
    paths = await new Promise((resolve) => {
      const token = 'd' + Date.now() + Math.random().toString(36).slice(2);
      pendingDrops.set(token, resolve);
      try { window.chrome.webview.postMessageWithAdditionalObjects('drop:' + token, files); } catch (e) { resolve([]); }
      setTimeout(() => resolve([]), 3000);
    });
  }
  const sides = files.length >= 2 ? ['left', 'right'] : [side];
  let any = false;
  for (let i = 0; i < sides.length; i++) {
    if (paths[i]) { if (await loadPath(tab, sides[i], paths[i])) any = true; continue; }
    try {
      const dec = Files.decode(await files[i].arrayBuffer());
      Object.assign(tab[sides[i]], Files.toSide(dec, '', files[i].name));
      any = true;
    } catch (e) { toast('Could not read ' + files[i].name, { error: true }); }
  }
  if (any) sideChanged(tab);
}

function bindDrop(el, tab, sideFor) {
  let depth = 0;
  const isFiles = (e) => e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files');
  el.addEventListener('dragenter', (e) => { if (!isFiles(e)) return; e.preventDefault(); depth++; el.classList.add('drop'); });
  el.addEventListener('dragover', (e) => { if (!isFiles(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; });
  el.addEventListener('dragleave', (e) => { if (!isFiles(e)) return; if (--depth <= 0) { depth = 0; el.classList.remove('drop'); } });
  el.addEventListener('drop', (e) => {
    if (!isFiles(e)) return;
    e.preventDefault();
    depth = 0;
    el.classList.remove('drop');
    handleDrop(tab, sideFor(e), e.dataTransfer);
  });
}
// Never let a stray drop navigate the window away.
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => e.preventDefault());

function findDifference(tab) {
  if (!tab.left.text && !tab.right.text) { toast('Paste some text or open a file on each side first.'); return; }
  tab.view = 'result';
  tab.sel = -1;
  tab.undo = [];
  tab.redo = [];
  tab.res = null;
  App.show();
  History.addWhenReady(tab);
  Session.save();
}

function editInput(tab) {
  tab.view = 'input';
  tab.opts.realtime = false;
  tab.sel = -1;
  App.show();
  Session.save();
}

function clearTab(tab) {
  const before = { left: tab.left, right: tab.right, view: tab.view };
  tab.left = newSide();
  tab.right = newSide();
  tab.res = null;
  tab.sel = -1;
  tab.view = 'input';
  tab.opts.realtime = false;
  tab.histId = null;
  App.show();
  Session.save();
  if (before.left.text || before.right.text) {
    toast('Cleared.', { action: { label: 'Undo', run: () => { tab.left = before.left; tab.right = before.right; tab.view = before.view; tab.res = null; App.show(); Session.save(); } } });
  }
}

function pushUndo(tab) {
  tab.undo.push({ l: tab.left.text, r: tab.right.text });
  if (tab.undo.length > 60) tab.undo.shift();
  tab.redo = [];
}
function applyTexts(tab, l, r) {
  tab.left.text = l;
  tab.right.text = r;
  if (App.active === tab && App.view.syncPanes) App.view.syncPanes();
  Session.save();
  renderTabs();
  runDiff(tab, { keep: true });
}
function undo(tab) {
  if (!tab.undo.length) return;
  tab.redo.push({ l: tab.left.text, r: tab.right.text });
  const s = tab.undo.pop();
  applyTexts(tab, s.l, s.r);
}
function redo(tab) {
  if (!tab.redo.length) return;
  tab.undo.push({ l: tab.left.text, r: tab.right.text });
  const s = tab.redo.pop();
  applyTexts(tab, s.l, s.r);
}

function swapSides(tab) {
  const t = tab.left;
  tab.left = tab.right;
  tab.right = t;
  tab.sel = -1;
  if (tab.view === 'input') { App.view.syncFromTab(); Session.save(); renderTabs(); return; }
  if (App.view.syncPanes) App.view.syncPanes();
  Session.save();
  renderTabs();
  runDiff(tab, { keep: true });
}

// Copies one changed block across: dir 'right' = left -> right.
function mergeBlock(tab, dir) {
  const res = tab.res;
  if (!res || tab.sel === -1 || tab.computing) return;
  // typed since the comparison ran (real-time editor, the new one is on its way): the blocks are out of date
  if (tab.srcL !== tab.left.text || tab.srcR !== tab.right.text) return;
  const b = tab.sel * 6;
  const l0 = res.blocks[b + 2], l1 = res.blocks[b + 3], r0 = res.blocks[b + 4], r1 = res.blocks[b + 5];
  // The side keeps its own final newline; an empty side takes the other one's.
  // A single empty line can only be written as a line break.
  const join = (lines, old, src) => {
    if (!lines.length) return '';
    const text = lines.join('\n') + ((old ? old : src).endsWith('\n') ? '\n' : '');
    return text === '' ? '\n' : text;
  };
  pushUndo(tab);
  let l = tab.left.text, r = tab.right.text;
  if (dir === 'right') r = join(tab.R.slice(0, r0).concat(tab.L.slice(l0, l1), tab.R.slice(r1)), r, l);
  else l = join(tab.L.slice(0, l0).concat(tab.R.slice(r0, r1), tab.L.slice(l1)), l, r);
  applyTexts(tab, l, r);
}

function transformTab(tab, key, label) {
  const fn = DiffEngine.transforms[key];
  let l, r;
  try { l = fn(tab.left.text); r = fn(tab.right.text); }
  catch (e) { toast(key === 'formatJson' ? 'Both sides must contain valid JSON to format it.' : 'Could not transform the text.', { error: true }); return; }
  if (l === tab.left.text && r === tab.right.text) { toast('Nothing to change.'); return; }
  pushUndo(tab);
  applyTexts(tab, l, r);
  toast(label + ' applied.', { action: { label: 'Undo', run: () => undo(tab) } });
}

async function copyText(text, btn) {
  try { await navigator.clipboard.writeText(text); }
  catch (e) {
    const ta = h('textarea', { value: text, style: { position: 'fixed', opacity: '0' } });
    document.body.append(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
  }
  if (btn) {
    const old = btn.textContent;
    btn.textContent = 'Copied';
    setTimeout(() => { btn.textContent = old; }, 1300);
  }
}

function savedToast(path, what) {
  toast((what || 'Saved') + ' ' + baseName(path), { action: { label: 'Show in folder', run: () => Host.json('reveal', { path }).catch(() => {}) } });
}

async function saveSide(tab, side) {
  const s = tab[side];
  try {
    const path = await Files.saveDialog({
      title: side === 'left' ? 'Save original text' : 'Save changed text',
      name: s.name || (side === 'left' ? 'original.txt' : 'changed.txt'), filters: 'All files|*.*',
    });
    if (!path) return;
    await Files.write(path, Files.sideBytes(s));
    s.path = path;
    s.name = baseName(path);
    addRecent(path);
    renderTabs();
    if (App.view.renderHead) App.view.renderHead();
    savedToast(path);
  } catch (e) { toast('Could not save: ' + e.message, { error: true }); }
}

function navChange(tab, dir) {
  const res = tab.res, v = App.view;
  if (!res || !v.select) return;
  const nb = res.blocks.length / 6;
  if (!nb) { toast('There are no differences.'); return; }
  let b = tab.sel;
  if (b === -1) {
    const a = v.dv ? v.dv.captureAnchor() : null;
    const row = a ? a.row : 0;
    if (dir > 0) { b = 0; while (b < nb - 1 && res.blocks[b * 6 + 1] <= row) b++; }
    else { b = nb - 1; while (b > 0 && res.blocks[b * 6] >= row) b--; }
  } else {
    b += dir;
    if (b < 0) { toast('This is the first change.'); return; }
    if (b >= nb) { toast('This is the last change.'); return; }
  }
  v.select(b, true);
}

// ------------------------------------------------------------------- export
function exportModel(tab) {
  return {
    L: tab.L, R: tab.R, res: tab.res, layout: tab.opts.layout, precision: tab.opts.precision, prep: tab.prep,
    lang: tab.lang, statesL: tab.statesL, statesR: tab.statesR, context: contextOf(tab),
  };
}
function exportTitle(tab) {
  const [a, b] = tabTitle(tab);
  return b ? a + '  ⇄  ' + b : a;
}
function staticDiff(tab, onlyChanges) {
  return buildStaticDiff(exportModel(tab), {
    title: exportTitle(tab), leftName: tab.left.path || tab.left.name, rightName: tab.right.path || tab.right.name, onlyChanges,
  });
}
function mountPrint(tab, onlyChanges) {
  const root = $('#print-root');
  root.textContent = '';
  root.append(h('style', null, exportCss(Prefs.data.palette)), staticDiff(tab, onlyChanges));
  Host.post('printbg:1');   // white page margins while printing, whatever the theme
  return () => { root.textContent = ''; Host.post('printbg:0'); };
}
// Lets layout and the host's background change settle before a print job starts.
const nextFrame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 150))));

async function exportPdf(tab, o) {
  const path = await Files.saveDialog({ title: 'Export as PDF', name: 'comparison.pdf', filters: 'PDF document|*.pdf', ext: 'pdf' });
  if (!path) return;
  const busy = toast('Creating PDF…', { ms: 60000 });
  const done = mountPrint(tab, o.onlyChanges);
  try {
    await nextFrame();
    await Host.json('pdf', { path, landscape: o.landscape ? 1 : 0 });
    savedToast(path, 'Exported');
  } catch (e) { toast('PDF export failed: ' + e.message, { error: true }); }
  done();
  busy.remove();
}
async function exportHtml(tab, o) {
  const path = await Files.saveDialog({ title: 'Export as HTML', name: 'comparison.html', filters: 'HTML page|*.html', ext: 'html' });
  if (!path) return;
  const body = staticDiff(tab, o.onlyChanges);
  const esc = (s) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
  const html = '<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<title>' + esc(exportTitle(tab)) +
    '</title>\n<style>body{margin:24px;background:#fff}' + exportCss(Prefs.data.palette) + '\n</style>\n</head>\n<body>\n' +
    body.outerHTML + '\n</body>\n</html>\n';
  try { await Files.write(path, new TextEncoder().encode(html)); savedToast(path, 'Exported'); }
  catch (e) { toast('Export failed: ' + e.message, { error: true }); }
}
async function exportPatch(tab) {
  const name = (s, fallback) => (s.name || fallback).replace(/\s/g, '_');
  const patch = DiffEngine.unifiedPatch(tab.L, tab.R, tab.res, {
    leftName: 'a/' + name(tab.left, 'original'), rightName: 'b/' + name(tab.right.name ? tab.right : tab.left, 'changed'),
    leftFinalNewline: tab.left.text.endsWith('\n'), rightFinalNewline: tab.right.text.endsWith('\n'),
    leftCrlf: tab.left.eol === '\r\n', rightCrlf: tab.right.eol === '\r\n',
  });
  if (!patch) { toast('There are no differences to export.'); return; }
  const path = await Files.saveDialog({ title: 'Export patch', name: 'changes.diff', filters: 'Unified diff|*.diff;*.patch', ext: 'diff' });
  if (!path) return;
  // in the encoding of the file it applies to (a Windows-1252 file would not match a UTF-8 patch)
  const enc = tab.left.encoding === 'windows-1252' ? 'windows-1252' : 'utf-8';
  try { await Files.write(path, Files.encode(patch, enc, false)); savedToast(path, 'Exported'); }
  catch (e) { toast('Export failed: ' + e.message, { error: true }); }
}
async function printDiff(tab, onlyChanges) {
  if (!tab.res) return;
  const done = mountPrint(tab, onlyChanges);
  await nextFrame();
  const cleanup = () => { window.removeEventListener('afterprint', cleanup); done(); };
  window.addEventListener('afterprint', cleanup);
  window.print();
}

function exportDialog(tab) {
  if (!tab.res || tab.computing) return;
  const big = tab.res.rows > 4000;
  const st = { format: 'pdf', onlyChanges: big || tab.opts.hideUnchanged, landscape: tab.opts.layout === 'split' };
  const formats = [
    ['pdf', 'PDF', 'A printable document that looks like the comparison on screen.'],
    ['html', 'HTML', 'A single self-contained page that opens in any browser.'],
    ['patch', 'Patch (.diff)', 'A unified diff for git apply, patch and code review tools.'],
  ];
  const body = h('div');
  const draw = () => {
    body.textContent = '';
    body.append(h('div.cap', null, 'Format'));
    for (const [id, title, desc] of formats) {
      body.append(h('button.choice' + (st.format === id ? '.on' : ''), { onclick: () => { st.format = id; draw(); } },
        h('span.dot'), h('span', null, h('div.c-title', null, title), h('div.c-desc', null, desc))));
    }
    if (st.format !== 'patch') {
      body.append(h('div.cap', null, 'Options'));
      body.append(h('label.check', null,
        h('input', { type: 'checkbox', checked: st.onlyChanges, onchange: (e) => { st.onlyChanges = e.target.checked; } }),
        'Only changed lines, with ' + contextOf(tab) + ' lines of context'));
      if (st.format === 'pdf') {
        body.append(h('label.check', null,
          h('input', { type: 'checkbox', checked: st.landscape, onchange: (e) => { st.landscape = e.target.checked; } }),
          'Landscape pages'));
      }
      if (big && !st.onlyChanges) body.append(h('p.tip', null, 'This is a large comparison; exporting every line can take a while.'));
    }
  };
  draw();
  const go = () => {
    m.close();
    if (st.format === 'pdf') exportPdf(tab, st);
    else if (st.format === 'html') exportHtml(tab, st);
    else exportPatch(tab);
  };
  const m = openModal('Export', body, [
    h('button.btn.ghost', { onclick: () => { m.close(); printDiff(tab, st.onlyChanges); } }, icon('printer'), 'Print'),
    h('span.sp'),
    h('button.btn.primary', { onclick: go }, 'Export'),
  ]);
}

// --------------------------------------------------------------- small UI kit
const optRow = (label, control, disabled) => h('div.opt' + (disabled ? '.disabled' : ''), null, h('span', null, label), control);
const mkSwitch = (on, fn) => h('button.switch', { 'role': 'switch', 'aria-checked': String(!!on), onclick: () => fn(!on) });
const mkSeg = (value, options, fn, block) => h('div.seg' + (block ? '.block' : ''), null,
  options.map(([v, label]) => h('button' + (v === value ? '.on' : ''), { onclick: () => fn(v) }, label)));
const mkPick = (label, open) => {
  const b = h('button.pick', null, h('span', null, label), icon('updown'));
  b.addEventListener('click', () => open(b));
  return b;
};
const PRECISIONS = [['smart', 'Smart'], ['word', 'Word'], ['char', 'Char']];
function syntaxItems(current, pick) {
  const items = [
    { label: 'Auto-detect', on: current === 'auto', run: () => pick('auto') },
    { label: 'None', on: current === 'none', run: () => pick('none') },
    { sep: true },
  ];
  for (const l of Highlighter.list) items.push({ label: l.name, on: current === l.id, run: () => pick(l.id) });
  return items;
}
const syntaxLabel = (v) => (v === 'auto' ? 'Auto' : v === 'none' ? 'None' : Highlighter.name(v));
const algorithmLabel = (v) => (DiffEngine.ALGORITHMS.find((x) => x.id === v) || DiffEngine.ALGORITHMS[0]).name;
const algorithmItems = (current, pick) => DiffEngine.ALGORITHMS.map((x) => ({ label: x.name, note: x.hint, on: x.id === current, run: () => pick(x.id) }));

function recentMenu(anchor, tab, side) {
  const items = Prefs.data.recent.map((p) => ({
    label: baseName(p), path: p,
    run: async () => { if (await loadPath(tab, side, p)) sideChanged(tab); else Prefs.set('recent', Prefs.data.recent.filter((x) => x !== p)); },
  }));
  if (!items.length) items.push({ empty: 'No recent files yet' });
  openMenu(anchor, items, { place: 'below-end' });
}

// --------------------------------------------------------------- input view
class InputView {
  constructor(tab) {
    this.tab = tab;
    this.panes = {};
    const mk = (side, title) => {
      const file = h('span.p-file');
      const recent = h('button.btn', { onclick: () => recentMenu(recent, tab, side) }, 'Recent files', icon('chevDown'));
      const cp = new CodePane({
        placeholder: 'Paste text here, or drop a file',
        onInput: (text) => {
          const s = tab[side];
          s.text = text;
          if (!text) {
            const named = s.name || s.path;
            Object.assign(s, newSide());
            if (named) { this.labels(); renderTabs(); }
          }
          Session.save();
        },
      });
      cp.setWrap(!tab.opts.nowrap);
      const pane = h('div.pane', null,
        h('div.pane-head', null, h('span.p-title', null, title), file, h('span.p-space'), recent,
          h('button.btn.ghost', { onclick: () => openInto(tab, side) }, icon('upload'), 'Open file')),
        cp.el);
      bindDrop(pane, tab, () => side);
      this.panes[side] = { cp, file };
      return pane;
    };
    this.el = h('div.input-view', null,
      h('div.input-grid', null, mk('left', 'Original text'), mk('right', 'Changed text')),
      h('div.input-foot', null,
        h('button.btn.primary.big', { onclick: () => findDifference(tab) }, 'Find difference'),
        h('span.hint', null, h('kbd', null, 'Ctrl'), ' + ', h('kbd', null, 'Enter'))));
    this.syncFromTab();
  }
  mounted() {
    const t = this.tab;
    (t.left.text && !t.right.text ? this.panes.right : this.panes.left).cp.focus();
  }
  labels() {
    for (const side of ['left', 'right']) {
      const s = this.tab[side];
      this.panes[side].file.textContent = s.path || s.name ? '‎' + (s.path || s.name) : '';
      this.panes[side].file.title = s.path || '';
    }
  }
  syncFromTab() {
    for (const side of ['left', 'right']) {
      const p = this.panes[side];
      if (p.cp.text !== this.tab[side].text) p.cp.setText(this.tab[side].text);
    }
    this.labels();
  }
  prefsChanged() {
    for (const side of ['left', 'right']) this.panes[side].cp.refreshMetrics();
  }
  destroy() {}
}

// -------------------------------------------------------------- result view
class ResultView {
  constructor(tab) {
    this.tab = tab;
    this.dv = null;
    this.rt = null;
    this.sideBody = h('div.side-body');
    this.tabTools = h('button.side-tab', { onclick: () => this.setSideTab('tools') }, icon('sliders'), 'Tools');
    this.tabHist = h('button.side-tab', { onclick: () => this.setSideTab('history') }, icon('history'), 'History');
    const sidebar = h('div.sidebar', null,
      h('div.side-tabs', null, this.tabTools, this.tabHist,
        h('button.side-min-btn', { title: 'Hide sidebar', onclick: () => this.toggleSidebar() }, icon('chevsLeft'))),
      this.sideBody);
    this.notes = h('div.notes');
    this.undoBtn = h('button.btn.icon', { title: 'Undo (Ctrl+Z)', onclick: () => undo(tab) }, icon('undo'));
    this.redoBtn = h('button.btn.icon', { title: 'Redo (Ctrl+Y)', onclick: () => redo(tab) }, icon('redo'));
    this.head = h('div.card-head');
    this.card = h('div.card', null, this.head);
    this.content = h('div.content', null,
      h('button.btn.icon.side-expand', { title: 'Show sidebar', onclick: () => this.toggleSidebar() }, icon('chevsRight')),
      h('div.content-top', null, this.notes, this.undoBtn, this.redoBtn,
        h('button.btn', { onclick: () => clearTab(tab) }, 'Clear'),
        h('button.btn', { title: 'Export (Ctrl+S)', onclick: () => exportDialog(tab) }, icon('upload'), 'Export')),
      this.card);
    this.el = h('div.result-view' + (Prefs.data.sidebarMin ? '.side-min' : ''), null, sidebar, this.content);
    bindDrop(this.card, tab, (e) => {
      const r = this.card.getBoundingClientRect();
      return e.clientX < r.left + r.width / 2 ? 'left' : 'right';
    });
    this.rtInput = debounce(() => runDiff(tab, { keep: true }), 220);
    this.mountArea();
    this.renderHead();
    this.renderSide();
  }

  mounted() {
    if (this.tab.res && !this.tab.computing) this.onResult(false);
    else runDiff(this.tab);
  }

  destroy() {
    this.rtInput.cancel();
    const t = this.tab;
    if (t.res && (t.srcL !== t.left.text || t.srcR !== t.right.text) && App.tabs.includes(t)) runDiff(t, { keep: true });
    if (this.dv) this.dv.destroy();
  }

  model() {
    const t = this.tab, o = t.opts;
    return {
      L: t.L, R: t.R, res: t.res, layout: o.layout, nowrap: o.nowrap, hideUnchanged: o.hideUnchanged,
      precision: o.precision, prep: t.prep, lang: t.lang, statesL: t.statesL, statesR: t.statesR,
      context: contextOf(t),
    };
  }

  mountArea() {
    if (this.dv) { this.dv.destroy(); this.dv.el.remove(); this.dv = null; }
    if (this.rt) { this.rt.el.remove(); this.rt = null; }
    this.toggleFind(false);
    if (this.tab.opts.realtime) {
      this.rt = this.buildRealtime();
      this.card.append(this.rt.el);
    } else {
      this.dv = new DiffView({ onSelect: (b) => this.select(b, false) });
      this.card.append(this.dv.el);
    }
  }

  // A fresh result arrived (or the view was just mounted with one).
  onResult(keep) {
    const t = this.tab;
    this.renderHead();
    this.renderNotes();
    this.renderSide();
    if (this.dv) {
      this.dv.setModel(this.model());
      this.dv.sel = t.sel;
      this.dv.render({ keep });
      if (this.findBar && this.findRerun) this.findRerun();
    } else {
      this.applyDecor();
    }
    this.renderMergeBar();
    renderTabs();
  }

  // Display-only options changed: redraw without recomputing.
  refresh() {
    const t = this.tab;
    if (!t.res) return;
    if (this.dv) {
      this.dv.setModel(this.model());
      this.dv.sel = t.sel;
      this.dv.render({ keep: true });
    } else if (this.rt) {
      this.rt.left.setWrap(!t.opts.nowrap);
      this.rt.right.setWrap(!t.opts.nowrap);
      this.applyDecor();
    }
  }

  prefsChanged(key) {
    if (key === 'contextLines' || key === 'fontSize' || key === 'tabSize' || key === 'theme' || key === 'palette') {
      if (this.rt) { this.rt.left.refreshMetrics(); this.rt.right.refreshMetrics(); }
      this.refresh();
    }
  }

  setOpt(key, value) {
    const t = this.tab;
    t.opts[key] = value;
    Session.save();
    if (key === 'realtime') {
      t.sel = -1;
      this.mountArea();
      this.renderSide();
      this.renderHead();
      if (t.res) this.onResult(false);
      return;
    }
    this.renderSide();
    if (DIFF_KEYS.includes(key) || (key === 'precision' && t.opts.algorithm === 'lcs')) runDiff(t, { keep: true });
    else if (key === 'syntax') { resolveSyntax(t); this.renderNotes(); this.refresh(); }
    else this.refresh();
  }

  toggleSidebar() {
    Prefs.set('sidebarMin', !Prefs.data.sidebarMin);
    this.el.classList.toggle('side-min', Prefs.data.sidebarMin);
  }

  setSideTab(name) {
    this.tab.sideTab = name;
    this.renderSide();
  }

  // ---- sidebar
  renderSide() {
    const t = this.tab, o = t.opts;
    const tools = t.sideTab !== 'history';
    this.tabTools.classList.toggle('on', tools);
    this.tabHist.classList.toggle('on', !tools);
    const body = this.sideBody;
    body.textContent = '';
    if (!tools) { this.renderHistory(body); return; }
    const rt = o.realtime;

    body.append(h('div.side-sec', null, 'Display'));
    body.append(optRow('Layout', mkSeg(rt ? 'split' : o.layout, [['split', 'Split'], ['unified', 'Unified']], (v) => this.setOpt('layout', v)), rt));
    body.append(optRow('Real-time editor', mkSwitch(o.realtime, (v) => this.setOpt('realtime', v))));
    body.append(optRow('Hide whitespace changes', mkSwitch(o.ignoreWhitespace, (v) => this.setOpt('ignoreWhitespace', v))));
    body.append(optRow('Hide unchanged lines', mkSwitch(o.hideUnchanged && !rt, (v) => this.setOpt('hideUnchanged', v)), rt));
    body.append(optRow('Disable line wrap', mkSwitch(o.nowrap, (v) => this.setOpt('nowrap', v))));
    body.append(optRow('Diff precision', mkPick(PRECISIONS.find((p) => p[0] === o.precision)[1], (b) =>
      openMenu(b, PRECISIONS.map(([v, label]) => ({ label, on: o.precision === v, run: () => this.setOpt('precision', v) })), { place: 'below-end' }))));
    body.append(optRow('Syntax', mkPick(syntaxLabel(o.syntax), (b) =>
      openMenu(b, syntaxItems(o.syntax, (v) => this.setOpt('syntax', v)), { place: 'below-end' }))));
    body.append(h('div.side-gap'));
    const appearance = h('button.btn.wide', { onclick: () => appearancePanel(appearance) }, icon('sliders'), 'Change appearance');
    body.append(appearance);

    body.append(h('div.side-sec', null, 'Process'));
    body.append(optRow('Algorithm', mkPick(algorithmLabel(o.algorithm), (b) =>
      openMenu(b, algorithmItems(o.algorithm, (v) => this.setOpt('algorithm', v)), { place: 'right' }))));
    body.append(h('div.side-gap', { style: { height: '6px' } }));
    const n = ignoreCount(o);
    const ignoreBtn = h('button.row-btn', { onclick: () => this.ignorePanel(ignoreBtn) }, 'Ignore', n ? h('span.badge', null, n) : null, icon('chevRight'));
    const transformBtn = h('button.row-btn', { onclick: () => this.transformMenu(transformBtn) }, 'Transform text', icon('chevRight'));
    body.append(h('div.side-group', null, ignoreBtn, transformBtn));
    body.append(h('div.side-gap'));
    body.append(h('button.btn.wide', { title: 'Alt+Down / F7 moves to the next change', onclick: () => { if (t.res && t.res.blocks.length) this.select(0, true); else toast('There are no differences.'); } },
      icon('goto'), 'Go to first change'));
    body.append(h('div.side-space'));
    body.append(h('button.btn.wide', { title: 'Back to the editors (Ctrl+E)', onclick: () => editInput(t) }, icon('pencil'), 'Edit input'));
  }

  renderHistory(body) {
    const t = this.tab;
    if (!History.list.length) {
      body.append(h('div.hist-empty', null, Prefs.data.keepHistory ? 'Comparisons you run will show up here.' : 'History is turned off in Preferences.'));
      return;
    }
    const list = h('div.hist-list');
    for (const it of History.list) {
      list.append(h('button.hist-item' + (it.id === t.histId ? '.on' : ''), { onclick: () => this.loadHistory(it) },
        h('div.h1', null, fmtDate(it.ts)),
        h('div.h2', null, (it.leftName || 'Original') + '  ⇄  ' + (it.rightName || 'Changed')),
        h('div.h3', null, h('span', null, timeAgo(it.ts)), h('span.m', null, '−' + it.removed), h('span.p', null, '+' + it.added))));
    }
    body.append(list, h('div.side-gap'),
      h('button.btn.ghost.wide', { onclick: async () => { await History.clear(); t.histId = null; this.renderSide(); } }, icon('trash'), 'Clear history'));
  }

  async loadHistory(it) {
    const t = this.tab;
    const data = await History.get(it.id);
    if (!data) { toast('That entry is no longer available.', { error: true }); return; }
    pushUndo(t);
    t.left = Object.assign(newSide(), data.left);
    t.right = Object.assign(newSide(), data.right);
    t.histId = it.id;
    t.sel = -1;
    this.syncPanes();
    Session.save();
    this.renderSide();
    runDiff(t);
  }

  ignorePanel(anchor) {
    if (Pop.isOpenFor(anchor)) { Pop.close(); return; }
    const t = this.tab, o = t.opts;
    const chk = (key, label, chips) => {
      const row = h('label.check', null,
        h('input', { type: 'checkbox', checked: o[key], onchange: (e) => { o[key] = e.target.checked; Session.save(); runDiff(t, { keep: true }); this.badge(); } }), label);
      return chips ? [row, h('div.chips', null, chips.map((c) => h('span', null, c)))] : row;
    };
    let rules = o.ignoreRules.slice();
    if (!rules.length) rules.push('');
    const list = h('div');
    const apply = h('button.btn.primary', { onclick: () => commit() }, 'Apply changes');
    const dirty = () => { apply.disabled = JSON.stringify(rules.filter(Boolean)) === JSON.stringify(o.ignoreRules); };
    const draw = () => {
      list.textContent = '';
      rules.forEach((rule, i) => {
        list.append(h('div.rule', null,
          h('input.text', {
            value: rule, placeholder: 'Word, phrase or character that should be ignored', spellcheck: false,
            oninput: (e) => { rules[i] = e.target.value; dirty(); },
            onkeydown: (e) => { if (e.key === 'Enter') commit(); },
          }),
          rules.length > 1 || rule ? h('button.btn.ghost.icon', { title: 'Remove rule', onclick: () => { rules.splice(i, 1); if (!rules.length) rules.push(''); draw(); dirty(); } }, icon('x')) : null));
      });
    };
    const commit = () => {
      o.ignoreRules = rules.map((r) => r.trim()).filter(Boolean);
      Session.save();
      runDiff(t, { keep: true });
      this.badge();
      dirty();
    };
    draw();
    dirty();
    const panel = h('div.panel', null,
      h('section', null, h('h4', null, 'Ignore differences in...'),
        chk('ignoreCase', 'Letter case'),
        chk('ignoreBlankLines', 'Blank lines'),
        chk('ignoreQuotes', 'Quotations', ['\'', '"', '`', '‘', '’', '“', '”', '«', '»']),
        chk('ignoreDashes', 'Dashes', ['-', '‐', '‑', '‒', '–', '—', '―', '−'])),
      h('section', null, h('h4', null, 'Custom ignore rules'), list,
        h('div.foot', null,
          h('button.btn.ghost', { onclick: () => { rules.push(''); draw(); const ins = list.querySelectorAll('input'); ins[ins.length - 1].focus(); } }, icon('plusCircle'), 'Add rule'),
          apply),
        h('p.tip', null, 'Text is matched literally. Write /pattern/ to use a regular expression, for example /\\d{4}-\\d{2}-\\d{2}/ to ignore dates.')));
    Pop.open(anchor, panel, { place: 'right' });
  }

  badge() {
    // refresh the count on the Ignore row without closing its panel
    const btn = this.sideBody.querySelector('.row-btn');
    if (!btn) return;
    const old = btn.querySelector('.badge');
    if (old) old.remove();
    const n = ignoreCount(this.tab.opts);
    if (n) btn.insertBefore(h('span.badge', null, n), btn.lastChild);
  }

  transformMenu(anchor) {
    const t = this.tab;
    const it = (key, label) => ({ label, run: () => transformTab(t, key, label) });
    openMenu(anchor, [
      it('lowercase', 'To lowercase'),
      it('sortLines', 'Sort lines alphabetically'),
      it('joinLines', 'Replace line breaks with spaces'),
      it('trim', 'Trim whitespace'),
      { sep: true },
      it('removeBlankLines', 'Remove blank lines'),
      it('dedupeLines', 'Remove duplicate lines'),
      it('formatJson', 'Format JSON (sorted keys)'),
    ], { place: 'right' });
  }

  // ---- header and notes
  renderHead() {
    const t = this.tab, res = t.res;
    const mk = (side) => {
      const s = t[side], isL = side === 'left';
      const copyBtn = h('button.link', { onclick: () => copyText(t[side].text, copyBtn) }, 'Copy');
      return h('div.hd.' + (isL ? 'l' : 'r'), null,
        h('span.stat', null, icon(isL ? 'minusCircle' : 'plusCircle'),
          res ? plural(isL ? res.removed : res.added, isL ? 'removal' : 'addition') : (isL ? 'Removals' : 'Additions')),
        s.name ? h('span.fname', { title: s.path || s.name }, '‎' + s.name) : null,
        h('span.sp'),
        res ? h('span.cnt', null, plural(isL ? res.leftLines : res.rightLines, 'line')) : null,
        t.opts.realtime ? h('button.link', { onclick: () => openInto(t, side) }, 'Open file') : null,
        copyBtn,
        h('button.link', { title: 'Save this side to a file', onclick: () => saveSide(t, side) }, 'Save'));
    };
    this.head.textContent = '';
    this.head.append(mk('left'), h('button.swap', { title: 'Swap sides', onclick: () => swapSides(t) }, icon('swap')), mk('right'));
  }

  renderNotes() {
    const t = this.tab;
    this.notes.textContent = '';
    this.undoBtn.disabled = !t.undo.length;
    this.redoBtn.disabled = !t.redo.length;
    this.undoBtn.style.display = this.redoBtn.style.display = t.undo.length || t.redo.length ? '' : 'none';
    if (t.computing) { this.notes.append(h('span.note.busy', null, 'Comparing…')); return; }
    if (!t.res) return;
    if (t.res.blocks.length === 0 && (t.L.length || t.R.length)) {
      this.notes.append(h('span.note.good', null, icon('checkCircle'),
        t.left.text === t.right.text ? 'The two texts are identical' : 'No differences with the current ignore settings'));
    }
    if (t.res.lcs && !t.res.lcs.exact) {
      this.notes.append(h('span.note', { title: 'The texts differ too much to compare them character by character as a whole in reasonable time. Identical lines were kept, and the text between them was compared instead.' },
        'Minimal within changed blocks'));
    }
    const a = t.left.eolKind, b = t.right.eolKind;
    if (a && b && a !== b) this.notes.append(h('span.note', { title: 'Line endings are not compared' }, 'Line endings differ: ' + a.toUpperCase() + ' ↔ ' + b.toUpperCase()));
    if (t.lang && t.opts.syntax === 'auto') this.notes.append(h('span.note', { title: 'Detected language' }, Highlighter.name(t.lang)));
  }

  // ---- selection and merging
  select(b, reveal) {
    const t = this.tab;
    t.sel = b;
    if (this.dv) {
      this.dv.setSelected(b);
      if (reveal && b !== -1) this.dv.gotoBlock(b);
    } else if (this.rt && t.res) {
      const cur = this.curRanges();
      this.rt.left.setCur(cur.l);
      this.rt.right.setCur(cur.r);
      if (reveal && b !== -1) {
        this._rtLock = 'both';
        this.rt.left.scrollToLine(cur.l[0], true);
        this.rt.right.scrollToLine(cur.r[0], true);
        clearTimeout(this._rtLockT);
        this._rtLockT = setTimeout(() => { this._rtLock = null; }, 120);
      }
    }
    this.renderMergeBar();
  }

  curRanges() {
    const t = this.tab;
    if (!t.res || t.sel === -1) return { l: null, r: null };
    const b = t.sel * 6, bl = t.res.blocks;
    return { l: [bl[b + 2], bl[b + 3]], r: [bl[b + 4], bl[b + 5]] };
  }

  renderMergeBar() {
    if (this.mergeBar) { this.mergeBar.remove(); this.mergeBar = null; }
    const t = this.tab;
    if (!t.res || t.sel === -1) return;
    const nb = t.res.blocks.length / 6;
    this.mergeBar = h('div.mergebar', null,
      h('span.mb-label', null, h('b', null, 'Change'), ' ' + (t.sel + 1) + ' of ' + nb),
      h('button.btn', { disabled: t.sel === 0, title: 'Alt+Up', onclick: () => navChange(t, -1) }, icon('arrowUp'), 'Previous change'),
      h('button.btn', { disabled: t.sel === nb - 1, title: 'Alt+Down', onclick: () => navChange(t, 1) }, icon('arrowDown'), 'Next change'),
      h('span.sep'),
      h('button.btn.merge-r', { title: 'Copy the left side of this change to the right (Alt+Right)', onclick: () => mergeBlock(t, 'right') }, 'Merge change', icon('chevRight')),
      h('button.btn.ghost.icon', { title: 'Deselect (Esc)', onclick: () => this.select(-1, false) }, icon('x')),
      h('button.btn.merge-l', { title: 'Copy the right side of this change to the left (Alt+Left)', onclick: () => mergeBlock(t, 'left') }, icon('chevLeft'), 'Merge change'));
    this.card.append(this.mergeBar);
  }

  // ---- find
  toggleFind(open) {
    if (this.findBar) {
      if (open) { this.findInput.focus(); this.findInput.select(); return; }
      this.findBar.remove();
      this.findBar = null;
      if (this.dv) this.dv.setFind('', false);
      return;
    }
    if (!open) return;
    if (!this.dv) { toast('Search is available when Real-time editor is off.'); return; }
    let matchCase = false, total = 0;
    const count = h('span.f-count');
    const show = (cur) => { count.textContent = total ? (cur >= 0 ? (cur + 1) + ' of ' + total : total + ' found') : (this.findInput.value ? 'No results' : ''); };
    const run = () => { total = this.dv.setFind(this.findInput.value, matchCase); show(total ? this.dv.findStep(1) : -1); };
    const step = (d) => { if (total) show(this.dv.findStep(d)); };
    // after a new result (merge, undo, option change): same query, without jumping to a match
    this.findRerun = () => { total = this.dv ? this.dv.setFind(this.findInput.value, matchCase) : 0; show(-1); };
    this.findInput = h('input.text', {
      placeholder: 'Find in comparison', spellcheck: false,
      oninput: debounce(run, 140),
      onkeydown: (e) => {
        if (e.key === 'Enter') { e.preventDefault(); step(e.shiftKey ? -1 : 1); }
        else if (e.key === 'Escape') { e.stopPropagation(); this.toggleFind(false); }
      },
    });
    const caseBtn = h('button.btn.icon', { title: 'Match case', onclick: () => { matchCase = !matchCase; caseBtn.classList.toggle('on', matchCase); run(); } }, 'Aa');
    this.findBar = h('div.findbar', null, this.findInput, count, caseBtn,
      h('button.btn.icon', { title: 'Previous match (Shift+Enter)', onclick: () => step(-1) }, icon('arrowUp')),
      h('button.btn.icon', { title: 'Next match (Enter)', onclick: () => step(1) }, icon('arrowDown')),
      h('button.btn.ghost.icon', { title: 'Close (Esc)', onclick: () => this.toggleFind(false) }, icon('x')));
    this.card.append(this.findBar);
    const selText = String(getSelection());
    if (selText && selText.length < 200 && !selText.includes('\n')) { this.findInput.value = selText; run(); }
    this.findInput.focus();
    this.findInput.select();
  }

  // ---- real-time editor
  buildRealtime() {
    const t = this.tab;
    const mk = (side) => new CodePane({
      placeholder: side === 'left' ? 'Original text' : 'Changed text',
      onInput: (text) => { t[side].text = text; Session.save(); this.rtInput(); },
      onScroll: () => this.rtScroll(side),
      onCaret: () => this.rtCaret(side),
    });
    const left = mk('left'), right = mk('right');
    left.setWrap(!t.opts.nowrap);
    right.setWrap(!t.opts.nowrap);
    left.setText(t.left.text);
    right.setText(t.right.text);
    return { el: h('div.rt-area', null, left.el, right.el), left, right };
  }

  // Push the tab's texts into the editors after a programmatic change.
  syncPanes() {
    if (!this.rt) return;
    const t = this.tab;
    if (this.rt.left.text !== t.left.text) this.rt.left.setText(t.left.text, { keepScroll: true });
    if (this.rt.right.text !== t.right.text) this.rt.right.setText(t.right.text, { keepScroll: true });
  }

  applyDecor() {
    const t = this.tab;
    if (!this.rt || !t.res) return;
    if (this.rt.left.text !== t.left.text || this.rt.right.text !== t.right.text) return;   // a newer diff is on its way
    const E = DiffEngine, res = t.res;
    const clsL = new Uint8Array(t.L.length), clsR = new Uint8Array(t.R.length);
    const rowL = new Int32Array(t.L.length), rowR = new Int32Array(t.R.length);
    for (let r = 0; r < res.rows; r++) {
      const ty = res.type[r], i = res.li[r], j = res.ri[r];
      const chg = ty !== E.ROW_EQUAL && ty !== E.ROW_IGNORED;
      if (i !== -1) {
        rowL[i] = r;
        if (res.inl) clsL[i] = !chg ? 0 : (res.inl.lf[i] & 1 ? 3 : 1);
        else clsL[i] = ty === E.ROW_CHANGED ? 1 : (ty === E.ROW_REMOVED || ty === E.ROW_REPLACED ? 3 : 0);
      }
      if (j !== -1) {
        rowR[j] = r;
        if (res.inl) clsR[j] = !chg ? 0 : (res.inl.rf[j] & 1 ? 4 : 2);
        else clsR[j] = ty === E.ROW_CHANGED ? 2 : (ty === E.ROW_ADDED || ty === E.ROW_REPLACED ? 4 : 0);
      }
    }
    this.rtMap = { rowL, rowR };
    const cache = new Map();
    const inl = (r) => {
      let d = cache.get(r);
      if (!d) { d = rowInlineOf({ L: t.L, R: t.R, res, precision: t.opts.precision, prep: t.prep }, r); cache.set(r, d); }
      return d;
    };
    const tok = (lines, states) => (t.lang
      ? (i) => (i < lines.length && lines[i].length < 3000 ? Highlighter.tokens(t.lang, lines[i], states ? states[i] : 0).tok : null)
      : null);
    const cur = this.curRanges();
    this.rt.left.setDecor({ cls: clsL, inline: (i) => inl(rowL[i]).l, tokens: tok(t.L, t.statesL), cur: cur.l });
    this.rt.right.setDecor({ cls: clsR, inline: (i) => inl(rowR[i]).r, tokens: tok(t.R, t.statesR), cur: cur.r });
  }

  // Keeps the two editors aligned: the line at the top of one pane is matched
  // with its counterpart on the other side.
  rtScroll(side) {
    const t = this.tab;
    if (!this.rt || !this.rtMap || !t.res) return;
    const src = this.rt[side], dst = this.rt[side === 'left' ? 'right' : 'left'];
    if (this._rtLock === 'both' || this._rtLock === src) return;
    const y = src.scroll.scrollTop;
    const line = src.lineAtY(y + 8);
    const frac = clamp((y + 8 - src.lineTop(line)) / Metrics.lh, 0, 1);
    const res = t.res;
    const rowOf = side === 'left' ? this.rtMap.rowL : this.rtMap.rowR;
    const other = side === 'left' ? res.ri : res.li;
    const otherCount = side === 'left' ? t.R.length : t.L.length;
    let r = line < rowOf.length ? rowOf[line] : res.rows;
    let j = -1;
    while (r < res.rows && (j = other[r]) === -1) r++;
    if (j === -1) j = otherCount - 1;
    this._rtLock = dst;
    dst.scroll.scrollTop = Math.max(0, dst.lineTop(Math.max(0, j)) - 8 + frac * Metrics.lh);
    dst.scroll.scrollLeft = src.scroll.scrollLeft;
    clearTimeout(this._rtLockT);
    this._rtLockT = setTimeout(() => { this._rtLock = null; }, 90);
  }

  rtCaret(side) {
    const t = this.tab;
    if (!this.rtMap || !t.res || t.computing) return;
    const line = this.rt[side].caretLine();
    const rowOf = side === 'left' ? this.rtMap.rowL : this.rtMap.rowR;
    const b = line < rowOf.length ? blockOfRow(t.res, rowOf[line]) : -1;
    if (b !== t.sel) this.select(b, false);
  }
}

CodePane.prototype.setCur = function (range) {
  if (!this.decor) return;
  this.decor.cur = range;
  if (this.virtual) { this._renderWindow(true); return; }
  for (const el of this.back.querySelectorAll('.d-cur')) el.classList.remove('d-cur');
  if (range) for (let i = range[0]; i < range[1] && i < this.lineEls.length; i++) this.lineEls[i].classList.add('d-cur');
};

function appearancePanel(anchor) {
  if (Pop.isOpenFor(anchor)) { Pop.close(); return; }
  const draw = () => {
    const p = Prefs.data;
    const step = (key, min, max) => h('span.stepper', null,
      h('button.btn.icon', { onclick: () => { Prefs.set(key, clamp(p[key] - 1, min, max)); redraw(); } }, '−'),
      h('span', null, String(p[key])),
      h('button.btn.icon', { onclick: () => { Prefs.set(key, clamp(p[key] + 1, min, max)); redraw(); } }, '+'));
    return h('div.panel', { style: { width: '320px' } },
      h('section', null,
        h('h4', null, 'Appearance'),
        optRow('Theme', mkSeg(p.theme, [['system', 'System'], ['light', 'Light'], ['dark', 'Dark']], (v) => { Prefs.set('theme', v); redraw(); })),
        optRow('Colours', mkSeg(p.palette, [['classic', 'Red / green'], ['accessible', 'Orange / blue']], (v) => { Prefs.set('palette', v); redraw(); })),
        optRow('Font size', step('fontSize', 9, 24)),
        optRow('Tab width', step('tabSize', 1, 8))));
  };
  const redraw = () => { const el = Pop.current && Pop.current.el; if (el) { el.textContent = ''; el.append(draw()); } };
  Pop.open(anchor, draw(), { place: 'right' });
}

// -------------------------------------------------------------- preferences
class PrefsView {
  constructor() {
    this.el = h('div.prefs');
    this.page = App.prefsPage || 'general';
    this.render();
  }
  destroy() {}
  prefsChanged() { this.render(); }
  render() {
    const nav = (id, ic, label) => h('button' + (this.page === id ? '.on' : ''), { onclick: () => { this.page = App.prefsPage = id; this.render(); } }, icon(ic), label);
    this.el.textContent = '';
    this.el.append(h('div.prefs-wrap', null,
      h('div.prefs-nav', null, nav('general', 'sliders', 'General'), nav('text', 'text', 'Text'), nav('integrations', 'plug', 'Integrations')),
      this.page === 'general' ? this.general() : this.page === 'integrations' ? this.integrations() : this.text()));
  }
  general() {
    const p = Prefs.data;
    const sec = (label, ...ctl) => h('div.prefs-sec', null, h('div.lbl', null, label), h('div.ctl', null, ctl));
    const radio = (v, label) => h('label.check.radio', null, h('input', { type: 'radio', name: 'theme', checked: p.theme === v, onchange: () => Prefs.set('theme', v) }), label);
    const sw = (key, title, sub) => h('div.line', null, mkSwitch(p[key], (v) => Prefs.set(key, v)), h('div', null, h('div', null, h('b', null, title)), h('div.sub', null, sub)));
    return h('div', null,
      sec('App version', h('div', null, App.info.version || '1.0.0'), h('div.sub', null, App.info.runtime ? 'WebView2 runtime ' + App.info.runtime : '')),
      sec('Theme', radio('system', 'System'), radio('light', 'Light'), radio('dark', 'Dark')),
      sec('Startup', sw('restoreSession', 'Reopen tabs from last time', 'Your comparisons are kept on this PC between launches.')),
      sec('History', sw('keepHistory', 'Keep a history of comparisons', 'Stored locally; shown in the History tab of a comparison.'),
        h('button.btn', { onclick: async () => { await History.clear(); toast('History cleared.'); } }, icon('trash'), 'Clear history')),
      sec('Privacy', h('div', null, 'Differ works entirely offline.'), h('div.sub', null, 'No account, no telemetry, no network access. Nothing you compare leaves this computer.')),
      sec('Shortcuts', h('button.btn', { onclick: shortcutsModal }, icon('keyboard'), 'Keyboard shortcuts')));
  }
  // How to start Differ from other programs, with ready-to-copy settings.
  integrations() {
    const exe = App.info.exe || 'C:\\Path\\To\\Differ.exe';
    const fwd = exe.replace(/\\/g, '/');
    const snip = (label, text) => {
      const btn = h('button.btn', { onclick: () => copyText(text, btn) }, 'Copy');
      return h('div.snip', null, h('div.snip-lbl', null, label), h('div.snip-row', null, h('code', null, text), btn));
    };
    const mergeFlags = '--merge --base "$BASE" --local "$LOCAL" --remote "$REMOTE" --output "$MERGED"';
    const gitconfig = '[diff]\n    tool = differ\n[difftool]\n    prompt = false\n[difftool "differ"]\n    cmd = \\"' + fwd + '\\" \\"$LOCAL\\" \\"$REMOTE\\"\n' +
      '[merge]\n    tool = differ\n[mergetool "differ"]\n    cmd = \\"' + fwd + '\\" ' + mergeFlags.replace(/"/g, '\\"') + '\n    trustExitCode = true\n';
    return h('div.integ', null,
      h('div.prefs-h', null, 'Starting Differ from other programs'),
      h('p.sub', null, 'Any tool that can launch a program with file paths can use Differ. Comparisons open as a tab in the window that is already running; a merge gets its own window and reports back when you save.'),
      snip('This program', exe),
      snip('Compare two files', '"' + exe + '" "<original>" "<changed>"'),
      snip('Resolve a merge', '"' + exe + '" --merge --base "<base>" --local "<yours>" --remote "<theirs>" --output "<result>"'),
      h('p.sub', null, 'Four plain paths are read as BASE REMOTE LOCAL MERGED, the order p4merge uses. Add --wait to a comparison when the calling program should wait until the window is closed, and --title "<name>" to name the tab.'),
      snip('Options for one comparison', '"' + exe + '" "<original>" "<changed>" --unified --collapse --context 5 --ignore-whitespace --algorithm patience'),
      h('p.sub', null, 'Layout: --split or --unified. Unchanged lines: --collapse or --expand, with --context <lines>. Also --ignore-whitespace, --ignore-case, --algorithm smart|patience|histogram|myers|lcs and --precision smart|word|char. They apply to the comparison being opened and leave your preferences alone. The option words of the earlier command-line Differ (splitview, unifiedview, collapselines, expandelines, contextsize <n>, ignorewhitespace, ignorecase, lcs, patience, matchlines) work after the two files as well.'),

      h('div.prefs-h', null, 'Fork'),
      h('p.sub', null, 'File → Preferences → Integration. Choose "Custom" for both External Diff Tool and Merge Tool.'),
      snip('Path (both tools)', exe),
      snip('Diff arguments', '"$LOCAL" "$REMOTE"'),
      snip('Merge arguments', '"$BASE" "$REMOTE" "$LOCAL" "$MERGED"'),

      h('div.prefs-h', null, 'Git (command line)'),
      h('p.sub', null, 'Add this to the .gitconfig file in your user folder, then use "git difftool" and "git mergetool".'),
      snip('.gitconfig', gitconfig),

      h('div.prefs-h', null, 'Sourcetree'),
      h('p.sub', null, 'Tools → Options → Diff. Set External Diff Tool and Merge Tool to "Custom".'),
      snip('Diff Command / Merge Command', exe),
      snip('Diff arguments', '"$LOCAL" "$REMOTE"'),
      snip('Merge arguments', mergeFlags),

      h('div.prefs-h', null, 'TortoiseGit and TortoiseSVN'),
      h('p.sub', null, 'Settings → Diff Viewer and Settings → Diff Viewer → Merge Tool: choose "External".'),
      snip('Diff viewer', '"' + exe + '" %base %mine'),
      snip('Merge tool', '"' + exe + '" --merge --base %base --local %mine --remote %theirs --output %merged'));
  }

  text() {
    const p = Prefs.data;
    const row = (label, key) => h('div.prefs-row', null, h('span', null, label), mkSwitch(p[key], (v) => Prefs.set(key, v)));
    const step = (key, min, max) => h('span.stepper', null,
      h('button.btn.icon', { onclick: () => Prefs.set(key, clamp(p[key] - 1, min, max)) }, '−'),
      h('span', null, String(p[key])),
      h('button.btn.icon', { onclick: () => Prefs.set(key, clamp(p[key] + 1, min, max)) }, '+'));
    const syn = mkPick(syntaxLabel(p.syntax), (b) => openMenu(b, syntaxItems(p.syntax, (v) => Prefs.set('syntax', v))));
    const algo = mkPick(algorithmLabel(p.algorithm), (b) => openMenu(b, algorithmItems(p.algorithm, (v) => Prefs.set('algorithm', v))));
    algo.style.maxWidth = 'none';
    syn.style.maxWidth = 'none';
    const swatch = (id, title, colors) => h('button.swatch' + (p.palette === id ? '.on' : ''), { onclick: () => Prefs.set('palette', id) },
      h('b', null, title),
      h('i', { style: { background: colors[0], color: colors[4] } }, '- removed ', h('span', { style: { background: colors[1], borderRadius: '2px' } }, 'text')),
      h('i', { style: { background: colors[2], color: colors[5] } }, '+ added ', h('span', { style: { background: colors[3], borderRadius: '2px' } }, 'text')));
    const P = EXPORT_PALETTES;
    return h('div', null,
      h('div.prefs-h', null, 'Defaults for new comparisons'),
      row('Hide whitespace changes', 'ignoreWhitespace'),
      row('Hide unchanged lines', 'hideUnchanged'),
      row('Disable line wrap', 'nowrap'),
      h('div.prefs-lbl', null, 'Layout'),
      mkSeg(p.layout, [['split', 'Split'], ['unified', 'Unified']], (v) => Prefs.set('layout', v), true),
      h('div.prefs-lbl', null, 'Diff precision'),
      mkSeg(p.precision, PRECISIONS, (v) => Prefs.set('precision', v), true),
      h('div.prefs-lbl', null, 'Diff algorithm'),
      algo,
      h('div.prefs-lbl', null, 'Syntax highlighting'),
      syn,
      h('div.prefs-h', null, 'Appearance'),
      h('div.prefs-row', null, h('span', null, 'Font size'), step('fontSize', 9, 24)),
      h('div.prefs-row', null, h('span', null, 'Tab width'), step('tabSize', 1, 8)),
      h('div.prefs-row', null, h('span', null, 'Unchanged lines kept around each change when hiding'), step('contextLines', 0, 20)),
      h('div.prefs-lbl', null, 'Colours'),
      h('div.swatches', null,
        swatch('classic', 'Red / green', [P.classic.delBg, P.classic.delHl, P.classic.addBg, P.classic.addHl, P.classic.delTx, P.classic.addTx]),
        swatch('accessible', 'Orange / blue (colour-blind friendly)', [P.accessible.delBg, P.accessible.delHl, P.accessible.addBg, P.accessible.addHl, P.accessible.delTx, P.accessible.addTx])));
  }
}

function shortcutsModal() {
  const keys = [
    ['Find difference', 'Ctrl + Enter'], ['Next / previous change', 'Alt + ↓ / Alt + ↑  (or F7 / Shift + F7)'],
    ['Merge change to the right / left', 'Alt + → / Alt + ←'], ['Undo / redo a merge or transform', 'Ctrl + Z / Ctrl + Y'],
    ['Find in comparison', 'Ctrl + F'], ['Edit input', 'Ctrl + E'], ['Export', 'Ctrl + S'], ['Print', 'Ctrl + P'],
    ['Open files', 'Ctrl + O'], ['New tab / close tab', 'Ctrl + T / Ctrl + W'], ['Switch tab', 'Ctrl + Tab, Ctrl + 1…9'],
    ['Bigger / smaller text', 'Ctrl + Plus / Ctrl + Minus'], ['Preferences', 'Ctrl + ,'],
  ];
  openModal('Keyboard shortcuts', h('div.keys', null, keys.map(([a, b]) => [h('span', null, a), h('span', null, b)])));
}

function aboutModal() {
  openModal('About Differ', h('div', null,
    h('p', null, svg(logoSvg(44))),
    h('p', null, h('b', null, 'Differ ' + (App.info.version || '')), h('br'), 'A fast, private text and code comparison tool for Windows.'),
    h('p.tip', null, 'Everything runs on this computer. There is no sign-in, no telemetry and no network access.'),
    h('p.tip', null, App.info.runtime ? 'WebView2 runtime ' + App.info.runtime : '')));
}

// ---------------------------------------------------------------- app shell
function renderTabs() {
  const box = $('#tabs');
  box.textContent = '';
  for (const t of App.tabs) {
    const parts = tabTitle(t);
    const title = h('div.t-title', null,
      h('span.t-part', null, parts[0]),
      parts.length > 1 ? [icon('swap'), h('span.t-part', null, parts[1])] : null);
    box.append(h('div.tab' + (t === App.active ? '.active' : ''), {
      title: parts.join('  ⇄  '),
      onmousedown: (e) => { if (e.button === 0) App.activate(t); else if (e.button === 1) e.preventDefault(); },
      onauxclick: (e) => { if (e.button === 1) App.closeTab(t); },
    }, title,
      h('button.t-close', { title: 'Close tab (Ctrl+W)', onmousedown: (e) => e.stopPropagation(), onclick: (e) => { e.stopPropagation(); App.closeTab(t); } }, icon('x'))));
  }
  if (App.active) Host.post('title:' + tabTitle(App.active).join(' ⇄ '));
}

const App = {
  tabs: [], active: null, view: null, info: {}, prefsPage: 'general',

  addTab(tab, activate) {
    tab = tab || newTab();
    this.tabs.push(tab);
    if (activate !== false) this.activate(tab);
    return tab;
  },
  activate(tab) {
    if (this.active === tab && this.view) return;
    if (this.active && this.active !== tab && this.view && this.view.dv) this.active.anchor = this.view.dv.captureAnchor();
    this.active = tab;
    this.show();
    Session.save();
  },
  closeTab(tab) {
    const i = this.tabs.indexOf(tab);
    if (i === -1) return;
    this.tabs.splice(i, 1);
    if (!this.tabs.length) {
      // a window opened for another program has nothing left to show: close it
      if (this.info.transient) Host.post(tab.kind === 'merge' && !tab.saved ? 'exit:1' : 'close');
      this.tabs.push(newTab());
    }
    if (this.active === tab) { this.active = this.tabs[Math.min(i, this.tabs.length - 1)]; this.show(); }
    else renderTabs();
    Session.save();
  },
  cycle(dir) {
    const i = this.tabs.indexOf(this.active);
    this.activate(this.tabs[(i + dir + this.tabs.length) % this.tabs.length]);
  },
  openPrefs() {
    let t = this.tabs.find((x) => x.kind === 'prefs');
    if (t && t === this.active) { this.closeTab(t); return; }
    if (!t) { t = newTab('prefs'); this.tabs.push(t); }
    this.activate(t);
  },
  show() {
    if (this.view && this.view.destroy) this.view.destroy();
    Pop.close();
    const main = $('#main');
    main.textContent = '';
    const t = this.active;
    this.view = t.kind === 'prefs' ? new PrefsView() : t.kind === 'merge' ? new MergeView(t)
      : t.view === 'input' ? new InputView(t) : new ResultView(t);
    main.append(this.view.el);
    renderTabs();
    $('#prefsBtn').classList.toggle('on', t.kind === 'prefs');
    if (this.view.mounted) this.view.mounted();
    if (t.anchor && this.view.dv && t.res) { this.view.dv.restoreAnchor(t.anchor); t.anchor = null; }
  },

  buildChrome() {
    $('#appMenuBtn').append(svg(logoSvg()), icon('chevDown'));
    $('#appMenuBtn').addEventListener('click', () => openMenu($('#appMenuBtn'), [
      { label: 'New comparison', sub: 'Ctrl+T', icon: 'plus', run: () => App.addTab() },
      { label: 'Open files…', sub: 'Ctrl+O', icon: 'upload', run: openFilesDialog },
      { sep: true },
      { label: 'Preferences', sub: 'Ctrl+,', icon: 'gear', run: () => App.openPrefs() },
      { label: 'Keyboard shortcuts', icon: 'keyboard', run: shortcutsModal },
      { label: 'About Differ', icon: 'info', run: aboutModal },
    ]));
    $('#newTabBtn').append(icon('plus'));
    $('#newTabBtn').addEventListener('click', () => App.addTab());
    $('#prefsBtn').append(icon('gear'));
    $('#prefsBtn').addEventListener('click', () => App.openPrefs());
    $('#wcMin').append(svg(WC_SVG.min));
    $('#wcMax').append(svg(WC_SVG.max));
    $('#wcClose').append(svg(WC_SVG.close));
    $('#wcMin').addEventListener('click', () => Host.post('min'));
    $('#wcMax').addEventListener('click', () => Host.post('max'));
    $('#wcClose').addEventListener('click', () => Host.post('close'));
    for (const [sel, code] of [['.rs-t', 12], ['.rs-tl', 13], ['.rs-tr', 14]]) {
      $(sel).addEventListener('mousedown', (e) => { if (e.button === 0) { e.preventDefault(); Host.post('rs:' + code); } });
    }
    // Fallback when the runtime has no app-region support: drag via the host.
    $('#titlebar').addEventListener('mousedown', (e) => {
      if (e.button === 0 && (e.target.id === 'titlebar' || e.target.classList.contains('tb-space'))) Host.post('drag');
    });
    $('#titlebar').addEventListener('dblclick', (e) => {
      if (e.target.id === 'titlebar' || e.target.classList.contains('tb-space')) Host.post('max');
    });
    Host.on('win', (d) => {
      document.body.classList.toggle('maximized', !!d.maximized);
      document.body.classList.toggle('inactive', !d.active);
      const mx = $('#wcMax');
      mx.textContent = '';
      mx.append(svg(d.maximized ? WC_SVG.restore : WC_SVG.max));
    });
    Host.on('open', (d) => openPaths(d.files || [], d.opts));
    Host.on('closing', async () => {
      Session.save.cancel();
      try { await Session.saveNow(); } catch (e) { /* closing anyway */ }
      Host.post('destroy');
    });
    Prefs.listeners.push((key) => {
      if (key === 'recent' || key === 'sidebarMin') return;
      if (App.view && App.view.prefsChanged) App.view.prefsChanged(key);
    });
  },

  // A merge handed over by git, Fork, ...: read the three versions and show the resolver.
  async openMerge(req) {
    const read = async (path) => {
      if (!path) return newSide();
      try { return await Files.read(path); } catch (e) { return Object.assign(newSide(), { name: baseName(path), path }); }
    };
    const [base, local, remote] = await Promise.all([read(req.base), read(req.local), read(req.remote)]);
    const tab = newMergeTab({ base, local, remote }, req.output);
    const first = this.tabs.length === 1 && this.tabs[0].kind === 'diff' && !this.tabs[0].left.text && !this.tabs[0].right.text ? this.tabs[0] : null;
    this.tabs.push(tab);
    if (first) this.tabs.splice(this.tabs.indexOf(first), 1);
    this.active = tab;
    this.show();
  },

  async init() {
    Prefs.load();
    this.buildChrome();
    await Engine.init();
    try { this.info = await Host.json('startup'); } catch (e) { this.info = {}; }
    if (this.info.maximized) document.body.classList.add('maximized');
    await History.load();
    try { await Session.restore(); } catch (e) { this.tabs = []; this.active = null; }
    if (!this.tabs.length) this.tabs.push(newTab());
    if (!this.active) this.active = this.tabs[0];
    this.show();
    Host.post('ready');
    if (this.info.merge) this.openMerge(this.info.merge);
    else if (this.info.files && this.info.files.length) openPaths(this.info.files.slice(0, 2), this.info.opts);
  },
};

// ------------------------------------------------------------------ keyboard
document.addEventListener('keydown', (e) => {
  const t = App.active, v = App.view;
  if (!t || !v) return;
  const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  const ctrl = e.ctrlKey && !e.altKey;
  const inText = e.target && (e.target.tagName === 'TEXTAREA' || e.target.tagName === 'INPUT');
  const eat = () => { e.preventDefault(); e.stopPropagation(); };

  if (key === 'F12') { Host.post('devtools'); return; }
  if (document.querySelector('.overlay')) return;   // a modal is open
  if (key === 'Escape') {
    if (Pop.current) { Pop.close(); eat(); }
    else if (v.findBar) { v.toggleFind(false); eat(); }
    else if (v.select && t.sel !== -1) { v.select(-1, false); eat(); }
    return;
  }
  if (ctrl && (key === 't' || key === 'n')) { eat(); App.addTab(); return; }
  if (ctrl && key === 'w') { eat(); App.closeTab(t); return; }
  if (e.ctrlKey && key === 'Tab') { eat(); App.cycle(e.shiftKey ? -1 : 1); return; }
  if (ctrl && key >= '1' && key <= '9') { const x = App.tabs[+key - 1]; if (x) { eat(); App.activate(x); } return; }
  if (ctrl && key === 'o') { eat(); openFilesDialog(); return; }
  if (ctrl && key === ',') { eat(); App.openPrefs(); return; }
  if (ctrl && (key === '=' || key === '+')) { eat(); Prefs.set('fontSize', clamp(Prefs.data.fontSize + 1, 9, 24)); return; }
  if (ctrl && key === '-') { eat(); Prefs.set('fontSize', clamp(Prefs.data.fontSize - 1, 9, 24)); return; }
  if (ctrl && key === '0') { eat(); Prefs.set('fontSize', 12); return; }
  if (t.kind === 'merge') {
    if (ctrl && key === 's') { eat(); v.save(); }
    return;
  }
  if (t.kind !== 'diff') return;

  if (t.view === 'input') {
    if (ctrl && key === 'Enter') { eat(); findDifference(t); }
    return;
  }
  if (ctrl && key === 'f') { eat(); v.toggleFind(true); return; }
  if (ctrl && key === 's') { eat(); exportDialog(t); return; }
  if (ctrl && key === 'p') { eat(); printDiff(t, t.opts.hideUnchanged || (t.res && t.res.rows > 4000)); return; }
  if (ctrl && key === 'e') { eat(); editInput(t); return; }
  if (key === 'F7') { eat(); navChange(t, e.shiftKey ? -1 : 1); return; }
  if (e.altKey && !e.ctrlKey && key === 'ArrowDown') { eat(); navChange(t, 1); return; }
  if (e.altKey && !e.ctrlKey && key === 'ArrowUp') { eat(); navChange(t, -1); return; }
  if (e.altKey && !e.ctrlKey && key === 'ArrowRight') { eat(); mergeBlock(t, 'right'); return; }
  if (e.altKey && !e.ctrlKey && key === 'ArrowLeft') { eat(); mergeBlock(t, 'left'); return; }
  if (ctrl && !inText && key === 'z' && !e.shiftKey) { eat(); undo(t); return; }
  if (ctrl && !inText && (key === 'y' || (key === 'z' && e.shiftKey))) { eat(); redo(t); return; }
  if (ctrl && !inText && key === 'a' && v.dv) {
    // select-all inside the comparison copies the whole side, not just what is rendered
    eat();
    const range = document.createRange();
    range.selectNodeContents(v.dv.scroller);
    const s = getSelection();
    s.removeAllRanges();
    s.addRange(range);
    v.dv.allSelected = true;
  }
}, true);

document.addEventListener('mousedown', () => { if (App.view && App.view.dv) App.view.dv.allSelected = false; }, true);
document.addEventListener('copy', (e) => {
  const v = App.view;
  if (!v || !v.dv || !v.dv.allSelected || getSelection().isCollapsed) return;
  const t = App.active;
  e.clipboardData.setData('text/plain', v.dv.scroller.dataset.sel === 'r' ? t.right.text : t.left.text);
  e.preventDefault();
  e.stopPropagation();
}, true);

window.addEventListener('error', (e) => { if (App.info && App.info.dev) toast('Error: ' + e.message, { error: true }); });
App.init();
