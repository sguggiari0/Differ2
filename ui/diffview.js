// Differ - DiffView: renders a computed diff (split or unified) with lazy
// chunked rendering, an overview strip, block selection, search highlights
// and exact multi-line copy.
'use strict';

const CHUNK = 120;          // display items per chunk
const SYNC_MARGIN = 1400;   // px rendered above/below the viewport
const RELEASE_MARGIN = 5000;

class DiffView {
  // o: { onSelect(blockIndex | -1) }
  constructor(o) {
    this.o = o || {};
    this.m = null;
    this.items = new Int32Array(0);
    this.folds = [];
    this.expanded = new Set();
    this.sel = -1;
    this.live = new Set();
    this.chunkEls = [];
    this.inlineCache = new Map();
    this.findState = null;
    this.findRanges = new Map();   // chunk index -> [Range]

    this.canvas = h('canvas');
    this.scroller = h('div.diff-scroll', { tabIndex: 0 });
    this.mini = h('div.minimap', null, this.canvas);
    this.hbar = h('div.hscroll', { style: { display: 'none' } }, h('div'));
    this.el = h('div.diff-area', null, this.scroller, this.mini, this.hbar);

    this._onScroll = this._onScroll.bind(this);
    this.scroller.addEventListener('scroll', this._onScroll, { passive: true });
    this.scroller.addEventListener('mousedown', (e) => {
      const s = e.target.closest && e.target.closest('.side');
      if (s) this.scroller.dataset.sel = s.classList.contains('r') ? 'r' : 'l';
    });
    this.scroller.addEventListener('click', (e) => this._onClick(e));
    this.scroller.addEventListener('copy', (e) => this._onCopy(e));
    this.scroller.addEventListener('wheel', (e) => {
      if (this.hbar.style.display === 'none') return;
      if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
        this.hbar.scrollLeft += e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX;
        e.preventDefault();
      }
    }, { passive: false });
    this.hbar.addEventListener('scroll', () => this.scroller.style.setProperty('--hx', this.hbar.scrollLeft + 'px'), { passive: true });
    this._bindMini();
    this._ro = new ResizeObserver(() => { this._miniDirty = true; this._updateH(); this._sync(); this._drawMini(); });
    this._ro.observe(this.el);
  }

  destroy() {
    this._ro.disconnect();
    this._clearFindRanges();
  }

  // model: { L, R, res, layout, nowrap, hideUnchanged, precision, prep, lang, statesL, statesR, context }
  setModel(m) {
    const fresh = !this.m || this.m.res !== m.res;
    this.m = m;
    if (fresh) { this.expanded = new Set(); this.inlineCache.clear(); this._maxLen = -1; this.findState = null; }
    else if (this._precision !== m.precision || this._prep !== m.prep) this.inlineCache.clear();
    this._precision = m.precision;
    this._prep = m.prep;
  }

  // ------------------------------------------------------------ item list
  _build() {
    const { res, layout, hideUnchanged, context } = this.m;
    const { rows, blocks, li, ri } = res;
    const nb = blocks.length / 6;
    const unified = layout === 'unified';
    const items = [];
    this.folds = [];
    this.blockItem = new Int32Array(nb + 1);   // first item of each block
    this.blockEnd = new Int32Array(nb);        // one past its last item
    let r = 0, b = 0;
    while (r < rows) {
      if (b < nb && blocks[b * 6] === r) {
        const end = blocks[b * 6 + 1];
        this.blockItem[b] = items.length;
        if (unified) {
          for (let i = r; i < end; i++) if (li[i] !== -1) items.push(i * 2);
          for (let i = r; i < end; i++) if (ri[i] !== -1) items.push(i * 2 + 1);
        } else {
          for (let i = r; i < end; i++) items.push(i);
        }
        this.blockEnd[b] = items.length;
        r = end;
        b++;
        continue;
      }
      const e = b < nb ? blocks[b * 6] : rows;
      if (hideUnchanged) {
        const head = r === 0 ? 0 : context, tail = e === rows ? 0 : context;
        if (e - r >= head + tail + 4 && !this.expanded.has(r)) {
          for (let i = r; i < r + head; i++) items.push(unified ? i * 2 : i);
          this.folds.push(r + head, e - tail, r);
          items.push(-(this.folds.length / 3));
          for (let i = e - tail; i < e; i++) items.push(unified ? i * 2 : i);
          r = e;
          continue;
        }
      }
      for (let i = r; i < e; i++) items.push(unified ? i * 2 : i);
      r = e;
    }
    this.blockItem[nb] = items.length;
    this.items = Int32Array.from(items);
    this.unified = unified;   // how `items` is encoded; stays valid until the next build
  }

  _rowOf(k) { const v = this.items[k]; return v < 0 ? -1 : (this.unified ? v >> 1 : v); }
  _isChg(k) {
    if (k < 0 || k >= this.items.length) return false;
    const r = this._rowOf(k);
    if (r < 0) return false;
    const t = this.m.res.type[r];
    return t !== DiffEngine.ROW_EQUAL && t !== DiffEngine.ROW_IGNORED;
  }

  // -------------------------------------------------------------- render
  render(o) {
    o = o || {};
    const anchor = o.keep ? this.captureAnchor() : null;
    this._clearFindRanges();
    this._build();
    const m = this.m;
    this.scroller.classList.toggle('nowrap', !!m.nowrap);
    const digits = String(Math.max(m.L.length, m.R.length, 1)).length;
    this.scroller.style.setProperty('--numw', Math.ceil(Math.max(2, digits) * Metrics.chW + 22) + 'px');
    this.scroller.textContent = '';
    this.live.clear();
    this.chunkEls = [];

    const n = this.items.length;
    if (n === 0) {
      this.scroller.append(h('div.empty-diff', null, icon('file'), h('div.big', null, 'Nothing to compare'), h('div', null, 'Both sides are empty.')));
    }
    const lh = Metrics.lh;
    const frag = document.createDocumentFragment();
    for (let c = 0; c * CHUNK < n; c++) {
      const from = c * CHUNK, to = Math.min(n, from + CHUNK);
      let est = 0;
      for (let k = from; k < to; k++) {
        if (this.items[k] < 0) { est += 36; continue; }
        est += lh;
        if (this._isChg(k)) { if (!this._isChg(k - 1)) est += 8; if (!this._isChg(k + 1)) est += 8; }
      }
      const el = h('div.chunk');
      el.style.height = est + 'px';
      this.chunkEls.push(el);
      frag.append(el);
    }
    this.scroller.append(frag);
    this._miniDirty = true;
    if (anchor) this.restoreAnchor(anchor); else this.scroller.scrollTop = 0;
    this._updateH();
    this._sync();
    this._drawMini();
    if (this.findState) this._refind();
  }

  _renderChunk(c) {
    const el = this.chunkEls[c];
    const from = c * CHUNK, to = Math.min(this.items.length, from + CHUNK);
    const unified = this.unified;
    const frag = document.createDocumentFragment();
    for (let k = from; k < to; k++) {
      const v = this.items[k];
      if (v < 0) { frag.append(this._foldEl(k, -v - 1)); continue; }
      frag.append(unified ? this._unifiedRow(k, v >> 1, v & 1) : this._splitRow(k, v));
    }
    el.style.height = '';
    el.append(frag);
    this.live.add(c);
    this._miniMoved = true;   // real row heights replace estimates: the marks may have shifted
    if (this.findState) this._applyFind(c);
  }

  _releaseChunk(c) {
    const el = this.chunkEls[c];
    // a chunk in which a selection starts or ends stays: copying needs both ends
    const sel = getSelection();
    if (!sel.isCollapsed && (el.contains(sel.anchorNode) || el.contains(sel.focusNode))) return;
    el.style.height = el.offsetHeight + 'px';
    el.textContent = '';
    this.live.delete(c);
    const rs = this.findRanges.get(c);
    if (rs) { for (const r of rs) this._hlAll.delete(r); this.findRanges.delete(c); }
  }

  _foldEl(k, f) {
    const count = this.folds[f * 3 + 1] - this.folds[f * 3];
    const el = h('div.fold', { title: 'Show hidden lines' }, icon('fold'), plural(count, 'unchanged line'));
    el.dataset.i = k;
    el.dataset.fold = f;
    return el;
  }

  _rowClass(k, base) {
    let cls = base;
    if (this._isChg(k)) {
      cls += ' chg';
      if (!this._isChg(k - 1)) cls += ' bf';
      if (!this._isChg(k + 1)) cls += ' bl';
      if (this.sel !== -1 && k >= this.blockItem[this.sel] && k < this.blockEnd[this.sel]) cls += ' sel';
    }
    return cls;
  }

  _inline(r) {
    let d = this.inlineCache.get(r);
    if (!d) {
      d = rowInlineOf(this.m, r);
      this.inlineCache.set(r, d);
    }
    return d;
  }

  _tokens(right, idx, text) {
    const m = this.m;
    if (!m.lang || text.length > 3000) return null;
    const st = right ? m.statesR : m.statesL;
    return Highlighter.tokens(m.lang, text, st ? st[idx] : 0).tok;
  }

  // One side of a row: line number + code.
  _sideEl(r, right) {
    const { L, R, res, nowrap } = this.m;
    const E = DiffEngine;
    const t = res.type[r];
    const idx = right ? res.ri[r] : res.li[r];
    const el = document.createElement('div');
    const num = document.createElement('div');
    num.className = 'num';
    const code = document.createElement('div');
    code.className = 'code';
    let cls = right ? 'side r' : 'side l';
    if (idx === -1) {
      el.className = cls + ' fill';
      el.append(num, code);
      return el;
    }
    const dec = sideDecor(res, r, right, (x) => this._inline(x));
    const ranges = dec.ranges;
    el.className = cls + dec.cls;
    num.dataset.n = idx + 1;
    const text = right ? R[idx] : L[idx];
    fillCode(code, text, ranges, this._tokens(right, idx, text), nowrap);
    el.append(num, code);
    return el;
  }

  _splitRow(k, r) {
    const row = document.createElement('div');
    row.className = this._rowClass(k, 'row');
    row.dataset.i = k;
    row.append(this._sideEl(r, false), this._sideEl(r, true));
    return row;
  }

  _unifiedRow(k, r, part) {
    const { L, R, res, nowrap } = this.m;
    const E = DiffEngine;
    const t = res.type[r];
    const row = document.createElement('div');
    row.className = this._rowClass(k, 'row u');
    row.dataset.i = k;
    const side = document.createElement('div');
    const n1 = document.createElement('div'), n2 = document.createElement('div'), code = document.createElement('div');
    n1.className = 'num';
    n2.className = 'num';
    code.className = 'code';
    let cls = 'side', text, ranges = null, right = part === 1;
    if (t === E.ROW_EQUAL || t === E.ROW_IGNORED) {
      right = res.li[r] === -1;
      if (res.li[r] !== -1) n1.dataset.n = res.li[r] + 1;
      if (res.ri[r] !== -1) n2.dataset.n = res.ri[r] + 1;
    } else {
      if (right) n2.dataset.n = res.ri[r] + 1; else n1.dataset.n = res.li[r] + 1;
      const dec = sideDecor(res, r, right, (x) => this._inline(x));
      cls += dec.cls;
      ranges = dec.ranges;
    }
    const idx = right ? res.ri[r] : res.li[r];
    text = right ? R[idx] : L[idx];
    side.className = cls + (right ? ' r' : ' l');
    fillCode(code, text, ranges, this._tokens(right, idx, text), nowrap);
    side.append(n1, n2, code);
    row.append(side);
    return row;
  }

  // Renders what is near the viewport, frees what is far away.
  _sync() {
    const n = this.chunkEls.length;
    if (!n) return;
    const st = this.scroller.scrollTop, vh = this.scroller.clientHeight;
    const top = st - SYNC_MARGIN, bottom = st + vh + SYNC_MARGIN;
    let lo = 0, hi = n - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      const el = this.chunkEls[mid];
      if (el.offsetTop + el.offsetHeight <= top) lo = mid + 1; else hi = mid;
    }
    for (let c = lo; c < n; c++) {
      const el = this.chunkEls[c];
      if (el.offsetTop >= bottom) break;
      if (!this.live.has(c)) this._renderChunk(c);
    }
    if (this.live.size > 12) {
      for (const c of Array.from(this.live)) {
        const el = this.chunkEls[c];
        const t = el.offsetTop;
        if (t + el.offsetHeight < st - RELEASE_MARGIN || t > st + vh + RELEASE_MARGIN) this._releaseChunk(c);
      }
    }
  }

  _onScroll() {
    if (this._raf) return;
    this._raf = requestAnimationFrame(() => {
      this._raf = 0;
      this._sync();
      this._drawMini();
    });
  }

  // ---------------------------------------------------------- interaction
  _onClick(e) {
    const fold = e.target.closest('.fold');
    if (fold) {
      const f = +fold.dataset.fold;
      const anchorRow = this.folds[f * 3];
      this.expanded.add(this.folds[f * 3 + 2]);
      const before = fold.getBoundingClientRect().top;
      this.render({});
      const k = this._itemOfRow(anchorRow, 0);
      if (k >= 0) this._scrollItemTo(k, before - this.scroller.getBoundingClientRect().top);
      return;
    }
    if (!getSelection().isCollapsed) return;
    const row = e.target.closest('.row');
    if (!row) return;
    const k = +row.dataset.i;
    const b = this._isChg(k) ? this.blockOfRow(this._rowOf(k)) : -1;
    if (this.o.onSelect) this.o.onSelect(b);
  }

  blockOfRow(r) {
    const blocks = this.m.res.blocks;
    let lo = 0, hi = blocks.length / 6 - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (r < blocks[mid * 6]) hi = mid - 1;
      else if (r >= blocks[mid * 6 + 1]) lo = mid + 1;
      else return mid;
    }
    return -1;
  }

  setSelected(b) {
    if (this.sel === b) return;
    this.sel = b;
    for (const el of this.scroller.querySelectorAll('.row.sel')) el.classList.remove('sel');
    if (b === -1) return;
    for (let k = this.blockItem[b]; k < this.blockEnd[b]; k++) {
      const el = this._rowEl(k);
      if (el) el.classList.add('sel');
    }
  }

  _rowEl(k) {
    const c = Math.floor(k / CHUNK);
    if (!this.live.has(c)) return null;
    return this.chunkEls[c].children[k - c * CHUNK] || null;
  }

  // Item index showing `row` (side 0 = left/equal part, 1 = right part), -1 when folded away.
  _itemOfRow(row, side) {
    const items = this.items;
    const unified = this.unified;
    const b = this.blockOfRow(row);
    if (b !== -1) {
      if (!unified) return this.blockItem[b] + (row - this.m.res.blocks[b * 6]);
      const want = row * 2 + (side ? 1 : 0);
      for (let k = this.blockItem[b]; k < this.blockEnd[b]; k++) if (items[k] === want) return k;
      for (let k = this.blockItem[b]; k < this.blockEnd[b]; k++) if ((items[k] >> 1) === row) return k;
      return -1;
    }
    let lo = 0, hi = items.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const v = items[mid];
      const r = v < 0 ? this.folds[(-v - 1) * 3] : (unified ? v >> 1 : v);
      if (v < 0 && row >= r && row < this.folds[(-v - 1) * 3 + 1]) return -1;   // inside a fold
      if (r < row) lo = mid + 1; else if (r > row) hi = mid - 1; else return mid;
    }
    return -1;
  }

  _ensureItem(k) {
    const c = Math.floor(k / CHUNK);
    for (let x = Math.max(0, c - 1); x <= Math.min(this.chunkEls.length - 1, c + 1); x++) if (!this.live.has(x)) this._renderChunk(x);
    return this._rowEl(k);
  }

  // Scrolls so that item k sits `offset` px below the top of the viewport.
  _scrollItemTo(k, offset) {
    const el = this._ensureItem(k);
    if (!el) return;
    const delta = el.getBoundingClientRect().top - this.scroller.getBoundingClientRect().top - offset;
    this.scroller.scrollTop += delta;
    this._sync();
    // heights may have settled after rendering neighbours: correct once more
    const el2 = this._rowEl(k);
    if (el2) this.scroller.scrollTop += el2.getBoundingClientRect().top - this.scroller.getBoundingClientRect().top - offset;
    this._drawMini();
  }

  revealItem(k, force) {
    const el = this._ensureItem(k);
    if (!el) return;
    const sr = this.scroller.getBoundingClientRect(), r = el.getBoundingClientRect();
    if (force || r.top < sr.top + 40 || r.bottom > sr.bottom - 150) this._scrollItemTo(k, Math.round(sr.height * 0.28));
  }

  gotoBlock(b) {
    if (b < 0 || b >= this.blockItem.length - 1) return;
    this.revealItem(this.blockItem[b], false);
  }

  captureAnchor() {
    if (!this.m || !this.items.length) return null;
    const sr = this.scroller.getBoundingClientRect();
    for (const c of Array.from(this.live).sort((a, b) => a - b)) {
      const ch = this.chunkEls[c];
      if (ch.getBoundingClientRect().bottom < sr.top) continue;
      for (const el of ch.children) {
        const r = el.getBoundingClientRect();
        if (r.bottom > sr.top + 4) {
          const k = +el.dataset.i;
          const v = this.items[k];
          const row = v < 0 ? this.folds[(-v - 1) * 3] : this._rowOf(k);
          return { row, offset: r.top - sr.top, atTop: this.scroller.scrollTop < 2 };
        }
      }
    }
    return null;
  }

  restoreAnchor(a) {
    if (!a || a.atTop || !this.items.length) { this.scroller.scrollTop = 0; return; }
    let k = this._itemOfRow(a.row, 0);
    if (k < 0) {
      // the row is folded now: use the fold that swallowed it
      for (let f = 0; f < this.folds.length / 3; f++) {
        if (a.row >= this.folds[f * 3] && a.row < this.folds[f * 3 + 1]) { k = this.items.indexOf(-(f + 1)); break; }
      }
    }
    if (k >= 0) this._scrollItemTo(k, a.offset);
  }

  // Exact text for multi-row selections (the DOM also holds fillers, folds
  // and unrendered chunks, none of which belong in the clipboard).
  _onCopy(e) {
    const sel = getSelection();
    if (sel.isCollapsed || !sel.rangeCount) return;
    const range = sel.getRangeAt(0);
    const rowOf = (node) => (node.nodeType === 1 ? node : node.parentElement).closest('[data-i]');
    const a = rowOf(range.startContainer), b = rowOf(range.endContainer);
    if (!a || !b || a === b || !this.scroller.contains(a) || !this.scroller.contains(b)) return;
    const k0 = +a.dataset.i, k1 = +b.dataset.i;
    const { L, R, res } = this.m;
    const unified = this.unified;
    const right = !unified && this.scroller.dataset.sel === 'r';
    const offsetIn = (rowEl, node, off) => {
      const code = rowEl.querySelector(unified ? '.code' : (right ? '.side.r .code' : '.side.l .code'));
      if (!code) return -1;
      if (code.contains(node)) {
        const r2 = document.createRange();
        r2.selectNodeContents(code);
        r2.setEnd(node, off);
        return r2.toString().length;
      }
      return code.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_PRECEDING ? 0 : 1e9;
    };
    const out = [];
    const lineOf = (row, useRight) => { const i = useRight ? res.ri[row] : res.li[row]; return i === -1 ? null : (useRight ? R[i] : L[i]); };
    for (let k = k0; k <= k1; k++) {
      const v = this.items[k];
      if (v < 0) {
        const f = -v - 1;
        for (let r = this.folds[f * 3]; r < this.folds[f * 3 + 1]; r++) {
          const t = lineOf(r, unified ? res.li[r] === -1 : right);
          if (t !== null) out.push(t);
        }
        continue;
      }
      const row = unified ? v >> 1 : v;
      const useRight = unified ? ((v & 1) === 1 || res.li[row] === -1) : right;
      let t = lineOf(row, useRight);
      if (t === null) continue;
      if (k === k1) { const o = offsetIn(b, range.endContainer, range.endOffset); if (o >= 0) t = t.slice(0, o); }
      if (k === k0) { const o = offsetIn(a, range.startContainer, range.startOffset); if (o > 0) t = t.slice(o); }
      out.push(t);
    }
    e.clipboardData.setData('text/plain', out.join('\n'));
    e.preventDefault();
  }

  // ------------------------------------------------------ horizontal scroll
  _updateH() {
    const m = this.m;
    if (!m || !m.nowrap) { this.hbar.style.display = 'none'; this.scroller.style.setProperty('--hx', '0px'); return; }
    if (this._maxLen < 0) {
      let mx = 0;
      const tab = Prefs.data.tabSize;
      const scan = (lines) => {
        for (let i = 0; i < lines.length; i++) {
          let len = lines[i].length;
          if (len > mx / 2 && lines[i].indexOf('\t') !== -1) len += (lines[i].split('\t').length - 1) * (tab - 1);
          if (len > mx) mx = len;
        }
      };
      scan(m.L);
      scan(m.R);
      this._maxLen = mx;
    }
    const code = this.scroller.querySelector('.code');
    const avail = code ? code.clientWidth - 22 : this.scroller.clientWidth / (m.layout === 'unified' ? 1 : 2) - 80;
    const maxScroll = Math.max(0, Math.ceil(this._maxLen * Metrics.chW * 1.01 - avail + 24));
    this.hbar.style.display = maxScroll > 0 ? '' : 'none';
    this.hbar.firstChild.style.width = (this.hbar.clientWidth + maxScroll) + 'px';
    if (this.hbar.scrollLeft > maxScroll) this.hbar.scrollLeft = maxScroll;
    this.scroller.style.setProperty('--hx', (maxScroll > 0 ? this.hbar.scrollLeft : 0) + 'px');
  }

  // --------------------------------------------------------------- minimap
  _bindMini() {
    let dragOffset = null;
    const toScroll = (y, offset) => {
      const H = this.mini.clientHeight, sh = this.scroller.scrollHeight, vh = this.scroller.clientHeight;
      const thumbH = Math.max(24, (vh / sh) * H);
      const maxTop = H - thumbH;
      const t = clamp(y - offset, 0, maxTop);
      this.scroller.scrollTop = maxTop > 0 ? (t / maxTop) * (sh - vh) : 0;
    };
    this.mini.addEventListener('pointerdown', (e) => {
      if (this.scroller.scrollHeight <= this.scroller.clientHeight) return;
      const y = e.clientY - this.mini.getBoundingClientRect().top;
      const g = this._thumb();
      dragOffset = y >= g.top && y <= g.top + g.height ? y - g.top : g.height / 2;
      this.mini.setPointerCapture(e.pointerId);
      toScroll(y, dragOffset);
      e.preventDefault();
    });
    this.mini.addEventListener('pointermove', (e) => {
      if (dragOffset === null) return;
      toScroll(e.clientY - this.mini.getBoundingClientRect().top, dragOffset);
    });
    const end = () => { dragOffset = null; };
    this.mini.addEventListener('pointerup', end);
    this.mini.addEventListener('pointercancel', end);
    this.mini.addEventListener('wheel', (e) => { this.scroller.scrollTop += e.deltaY; }, { passive: true });
  }

  _thumb() {
    const H = this.mini.clientHeight, sh = this.scroller.scrollHeight, vh = this.scroller.clientHeight;
    if (sh <= vh) return { top: 0, height: 0 };
    const height = Math.max(24, (vh / sh) * H);
    return { top: (this.scroller.scrollTop / (sh - vh)) * (H - height), height };
  }

  _drawMini() {
    const W = 16, H = this.mini.clientHeight;
    if (!H || !this.m) return;
    const dpr = window.devicePixelRatio || 1;
    const cv = this.canvas;
    if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); this._miniDirty = true; }
    const sh = this.scroller.scrollHeight;
    if (this._miniMoved) { this._miniMoved = false; if (sh !== this._miniHeight) this._miniDirty = true; }
    if (this._miniDirty || !this._marks) {
      // marks layer: left half = removals, right half = additions. Blocks are
      // collected per pixel row first, so a hundred thousand of them cost a
      // few thousand rectangles.
      this._miniDirty = false;
      this._miniHeight = sh;
      const mk = this._marks || (this._marks = document.createElement('canvas'));
      mk.width = cv.width;
      mk.height = cv.height;
      const g = mk.getContext('2d');
      g.clearRect(0, 0, mk.width, mk.height);
      const n = this.chunkEls.length;
      const nb = this.m.res.blocks.length / 6;
      if (sh > 0 && n > 0 && nb > 0) {
        const tops = new Float64Array(n + 1);
        for (let c = 0; c < n; c++) tops[c] = this.chunkEls[c].offsetTop;
        tops[n] = this.chunkEls[n - 1].offsetTop + this.chunkEls[n - 1].offsetHeight;
        const total = this.items.length;
        const pos = (k) => {
          const c = Math.min(n - 1, Math.floor(k / CHUNK));
          const cnt = Math.min(total, (c + 1) * CHUNK) - c * CHUNK;
          return tops[c] + ((k - c * CHUNK) / cnt) * (tops[c + 1] - tops[c]);
        };
        const blocks = this.m.res.blocks;
        const hp = mk.height, scale = hp / sh, minH = Math.max(2, Math.round(2 * dpr));
        const rows = new Uint8Array(hp);   // bit 0: something removed here, bit 1: something added
        for (let b = 0; b < nb; b++) {
          const bits = (blocks[b * 6 + 3] > blocks[b * 6 + 2] ? 1 : 0) | (blocks[b * 6 + 5] > blocks[b * 6 + 4] ? 2 : 0);
          const y0 = Math.min(hp - 1, Math.floor(pos(this.blockItem[b]) * scale));
          const y1 = Math.min(hp, Math.max(y0 + minH, Math.ceil(pos(this.blockEnd[b]) * scale)));
          for (let y = y0; y < y1; y++) rows[y] |= bits;
        }
        const css = getComputedStyle(document.documentElement);
        const colors = [css.getPropertyValue('--c-del-hl').trim(), css.getPropertyValue('--c-add-hl').trim()];
        for (let bit = 0; bit < 2; bit++) {
          g.fillStyle = colors[bit];
          const x = (bit ? 8.5 : 2) * dpr, w = 5.5 * dpr;
          for (let y = 0; y < hp;) {
            if (!(rows[y] & (1 << bit))) { y++; continue; }
            let e = y + 1;
            while (e < hp && (rows[e] & (1 << bit))) e++;
            g.fillRect(x, y, w, e - y);
            y = e;
          }
        }
      }
    }
    const g = cv.getContext('2d');
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, cv.width, cv.height);
    g.drawImage(this._marks, 0, 0);
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const t = this._thumb();
    if (t.height) {
      g.fillStyle = Prefs.dark ? 'rgba(255,255,255,.22)' : 'rgba(26,33,30,.22)';
      const x = 1, w = W - 2, r = 4, y = t.top, hh = t.height;
      g.beginPath();
      g.moveTo(x + r, y);
      g.arcTo(x + w, y, x + w, y + hh, r);
      g.arcTo(x + w, y + hh, x, y + hh, r);
      g.arcTo(x, y + hh, x, y, r);
      g.arcTo(x, y, x + w, y, r);
      g.fill();
    }
  }

  // ------------------------------------------------------------------ find
  // Returns the number of matches.
  setFind(query, matchCase) {
    this._clearFindRanges();
    this.findState = null;
    if (!query || !this.m) return 0;
    const { L, R, res } = this.m;
    const q = matchCase ? query : query.toLowerCase();
    const rows = [], sides = [], starts = [], ends = [];
    const unified = this.m.layout === 'unified';
    const E = DiffEngine;
    let anyCase = null;
    const scan = (text, row, side) => {
      const t = matchCase ? text : text.toLowerCase();
      if (t.length !== text.length) {
        // lower-casing changed the length (a few letters do that): positions must come from the text itself
        anyCase = anyCase || new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
        anyCase.lastIndex = 0;
        for (let mt; (mt = anyCase.exec(text)) !== null && rows.length < 50000;) {
          if (!mt[0].length) { anyCase.lastIndex++; continue; }
          rows.push(row); sides.push(side); starts.push(mt.index); ends.push(mt.index + mt[0].length);
        }
        return;
      }
      let p = t.indexOf(q);
      while (p !== -1 && rows.length < 50000) {
        rows.push(row); sides.push(side); starts.push(p); ends.push(p + q.length);
        p = t.indexOf(q, p + q.length);
      }
    };
    for (let r = 0; r < res.rows && rows.length < 50000; r++) {
      if (res.li[r] !== -1) scan(L[res.li[r]], r, 0);
      // the unified layout shows an unchanged line once
      const once = unified && res.li[r] !== -1 && (res.type[r] === E.ROW_EQUAL || res.type[r] === E.ROW_IGNORED);
      if (res.ri[r] !== -1 && !once) scan(R[res.ri[r]], r, 1);
    }
    this.findState = { query, matchCase, rows, sides, starts, ends, cur: -1 };
    this._refind();
    return rows.length;
  }

  _refind() {
    this._clearFindRanges();
    if (!this.findState || !window.Highlight || !CSS.highlights) return;
    this._hlAll = new Highlight();
    this._hlCur = new Highlight();
    CSS.highlights.set('find', this._hlAll);
    CSS.highlights.set('find-cur', this._hlCur);
    // index matches by row for quick lookup while rendering
    const byRow = new Map();
    const f = this.findState;
    for (let i = 0; i < f.rows.length; i++) {
      let a = byRow.get(f.rows[i]);
      if (!a) byRow.set(f.rows[i], a = []);
      a.push(i);
    }
    f.byRow = byRow;
    for (const c of this.live) this._applyFind(c);
    this._markCurrent();
  }

  _codeEl(rowEl, side) {
    if (this.unified) {
      const s = rowEl.querySelector('.side');
      if (!s || s.classList.contains(side ? 'l' : 'r')) return null;
      return s.querySelector('.code');
    }
    return rowEl.querySelector(side ? '.side.r .code' : '.side.l .code');
  }

  _rangeIn(code, start, end) {
    const w = document.createTreeWalker(code, NodeFilter.SHOW_TEXT);
    const r = document.createRange();
    let pos = 0, node, started = false;
    while ((node = w.nextNode())) {
      const len = node.data.length;
      if (!started && start < pos + len) { r.setStart(node, start - pos); started = true; }
      if (started && end <= pos + len) { r.setEnd(node, end - pos); return r; }
      pos += len;
    }
    return null;
  }

  _applyFind(c) {
    const f = this.findState;
    if (!f || !f.byRow || !this._hlAll) return;
    const list = [];
    for (const el of this.chunkEls[c].children) {
      const k = +el.dataset.i;
      const row = this._rowOf(k);
      if (row < 0) continue;
      const ms = f.byRow.get(row);
      if (!ms) continue;
      for (const i of ms) {
        const code = this._codeEl(el, f.sides[i]);
        if (!code) continue;
        const r = this._rangeIn(code, f.starts[i], f.ends[i]);
        if (r) { this._hlAll.add(r); list.push(r); }
      }
    }
    if (list.length) this.findRanges.set(c, list);
    this._markCurrent(false);   // the current match may be in the chunk that was just drawn again
  }

  _clearFindRanges() {
    this.findRanges.clear();
    if (window.CSS && CSS.highlights) { CSS.highlights.delete('find'); CSS.highlights.delete('find-cur'); }
    this._hlAll = this._hlCur = null;
  }

  // reveal: with line wrap off, also scroll sideways until the match can be seen
  _markCurrent(reveal) {
    const f = this.findState;
    if (!f || f.cur < 0 || !this._hlCur) return;
    this._hlCur.clear();
    const k = this._itemOfRow(f.rows[f.cur], f.sides[f.cur]);
    const el = k >= 0 ? this._rowEl(k) : null;
    const code = el ? this._codeEl(el, f.sides[f.cur]) : null;
    const r = code ? this._rangeIn(code, f.starts[f.cur], f.ends[f.cur]) : null;
    if (!r) return;
    this._hlCur.add(r);
    if (reveal && this.hbar.style.display !== 'none') {
      const rr = r.getBoundingClientRect(), cr = code.getBoundingClientRect();
      const hx = this.hbar.scrollLeft, x = rr.left - cr.left + hx;   // where the match starts in the unscrolled line
      if (x < hx + 20 || x + rr.width > hx + cr.width - 20) this.hbar.scrollLeft = Math.max(0, x - Math.round(cr.width / 3));
    }
  }

  // Moves to the next / previous match. Returns its 0-based index or -1.
  findStep(dir) {
    const f = this.findState;
    if (!f || !f.rows.length) return -1;
    if (f.cur === -1) {
      // start from the first match at or below the top of the viewport
      const a = this.captureAnchor();
      const from = a ? a.row : 0;
      f.cur = dir > 0 ? f.rows.findIndex((r) => r >= from) : -1;
      if (f.cur === -1) f.cur = dir > 0 ? 0 : f.rows.length - 1;
    } else {
      f.cur = (f.cur + dir + f.rows.length) % f.rows.length;
    }
    let k = this._itemOfRow(f.rows[f.cur], f.sides[f.cur]);
    if (k < 0) {
      // the match sits in a collapsed region: open it
      for (let x = 0; x < this.folds.length / 3; x++) {
        if (f.rows[f.cur] >= this.folds[x * 3] && f.rows[f.cur] < this.folds[x * 3 + 1]) { this.expanded.add(this.folds[x * 3 + 2]); break; }
      }
      const keep = this.findState;
      this.render({ keep: true });
      this.findState = keep;
      this._refind();
      k = this._itemOfRow(f.rows[f.cur], f.sides[f.cur]);
    }
    if (k >= 0) this.revealItem(k, false);
    this._markCurrent(true);
    return f.cur;
  }
}

// ------------------------------------------------------------ static export
// Builds a complete, non-virtual rendering of a diff for PDF / print / HTML.
const EXPORT_PALETTES = {
  classic: { delBg: '#feebe7', delHl: '#fdbdaf', delTx: '#5c271f', addBg: '#e0f8f3', addHl: '#a1e4d6', addTx: '#0d3d38', delLabel: '#d13415', addLabel: '#008573' },
  accessible: { delBg: '#fff1dc', delHl: '#ffc182', delTx: '#582d1d', addBg: '#e6f4fe', addHl: '#9ecbf3', addTx: '#113264', delLabel: '#cc4e00', addLabel: '#0d74ce' },
};

function exportCss(palette) {
  const p = EXPORT_PALETTES[palette] || EXPORT_PALETTES.classic;
  return `
.xp{font:13px/1.4 "Segoe UI",system-ui,sans-serif;color:#1a211e;background:#fff;-webkit-print-color-adjust:exact;print-color-adjust:exact}
.xp-head{display:flex;justify-content:space-between;align-items:baseline;gap:16px;border-bottom:1px solid #dfe2e0;padding:0 0 8px;margin:0 0 10px}
.xp-title{font-size:16px;font-weight:600}
.xp-meta{color:#5f6563;font-size:12px;text-align:right}
.xp-cols{display:grid;grid-template-columns:1fr 1fr;gap:0 18px;margin:0 0 6px;font-size:12px;color:#5f6563}
.xp-cols b.d{color:${p.delLabel};font-weight:600}.xp-cols b.a{color:${p.addLabel};font-weight:600}
.xp-cols span{overflow-wrap:anywhere}
.xp-t{width:100%;border-collapse:collapse;table-layout:fixed;font-variant-ligatures:none;font:11px/1.5 "Cascadia Mono",Consolas,"Courier New",monospace;tab-size:4}
.xp-t td{vertical-align:top;padding:0}
.xp-t tr{break-inside:avoid}
.xp-t td.n{width:38px;text-align:right;padding-right:7px;color:#b8bcba;user-select:none;white-space:nowrap}
.xp-t td.c{white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-word;padding:0 6px 0 10px}
.xp-t td.g{width:14px}
.xp-t td.del{background:${p.delBg};color:${p.delTx}}.xp-t td.add{background:${p.addBg};color:${p.addTx}}
.xp-t td.del.full{background:${p.delHl}}.xp-t td.add.full{background:${p.addHl}}
.xp-t td.del .hl{background:${p.delHl};border-radius:2px}.xp-t td.add .hl{background:${p.addHl};border-radius:2px}
.xp-t td.eol::after{content:'↵';margin-left:2px;padding:0 2px;border-radius:2px}.xp-t td.del.eol::after{background:${p.delHl}}.xp-t td.add.eol::after{background:${p.addHl}}
.xp-t td.fill{background-image:linear-gradient(135deg,transparent calc(25% - .6px),#e3e6e5 calc(25% - .6px),#e3e6e5 calc(25% + .6px),transparent calc(25% + .6px),transparent calc(75% - .6px),#e3e6e5 calc(75% - .6px),#e3e6e5 calc(75% + .6px),transparent calc(75% + .6px));background-size:8.25px 8.25px}
.xp-t td.fold{text-align:center;color:#868e8b;font:11px "Segoe UI",system-ui,sans-serif;padding:5px 0;background:#f4f6f5}
.xp-none{padding:30px;text-align:center;color:#5f6563}
.xp .tk-c{color:#868e8b;font-style:italic}.xp .tk-s{color:#2a7e3b}.xp .tk-k{color:#8145b5}.xp .tk-n{color:#cc4e00}.xp .tk-t{color:#0d74ce}
.xp .tk-f{color:#00749e}.xp .tk-v{color:#ab6400}.xp .tk-m{color:#ab4aba}.xp .tk-g{color:#ca244d}.xp .tk-a{color:#ab6400}`;
}

// Changed character ranges of both sides of row r: read from the result when
// it carries them (whole-text LCS), otherwise from an inline diff of the pair.
function rowInlineOf(m, r) {
  const res = m.res;
  if (res.inl) return DiffEngine.rowInline(res, r);
  return DiffEngine.inlineDiff(m.L[res.li[r]], m.R[res.ri[r]], m.precision, m.prep && m.prep.any ? m.prep : null);
}

// How one side of row r is drawn: extra classes (with a leading space) and the
// ranges to highlight. `inlineOf(r)` supplies the row's ranges on demand.
const NO_DECOR = { cls: '', ranges: null };
function sideDecor(res, r, right, inlineOf) {
  const E = DiffEngine, t = res.type[r];
  if (t === E.ROW_EQUAL || t === E.ROW_IGNORED) return NO_DECOR;
  const base = right ? ' add' : ' del';
  if (res.inl) {
    // every line knows what changed in it, whether or not it has a partner
    const d = inlineOf(r), f = right ? d.rf : d.lf;
    if (f & 1) return { cls: base + ' full', ranges: null };
    return { cls: base + (f & 2 ? ' eol' : ''), ranges: right ? d.r : d.l };
  }
  if (t === E.ROW_CHANGED) { const d = inlineOf(r); return { cls: base, ranges: right ? d.r : d.l }; }
  return { cls: base + ' full', ranges: null };
}

// m: DiffView model; o: { title, leftName, rightName, onlyChanges }
function buildStaticDiff(m, o) {
  const E = DiffEngine;
  const { L, R, res } = m;
  const unified = m.layout === 'unified';
  const root = h('div.xp');
  root.append(h('div.xp-head', null,
    h('div.xp-title', null, o.title || 'Comparison'),
    h('div.xp-meta', null, new Date().toLocaleString())));
  root.append(h('div.xp-cols', null,
    h('span', null, h('b.d', null, '− ' + plural(res.removed, 'removal')), '  ·  ' + (o.leftName || 'Original') + '  ·  ' + plural(L.length, 'line')),
    h('span', null, h('b.a', null, '+ ' + plural(res.added, 'addition')), '  ·  ' + (o.rightName || 'Changed') + '  ·  ' + plural(R.length, 'line'))));
  if (res.blocks.length === 0 && o.onlyChanges) {
    root.append(h('div.xp-none', null, 'The two texts are identical.'));
    return root;
  }
  root.append(staticDiffTable(m, o));
  return root;
}

// The diff itself as a plain table (also used to show the two sides of a merge conflict).
// m.numL0 / m.numR0 offset the line numbers when L and R are excerpts of larger texts.
function staticDiffTable(m, o) {
  const E = DiffEngine;
  const { L, R, res } = m;
  const unified = m.layout === 'unified';
  const numL0 = m.numL0 || 0, numR0 = m.numR0 || 0;
  const inline = new Map();
  const getInline = (r) => {
    let d = inline.get(r);
    if (!d) { d = rowInlineOf(m, r); inline.set(r, d); }
    return d;
  };
  const tokens = (right, idx, text) => {
    if (!m.lang || text.length > 3000) return null;
    const st = right ? m.statesR : m.statesL;
    return Highlighter.tokens(m.lang, text, st ? st[idx] : 0).tok;
  };
  const cell = (r, right, forceKind) => {
    const t = res.type[r];
    const idx = right ? res.ri[r] : res.li[r];
    const n = h('td.n'), c = h('td.c');
    if (idx === -1) { c.className = 'c fill'; n.className = 'n fill'; return [n, c]; }
    const dec = sideDecor(res, r, right, getInline);
    const ranges = dec.ranges;
    if (dec.cls) c.className = 'c' + dec.cls;
    n.textContent = idx + 1 + (right ? numR0 : numL0);
    const text = right ? R[idx] : L[idx];
    fillCode(c, text, ranges, tokens(right, idx, text), false);
    return [n, c];
  };

  const table = h('table.xp-t');
  const body = h('tbody');
  table.append(body);
  const ctx = m.context;
  const blocks = res.blocks, nb = blocks.length / 6;
  const emitRow = (r) => {
    if (!unified) {
      const [n1, c1] = cell(r, false), [n2, c2] = cell(r, true);
      body.append(h('tr', null, n1, c1, h('td.g'), n2, c2));
    } else {
      const [n1, c1] = cell(r, res.li[r] === -1);
      const other = h('td.n');
      if (res.li[r] !== -1 && res.ri[r] !== -1) other.textContent = res.ri[r] + 1 + numR0;
      body.append(res.li[r] === -1 ? h('tr', null, other, n1, c1) : h('tr', null, n1, other, c1));
    }
  };
  const emitFold = (count) => {
    body.append(h('tr', null, h('td.fold', { colSpan: unified ? 3 : 5 }, '⋯  ' + plural(count, 'unchanged line') + '  ⋯')));
  };
  let r = 0, b = 0;
  while (r < res.rows) {
    if (b < nb && blocks[b * 6] === r) {
      const end = blocks[b * 6 + 1];
      if (!unified) for (let i = r; i < end; i++) emitRow(i);
      else {
        for (let i = r; i < end; i++) if (res.li[i] !== -1) { const [n, c] = cell(i, false); body.append(h('tr', null, n, h('td.n'), c)); }
        for (let i = r; i < end; i++) if (res.ri[i] !== -1) { const [n, c] = cell(i, true); body.append(h('tr', null, h('td.n'), n, c)); }
      }
      r = end;
      b++;
      continue;
    }
    const e = b < nb ? blocks[b * 6] : res.rows;
    if (o.onlyChanges) {
      const head = r === 0 ? 0 : ctx, tail = e === res.rows ? 0 : ctx;
      if (e - r >= head + tail + 4) {
        for (let i = r; i < r + head; i++) emitRow(i);
        emitFold(e - tail - (r + head));
        for (let i = e - tail; i < e; i++) emitRow(i);
        r = e;
        continue;
      }
    }
    for (let i = r; i < e; i++) emitRow(i);
    r = e;
  }
  return table;
}
