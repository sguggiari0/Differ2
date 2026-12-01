// Dev helper for tools/extcheck.sh. In window.__xcDir:
//   for every pair name in window.__xcPairs (<name>_a.txt, <name>_b.txt) it writes the
//   patch Differ would export, once per variant below, to <name>.<variant>.diff;
//   for every name in window.__xcTriples (<name>_base.txt, _local.txt, _remote.txt) it
//   writes the automatic three-way merge to <name>.merged.txt and the number of
//   conflicts to <name>.conflicts.txt.
// window.__xcDone is set at the end.
(async () => {
  const dir = window.__xcDir;
  const read = async (p) => { await Host.json('dev-grant', { path: p }); return Files.read(p); };
  const write = async (p, text) => { await Host.json('dev-grant', { path: p }); await Files.write(p, new TextEncoder().encode(text)); };
  const variants = [
    ['smart', {}],
    ['lcs', { algorithm: 'lcs' }],
    ['histogram', { algorithm: 'histogram' }],
    ['ignore', { ignoreWhitespace: true, ignoreCase: true, ignoreBlankLines: true }],
  ];
  try {
    for (const name of window.__xcPairs) {
      const a = await read(dir + '/' + name + '_a.txt'), b = await read(dir + '/' + name + '_b.txt');
      const L = DiffEngine.splitLines(a.text).lines, R = DiffEngine.splitLines(b.text).lines;
      for (const [id, opts] of variants) {
        const res = DiffEngine.compute(a.text, b.text, opts);
        // the options exportPatch() in app.js passes
        const patch = DiffEngine.unifiedPatch(L, R, res, {
          leftName: 'a/f.txt', rightName: 'b/f.txt',
          leftFinalNewline: a.text.endsWith('\n'), rightFinalNewline: b.text.endsWith('\n'),
          leftCrlf: a.eol === '\r\n', rightCrlf: b.eol === '\r\n',
        });
        await write(dir + '/' + name + '.' + id + '.diff', patch);
      }
    }
    for (const name of window.__xcTriples) {
      const lines = async (side) => DiffEngine.splitLines((await read(dir + '/' + name + '_' + side + '.txt')).text).lines;
      const B = await lines('base'), L = await lines('local'), R = await lines('remote');
      const chunks = DiffEngine.merge3(B, L, R);
      const conflicts = chunks.filter((c) => c.kind === 'conflict').length;
      const out = DiffEngine.mergeResult(chunks, null, B, L, R);
      await write(dir + '/' + name + '.merged.txt', out.length ? out.join('\n') + '\n' : '');
      await write(dir + '/' + name + '.conflicts.txt', conflicts + '\n');
    }
    window.__xcDone = 'ok';
  } catch (e) { window.__xcDone = 'error: ' + e.message; }
})();
