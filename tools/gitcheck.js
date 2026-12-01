// Dev helper for tools/gitcheck.sh: for every file pair in window.__gcPairs and
// every line-level algorithm, writes the hunks our engine finds to
// <dir>/ours_<name>_<algorithm>.txt, one "l0,count r0,count" per line (the form
// gitcheck.sh reduces git's hunk headers to). window.__gcDone is set at the end.
(async () => {
  const dir = window.__gcDir, out = [];
  try {
    for (const name of window.__gcPairs) {
      const paths = [dir + '/' + name + '_a.txt', dir + '/' + name + '_b.txt'];
      for (const p of paths) await Host.json('dev-grant', { path: p });
      const a = await Files.read(paths[0]), b = await Files.read(paths[1]);
      const L = DiffEngine.splitLines(a.text).lines, R = DiffEngine.splitLines(b.text).lines;
      for (const algorithm of ['patience', 'histogram', 'myers', 'minimal']) {
        const res = DiffEngine.diffLines(L, R, { algorithm });
        const hunks = [];
        let l = 0, r = 0, k = 0;
        while (k < res.rows) {
          if (res.type[k] === DiffEngine.ROW_EQUAL) { l++; r++; k++; continue; }
          const l0 = l, r0 = r;
          while (k < res.rows && res.type[k] !== DiffEngine.ROW_EQUAL) { if (res.li[k] !== -1) l++; if (res.ri[k] !== -1) r++; k++; }
          hunks.push(l0 + ',' + (l - l0) + ' ' + r0 + ',' + (r - r0));
        }
        const file = dir + '/ours_' + name + '_' + algorithm + '.txt';
        await Host.json('dev-grant', { path: file });
        await Files.write(file, new TextEncoder().encode(hunks.length ? hunks.join('\n') + '\n' : ''));
      }
    }
    window.__gcDone = 'ok';
  } catch (e) { window.__gcDone = 'error: ' + e.message; }
})();
