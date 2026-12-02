// Differ - merge view: resolves a three-way merge handed over by an external
// tool (git mergetool, Fork, Sourcetree, ...).
//
// The merged text is shown top to bottom. Changes made on one side only are
// applied automatically; each conflict shows both versions next to each other
// and waits for a decision. Saving writes the result where the caller asked
// for it and ends the process with exit code 0 (anything else leaves 1).
'use strict';

ICONS.merge = '<circle cx="6" cy="5" r="2.2"/><circle cx="6" cy="19" r="2.2"/><circle cx="18" cy="12" r="2.2"/><path d="M6 7.2v9.6M6 9c0 3 3 3 5.5 3h4.3"/>';

// sides: { base, local, remote } as produced by Files.read (base may be empty); output: path of the result.
function newMergeTab(sides, output) {
  const t = newTab('merge');
  const B = DiffEngine.splitLines(sides.base.text).lines;
  const L = DiffEngine.splitLines(sides.local.text).lines;
  const R = DiffEngine.splitLines(sides.remote.text).lines;
  const chunks = DiffEngine.merge3(B, L, R);
  const name = output ? baseName(output) : sides.local.name;
  let lang = Highlighter.byName(name);
  if (lang == null) lang = Highlighter.detect(sides.local.text);
  t.merge = {
    base: sides.base, local: sides.local, remote: sides.remote, output: output || '', name,
    B, L, R, chunks, choices: chunks.map(() => null), expanded: new Set(), lang: lang || null,
    statesB: null, statesL: null, statesR: null, editing: false, edited: '', current: -1,
  };
  if (lang) {
    t.merge.statesB = Highlighter.scan(lang, B);
    t.merge.statesL = Highlighter.scan(lang, L);
    t.merge.statesR = Highlighter.scan(lang, R);
  }
  return t;
}

// A merge whose decisions or hand edits would be lost if it were closed now.
function mergeUnsaved(tab) {
  const m = tab.merge;
  if (!m || tab.saved || m.failed) return false;
  return m.choices.some((c) => c !== null) || (m.editing && m.edited !== m.editedFrom);
}
function confirmDiscardMerge(discard) {
  const dlg = openModal('Discard this merge?', h('p', null, 'What you decided here has not been saved. Closing now leaves the file unmerged.'), [
    h('span.sp'),
    h('button.btn', { onclick: () => dlg.close() }, 'Keep working'),
    h('button.btn.danger', { onclick: () => { dlg.close(); discard(); } }, 'Discard and close'),
  ]);
}
// Whether the merged text ends with a line end. That is merged like any other
// change: the side that changed it against the base decides. A side without
// any text has no say.
function mergeFinalNewline(base, local, remote) {
  const nl = (t) => t.endsWith('\n');
  if (!local) return nl(remote);
  if (!remote) return nl(local);
  return base && nl(local) === nl(base) ? nl(remote) : nl(local);
}

const MERGE_CHOICES = {
  local: [['local', 'Keep change'], ['base', 'Use base']],
  remote: [['remote', 'Keep change'], ['base', 'Use base']],
  both: [['local', 'Keep change'], ['base', 'Use base']],
  conflict: [['local', 'Local'], ['remote', 'Remote'], ['both', 'Both'], ['both-rl', 'Both, remote first'], ['base', 'Base']],
};
const MERGE_LABEL = {
  local: 'Changed in local only', remote: 'Changed in remote only', both: 'Same change on both sides', conflict: 'Conflict',
};

class MergeView {
  constructor(tab) {
    this.tab = tab;
    this.m = tab.merge;
    this.notes = h('div.notes');
    this.prevBtn = h('button.btn', { title: 'Previous conflict', onclick: () => this.step(-1) }, icon('arrowUp'));
    this.nextBtn = h('button.btn', { title: 'Next conflict', onclick: () => this.step(1) }, icon('arrowDown'), 'Next conflict');
    this.editBtn = h('button.btn', { onclick: () => this.toggleEdit() });
    this.saveBtn = h('button.btn.primary', { title: 'Write the result and close (Ctrl+S)', onclick: () => this.save() }, 'Save and close');
    this.body = h('div.mg-scroll.scroll-y');
    this.el = h('div.merge-view', null,
      h('div.mg-top', null,
        h('div.mg-title', null, icon('merge'), h('b', null, 'Merge'),
          h('span.mg-file', { title: this.m.output || '' }, '‎' + (this.m.name || 'result'))),
        this.notes, this.prevBtn, this.nextBtn, this.editBtn,
        h('button.btn', { title: 'Close without saving the result', onclick: () => this.cancel() }, 'Cancel'),
        this.saveBtn),
      h('div.card.mg-card', null,
        h('div.mg-legend', null,
          h('span.src.l', null, 'Local', h('i', null, this.sideName('local'))),
          h('span.src.r', null, 'Remote', h('i', null, this.sideName('remote'))),
          h('span.src.b', null, 'Base', h('i', null, this.m.base.text ? this.sideName('base') : 'none'))),
        this.body));
    this.render();
  }

  destroy() {}
  prefsChanged() { this.render(); }

  sideName(side) {
    const m = this.m;
    return plural((side === 'local' ? m.L : side === 'remote' ? m.R : m.B).length, 'line');
  }

  choiceOf(i) {
    const c = this.m.chunks[i];
    return this.m.choices[i] || (c.kind === 'remote' ? 'remote' : c.kind === 'conflict' ? null : 'local');
  }

  counts() {
    const m = this.m;
    let conflicts = 0, open = 0, local = 0, remote = 0;
    m.chunks.forEach((c, i) => {
      if (c.kind === 'conflict') { conflicts++; if (!m.choices[i]) open++; }
      else if (c.kind === 'local') local++;
      else if (c.kind === 'remote') remote++;
    });
    return { conflicts, open, local, remote };
  }

  renderTop() {
    const m = this.m, n = this.counts();
    this.notes.textContent = '';
    if (m.failed) {
      this.notes.append(h('span.note.warn', null, 'This merge cannot start'));
      this.editBtn.textContent = 'Edit result';
      this.prevBtn.disabled = this.nextBtn.disabled = this.editBtn.disabled = this.saveBtn.disabled = true;
      return;
    }
    if (m.editing) {
      this.notes.append(h('span.note', null, 'Editing the result by hand'));
    } else {
      if (n.conflicts === 0) this.notes.append(h('span.note.good', null, icon('checkCircle'), 'No conflicts'));
      else if (n.open === 0) this.notes.append(h('span.note.good', null, icon('checkCircle'), plural(n.conflicts, 'conflict') + ' resolved'));
      else this.notes.append(h('span.note.warn', null, n.open + ' of ' + plural(n.conflicts, 'conflict') + ' to resolve'));
      if (n.local + n.remote) this.notes.append(h('span.note', { title: 'Changes made on one side only are applied automatically' }, 'Auto-merged: ' + n.local + ' local, ' + n.remote + ' remote'));
    }
    this.editBtn.textContent = '';
    this.editBtn.append(icon(m.editing ? 'arrowLeft' : 'pencil'), m.editing ? 'Back to conflicts' : 'Edit result');
    this.prevBtn.disabled = this.nextBtn.disabled = m.editing || n.conflicts === 0;
    this.saveBtn.disabled = !m.editing && n.open > 0;
    this.saveBtn.title = this.saveBtn.disabled ? 'Resolve every conflict first, or edit the result by hand' : 'Write the result and close (Ctrl+S)';
  }

  render() {
    const m = this.m;
    this.renderTop();
    const top = this.body.scrollTop;
    this.body.textContent = '';
    this.body.classList.toggle('editing', m.editing);
    if (m.failed) {
      // never show an unreadable version as "everything was deleted", and never write a result made from it
      this.body.append(h('div.empty-diff', null, icon('file'), h('div.big', null, 'A file could not be read'),
        m.failed.map((x) => h('div', null, x)), h('div', null, 'Nothing has been written. Close this window and try again.')));
      return;
    }
    if (m.editing) {
      this.editor = new CodePane({ onInput: (text) => { m.edited = text; this.tab.saved = false; } });
      this.editor.setWrap(!Prefs.data.nowrap);
      this.editor.setText(m.edited);
      this.body.append(this.editor.el);
      this.editor.focus();
      return;
    }
    this.editor = null;
    const frag = document.createDocumentFragment();
    let conflictNo = 0;
    m.chunks.forEach((c, i) => {
      if (c.kind === 'same') frag.append(this.sameEl(c, i));
      else frag.append(this.chunkEl(c, i, c.kind === 'conflict' ? ++conflictNo : 0));
    });
    if (!m.chunks.length) frag.append(h('div.empty-diff', null, icon('file'), h('div.big', null, 'Nothing to merge'), h('div', null, 'All three versions are empty.')));
    this.body.append(frag);
    this.body.scrollTop = top;
  }

  lineEl(side, idx, cls) {
    const m = this.m;
    const lines = side === 'l' ? m.L : side === 'r' ? m.R : m.B;
    const states = side === 'l' ? m.statesL : side === 'r' ? m.statesR : m.statesB;
    const text = lines[idx];
    const num = h('span.num');
    num.dataset.n = idx + 1;
    const code = h('span.code');
    const toks = m.lang && text.length < 3000 ? Highlighter.tokens(m.lang, text, states ? states[idx] : 0).tok : null;
    fillCode(code, text, null, toks, false);
    return h('div.mg-line' + (cls ? '.' + cls : ''), null, num, code);
  }

  sameEl(c, i) {
    const m = this.m;
    const el = h('div.mg-same');
    const from = c.local[0], to = c.local[1], len = to - from;
    if (len <= 8 || m.expanded.has(i)) {
      for (let k = from; k < to; k++) el.append(this.lineEl('l', k));
    } else {
      for (let k = from; k < from + 3; k++) el.append(this.lineEl('l', k));
      el.append(h('div.fold', { title: 'Show hidden lines', onclick: () => { m.expanded.add(i); el.replaceWith(this.sameEl(c, i)); } }, icon('fold'), plural(len - 6, 'unchanged line')));
      for (let k = to - 3; k < to; k++) el.append(this.lineEl('l', k));
    }
    return el;
  }

  chunkEl(c, i, conflictNo) {
    const m = this.m;
    const choice = this.choiceOf(i);
    const conflict = c.kind === 'conflict';
    const el = h('div.mg-chunk.' + c.kind + (conflict && !choice ? '.open' : ''));
    el.dataset.chunk = i;
    const seg = h('div.seg', null, MERGE_CHOICES[c.kind].map(([v, label]) =>
      h('button' + (choice === v ? '.on' : ''), { onclick: () => this.choose(i, v) }, label)));
    el.append(h('div.mg-head', null,
      h('span.mg-kind', null, conflict ? 'Conflict ' + conflictNo : MERGE_LABEL[c.kind]),
      conflict && !choice ? h('span.mg-hint', null, 'Choose what to keep') : null,
      h('span.sp'), seg));
    const body = h('div.mg-body');
    if (conflict && !choice) {
      // both versions next to each other, differences marked
      const lp = m.L.slice(c.local[0], c.local[1]), rp = m.R.slice(c.remote[0], c.remote[1]);
      // (the highlighter's state at each of those lines, so a conflict inside a comment is coloured as one)
      const part = (states, range) => (states ? (states.subarray ? states.subarray(range[0], range[1]) : states.slice(range[0], range[1])) : null);
      const table = staticDiffTable({
        L: lp, R: rp, res: DiffEngine.diffLines(lp, rp, {}), layout: 'split', precision: 'smart', prep: null,
        lang: m.lang, statesL: part(m.statesL, c.local), statesR: part(m.statesR, c.remote), context: 3, numL0: c.local[0], numR0: c.remote[0],
      }, { onlyChanges: false });
      table.classList.add('mg-table');
      body.append(h('div.mg-cols', null, h('span.src.l', null, 'Local'), h('span.src.r', null, 'Remote')), table);
      if (!lp.length || !rp.length) body.append(h('div.mg-empty', null, (lp.length ? 'Remote' : 'Local') + ' deleted these lines.'));
    } else {
      // a very long stretch (a file rewritten on one side) shows its start and end; the rest on request
      const add = (side, range, cls) => {
        const len = range[1] - range[0], key = i + side;
        if (len <= 400 || m.expanded.has(key)) { for (let k = range[0]; k < range[1]; k++) body.append(this.lineEl(side, k, cls)); return; }
        for (let k = range[0]; k < range[0] + 100; k++) body.append(this.lineEl(side, k, cls));
        body.append(h('div.fold', { title: 'Show hidden lines', onclick: () => { m.expanded.add(key); el.replaceWith(this.chunkEl(c, i, conflictNo)); } },
          icon('fold'), plural(len - 200, 'more line')));
        for (let k = range[1] - 100; k < range[1]; k++) body.append(this.lineEl(side, k, cls));
      };
      if (choice === 'base') add('b', c.base, 'src-b');
      else if (choice === 'local') add('l', c.local, 'src-l');
      else if (choice === 'remote') add('r', c.remote, 'src-r');
      else if (choice === 'both') { add('l', c.local, 'src-l'); add('r', c.remote, 'src-r'); }
      else if (choice === 'both-rl') { add('r', c.remote, 'src-r'); add('l', c.local, 'src-l'); }
      if (!body.firstChild) body.append(h('div.mg-empty', null, 'Nothing here: these lines are removed from the result.'));
    }
    el.append(body);
    return el;
  }

  choose(i, value) {
    const m = this.m;
    const c = m.chunks[i];
    // picking the default of an automatic chunk again just clears the override
    const natural = c.kind === 'remote' ? 'remote' : c.kind === 'conflict' ? null : 'local';
    m.choices[i] = value === natural ? null : value;
    this.tab.saved = false;
    const old = this.body.querySelector('[data-chunk="' + i + '"]');
    let no = 0;
    for (let k = 0; k <= i; k++) if (m.chunks[k].kind === 'conflict') no++;
    if (old) old.replaceWith(this.chunkEl(c, i, c.kind === 'conflict' ? no : 0));
    this.renderTop();
  }

  step(dir) {
    const m = this.m;
    const list = [];
    m.chunks.forEach((c, i) => { if (c.kind === 'conflict') list.push(i); });
    if (!list.length) return;
    // prefer conflicts that are still open
    const open = list.filter((i) => !m.choices[i]);
    const pool = open.length ? open : list;
    let pos = pool.findIndex((i) => (dir > 0 ? i > m.current : i >= m.current));
    if (dir > 0) pos = pos === -1 ? 0 : pos;
    else pos = pos <= 0 ? pool.length - 1 : pos - 1;
    m.current = pool[pos];
    const el = this.body.querySelector('[data-chunk="' + m.current + '"]');
    if (el) el.scrollIntoView({ block: 'center' });
  }

  resultText() {
    const m = this.m;
    const lines = DiffEngine.mergeResult(m.chunks, m.choices, m.B, m.L, m.R, { local: 'LOCAL', remote: 'REMOTE' });
    return linesToText(lines, mergeFinalNewline(m.base.text, m.local.text, m.remote.text));
  }

  toggleEdit() {
    const m = this.m;
    if (!m.editing) {
      m.edited = m.editedFrom = this.resultText();
      m.editing = true;
      this.render();
      return;
    }
    const back = () => { m.editing = false; this.render(); };
    if (m.edited === this.resultText()) { back(); return; }
    const dlg = openModal('Discard manual edits?', h('p', null, 'Going back to the conflict list drops the changes you typed into the result.'), [
      h('span.sp'),
      h('button.btn', { onclick: () => dlg.close() }, 'Keep editing'),
      h('button.btn.danger', { onclick: () => { dlg.close(); back(); } }, 'Discard edits'),
    ]);
  }

  async save() {
    const m = this.m;
    if (m.failed) return;
    if (!m.editing && this.counts().open > 0) { toast('Resolve every conflict first, or use "Edit result".'); return; }
    const text = m.editing ? m.edited : this.resultText();
    const write = async () => {
      let path = m.output;
      try {
        if (!path) {
          path = await Files.saveDialog({ title: 'Save merged result', name: m.name || 'merged.txt', filters: 'All files|*.*' });
          if (!path) return;
        }
        // the result keeps the encoding and line endings of the local version (of the remote one if local is empty)
        await Files.write(path, Files.sideBytes(Object.assign({}, m.local.text ? m.local : m.remote, { text })));
        this.tab.saved = true;
        if (Host.native && App.info.transient) Host.post('exit:0');
        else savedToast(path);
      } catch (e) { toast('Could not save the result: ' + e.message, { error: true }); }
    };
    if (/^(<<<<<<<|=======$|>>>>>>>)/m.test(text)) {
      const dlg = openModal('Save with conflict markers?', h('p', null, 'The result still contains conflict markers (<<<<<<<, =======, >>>>>>>).'), [
        h('span.sp'),
        h('button.btn', { onclick: () => dlg.close() }, 'Keep working'),
        h('button.btn.danger', { onclick: () => { dlg.close(); write(); } }, 'Save anyway'),
      ]);
      return;
    }
    write();
  }

  cancel() {
    const go = () => { if (Host.native && App.info.transient) Host.post('exit:1'); else App.closeTab(this.tab, true); };
    if (mergeUnsaved(this.tab)) confirmDiscardMerge(go); else go();
  }
}
