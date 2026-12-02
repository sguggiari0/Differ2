// Differ - CodePane: a plain <textarea> for editing, laid over a "backdrop"
// that draws the same text with line numbers, diff colours and syntax colours.
// The textarea keeps native editing (IME, undo, selection, clipboard) while
// the backdrop gives us everything a textarea cannot draw.
//
// Small documents render one element per line (so soft wrapping just works).
// Large documents switch to a windowed renderer with wrapping turned off.
'use strict';

const DECOR_CLASS = ['', ' d-del', ' d-add', ' d-del d-full', ' d-add d-full'];

class CodePane {
  // opts: { placeholder, onInput(text), onScroll(), onCaret() }
  constructor(opts) {
    this.opts = opts || {};
    this.lines = [''];
    this.lineEls = [];
    this.virtual = false;
    this.wrap = true;
    this.decor = null;
    this.dormant = false;   // large text: drawn by the backdrop only until the user clicks in
    this._text = null;
    this._chars = 0;
    this.win = [0, 0];
    this.ta = h('textarea', {
      spellcheck: false, autocomplete: 'off', autocapitalize: 'off',
      placeholder: this.opts.placeholder || '',
    });
    this.ta.setAttribute('autocorrect', 'off');
    this.back = h('div.cp-back');
    this.inner = h('div.cp-inner', null, this.back, this.ta);
    this.scroll = h('div.cp-scroll', null, this.inner);
    this.el = h('div.cp', null, this.scroll);

    this.ta.addEventListener('input', () => this._onInput());
    this.ta.addEventListener('keydown', (e) => this._onKey(e));
    this.ta.addEventListener('scroll', () => { if (this.ta.scrollTop || this.ta.scrollLeft) { this.ta.scrollTop = 0; this.ta.scrollLeft = 0; } });
    const caret = () => { if (this.opts.onCaret) this.opts.onCaret(); };
    this.ta.addEventListener('keyup', caret);
    this.ta.addEventListener('mouseup', caret);
    this.scroll.addEventListener('pointerdown', (e) => { if (this.dormant && e.button === 0) this._wake(e); }, true);
    this.scroll.addEventListener('scroll', () => {
      if (this.virtual) this._scheduleWindow();
      if (this.opts.onScroll) this.opts.onScroll();
    }, { passive: true });
    this._renderAll();
  }

  get text() { return this.dormant ? this._text : this.ta.value; }

  // Replaces the content. o.keepScroll: stay where the view is; o.keepCaret:
  // put the caret back on the line and column it was on (the text was changed
  // by the program around it, e.g. a change merged from the other side).
  setText(text, o) {
    o = o || {};
    let caret = null;
    if (o.keepCaret && !this.dormant && document.activeElement === this.ta) {
      const v = this.ta.value, at = this.ta.selectionStart;
      const lineStart = v.lastIndexOf('\n', at - 1) + 1;
      let line = 0;
      for (let p = v.indexOf('\n'); p !== -1 && p < at; p = v.indexOf('\n', p + 1)) line++;
      caret = { line, col: at - lineStart };
    }
    this.lines = text.split('\n');
    this.decor = null;
    // A textarea's layout cost grows with its content, so very large texts stay
    // "dormant": the backdrop draws them and the textarea is filled on first click.
    this.dormant = text.length > CodePane.DORMANT_CHARS;
    this._text = this.dormant ? text : null;
    this._chars = text.length;
    this.ta.style.display = this.dormant ? 'none' : '';
    this.ta.value = this.dormant ? '' : text;
    this._renderAll();
    if (!o.keepScroll) { this.scroll.scrollTop = 0; this.scroll.scrollLeft = 0; }
    if (caret && !this.dormant) {
      const line = Math.min(caret.line, this.lines.length - 1);
      let p = 0;
      for (let i = 0; i < line; i++) p += this.lines[i].length + 1;
      p += Math.min(caret.col, this.lines[line].length);
      this.ta.setSelectionRange(p, p);
    }
  }

  setWrap(on) {
    if (this.wrap === on) return;
    this.wrap = on;
    this._renderAll();
  }

  // decor: { cls: Uint8Array (per line: 0 none, 1 del, 2 add, 3 del full, 4 add full),
  //          inline(i) -> ranges|null, tokens(i) -> tokens|null, cur: [from, to] | null,
  //          state(i) -> what the syntax colours of line i depend on besides its text }
  setDecor(decor) {
    const first = !this.decor;
    this.decor = decor;
    if (first || this.virtual || this.lineEls.length !== this.lines.length) { this._renderAll(true); return; }
    // The comparison follows the typing: only the lines whose look has changed are drawn again.
    for (let i = 0; i < this.lines.length; i++) {
      const el = this.lineEls[i];
      if (el.look === this._look(i)) continue;
      const fresh = this._lineEl(i);
      el.replaceWith(fresh);
      this.lineEls[i] = fresh;
    }
  }

  // Everything the drawing of line i depends on apart from its text (a line whose text changes is drawn anew anyway).
  _look(i) {
    const d = this.decor;
    if (!d) return '';
    const c = d.cls ? d.cls[i] | 0 : 0;
    const ranges = d.inline && (c === 1 || c === 2) ? d.inline(i) : null;
    return c + (d.cur && i >= d.cur[0] && i < d.cur[1] ? 'c' : '') + '|' + (d.state ? d.state(i) : '') + '|' + (ranges ? Array.prototype.join.call(ranges, ',') : '');
  }

  focus() { if (!this.dormant) this.ta.focus({ preventScroll: true }); }

  // Attaches the editable layer of a dormant pane and puts the caret where the user clicked.
  _wake(e) {
    if (!this.dormant) return;
    const text = this._text;
    this.dormant = false;
    this._text = null;
    this.ta.style.display = '';
    this.ta.value = text;
    if (e) {
      const r = this.inner.getBoundingClientRect();
      const line = this.lineAtY(e.clientY - r.top);
      const gutter = parseFloat(this.inner.style.getPropertyValue('--gutter')) + 12;
      let p = clamp(Math.round((e.clientX - r.left - gutter) / Metrics.chW), 0, this.lines[line].length);
      for (let i = 0; i < line; i++) p += this.lines[i].length + 1;
      this.ta.setSelectionRange(p, p);
      e.preventDefault();
    }
    this.ta.focus({ preventScroll: true });
  }

  refreshMetrics() { this._renderAll(true); }

  // ---- geometry
  lineTop(i) {
    i = clamp(i, 0, this.lines.length - 1);
    if (this.virtual) return 8 + i * Metrics.lh;
    const el = this.lineEls[i];
    return el ? el.offsetTop : 8 + i * Metrics.lh;
  }
  lineAtY(y) {
    if (this.virtual) return clamp(Math.floor((y - 8) / Metrics.lh), 0, this.lines.length - 1);
    // binary search over rendered lines
    let lo = 0, hi = this.lineEls.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.lineEls[mid].offsetTop <= y) lo = mid; else hi = mid - 1;
    }
    return lo;
  }
  scrollToLine(i, center) {
    const top = this.lineTop(i);
    this.scroll.scrollTop = center ? Math.max(0, top - this.scroll.clientHeight / 2 + Metrics.lh) : top - 8;
  }
  caretLine() {
    if (this.dormant) return 0;
    const v = this.ta.value, end = this.ta.selectionStart;
    let n = 0, p = -1;
    while ((p = v.indexOf('\n', p + 1)) !== -1 && p < end) n++;
    return n;
  }
  // ---- internals
  _onKey(e) {
    if (e.key === 'Tab' && !e.ctrlKey && !e.altKey && !e.metaKey) {
      // keep Tab inside the editor
      e.preventDefault();
      if (!e.shiftKey) document.execCommand('insertText', false, '\t');
    }
  }

  _onInput() {
    const value = this.ta.value;
    this._chars = value.length;
    const next = value.split('\n');
    const prev = this.lines;
    this.lines = next;
    const wasVirtual = this.virtual;
    if (this._wantVirtual() !== wasVirtual || this._gutterDigits !== String(next.length).length) {
      this._renderAll(true);
    } else if (this.virtual) {
      this._layoutVirtual();
      this._renderWindow(true);
    } else {
      // patch only the lines that changed
      const pn = prev.length, nn = next.length;
      let p = 0;
      const maxP = Math.min(pn, nn);
      while (p < maxP && prev[p] === next[p]) p++;
      let s = 0;
      const maxS = maxP - p;
      while (s < maxS && prev[pn - 1 - s] === next[nn - 1 - s]) s++;
      const removed = this.lineEls.splice(p, pn - p - s);
      for (const el of removed) el.remove();
      const before = this.lineEls[p] || null;
      const fresh = [];
      const frag = document.createDocumentFragment();
      for (let i = p; i < nn - s; i++) { const el = this._lineEl(i, true); fresh.push(el); frag.append(el); }
      this.back.insertBefore(frag, before);
      this.lineEls.splice(p, 0, ...fresh);
      if (pn !== nn) for (let i = nn - s; i < nn; i++) this.lineEls[i].dataset.n = i + 1;
    }
    if (this.opts.onInput) this.opts.onInput(this.ta.value);
  }

  _wantVirtual() {
    return this.lines.length > CodePane.FULL_LIMIT || this._chars > 1500000;
  }

  _lineEl(i, plain) {
    const el = document.createElement('div');
    let cls = 'cp-line';
    const d = plain ? null : this.decor;
    let ranges = null, toks = null;
    if (d) {
      const c = d.cls ? d.cls[i] | 0 : 0;
      if (c) cls += DECOR_CLASS[c];
      if (d.cur && i >= d.cur[0] && i < d.cur[1]) cls += ' d-cur';
      if (d.inline && (c === 1 || c === 2)) ranges = d.inline(i);
      if (d.tokens) toks = d.tokens(i);
    }
    el.className = cls;
    el.dataset.n = i + 1;
    el.look = plain ? null : this._look(i);   // (null: typed just now, drawn without colours until the comparison catches up)
    fillCode(el, this.lines[i], ranges, toks, false);
    return el;
  }

  _renderAll(keepScroll) {
    const top = this.scroll.scrollTop, left = this.scroll.scrollLeft;
    this.virtual = this._wantVirtual();
    const nowrap = this.virtual || !this.wrap;
    this.el.classList.toggle('nowrap', nowrap);
    this.ta.wrap = nowrap ? 'off' : 'soft';
    this._gutterDigits = String(this.lines.length).length;
    this.inner.style.setProperty('--gutter', Math.ceil(Math.max(3, this._gutterDigits) * Metrics.chW + 10) + 'px');
    this.back.textContent = '';
    this.lineEls = [];
    if (this.virtual) {
      this._layoutVirtual();
      this.win = [0, 0];
      this._renderWindow(true);
    } else {
      this.inner.style.height = '';
      this.inner.style.minWidth = '';
      this.back.style.paddingTop = '';
      const frag = document.createDocumentFragment();
      for (let i = 0; i < this.lines.length; i++) { const el = this._lineEl(i); this.lineEls.push(el); frag.append(el); }
      this.back.append(frag);
    }
    if (keepScroll) { this.scroll.scrollTop = top; this.scroll.scrollLeft = left; }
  }

  _layoutVirtual() {
    let maxLen = 0;
    const lines = this.lines;
    for (let i = 0; i < lines.length; i++) if (lines[i].length > maxLen) maxLen = lines[i].length;
    this.inner.style.height = (lines.length * Metrics.lh + 32) + 'px';
    // an estimate from the longest line; _renderWindow widens it when what is on screen needs more (tabs, wide characters)
    this._minW = Math.ceil(Math.min(maxLen, 20000) * Metrics.chW * 1.02 + 120);
    this.inner.style.minWidth = this._minW + 'px';
  }

  _scheduleWindow() {
    if (this._raf) return;
    this._raf = requestAnimationFrame(() => { this._raf = 0; this._renderWindow(false); });
  }

  _renderWindow(force) {
    const lh = Metrics.lh, n = this.lines.length;
    const first = clamp(Math.floor(this.scroll.scrollTop / lh) - 40, 0, n);
    const last = clamp(first + Math.ceil(this.scroll.clientHeight / lh) + 80, 0, n);
    if (!force && first >= this.win[0] && last <= this.win[1] && this.win[1] - this.win[0] > 0) return;
    const from = clamp(first - 40, 0, n), to = clamp(last + 40, 0, n);
    this.win = [from, to];
    this.back.textContent = '';
    this.back.style.paddingTop = (from * lh) + 'px';
    const frag = document.createDocumentFragment();
    for (let i = from; i < to; i++) frag.append(this._lineEl(i));
    this.back.append(frag);
    const need = this.back.scrollWidth + 24;
    if (need > this._minW) { this._minW = need; this.inner.style.minWidth = need + 'px'; }
  }
}
CodePane.FULL_LIMIT = 5000;
CodePane.DORMANT_CHARS = 600000;
