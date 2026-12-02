// Engine self-tests. Run with:  Differ.exe --dev-ui ui --run-tests report.txt
'use strict';
(async () => {
  const D = DiffEngine;
  const log = [];
  let pass = 0, fail = 0;
  const ok = (cond, name, detail) => {
    if (cond) pass++;
    else { fail++; log.push('FAIL: ' + name + (detail ? ' :: ' + detail : '')); }
  };
  const section = (s) => log.push('--- ' + s);

  // deterministic PRNG
  let seed = 12345;
  const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  const rint = (n) => Math.floor(rnd() * n);

  function lcsLen(a, b) {
    const n = a.length, m = b.length;
    let prev = new Int32Array(m + 1), cur = new Int32Array(m + 1);
    for (let i = 1; i <= n; i++) {
      for (let j = 1; j <= m; j++) cur[j] = a[i - 1] === b[j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], cur[j - 1]);
      [prev, cur] = [cur, prev];
    }
    return prev[m];
  }
  const kept = (a, ca) => { const o = []; for (let i = 0; i < a.length; i++) if (!ca[i]) o.push(a[i]); return o; };
  const same = (x, y) => x.length === y.length && x.every((v, i) => v === y[i]);
  const count = (c) => c.reduce((s, v) => s + v, 0);

  try {
    // ---------------------------------------------------------------- Myers
    section('diffInts: validity + optimality on random inputs');
    let subopt = 0, invalid = 0;
    for (let t = 0; t < 4000; t++) {
      const n = rint(40), m = rint(40), alpha = 1 + rint(6);
      const a = Int32Array.from({ length: n }, () => rint(alpha));
      const b = Int32Array.from({ length: m }, () => rint(alpha));
      const ca = new Uint8Array(n), cb = new Uint8Array(m);
      D.diffInts(a, n, b, m, ca, cb);
      if (!same(kept(a, ca), kept(b, cb))) invalid++;
      if (count(ca) + count(cb) !== n + m - 2 * lcsLen(a, b)) subopt++;
    }
    ok(invalid === 0, 'diffInts valid', invalid + ' invalid');
    ok(subopt === 0, 'diffInts optimal', subopt + ' suboptimal');

    section('diffIds: validity + optimality (edit-like inputs)');
    invalid = 0; subopt = 0;
    for (let t = 0; t < 1500; t++) {
      const n = 20 + rint(200);
      const a = Array.from({ length: n }, () => rint(30));
      const b = [];
      for (let i = 0; i < n; i++) {
        const r = rnd();
        if (r < 0.1) continue;                         // delete
        if (r < 0.2) b.push(rint(40));                 // insert before
        b.push(r > 0.92 ? rint(40) : a[i]);            // maybe change
      }
      const A = Int32Array.from(a), B = Int32Array.from(b);
      const ca = new Uint8Array(A.length), cb = new Uint8Array(B.length);
      D.diffIds(A, B, ca, cb, 41);
      if (!same(kept(A, ca), kept(B, cb))) invalid++;
      if (count(ca) + count(cb) !== A.length + B.length - 2 * lcsLen(A, B)) subopt++;
    }
    ok(invalid === 0, 'diffIds valid', invalid + ' invalid');
    ok(subopt === 0, 'diffIds optimal', subopt + ' suboptimal');

    // ----------------------------------------------------------- splitLines
    section('splitLines');
    const sl = (t) => D.splitLines(t);
    ok(same(sl('').lines, []) && !sl('').finalNewline, 'empty');
    ok(same(sl('a').lines, ['a']) && !sl('a').finalNewline, 'single no newline');
    ok(same(sl('a\n').lines, ['a']) && sl('a\n').finalNewline && sl('a\n').eol === 'lf', 'single newline');
    ok(same(sl('a\r\nb\r\n').lines, ['a', 'b']) && sl('a\r\nb\r\n').eol === 'crlf', 'crlf');
    ok(same(sl('a\rb').lines, ['a', 'b']) && sl('a\rb').eol === 'cr', 'cr');
    ok(same(sl('a\n\nb').lines, ['a', '', 'b']), 'blank line');
    ok(same(sl('\n').lines, ['']) && sl('\n').finalNewline, 'only newline');
    ok(same(sl('a\r\nb\nc\r').lines, ['a', 'b', 'c']) && sl('a\r\nb\nc\r').eol === 'mixed', 'mixed');
    ok(D.joinLines(sl('x\r\ny\r\n').lines, '\r\n', true) === 'x\r\ny\r\n', 'join roundtrip');

    // ------------------------------------------------------------ diffLines
    section('diffLines: row model consistency');
    const words = ['alpha', 'beta', 'gamma', 'delta', '  indent', '', '}', '{', 'return x;', 'foo(bar)', 'if (a) {', 'else'];
    let bad = 0;
    for (let t = 0; t < 800; t++) {
      const n = rint(60);
      const L = Array.from({ length: n }, () => words[rint(words.length)] + (rnd() < 0.3 ? rint(5) : ''));
      const R = [];
      for (let i = 0; i < n; i++) {
        const r = rnd();
        if (r < 0.12) continue;
        if (r < 0.24) R.push(words[rint(words.length)] + rint(9));
        R.push(r > 0.85 ? L[i] + ' changed' : L[i]);
      }
      const opts = t % 4 === 1 ? { ignoreWhitespace: true } : t % 4 === 2 ? { ignoreCase: true, ignoreBlankLines: true } : {};
      const res = D.diffLines(L, R, opts);
      const prep = D.makePrep(opts);
      let li = 0, ri = 0, good = true, rem = 0, add = 0;
      for (let r = 0; r < res.rows; r++) {
        const ty = res.type[r];
        if (res.li[r] !== -1) { if (res.li[r] !== li++) good = false; }
        if (res.ri[r] !== -1) { if (res.ri[r] !== ri++) good = false; }
        if (ty === D.ROW_EQUAL && (res.li[r] === -1 || res.ri[r] === -1 || prep.key(L[res.li[r]]) !== prep.key(R[res.ri[r]]))) good = false;
        if (ty === D.ROW_REMOVED && (res.li[r] === -1 || res.ri[r] !== -1)) good = false;
        if (ty === D.ROW_ADDED && (res.ri[r] === -1 || res.li[r] !== -1)) good = false;
        if ((ty === D.ROW_CHANGED || ty === D.ROW_REPLACED) && (res.li[r] === -1 || res.ri[r] === -1)) good = false;
        if (ty !== D.ROW_EQUAL && ty !== D.ROW_IGNORED) { if (res.li[r] !== -1) rem++; if (res.ri[r] !== -1) add++; }
      }
      if (li !== L.length || ri !== R.length) good = false;
      if (rem !== res.removed || add !== res.added) good = false;
      // blocks must cover exactly the differing rows and carry correct line ranges
      let covered = 0;
      for (let b = 0; b < res.blocks.length; b += 6) {
        const [rs, re, l0, l1, r0, r1] = res.blocks.subarray(b, b + 6);
        covered += re - rs;
        let cl = 0, cr = 0;
        for (let r = rs; r < re; r++) {
          if (res.type[r] === D.ROW_EQUAL || res.type[r] === D.ROW_IGNORED) good = false;
          if (res.li[r] !== -1) { if (res.li[r] !== l0 + cl) good = false; cl++; }
          if (res.ri[r] !== -1) { if (res.ri[r] !== r0 + cr) good = false; cr++; }
        }
        if (cl !== l1 - l0 || cr !== r1 - r0) good = false;
      }
      let differing = 0;
      for (let r = 0; r < res.rows; r++) if (res.type[r] !== D.ROW_EQUAL && res.type[r] !== D.ROW_IGNORED) differing++;
      if (covered !== differing) good = false;
      if (!good) bad++;
    }
    ok(bad === 0, 'row model consistent', bad + ' bad');

    section('diffLines: expectations');
    {
      const L = ['a', 'b', 'c'], R = ['a', 'x', 'c'];
      const res = D.diffLines(L, R, {});
      ok(res.rows === 3 && res.type[1] !== D.ROW_EQUAL && res.li[1] === 1 && res.ri[1] === 1, 'single replace pairs up');
      ok(res.removed === 1 && res.added === 1 && res.blocks.length === 6, 'stats 1/1');
    }
    {
      const res = D.diffLines(['a', 'b'], ['a', 'b'], {});
      ok(res.blocks.length === 0 && res.removed === 0 && res.added === 0, 'identical');
    }
    {
      const res = D.diffLines([], ['a', 'b'], {});
      ok(res.rows === 2 && res.added === 2 && res.type[0] === D.ROW_ADDED, 'empty left');
    }
    {
      const res = D.diffLines(['  foo( 1 )'], ['foo(1)'], { ignoreWhitespace: true });
      ok(res.blocks.length === 0 && res.type[0] === D.ROW_EQUAL, 'ignore whitespace');
      const res2 = D.diffLines(['  foo( 1 )'], ['foo(1)'], {});
      ok(res2.blocks.length === 6, 'whitespace matters by default');
    }
    {
      const res = D.diffLines(['Hello World'], ['hello world'], { ignoreCase: true });
      ok(res.blocks.length === 0, 'ignore case');
    }
    {
      const res = D.diffLines(['say “hi” – ok'], ['say "hi" - ok'], { ignoreQuotes: true, ignoreDashes: true });
      ok(res.blocks.length === 0, 'ignore quotes + dashes');
    }
    {
      const res = D.diffLines(['build 1234 done', 'x'], ['build 9876 done', 'x'], { ignoreRules: ['/\\d+/'] });
      ok(res.blocks.length === 0, 'regex ignore rule');
      const res2 = D.diffLines(['v1.2-beta'], ['v1.2'], { ignoreRules: ['-beta'] });
      ok(res2.blocks.length === 0, 'literal ignore rule');
    }
    {
      const res = D.diffLines(['a', '', 'b'], ['a', 'b'], { ignoreBlankLines: true });
      ok(res.blocks.length === 0 && res.removed === 0, 'ignore blank lines');
    }
    {
      // similar lines should be paired even when their position inside the block differs
      const L = ['start', 'const tax = subtotal * RATE;', 'return subtotal + tax - discount;', 'end'];
      const R = ['start', 'const shipping = 5;', 'const tax = subtotal * NEW_RATE;', 'return subtotal + tax + shipping - discount;', 'end'];
      const res = D.diffLines(L, R, {});
      let pairedTax = false, pairedReturn = false;
      for (let r = 0; r < res.rows; r++) {
        if (res.li[r] === 1 && res.ri[r] === 2 && res.type[r] === D.ROW_CHANGED) pairedTax = true;
        if (res.li[r] === 2 && res.ri[r] === 3 && res.type[r] === D.ROW_CHANGED) pairedReturn = true;
      }
      ok(pairedTax && pairedReturn, 'similarity pairing');
    }
    {
      // an inserted function should not swallow the closing brace of the previous one
      const L = ['function a() {', '  return 1;', '}', '', 'function c() {', '  return 3;', '}'];
      const R = ['function a() {', '  return 1;', '}', '', 'function b() {', '  return 2;', '}', '', 'function c() {', '  return 3;', '}'];
      const res = D.diffLines(L, R, {});
      const addedIdx = [];
      for (let r = 0; r < res.rows; r++) if (res.type[r] === D.ROW_ADDED) addedIdx.push(res.ri[r]);
      ok(same(addedIdx, [4, 5, 6, 7]), 'indent heuristic places block', JSON.stringify(addedIdx));
    }

    // ------------------------------------------------------------ algorithms
    section('algorithms: valid diffs, minimal is optimal, same line matches as git');
    {
      const listed = D.ALGORITHMS.map((x) => x.id);
      ok(same(listed, ['smart', 'patience', 'histogram', 'myers', 'lcs']), 'algorithm list', listed.join(','));
      const algos = listed.concat('minimal');   // fewest changed lines: understood, not listed
      const badBy = {}, extraBy = {};
      for (const id of algos) { badBy[id] = 0; extraBy[id] = 0; }
      const pool = ['{', '}', '', 'return x;', 'foo();', 'bar(1);', 'if (a) {', 'else {', 'x++;', 'unique'];
      for (let t = 0; t < 500; t++) {
        const n = 5 + rint(70);
        const L = Array.from({ length: n }, (_, i) => (rnd() < 0.35 ? pool[rint(pool.length - 1)] : 'line ' + rint(40)));
        const R = [];
        for (let i = 0; i < n; i++) {
          const r = rnd();
          if (r < 0.1) continue;
          if (r < 0.2) R.push(rnd() < 0.5 ? pool[rint(pool.length - 1)] : 'new ' + rint(60));
          R.push(r > 0.9 ? L[i] + '!' : L[i]);
        }
        const ids = new Map();
        const idOf = (s) => { let v = ids.get(s); if (v === undefined) { v = ids.size; ids.set(s, v); } return v; };
        const best = L.length + R.length - 2 * lcsLen(L.map(idOf), R.map(idOf));
        for (const id of algos) {
          const res = D.diffLines(L, R, { algorithm: id });
          // rows must replay both texts in order, and "equal" rows must hold equal lines
          let li = 0, ri = 0, good = true, equal = 0;
          for (let r = 0; r < res.rows; r++) {
            if (res.li[r] !== -1 && res.li[r] !== li++) good = false;
            if (res.ri[r] !== -1 && res.ri[r] !== ri++) good = false;
            if (res.type[r] === D.ROW_EQUAL) { equal++; if (L[res.li[r]] !== R[res.ri[r]]) good = false; }
          }
          if (li !== L.length || ri !== R.length) good = false;
          if (!good) badBy[id]++;
          if (L.length + R.length - 2 * equal !== best) extraBy[id]++;
        }
      }
      for (const id of algos) ok(badBy[id] === 0, id + ': valid on random inputs', badBy[id] + ' invalid');
      ok(extraBy.minimal === 0, 'minimal: always the smallest possible diff', extraBy.minimal + ' larger than the LCS');
      ok(extraBy.myers === 0, 'myers: minimal on small inputs', extraBy.myers + ' larger than the LCS');
      log.push('diffs larger than the minimum, out of 500: ' + algos.map((id) => id + ' ' + extraBy[id]).join(', '));
    }
    {
      // Reference cases: the line matches git 2.55 reports for the same inputs
      // (git diff --no-index -U0 --diff-algorithm=...). The larger comparison
      // against git on real files is tools/gitcheck.sh.
      const kept = (A, B, algorithm) => {
        const res = D.diffLines(A, B, { algorithm });
        const out = [];
        for (let r = 0; r < res.rows; r++) if (res.type[r] === D.ROW_EQUAL) out.push(res.li[r] + '=' + res.ri[r]);
        return out.join(' ');
      };
      const cases = [
        // two unique lines swapped around a repeated one: the anchoring algorithms keep one of them, Myers the repeats
        [['U1', 'X', 'X', 'X', 'U2'], ['U2', 'X', 'X', 'X', 'U1'], { histogram: '4=0', patience: '4=0', myers: '1=1 2=2 3=3', minimal: '1=1 2=2 3=3' }],
        [['a', 'b', 'c'], ['c', 'a', 'b'], { histogram: '0=1 1=2', patience: '0=1 1=2', myers: '0=1 1=2', minimal: '0=1 1=2' }],
        [['a1', 'a2', 'B', 'a3', 'C', 'ret', 'D'], ['b1', 'C', 'b2', 'B', 'b3', 'C', 'D', 'B', 'b4'],
          { histogram: '2=3 4=5 6=6', patience: '2=3 4=5 6=6', myers: '2=3 4=5 6=6', minimal: '2=3 4=5 6=6' }],
        // histogram: sliding merges two groups, and the merged group is diffed again
        [['B', 'a3', 'C'], ['C', 'b2', 'B', 'b3', 'C'], { histogram: '0=2 2=4' }],
        [['B', 'a3', 'C', 'ret'], ['C', 'b2', 'B', 'b3', 'C'], { histogram: '2=0' }],
      ];
      let wrong = 0;
      const notes = [];
      for (const [A, B, want] of cases) {
        for (const id of Object.keys(want)) {
          const got = kept(A, B, id);
          if (got !== want[id]) { wrong++; notes.push(id + ' [' + A.join(' ') + '] -> ' + got + ' (git: ' + want[id] + ')'); }
        }
      }
      ok(wrong === 0, 'patience, histogram, myers and minimal keep the lines git keeps', notes.join('; '));
    }
    {
      // Ten blocks of four rewritten lines, separated by blank lines. git's Myers
      // (and patience, which falls back to it) does not anchor on a line as common
      // as the blank one here: one change of 49 lines. --minimal and histogram keep
      // every blank line. The rows must show the same, no more and no fewer matches.
      const A = [], B = [];
      for (let i = 0; i < 10; i++) { for (let q = 1; q <= 4; q++) { A.push('a' + i + '-' + q); B.push('b' + i + '-' + q); } A.push(''); B.push(''); }
      const want = { myers: 1, patience: 1, minimal: 10, histogram: 10 };
      for (const id of Object.keys(want)) {
        const res = D.diffLines(A, B, { algorithm: id });
        let equal = 0;
        for (let r = 0; r < res.rows; r++) if (res.type[r] === D.ROW_EQUAL) equal++;
        ok(equal === want[id], id + ': frequent lines inside a large change, as git treats them', equal + ' kept, git keeps ' + want[id]);
      }
    }
    {
      // patience anchors on unique lines: a moved brace must not drag a unique line out of place
      const L = ['void a() {', '  one();', '}', '', 'void b() {', '  two();', '}'];
      const R = ['void b() {', '  two();', '}', '', 'void a() {', '  one();', '}'];
      for (const id of ['patience', 'histogram', 'smart']) {
        const res = D.diffLines(L, R, { algorithm: id });
        let kept = 0;
        for (let r = 0; r < res.rows; r++) if (res.type[r] === D.ROW_EQUAL) kept++;
        ok(kept >= 3, id + ': keeps a whole function intact when two swap places', kept + ' equal rows');
      }
    }
    {
      // The reported case: with whitespace ignored, "}" and blank lines match exactly
      // and used to act as anchors, leaving the edited signature unpaired.
      const L = ['const tax = subtotal * TAX_RATE;', '  return subtotal + tax - discount;', '}', '',
        'function formatCurrency(amount) {', '  return "$" + amount.toFixed(2);', '}', '', 'class Order {', '  constructor(id, customer) {'];
      const R = ['const tax = subtotal * TAX_RATE;', '', '', '}', '',
        'function formatCurrency(amount, currency = "USD") {', 'class Order {', 'constructor(id, customer) {'];
      for (const o of [{ ignoreWhitespace: true }, {}]) {
        const res = D.diffLines(L, R, o);
        let found = -2, type = -1;
        for (let r = 0; r < res.rows; r++) if (res.li[r] === 4) { found = res.ri[r]; type = res.type[r]; }
        ok(found === 5 && type === D.ROW_CHANGED, 'edited signature pairs with itself' + (o.ignoreWhitespace ? ' (whitespace ignored)' : ''), found + ' type ' + type);
      }
      // the classic algorithms keep their own matches and are not second-guessed
      const res = D.diffLines(L, R, { ignoreWhitespace: true, algorithm: 'minimal' });
      let equal = 0;
      for (let r = 0; r < res.rows; r++) if (res.type[r] === D.ROW_EQUAL) equal++;
      ok(equal === 6, 'minimal keeps every exact match it found', equal + ' equal rows');
    }
    {
      // a statement that merely moved past a brace keeps the brace in place
      const res = D.diffLines(['start();', 'foo(alpha);', '}', '', 'finish();'], ['start();', '}', '', 'foo(beta);', 'finish();'], {});
      let braces = 0;
      for (let r = 0; r < res.rows; r++) if (res.type[r] === D.ROW_EQUAL && res.li[r] === 2) braces++;
      ok(braces === 1, 'two exact structural lines outweigh one loosely similar pair');
    }

    // ------------------------------------------------------- whole-text LCS
    section('lcs: the fewest changed characters across the whole text');
    {
      // What a whole-text result says was changed, and what it keeps on each side.
      const changedChars = (res, L, R) => {
        let c = 0;
        const side = (lines, off, rg, fl) => {
          for (let i = 0; i < lines.length; i++) {
            if (fl[i] & 2) c++;
            if (fl[i] & 1) c += lines[i].length;
            else for (let q = off[i]; q < off[i + 1]; q += 2) c += rg[q + 1] - rg[q];
          }
        };
        side(L, res.inl.lo, res.inl.lr, res.inl.lf);
        side(R, res.inl.ro, res.inl.rr, res.inl.rf);
        return c;
      };
      const keptText = (lines, off, rg, fl) => {
        let s = '';
        for (let i = 0; i < lines.length; i++) {
          const t = lines[i];
          if (!(fl[i] & 1)) {
            let p = 0;
            for (let q = off[i]; q < off[i + 1]; q += 2) { s += t.slice(p, rg[q]); p = rg[q + 1]; }
            s += t.slice(p);
          }
          if (!(fl[i] & 2)) s += '\n';
        }
        return s;
      };
      const codes = (lines) => Array.from(lines.map((x) => x + '\n').join(''), (ch) => ch.charCodeAt(0));
      const rowsOk = (res, L, R) => {
        let li = 0, ri = 0, good = true;
        for (let r = 0; r < res.rows; r++) {
          const ty = res.type[r];
          if (res.li[r] !== -1 && res.li[r] !== li++) good = false;
          if (res.ri[r] !== -1 && res.ri[r] !== ri++) good = false;
          if (ty === D.ROW_EQUAL && L[res.li[r]] !== R[res.ri[r]]) good = false;
          if (ty === D.ROW_REMOVED && (res.li[r] === -1 || res.ri[r] !== -1)) good = false;
          if (ty === D.ROW_ADDED && (res.ri[r] === -1 || res.li[r] !== -1)) good = false;
          if ((ty === D.ROW_CHANGED || ty === D.ROW_REPLACED) && (res.li[r] === -1 || res.ri[r] === -1)) good = false;
          // a line that is drawn as unchanged must not carry changes
          if (ty === D.ROW_EQUAL && (res.inl.lf[res.li[r]] || res.inl.rf[res.ri[r]] ||
              res.inl.lo[res.li[r]] !== res.inl.lo[res.li[r] + 1] || res.inl.ro[res.ri[r]] !== res.inl.ro[res.ri[r] + 1])) good = false;
        }
        return good && li === L.length && ri === R.length;
      };

      const vocab = ['foo', 'bar', 'x', 'return', 'if', '(a)', '{', '}', '  ', ' ', ', ', 'value', '= 1;', 'call();', ''];
      const mkLine = () => { let s = ''; for (let q = rint(5); q >= 0; q--) s += vocab[rint(vocab.length)]; return s; };
      let invalid = 0, subopt = 0, badRows = 0, inexact = 0;
      for (let t = 0; t < 400; t++) {
        const n = rint(14);
        const L = Array.from({ length: n }, mkLine);
        const R = [];
        for (let i = 0; i < n; i++) {
          const r = rnd();
          if (r < 0.1) continue;                                           // line removed
          if (r < 0.2) R.push(mkLine());                                   // line added
          if (r < 0.3 && L[i].length > 2) { const c = 1 + rint(L[i].length - 1); R.push(L[i].slice(0, c)); R.push(L[i].slice(c)); continue; }   // line split
          if (r < 0.4 && R.length) { R[R.length - 1] += L[i]; continue; }  // joined with the line before
          if (r < 0.6) { const c = rint(L[i].length + 1); R.push(L[i].slice(0, c) + vocab[rint(vocab.length)] + L[i].slice(c + rint(3))); continue; }   // edited
          R.push(L[i]);
        }
        const res = D.diffLines(L, R, { algorithm: 'lcs' });
        if (!res.lcs.exact) inexact++;
        if (!rowsOk(res, L, R)) badRows++;
        if (keptText(L, res.inl.lo, res.inl.lr, res.inl.lf) !== keptText(R, res.inl.ro, res.inl.rr, res.inl.rf)) invalid++;
        const a = codes(L), b = codes(R);
        if (changedChars(res, L, R) !== a.length + b.length - 2 * lcsLen(a, b)) subopt++;
      }
      ok(inexact === 0, 'small inputs are compared as a whole', inexact + ' fell back');
      ok(badRows === 0, 'rows replay both texts and mark them consistently', badRows + ' bad');
      ok(invalid === 0, 'what is left unmarked is the same text on both sides', invalid + ' invalid');
      ok(subopt === 0, 'no alignment changes fewer characters', subopt + ' not minimal');

      // a whole new line is marked as that line, not from the middle of its neighbour
      {
        const L = ['    bar();', '    baz();'], R = ['    bar();', '    foo();', '    baz();'];
        const res = D.diffLines(L, R, { algorithm: 'lcs' });
        ok(res.rows === 3 && res.type[0] === D.ROW_EQUAL && res.type[1] === D.ROW_ADDED && res.type[2] === D.ROW_EQUAL && res.inl.rf[1] === 3,
          'an inserted line is one added row', Array.from(res.type).join(',') + ' flags ' + Array.from(res.inl.rf).join(','));
      }
      {
        // ... also when its neighbours changed too and the search itself has to place it
        const L = ['    bar(1);', '    baz();'], R = ['    bar(2);', '    foo();', '    baz(3);'];
        const res = D.diffLines(L, R, { algorithm: 'lcs' });
        ok(res.rows === 3 && res.type[0] === D.ROW_CHANGED && res.type[1] === D.ROW_ADDED && res.type[2] === D.ROW_CHANGED && res.inl.rf[1] === 3 &&
          same(Array.from(D.rowInline(res, 2).r), [8, 9]),
          'an inserted line between edited lines is still one added row', Array.from(res.type).join(',') + ' flags ' + Array.from(res.inl.rf).join(','));
      }
      // the reported shape: an edited line next to an inserted one
      {
        const L = ['function formatCurrency(amount) {', '  return "$" + amount.toFixed(2);', '}'];
        const R = ['function formatCurrency(amount, currency = "USD") {', '  const symbol = SYMBOLS[currency];', '  return symbol + amount.toFixed(2);', '}'];
        const res = D.diffLines(L, R, { algorithm: 'lcs' });
        const d0 = D.rowInline(res, 0);
        ok(res.type[0] === D.ROW_CHANGED && d0.l.length === 0 && same(Array.from(d0.r), [30, 48]),
          'an added parameter is all that is marked in its line', 'l ' + Array.from(d0.l) + ' r ' + Array.from(d0.r));
        let pair = -2;
        for (let r = 0; r < res.rows; r++) if (res.li[r] === 1) pair = res.ri[r];
        ok(pair === 2 && res.type[res.rows - 1] === D.ROW_EQUAL, 'the edited line sits next to its new version, the inserted one stands alone', 'pair ' + pair);
        ok(changedChars(res, L, R) === codes(L).length + codes(R).length - 2 * lcsLen(codes(L), codes(R)), 'and the total is the minimum');
      }
      // a line broken in two: only the break and the new indentation are changes
      {
        const L = ['foo(a, b)'], R = ['foo(a,', '    b)'];
        const res = D.diffLines(L, R, { algorithm: 'lcs' });
        ok(changedChars(res, L, R) === 4, 'splitting a line costs the line break and the indentation', changedChars(res, L, R) + ' characters');
        ok(res.rows === 2 && res.li[0] === 0 && res.ri[0] === 0 && res.type[0] === D.ROW_CHANGED && (res.inl.rf[0] & 2) === 2 && !(res.inl.rf[1] & 1),
          'the first half stays with the original line and shows the new line break');
      }
      // line-based algorithms see two changed lines here; the whole-text one sees two characters
      {
        const L = ['alpha beta', 'gamma delta'], R = ['alpha Xbeta', 'gamma deltaY'];
        const res = D.diffLines(L, R, { algorithm: 'lcs' });
        ok(changedChars(res, L, R) === 2 && res.type[0] === D.ROW_CHANGED && res.type[1] === D.ROW_CHANGED, 'single inserted characters', changedChars(res, L, R) + '');
      }
      // word precision: whole words
      {
        const L = ['the quick brown fox'], R = ['the quick red fox'];
        const res = D.diffLines(L, R, { algorithm: 'lcs', precision: 'word' });
        const d = D.rowInline(res, 0);
        ok(res.lcs.unit === 'word' && same(Array.from(d.l), [10, 15]) && same(Array.from(d.r), [10, 13]), 'word precision marks whole words', Array.from(d.l) + ' / ' + Array.from(d.r));
        const ch = D.rowInline(D.diffLines(L, R, { algorithm: 'lcs' }), 0);
        ok(same(Array.from(ch.l), [10, 11, 12, 15]) && same(Array.from(ch.r), [11, 13]), 'character precision keeps the shared letter', Array.from(ch.l) + ' / ' + Array.from(ch.r));
      }
      // ignore options
      {
        const res = D.diffLines(['a  =  1;', 'B = 2;'], ['a = 1;', 'b = 2;'], { algorithm: 'lcs', ignoreWhitespace: true, ignoreCase: true });
        ok(res.blocks.length === 0 && res.rows === 2, 'ignored whitespace and case are no changes');
        const res2 = D.diffLines(['x', '', 'y'], ['x', 'y'], { algorithm: 'lcs', ignoreBlankLines: true });
        ok(res2.blocks.length === 0 && res2.type[1] === D.ROW_IGNORED, 'a removed blank line can be ignored');
      }
      // identical texts, empty sides
      {
        const res = D.diffLines(['a', 'b'], ['a', 'b'], { algorithm: 'lcs' });
        ok(res.rows === 2 && res.blocks.length === 0 && res.lcs.exact, 'identical texts');
        const res2 = D.diffLines([], ['a', 'b'], { algorithm: 'lcs' });
        ok(res2.rows === 2 && res2.added === 2 && res2.inl.rf[0] === 3, 'everything added');
        const res3 = D.diffLines(['a'], [], { algorithm: 'lcs' });
        ok(res3.rows === 1 && res3.removed === 1 && res3.type[0] === D.ROW_REMOVED, 'everything removed');
        const res4 = D.diffLines([], [], { algorithm: 'lcs' });
        ok(res4.rows === 0, 'both empty');
      }
      // surrogate pairs stay whole
      {
        const res = D.diffLines(['a\u{1F600}b'], ['a\u{1F601}b'], { algorithm: 'lcs' });
        const d = D.rowInline(res, 0);
        ok(same(Array.from(d.l), [1, 3]) && same(Array.from(d.r), [1, 3]), 'astral characters are one unit', Array.from(d.l) + ' / ' + Array.from(d.r));
      }
      // Texts too different for one exact run: identical lines become anchors,
      // the result stays valid, and it arrives in reasonable time.
      {
        let xs = 2463534242;   // xorshift: the texts must really be unrelated
        const xr = (k) => { xs ^= xs << 13; xs ^= xs >>> 17; xs ^= xs << 5; return (xs >>> 0) % k; };
        const mk = (salt) => Array.from({ length: 700 }, (_, i) => (i % 9 === 0 ? 'anchor line number ' + i : Array.from({ length: 60 }, () => String.fromCharCode(97 + xr(26))).join('') + salt));
        const L = mk('l'), R = mk('r');
        const t0 = performance.now();
        const res = D.diffLines(L, R, { algorithm: 'lcs' });
        const ms = performance.now() - t0;
        let anchors = 0;
        for (let r = 0; r < res.rows; r++) if (res.type[r] === D.ROW_EQUAL) anchors++;
        ok(!res.lcs.exact, 'very different texts fall back to anchored blocks');
        ok(rowsOk(res, L, R) && keptText(L, res.inl.lo, res.inl.lr, res.inl.lf) === keptText(R, res.inl.ro, res.inl.rr, res.inl.rf), 'the fallback result is valid');
        ok(anchors === 78, 'identical lines are kept as anchors', anchors + ' equal rows');
        ok(ms < 8000, 'the fallback is bounded in time', Math.round(ms) + ' ms');
        log.push('lcs fallback, 2 x 39k characters of unrelated text: ' + Math.round(ms) + ' ms');
      }
      // a realistic edit of a large text is exact and quick
      {
        const L = Array.from({ length: 6000 }, (_, i) => '    value[' + i + '] = compute(' + (i * 7) + ', "' + words[i % words.length] + '");');
        const R = L.slice();
        for (let i = 13; i < R.length; i += 97) R[i] = R[i].replace('compute', 'evaluate');
        R.splice(3000, 0, '    // inserted', '    extra();');
        R.splice(100, 5);
        const t0 = performance.now();
        const res = D.diffLines(L, R, { algorithm: 'lcs' });
        const ms = performance.now() - t0;
        ok(res.lcs.exact && rowsOk(res, L, R), 'a large text with scattered edits is compared as a whole');
        ok(ms < 3000, 'and quickly', Math.round(ms) + ' ms');
        log.push('lcs exact, 2 x 6000 lines (' + codes(L).length + ' characters), ' + res.blocks.length / 6 + ' changes: ' + Math.round(ms) + ' ms, work ' + D.stats.lcsWork);
      }
    }

    // ------------------------------------------- layout of unrelated changes
    section('diffLines: unrelated removed/added lines share rows from the top');
    {
      const shape = (res) => {
        const T = { [D.ROW_EQUAL]: '=', [D.ROW_REMOVED]: '-', [D.ROW_ADDED]: '+', [D.ROW_CHANGED]: '~', [D.ROW_REPLACED]: 'R', [D.ROW_IGNORED]: 'i' };
        let o = '';
        for (let r = 0; r < res.rows; r++) o += T[res.type[r]];
        return o;
      };
      // 3 removed, 5 added, nothing in common: 5 rows, not 8
      let res = D.diffLines(['keep one', 'alpha beta', 'gamma delta', 'epsilon', 'keep two'],
        ['keep one', '1234567', 'xyz xyz xyz', 'QWERTY', 'zzzz zzzz', '0000 1111', 'keep two'], {});
      ok(shape(res) === '=RRR++=', '3 removed / 5 added -> 5 rows', shape(res));
      ok(res.li[1] === 1 && res.ri[1] === 1 && res.li[3] === 3 && res.ri[3] === 3 && res.ri[4] === 4, 'paired from the top, in order');
      ok(res.removed === 3 && res.added === 5 && res.blocks.length === 6, 'counts are still per line');
      // 4 removed, 1 added
      res = D.diffLines(['keep one', 'alpha beta', 'gamma delta', 'epsilon', 'omega psi', 'keep two'], ['keep one', '1234567', 'keep two'], {});
      ok(shape(res) === '=R---=', '4 removed / 1 added -> 4 rows', shape(res));
      // a blank line against text also shares the row
      res = D.diffLines(['keep one', '', 'keep two'], ['keep one', 'something new here', 'keep two'], {});
      ok(shape(res) === '=R=', 'blank line vs text shares a row', shape(res));
      // a genuinely edited line in the middle still pairs with its counterpart; leftovers align above and below it
      res = D.diffLines(['top', 'alpha beta', 'gamma delta', 'const total = price * quantity;', 'omega psi', 'end'],
        ['top', '1234567', 'const total = price * qty;', 'QWERTY', 'zzzz zzzz', 'end'], {});
      ok(shape(res) === '=R-~R+=', 'leftovers align around a real pair', shape(res));
      ok(res.li[3] === 3 && res.ri[3] === 2, 'the edited line keeps its counterpart');
      // the patch is unaffected by how rows are laid out
      const L2 = ['a', 'b1', 'b2', 'c'], R2 = ['a', 'x1', 'x2', 'x3', 'c'];
      const p = D.unifiedPatch(L2, R2, D.diffLines(L2, R2, {}), { leftFinalNewline: true, rightFinalNewline: true });
      ok(p.includes('-b1\n-b2\n+x1\n+x2\n+x3\n'), 'patch keeps removals before additions', JSON.stringify(p));
    }

    // -------------------------------------------- alignment of edited blocks
    section('diffLines: edited blocks stay together');
    const pairsOf = (res) => {
      const o = [];
      for (let r = 0; r < res.rows; r++) if (res.li[r] !== -1 && res.ri[r] !== -1) o.push(res.li[r] + ':' + res.ri[r]);
      return o.join(' ');
    };
    {
      // Original is indented; the changed text lost its indentation and gained a
      // method. With whitespace significant almost no line matches exactly, yet
      // every line must still sit opposite its counterpart.
      const L = [
        'class Order {', '  constructor(id) {', '    this.id = id;', '    this.items = [];', '  }', '',
        '  addItem(item) {', '    this.items.push(item);', '  }', '',
        '  getTotal() {', '    return total(this.items, 0);', '  }', '}',
      ];
      const R = [
        'class Order {', 'constructor(id) {', 'this.id = id;', 'this.items = [];', 'this.createdAt = Date.now();', '}', '',
        'addItem(item) {', 'this.items.push(item);', '}', '',
        'removeItem(sku) {', 'this.items = this.items.filter((i) => i.sku !== sku);', '}', '',
        'getTotal(discount) {', 'return total(this.items, discount);', '}', '}',
      ];
      const strict = D.diffLines(L, R, {}), loose = D.diffLines(L, R, { ignoreWhitespace: true });
      ok(pairsOf(strict) === pairsOf(loose), 'same pairing with and without "hide whitespace"', pairsOf(strict) + '  vs  ' + pairsOf(loose));
      const find = (res, l) => { for (let r = 0; r < res.rows; r++) if (res.li[r] === l) return res.ri[r]; return -2; };
      ok(find(strict, 6) === 7 && find(strict, 7) === 8 && find(strict, 10) === 15, 'methods pair with themselves', [find(strict, 6), find(strict, 7), find(strict, 10)].join(','));
      const added = [];
      for (let r = 0; r < strict.rows; r++) if (strict.type[r] === D.ROW_ADDED) added.push(strict.ri[r]);
      ok(same(added, [4, 11, 12, 13, 14]), 'inserted method shown as one clean block', JSON.stringify(added));
    }
    const block = (k, v) => ['function f' + k + '(a, b) {', '  const ' + v + k + ' = a + ' + k + ';', '  if (' + v + k + ' > b) {',
      '    return ' + v + k + ' * 2;', '  }', '  return b - ' + k + ';', '}', ''];
    const scenario = (blocks, edit) => {
      // returns { L, R, want } where want[i] is the right line that left line i corresponds to (-1 = deleted)
      const L = [], R = [], want = [];
      for (let k = 0; k < blocks; k++) {
        const src = block(k, 'x');
        if (k === Math.floor(blocks / 5)) for (const s of block(9000 + k, 'x')) R.push(edit(s, -1));   // inserted block
        const dropped = k === Math.floor(blocks * 3 / 5);
        for (let q = 0; q < src.length; q++) {
          L.push(src[q]);
          if (dropped) { want.push(-1); continue; }
          want.push(R.length);
          R.push(edit(q === 1 && k === Math.floor(blocks * 4 / 5) ? src[q].replace('a +', 'a * 3 +') : src[q], k));
        }
      }
      return { L, R, want };
    };
    const mismatches = (res, sc) => {
      // blank lines and lone braces are interchangeable, so only lines with content are judged
      const got = new Int32Array(sc.L.length).fill(-1);
      for (let r = 0; r < res.rows; r++) if (res.li[r] !== -1) got[res.li[r]] = res.ri[r];
      let bad = 0;
      for (let i = 0; i < sc.L.length; i++) if (/\w/.test(sc.L[i]) && got[i] !== sc.want[i]) bad++;
      return bad;
    };
    // renames something on every line that has content, so no such line survives unchanged
    const editAll = (s) => s.replace(/x(\d)/g, 'value$1').replace(/^function f/, 'function fn_').replace('return b - ', 'return b + 1 - ');
    for (const [name, blocks, edit, limit] of [
      ['re-indented, small', 12, (s) => (s ? '    ' + s : s), 300],
      ['re-indented, large', 600, (s) => (s ? '\t' + s : s), 3000],
      ['some lines edited in every block', 600, (s) => s.replace(/x(\d)/g, 'value$1'), 3000],
      ['every line edited, small', 12, editAll, 300],
      ['every line edited, large', 600, editAll, 3000],
      ['every line edited, very large', 5000, editAll, 8000],
    ]) {
      const sc = scenario(blocks, edit);
      const t0 = performance.now();
      const res = D.diffLines(sc.L, sc.R, {});
      const ms = performance.now() - t0;
      const bad = mismatches(res, sc);
      log.push(`${name}: ${sc.L.length} lines, ${bad} misaligned, ${ms.toFixed(0)} ms`);
      ok(bad === 0, name + ': every line opposite its counterpart', bad + ' misaligned');
      ok(ms < limit, name + ': fast enough', ms.toFixed(0) + ' ms');
      if (blocks >= 600 && edit === editAll) ok(D.stats.bandCells > 0 && D.stats.bandRefused === 0, name + ': used the banded alignment', JSON.stringify(D.stats));
    }

    {
      // Two captures of the same log: every line differs (timestamps, ids), a
      // chunk was inserted and another one dropped. No line matches exactly.
      const verbs = ['GET', 'POST', 'PUT', 'DELETE'], paths = ['/api/items', '/api/users', '/login', '/health', '/api/orders', '/static/app.js', '/api/search'];
      const users = ['alice', 'bob', 'carol', 'dave', 'erin'], levels = ['INFO', 'INFO', 'INFO', 'WARN', 'DEBUG'];
      const line = (k, t0, idBase) => {
        const h = (k * 2654435761) >>> 0;
        const sec = t0 + k * 3;
        return `2026-12-01T${String(10 + Math.floor(sec / 3600) % 10)}:${String(Math.floor(sec / 60) % 60).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')} ${levels[h % 5]} ` +
          `${verbs[(h >> 3) % 4]} ${paths[(h >> 5) % 7]} user=${users[(h >> 9) % 5]} req=${idBase + k * 7} took=${(h >> 12) % 400}ms`;
      };
      const N = 3000, L = [], R = [], want = [];
      for (let k = 0; k < N; k++) {
        L.push(line(k, 0, 100000));
        if (k === 1000) for (let q = 0; q < 150; q++) R.push(line(50000 + q, 7, 900000));
        if (k >= 2000 && k < 2040) { want.push(-1); continue; }
        want.push(R.length);
        R.push(line(k, 7, 500000));
      }
      const t0 = performance.now();
      const res = D.diffLines(L, R, {});
      const ms = performance.now() - t0;
      const got = new Int32Array(N).fill(-1);
      let equalRows = 0;
      for (let r = 0; r < res.rows; r++) { if (res.li[r] !== -1) got[res.li[r]] = res.ri[r]; if (res.type[r] === D.ROW_EQUAL) equalRows++; }
      let off = 0;
      for (let i = 0; i < N; i++) if (got[i] !== want[i]) off++;
      log.push(`log capture, every line differs: ${N} lines, ${off} misaligned, ${ms.toFixed(0)} ms`);
      ok(equalRows === 0, 'log scenario really has no identical lines', equalRows + ' equal rows');
      ok(off <= 12, 'log lines pair with their counterparts despite timestamps and ids', off + ' misaligned');
    }

    // ----------------------------------------------------------- inlineDiff
    section('inlineDiff');
    const strip = (s, ranges) => { let o = '', p = 0; for (let i = 0; i < ranges.length; i += 2) { o += s.slice(p, ranges[i]); p = ranges[i + 1]; } return o + s.slice(p); };
    const hl = (s, ranges) => { const o = []; for (let i = 0; i < ranges.length; i += 2) o.push(s.slice(ranges[i], ranges[i + 1])); return o.join('|'); };
    bad = 0;
    const alphabet = 'abc de_f(1,2); XY=z "q" ';
    for (let t = 0; t < 3000; t++) {
      let a = '';
      for (let i = rint(50); i > 0; i--) a += alphabet[rint(alphabet.length)];
      let b = '';
      for (let i = 0; i < a.length; i++) {
        const r = rnd();
        if (r < 0.08) continue;
        if (r < 0.16) b += alphabet[rint(alphabet.length)];
        b += a[i];
      }
      for (const mode of ['char', 'word', 'smart']) {
        const d = D.inlineDiff(a, b, mode, null);
        if (strip(a, d.l) !== strip(b, d.r)) bad++;
        for (let i = 2; i < d.l.length; i += 2) if (d.l[i] <= d.l[i - 1]) bad++;
        for (let i = 2; i < d.r.length; i += 2) if (d.r[i] <= d.r[i - 1]) bad++;
      }
    }
    ok(bad === 0, 'inline reconstruct property', bad + ' bad');
    {
      const a = 'const TAX_RATE = 0.08;', b = 'const TAX_RATE = 0.0825;';
      const d = D.inlineDiff(a, b, 'smart', null);
      ok(d.l.length === 0 && hl(b, d.r) === '25', 'smart: number extension', hl(a, d.l) + ' / ' + hl(b, d.r));
      const w = D.inlineDiff(a, b, 'word', null);
      ok(hl(a, w.l) === '08' && hl(b, w.r) === '0825', 'word mode', hl(a, w.l) + ' / ' + hl(b, w.r));
      const c = D.inlineDiff(a, b, 'char', null);
      ok(c.l.length === 0 && hl(b, c.r) === '25', 'char mode', hl(b, c.r));
    }
    {
      const a = 'subtotal += item.price * item.quantity;', b = 'subtotal += item.price * item.qty;';
      const d = D.inlineDiff(a, b, 'smart', null);
      ok(hl(a, d.l) === 'quantity' && hl(b, d.r) === 'qty', 'smart: dissimilar word replaced whole', hl(a, d.l) + ' / ' + hl(b, d.r));
    }
    {
      const a = 'function calculateTotal(items, discount) {', b = 'function calculateTotal(items, discount = 0) {';
      const d = D.inlineDiff(a, b, 'smart', null);
      ok(d.l.length === 0 && hl(b, d.r).trim() === '= 0', 'smart: inserted default', JSON.stringify(hl(b, d.r)));
    }
    {
      const prep = D.makePrep({ ignoreWhitespace: true });
      const d = D.inlineDiff('foo(a,   b)', 'foo(a, c)', 'smart', prep);
      ok(hl('foo(a,   b)', d.l) === 'b' && hl('foo(a, c)', d.r) === 'c', 'inline ignores whitespace', hl('foo(a,   b)', d.l));
      const prep2 = D.makePrep({ ignoreCase: true });
      const d2 = D.inlineDiff('Hello World', 'hello there', 'word', prep2);
      ok(hl('Hello World', d2.l) === 'World', 'inline ignores case', hl('Hello World', d2.l));
    }
    {
      const d = D.inlineDiff('a😀b', 'a😁b', 'char', null);
      ok(d.l[0] === 1 && d.l[1] === 3, 'surrogate pairs stay whole', Array.from(d.l).join(','));
    }

    // ---------------------------------------------------------------- patch
    section('properties: every algorithm, ignore option and precision, odd shapes included');
    {
      // What must hold for any result, whatever produced it. Returns '' or the first thing that is wrong.
      const checkRows = (L, R, opts) => {
        const res = D.diffLines(L, R, opts);
        const prep = D.makePrep(opts);
        let li = 0, ri = 0, rem = 0, add = 0;
        for (let r = 0; r < res.rows; r++) {
          const ty = res.type[r], i = res.li[r], j = res.ri[r];
          if (i === -1 && j === -1) return 'a row without a line';
          if (i !== -1 && i !== li++) return 'left lines out of order';
          if (j !== -1 && j !== ri++) return 'right lines out of order';
          if (ty === D.ROW_EQUAL && (i === -1 || j === -1 || prep.key(L[i]) !== prep.key(R[j]))) return 'an "equal" row whose lines differ';
          if (ty === D.ROW_REMOVED && (i === -1 || j !== -1)) return 'a "removed" row with a right line';
          if (ty === D.ROW_ADDED && (j === -1 || i !== -1)) return 'an "added" row with a left line';
          if ((ty === D.ROW_CHANGED || ty === D.ROW_REPLACED) && (i === -1 || j === -1)) return 'a "changed" row with one side only';
          const chg = ty !== D.ROW_EQUAL && ty !== D.ROW_IGNORED;
          if (chg) { if (i !== -1) rem++; if (j !== -1) add++; }
          // inline ranges come in pairs, ascending, inside the line
          if (ty === D.ROW_CHANGED || (res.inl && chg)) {
            const d = res.inl ? D.rowInline(res, r) : D.inlineDiff(L[i], R[j], opts.precision || 'smart', prep.any ? prep : null);
            for (const [rg, len] of [[d.l, i === -1 ? 0 : L[i].length], [d.r, j === -1 ? 0 : R[j].length]]) {
              if (rg.length % 2) return 'inline ranges not in pairs';
              for (let k = 0; k < rg.length; k += 2) {
                if (rg[k] < 0 || rg[k] > rg[k + 1] || rg[k + 1] > len || (k && rg[k] < rg[k - 1])) return 'inline range out of order or outside the line';
              }
            }
          }
        }
        if (li !== L.length || ri !== R.length) return 'not every line is in a row';
        if (rem !== res.removed || add !== res.added) return 'removed/added counts do not match the rows';
        let covered = 0, differing = 0, prevEnd = 0;
        for (let b = 0; b < res.blocks.length; b += 6) {
          const [rs, re, l0, l1, r0, r1] = res.blocks.subarray(b, b + 6);
          if (rs < prevEnd || re <= rs || re > res.rows) return 'blocks overlap or are empty';
          prevEnd = re;
          covered += re - rs;
          let cl = 0, cr = 0;
          for (let r = rs; r < re; r++) {
            if (res.type[r] === D.ROW_EQUAL || res.type[r] === D.ROW_IGNORED) return 'a block holds an unchanged row';
            if (res.li[r] !== -1) { if (res.li[r] !== l0 + cl) return 'block line range (left)'; cl++; }
            if (res.ri[r] !== -1) { if (res.ri[r] !== r0 + cr) return 'block line range (right)'; cr++; }
          }
          if (cl !== l1 - l0 || cr !== r1 - r0) return 'block line counts';
        }
        for (let r = 0; r < res.rows; r++) if (res.type[r] !== D.ROW_EQUAL && res.type[r] !== D.ROW_IGNORED) differing++;
        if (covered !== differing) return 'blocks do not cover exactly the changed rows';
        // without ignore options, identical texts have no changes and different texts have some
        if (!prep.any && !opts.ignoreBlankLines && (res.blocks.length === 0) !== same(L, R)) return 'changes reported for identical texts, or none for different ones';
        return '';
      };
      const vocab = ['foo', 'Foo', '  foo', 'foo  bar', 'foo bar', 'say “hi”', 'say "hi"', 'x — y', 'x - y', '', '   ', '\t', 'n = 12', 'n = 345',
        '}', '{', 'return x;', 'İstanbul', 'istanbul', '𝄞 clef', '𝄞 Clef', 'a'.repeat(300) + 'b', 'a'.repeat(300) + 'c', 'if (a) {', 'else'];
      const pickLine = () => vocab[rint(vocab.length)];
      const shapes = [
        () => [[], []], () => [['a'], []], () => [[], ['a']], () => [[''], ['']], () => [['', ''], ['']], () => [[''], ['x']],
        () => [['x', 'x', 'x'], ['x', 'x']], () => [['x'], ['x', 'x', 'x', 'x']], () => [['a', 'b', 'c'], ['c', 'b', 'a']],
        () => { const n = rint(30); return [Array.from({ length: n }, pickLine), Array.from({ length: rint(30) }, pickLine)]; },
        () => {
          const L = Array.from({ length: 5 + rint(60) }, pickLine), R = [];
          for (const x of L) { const r = rnd(); if (r < 0.1) continue; if (r < 0.2) R.push(pickLine()); R.push(r > 0.85 ? x + ' ' + rint(9) : x); }
          return [L, R];
        },
        () => { const L = Array.from({ length: 5 + rint(40) }, pickLine); return [L, L.slice()]; },
        () => { const L = Array.from({ length: 10 + rint(30) }, (_, i) => 'unique left ' + i), R = Array.from({ length: 10 + rint(30) }, (_, i) => 'unique right ' + i); return [L, R]; },
        () => { const L = Array.from({ length: 12 }, pickLine); return [L, L.map((x) => (rnd() < 0.5 ? '    ' + x.toUpperCase() : x))]; },
      ];
      const optSets = [{}, { ignoreWhitespace: true }, { ignoreCase: true }, { ignoreBlankLines: true }, { ignoreQuotes: true, ignoreDashes: true },
        { ignoreRules: ['/\\d+/', 'foo'] }, { ignoreWhitespace: true, ignoreCase: true, ignoreBlankLines: true, ignoreQuotes: true, ignoreDashes: true, ignoreRules: ['/x*/', '/[/'] }];
      const wrong = [];
      let runs = 0;
      for (const algorithm of ['smart', 'patience', 'histogram', 'myers', 'minimal', 'lcs']) {
        for (let o = 0; o < optSets.length; o++) {
          for (let t = 0; t < 36; t++) {
            const [L, R] = shapes[t % shapes.length]();
            const opts = Object.assign({ algorithm, precision: ['smart', 'word', 'char'][t % 3] }, optSets[o]);
            runs++;
            let why;
            try { why = checkRows(L, R, opts); } catch (e) { why = 'threw: ' + e.message; }
            if (why && wrong.length < 6) wrong.push(algorithm + ', options ' + o + ', shape ' + (t % shapes.length) + ': ' + why);
            else if (why) wrong.push('');
          }
        }
      }
      ok(wrong.length === 0, 'row model, counts, blocks and inline ranges are consistent (' + runs + ' comparisons)', wrong.length + ' wrong: ' + wrong.filter(Boolean).join(' || '));
    }
    {
      // three-way merge: taking one version everywhere gives back that version
      const mutate = (X, rate) => { const o = []; for (const s of X) { const r = rnd(); if (r < rate) continue; if (r < rate * 2) o.push('ins' + rint(50)); o.push(r > 1 - rate ? s + '*' : s); } return o; };
      let badL = 0, badR = 0, badB = 0, badBoth = 0, badCover = 0;
      for (let t = 0; t < 500; t++) {
        const B = t % 25 === 0 ? [] : Array.from({ length: rint(50) }, () => ['x', 'y', '', '}', 'line' + rint(20)][rint(5)]);
        const L = t % 31 === 0 ? [] : mutate(B, 0.12), R = t % 37 === 0 ? [] : mutate(B, 0.12);
        const c = D.merge3(B, L, R);
        const all = (v) => c.map((x) => (x.kind === 'same' ? null : v));
        if (!same(D.mergeResult(c, all('local'), B, L, R), L)) badL++;
        if (!same(D.mergeResult(c, all('remote'), B, L, R), R)) badR++;
        if (!same(D.mergeResult(c, all('base'), B, L, R), B)) badB++;
        // chunks are contiguous on all three sides
        let b = 0, l = 0, r = 0;
        for (const x of c) { if (x.base[0] !== b || x.local[0] !== l || x.remote[0] !== r) badCover++; b = x.base[1]; l = x.local[1]; r = x.remote[1]; }
        if (b !== B.length || l !== L.length || r !== R.length) badCover++;
        // a chunk marked "both" or "same" really is the same text on both sides; "local"/"remote" leave the other side as in the base
        for (const x of c) {
          const ls = L.slice(x.local[0], x.local[1]), rs = R.slice(x.remote[0], x.remote[1]), bs = B.slice(x.base[0], x.base[1]);
          if ((x.kind === 'same' || x.kind === 'both') && !same(ls, rs)) badBoth++;
          if (x.kind === 'same' && !same(ls, bs)) badBoth++;
          if (x.kind === 'local' && !same(rs, bs)) badBoth++;
          if (x.kind === 'remote' && !same(ls, bs)) badBoth++;
        }
      }
      ok(badL === 0 && badR === 0 && badB === 0, 'merge: all-local, all-remote and all-base give back local, remote and base', badL + ' / ' + badR + ' / ' + badB);
      ok(badCover === 0 && badBoth === 0, 'merge: chunks are contiguous and their kinds are true', badCover + ' / ' + badBoth);
    }
    {
      // transforms: doing one twice changes nothing more; line-based ones keep the line end style and the final newline
      const texts = ['b\na\n\nc\nb\n', 'B\r\n a \r\n\r\nc\r\n', 'x', '', '\n', 'a\n\n\n', '  z  \n y\n', 'é\nÉ\ne\n'];
      const notes = [];
      for (const key of ['lowercase', 'sortLines', 'trim', 'removeBlankLines', 'dedupeLines']) {
        const fn = D.transforms[key];
        if (!fn) { notes.push(key + ' missing'); continue; }
        for (const t of texts) {
          const once = fn(t);
          if (fn(once) !== once) notes.push(key + ' not idempotent on ' + JSON.stringify(t));
          if (t.includes('\r\n') && once.includes('\n') && !once.includes('\r\n')) notes.push(key + ' lost CRLF on ' + JSON.stringify(t));
          if (once !== '' && t.endsWith('\n') !== once.endsWith('\n')) notes.push(key + ' changed the final newline of ' + JSON.stringify(t));
        }
      }
      ok(notes.length === 0, 'transforms are idempotent and keep line ends', notes.slice(0, 4).join(' || '));
      const sorted = D.splitLines(D.transforms.sortLines('pear\napple\nfig\napple\n')).lines;
      ok(same(sorted, ['apple', 'apple', 'fig', 'pear']), 'sort keeps every line', sorted.join(','));
      ok(D.transforms.dedupeLines('a\nb\na\nc\nb\n') === 'a\nb\nc\n', 'remove duplicates keeps the first of each, in order');
    }

    section('large changed regions (the banded alignment)');
    {
      // Names made of letters only, all different: no looser line key can tell these lines apart any better.
      const name = (i) => { let s = ''; for (let v = i + 26 * 27; v > 0; v = Math.floor(v / 26)) s += String.fromCharCode(97 + (v % 26)); return s; };
      const pairsOf = (res) => { const m = new Map(); for (let r = 0; r < res.rows; r++) if (res.type[r] === D.ROW_CHANGED) m.set(res.li[r], res.ri[r]); return m; };

      // 1. Twelve sections of 200 rewritten lines, a blank line between them: one region of 2412 x 2412
      //    lines, too large for the full table. Every line must still face its own counterpart.
      {
        const L = [], R = [];
        for (let sct = 0; sct < 12; sct++) {
          for (let k = 0; k < 200; k++) { const nm = name(sct * 200 + k); L.push('set ' + nm + ' = alpha(' + nm + ');'); R.push('set ' + nm + ' = gamma(' + nm + ', ' + nm + ');'); }
          L.push(''); R.push('');
        }
        const res = D.diffLines(L, R, {});
        const p = pairsOf(res);
        let right = 0;
        for (let i = 0; i < L.length; i++) if (L[i] !== '' && p.get(i) === i) right++;
        ok(D.stats.bandCells > 0, 'this case goes through the banded alignment', JSON.stringify(D.stats));
        ok(right === 2400, 'rewritten sections: every line faces its counterpart', right + ' of 2400');
      }
      // 2. The same with five lines inserted in the middle of a section: the lines after them still pair up.
      {
        const L = [], R = [];
        for (let sct = 0; sct < 12; sct++) {
          for (let k = 0; k < 200; k++) {
            const nm = name(sct * 200 + k);
            L.push('set ' + nm + ' = alpha(' + nm + ');');
            if (sct === 5 && k === 150) for (let q = 0; q < 5; q++) R.push('brand new line ' + name(90000 + q));
            R.push('set ' + nm + ' = gamma(' + nm + ', ' + nm + ');');
          }
          L.push(''); R.push('');
        }
        const p = pairsOf(D.diffLines(L, R, {}));
        let right = 0;
        for (let i = 0; i < L.length; i++) if (L[i] !== '' && R[p.get(i)] === L[i].replace('alpha(', 'gamma(').replace(');', ', ' + L[i].slice(4, L[i].indexOf(' =')) + ');')) right++;
        ok(right === 2400, 'an insertion inside a large region does not derail the lines after it', right + ' of 2400');
      }
      // 3. Very lopsided: 80 lines against 16,000, each of the 80 edited and far apart on the right.
      {
        const few = Array.from({ length: 80 }, (_, i) => 'the quick ' + name(i) + ' jumps over ' + name(i + 500));
        const many = Array.from({ length: 16000 }, (_, i) => 'filler ' + name(2000 + i) + ' ' + name(40000 + i));
        for (let i = 0; i < 80; i++) many[200 * i + 100] = few[i] + ' edited';
        const res = D.diffLines(few, many, {});
        const p = pairsOf(res);
        let right = 0;
        for (let i = 0; i < 80; i++) if (p.get(i) === 200 * i + 100) right++;
        ok(D.stats.bandCells > 0, 'lopsided block: goes through the banded alignment', JSON.stringify(D.stats));
        ok(right === 80, 'lopsided block: each line finds its edited copy', right + ' of 80');
      }
      // 4. A classic algorithm: 1500 lines re-indented below 150 new ones. The pairing may use looser
      //    keys to line them up, but must not turn any of it into a match the algorithm did not make.
      for (const algorithm of ['myers', 'patience', 'histogram']) {
        const L = Array.from({ length: 1500 }, (_, i) => 'value ' + name(i) + ' = ' + name(i + 7000) + ';');
        const R = Array.from({ length: 150 }, (_, i) => 'new ' + name(50000 + i)).concat(L.map((x) => '    ' + x));
        const res = D.diffLines(L, R, { algorithm });
        const p = pairsOf(res);
        let right = 0, equal = 0;
        for (let i = 0; i < 1500; i++) if (p.get(i) === 150 + i) right++;
        for (let r = 0; r < res.rows; r++) if (res.type[r] === D.ROW_EQUAL) equal++;
        ok(right === 1500 && equal === 0, algorithm + ': a large re-indented block lines up, without gaining matches', right + ' of 1500 paired, ' + equal + ' equal rows');
      }
    }

    section('ignore rules, inline ranges, Format JSON');
    {
      // The line key is the comparison text minus what the mask covers: what makes two lines equal
      // and what the inline diff skips are one and the same thing.
      const lines = ['say “hi” — ok', 'abc', 'ABC abc', 'a1b22c333', '  x  =  1  ', 'İstanbul İ', 'ǅ and ß', 'foo(bar)', '', '"q" \'r\'', 'aXbXc', 'x—y–z'];
      const optSets = [
        { ignoreRules: ['b', 'ac'] }, { ignoreRules: ['/\\d+/', 'x'], ignoreCase: true }, { ignoreWhitespace: true, ignoreRules: ['/\\s*=\\s*/'] },
        { ignoreQuotes: true, ignoreDashes: true, ignoreRules: ['/"[^"]*"/', '-'] }, { ignoreCase: true }, { ignoreCase: true, ignoreWhitespace: true, ignoreRules: ['/a|c/', '/b+/'] },
      ];
      const notes = [];
      for (const o of optSets) {
        const prep = D.makePrep(o);
        for (const s of lines) {
          const { cmp, mask } = prep.inline(s);
          let k = '';
          for (let i = 0; i < cmp.length; i++) if (!mask || !mask[i]) k += cmp[i];
          if (o.ignoreWhitespace) k = k.replace(/\s+/g, '');
          if (cmp.length !== s.length) notes.push('length changed for ' + JSON.stringify(s));
          if (k !== prep.key(s)) notes.push(JSON.stringify(o) + ' on ' + JSON.stringify(s) + ': key ' + JSON.stringify(prep.key(s)) + ', inline ' + JSON.stringify(k));
        }
      }
      ok(notes.length === 0, 'line key and inline comparison text agree for every option', notes.slice(0, 3).join(' || '));
      const cs = D.makePrep({ ignoreCase: true });
      const d = D.inlineDiff('İ ABC q', 'İ abc r', 'smart', cs);
      ok(same(Array.from(d.l), [6, 7]) && same(Array.from(d.r), [6, 7]), 'ignore case still works on a line with a letter whose lower case is longer', Array.from(d.l) + ' / ' + Array.from(d.r));
    }
    {
      // Inline ranges: ascending, not empty, inside the line, never through the middle of a surrogate pair;
      // and Smart never marks more than Word does (it only narrows a changed word down).
      const parts = ['foo', 'bar', 'Baz', ' ', '  ', '(', ')', '=', '42', '𝄞', '😀', 'é', 'x_y', '.', ';', 'value', 'values', 'valve'];
      const mk = () => { let s = ''; for (let k = 0, c = 1 + rint(14); k < c; k++) s += parts[rint(parts.length)]; return s; };
      const marked = (rg) => { let t = 0; for (let k = 0; k < rg.length; k += 2) t += rg[k + 1] - rg[k]; return t; };
      const notes = [];
      for (let t = 0; t < 1500; t++) {
        const a = mk(), b = rnd() < 0.3 ? mk() : a.replace(parts[rint(parts.length)], parts[rint(parts.length)]);
        const byMode = {};
        for (const mode of ['smart', 'word', 'char']) {
          const d = byMode[mode] = D.inlineDiff(a, b, mode, null);
          for (const [rg, s] of [[d.l, a], [d.r, b]]) {
            for (let k = 0; k < rg.length; k += 2) {
              if (rg[k] >= rg[k + 1] || rg[k + 1] > s.length || (k && rg[k] < rg[k - 1])) notes.push(mode + ': bad range in ' + JSON.stringify([a, b]));
              for (const p of [rg[k], rg[k + 1]]) if (p > 0 && p < s.length && (s.charCodeAt(p) & 0xFC00) === 0xDC00 && (s.charCodeAt(p - 1) & 0xFC00) === 0xD800) notes.push(mode + ': range splits a character in ' + JSON.stringify([a, b]));
            }
          }
          // taking the marked parts out of both lines leaves the same text
          const strip = (s, rg) => { let o = '', p = 0; for (let k = 0; k < rg.length; k += 2) { o += s.slice(p, rg[k]); p = rg[k + 1]; } return o + s.slice(p); };
          if (strip(a, d.l) !== strip(b, d.r)) notes.push(mode + ': unmarked parts differ in ' + JSON.stringify([a, b]));
        }
        // Smart narrows changed words down and swallows equal bits of up to 4 characters between changes: it can
        // exceed Word by that much per change and no more (it once marked the whole rest of a line)
        const slack = 4 * (byMode.word.l.length + byMode.word.r.length) / 2;
        if (marked(byMode.smart.l) > marked(byMode.word.l) + slack || marked(byMode.smart.r) > marked(byMode.word.r) + slack) notes.push('smart marks far more than word in ' + JSON.stringify([a, b]));
      }
      ok(notes.length === 0, 'inline ranges are well formed in every precision, and Smart stays close to Word', notes.length + ': ' + notes.slice(0, 3).join(' || '));
      // two long lines with nothing in common: both marked as a whole, quickly
      const junk = (seedChar) => { let s = ''; for (let k = 0; k < 9000; k++) s += String.fromCharCode(seedChar + ((k * 7919 + (k >> 3)) % 23)); return s; };
      const t0 = performance.now();
      const big = D.inlineDiff(junk(65), junk(97), 'char', null);
      const ms = Math.round(performance.now() - t0);
      ok(same(Array.from(big.l), [0, 9000]) && same(Array.from(big.r), [0, 9000]) && ms < 400, 'two long unrelated lines are marked whole without a long wait', ms + ' ms, ' + big.l.length / 2 + ' ranges');
      log.push('inline diff of two unrelated 9k-char lines (gives up): ' + ms + ' ms');
    }
    {
      const F = D.transforms.formatJson;
      ok(F('{"id":12345678901234567890,"x":1.0,"y":1e3,"z":-0.50,"big":0.1234567890123456789}') === '{\n  "big": 0.1234567890123456789,\n  "id": 12345678901234567890,\n  "x": 1.0,\n  "y": 1e3,\n  "z": -0.50\n}\n',
        'Format JSON keeps every digit of a number');
      ok(F(' [ ] ') === '[]\n' && F('{}') === '{}\n' && F('"a\\u0041\\n"') === '"aA\\n"\n' && F('null') === 'null\n' && F('[true,false,null,[],{}]') === '[\n  true,\n  false,\n  null,\n  [],\n  {}\n]\n', 'Format JSON: empty containers, scalars, string escapes');
      ok(F('{"a":1,"a":2,"10":0,"9":0}') === '{\n  "10": 0,\n  "9": 0,\n  "a": 2\n}\n', 'Format JSON: a repeated key keeps its last value; keys sort as text');
      const bad = ['', '{', '{"a":1,}', '[1,]', '{a:1}', "{'a':1}", '01', '1.', '+1', '.5', 'nul', '[1 2]', '{"a" 1}', '"\t"', '"\\x"', '1 2', 'NaN', '{"a":1}}'];
      const accepted = bad.filter((t) => { try { F(t); return true; } catch (e) { return false; } });
      ok(accepted.length === 0, 'Format JSON refuses what is not JSON', 'accepted: ' + accepted.map((x) => JSON.stringify(x)).join(' '));
      // for anything JSON.parse can take without loss, the result means the same as before
      let diff = 0;
      for (let t = 0; t < 300; t++) {
        const gen = (depth) => {
          const r = rint(depth > 3 ? 4 : 7);
          if (r === 0) return rint(1000) - 500;
          if (r === 1) return ['a', 'b\n', 'é"\\', '', '𝄞'][rint(5)];
          if (r === 2) return [true, false, null][rint(3)];
          if (r === 3) return rint(100) / 4;
          if (r === 4) return Array.from({ length: rint(4) }, () => gen(depth + 1));
          const o = {};
          for (let k = 0, c = rint(4); k < c; k++) o[['k', 'key two', 'z', '__proto__x', 'é'][rint(5)] + rint(3)] = gen(depth + 1);
          return o;
        };
        const v = gen(0), text = JSON.stringify(v, null, t % 3);
        if (JSON.stringify(JSON.parse(F(text))) !== JSON.stringify(JSON.parse(text)) && JSON.stringify(Object.keys(JSON.parse(F(text)))) !== undefined) {
          // key order differs by design: compare with keys sorted on both sides
          const norm = (x) => (Array.isArray(x) ? x.map(norm) : x && typeof x === 'object' ? Object.keys(x).sort().map((k) => [k, norm(x[k])]) : x);
          if (JSON.stringify(norm(JSON.parse(F(text)))) !== JSON.stringify(norm(v))) diff++;
        }
        if (F(F(text)) !== F(text)) diff++;
      }
      ok(diff === 0, 'Format JSON: random documents keep their meaning, and formatting twice changes nothing', diff + ' differ');
    }

    section('found by review');
    {
      // a changed part of a word must not take the unchanged rest of the line with it
      const d = D.inlineDiff('test_v1_a = compute(x)', 'test_v22_a = compute(x)', 'smart', null);
      ok(same(Array.from(d.l), [6, 7]) && same(Array.from(d.r), [6, 8]), 'inline: only the changed part of a word is marked', Array.from(d.l) + ' / ' + Array.from(d.r));
      ok(D.transforms.formatJson('{"b":2,"__proto__":{"a":1}}') === '{\n  "__proto__": {\n    "a": 1\n  },\n  "b": 2\n}\n', 'format JSON keeps a "__proto__" key');
      ok(D.transforms.joinLines('  a  \n\n b\r\nc ') === 'a b c', 'join lines');
      // a custom rule sees the same text for the line key and for the inline mask
      const prep = D.makePrep({ ignoreQuotes: true, ignoreRules: ['/"[^"]*"/'] });
      const curly = 'say “hello” now', other = 'say “bye” now';
      const inl = prep.inline(curly);
      ok(prep.key(curly) === prep.key(other) && inl.mask && inl.mask[4] === 1 && inl.mask[10] === 1 && inl.mask[0] === 0, 'ignore rule after quote normalisation masks the same text it removes from the key');
    }

    section('unifiedPatch round trip');
    function applyPatch(L, patch) {
      const out = [];
      const lines = patch.split('\n');
      let src = 0;
      for (let i = 2; i < lines.length; i++) {
        const ln = lines[i];
        const h = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(ln);
        if (h) {
          const lLen = h[2] === undefined ? 1 : +h[2];
          const start = lLen === 0 ? +h[1] : +h[1] - 1;
          while (src < start) out.push(L[src++]);
          continue;
        }
        if (ln === '' && i === lines.length - 1) break;
        if (ln[0] === '\\') continue;
        if (ln[0] === ' ') { if (L[src] !== ln.slice(1)) return null; out.push(L[src++]); }
        else if (ln[0] === '-') { if (L[src] !== ln.slice(1)) return null; src++; }
        else if (ln[0] === '+') out.push(ln.slice(1));
      }
      while (src < L.length) out.push(L[src++]);
      return out;
    }
    bad = 0;
    for (let t = 0; t < 600; t++) {
      const n = rint(80);
      const L = Array.from({ length: n }, () => words[rint(words.length)] + rint(4));
      const R = [];
      for (let i = 0; i < n; i++) {
        const r = rnd();
        if (r < 0.06) continue;
        if (r < 0.12) R.push('new' + rint(100));
        R.push(L[i]);
      }
      const opts = t % 3 === 0 ? { ignoreCase: true, ignoreWhitespace: true } : {};
      const res = D.diffLines(L, R, opts);
      const patch = D.unifiedPatch(L, R, res, { leftFinalNewline: true, rightFinalNewline: true });
      const applied = patch === '' ? L.slice() : applyPatch(L, patch);
      if (!applied || !same(applied, R)) bad++;
    }
    ok(bad === 0, 'patch applies cleanly', bad + ' bad');
    {
      // Byte-exact: the patch, applied the way git does (lines end at LF, a CR
      // before it belongs to the line), turns the left text into the right text
      // whatever the line ends and whether or not the last line has one.
      const applyText = (text, patch) => {
        const src = text === '' ? [] : text.split('\n').map((x, i, all) => (i < all.length - 1 ? x + '\n' : x));
        if (src.length && src[src.length - 1] === '') src.pop();
        const out = [];
        const pl = patch.split('\n');
        let at = 0;
        for (let i = 2; i < pl.length; i++) {
          const ln = pl[i];
          if (ln === '' && i === pl.length - 1) break;
          const h = /^@@ -(\d+)(?:,(\d+))? \+/.exec(ln);
          if (h) { const start = h[2] === '0' ? +h[1] : +h[1] - 1; while (at < start) out.push(src[at++]); continue; }
          const noEol = pl[i + 1] !== undefined && pl[i + 1][0] === '\\';
          const full = ln.slice(1) + (noEol ? '' : '\n');
          if (ln[0] === '\\') continue;
          if (ln[0] === '+') { out.push(full); continue; }
          if (src[at] !== full) return null;
          if (ln[0] === ' ') out.push(full);
          at++;
        }
        while (at < src.length) out.push(src[at++]);
        return out.join('');
      };
      let wrong = 0, cases = 0;
      const notes = [];
      for (let t = 0; t < 400; t++) {
        const n = 1 + rint(40);
        const A = Array.from({ length: n }, () => words[rint(words.length)] + rint(3));
        const B = [];
        for (const x of A) { const r = rnd(); if (r < 0.05) continue; if (r < 0.1) B.push('new' + rint(50)); B.push(x); }
        if (t % 4 === 0) { B.length = 0; B.push(...A); }   // identical lines: only the line ends may differ
        const eolA = t % 3 === 0 ? '\r\n' : '\n', eolB = t % 5 === 0 ? '\r\n' : '\n';
        const ta = A.join(eolA) + (t % 2 ? eolA : ''), tb = B.join(eolB) + (t % 7 < 3 ? eolB : '');
        const opts = t % 6 === 1 ? { algorithm: 'lcs' } : t % 6 === 2 ? { ignoreWhitespace: true, ignoreCase: true } : {};
        const res = D.compute(ta, tb, opts);
        const patch = D.unifiedPatch(D.splitLines(ta).lines, D.splitLines(tb).lines, res, {
          leftFinalNewline: ta.endsWith('\n'), rightFinalNewline: tb.endsWith('\n'), leftCrlf: eolA === '\r\n', rightCrlf: eolB === '\r\n',
        });
        cases++;
        const got = patch === '' ? ta : applyText(ta, patch);
        if (got !== tb) { wrong++; if (notes.length < 3) notes.push('case ' + t); }
      }
      ok(wrong === 0, 'patch reproduces the right text byte for byte (CRLF, LF, missing final newline)', wrong + ' of ' + cases + ' wrong: ' + notes.join(', '));
    }

    // ------------------------------------------------------- three-way merge
    section('merge3');
    {
      const kinds = (c) => c.map((x) => x.kind).join(',');
      const B = ['a', 'b', 'c', 'd', 'e'];
      let L = ['a', 'B2', 'c', 'd', 'e'], R = ['a', 'b', 'c', 'd', 'E2'];
      let c = D.merge3(B, L, R);
      ok(kinds(c) === 'same,local,same,remote', 'independent changes merge', kinds(c));
      ok(same(D.mergeResult(c, null, B, L, R), ['a', 'B2', 'c', 'd', 'E2']), 'merged text takes both changes');
      R = ['a', 'B3', 'c', 'd', 'e'];
      c = D.merge3(B, L, R);
      ok(kinds(c) === 'same,conflict,same', 'different changes to one line conflict', kinds(c));
      ok(same(D.mergeResult(c, null, B, L, R), ['a', '<<<<<<< LOCAL', 'B2', '=======', 'B3', '>>>>>>> REMOTE', 'c', 'd', 'e']), 'unresolved conflict gets markers');
      ok(same(D.mergeResult(c, [null, 'remote', null], B, L, R), ['a', 'B3', 'c', 'd', 'e']), 'choice: remote');
      ok(same(D.mergeResult(c, [null, 'both', null], B, L, R), ['a', 'B2', 'B3', 'c', 'd', 'e']), 'choice: both');
      ok(same(D.mergeResult(c, [null, 'base', null], B, L, R), B), 'choice: base');
      c = D.merge3(B, L, L);
      ok(kinds(c) === 'same,both,same' && same(D.mergeResult(c, null, B, L, L), L), 'identical change on both sides is not a conflict', kinds(c));
      // only the lines really in dispute end up in the conflict
      L = ['a', 'x', 'left', 'z', 'c', 'd', 'e'];
      R = ['a', 'x', 'right', 'z', 'c', 'd', 'e'];
      c = D.merge3(B, L, R);
      const conflict = c.find((x) => x.kind === 'conflict');
      ok(conflict && conflict.local[1] - conflict.local[0] === 1 && L[conflict.local[0]] === 'left', 'conflict is trimmed to the disputed lines', JSON.stringify(c));
      ok(same(D.mergeResult(c, c.map((x) => (x.kind === 'conflict' ? 'local' : null)), B, L, R), L), 'resolving to local reproduces local');
      // insertions at the same spot
      c = D.merge3(['a', 'b'], ['a', 'L1', 'b'], ['a', 'R1', 'b']);
      ok(kinds(c) === 'same,conflict,same', 'competing insertions conflict', kinds(c));
      // deletion on one side, untouched on the other
      c = D.merge3(B, ['a', 'c', 'd', 'e'], B);
      ok(same(D.mergeResult(c, null, B, ['a', 'c', 'd', 'e'], B), ['a', 'c', 'd', 'e']), 'one-sided deletion is kept');
    }
    {
      // properties on random edits
      const mutate = (X, rate) => {
        const o = [];
        for (const s of X) {
          const r = rnd();
          if (r < rate) continue;
          if (r < rate * 2) o.push('ins' + rint(1000));
          o.push(r > 1 - rate ? s + '*' : s);
        }
        return o;
      };
      let bad1 = 0, bad2 = 0, bad3 = 0, bad4 = 0;
      for (let t = 0; t < 400; t++) {
        const B = Array.from({ length: rint(60) }, () => ['x', 'y', '', '}', 'line' + rint(30)][rint(5)]);
        const L = mutate(B, 0.08), R = mutate(B, 0.08);
        if (!same(D.mergeResult(D.merge3(B, L, B), null, B, L, B), L)) bad1++;       // only local changed
        if (!same(D.mergeResult(D.merge3(B, B, R), null, B, B, R), R)) bad2++;       // only remote changed
        const c = D.merge3(B, L, R);
        // choosing local everywhere must give local, choosing remote everywhere must give remote
        if (!same(D.mergeResult(c, c.map((x) => (x.kind === 'same' ? null : 'local')), B, L, R), L)) bad3++;
        if (!same(D.mergeResult(c, c.map((x) => (x.kind === 'same' ? null : 'remote')), B, L, R), R)) bad4++;
      }
      ok(bad1 === 0 && bad2 === 0, 'a one-sided change always merges to that side', bad1 + ' / ' + bad2);
      ok(bad3 === 0 && bad4 === 0, 'chunks cover both sides completely', bad3 + ' / ' + bad4);
    }

    // ----------------------------------------------------------- transforms
    section('transforms');
    ok(D.transforms.sortLines('b\na\nc\n') === 'a\nb\nc\n', 'sort');
    ok(D.transforms.trim('  a  \r\n b\r\n') === 'a\r\nb\r\n', 'trim keeps eol');
    ok(D.transforms.joinLines('a\n  b\nc') === 'a b c', 'join');
    ok(D.transforms.formatJson('{"b":1,"a":[2,{"d":1,"c":2}]}') === '{\n  "a": [\n    2,\n    {\n      "c": 2,\n      "d": 1\n    }\n  ],\n  "b": 1\n}\n', 'format json');
    ok(D.transforms.removeBlankLines('a\n\n \nb\n') === 'a\nb\n', 'remove blank');

    // ---------------------------------------------------------- performance
    section('performance');
    const mk = (n) => Array.from({ length: n }, (_, i) => '    line ' + i + ' value=' + ((i * 7919) % 1013) + (i % 17 === 0 ? ' {' : ';'));
    {
      const L = mk(200000);
      const R = [];
      for (let i = 0; i < L.length; i++) {
        const r = rnd();
        if (r < 0.01) continue;
        if (r < 0.02) R.push('    inserted ' + i);
        R.push(r > 0.985 ? L[i] + ' // edited' : L[i]);
      }
      const lt = L.join('\n'), rt = R.join('\n');
      const t0 = performance.now();
      const res = D.compute(lt, rt, {});
      const ms = performance.now() - t0;
      log.push(`200k lines, ~3% edits: ${ms.toFixed(0)} ms, ${res.blocks.length / 6} blocks, -${res.removed} +${res.added}`);
      ok(ms < 5000, 'large edit-like diff is fast', ms.toFixed(0) + ' ms');
    }
    {
      const L = mk(60000);
      const R = Array.from({ length: 60000 }, (_, i) => 'other ' + ((i * 31) % 5000) + (i % 3 === 0 ? ' line ' + i : ''));
      const t0 = performance.now();
      const res = D.compute(L.join('\n'), R.join('\n'), {});
      const ms = performance.now() - t0;
      log.push(`60k vs 60k unrelated lines: ${ms.toFixed(0)} ms, ${res.blocks.length / 6} blocks`);
      ok(ms < 8000, 'unrelated files are fast', ms.toFixed(0) + ' ms');
    }
    {
      // heavy repetition: the classic slow case for naive Myers
      const pool = ['{', '}', '', '  x++;', '  return;', '  foo();', 'else', '  bar();'];
      const L = Array.from({ length: 80000 }, () => pool[rint(pool.length)]);
      const R = Array.from({ length: 80000 }, () => pool[rint(pool.length)]);
      const t0 = performance.now();
      const res = D.compute(L.join('\n'), R.join('\n'), {});
      const ms = performance.now() - t0;
      log.push(`80k vs 80k highly repetitive random lines: ${ms.toFixed(0)} ms, ${res.blocks.length / 6} blocks`);
      ok(ms < 15000, 'repetitive files finish', ms.toFixed(0) + ' ms');
    }
    {
      const a = 'x'.repeat(3000) + 'abc'.repeat(2000), b = 'abc'.repeat(2000) + 'y'.repeat(3000);
      const t0 = performance.now();
      D.inlineDiff(a, b, 'char', null);
      const ms = performance.now() - t0;
      log.push(`inline char diff of two 9k-char lines: ${ms.toFixed(0)} ms`);
      ok(ms < 1500, 'long line inline diff', ms.toFixed(0) + ' ms');
    }

    if (typeof runHighlightTests === 'function') runHighlightTests(ok, section, log);
  } catch (e) {
    fail++;
    log.push('EXCEPTION: ' + (e && e.stack || e));
  }

  const report = `pass=${pass} fail=${fail}\n` + log.join('\n') + '\n';
  document.body.textContent = report;
  document.body.style.whiteSpace = 'pre';
  document.body.style.fontFamily = 'monospace';
  try { await fetch('/api/test-report', { method: 'POST', body: report }); } catch (e) { /* not in test mode */ }
})();
