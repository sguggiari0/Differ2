// End-to-end test of the application itself (tools/uitest.sh loads this into a
// dev window). It drives the real page - the same functions the buttons and
// shortcuts call, real files on disk, the real host - and checks what the user
// would see. The engine has its own tests in ui/tests.js.
//
//   window.__utDir    folder for the files the test writes (forward slashes)
//   window.__utTemp   a file name in the folder for temporary files (optional)
//   window.__utPhase  1: everything; it ends by saving a session
//                     2: after the page was reloaded: is that session back?
//   window.__utDone   set at the end: { pass, fail, lines }
(async () => {
  const dir = window.__utDir, phase = window.__utPhase;
  const lines = [];
  let pass = 0, fail = 0;
  const ok = (cond, name, detail) => {
    if (cond) pass++; else fail++;
    lines.push((cond ? 'ok    ' : 'FAIL  ') + name + (!cond && detail !== undefined ? '  [' + detail + ']' : ''));
  };
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (cond, ms) => { const t0 = Date.now(); while (Date.now() - t0 < (ms || 8000)) { if (cond()) return true; await wait(25); } return false; };
  const idle = (tab) => until(() => !tab.computing && tab.res && tab.srcL === tab.left.text && tab.srcR === tab.right.text, 20000);
  const grant = (p) => Host.json('dev-grant', { path: p });
  const writeBytes = async (name, bytes) => { const p = dir + '/' + name; await grant(p); await Files.write(p, bytes); return p; };
  const writeText = (name, text) => writeBytes(name, new TextEncoder().encode(text));
  const readBytes = async (p) => { const r = await fetch(Host.url('read', { path: p })); return r.ok ? new Uint8Array(await r.arrayBuffer()) : null; };
  const readText = async (p) => { const b = await readBytes(p); return b ? new TextDecoder().decode(b) : null; };
  const sameBytes = (a, b) => !!a && !!b && a.length === b.length && a.every((x, i) => x === b[i]);
  const key = (k, mods) => document.dispatchEvent(new KeyboardEvent('keydown', Object.assign({ key: k, bubbles: true, cancelable: true }, mods || {})));
  const type = (ta, value) => { ta.value = value; ta.dispatchEvent(new Event('input', { bubbles: true })); };
  const toasts = () => Array.from(document.querySelectorAll('.toast')).map((x) => x.textContent);
  const section = async (name, fn) => {
    try { await fn(); } catch (e) { ok(false, name + ': threw', String(e && e.stack || e).split('\n').slice(0, 3).join(' | ')); }
  };
  const errors = [];
  const onErr = (e) => errors.push(String(e.message || (e.reason && e.reason.message) || e.reason || e));
  window.addEventListener('error', onErr);
  window.addEventListener('unhandledrejection', onErr);
  const MARK = 'uitest-session-marker';
  const realSaveDialog = Files.saveDialog;
  const prefs0 = Object.assign({}, Prefs.data);
  const hist0 = new Set(History.list.map((x) => x.id));

  const A = 'alpha\nbeta\ngamma\ndelta\nepsilon\nzeta\neta\ntheta\niota\nkappa\nlambda\nmu\n';
  const B = 'alpha\nBETA\ngamma\ndelta\nepsilon\nzeta\neta\ntheta\niota\nkappa\nnu\nlambda\nmu\n';

  // ------------------------------------------------------------- phase 2
  if (phase === 2) {
    await section('session restore', async () => {
      const t1 = App.tabs.find((t) => t.kind === 'diff' && t.left.text.startsWith(MARK + ' one'));
      const t2 = App.tabs.find((t) => t.kind === 'diff' && t.left.text.startsWith(MARK + ' two'));
      ok(!!t1 && !!t2, 'both saved tabs are back after a reload');
      if (!t1 || !t2) return;
      ok(t1.view === 'result' && t1.opts.algorithm === 'histogram' && t1.opts.layout === 'unified' && t1.opts.ignoreCase === true,
        'restored tab keeps its view and options', t1.view + ' ' + JSON.stringify(t1.opts));
      ok(t1.right.text === MARK + ' one\nB\n' && t1.left.name === 'left-name.txt', 'restored tab keeps its texts and names');
      ok(t2.view === 'input' && t2.right.text === '', 'second tab restored in the input view');
      ok(App.active === t1, 'the active tab is the one that was active');
      await idle(t1);
      ok(!!t1.res && App.view.dv && App.view.dv.unified === true, 'restored result tab shows its comparison');
      ok(!App.tabs.some((t) => t.kind === 'merge' || t.kind === 'prefs'), 'merge and preferences tabs are not restored');
      for (const t of [t1, t2]) App.closeTab(t);
      await Session.saveNow();
    });
  }

  // ------------------------------------------------------------- phase 1
  if (phase === 1) {
    let tab = null, pa = null, pb = null;

    await section('open two files', async () => {
      pa = await writeText('a.txt', A);
      pb = await writeText('b.txt', B);
      const n0 = App.tabs.length;
      await openPaths([pa, pb]);
      tab = App.active;
      ok(tab.kind === 'diff' && tab.view === 'result' && tab.left.name === 'a.txt' && tab.right.name === 'b.txt', 'two files open as a comparison');
      ok(App.tabs.length === n0 + 1 || (n0 === 1 && App.tabs.length === 1), 'in a tab of their own (or the empty one)');
      ok(await idle(tab), 'the comparison finishes');
      ok(tab.res.removed === 1 && tab.res.added === 2 && tab.res.blocks.length / 6 === 2, 'counts: 1 removed, 2 added, 2 changes', tab.res.removed + ' ' + tab.res.added + ' ' + tab.res.blocks.length / 6);
      const text = App.view.dv.scroller.textContent;
      ok(text.includes('BETA') && text.includes('beta') && text.includes('nu'), 'both versions of the changed lines are on screen');
      ok(document.querySelector('#tabs .tab.active').textContent.includes('a.txt') && document.querySelector('#tabs .tab.active').textContent.includes('b.txt'), 'tab shows both file names');
      ok(Prefs.data.recent[0].toLowerCase() === pb.toLowerCase().replace(/\//g, '\\') || Prefs.data.recent.some((p) => p.replace(/\\/g, '/').toLowerCase() === pb.toLowerCase()), 'opened files are in the recent list');
      // a second, single file opens in the input view of a new tab
      await openPaths([pa]);
      ok(App.active !== tab && App.active.view === 'input' && App.active.left.name === 'a.txt' && App.active.right.text === '', 'one file opens on the left of a new tab');
      App.closeTab(App.active);
      App.activate(tab);
      // a file that does not exist: an error message, no broken tab
      const n1 = App.tabs.length;
      await openPaths([dir + '/missing-file.txt', pb]);
      ok(toasts().some((t) => t.includes('missing-file.txt')), 'a missing file is reported');
      ok(App.active.view === 'input', 'and the tab stays in the input view');
      if (App.tabs.length > n1) App.closeTab(App.active);
      App.activate(tab);
      await idle(tab);
    });

    await section('algorithms', async () => {
      for (const al of DiffEngine.ALGORITHMS) {
        App.view.setOpt('algorithm', al.id);
        await idle(tab);
        const d = DiffEngine.compute(tab.left.text, tab.right.text, diffOpts(tab.opts));
        ok(tab.opts.algorithm === al.id && d.rows === tab.res.rows && d.removed === tab.res.removed && d.added === tab.res.added,
          'algorithm ' + al.id + ': the view shows what the engine computes', tab.res.rows + ' vs ' + d.rows);
        ok(App.view.dv.scroller.querySelectorAll('[data-i]').length > 0, 'algorithm ' + al.id + ': rows are rendered');
      }
      App.view.setOpt('algorithm', 'smart');
      await idle(tab);
    });

    await section('layout, precision, wrap, syntax', async () => {
      App.view.setOpt('layout', 'unified');
      ok(App.view.dv.unified === true && App.view.dv.scroller.textContent.includes('BETA'), 'unified layout renders');
      App.view.setOpt('layout', 'split');
      ok(App.view.dv.unified === false, 'split layout renders');
      for (const p of ['word', 'char', 'smart']) { App.view.setOpt('precision', p); ok(tab.opts.precision === p && App.view.dv.scroller.textContent.includes('BETA'), 'precision ' + p); }
      App.view.setOpt('nowrap', true);
      ok(App.view.dv.el.classList.contains('nowrap') || App.view.dv.scroller.classList.contains('nowrap') || !!App.view.dv.m.nowrap, 'line wrap can be turned off');
      App.view.setOpt('nowrap', false);
      App.view.setOpt('syntax', 'javascript');
      ok(tab.lang === 'javascript', 'syntax can be chosen by hand', String(tab.lang));
      App.view.setOpt('syntax', 'auto');
    });

    await section('ignore options', async () => {
      const t = App.addTab(null, true);
      t.left.text = 'Foo   bar\n\n“quoted” — dash\nkeep 123\n';
      t.right.text = 'foo bar\n"quoted" - dash\nkeep 456\n';
      findDifference(t);
      await idle(t);
      ok(t.res.blocks.length > 0, 'texts differ to begin with');
      for (const k of ['ignoreWhitespace', 'ignoreCase', 'ignoreBlankLines', 'ignoreQuotes', 'ignoreDashes']) { App.view.setOpt(k, true); await idle(t); }
      ok(t.res.blocks.length / 6 === 1, 'whitespace, case, blank lines, quotes and dashes can all be ignored', t.res.blocks.length / 6 + ' blocks left');
      App.view.setOpt('ignoreRules', ['/\\d+/']);
      await idle(t);
      ok(t.res.blocks.length === 0, 'a custom rule (regular expression) removes the last difference', t.res.blocks.length / 6 + ' blocks left');
      ok(App.view.notes.textContent.includes('No differences with the current ignore settings'), 'the result says the texts only differ in ignored ways', App.view.notes.textContent);
      App.view.setOpt('ignoreRules', ['[unclosed', '/(bad/']);
      await idle(t);
      ok(!!t.res, 'a broken rule does not break the comparison');
      App.closeTab(t);
      App.activate(tab);
    });

    await section('hide unchanged lines', async () => {
      const t = App.addTab(null, true);
      const L = Array.from({ length: 400 }, (_, i) => 'line ' + i);
      const R = L.slice(); R[50] = 'changed 50'; R[300] = 'changed 300';
      t.left.text = L.join('\n') + '\n'; t.right.text = R.join('\n') + '\n';
      findDifference(t);
      await idle(t);
      const dv = () => App.view.dv;
      App.view.setOpt('hideUnchanged', true);
      await wait(60);
      const folds = dv().scroller.querySelectorAll('.fold');
      ok(folds.length === 3, 'three stretches of unchanged lines are folded', folds.length);
      const ctx = Prefs.data.contextLines;
      const shown = dv().scroller.querySelectorAll('[data-i]:not(.fold)').length;
      ok(shown === 2 * (2 * ctx + 1), 'each change keeps its lines of context', shown + ' rows for context ' + ctx);
      folds[1].click();
      await wait(60);
      ok(dv().folds.length / 3 === 2 && dv().scroller.querySelectorAll('[data-i]:not(.fold)').length > shown, 'a fold opens when clicked', dv().folds.length / 3 + ' folds');
      t.opts.context = 0; App.view.refresh();
      await wait(60);
      ok(dv().scroller.textContent.includes('changed 50') && !dv().scroller.textContent.includes('line 49'), 'context 0 shows only the changed lines');
      t.opts.context = null;
      // find
      App.view.setOpt('hideUnchanged', false);
      App.view.toggleFind(true);
      type(App.view.findInput, 'line 39');
      await wait(400);
      const count = () => App.view.findBar.querySelector('.f-count').textContent;
      ok(count() === '1 of 22', 'find counts every match on both sides', count());   // line 39, 390..399 on each side
      App.view.findInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      ok(count() === '2 of 22', 'Enter goes to the next match', count());
      App.view.setOpt('layout', 'unified');
      await wait(100);
      ok(count() === '11 found', 'unified layout: an unchanged line is one match', count());
      App.view.setOpt('layout', 'split');
      type(App.view.findInput, 'CHANGED 3');
      await wait(400);
      ok(count() === '1 of 1', 'find ignores case by default', count());
      type(App.view.findInput, 'no such text (.*)');
      await wait(400);
      ok(count() === 'No results', 'no match is reported as such', count());
      key('Escape');
      ok(!App.view.findBar, 'Escape closes the find bar');
      App.closeTab(t);
      App.activate(tab);
    });

    await section('changes: navigate, merge, undo, redo', async () => {
      await idle(tab);
      key('ArrowDown', { altKey: true });
      ok(tab.sel === 0 && !!App.view.mergeBar && App.view.mergeBar.textContent.includes('1 of 2'), 'Alt+Down selects the first change');
      key('F7');
      ok(tab.sel === 1, 'F7 goes to the next change');
      key('F7');
      ok(tab.sel === 1 && toasts().some((t) => t.includes('last change')), 'at the last change it says so');
      key('ArrowUp', { altKey: true });
      ok(tab.sel === 0, 'Alt+Up goes back');
      key('ArrowRight', { altKey: true });
      await idle(tab);
      ok(tab.right.text === B.replace('BETA', 'beta') && tab.res.blocks.length / 6 === 1, 'Alt+Right copies the change to the right', JSON.stringify(tab.right.text.slice(0, 20)));
      ok(tab.undo.length === 1 && App.view.undoBtn.style.display !== 'none', 'undo becomes available');
      key('z', { ctrlKey: true });
      await idle(tab);
      ok(tab.right.text === B && tab.res.blocks.length / 6 === 2, 'Ctrl+Z undoes the merge');
      key('y', { ctrlKey: true });
      await idle(tab);
      ok(tab.right.text === B.replace('BETA', 'beta'), 'Ctrl+Y redoes it');
      undo(tab);
      await idle(tab);
      App.view.select(1, true);
      mergeBlock(tab, 'left');
      await idle(tab);
      ok(tab.left.text === A.replace('kappa\n', 'kappa\nnu\n'), 'merging to the left inserts the added line', JSON.stringify(tab.left.text.slice(-25)));
      undo(tab);
      await idle(tab);
      key('Escape');
      ok(tab.sel === -1 && !App.view.mergeBar, 'Escape deselects');
    });

    await section('transforms and swap', async () => {
      const t = App.addTab(null, true);
      t.left.text = '{"b": 1,\n  "a": [3, 2]}\n'; t.right.text = '{"a": [3, 2], "b": 2}\n';
      findDifference(t);
      await idle(t);
      for (const k of Object.keys(DiffEngine.transforms)) {
        const l0 = t.left.text, r0 = t.right.text;
        transformTab(t, k, k);
        await idle(t);
        const changed = t.left.text !== l0 || t.right.text !== r0;
        ok(typeof t.left.text === 'string' && typeof t.right.text === 'string' && !!t.res, 'transform ' + k + ' runs' + (changed ? '' : ' (nothing to change)'));
        if (changed) { undo(t); await idle(t); ok(t.left.text === l0 && t.right.text === r0, 'transform ' + k + ' can be undone'); }
      }
      transformTab(t, 'formatJson', 'Format JSON');
      await idle(t);
      ok(t.left.text === '{\n  "a": [\n    3,\n    2\n  ],\n  "b": 1\n}\n' && t.res.removed === 1 && t.res.added === 1, 'Format JSON sorts keys: one value differs', t.res.removed + ' ' + t.res.added);
      t.right.text = 'not json'; App.view.syncPanes && App.view.syncPanes();
      const before = t.left.text;
      transformTab(t, 'formatJson', 'Format JSON');
      ok(t.left.text === before && toasts().some((x) => x.includes('valid JSON')), 'invalid JSON is refused with a message');
      App.closeTab(t);
      App.activate(tab);
      await idle(tab);
      swapSides(tab);
      await idle(tab);
      ok(tab.left.name === 'b.txt' && tab.right.name === 'a.txt' && tab.res.removed === 2 && tab.res.added === 1, 'swap sides swaps names, texts and counts');
      swapSides(tab);
      await idle(tab);
    });

    await section('real-time editor', async () => {
      App.view.setOpt('realtime', true);
      ok(!!App.view.rt && !App.view.dv, 'real-time editor replaces the read-only view');
      await wait(50);
      const marked = () => App.view.rt.right.back.querySelectorAll('.d-add').length;
      ok(marked() === 2 && App.view.rt.left.back.querySelectorAll('.d-del').length === 1, 'changed lines are marked in both editors', marked());
      type(App.view.rt.right.ta, B.replace('BETA', 'beta'));
      ok(tab.right.text === B.replace('BETA', 'beta'), 'typing updates the text at once');
      mergeBlock(tab, 'left');   // nothing selected, and the result is older than the text: must be a no-op
      await idle(tab);
      ok(tab.res.blocks.length / 6 === 1 && marked() === 1, 'the comparison follows the typing', tab.res.blocks.length / 6 + ' blocks, ' + marked() + ' marked');
      type(App.view.rt.right.ta, B);
      await idle(tab);
      App.view.toggleFind(true);
      ok(!App.view.findBar && toasts().some((t) => t.includes('Real-time editor is off')), 'find explains that it needs the read-only view');
      App.view.setOpt('realtime', false);
      ok(!!App.view.dv && !App.view.rt && tab.res.blocks.length / 6 === 2, 'back to the read-only view');
    });

    await section('edit input, clear, undo clear', async () => {
      key('e', { ctrlKey: true });
      ok(tab.view === 'input' && App.view.panes.left.cp.text === A && App.view.panes.right.cp.text === B, 'Ctrl+E shows both texts for editing');
      type(App.view.panes.left.cp.ta, A + 'omega\n');
      ok(tab.left.text === A + 'omega\n', 'typing in the input view updates the text');
      type(App.view.panes.left.cp.ta, A);
      key('Enter', { ctrlKey: true });
      ok(tab.view === 'result', 'Ctrl+Enter compares');
      await idle(tab);
      clearTab(tab);
      ok(tab.view === 'input' && tab.left.text === '' && tab.right.text === '' && tab.left.name === '', 'Clear empties the tab');
      const cleared = Array.from(document.querySelectorAll('.toast')).filter((x) => x.textContent.startsWith('Cleared')).pop();
      const undoBtn = cleared && cleared.querySelector('button');
      ok(!!undoBtn, 'Clear offers Undo');
      if (undoBtn) undoBtn.click();
      ok(tab.left.text === A && tab.right.text === B && tab.left.name === 'a.txt' && tab.view === 'result', 'Undo brings texts, names and view back');
      await idle(tab);
      // emptying a pane by hand forgets the file it came from
      editInput(tab);
      type(App.view.panes.left.cp.ta, '');
      ok(tab.left.name === '' && tab.left.path === '' && tab.left.encoding === 'utf-8', 'an emptied pane forgets its file');
      type(App.view.panes.left.cp.ta, A);
      findDifference(tab);
      await idle(tab);
    });

    await section('export and save', async () => {
      let next = null;
      Files.saveDialog = async () => next;
      next = dir + '/out.html'; await grant(next);
      await exportHtml(tab, { onlyChanges: false });
      const html = await readText(next);
      ok(!!html && html.startsWith('<!doctype html>') && html.includes('BETA') && html.includes('a.txt') && !/<script/i.test(html), 'HTML export: a page with the comparison and no script');
      ok(!!html && (html.match(/<tr/g) || []).length >= 13, 'HTML export: every line is there', html ? (html.match(/<tr/g) || []).length : 0);
      const y = App.addTab(null, true);
      y.left.text = Array.from({ length: 80 }, (_, i) => 'row ' + i).join('\n') + '\n'; y.right.text = y.left.text.replace('row 40\n', 'ROW FORTY\n');
      findDifference(y);
      await idle(y);
      next = dir + '/out-changes.html'; await grant(next);
      await exportHtml(y, { onlyChanges: true });
      const html2 = await readText(next);
      const trs = html2 ? (html2.match(/<tr/g) || []).length : 0;
      ok(!!html2 && html2.includes('ROW FORTY') && trs === 2 * Prefs.data.contextLines + 1 + 2 && html2.includes('unchanged line'), 'HTML export, only changes: the change, its context and fold marks', trs + ' rows');
      App.closeTab(y);
      App.activate(tab);
      await idle(tab);
      // text that looks like markup stays text
      const x = App.addTab(null, true);
      x.left.text = '<img src=x onerror=alert(1)>\n</td><script>alert(2)</script>\n'; x.right.text = '<b>bold</b> & "quoted"\n';
      x.left.name = '<i>name</i>.txt';
      findDifference(x);
      await idle(x);
      next = dir + '/out-markup.html'; await grant(next);
      await exportHtml(x, { onlyChanges: false });
      const html3 = await readText(next);
      ok(!!html3 && !/<script|<img|<b>bold|<i>name/i.test(html3.replace(/<title>[^]*?<\/title>/, '')) && html3.includes('&lt;img src=x onerror=alert(1)&gt;') && html3.includes('&lt;i&gt;name&lt;/i&gt;.txt'),
        'HTML export escapes markup in text and file names');
      ok(!App.view.dv.scroller.querySelector('img, script, b'), 'and the view shows it as text');
      App.closeTab(x);
      App.activate(tab);
      await idle(tab);
      next = dir + '/out.diff'; await grant(next);
      await exportPatch(tab);
      const patch = await readText(next);
      ok(patch === '--- a/a.txt\n+++ b/b.txt\n@@ -1,5 +1,5 @@\n alpha\n-beta\n+BETA\n gamma\n delta\n epsilon\n@@ -8,5 +8,6 @@\n theta\n iota\n kappa\n+nu\n lambda\n mu\n', 'patch export: the expected unified diff', JSON.stringify(patch));
      next = dir + '/out.pdf'; await grant(next);
      await exportPdf(tab, { onlyChanges: false, landscape: true });
      const pdf = await readBytes(next);
      ok(!!pdf && pdf.length > 1000 && String.fromCharCode(...pdf.slice(0, 5)) === '%PDF-', 'PDF export writes a PDF', pdf ? pdf.length : 'no file');
      ok(document.querySelector('#print-root').childNodes.length === 0, 'and leaves nothing behind in the page');
      next = dir + '/saved-left.txt'; await grant(next);
      await saveSide(tab, 'left');
      ok((await readText(next)) === A && tab.left.name === 'saved-left.txt', 'Save writes the side and the tab takes the new name');
      tab.left.name = 'a.txt';
      Files.saveDialog = realSaveDialog;
    });

    await section('encodings and line ends survive a round trip', async () => {
      const u16 = (s, le) => { const o = [le ? 0xFF : 0xFE, le ? 0xFE : 0xFF]; for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); if (le) o.push(c & 255, c >> 8); else o.push(c >> 8, c & 255); } return new Uint8Array(o); };
      const utf8 = (s, bom) => { const b = new TextEncoder().encode(s); return bom ? new Uint8Array([0xEF, 0xBB, 0xBF, ...b]) : b; };
      const cases = [
        ['enc-utf8.txt', utf8('héllo\nwörld 𝄞\n'), 'utf-8', false, '\n'],
        ['enc-utf8-bom-crlf.txt', utf8('héllo\r\nwörld\r\n', true), 'utf-8', true, '\r\n'],
        ['enc-utf16le.txt', u16('héllo\r\nwörld 𝄞\r\n', true), 'utf-16le', true, '\r\n'],
        ['enc-utf16be.txt', u16('héllo\nwörld 𝄞', false), 'utf-16be', true, '\n'],
        ['enc-cp1252.txt', new Uint8Array([0x63, 0x61, 0x66, 0xE9, 0x0D, 0x0A, 0x80, 0x20, 0x35, 0x0D, 0x0A]), 'windows-1252', false, '\r\n'],
        ['enc-cr.txt', utf8('old\rmac\r'), 'utf-8', false, '\r'],
        ['enc-nofinal.txt', utf8('no final newline'), 'utf-8', false, '\n'],
        ['enc-empty.txt', new Uint8Array(0), 'utf-8', false, '\n'],
      ];
      let next = null;
      Files.saveDialog = async () => next;
      const t = App.addTab(null, true);
      for (const [name, bytes, enc, bom, eol] of cases) {
        const p = await writeBytes(name, bytes);
        await loadPath(t, 'left', p);
        const s = t.left;
        ok(s.encoding === enc && !!s.bom === bom && s.eol === eol && !s.text.includes('\r'), name + ': detected as ' + enc + (bom ? ' with BOM' : '') + ', ' + JSON.stringify(eol), s.encoding + ' ' + s.bom + ' ' + JSON.stringify(s.eol));
        next = dir + '/back-' + name; await grant(next);
        if (bytes.length) { await saveSide(t, 'left'); ok(sameBytes(await readBytes(next), bytes), name + ': saved again byte for byte'); }
      }
      ok(t.left.text === '', 'an empty file gives an empty side');
      Files.saveDialog = realSaveDialog;
      App.closeTab(t);
      App.activate(tab);
    });

    await section('history', async () => {
      await until(() => History.list.some((x) => x.leftName === 'a.txt' && x.rightName === 'b.txt'), 5000);
      const it = History.list.find((x) => x.leftName === 'a.txt' && x.rightName === 'b.txt');
      ok(!!it, 'the comparison is in the history');
      if (!it) return;
      const stored = await History.get(it.id);
      ok(!!stored && stored.left.text === A && stored.right.text === B, 'with both texts');
      const t = App.addTab(null, true);
      t.left.text = 'x\n'; t.right.text = 'y\n';
      findDifference(t);
      await idle(t);
      App.view.setSideTab('history');
      ok(App.view.sideBody.textContent.includes('a.txt'), 'the history tab lists it');
      await App.view.loadHistory(it);
      await idle(t);
      ok(t.left.text === A && t.right.text === B && t.left.name === 'a.txt', 'loading an entry brings texts and names back');
      undo(t);
      await idle(t);
      ok(t.left.text === 'x\n' && t.right.text === 'y\n' && t.left.name === '', 'undo returns to what was there before, names included', JSON.stringify([t.left.text, t.left.name]));
      App.view.setSideTab('tools');
      App.closeTab(t);
      App.activate(tab);
    });

    await section('three-way merge', async () => {
      const base = await writeText('m-base.txt', 'one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\n');
      const local = await writeBytes('m-local.txt', new TextEncoder().encode('one\r\nTWO local\r\nthree\r\nfour\r\nFIVE local\r\nsix\r\nseven\r\neight\r\nnine\r\nten\r\n'));
      const remote = await writeText('m-remote.txt', 'one\ntwo\nthree\nfour\nFIVE remote\nsix\nseven\neight\nNINE remote\nten\n');
      const output = dir + '/m-out.txt'; await grant(output);
      await App.openMerge({ base, local, remote, output });
      const t = App.active, v = App.view;
      ok(t.kind === 'merge' && v.counts().conflicts === 1 && v.counts().open === 1 && v.counts().local === 1 && v.counts().remote === 1, 'merge: one conflict, one change taken from each side', JSON.stringify(v.counts()));
      ok(v.saveBtn.disabled, 'Save waits for the conflict');
      const btn = Array.from(document.querySelectorAll('.mg-chunk.conflict .seg button')).find((b) => b.textContent === 'Remote');
      btn.click();
      ok(v.counts().open === 0 && !v.saveBtn.disabled, 'choosing a side resolves it');
      await v.save();
      await until(() => t.saved, 4000);
      const out = await readBytes(output);
      ok(!!out && new TextDecoder().decode(out) === 'one\r\nTWO local\r\nthree\r\nfour\r\nFIVE remote\r\nsix\r\nseven\r\neight\r\nNINE remote\r\nten\r\n', 'the result has both automatic changes and the chosen side, with the line ends of local', out ? JSON.stringify(new TextDecoder().decode(out)) : 'no file');
      // "both" and editing by hand
      Array.from(document.querySelectorAll('.mg-chunk.conflict .seg button')).find((b) => b.textContent === 'Both').click();
      ok(v.resultText().includes('FIVE local\nFIVE remote\n'), 'Both keeps the two versions, local first');
      v.toggleEdit();
      ok(t.merge.editing && v.editor.text === v.resultText(), 'Edit result opens the merged text');
      type(v.editor.ta, v.editor.text.replace('FIVE local\nFIVE remote', 'five by hand'));
      await v.save();
      await wait(300);
      ok(new TextDecoder().decode(await readBytes(output)).includes('four\r\nfive by hand\r\nsix'), 'a hand-edited result is what gets saved');
      App.closeTab(t);
      // no base at all: everything that differs is a conflict, nothing crashes
      await App.openMerge({ base: '', local, remote, output });
      ok(App.active.kind === 'merge' && App.view.counts().conflicts >= 1, 'a merge without a base still opens');
      App.closeTab(App.active);
      App.activate(tab);
    });

    await section('preferences', async () => {
      key(',', { ctrlKey: true });
      ok(App.active.kind === 'prefs', 'Ctrl+, opens the preferences');
      for (const b of Array.from(document.querySelectorAll('.prefs-nav button'))) { b.click(); ok(document.querySelector('.prefs-wrap').textContent.length > 50, 'preferences page "' + b.textContent.trim() + '" renders'); }
      Prefs.set('theme', 'dark');
      ok(document.documentElement.dataset.theme === 'dark', 'dark theme applies');
      Prefs.set('theme', 'light');
      ok(document.documentElement.dataset.theme === 'light', 'light theme applies');
      Prefs.set('fontSize', 15);
      ok(getComputedStyle(document.documentElement).getPropertyValue('--fs').trim() === '15px' || document.documentElement.style.cssText.includes('15'), 'font size applies');
      key('0', { ctrlKey: true });
      ok(Prefs.data.fontSize === 12, 'Ctrl+0 resets the text size');
      key(',', { ctrlKey: true });
      ok(App.active.kind !== 'prefs' && !App.tabs.some((x) => x.kind === 'prefs'), 'Ctrl+, again closes them');
      for (const k of Object.keys(prefs0)) if (k !== 'recent') Prefs.set(k, prefs0[k]);
      App.activate(tab);
    });

    await section('tabs and shortcuts', async () => {
      const n = App.tabs.length;
      key('t', { ctrlKey: true });
      ok(App.tabs.length === n + 1 && App.active.view === 'input' && App.active !== tab, 'Ctrl+T opens a new tab');
      key('Tab', { ctrlKey: true, shiftKey: true });
      ok(App.active === App.tabs[App.tabs.length - 2], 'Ctrl+Shift+Tab goes to the previous tab');
      key('Tab', { ctrlKey: true });
      ok(App.active === App.tabs[App.tabs.length - 1], 'Ctrl+Tab goes to the next tab');
      key('w', { ctrlKey: true });
      ok(App.tabs.length === n, 'Ctrl+W closes the tab');
      App.activate(tab);
      key('f', { ctrlKey: true });
      ok(!!App.view.findBar, 'Ctrl+F opens find');
      key('Escape');
      key('s', { ctrlKey: true });
      ok(!!document.querySelector('.overlay .modal') && document.querySelector('.overlay').textContent.includes('Patch'), 'Ctrl+S opens the export dialog');
      key('t', { ctrlKey: true });
      ok(App.tabs.length === n, 'shortcuts do nothing while a dialog is open');
      document.querySelector('.overlay .modal-head button').click();
      ok(!document.querySelector('.overlay'), 'the dialog closes');
    });

    await section('a dropped file without a path is read from its content', async () => {
      const t = App.addTab(null, true);
      await handleDrop(t, 'right', { files: [new File(['dropped\ntext\n'], 'dropped.txt')] });
      ok(t.right.text === 'dropped\ntext\n' && t.right.name === 'dropped.txt', 'drop fills the side it was dropped on', JSON.stringify(t.right.text));
      App.closeTab(t);
      App.activate(tab);
    });

    await section('large files', async () => {
      const t = App.addTab(null, true);
      const n = 120000;
      const L = new Array(n), R = [];
      for (let i = 0; i < n; i++) { L[i] = 'row ' + i + ' value ' + (i * 7919 % 1000) + ' lorem ipsum'; if (i % 50 === 7) R.push('changed ' + i); else if (i % 97 !== 3) R.push(L[i]); if (i % 211 === 5) R.push('added ' + i); }
      t.left.text = L.join('\n') + '\n'; t.right.text = R.join('\n') + '\n';
      const t0 = performance.now();
      findDifference(t);
      await idle(t);
      const ms = Math.round(performance.now() - t0);
      ok(!!t.res && ms < 5000, '2 x 120,000 lines compare and show in under 5 s', ms + ' ms');
      lines.push('      (2 x 120,000 lines, ' + t.res.blocks.length / 6 + ' changes: ' + ms + ' ms from "Find difference" to the result on screen, engine ' + t.res.ms + ' ms)');
      const dv = App.view.dv;
      ok(dv.scroller.querySelectorAll('[data-i]').length < 2000, 'only the visible part is rendered', dv.scroller.querySelectorAll('[data-i]').length);
      dv.scroller.scrollTop = dv.scroller.scrollHeight;
      await wait(250);
      ok(dv.scroller.textContent.includes('row ' + (n - 1) + ' '), 'scrolling to the end shows the last line');
      key('ArrowDown', { altKey: true });
      await wait(150);
      ok(t.sel !== -1 && !!App.view.mergeBar, 'changes can be navigated');
      const t1 = performance.now();
      mergeBlock(t, 'right');
      await idle(t);
      ok(performance.now() - t1 < 4000, 'merging one change recompares in reasonable time', Math.round(performance.now() - t1) + ' ms');
      App.view.setOpt('hideUnchanged', true);
      await wait(200);
      ok(dv.scroller.querySelectorAll('.fold').length > 0 || App.view.dv.scroller.querySelectorAll('.fold').length > 0, 'unchanged lines fold');
      App.closeTab(t);
      App.activate(tab);
    });

    await section('launch options', async () => {
      const n = App.tabs.length;
      await openPaths([pa, pb], { layout: 'unified', hideUnchanged: true, ignoreCase: true, ignoreWhitespace: true, algorithm: 'PATIENCE', precision: 'word', context: 1, title: 'My title' });
      const t = App.active;
      await idle(t);
      ok(App.tabs.length === n + 1 && t.opts.layout === 'unified' && t.opts.hideUnchanged && t.opts.ignoreCase && t.opts.ignoreWhitespace && t.opts.algorithm === 'patience' && t.opts.precision === 'word' && t.opts.context === 1,
        'options given with a launch apply to that comparison', JSON.stringify(t.opts));
      ok(document.querySelector('#tabs .tab.active').textContent.includes('My title'), 'and its title is on the tab');
      ok(t.res.blocks.length / 6 === 1, 'ignore case is in effect', t.res.blocks.length / 6);
      ok(tab.opts.layout === 'split' && Prefs.data.layout === prefs0.layout, 'other tabs and the preferences are untouched');
      App.closeTab(t);
      await openPaths([pa, pb], { algorithm: 'nonsense', precision: 'nonsense', context: -4, layout: 'sideways' });
      const u = App.active;
      ok(u.opts.algorithm === Prefs.data.algorithm && u.opts.precision === Prefs.data.precision && u.opts.context === null && u.opts.layout === Prefs.data.layout, 'invalid values are ignored', JSON.stringify(u.opts));
      App.closeTab(u);
      App.activate(tab);
    });

    await section('real-time editor: only what changed is redrawn; the caret stays put', async () => {
      App.activate(tab);
      await idle(tab);
      App.view.setOpt('realtime', true);
      await wait(60);
      const right = App.view.rt.right;
      const keptLine = right.lineEls[7], side = App.view.sideBody.firstChild;
      type(right.ta, B.replace('gamma', 'GAMMA'));
      await idle(tab);
      await wait(60);
      ok(right.lineEls[7] === keptLine && right.lineEls[2].classList.contains('d-add'), 'after typing, untouched lines are not drawn again and the edited one is marked');
      ok(App.view.sideBody.firstChild === side, 'the sidebar is left alone while typing');
      // merging a change into the editor that has the caret keeps the caret on its line
      right.ta.focus();
      const at = right.ta.value.indexOf('theta') + 2;
      right.ta.setSelectionRange(at, at);
      App.view.select(0, false);
      mergeBlock(tab, 'right');
      await idle(tab);
      ok(right.ta.selectionStart === right.ta.value.indexOf('theta') + 2, 'the caret stays on its line and column when a change is merged in', right.ta.selectionStart + ' vs ' + (right.ta.value.indexOf('theta') + 2));
      undo(tab);
      await idle(tab);
      type(right.ta, B);
      await idle(tab);
      App.view.setOpt('realtime', false);
      await idle(tab);
    });

    await section('undo keeps texts and file names together', async () => {
      App.view.select(0, false);
      mergeBlock(tab, 'right');
      await idle(tab);
      swapSides(tab);
      await idle(tab);
      undo(tab);
      await idle(tab);
      ok(tab.left.name === 'a.txt' && tab.left.text === A && tab.right.name === 'b.txt' && tab.right.text === B, 'merge, swap, undo: back to the two files as they were', [tab.left.name, tab.right.name].join(','));
      redo(tab);
      await idle(tab);
      ok(tab.left.name === 'b.txt' && tab.right.name === 'a.txt' && tab.right.text === A, 'redo brings the swapped state back');
      undo(tab);
      await idle(tab);
      // emptying an editor and getting the text back with its own undo keeps the file it belongs to
      editInput(tab);
      const cp = App.view.panes.left.cp;
      tab.left.encoding = 'utf-16le'; tab.left.eol = '\r\n';
      type(cp.ta, '');
      ok(tab.left.name === '' && tab.left.encoding === 'utf-8', 'an emptied pane is a new text');
      type(cp.ta, A);
      ok(tab.left.name === 'a.txt' && tab.left.encoding === 'utf-16le' && tab.left.eol === '\r\n', 'if the old text comes straight back, so do its file name, encoding and line ends', [tab.left.name, tab.left.encoding].join(','));
      tab.left.encoding = 'utf-8'; tab.left.eol = '\n';
      ok(cp.ta.spellcheck === false, 'the editors do not spell-check code');
      findDifference(tab);
      await idle(tab);
    });

    await section('one comparison at a time, the tab in front first', async () => {
      const slow = App.addTab(null, true);
      const junk = (k) => Array.from({ length: 2600 }, (_, i) => 'q' + ((i * 7919 + k * 31) % 9973) + ' ' + ((i * 104729 + k) % 7919)).join('\n') + '\n';
      slow.left.text = junk(1); slow.right.text = junk(2);
      slow.opts.algorithm = 'lcs';
      findDifference(slow);
      await wait(150);
      ok(slow.computing, 'a long comparison is running');
      const quick = App.addTab(null, true);
      quick.left.text = 'a\n'; quick.right.text = 'b\n';
      const t0 = performance.now();
      findDifference(quick);
      await idle(quick);
      ok(performance.now() - t0 < 1500 && !!quick.res, 'a comparison in the tab in front does not wait for one in the background', Math.round(performance.now() - t0) + ' ms');
      ok(!slow.computing, 'the one in the background was stopped');
      App.activate(slow);
      ok(slow.computing, 'and starts again when its tab is shown');
      App.closeTab(slow);
      ok(!Engine.cur, 'closing a tab stops its comparison');
      App.closeTab(quick);
      App.activate(tab);
      await idle(tab);
    });

    await section('dialogs take the keyboard', async () => {
      key('s', { ctrlKey: true });
      const ov = document.querySelector('.overlay');
      ok(!!ov && ov.contains(document.activeElement) && document.activeElement.textContent === 'Export', 'the dialog\'s main button has the focus', document.activeElement && document.activeElement.textContent);
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      ok(!document.querySelector('.overlay'), 'Escape closes a dialog');
    });

    await section('saving says what it changed', async () => {
      let next = null;
      Files.saveDialog = async () => next;
      const t = App.addTab(null, true);
      const mixed = await writeBytes('mixed-eol.txt', new TextEncoder().encode('one\r\ntwo\nthree\r\nfour\r\n'));
      await loadPath(t, 'left', mixed);
      ok(t.left.eolKind === 'mixed' && t.left.eol === '\r\n', 'mixed line ends are recognised');
      next = dir + '/mixed-out.txt'; await grant(next);
      await saveSide(t, 'left');
      ok(new TextDecoder().decode(await readBytes(next)) === 'one\r\ntwo\r\nthree\r\nfour\r\n' && toasts().some((x) => x.includes('mixed line ends')), 'they are saved in one style, and the user is told', toasts().join(' | '));
      const cp = await writeBytes('cp1252-in.txt', new Uint8Array([0x63, 0x61, 0x66, 0xE9, 0x0A]));
      await loadPath(t, 'left', cp);
      t.left.text = 'café → tea\n';
      next = dir + '/cp1252-out.txt'; await grant(next);
      await saveSide(t, 'left');
      ok(sameBytes(await readBytes(next), new TextEncoder().encode('café → tea\n')) && toasts().some((x) => x.includes('UTF-8')) && t.left.encoding === 'utf-8', 'a character Windows-1252 cannot hold: saved as UTF-8, and the user is told');
      Files.saveDialog = realSaveDialog;
      App.closeTab(t);
      App.activate(tab);
    });

    await section('merge: things that must not go wrong silently', async () => {
      const output = dir + '/m2-out.txt'; await grant(output);
      // the final newline is merged like any other change
      let base = await writeText('m2-base.txt', 'a\nb\n'), local = await writeText('m2-local.txt', 'a\nb\n'), remote = await writeText('m2-remote.txt', 'a\nB');
      await App.openMerge({ base, local, remote, output });
      ok(App.view.counts().conflicts === 0 && App.view.resultText() === 'a\nB', 'only remote dropped the final newline: the result has none', JSON.stringify(App.view.resultText()));
      App.closeTab(App.active);
      // a version that cannot be read is an error, not an empty file
      await App.openMerge({ base, local: dir + '/no-such-file.txt', remote, output });
      let v = App.view;
      ok(!!App.active.merge.failed && v.saveBtn.disabled && v.body.textContent.includes('could not be read'), 'an unreadable version stops the merge instead of counting as "deleted"', v.body.textContent.slice(0, 80));
      await v.save();
      ok(!App.active.saved, 'and nothing can be saved from it');
      App.closeTab(App.active);
      ok(!document.querySelector('.overlay'), 'closing it needs no confirmation');
      // closing a merge with decisions made asks first
      local = await writeText('m2-local2.txt', 'a\nLOCAL\n'); remote = await writeText('m2-remote2.txt', 'a\nREMOTE\n');
      await App.openMerge({ base, local, remote, output });
      const t = App.active;
      Array.from(document.querySelectorAll('.mg-chunk.conflict .seg button')).find((b) => b.textContent === 'Local').click();
      key('w', { ctrlKey: true });
      ok(App.tabs.includes(t) && !!document.querySelector('.overlay .modal') && document.activeElement.textContent === 'Keep working', 'Ctrl+W on a merge with a decision made asks, with the safe answer in focus');
      document.activeElement.click();
      ok(App.tabs.includes(t) && !document.querySelector('.overlay'), '"Keep working" keeps it');
      App.view.cancel();
      Array.from(document.querySelectorAll('.overlay .modal-foot button')).find((b) => /Discard/.test(b.textContent)).click();
      ok(!App.tabs.includes(t), '"Discard and close" closes it');
      // a very long one-sided change is not drawn line by line
      const big = Array.from({ length: 3000 }, (_, i) => 'line ' + i);
      base = await writeText('m3-base.txt', 'start\nend\n'); local = await writeText('m3-local.txt', 'start\n' + big.join('\n') + '\nend\n'); remote = await writeText('m3-remote.txt', 'start\nend\n');
      await App.openMerge({ base, local, remote, output });
      v = App.view;
      const drawn = v.body.querySelectorAll('.mg-line').length;
      ok(drawn < 400 && !!v.body.querySelector('.mg-chunk .fold') && v.resultText().split('\n').length === 3003, 'a 3000-line change shows its start and end; the result still has every line', drawn + ' lines drawn');
      v.body.querySelector('.mg-chunk .fold').click();
      ok(v.body.querySelectorAll('.mg-line').length > 3000, 'the rest appears on request');
      App.closeTab(App.active);
      App.activate(tab);
    });

    await section('find with line wrap off; selection in the unified layout; Markdown fences', async () => {
      const t = App.addTab(null, true);
      t.left.text = 'short\n' + 'x'.repeat(600) + ' needle here\nend\n'; t.right.text = 'short\n' + 'x'.repeat(600) + ' needle there\nend\n';
      findDifference(t);
      await idle(t);
      App.view.setOpt('nowrap', true);
      await wait(120);
      App.view.toggleFind(true);
      type(App.view.findInput, 'needle');
      await wait(400);
      ok(App.view.dv.hbar.scrollLeft > 0, 'the view scrolls sideways to a match that is out of sight', App.view.dv.hbar.scrollLeft);
      App.view.toggleFind(false);
      App.view.setOpt('nowrap', false);
      App.view.setOpt('layout', 'unified');
      await wait(80);
      const sc = App.view.dv.scroller;
      sc.dataset.sel = 'l';
      const added = sc.querySelector('.row.u .side.r .code');
      ok(!!added && getComputedStyle(added).userSelect !== 'none', 'unified layout: added lines can be selected together with the rest');
      App.view.setOpt('layout', 'split');
      await wait(80);
      App.view.dv.scroller.dataset.sel = 'l';
      const other = App.view.dv.scroller.querySelector('.row:not(.u) .side.r .code');
      ok(!!other && getComputedStyle(other).userSelect === 'none', 'split layout: a selection stays on its side');
      App.closeTab(t);
      App.activate(tab);
      const st = Highlighter.scan('markdown', ['~~~~', '```', 'code', '~~~', '~~~~', 'prose', '```js', 'x', '```', 'prose']);
      ok(st[2] !== 0 && st[4] !== 0 && st[5] === 0 && st[7] !== 0 && st[9] === 0, 'Markdown: a fence is closed only by a matching fence', Array.from(st).join(','));
    });

    await section('recent files and history', async () => {
      const tmp = window.__utTemp;
      if (tmp) {
        await grant(tmp);
        await Files.write(tmp, new TextEncoder().encode('temporary\n'));
        const before = Prefs.data.recent.slice();
        await openPaths([tmp, pb]);
        ok(!Prefs.data.recent.some((p) => p.toLowerCase().includes('differ-uitest-temp')), 'a file from the temp folder is not listed as recent', Prefs.data.recent.join(' ; '));
        ok(App.active.left.text === 'temporary\n', 'but it opens like any other');
        await idle(App.active);
        App.closeTab(App.active);
        Prefs.set('recent', before);
      }
      const t = App.addTab(null, true);
      t.left.text = 'history check ' + Date.now() + '\n'; t.right.text = 'other\n';
      const n = History.list.length;
      findDifference(t);
      await idle(t);
      await until(() => History.list.length === n + 1, 2000);
      ok(History.list.length === n + 1 && History.list[0].id === t.histId, 'a new comparison is in the history as soon as it has been compared');
      // only one side given: Format JSON still works
      t.left.text = '{"b":1,"a":2}'; t.right.text = '';
      App.view.syncPanes && App.view.syncPanes();
      transformTab(t, 'formatJson', 'Format JSON');
      ok(t.left.text === '{\n  "a": 2,\n  "b": 1\n}\n' && t.right.text === '', 'Format JSON with one side empty formats the other', JSON.stringify(t.left.text));
      await idle(t);
      App.closeTab(t);
      App.activate(tab);
      await idle(tab);
    });

    await section('session: save', async () => {
      const t1 = App.addTab(null, true);
      t1.left.text = MARK + ' one\na\n'; t1.right.text = MARK + ' one\nB\n'; t1.left.name = 'left-name.txt';
      findDifference(t1);
      await idle(t1);
      App.view.setOpt('algorithm', 'histogram'); await idle(t1);
      App.view.setOpt('layout', 'unified');
      App.view.setOpt('ignoreCase', true); await idle(t1);
      const t2 = App.addTab(null, true);
      t2.left.text = MARK + ' two\n';
      App.view.syncFromTab();
      App.openPrefs();
      App.activate(t1);
      App.closeTab(tab);
      await Session.saveNow();
      const data = await KV.get('session');
      const texts = [];
      for (const x of data ? data.tabs : []) texts.push(await KV.get(x.left.textKey));
      ok(texts.some((x) => x && x.startsWith(MARK + ' one')) && texts.some((x) => x && x.startsWith(MARK + ' two')), 'the session is stored');
      // typing in one tab does not write the other tabs' texts again
      const real = KV.set, keys = [];
      KV.set = (k, v) => { keys.push(k); return real.call(KV, k, v); };
      t1.right.text += 'x';
      await Session.saveNow();
      KV.set = real;
      t1.right.text = t1.right.text.slice(0, -1);
      await Session.saveNow();
      ok(keys.length === 2 && keys.includes('session') && keys.some((k) => k.endsWith(':right')), 'a save writes only the text that changed', keys.join(','));
    });
  }

  // leave the dev profile as it was found
  for (const it of History.list.filter((x) => !hist0.has(x.id))) { KV.del('hist:' + it.id); }
  History.list = History.list.filter((x) => hist0.has(x.id));
  await KV.set('hist-index', History.list);
  for (const k of Object.keys(prefs0)) Prefs.set(k, prefs0[k]);
  Files.saveDialog = realSaveDialog;

  await wait(300);
  window.removeEventListener('error', onErr);
  window.removeEventListener('unhandledrejection', onErr);
  ok(errors.length === 0, 'no script errors during the run', errors.slice(0, 5).join(' || '));
  try { await writeText('report-' + phase + '.txt', lines.join('\n') + '\n'); } catch (e) { /* the summary below still tells */ }
  window.__utDone = pass + ' ' + fail;
})();
