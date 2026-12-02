// Differ - diff engine.
//
// Runs both on the page and inside a Web Worker. Everything here is pure
// computation on strings and typed arrays; there is no DOM access.
//
// Line diff: Myers O(ND) in linear space with the same heuristics git's xdiff
// uses to stay fast on large or very different inputs, followed by git's
// change-block sliding ("indent heuristic") so blocks land where a human
// would put them. Lines inside a changed block are then paired by similarity
// so that edited lines sit next to each other, and paired lines get an inline
// (smart / word / character) diff on demand.
//
// The exception is the 'lcs' algorithm, which compares the two texts
// character by character as a whole (see "whole-text LCS" below).
'use strict';

const DiffEngine = (() => {
  // ------------------------------------------------------------------ Myers

  const LINE_MAX = 0x7fffffff;
  const SNAKE_CNT = 20;
  const K_HEUR = 4;
  const HEUR_MIN_COST = 256;
  const MAX_COST_MIN = 256;
  const MINIMAL_COST = 20000;

  function bogosqrt(n) {
    let i = 1;
    for (; n > 0; n >>>= 2) i <<= 1;
    return i;
  }

  // Marks ca[i] = 1 for every deleted a[i] and cb[j] = 1 for every inserted b[j].
  // With `minimal` the cut-off heuristics stay out of the way and the result is
  // a true shortest edit script (up to MINIMAL_COST edits per sub-problem; with
  // minimal === 2 there is no such cap at all). Without it the heuristics only
  // ever apply to the part of a problem that has not been searched yet: as in
  // xdiff, once a box has been split at a true midpoint, or on the side of a
  // heuristic cut that was explored, the halves are solved exactly.
  // `limit` ({ left }) is an optional work budget, counted in diagonals visited
  // and elements compared. When it runs out the function returns false and the
  // flags are incomplete; otherwise it returns true.
  function diffInts(a, n, b, m, ca, cb, minimal, limit) {
    if (n === 0) { for (let j = 0; j < m; j++) cb[j] = 1; return true; }
    if (m === 0) { for (let i = 0; i < n; i++) ca[i] = 1; return true; }

    const ndiags = n + m + 3;
    const kv = new Int32Array(2 * ndiags + 2);
    const fo = m + 1;            // forward vector offset
    const bo = ndiags + m + 1;   // backward vector offset
    let mxcost = bogosqrt(ndiags);
    if (mxcost < MAX_COST_MIN) mxcost = MAX_COST_MIN;
    const minCost = mxcost < MINIMAL_COST ? MINIMAL_COST : mxcost;
    let si1 = 0, si2 = 0, minLo = 0, minHi = 0, spent = false;

    // Finds a point (si1, si2) that an (almost) optimal path goes through, and
    // says (minLo, minHi) how the two halves are to be solved. needMin: 0 = the
    // heuristics may cut the search short, 1 = exact, 2 = exact whatever it costs.
    function split(off1, lim1, off2, lim2, needMin) {
      const cap = needMin === 2 ? LINE_MAX : (needMin ? minCost : mxcost);
      const exact = needMin || 1;
      const dmin = off1 - lim2, dmax = lim1 - off2;
      const fmid = off1 - off2, bmid = lim1 - lim2;
      const odd = (fmid - bmid) & 1;
      let fmin = fmid, fmax = fmid, bmin = bmid, bmax = bmid;
      let d, i1, i2, prev1, best, dd, v, k;
      kv[fo + fmid] = off1;
      kv[bo + bmid] = lim1;

      for (let ec = 1; ; ec++) {
        let gotSnake = false, work = 0;

        // Extend the forward frontier by one edit.
        if (fmin > dmin) { --fmin; kv[fo + fmin - 1] = -1; } else ++fmin;
        if (fmax < dmax) { ++fmax; kv[fo + fmax + 1] = -1; } else --fmax;
        for (d = fmax; d >= fmin; d -= 2) {
          if (kv[fo + d - 1] >= kv[fo + d + 1]) i1 = kv[fo + d - 1] + 1;
          else i1 = kv[fo + d + 1];
          prev1 = i1;
          i2 = i1 - d;
          while (i1 < lim1 && i2 < lim2 && a[i1] === b[i2]) { i1++; i2++; }
          if (i1 - prev1 > SNAKE_CNT) gotSnake = true;
          work += i1 - prev1 + 1;
          kv[fo + d] = i1;
          if (odd && bmin <= d && d <= bmax && kv[bo + d] <= i1) { si1 = i1; si2 = i2; minLo = minHi = exact; return; }
        }

        // Extend the backward frontier by one edit.
        if (bmin > dmin) { --bmin; kv[bo + bmin - 1] = LINE_MAX; } else ++bmin;
        if (bmax < dmax) { ++bmax; kv[bo + bmax + 1] = LINE_MAX; } else --bmax;
        for (d = bmax; d >= bmin; d -= 2) {
          if (kv[bo + d - 1] < kv[bo + d + 1]) i1 = kv[bo + d - 1];
          else i1 = kv[bo + d + 1] - 1;
          prev1 = i1;
          i2 = i1 - d;
          while (i1 > off1 && i2 > off2 && a[i1 - 1] === b[i2 - 1]) { i1--; i2--; }
          if (prev1 - i1 > SNAKE_CNT) gotSnake = true;
          work += prev1 - i1 + 1;
          kv[bo + d] = i1;
          if (!odd && fmin <= d && d <= fmax && i1 <= kv[fo + d]) { si1 = i1; si2 = i2; minLo = minHi = exact; return; }
        }

        if (limit && (limit.left -= work) < 0) { spent = true; return; }

        // Heuristic 1: the search is getting expensive but we have seen a long
        // run of matches - cut the problem at the most promising diagonal.
        if (gotSnake && !needMin && ec > HEUR_MIN_COST) {
          for (best = 0, d = fmax; d >= fmin; d -= 2) {
            dd = d > fmid ? d - fmid : fmid - d;
            i1 = kv[fo + d];
            i2 = i1 - d;
            v = (i1 - off1) + (i2 - off2) - dd;
            if (v > K_HEUR * ec && v > best && off1 + SNAKE_CNT <= i1 && i1 < lim1 &&
                off2 + SNAKE_CNT <= i2 && i2 < lim2) {
              for (k = 1; a[i1 - k] === b[i2 - k]; k++) {
                if (k === SNAKE_CNT) { best = v; si1 = i1; si2 = i2; break; }
              }
            }
          }
          if (best > 0) { minLo = 1; minHi = 0; return; }

          for (best = 0, d = bmax; d >= bmin; d -= 2) {
            dd = d > bmid ? d - bmid : bmid - d;
            i1 = kv[bo + d];
            i2 = i1 - d;
            v = (lim1 - i1) + (lim2 - i2) - dd;
            if (v > K_HEUR * ec && v > best && off1 < i1 && i1 <= lim1 - SNAKE_CNT &&
                off2 < i2 && i2 <= lim2 - SNAKE_CNT) {
              for (k = 0; a[i1 + k] === b[i2 + k]; k++) {
                if (k === SNAKE_CNT - 1) { best = v; si1 = i1; si2 = i2; break; }
              }
            }
          }
          if (best > 0) { minLo = 0; minHi = 1; return; }
        }

        // Heuristic 2: enough is enough - take the furthest reaching point.
        if (ec >= cap) {
          let fbest = -1, fbest1 = -1;
          for (d = fmax; d >= fmin; d -= 2) {
            i1 = Math.min(kv[fo + d], lim1);
            i2 = i1 - d;
            if (lim2 < i2) { i1 = lim2 + d; i2 = lim2; }
            if (fbest < i1 + i2) { fbest = i1 + i2; fbest1 = i1; }
          }
          let bbest = LINE_MAX, bbest1 = LINE_MAX;
          for (d = bmax; d >= bmin; d -= 2) {
            i1 = Math.max(off1, kv[bo + d]);
            i2 = i1 - d;
            if (i2 < off2) { i1 = off2 + d; i2 = off2; }
            if (i1 + i2 < bbest) { bbest = i1 + i2; bbest1 = i1; }
          }
          if ((lim1 + lim2) - bbest < fbest - (off1 + off2)) { si1 = fbest1; si2 = fbest - fbest1; minLo = 1; minHi = 0; }
          else { si1 = bbest1; si2 = bbest - bbest1; minLo = 0; minHi = 1; }
          if (needMin) minLo = minHi = needMin;   // only our own cost cap gets here in exact mode: stay exact
          return;
        }
      }
    }

    // Divide and conquer with an explicit stack (no recursion depth limits).
    const stack = [0, n, 0, m, minimal === 2 ? 2 : (minimal ? 1 : 0)];
    while (stack.length) {
      const needMin = stack.pop();
      let lim2 = stack.pop(), off2 = stack.pop(), lim1 = stack.pop(), off1 = stack.pop();
      while (off1 < lim1 && off2 < lim2 && a[off1] === b[off2]) { off1++; off2++; }
      while (off1 < lim1 && off2 < lim2 && a[lim1 - 1] === b[lim2 - 1]) { lim1--; lim2--; }
      if (off1 === lim1) { for (let j = off2; j < lim2; j++) cb[j] = 1; continue; }
      if (off2 === lim2) { for (let i = off1; i < lim1; i++) ca[i] = 1; continue; }
      split(off1, lim1, off2, lim2, needMin);
      if (spent) return false;
      const degenerate = si1 < off1 || si1 > lim1 || si2 < off2 || si2 > lim2 ||
        (si1 === off1 && si2 === off2) || (si1 === lim1 && si2 === lim2);
      if (degenerate) {
        // Never expected; still produce a valid (if not minimal) answer.
        for (let i = off1; i < lim1; i++) ca[i] = 1;
        for (let j = off2; j < lim2; j++) cb[j] = 1;
        continue;
      }
      stack.push(si1, lim1, si2, lim2, minHi, off1, si1, off2, si2, minLo);
    }
    return true;
  }

  // Line-level front end, as git's xdiff does it: strips the common head and
  // tail, then drops lines before running Myers on what is left. A line with
  // no counterpart on the other side is changed for certain. A line with very
  // many counterparts ("}", a blank line) says little about where a change
  // belongs, so - unless `minimal` is asked for - it is dropped too when it
  // sits among lines that have none: it then comes out as part of the change
  // around it instead of splitting that change in two.
  // `scratch` lets many calls on sub-ranges share their bookkeeping.
  function makeScratch(idCount) {
    return { inA: new Int32Array(idCount), inB: new Int32Array(idCount), nA: new Int32Array(idCount), nB: new Int32Array(idCount), gen: 0 };
  }
  const MAX_EQLIMIT = 1024, SIMSCAN_WINDOW = 100, KPDIS_RUN = 4;

  // dis[]: 0 = no counterpart, 1 = some, 2 = very many. Should the "very many" line i be dropped?
  function cleanMmatch(dis, i, s, e) {
    if (i - s > SIMSCAN_WINDOW) s = i - SIMSCAN_WINDOW;
    if (e - i > SIMSCAN_WINDOW) e = i + SIMSCAN_WINDOW;
    let rdis0 = 0, rpdis0 = 1;
    for (let r = 1; i - r >= s; r++) {
      const d = dis[i - r];
      if (d === 0) rdis0++; else if (d === 2) rpdis0++; else break;
    }
    if (rdis0 === 0) return false;
    let rdis1 = 0, rpdis1 = 1;
    for (let r = 1; i + r <= e; r++) {
      const d = dis[i + r];
      if (d === 0) rdis1++; else if (d === 2) rpdis1++; else break;
    }
    if (rdis1 === 0) return false;
    rdis1 += rdis0;
    rpdis1 += rpdis0;
    return rpdis1 * KPDIS_RUN < rpdis1 + rdis1;
  }

  function diffIds(a, b, ca, cb, idCount, minimal, scratch, limit) {
    const n = a.length, m = b.length;
    let pre = 0;
    while (pre < n && pre < m && a[pre] === b[pre]) pre++;
    let suf = 0;
    while (suf < n - pre && suf < m - pre && a[n - 1 - suf] === b[m - 1 - suf]) suf++;
    const aEnd = n - suf, bEnd = m - suf;
    if (pre === aEnd) { for (let j = pre; j < bEnd; j++) cb[j] = 1; return true; }
    if (pre === bEnd) { for (let i = pre; i < aEnd; i++) ca[i] = 1; return true; }

    // how often every line occurs on each side (whole inputs, as xdiff counts them)
    const sc = scratch || makeScratch(idCount);
    const gen = ++sc.gen, inA = sc.inA, inB = sc.inB, nA = sc.nA, nB = sc.nB;
    for (let i = 0; i < n; i++) { const id = a[i]; if (inA[id] !== gen) { inA[id] = gen; nA[id] = 0; } nA[id]++; }
    for (let j = 0; j < m; j++) { const id = b[j]; if (inB[id] !== gen) { inB[id] = gen; nB[id] = 0; } nB[id]++; }

    const an = aEnd - pre, bn = bEnd - pre;
    const disA = new Uint8Array(an), disB = new Uint8Array(bn);
    let lim = Math.min(bogosqrt(n), MAX_EQLIMIT);
    for (let x = 0; x < an; x++) {
      const id = a[pre + x], nm = inB[id] === gen ? nB[id] : 0;
      disA[x] = nm === 0 ? 0 : (nm >= lim && !minimal ? 2 : 1);
    }
    lim = Math.min(bogosqrt(m), MAX_EQLIMIT);
    for (let y = 0; y < bn; y++) {
      const id = b[pre + y], nm = inA[id] === gen ? nA[id] : 0;
      disB[y] = nm === 0 ? 0 : (nm >= lim && !minimal ? 2 : 1);
    }

    const ra = new Int32Array(an), ia = new Int32Array(an);
    const rb = new Int32Array(bn), ib = new Int32Array(bn);
    let rn = 0, rm = 0;
    for (let x = 0; x < an; x++) {
      if (disA[x] === 1 || (disA[x] === 2 && !cleanMmatch(disA, x, 0, an - 1))) { ra[rn] = a[pre + x]; ia[rn++] = pre + x; } else ca[pre + x] = 1;
    }
    for (let y = 0; y < bn; y++) {
      if (disB[y] === 1 || (disB[y] === 2 && !cleanMmatch(disB, y, 0, bn - 1))) { rb[rm] = b[pre + y]; ib[rm++] = pre + y; } else cb[pre + y] = 1;
    }
    const rca = new Uint8Array(rn), rcb = new Uint8Array(rm);
    if (!diffInts(ra, rn, rb, rm, rca, rcb, minimal, limit)) return false;
    for (let k = 0; k < rn; k++) if (rca[k]) ca[ia[k]] = 1;
    for (let k = 0; k < rm; k++) if (rcb[k]) cb[ib[k]] = 1;
    return true;
  }

  // Indices of a longest strictly increasing subsequence of `seq`.
  function longestIncreasing(seq) {
    const n = seq.length;
    const tails = [], prev = new Int32Array(n);
    for (let k = 0; k < n; k++) {
      let lo = 0, hi = tails.length;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (seq[tails[mid]] < seq[k]) lo = mid + 1; else hi = mid; }
      prev[k] = lo > 0 ? tails[lo - 1] : -1;
      tails[lo] = k;
    }
    const out = new Array(tails.length);
    for (let t = tails.length - 1, k = tails[t]; t >= 0; t--) { out[t] = k; k = prev[k]; }
    return out;
  }

  // Patience diff, following git's: lines that occur exactly once on both
  // sides of a range are the anchors (the longest chain of them that keeps its
  // order). Matches are grown around every anchor, the stretches between them
  // are handled the same way, and a stretch without any such line goes to Myers.
  function diffPatience(a, b, ca, cb, idCount) {
    const scratch = makeScratch(idCount);
    const cntA = new Int32Array(idCount), cntB = new Int32Array(idCount), posB = new Int32Array(idCount), stamp = new Int32Array(idCount);
    let gen = 0;
    const stack = [0, a.length, 0, b.length];
    while (stack.length) {
      const j1 = stack.pop(), j0 = stack.pop(), i1 = stack.pop(), i0 = stack.pop();
      if (i0 === i1) { for (let j = j0; j < j1; j++) cb[j] = 1; continue; }
      if (j0 === j1) { for (let i = i0; i < i1; i++) ca[i] = 1; continue; }
      gen++;
      for (let i = i0; i < i1; i++) {
        const id = a[i];
        if (stamp[id] !== gen) { stamp[id] = gen; cntA[id] = 0; cntB[id] = 0; }
        cntA[id]++;
      }
      let common = false;
      for (let j = j0; j < j1; j++) {
        const id = b[j];
        if (stamp[id] !== gen) { stamp[id] = gen; cntA[id] = 0; cntB[id] = 0; }
        if (cntA[id]) common = true;
        cntB[id]++;
        posB[id] = j;
      }
      if (!common) {   // nothing in common at all
        for (let i = i0; i < i1; i++) ca[i] = 1;
        for (let j = j0; j < j1; j++) cb[j] = 1;
        continue;
      }
      const ai = [], bj = [];
      for (let i = i0; i < i1; i++) {
        const id = a[i];
        if (cntA[id] === 1 && cntB[id] === 1) { ai.push(i); bj.push(posB[id]); }
      }
      if (ai.length === 0) {
        diffIds(a.subarray(i0, i1), b.subarray(j0, j1), ca.subarray(i0, i1), cb.subarray(j0, j1), idCount, false, scratch);
        continue;
      }
      const chain = longestIncreasing(bj);
      let l1 = i0, l2 = j0;
      for (let c = 0; c <= chain.length; c++) {
        let n1 = i1, n2 = j1;
        if (c < chain.length) {
          n1 = ai[chain[c]];
          n2 = bj[chain[c]];
          while (n1 > l1 && n2 > l2 && a[n1 - 1] === b[n2 - 1]) { n1--; n2--; }
        }
        while (l1 < n1 && l2 < n2 && a[l1] === b[l2]) { l1++; l2++; }
        if (n1 > l1 || n2 > l2) stack.push(l1, n1, l2, n2);
        if (c === chain.length) break;
        while (c + 1 < chain.length && ai[chain[c + 1]] === ai[chain[c]] + 1 && bj[chain[c + 1]] === bj[chain[c]] + 1) c++;
        l1 = ai[chain[c]] + 1;
        l2 = bj[chain[c]] + 1;
      }
    }
  }

  // Histogram diff (the variant git ships): anchors on the common run whose
  // lines are rarest on the left - a unique line if there is one - and repeats
  // on both sides of it. Only when every shared line is very frequent does
  // the range go to Myers.
  const HISTOGRAM_MAX_CHAIN = 64;
  function diffHistogram(a, b, ca, cb, idCount) {
    const scratch = makeScratch(idCount);
    const cnt = new Int32Array(idCount), head = new Int32Array(idCount), stamp = new Int32Array(idCount);
    const next = new Int32Array(a.length);
    let gen = 0;
    const stack = [0, a.length, 0, b.length];
    while (stack.length) {
      const j1 = stack.pop(), j0 = stack.pop(), i1 = stack.pop(), i0 = stack.pop();
      if (i0 === i1) { for (let j = j0; j < j1; j++) cb[j] = 1; continue; }
      if (j0 === j1) { for (let i = i0; i < i1; i++) ca[i] = 1; continue; }
      // occurrences of every left line in this range, chained in ascending order
      gen++;
      for (let i = i1 - 1; i >= i0; i--) {
        const id = a[i];
        if (stamp[id] !== gen) { stamp[id] = gen; cnt[id] = 0; head[id] = -1; }
        cnt[id]++;
        next[i] = head[id];
        head[id] = i;
      }
      let bestLen = 0, bestCnt = HISTOGRAM_MAX_CHAIN + 1, bs1 = 0, bs2 = 0, common = false;
      for (let j = j0; j < j1;) {
        const id = b[j];
        let jNext = j + 1;
        if (stamp[id] !== gen) { j = jNext; continue; }
        common = true;
        if (cnt[id] > bestCnt) { j = jNext; continue; }
        let covered = -1;
        for (let as = head[id]; as !== -1; as = next[as]) {
          if (as < covered) continue;            // inside a run already measured for this line
          let s1 = as, s2 = j, e1 = as + 1, e2 = j + 1, rc = cnt[id];
          while (s1 > i0 && s2 > j0 && a[s1 - 1] === b[s2 - 1]) { s1--; s2--; if (cnt[a[s1]] < rc) rc = cnt[a[s1]]; }
          while (e1 < i1 && e2 < j1 && a[e1] === b[e2]) { if (cnt[a[e1]] < rc) rc = cnt[a[e1]]; e1++; e2++; }
          if (e2 > jNext) jNext = e2;
          if (e1 - s1 > bestLen || rc < bestCnt) { bestLen = e1 - s1; bestCnt = rc; bs1 = s1; bs2 = s2; }
          covered = e1;
        }
        j = jNext;
      }
      if (!common) {
        for (let i = i0; i < i1; i++) ca[i] = 1;
        for (let j = j0; j < j1; j++) cb[j] = 1;
        continue;
      }
      if (bestLen === 0) {
        // only very frequent lines in common: let Myers sort it out
        diffIds(a.subarray(i0, i1), b.subarray(j0, j1), ca.subarray(i0, i1), cb.subarray(j0, j1), idCount, false, scratch);
        continue;
      }
      stack.push(bs1 + bestLen, i1, bs2 + bestLen, j1, i0, bs1, j0, bs2);
    }
  }

  // ------------------------------------------------- change-block sliding

  const MAX_INDENT = 200, MAX_BLANKS = 20, MAX_SLIDING = 100;

  function getIndent(s) {
    let ret = 0;
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      if (c === 32) ret += 1;
      else if (c === 9) ret += 8 - (ret % 8);
      else if (c === 13 || c === 11 || c === 12) { /* other whitespace: ignore */ }
      else return ret;
      if (ret >= MAX_INDENT) return MAX_INDENT;
    }
    return -1;  // blank line
  }

  // Adds the "badness" of splitting the file just before line `split`.
  function scoreSplit(lines, n, split, score) {
    let endOfFile, indent;
    if (split >= n) { endOfFile = true; indent = -1; }
    else { endOfFile = false; indent = getIndent(lines[split]); }

    let preBlank = 0, preIndent = -1;
    for (let i = split - 1; i >= 0; i--) {
      preIndent = getIndent(lines[i]);
      if (preIndent !== -1) break;
      if (++preBlank === MAX_BLANKS) { preIndent = 0; break; }
    }
    let postBlank = 0, postIndent = -1;
    for (let i = split + 1; i < n; i++) {
      postIndent = getIndent(lines[i]);
      if (postIndent !== -1) break;
      if (++postBlank === MAX_BLANKS) { postIndent = 0; break; }
    }

    if (preIndent === -1 && preBlank === 0) score.penalty += 1;        // start of file
    if (endOfFile) score.penalty += 21;
    const post = indent === -1 ? 1 + postBlank : 0;
    const totalBlank = preBlank + post;
    score.penalty += -30 * totalBlank;
    score.penalty += 6 * post;
    const ind = indent !== -1 ? indent : postIndent;
    const anyBlanks = totalBlank !== 0;
    score.effectiveIndent += ind;

    if (ind === -1 || preIndent === -1) {
      // nothing more to add
    } else if (ind > preIndent) {
      score.penalty += anyBlanks ? 10 : -4;
    } else if (ind === preIndent) {
      // same level: neutral
    } else if (postIndent !== -1 && postIndent > ind) {
      score.penalty += anyBlanks ? 17 : 24;   // probably the start of a block
    } else {
      score.penalty += anyBlanks ? 17 : 23;   // probably the end of a block
    }
  }

  // Slides each run of changed lines in `ca` to its most readable position.
  // `a` are the line ids, `cb` the change flags of the other side.
  // `redo` ({ b, idCount, scratch }) is given for histogram diffs only. Its
  // anchors are picked one at a time, so two groups that sliding has just
  // merged can hold lines the other side's group has as well. As git does,
  // such a group is diffed again (plain Myers) to find them.
  function compact(a, ca, n, cb, m, lines, redo) {
    let gs = 0, ge = 0;
    while (ca[ge]) ge++;
    let os = 0, oe = 0;
    while (cb[oe]) oe++;

    const slideUp = () => {
      if (gs > 0 && a[gs - 1] === a[ge - 1]) {
        ca[--gs] = 1;
        ca[--ge] = 0;
        while (ca[gs - 1]) gs--;
        return true;
      }
      return false;
    };
    const slideDown = () => {
      if (ge < n && a[gs] === a[ge]) {
        ca[gs++] = 0;
        ca[ge++] = 1;
        while (ca[ge]) ge++;
        return true;
      }
      return false;
    };
    const otherNext = () => {
      if (oe === m) return false;
      os = oe + 1;
      for (oe = os; cb[oe]; oe++);
      return true;
    };
    const otherPrev = () => {
      if (os === 0) return false;
      oe = os - 1;
      for (os = oe; cb[os - 1]; os--);
      return true;
    };

    for (;;) {
      if (ge !== gs) {
        const gs0 = gs, ge0 = ge;
        let groupSize, earliestEnd, endMatchingOther;
        do {
          groupSize = ge - gs;
          endMatchingOther = -1;
          while (slideUp()) otherPrev();
          earliestEnd = ge;
          if (oe > os) endMatchingOther = ge;
          while (slideDown()) {
            otherNext();
            if (oe > os) endMatchingOther = ge;
          }
        } while (groupSize !== ge - gs);

        if (ge === earliestEnd) {
          // cannot move
        } else if (endMatchingOther !== -1) {
          // Line up with a change on the other side.
          while (oe === os) {
            if (!slideUp()) break;
            otherPrev();
          }
        } else {
          let bestShift = -1, bestIndent = 0, bestPenalty = 0;
          let shift = earliestEnd;
          if (ge - groupSize - 1 > shift) shift = ge - groupSize - 1;
          if (ge - MAX_SLIDING > shift) shift = ge - MAX_SLIDING;
          const score = { effectiveIndent: 0, penalty: 0 };
          for (; shift <= ge; shift++) {
            score.effectiveIndent = 0;
            score.penalty = 0;
            scoreSplit(lines, n, shift, score);
            scoreSplit(lines, n, shift - groupSize, score);
            const cmpIndent = (score.effectiveIndent > bestIndent) - (score.effectiveIndent < bestIndent);
            if (bestShift === -1 || 60 * cmpIndent + (score.penalty - bestPenalty) <= 0) {
              bestIndent = score.effectiveIndent;
              bestPenalty = score.penalty;
              bestShift = shift;
            }
          }
          while (ge > bestShift) {
            if (!slideUp()) break;
            otherPrev();
          }
        }
        if (redo && oe !== os && (gs !== gs0 || ge !== ge0)) {
          const fa = ca.subarray(gs, ge), fb = cb.subarray(os, oe);
          fa.fill(0);
          fb.fill(0);
          diffIds(a.subarray(gs, ge), redo.b.subarray(os, oe), fa, fb, redo.idCount, false, redo.scratch);
        }
      }
      if (ge >= n) break;
      gs = ge + 1;
      for (ge = gs; ca[ge]; ge++);
      otherNext();
    }
  }

  // ---------------------------------------------------------------- text

  // Splits text into lines. Line terminators (LF, CRLF, CR) are not kept.
  function splitLines(text) {
    const lines = [];
    const len = text.length;
    let start = 0, crlf = 0, lf = 0, cr = 0;
    let nextCr = text.indexOf('\r'), nextLf = text.indexOf('\n');
    while (start < len) {
      if (nextCr !== -1 && nextCr < start) nextCr = text.indexOf('\r', start);
      if (nextLf !== -1 && nextLf < start) nextLf = text.indexOf('\n', start);
      if (nextCr !== -1 && (nextLf === -1 || nextCr < nextLf)) {
        lines.push(text.slice(start, nextCr));
        if (nextLf === nextCr + 1) { start = nextCr + 2; crlf++; } else { start = nextCr + 1; cr++; }
      } else if (nextLf !== -1) {
        lines.push(text.slice(start, nextLf));
        start = nextLf + 1;
        lf++;
      } else {
        lines.push(text.slice(start));
        start = len + 1;
      }
    }
    const finalNewline = len > 0 && start === len;
    let eol = '';
    if (crlf && !lf && !cr) eol = 'crlf';
    else if (lf && !crlf && !cr) eol = 'lf';
    else if (cr && !crlf && !lf) eol = 'cr';
    else if (crlf || lf || cr) eol = 'mixed';
    const eolChars = crlf >= lf && crlf >= cr && crlf > 0 ? '\r\n' : (cr > lf ? '\r' : '\n');
    return { lines, eol, eolChars, finalNewline };
  }

  function joinLines(lines, eolChars, finalNewline) {
    let s = lines.join(eolChars);
    if (finalNewline && lines.length) s += eolChars;
    return s;
  }

  function isSpaceCode(c) {
    return c === 32 || (c >= 9 && c <= 13) || c === 0xA0 || c === 0x1680 || (c >= 0x2000 && c <= 0x200A) ||
      c === 0x2028 || c === 0x2029 || c === 0x202F || c === 0x205F || c === 0x3000 || c === 0xFEFF;
  }

  function isBlank(s) {
    for (let i = 0; i < s.length; i++) if (!isSpaceCode(s.charCodeAt(i))) return false;
    return true;
  }

  // ---------------------------------------------------------- ignore rules

  const QUOTE_CHARS = '\'"`´‘’‚‛“”„‟′″«»‹›';
  const DASH_CHARS = '-‐‑‒–—―−﹘﹣－­';
  const QUOTE_RE = new RegExp('[' + QUOTE_CHARS.replace(/[\]\\^-]/g, '\\$&') + ']', 'g');
  const DASH_RE = new RegExp('[' + DASH_CHARS.replace(/[\]\\^-]/g, '\\$&') + ']', 'g');

  function compileRules(rules, ignoreCase) {
    const out = [];
    for (const raw of rules || []) {
      if (typeof raw !== 'string' || raw === '') continue;
      const m = /^\/(.+)\/([a-z]*)$/.exec(raw);
      let re = null;
      if (m) {
        try {
          let flags = m[2].replace(/[gy]/g, '') + 'g';
          if (ignoreCase && !flags.includes('i')) flags += 'i';
          re = new RegExp(m[1], flags);
        } catch (e) { re = null; }
      }
      if (!re) re = new RegExp(raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), ignoreCase ? 'gi' : 'g');
      out.push(re);
    }
    return out;
  }

  // Builds the normaliser that implements the "ignore" options.
  function makePrep(opts) {
    opts = opts || {};
    const ws = !!opts.ignoreWhitespace, cs = !!opts.ignoreCase;
    const q = !!opts.ignoreQuotes, dsh = !!opts.ignoreDashes;
    const rules = compileRules(opts.ignoreRules, cs);
    const any = ws || cs || q || dsh || rules.length > 0;
    // What the rules take out of a line: [start, end, start, end, ...] in order,
    // overlaps merged; null when nothing matches. Every rule looks at the line
    // as it is, not at what the rules before it left over.
    const ruleRanges = (s) => {
      let found = null;
      for (let i = 0; i < rules.length; i++) {
        const r = rules[i];
        r.lastIndex = 0;
        let mt;
        while ((mt = r.exec(s)) !== null) {
          if (mt[0].length === 0) { r.lastIndex++; continue; }
          (found || (found = [])).push([mt.index, mt.index + mt[0].length]);
        }
      }
      if (!found) return null;
      found.sort((x, y) => x[0] - y[0]);
      const out = [];
      for (const [from, to] of found) {
        if (out.length && from <= out[out.length - 1]) { if (to > out[out.length - 1]) out[out.length - 1] = to; }
        else out.push(from, to);
      }
      return out;
    };
    // Lower case without changing the length of the text (positions must stay
    // valid): the few letters whose lower case is longer are left as they are.
    const lowerSameLength = (s) => {
      const l = s.toLowerCase();
      if (l.length === s.length) return l;
      let o = '';
      for (let i = 0; i < s.length; i++) { const c = s[i].toLowerCase(); o += c.length === 1 ? c : s[i]; }
      return o;
    };
    return {
      any,
      // Comparison key of a whole line.
      key(line) {
        if (!any) return line;
        let s = line;
        if (q) s = s.replace(QUOTE_RE, '"');
        if (dsh) s = s.replace(DASH_RE, '-');
        if (rules.length) {
          const cutOut = ruleRanges(s);
          if (cutOut) {
            let o = '', p = 0;
            for (let i = 0; i < cutOut.length; i += 2) { o += s.slice(p, cutOut[i]); p = cutOut[i + 1]; }
            s = o + s.slice(p);
          }
        }
        if (cs) s = lowerSameLength(s);
        if (ws) s = s.replace(/\s+/g, '');
        return s;
      },
      // Same-length comparison text plus a mask of characters to skip.
      inline(line) {
        if (!any) return { cmp: line, mask: null };
        let s = line;
        if (q) s = s.replace(QUOTE_RE, '"');
        if (dsh) s = s.replace(DASH_RE, '-');
        const cutOut = rules.length ? ruleRanges(s) : null;   // on the text key() runs the rules on: quotes and dashes normalised, case as written
        if (cs) s = lowerSameLength(s);
        let mask = null;
        if (ws || rules.length) {
          mask = new Uint8Array(s.length);
          if (cutOut) for (let i = 0; i < cutOut.length; i += 2) mask.fill(1, cutOut[i], cutOut[i + 1]);
          if (ws) for (let i = 0; i < s.length; i++) if (isSpaceCode(s.charCodeAt(i))) mask[i] = 1;
        }
        return { cmp: s, mask };
      },
    };
  }

  // ---------------------------------------------------------- line pairing
  //
  // The line diff only knows "equal" and "different". Left alone it happily
  // anchors on blank lines and closing braces, and when most lines of a block
  // were edited those are the only anchors there are - so an edited block
  // shows up as "removed here, added there". This stage fixes that:
  //
  //  * matched runs are only trusted when they carry real information (a line
  //    that is unique, or enough lines); weak runs do not split a region;
  //  * each region between trusted runs is aligned by line similarity, and the
  //    result replaces the plain alignment when it is clearly better;
  //  * regions too large for that are re-diffed with progressively looser
  //    keys (ignore whitespace and case, then letters and digits only).

  const ROW_EQUAL = 0, ROW_REMOVED = 1, ROW_ADDED = 2, ROW_CHANGED = 3, ROW_IGNORED = 4, ROW_REPLACED = 5;
  const PAIR_THRESHOLD = 0.45;      // minimum similarity for two lines to count as "the same line, edited"
  const SCORE_EQUAL = 1.3;          // identical lines
  const SCORE_LOOSE = 1.15;         // identical once whitespace and case are ignored
  const SCORE_TRIVIAL = 0.12;       // identical, but blank or punctuation only: worth less than a clearly related pair
  const MERGE_MARGIN = 0.08;        // how much better a re-alignment must be to replace the plain one
  const WEAK_WEIGHT = 0.5;          // a matched line with less evidence than this never anchors a change
  const EDGE_MAX = 16;              // how many such lines a trusted run gives up at each end
  const LONGER_SHARE = 0.35;        // similarity: weight of the longer line (0.5 would be the plain Dice measure)
  const DP_LIMIT = 1000000;         // cells of one similarity alignment (about 1000 x 1000 lines)
  const DP_BUDGET = 16000000;       // cells per comparison
  const BAND = 96;                  // banded alignment: how many lines a pairing may stray from the guide
  const BAND_MIN = 8;               // ... which shrinks for very large ranges, but not below this
  const BAND_MAX_CELLS = 8000000;   // cells of one banded alignment
  const MAX_LEVEL = 3;              // loosest line key: 1 no whitespace/case, 2 letters+digits, 3 digits masked

  // Algorithms on offer (opts.algorithm). 'minimal' - the fewest changed lines,
  // whatever it costs - is also understood but not listed.
  const ALGORITHMS = [
    { id: 'smart', name: 'Smart', hint: 'Anchors on distinctive lines, then lines up edited lines by similarity' },
    { id: 'patience', name: 'Patience', hint: 'Anchors on lines that occur once on each side (git --patience)' },
    { id: 'histogram', name: 'Histogram', hint: 'Anchors on the rarest shared lines (git --histogram)' },
    { id: 'myers', name: 'Myers', hint: 'The git default: fewest changed lines, with shortcuts on large inputs' },
    { id: 'lcs', name: 'Minimal (LCS)', hint: 'Fewest changed characters across the whole text, not line by line' },
  ];

  // Counters of the last pairing run (used by the self-tests).
  const stats = { exactCells: 0, bandCells: 0, bandRefused: 0, bandSkipped: 0, relaxed: 0, lcsWork: 0 };
  const TRUSTED_RUN = 8;            // matched runs this long are always trusted
  const SIG_MAX = 256;

  // Sorted list of character bigrams: a cheap fingerprint for similarity.
  function signature(line) {
    let s = 0, e = line.length;
    while (s < e && isSpaceCode(line.charCodeAt(s))) s++;
    while (e > s && isSpaceCode(line.charCodeAt(e - 1))) e--;
    if (e === s) return null;
    if (e - s > SIG_MAX) e = s + SIG_MAX;
    if (e - s === 1) return new Int32Array([line.charCodeAt(s)]);
    const sig = new Int32Array(e - s - 1);
    for (let i = s; i < e - 1; i++) sig[i - s] = (line.charCodeAt(i) << 16) | line.charCodeAt(i + 1);
    sig.sort();
    return sig;
  }

  function similarity(sa, sb) {
    if (sa === null || sb === null) return sa === sb ? 1 : 0;
    const la = sa.length, lb = sb.length;
    const lo = la < lb ? la : lb, hi = la < lb ? lb : la;
    const norm = LONGER_SHARE * hi + (1 - LONGER_SHARE) * lo;
    if (lo < PAIR_THRESHOLD * norm) return 0;
    let i = 0, j = 0, common = 0;
    while (i < la && j < lb) {
      const x = sa[i], y = sb[j];
      if (x === y) { common++; i++; j++; } else if (x < y) i++; else j++;
    }
    return common / norm;
  }

  // Letters and digits in a line, counted up to 8 (0 = blank or punctuation only).
  function lineInfo(s) {
    let n = 0;
    for (let i = 0; i < s.length && n < 8; i++) {
      const c = s.charCodeAt(i);
      if ((c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c > 127) n++;
    }
    return n;
  }

  // Splits an aligned range into alternating runs of matched lines and hunks.
  // Returns a flat list: [isHunk, i0, i1, j0, j1, ...] in absolute line numbers.
  function segment(fa, fb, nr, na, io, jo) {
    const segs = [];
    let x = 0, y = 0;
    while (x < nr || y < na) {
      const x0 = x, y0 = y;
      if (x < nr && y < na && !fa[x] && !fb[y]) {
        while (x < nr && y < na && !fa[x] && !fb[y]) { x++; y++; }
        segs.push(0, io + x0, io + x, jo + y0, jo + y);
      } else {
        while (x < nr && fa[x]) x++;
        while (y < na && fb[y]) y++;
        if (x === x0 && y === y0) { if (x < nr) x++; else y++; }   // defensive: never expected
        segs.push(1, io + x0, io + x, jo + y0, jo + y);
      }
    }
    return segs;
  }

  function buildRows(L, R, a, b, ca, cb, idCount, prep, opts) {
    const n = L.length, m = R.length;
    stats.exactCells = stats.bandCells = stats.bandRefused = stats.bandSkipped = stats.relaxed = 0;
    // The classic algorithms keep exactly the matches they found, no more and no fewer: lines are only
    // paired inside a hunk to show what was edited. "smart" alone second-guesses the line diff.
    const strict = !!opts.algorithm && opts.algorithm !== 'smart';
    const pairOf = new Int32Array(n).fill(-1);   // right line paired with each left line
    const kindOf = new Uint8Array(n);            // 1 equal, 2 similar (gets an inline diff)
    let budget = DP_BUDGET;

    const sigL = new Array(n), sigR = new Array(m);
    const infoL = new Int8Array(n).fill(-1);
    const sigOf = (right, i) => {
      const arr = right ? sigR : sigL;
      let s = arr[i];
      if (s === undefined) s = arr[i] = signature(right ? R[i] : L[i]);
      return s;
    };
    const infoOf = (i) => (infoL[i] === -1 ? (infoL[i] = lineInfo(L[i])) : infoL[i]);

    // Identity of a line once whitespace and letter case are ignored (computed on demand).
    const looseIds = new Map();
    const looseL = new Int32Array(n).fill(-1), looseR = new Int32Array(m).fill(-1);
    const looseOf = (right, i) => {
      const cache = right ? looseR : looseL;
      if (cache[i] === -1) {
        const key = prep.key(right ? R[i] : L[i]).replace(/\s+/g, '').toLowerCase();
        let id = looseIds.get(key);
        if (id === undefined) { id = looseIds.size; looseIds.set(key, id); }
        cache[i] = id;
      }
      return cache[i];
    };

    // Worth of pairing left line i with right line j; `kind` says what the pair
    // is (0 = not allowed). The scale is deliberately steep: a line that only
    // changed its whitespace is worth about as much as an identical one, while a
    // merely similar line is worth well under half of that. Otherwise, among
    // look-alike blocks, pairing everything with a near twin would beat pairing
    // the true counterparts and leaving the inserted block alone.
    let kind = 0;
    const pairScore = (i, j) => {
      if (a[i] === b[j]) {
        // A classic algorithm that left two equal lines unmatched meant it: they stay removed and added.
        if (strict) { kind = 0; return 0; }
        kind = 1;
        return infoOf(i) === 0 ? SCORE_TRIVIAL : SCORE_EQUAL;
      }
      const sa = sigOf(false, i), sb = sigOf(true, j);
      if (sa === null || sb === null) {
        if (sa === sb) { kind = 2; return SCORE_TRIVIAL * 0.8; }   // both blank, different whitespace
        kind = 0;                                                  // never pair a blank line with text
        return 0;
      }
      if (looseOf(false, i) === looseOf(true, j)) { kind = 2; return infoOf(i) === 0 ? SCORE_TRIVIAL * 0.8 : SCORE_LOOSE; }
      const s = similarity(sa, sb);
      if (s >= PAIR_THRESHOLD) {
        kind = 2;
        const t = (s - PAIR_THRESHOLD) / (1 - PAIR_THRESHOLD);
        const v = 0.05 + 0.55 * t * t;   // quadratic: a near twin must be worth much less than the real counterpart
        return infoOf(i) === 0 ? v * SCORE_TRIVIAL : v;
      }
      kind = 0;   // unrelated lines are not paired; the row layout puts them side by side anyway
      return 0;
    };

    // Best order-preserving pairing of two line ranges by similarity.
    const align = (i0, i1, j0, j1) => {
      const nr = i1 - i0, na = j1 - j0, w = na + 1;
      budget -= nr * na;
      stats.exactCells += nr * na;
      const tab = new Float32Array((nr + 1) * w);
      const mv = new Uint8Array((nr + 1) * w);
      for (let x = 1; x <= nr; x++) {
        const row = x * w, prev = row - w;
        for (let y = 1; y <= na; y++) {
          let best = tab[prev + y], move = 1;
          if (tab[row + y - 1] > best) { best = tab[row + y - 1]; move = 2; }
          const s = pairScore(i0 + x - 1, j0 + y - 1);
          if (kind) {
            const d = tab[prev + y - 1] + s + 0.01 * (1 - Math.abs(x / nr - y / na));
            if (d >= best) { best = d; move = 2 + kind; }
          }
          tab[row + y] = best;
          mv[row + y] = move;
        }
      }
      const p = new Int32Array(nr).fill(-1), kd = new Uint8Array(nr);
      let x = nr, y = na;
      while (x > 0 && y > 0) {
        const mvv = mv[x * w + y];
        if (mvv === 1) x--;
        else if (mvv === 2) y--;
        else { p[x - 1] = y - 1; kd[x - 1] = mvv - 2; x--; y--; }
      }
      return { score: tab[nr * w + na], p, kd };
    };
    const commit = (res, i0, j0) => {
      for (let x = 0; x < res.p.length; x++) if (res.p[x] !== -1) { pairOf[i0 + x] = j0 + res.p[x]; kindOf[i0 + x] = res.kd[x]; }
    };
    // A run of lines the (possibly relaxed) line diff matched. Inside a relaxed
    // re-diff a classic algorithm gains no matches: there, lines that are
    // equal in full - which the algorithm itself left unmatched - stay apart.
    let relaxing = 0;
    const commitRun = (i0, i1, j0) => {
      for (let i = i0; i < i1; i++) {
        const j = j0 + i - i0;
        if (a[i] !== b[j]) { pairOf[i] = j; kindOf[i] = 2; }
        else if (!(strict && relaxing)) { pairOf[i] = j; kindOf[i] = 1; }
      }
    };
    const canAlign = (nr, na) => nr * na <= DP_LIMIT && budget > 0;

    // The same alignment for ranges too large for the full table: only pairings
    // whose right line lies within BAND lines of a guide path are considered. yMin[x]..yMax[x] is the
    // span of right lines the guide passes through after x left lines. It must be a staircase
    // without gaps - yMin[x] no higher than yMax[x - 1] - or the bands of two rows would not touch.
    // Returns null when even the band is too large.
    const alignBand = (i0, i1, j0, j1, yMin, yMax) => {
      const nr = i1 - i0, na = j1 - j0;
      const lo = new Int32Array(nr + 1), hi = new Int32Array(nr + 1), off = new Int32Array(nr + 2);
      // rows cost 2W+1 cells each, plus the guide's own extent (at most na in total)
      const cap = Math.min(BAND_MAX_CELLS, budget) - na;
      const W = Math.min(BAND, Math.max(BAND_MIN, Math.floor((cap / (nr + 1) - 1) / 2)));
      let total = 0;
      for (let x = 0; x <= nr; x++) {
        lo[x] = Math.max(0, yMin[x] - W);
        hi[x] = Math.min(na, yMax[x] + W);
        off[x] = total;
        total += hi[x] - lo[x] + 1;
        if (total > BAND_MAX_CELLS) { stats.bandRefused++; return null; }
      }
      if (total > budget) { stats.bandRefused++; return null; }
      if (total > 400000) {
        // Worth it? Probe a sample of rows first: when hardly any line has a
        // plausible partner inside the band (unrelated texts), skip the full pass.
        const step = Math.max(1, Math.floor(nr / 200));
        let seen = 0, hits = 0;
        for (let x = 1; x <= nr; x += step) {
          if (infoOf(i0 + x - 1) === 0) continue;
          seen++;
          for (let y = Math.max(1, lo[x]); y <= hi[x]; y++) {
            const sc = pairScore(i0 + x - 1, j0 + y - 1);
            if ((kind === 1 || kind === 2) && sc >= 0.15) { hits++; break; }
          }
        }
        if (hits * 20 < seen) { stats.bandSkipped++; return null; }
      }
      budget -= total;
      stats.bandCells += total;
      const NONE = -1e9;
      const tab = new Float32Array(total), mv = new Uint8Array(total);
      for (let x = 1; x <= nr; x++) {
        const base = off[x] - lo[x], pbase = off[x - 1] - lo[x - 1];
        const plo = lo[x - 1], phi = hi[x - 1];
        for (let y = lo[x]; y <= hi[x]; y++) {
          // Right of the previous row's band its value is the one at the band's
          // end (the right lines in between are skipped, which costs nothing),
          // so a line can pair anywhere in its own span, however long that is.
          let best = y < plo ? NONE : tab[pbase + (y <= phi ? y : phi)], move = 1;
          if (y > lo[x] && tab[base + y - 1] > best) { best = tab[base + y - 1]; move = 2; }
          if (y > 0 && y - 1 >= plo) {
            const s = pairScore(i0 + x - 1, j0 + y - 1);
            if (kind) {
              const d = tab[pbase + (y - 1 <= phi ? y - 1 : phi)] + s;
              if (d >= best) { best = d; move = 2 + kind; }
            }
          }
          tab[base + y] = best;
          mv[base + y] = move;
        }
      }
      const p = new Int32Array(nr).fill(-1), kd = new Uint8Array(nr);
      let x = nr, y = na;
      while (x > 0 && y > 0) {
        // outside the band of this row (the guide can jump further than a band is wide): walk back into it
        const mvv = y > hi[x] ? 2 : y < lo[x] ? 1 : mv[off[x] - lo[x] + y];
        if (mvv === 1) x--;
        else if (mvv === 2) y--;
        else { p[x - 1] = y - 1; kd[x - 1] = mvv - 2; x--; y--; }
      }
      return { score: tab[off[nr] - lo[nr] + na], p, kd };
    };

    // Aligns one block of removed lines against one block of added lines.
    const alignArea = (i0, i1, j0, j1, level) => {
      const nr = i1 - i0, na = j1 - j0;
      if (nr === 0 || na === 0) return;
      if (canAlign(nr, na)) { commit(align(i0, i1, j0, j1), i0, j0); return; }
      for (let lv = level; lv <= MAX_LEVEL; lv++) if (relax(i0, i1, j0, j1, lv)) return;
      // nothing left to anchor on: align by similarity near the diagonal
      const diag = new Int32Array(nr + 1), from = new Int32Array(nr + 1);
      for (let x = 0; x <= nr; x++) diag[x] = Math.round((x * na) / nr);
      for (let x = 1; x <= nr; x++) from[x] = diag[x - 1];   // (many more right lines than left ones: a step can be longer than a band is wide)
      const res = alignBand(i0, i1, j0, j1, from, diag);
      if (res) { commit(res, i0, j0); return; }
      for (let x = 0, c = Math.min(nr, na); x < c; x++) {
        pairScore(i0 + x, j0 + x);
        if (kind) { pairOf[i0 + x] = j0 + x; kindOf[i0 + x] = kind; }
      }
    };

    // A region is a chain of hunks and weak runs (segments s..e) between two
    // trusted runs. Decides whether to keep that chain as the line diff left it
    // or to align the region as a whole.
    const alignRegion = (segs, s, e, nextLevel) => {
      const i0 = segs[s * 5 + 1], j0 = segs[s * 5 + 3], i1 = segs[e * 5 + 2], j1 = segs[e * 5 + 4];
      if (s === e) { alignArea(i0, i1, j0, j1, nextLevel); return; }
      const nr = i1 - i0, na = j1 - j0;
      if (nr > 0 && na > 0 && canAlign(nr, na)) {
        const merged = align(i0, i1, j0, j1);
        let plain = 0;
        const parts = [];
        for (let t = s; t <= e; t++) {
          const ti0 = segs[t * 5 + 1], ti1 = segs[t * 5 + 2], tj0 = segs[t * 5 + 3], tj1 = segs[t * 5 + 4];
          let part = null;
          if (segs[t * 5] !== 1) {
            for (let i = ti0; i < ti1; i++) plain += pairScore(i, tj0 + i - ti0);
          } else if (ti1 > ti0 && tj1 > tj0) {
            part = align(ti0, ti1, tj0, tj1);
            plain += part.score;
          }
          parts.push(part);
        }
        if (merged.score > plain + MERGE_MARGIN) { commit(merged, i0, j0); return; }
        for (let t = s; t <= e; t++) {
          if (segs[t * 5] !== 1) commitRun(segs[t * 5 + 1], segs[t * 5 + 2], segs[t * 5 + 3]);
          else if (parts[t - s]) commit(parts[t - s], segs[t * 5 + 1], segs[t * 5 + 3]);
        }
        return;
      }
      if (nr > 0 && na > 0) {
        for (let lv = nextLevel; lv <= MAX_LEVEL; lv++) if (relax(i0, i1, j0, j1, lv)) return;
        // Too large for the full table and no looser key left: align by
        // similarity in a band around the alignment we already have.
        // The guide follows a run line by line and crosses a hunk along its own
        // diagonal; each row's span starts where the row before ended.
        const yMin = new Int32Array(nr + 1), yMax = new Int32Array(nr + 1);
        let x = 0, y = 0;
        const step = (to) => { x++; yMin[x] = yMax[x - 1]; yMax[x] = y = to; };
        for (let t = s; t <= e; t++) {
          const dl = segs[t * 5 + 2] - segs[t * 5 + 1], dr = segs[t * 5 + 4] - segs[t * 5 + 3];
          if (segs[t * 5] !== 1) {
            for (let q = 0; q < dl; q++) step(y + 1);
          } else {
            const y0 = y;
            for (let q = 1; q <= dl; q++) step(y0 + Math.round((q * dr) / dl));
            y = y0 + dr;   // (lines only added: the row that follows spans them)
          }
        }
        yMax[nr] = na;
        const res = alignBand(i0, i1, j0, j1, yMin, yMax);
        if (res) { commit(res, i0, j0); return; }
      }
      for (let t = s; t <= e; t++) {
        if (segs[t * 5] !== 1) commitRun(segs[t * 5 + 1], segs[t * 5 + 2], segs[t * 5 + 3]);
        else alignArea(segs[t * 5 + 1], segs[t * 5 + 2], segs[t * 5 + 3], segs[t * 5 + 4], MAX_LEVEL + 1);
      }
    };

    // Walks runs and hunks. Trusted runs become pairs as they are; everything
    // between two trusted runs forms one region. weight(i) is the evidence the
    // matched line i carries (1 = unique line with real content, 0 = blank line
    // or lone brace). Even a trusted run gives up the weak lines at its edges:
    // a blank line or a brace next to a change says nothing about what that
    // change lines up with, however solid the lines after it are.
    const process = (segs, weight, nextLevel) => {
      const count = segs.length / 5;
      const out = [];   // same layout as segs; kind 0 = trusted run, 1 = hunk, 2 = weak run
      for (let t = 0; t < count; t++) {
        const i0 = segs[t * 5 + 1], i1 = segs[t * 5 + 2], j0 = segs[t * 5 + 3], j1 = segs[t * 5 + 4];
        if (segs[t * 5] === 1) { out.push(1, i0, i1, j0, j1); continue; }
        if (strict) { out.push(0, i0, i1, j0, j1); continue; }
        const len = i1 - i0;
        let lead = 0, trail = 0;
        if (t > 0) while (lead < len && lead < EDGE_MAX && weight(i0 + lead) < WEAK_WEIGHT) lead++;
        if (t < count - 1) while (trail < len - lead && trail < EDGE_MAX && weight(i1 - 1 - trail) < WEAK_WEIGHT) trail++;
        const c0 = i0 + lead, c1 = i1 - trail;
        let ok = c1 - c0 >= TRUSTED_RUN;
        for (let i = c0, sum = 0; i < c1 && !ok; i++) { sum += weight(i); ok = sum >= 1; }
        if (!ok) { out.push(2, i0, i1, j0, j1); continue; }
        if (lead) out.push(2, i0, c0, j0, j0 + lead);
        out.push(0, c0, c1, j0 + lead, j1 - trail);
        if (trail) out.push(2, c1, i1, j1 - trail, j1);
      }
      const total = out.length / 5;
      let s = 0;
      while (s < total) {
        if (out[s * 5] === 0) { commitRun(out[s * 5 + 1], out[s * 5 + 2], out[s * 5 + 3]); s++; continue; }
        let e = s, hunks = out[s * 5] === 1 ? 1 : 0;
        while (e + 1 < total && out[(e + 1) * 5] !== 0) { e++; if (out[e * 5] === 1) hunks++; }
        if (hunks === 0) {
          for (let t = s; t <= e; t++) commitRun(out[t * 5 + 1], out[t * 5 + 2], out[t * 5 + 3]);
        } else {
          alignRegion(out, s, e, nextLevel);
        }
        s = e + 1;
      }
    };

    // Re-diffs a large range with looser line keys, then repeats the walk.
    // Each level's key is a coarsening of the one before. Returns false (and
    // does nothing) when the looser key tells the lines apart exactly as the
    // previous one did: the diff would come out the same.
    let cur = { A: a, B: b, io: 0, jo: 0 };   // line ids of the diff that produced the range being handled
    const relax = (i0, i1, j0, j1, level) => {
      const nr = i1 - i0, na = j1 - j0;
      const before = new Set();
      for (let x = 0; x < nr; x++) before.add(cur.A[i0 - cur.io + x]);
      for (let y = 0; y < na; y++) before.add(cur.B[j0 - cur.jo + y]);
      const ids = new Map();
      const keyOf = (s) => {
        let f = prep.key(s).replace(/\s+/g, '').toLowerCase();                 // 1: whitespace and case
        if (level >= 2) { const g = f.replace(/[^\p{L}\p{N}]+/gu, ''); f = g === '' ? '\u0000' + f : g; }   // 2: letters and digits only
        if (level >= 3) f = f.replace(/\d+/g, '#');                           // 3: numbers masked (timestamps, ids, counters)
        return f;
      };
      const intern = (s) => {
        const key = keyOf(s);
        let id = ids.get(key);
        if (id === undefined) { id = ids.size; ids.set(key, id); }
        return id;
      };
      const fa = new Int32Array(nr), fb = new Int32Array(na);
      for (let x = 0; x < nr; x++) fa[x] = intern(L[i0 + x]);
      for (let y = 0; y < na; y++) fb[y] = intern(R[j0 + y]);
      if (ids.size >= before.size) return false;
      stats.relaxed++;
      const cA = new Int32Array(ids.size), cB = new Int32Array(ids.size);
      for (let x = 0; x < nr; x++) cA[fa[x]]++;
      for (let y = 0; y < na; y++) cB[fb[y]]++;
      const fca = new Uint8Array(nr), fcb = new Uint8Array(na);
      diffIds(fa, fb, fca, fcb, ids.size);
      compact(fa, fca, nr, fcb, na, L.slice(i0, i1));
      compact(fb, fcb, na, fca, nr, R.slice(j0, j1));
      const saved = cur;
      cur = { A: fa, B: fb, io: i0, jo: j0 };
      relaxing++;
      process(segment(fca, fcb, nr, na, i0, j0),
        (i) => (infoOf(i) >= 3 ? 2 / (cA[fa[i - i0]] + cB[fa[i - i0]]) : 0), level + 1);
      relaxing--;
      cur = saved;
      return true;
    };

    // Top level: the exact diff. A matched line is strong evidence when it is
    // informative and rare; a blank line or a lone brace is none at all.
    const cntA = new Int32Array(idCount), cntB = new Int32Array(idCount);
    for (let i = 0; i < n; i++) cntA[a[i]]++;
    for (let j = 0; j < m; j++) cntB[b[j]]++;
    process(segment(ca, cb, n, m, 0, 0), (i) => (infoOf(i) >= 3 ? 2 / (cntA[a[i]] + cntB[a[i]]) : 0), 1);

    // Final polish. A block of purely added (or purely removed) lines can often
    // sit in several equivalent places: "} / blank / new function" is the same
    // edit as "new function / } / blank". Pairing may have left it in an odd
    // one, so slide each such block to the position that reads best.
    const pairR = new Int32Array(m).fill(-1);
    for (let i = 0; i < n; i++) if (pairOf[i] !== -1) pairR[pairOf[i]] = i;
    const slide = (right) => {
      const lines = right ? R : L, count = right ? m : n, otherCount = right ? n : m;
      const mine = right ? pairR : pairOf, theirs = right ? pairOf : pairR;
      const own = right ? b : a, other = right ? a : b;
      // May the partner of line x (on this side) be handed to line y instead?
      // Only when that leaves the pair exactly as good as it was.
      const canMove = (x, y) => {
        if (own[x] === own[y]) return true;
        const o = mine[x];
        return other[o] !== own[x] && other[o] !== own[y] && looseOf(right, x) === looseOf(right, y);
      };
      const move = (x, y) => {
        const o = mine[x];
        mine[x] = -1;
        mine[y] = o;
        theirs[o] = y;
        if (!right) { kindOf[y] = kindOf[x]; kindOf[x] = 0; }
      };
      let g0 = 0;
      while (g0 < count) {
        if (mine[g0] !== -1) { g0++; continue; }
        let g1 = g0;
        while (g1 < count && mine[g1] === -1) g1++;
        const size = g1 - g0;
        const before = g0 > 0 ? mine[g0 - 1] : -1, after = g1 < count ? mine[g1] : otherCount;
        if (after - before !== 1) { g0 = g1; continue; }   // something unpaired sits opposite: leave it
        let s = g0, e = g1;
        while (s > 0 && mine[s - 1] !== -1 && canMove(s - 1, e - 1)) { move(s - 1, e - 1); s--; e--; }
        const earliest = e;
        while (e < count && mine[e] !== -1 && canMove(e, s)) { move(e, s); s++; e++; }
        if (e !== earliest) {
          let best = -1, bestIndent = 0, bestPenalty = 0;
          const score = { effectiveIndent: 0, penalty: 0 };
          for (let shift = Math.max(earliest, e - MAX_SLIDING); shift <= e; shift++) {
            score.effectiveIndent = 0;
            score.penalty = 0;
            scoreSplit(lines, count, shift, score);
            scoreSplit(lines, count, shift - size, score);
            const cmp = (score.effectiveIndent > bestIndent) - (score.effectiveIndent < bestIndent);
            if (best === -1 || 60 * cmp + (score.penalty - bestPenalty) <= 0) {
              bestIndent = score.effectiveIndent;
              bestPenalty = score.penalty;
              best = shift;
            }
          }
          while (e > best) { move(s - 1, e - 1); s--; e--; }
        }
        g0 = e;
      }
    };
    if (!strict) {
      slide(true);
      slide(false);
    }

    // Rows. Lines that belong together (equal or similar) share a row. What is
    // left between two such rows - x removed lines and y added lines that have
    // nothing to do with each other - is laid out from the top, side by side:
    // the block takes max(x, y) rows, not x + y.
    const type = new Uint8Array(n + m), li = new Int32Array(n + m), ri = new Int32Array(n + m);
    let k = 0;
    for (let i = 0, j = 0; i < n || j < m;) {
      if (i < n && pairOf[i] === j) { type[k] = kindOf[i] === 1 ? ROW_EQUAL : ROW_CHANGED; li[k] = i++; ri[k++] = j++; continue; }
      let i1 = i;
      while (i1 < n && pairOf[i1] < j) i1++;          // unpaired (or, defensively, a pair that cannot be honoured)
      const j1 = i1 < n ? pairOf[i1] : m;
      const x = i1 - i, y = j1 - j, both = Math.min(x, y);
      for (let q = 0; q < both; q++) { type[k] = ROW_REPLACED; li[k] = i + q; ri[k++] = j + q; }
      for (let q = both; q < x; q++) { type[k] = ROW_REMOVED; li[k] = i + q; ri[k++] = -1; }
      for (let q = both; q < y; q++) { type[k] = ROW_ADDED; li[k] = -1; ri[k++] = j + q; }
      i = i1;
      j = j1;
    }

    return finishRows(L, R, type, li, ri, k, opts);
  }

  // Blocks = maximal runs of rows that differ. With "ignore blank lines"
  // a block made only of blank lines is demoted to an ignored one.
  function finishRows(L, R, type, li, ri, k, opts) {
    const blocks = [];
    let removed = 0, added = 0;
    let curL = 0, curR = 0;
    let r = 0;
    while (r < k) {
      if (type[r] === ROW_EQUAL) { curL++; curR++; r++; continue; }
      const start = r, l0 = curL, r0 = curR;
      let allBlank = !!opts.ignoreBlankLines;
      while (r < k && type[r] !== ROW_EQUAL) {
        if (li[r] !== -1) { curL++; if (allBlank && !isBlank(L[li[r]])) allBlank = false; }
        if (ri[r] !== -1) { curR++; if (allBlank && !isBlank(R[ri[r]])) allBlank = false; }
        r++;
      }
      if (allBlank) {
        for (let x = start; x < r; x++) type[x] = ROW_IGNORED;
      } else {
        blocks.push(start, r, l0, curL, r0, curR);
        removed += curL - l0;
        added += curR - r0;
      }
    }
    return {
      rows: k,
      type: type.slice(0, k),
      li: li.slice(0, k),
      ri: ri.slice(0, k),
      blocks: Int32Array.from(blocks),
      removed, added,
      leftLines: L.length, rightLines: R.length,
    };
  }

  // -------------------------------------------------------- whole-text LCS
  //
  // "Minimal (LCS)" does not stop at lines. Each text is taken as one long
  // sequence of characters (or words), line breaks included, and the two
  // sequences are compared as such: the result changes as little text as
  // possible, wherever in the lines that text sits. Rows and highlights are
  // then read off that alignment. Two lines share a row when they have the
  // most unchanged text in common, and what is highlighted is exactly what
  // the alignment removes or adds - including a line break, when a line was
  // split or joined.
  //
  // The exact search costs about (text length + changed characters squared).
  // When that does not fit the budget, identical lines are kept as anchors and
  // only the text between them is compared this way (lcs.exact = false).

  const LCS_MAX_TOKENS = 4000000;   // characters (or words) per side of one run
  const LCS_BUDGET = 300000000;     // work units of the exact attempt (see diffInts)
  const LCS_HUNK_WORK = 200;        // fallback: work units a hunk may use per token
  const SLIDE_MAX = 400;            // how far a changed run may move to a better boundary
  const REFINE_CTX = 48;            // unchanged tokens around a group of changes that are re-aligned with it
  const REFINE_MAX_AREA = 4000000;  // table cells of one such re-alignment
  const REFINE_BUDGET = 16000000;   // ... and of a whole comparison
  const RUN_COST = 13;              // cost of a changed run, before the quality of its two boundaries (0 to 6 each)
  const BREAK_COST = 4;             // cost of a run that goes on past a line break but began in the middle of a line
  const TK_BREAK = 0, TK_SPACE = 1, TK_PUNCT = 2, TK_WORD = 3;
  const FL_FULL = 1, FL_BREAK = 2;  // per-line flags: all of the line changed / its line break changed

  function tokenClass(c) {
    if (isSpaceCode(c)) return TK_SPACE;
    if ((c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c > 127) return TK_WORD;
    return TK_PUNCT;
  }

  // Tokens of lines[from, to): characters, or words when `wordIds` (a Map) is
  // given. Every line ends with a line-break token (10, or 0 among word ids).
  // ts/te are a token's character range within its line; first[l] is the first
  // token of line l.
  function tokenizeLines(lines, from, to, prep, wordIds) {
    let cap = to - from;
    for (let i = from; i < to; i++) cap += lines[i].length;
    const tok = new Int32Array(cap), ts = new Int32Array(cap), te = new Int32Array(cap), cls = new Uint8Array(cap);
    const first = new Int32Array(to - from + 1);
    const starts = [], ends = [];
    let k = 0;
    for (let i = from; i < to; i++) {
      first[i - from] = k;
      const line = lines[i];
      const p = prep.any ? prep.inline(line) : null;
      const cmp = p ? p.cmp : line, mask = p ? p.mask : null;
      const len = cmp.length;
      if (!wordIds) {
        for (let x = 0; x < len;) {
          const c = cmp.charCodeAt(x);
          let w = 1, id = c;
          if (c >= 0xD800 && c <= 0xDBFF && x + 1 < len) {
            const d = cmp.charCodeAt(x + 1);
            if (d >= 0xDC00 && d <= 0xDFFF) { w = 2; id = ((c - 0xD800) << 10) + (d - 0xDC00) + 0x10000; }
          }
          if (!mask || !mask[x]) { tok[k] = id; ts[k] = x; te[k] = x + w; cls[k++] = tokenClass(c); }
          x += w;
        }
      } else {
        starts.length = 0;
        ends.length = 0;
        tokenize(cmp, mask, 'word', starts, ends);
        for (let q = 0; q < starts.length; q++) {
          const t = cmp.slice(starts[q], ends[q]);
          let id = wordIds.get(t);
          if (id === undefined) { id = wordIds.size + 1; wordIds.set(t, id); }
          tok[k] = id; ts[k] = starts[q]; te[k] = ends[q]; cls[k++] = tokenClass(cmp.charCodeAt(starts[q]));
        }
      }
      tok[k] = wordIds ? 0 : 10; ts[k] = len; te[k] = len; cls[k++] = TK_BREAK;
    }
    first[to - from] = k;
    return { tok, ts, te, cls, first, n: k };
  }

  // How natural a cut between token x - 1 and token x is.
  function cutScore(cls, n, x) {
    if (x <= 0 || x >= n) return 6;
    const p = cls[x - 1], q = cls[x];
    if (p === TK_BREAK) return 6;                              // start of a line
    if (q === TK_BREAK) return 4;                              // end of a line
    if (p === q) return p === TK_WORD ? 0 : 1;                 // inside a word / a run of spaces or symbols
    return p === TK_SPACE || q === TK_SPACE ? 3 : 2;           // word boundary
  }

  // Moves every run of changed tokens to where it reads best, without changing
  // what is changed: "abXab" can lose "abX" or "Xab", and a new line can be
  // marked from its first character or from the middle of the line before.
  // Whole lines win, then whole words.
  function slideRuns(t, fl) {
    const tok = t.tok, cls = t.cls, n = t.n;
    let s = 0;
    while (s < n) {
      if (!fl[s]) { s++; continue; }
      let e = s;
      while (e < n && fl[e]) e++;
      const len = e - s;
      for (let x = s; x < e; x++) fl[x] = 0;
      let lo = s;
      for (let q = 0; q < SLIDE_MAX && lo > 0 && !fl[lo - 1] && tok[lo - 1] === tok[lo + len - 1]; q++) lo--;
      let best = lo, bestScore = -1;
      for (let p = lo, q = 0; ; p++, q++) {
        const sc = cutScore(cls, n, p) + cutScore(cls, n, p + len);
        if (sc >= bestScore) { bestScore = sc; best = p; }
        if (q >= 2 * SLIDE_MAX || p + len >= n || fl[p + len] || tok[p] !== tok[p + len]) break;
      }
      for (let x = best; x < best + len; x++) fl[x] = 1;
      s = best + len;
    }
  }

  // There are usually many alignments that change equally little, and the one
  // the search happens to return can read badly: "x = 2;\nlog(x)" as one
  // insertion after "x = ", where "2" and the line "log(x);" were meant.
  // This pass re-aligns each group of nearby changes (with REFINE_CTX
  // unchanged tokens around it) by dynamic programming. Keeping as many
  // tokens as before comes first. Among the alignments that do, it takes the
  // one that reads best: every changed run costs RUN_COST less the quality of
  // its two boundaries, and a run that continues past a line break without
  // having started at the beginning of a line costs BREAK_COST more. So the
  // changes come in as few runs as possible, on line and word boundaries, and
  // whole lines are marked as whole lines. Groups too large for the table are
  // left as the search returned them.
  function refineRuns(A, B, fa, fb, pool) {
    const n = A.n, m = B.n;
    // gaps: runs of changes facing each other, [x0, x1, y0, y1, ...]
    const gaps = [];
    for (let x = 0, y = 0; ;) {
      while (x < n && y < m && !fa[x] && !fb[y]) { x++; y++; }
      if (x >= n && y >= m) break;
      const x0 = x, y0 = y;
      while (x < n && fa[x]) x++;
      while (y < m && fb[y]) y++;
      if (x === x0 && y === y0) return;   // inconsistent flags: never expected, leave everything alone
      gaps.push(x0, x, y0, y);
    }
    const G = gaps.length / 4;
    const NEG = -1e18, BIG = 1048576, P = RUN_COST, X = BREAK_COST, S = 9;
    const ta = A.tok, tb = B.tok;
    let back = null;
    for (let g = 0; g < G;) {
      let h = g;
      while (h + 1 < G && gaps[(h + 1) * 4] - gaps[h * 4 + 1] < 2 * REFINE_CTX) h++;
      const before = Math.min(REFINE_CTX, gaps[g * 4] - (g > 0 ? gaps[g * 4 - 3] : 0));
      const after = Math.min(REFINE_CTX, (h + 1 < G ? gaps[(h + 1) * 4] : n) - gaps[h * 4 + 1]);
      const bx0 = gaps[g * 4] - before, by0 = gaps[g * 4 + 2] - before;
      const bn = gaps[h * 4 + 1] + after - bx0, bm = gaps[h * 4 + 3] + after - by0;
      g = h + 1;
      const W = bm + 1, area = (bn + 1) * W;
      if (area > REFINE_MAX_AREA || area > pool.left) continue;
      pool.left -= area;
      if (!back || back.length < area) back = new Uint16Array(Math.max(area, 65536));
      // eA[q]: quality of a cut just before token bx0 + q (6 = the start of a line)
      const eA = new Int32Array(bn + 1), eB = new Int32Array(bm + 1);
      for (let q = 0; q <= bn; q++) eA[q] = cutScore(A.cls, n, bx0 + q);
      for (let q = 0; q <= bm; q++) eB[q] = cutScore(B.cls, m, by0 + q);
      // A state is (sa, sb), stored as sa * 3 + sb: for each side 0 = the last
      // token was kept, 1 = inside a changed run, 2 = inside one that began at
      // the start of a line. Within a gap, removals come before additions.
      // Values are kept tokens * BIG + score; back[] remembers, per cell, where
      // state 0 came from (bits 0-3) and which of the other states was just
      // opened rather than continued (bit 3 + state).
      let prev = new Float64Array(W * S), cur = new Float64Array(W * S);
      cur.fill(NEG);
      cur[0] = 0;
      back[0] = 0;
      for (let j = 1; j <= bm; j++) {
        const o = j * S, q = o - S, eb = eB[j - 1], al = eb === 6 ? 2 : 1;
        let bk = 0;
        for (let sb = 1; sb <= 2; sb++) {
          let v = cur[q + sb] - (sb === 1 && eb === 6 ? X : 0);
          if (sb === al) { const w = cur[q] + eb - P; if (w >= v) { v = w; bk |= 1 << (3 + sb); } }
          cur[o + sb] = v;
        }
        back[j] = bk;
      }
      for (let i = 1; i <= bn; i++) {
        const t = prev; prev = cur; cur = t;
        const ea = eA[i - 1], alA = ea === 6 ? 2 : 1, crossA = ea === 6 ? X : 0, tokA = ta[bx0 + i - 1], row = i * W;
        for (let j = 0; j <= bm; j++) {
          const o = j * S, q = o - S;
          const eb = j > 0 ? eB[j - 1] : 0;
          let bk = 0;
          // keep A[i - 1] and B[j - 1]: closes whatever runs were open
          if (j > 0 && tokA === tb[by0 + j - 1]) {
            let v = prev[q];
            for (let s = 1; s < S; s++) {
              const w = prev[q + s] + (s >= 3 ? ea : 0) + (s % 3 ? eb : 0);
              if (w > v) { v = w; bk = s; }
            }
            cur[o] = v + BIG;
          } else cur[o] = NEG;
          // remove A[i - 1]: states (1, 0) and (2, 0)
          let v = prev[o + 3] - crossA;
          if (alA === 1) { const w = prev[o] + ea - P; if (w >= v) { v = w; bk |= 1 << 6; } }
          cur[o + 3] = v;
          v = prev[o + 6];
          if (alA === 2) { const w = prev[o] + ea - P; if (w >= v) { v = w; bk |= 1 << 9; } }
          cur[o + 6] = v;
          // add B[j - 1]: states (sa, 1) and (sa, 2)
          if (j > 0) {
            const alB = eb === 6 ? 2 : 1, crossB = eb === 6 ? X : 0;
            for (let base = 0; base < S; base += 3) {
              v = cur[q + base + 1] - crossB;
              if (alB === 1) { const w = cur[q + base] + eb - P; if (w >= v) { v = w; bk |= 1 << (4 + base); } }
              cur[o + base + 1] = v;
              v = cur[q + base + 2];
              if (alB === 2) { const w = cur[q + base] + eb - P; if (w >= v) { v = w; bk |= 1 << (5 + base); } }
              cur[o + base + 2] = v;
            }
          } else {
            cur[1] = cur[2] = cur[4] = cur[5] = cur[7] = cur[8] = NEG;
          }
          back[row + j] = bk;
        }
      }
      const end = bm * S;
      let best = cur[end], state = 0;
      for (let s = 1; s < S; s++) {
        const w = cur[end + s] + (s >= 3 ? eA[bn] : 0) + (s % 3 ? eB[bm] : 0);
        if (w > best) { best = w; state = s; }
      }
      // never trade kept tokens for looks
      let keptNow = 0;
      for (let q = 0; q < bn; q++) if (!fa[bx0 + q]) keptNow++;
      if (Math.round(best / BIG) < keptNow) continue;
      for (let i = bn, j = bm; i > 0 || j > 0;) {
        const bk = back[i * W + j];
        if (state === 0) { fa[bx0 + i - 1] = 0; fb[by0 + j - 1] = 0; state = bk & 15; i--; j--; }
        else if (state % 3 === 0) { fa[bx0 + i - 1] = 1; if (bk & (1 << (3 + state))) state = 0; i--; }
        else { fb[by0 + j - 1] = 1; if (bk & (1 << (3 + state))) state -= state % 3; j--; }
      }
    }
  }

  function diffWhole(L, R, a, b, idCount, prep, opts) {
    const n = L.length, m = R.length;
    const wordIds = opts.precision === 'word' ? new Map() : null;
    const type = new Uint8Array(n + m), li = new Int32Array(n + m), ri = new Int32Array(n + m);
    let k = 0;
    // changed character ranges of every line (flat, lo/ro index them by line) and the per-line flags
    const lo = new Int32Array(n + 1), ro = new Int32Array(m + 1);
    const lf = new Uint8Array(n), rf = new Uint8Array(m);
    const lr = [], rr = [];

    const equalRun = (i, j, count) => {
      for (let q = 0; q < count; q++) {
        type[k] = ROW_EQUAL; li[k] = i + q; ri[k++] = j + q;
        lo[i + q + 1] = lr.length;
        ro[j + q + 1] = rr.length;
      }
    };
    // x removed and y added lines with nothing in common: side by side from the top
    const gapRows = (i, x, j, y) => {
      const both = Math.min(x, y);
      for (let q = 0; q < both; q++) { type[k] = ROW_REPLACED; li[k] = i + q; ri[k++] = j + q; }
      for (let q = both; q < x; q++) { type[k] = ROW_REMOVED; li[k] = i + q; ri[k++] = -1; }
      for (let q = both; q < y; q++) { type[k] = ROW_ADDED; li[k] = -1; ri[k++] = j + q; }
    };
    // A hunk taken as a whole: every line removed or added.
    const plainHunk = (i0, i1, j0, j1) => {
      gapRows(i0, i1 - i0, j0, j1 - j0);
      for (let i = i0; i < i1; i++) { lf[i] = FL_FULL | FL_BREAK; lo[i + 1] = lr.length; }
      for (let j = j0; j < j1; j++) { rf[j] = FL_FULL | FL_BREAK; ro[j + 1] = rr.length; }
    };

    const limit = { left: 0 };
    const refinePool = { left: REFINE_BUDGET };
    let scratch = null;
    const align = (A, B, exact) => {
      const fa = new Uint8Array(A.n), fb = new Uint8Array(B.n);
      let ok;
      if (wordIds) {
        // words that occur on one side only are changed for certain; diffIds drops them first
        const count = wordIds.size + 1;
        if (!scratch || scratch.inA.length < count) scratch = makeScratch(count * 2);
        ok = diffIds(A.tok.subarray(0, A.n), B.tok.subarray(0, B.n), fa, fb, count, exact ? 2 : false, scratch, limit);
      } else {
        ok = diffInts(A.tok, A.n, B.tok, B.n, fa, fb, exact ? 2 : false, limit);
      }
      return ok ? { fa, fb } : null;
    };

    // Rows and highlights of L[i0, i1) / R[j0, j1) from the alignment of their tokens.
    const emit = (A, B, fa, fb, i0, i1, j0, j1) => {
      slideRuns(A, fa);
      slideRuns(B, fb);
      refineRuns(A, B, fa, fb, refinePool);
      const nl = i1 - i0, nr = j1 - j0;
      // Unchanged tokens pair up in order. Collect, for every pair of lines
      // that share some, how much: ti/tj the lines, tw the characters, tc the tokens.
      const ti = [], tj = [], tw = [], tc = [];
      let x = 0, y = 0, la = 0, lb = 0;
      for (;;) {
        while (x < A.n && fa[x]) x++;
        while (y < B.n && fb[y]) y++;
        if (x >= A.n || y >= B.n) break;
        while (x >= A.first[la + 1]) la++;
        while (y >= B.first[lb + 1]) lb++;
        const ea = A.first[la + 1], eb = B.first[lb + 1];
        let w = 0, c = 0;
        while (x < ea && y < eb && !fa[x] && !fb[y]) { w += (A.te[x] - A.ts[x]) || 1; c++; x++; y++; }
        const last = ti.length - 1;
        if (last >= 0 && ti[last] === la && tj[last] === lb) { tw[last] += w; tc[last] += c; }
        else { ti.push(la); tj.push(lb); tw.push(w); tc.push(c); }
      }
      // Each line goes with at most one line of the other side, in order: the
      // chain of pairs with the most unchanged text. The pairs that may come
      // before pair t are a prefix of the list (everything before the pairs
      // that share a line with t), so a running maximum is enough.
      const T = ti.length;
      const from = new Int32Array(T);
      const pm = new Float64Array(T + 1), pa = new Int32Array(T + 1);
      pa[0] = -1;
      let si = 0, sj = 0;
      for (let t = 0; t < T; t++) {
        if (t === 0 || ti[t] !== ti[t - 1]) si = t;
        if (t === 0 || tj[t] !== tj[t - 1]) sj = t;
        const q = si < sj ? si : sj;
        const v = tw[t] + pm[q];
        from[t] = pa[q];
        if (v > pm[t]) { pm[t + 1] = v; pa[t + 1] = t; } else { pm[t + 1] = pm[t]; pa[t + 1] = pa[t]; }
      }
      const pairOf = new Int32Array(nl).fill(-1), same = new Uint8Array(nl);
      for (let t = pa[T]; t !== -1; t = from[t]) {
        const l = ti[t], r = tj[t];
        pairOf[l] = r;
        same[l] = tc[t] === A.first[l + 1] - A.first[l] && tc[t] === B.first[r + 1] - B.first[r] ? 1 : 0;
      }
      for (let i = 0, j = 0; i < nl || j < nr;) {
        if (i < nl && pairOf[i] === j) { type[k] = same[i] ? ROW_EQUAL : ROW_CHANGED; li[k] = i0 + i++; ri[k++] = j0 + j++; continue; }
        let i1x = i;
        while (i1x < nl && pairOf[i1x] === -1) i1x++;
        const j1x = i1x < nl ? pairOf[i1x] : nr;
        gapRows(i0 + i, i1x - i, j0 + j, j1x - j);
        i = i1x;
        j = j1x;
      }
      const collect = (S, fl, count, base, rg, off, flags) => {
        for (let l = 0; l < count; l++) {
          const s = S.first[l], e = S.first[l + 1] - 1;   // e: the line-break token
          let changed = 0, open = false;
          for (let q = s; q < e; q++) {
            if (!fl[q]) { open = false; continue; }
            changed++;
            if (open && rg[rg.length - 1] === S.ts[q]) rg[rg.length - 1] = S.te[q];
            else rg.push(S.ts[q], S.te[q]);
            open = true;
          }
          let f = fl[e] ? FL_BREAK : 0;
          if (e > s ? changed === e - s : fl[e]) f |= FL_FULL;
          flags[base + l] = f;
          off[base + l + 1] = rg.length;
        }
      };
      collect(A, fa, nl, i0, lr, lo, lf);
      collect(B, fb, nr, j0, rr, ro, rf);
    };

    // Identical lines at either end belong to every best alignment.
    let pre = 0;
    while (pre < n && pre < m && a[pre] === b[pre]) pre++;
    let suf = 0;
    while (suf < n - pre && suf < m - pre && a[n - 1 - suf] === b[m - 1 - suf]) suf++;
    const iEnd = n - suf, jEnd = m - suf;
    const sizeOf = (lines, from, to) => { let c = to - from; for (let i = from; i < to; i++) c += lines[i].length; return c; };
    equalRun(0, 0, pre);

    let exact = true;
    if (pre === iEnd || pre === jEnd) {
      plainHunk(pre, iEnd, pre, jEnd);
    } else {
      let done = false;
      if (sizeOf(L, pre, iEnd) <= LCS_MAX_TOKENS && sizeOf(R, pre, jEnd) <= LCS_MAX_TOKENS) {
        const A = tokenizeLines(L, pre, iEnd, prep, wordIds), B = tokenizeLines(R, pre, jEnd, prep, wordIds);
        limit.left = LCS_BUDGET;
        const res = align(A, B, true);
        stats.lcsWork = LCS_BUDGET - limit.left;
        if (res) { emit(A, B, res.fa, res.fb, pre, iEnd, pre, jEnd); done = true; }
      }
      if (!done) {
        // Too much for one exact run: keep the identical lines of a line diff
        // and compare what lies between them.
        exact = false;
        const sa = a.subarray(pre, iEnd), sb = b.subarray(pre, jEnd);
        const ca = new Uint8Array(sa.length), cb = new Uint8Array(sb.length);
        diffHistogram(sa, sb, ca, cb, idCount);   // cheap, and keeps a blank line or a brace as an anchor inside rewritten stretches
        compact(sa, ca, sa.length, cb, sb.length, L.slice(pre, iEnd));
        compact(sb, cb, sb.length, ca, sa.length, R.slice(pre, jEnd));
        const segs = segment(ca, cb, sa.length, sb.length, pre, pre);
        let pool = LCS_BUDGET;
        for (let t = 0; t < segs.length; t += 5) {
          const i0 = segs[t + 1], i1 = segs[t + 2], j0 = segs[t + 3], j1 = segs[t + 4];
          if (segs[t] !== 1) { equalRun(i0, j0, i1 - i0); continue; }
          let res = null, A = null, B = null;
          if (i1 > i0 && j1 > j0 && sizeOf(L, i0, i1) <= LCS_MAX_TOKENS && sizeOf(R, j0, j1) <= LCS_MAX_TOKENS) {
            A = tokenizeLines(L, i0, i1, prep, wordIds);
            B = tokenizeLines(R, j0, j1, prep, wordIds);
            // first the exact search, then the one with git's shortcuts; each within the hunk's share of the work
            for (let pass = 0; pass < 2 && !res && pool > 0; pass++) {
              const allow = Math.min(pool, LCS_HUNK_WORK * (A.n + B.n) + 1000000);
              limit.left = allow;
              res = align(A, B, pass === 0);
              pool -= allow - Math.max(limit.left, 0);
            }
          }
          if (res) emit(A, B, res.fa, res.fb, i0, i1, j0, j1);
          else plainHunk(i0, i1, j0, j1);
        }
      }
    }
    equalRun(iEnd, jEnd, suf);

    const out = finishRows(L, R, type, li, ri, k, opts);
    out.inl = { lo, lr: Int32Array.from(lr), lf, ro, rr: Int32Array.from(rr), rf };
    out.lcs = { unit: wordIds ? 'word' : 'char', exact };
    return out;
  }

  // Changed ranges and flags of both sides of row r of a whole-text result.
  function rowInline(res, r) {
    const q = res.inl, i = res.li[r], j = res.ri[r];
    return {
      l: i === -1 ? EMPTY : q.lr.subarray(q.lo[i], q.lo[i + 1]),
      r: j === -1 ? EMPTY : q.rr.subarray(q.ro[j], q.ro[j + 1]),
      lf: i === -1 ? 0 : q.lf[i],
      rf: j === -1 ? 0 : q.rf[j],
    };
  }

  function diffLines(L, R, opts) {
    opts = opts || {};
    const prep = makePrep(opts);
    const n = L.length, m = R.length;
    const ids = new Map();
    const a = new Int32Array(n), b = new Int32Array(m);
    for (let i = 0; i < n; i++) {
      const key = prep.key(L[i]);
      let id = ids.get(key);
      if (id === undefined) { id = ids.size; ids.set(key, id); }
      a[i] = id;
    }
    for (let j = 0; j < m; j++) {
      const key = prep.key(R[j]);
      let id = ids.get(key);
      if (id === undefined) { id = ids.size; ids.set(key, id); }
      b[j] = id;
    }
    const ca = new Uint8Array(n), cb = new Uint8Array(m);
    const algorithm = opts.algorithm || 'smart';
    if (algorithm === 'lcs') return diffWhole(L, R, a, b, ids.size, prep, opts);
    if (algorithm === 'myers') diffIds(a, b, ca, cb, ids.size, false);
    else if (algorithm === 'minimal') diffIds(a, b, ca, cb, ids.size, true);
    else if (algorithm === 'histogram') diffHistogram(a, b, ca, cb, ids.size);
    else diffPatience(a, b, ca, cb, ids.size);   // 'patience', and the starting point of 'smart'
    const scratch = algorithm === 'histogram' ? makeScratch(ids.size) : null;
    compact(a, ca, n, cb, m, L, scratch && { b, idCount: ids.size, scratch });
    compact(b, cb, m, ca, n, R, scratch && { b: a, idCount: ids.size, scratch });
    return buildRows(L, R, a, b, ca, cb, ids.size, prep, opts);
  }

  function compute(leftText, rightText, opts) {
    const t0 = Date.now();
    const l = splitLines(leftText), r = splitLines(rightText);
    const res = diffLines(l.lines, r.lines, opts);
    res.ms = Date.now() - t0;
    return res;
  }

  // ------------------------------------------------------------ inline diff

  const WORD_RE = /[\p{L}\p{N}_]+|\s+|[^\p{L}\p{N}_\s]/gu;
  const INLINE_MAX_CHARS = 20000;
  const INLINE_BUDGET = 4000000;   // work units for one pair of lines (a few milliseconds)

  function tokenize(cmp, mask, mode, starts, ends) {
    const n = cmp.length;
    if (mode === 'char') {
      for (let i = 0; i < n;) {
        const c = cmp.charCodeAt(i);
        const len = c >= 0xD800 && c <= 0xDBFF && i + 1 < n ? 2 : 1;
        if (!mask || !mask[i]) { starts.push(i); ends.push(i + len); }
        i += len;
      }
      return;
    }
    WORD_RE.lastIndex = 0;
    let mt;
    while ((mt = WORD_RE.exec(cmp)) !== null) {
      const s = mt.index, e = s + mt[0].length;
      if (!mask) { starts.push(s); ends.push(e); continue; }
      let p = s;
      while (p < e) {
        while (p < e && mask[p]) p++;
        if (p >= e) break;
        let q = p;
        while (q < e && !mask[q]) q++;
        starts.push(p);
        ends.push(q);
        p = q;
      }
    }
  }

  const EMPTY = new Int32Array(0);

  // Returns the changed character ranges of two paired lines:
  //   { l: Int32Array [start, end, ...], r: Int32Array [start, end, ...] }
  function inlineDiff(aLine, bLine, mode, prep) {
    if (aLine.length + bLine.length > INLINE_MAX_CHARS && mode !== 'word') mode = 'word';
    const pa = prep ? prep.inline(aLine) : { cmp: aLine, mask: null };
    const pb = prep ? prep.inline(bLine) : { cmp: bLine, mask: null };
    const tokMode = mode === 'char' ? 'char' : 'word';
    const as = [], ae = [], bs = [], be = [];
    tokenize(pa.cmp, pa.mask, tokMode, as, ae);
    tokenize(pb.cmp, pb.mask, tokMode, bs, be);
    const n = as.length, m = bs.length;
    if (n === 0 && m === 0) return { l: EMPTY, r: EMPTY };
    if (n > 60000 || m > 60000) {
      return { l: aLine.length ? Int32Array.of(0, aLine.length) : EMPTY, r: bLine.length ? Int32Array.of(0, bLine.length) : EMPTY };
    }

    const ids = new Map();
    const ia = new Int32Array(n), ib = new Int32Array(m);
    for (let i = 0; i < n; i++) {
      const t = pa.cmp.slice(as[i], ae[i]);
      let id = ids.get(t);
      if (id === undefined) { id = ids.size; ids.set(t, id); }
      ia[i] = id;
    }
    for (let j = 0; j < m; j++) {
      const t = pb.cmp.slice(bs[j], be[j]);
      let id = ids.get(t);
      if (id === undefined) { id = ids.size; ids.set(t, id); }
      ib[j] = id;
    }
    const ca = new Uint8Array(n), cb = new Uint8Array(m);
    // Two long lines with little in common (minified code, say) would take a
    // long time for a result nobody can read: past the budget both are marked as a whole.
    if (!diffInts(ia, n, ib, m, ca, cb, false, { left: INLINE_BUDGET })) {
      return { l: aLine.length ? Int32Array.of(0, aLine.length) : EMPTY, r: bLine.length ? Int32Array.of(0, bLine.length) : EMPTY };
    }

    // Edit script as chunks: [kind, aStart, aEnd, bStart, bEnd] in characters;
    // kind 0 = equal, 1 = changed. Positions of empty sides are still valid.
    let ops = [];
    let i = 0, j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && !ca[i] && !cb[j]) {
        const i0 = i, j0 = j;
        while (i < n && j < m && !ca[i] && !cb[j]) { i++; j++; }
        ops.push([0, as[i0], ae[i - 1], bs[j0], be[j - 1]]);
      } else {
        const i0 = i, j0 = j;
        while (i < n && ca[i]) i++;
        while (j < m && cb[j]) j++;
        if (i === i0 && j === j0) { if (i < n) i++; else j++; }
        const aPos = i0 < n ? as[i0] : pa.cmp.length, bPos = j0 < m ? bs[j0] : pb.cmp.length;
        ops.push([1, i > i0 ? as[i0] : aPos, i > i0 ? ae[i - 1] : aPos, j > j0 ? bs[j0] : bPos, j > j0 ? be[j - 1] : bPos]);
      }
    }

    if (mode === 'smart') {
      // Refine word replacements that share most of their characters:
      // "0.08" -> "0.0825" should only highlight "25".
      const refined = [];
      for (const op of ops) {
        const la = op[2] - op[1], lb = op[4] - op[3];
        if (op[0] === 1 && la > 0 && lb > 0 && la <= 200 && lb <= 200) {
          const sa = pa.cmp.slice(op[1], op[2]), sb = pb.cmp.slice(op[3], op[4]);
          const min = Math.min(la, lb), max = Math.max(la, lb);
          let p = 0;
          while (p < min && sa.charCodeAt(p) === sb.charCodeAt(p)) p++;
          let s = 0;
          while (s < min - p && sa.charCodeAt(la - 1 - s) === sb.charCodeAt(lb - 1 - s)) s++;
          // keep surrogate pairs intact
          if (p > 0 && (sa.charCodeAt(p - 1) & 0xFC00) === 0xD800) p--;
          if (s > 0 && (sa.charCodeAt(la - s) & 0xFC00) === 0xDC00) s--;
          if (p + s > 0 && (p + s) * 2 >= max) {
            if (p) refined.push([0, op[1], op[1] + p, op[3], op[3] + p]);
            if (la - p - s > 0 || lb - p - s > 0) refined.push([1, op[1] + p, op[2] - s, op[3] + p, op[4] - s]);
            if (s) refined.push([0, op[2] - s, op[2], op[4] - s, op[4]]);
            continue;
          }
        }
        refined.push(op);
      }
      // The refinement can leave two equal stretches in a row (the kept end of a
      // word, then the unchanged text after it): make them one, so that below an
      // equality is always followed by a change.
      let w = 0;
      for (let x = 0; x < refined.length; x++) {
        const op = refined[x], last = w ? refined[w - 1] : null;
        if (last && last[0] === 0 && op[0] === 0) refined[w - 1] = [0, last[1], op[2], last[3], op[4]];
        else refined[w++] = op;
      }
      refined.length = w;
      // Semantic clean-up: swallow short equalities that sit between larger
      // edits, they only make the result harder to read.
      const out = [];
      for (let x = 0; x < refined.length; x++) {
        const op = refined[x];
        const prev = out.length ? out[out.length - 1] : null;
        if (op[0] === 1 && prev && prev[0] === 1) {   // adjacent changes: merge
          prev[2] = op[2]; prev[4] = op[4];
          continue;
        }
        if (op[0] === 0 && prev && prev[0] === 1 && x + 1 < refined.length) {
          const next = refined[x + 1];
          const eq = Math.max(op[2] - op[1], op[4] - op[3]);
          const before = Math.max(prev[2] - prev[1], prev[4] - prev[3]);
          const after = Math.max(next[2] - next[1], next[4] - next[3]);
          if (next[0] === 1 && eq <= before && eq <= after && eq <= 4) {
            prev[2] = next[2]; prev[4] = next[4];
            x++;
            continue;
          }
        }
        out.push(op.slice());
      }
      ops = out;
    }

    const l = [], r = [];
    for (const op of ops) {
      if (op[0] !== 1) continue;
      if (op[2] > op[1]) { if (l.length && l[l.length - 1] === op[1]) l[l.length - 1] = op[2]; else l.push(op[1], op[2]); }
      if (op[4] > op[3]) { if (r.length && r[r.length - 1] === op[3]) r[r.length - 1] = op[4]; else r.push(op[3], op[4]); }
    }
    return { l: Int32Array.from(l), r: Int32Array.from(r) };
  }

  // ------------------------------------------------------------ patch export

  // Standard unified diff of the two line arrays, exact regardless of any
  // ignore option that was used for display: applying it to the left file
  // gives the right file byte for byte. That includes how lines end, which the
  // comparison itself does not count as a change. o.leftCrlf / o.rightCrlf say
  // that the lines of that side end with CR LF (a side has one kind of line end,
  // the one it is saved with). Such lines are written with their CR, as git
  // does, and are not the same as lines ending with LF. Nor is a last line
  // without a line end the same as one with it. (A lone CR as line end cannot
  // be expressed in a patch; such a side is written with LF.)
  function unifiedPatch(L, R, res, o) {
    o = o || {};
    const ctx = o.context == null ? 3 : o.context;
    const kinds = [], texts = [], lnos = [], rnos = [];
    const push = (kind, text, ln, rn) => { kinds.push(kind); texts.push(text); lnos.push(ln); rnos.push(rn); };
    const { type, li, ri, rows } = res;
    const lcr = !!o.leftCrlf, rcr = !!o.rightCrlf;
    const noEolL = (x) => x === L.length - 1 && !o.leftFinalNewline;
    const noEolR = (y) => y === R.length - 1 && !o.rightFinalNewline;
    const same = (r) => {
      const x = li[r], y = ri[r];
      return x !== -1 && y !== -1 && L[x] === R[y] && (type[r] === ROW_EQUAL || type[r] === ROW_IGNORED) &&
        noEolL(x) === noEolR(y) && (lcr === rcr || (noEolL(x) && noEolR(y)));
    };
    // the CR is part of the line end: a last line without a line end has none
    const textL = (x) => (lcr && !noEolL(x) ? L[x] + '\r' : L[x]);
    const textR = (y) => (rcr && !noEolR(y) ? R[y] + '\r' : R[y]);
    let r = 0;
    while (r < rows) {
      if (same(r)) { push(0, textL(li[r]), li[r], ri[r]); r++; continue; }
      const dels = [], adds = [];
      while (r < rows && !same(r)) {
        if (li[r] !== -1) dels.push(li[r]);
        if (ri[r] !== -1) adds.push(ri[r]);
        r++;
      }
      for (const x of dels) push(1, textL(x), x, -1);
      for (const y of adds) push(2, textR(y), -1, y);
    }

    const total = kinds.length;
    const out = [];
    out.push('--- ' + (o.leftName || 'a'));
    out.push('+++ ' + (o.rightName || 'b'));
    let any = false;
    let idx = 0;
    let lcount = 0, rcount = 0;         // lines consumed before idx
    const lAt = new Int32Array(total + 1), rAt = new Int32Array(total + 1);
    for (let x = 0; x < total; x++) {
      lAt[x] = lcount; rAt[x] = rcount;
      if (kinds[x] !== 2) lcount++;
      if (kinds[x] !== 1) rcount++;
    }
    lAt[total] = lcount; rAt[total] = rcount;

    while (idx < total) {
      while (idx < total && kinds[idx] === 0) idx++;
      if (idx >= total) break;
      any = true;
      const start = Math.max(0, idx - ctx);
      let end = idx;
      // extend while further changes are within 2*ctx lines
      for (;;) {
        while (end < total && kinds[end] !== 0) end++;
        let gap = end;
        while (gap < total && kinds[gap] === 0 && gap - end <= 2 * ctx) gap++;
        if (gap < total && kinds[gap] !== 0 && gap - end <= 2 * ctx) { end = gap; continue; }
        break;
      }
      const stop = Math.min(total, end + ctx);
      const lLen = lAt[stop] - lAt[start], rLen = rAt[stop] - rAt[start];
      const lStart = lLen === 0 ? lAt[start] : lAt[start] + 1;
      const rStart = rLen === 0 ? rAt[start] : rAt[start] + 1;
      out.push('@@ -' + lStart + (lLen === 1 ? '' : ',' + lLen) + ' +' + rStart + (rLen === 1 ? '' : ',' + rLen) + ' @@');
      for (let x = start; x < stop; x++) {
        const kind = kinds[x];
        out.push((kind === 0 ? ' ' : kind === 1 ? '-' : '+') + texts[x]);
        if (kind === 2 ? noEolR(rnos[x]) : noEolL(lnos[x])) out.push('\\ No newline at end of file');
      }
      idx = stop;
    }
    return any ? out.join('\n') + '\n' : '';
  }

  // ---------------------------------------------------------- three-way merge

  // Splits a three-way merge into chunks, in order. Each chunk is
  //   { kind, base: [from, to], local: [from, to], remote: [from, to] }
  // with kind 'same' (untouched), 'local' / 'remote' (changed on one side only),
  // 'both' (the same change on both sides) or 'conflict' (changed differently).
  function merge3(B, L, R) {
    // map[i]: the line of X that is base line i, as git's histogram diff matches them (-1: changed or gone)
    const mapTo = (X) => {
      const ids = new Map();
      const intern = (s) => { let id = ids.get(s); if (id === undefined) { id = ids.size; ids.set(s, id); } return id; };
      const a = new Int32Array(B.length), b = new Int32Array(X.length);
      for (let i = 0; i < a.length; i++) a[i] = intern(B[i]);
      for (let j = 0; j < b.length; j++) b[j] = intern(X[j]);
      const ca = new Uint8Array(a.length), cb = new Uint8Array(b.length);
      diffHistogram(a, b, ca, cb, ids.size);
      const scratch = makeScratch(ids.size);
      compact(a, ca, a.length, cb, b.length, B, { b, idCount: ids.size, scratch });
      compact(b, cb, b.length, ca, a.length, X, { b: a, idCount: ids.size, scratch });
      const map = new Int32Array(a.length).fill(-1);
      for (let i = 0, j = 0; i < a.length; i++) {
        if (ca[i]) continue;
        while (cb[j]) j++;
        map[i] = j++;
      }
      return map;
    };
    const mL = mapTo(L), mR = mapTo(R);
    const nb = B.length, nl = L.length, nr = R.length;
    const eq = (X, x0, x1, Y, y0, y1) => {
      if (x1 - x0 !== y1 - y0) return false;
      for (let k = 0; k < x1 - x0; k++) if (X[x0 + k] !== Y[y0 + k]) return false;
      return true;
    };
    const chunks = [];
    const push = (kind, b0, b1, l0, l1, r0, r1) => {
      if (b0 === b1 && l0 === l1 && r0 === r1) return;
      const last = chunks[chunks.length - 1];
      if (last && last.kind === kind && kind !== 'conflict') {
        last.base[1] = b1; last.local[1] = l1; last.remote[1] = r1;
      } else {
        chunks.push({ kind, base: [b0, b1], local: [l0, l1], remote: [r0, r1] });
      }
    };
    let b = 0, l = 0, r = 0;
    while (b < nb || l < nl || r < nr) {
      if (b < nb && mL[b] === l && mR[b] === r) {
        const s = b;
        while (b < nb && mL[b] === l && mR[b] === r) { b++; l++; r++; }
        push('same', s, b, l - (b - s), l, r - (b - s), r);
        continue;
      }
      // everything up to the next base line that survives on both sides
      let b2 = b;
      while (b2 < nb && !(mL[b2] !== -1 && mR[b2] !== -1 && mL[b2] >= l && mR[b2] >= r)) b2++;
      const l2 = b2 < nb ? mL[b2] : nl, r2 = b2 < nb ? mR[b2] : nr;
      const localSame = eq(B, b, b2, L, l, l2), remoteSame = eq(B, b, b2, R, r, r2);
      if (localSame && remoteSame) push('same', b, b2, l, l2, r, r2);
      else if (localSame) push('remote', b, b2, l, l2, r, r2);
      else if (remoteSame) push('local', b, b2, l, l2, r, r2);
      else if (eq(L, l, l2, R, r, r2)) push('both', b, b2, l, l2, r, r2);
      else {
        // keep the conflict as small as possible: identical lines at its start and end are not in dispute
        let p = 0;
        while (l + p < l2 && r + p < r2 && L[l + p] === R[r + p]) p++;
        let q = 0;
        while (l2 - q > l + p && r2 - q > r + p && L[l2 - 1 - q] === R[r2 - 1 - q]) q++;
        push('both', b, b, l, l + p, r, r + p);
        chunks.push({ kind: 'conflict', base: [b, b2], local: [l + p, l2 - q], remote: [r + p, r2 - q] });
        push('both', b2, b2, l2 - q, l2, r2 - q, r2);
      }
      b = b2; l = l2; r = r2;
    }
    return chunks;
  }

  // Lines of the merged text. choices[i] decides chunk i: 'base', 'local',
  // 'remote', 'both' (local then remote) or 'both-rl'; without a choice a
  // chunk yields its natural result, and a conflict yields conflict markers.
  function mergeResult(chunks, choices, B, L, R, labels) {
    const out = [];
    const add = (X, range) => { for (let i = range[0]; i < range[1]; i++) out.push(X[i]); };
    labels = labels || {};
    chunks.forEach((c, i) => {
      const choice = choices && choices[i];
      const pick = choice || (c.kind === 'remote' ? 'remote' : c.kind === 'conflict' ? null : 'local');
      if (pick === 'base') add(B, c.base);
      else if (pick === 'local') add(L, c.local);
      else if (pick === 'remote') add(R, c.remote);
      else if (pick === 'both') { add(L, c.local); add(R, c.remote); }
      else if (pick === 'both-rl') { add(R, c.remote); add(L, c.local); }
      else {
        out.push('<<<<<<< ' + (labels.local || 'LOCAL'));
        add(L, c.local);
        out.push('=======');
        add(R, c.remote);
        out.push('>>>>>>> ' + (labels.remote || 'REMOTE'));
      }
    });
    return out;
  }

  // -------------------------------------------------------------- transforms

  // Pretty-prints JSON with the keys of every object sorted. The text is
  // formatted as it stands rather than parsed into values and written out
  // again: a number keeps every digit it has (JSON.parse would turn
  // 12345678901234567890 into 12345678901234567000 and 1.0 into 1 - on both
  // sides of a comparison, hiding the difference). Strings get the standard
  // escaping. Throws on anything that is not valid JSON.
  function formatJson(text) {
    const n = text.length;
    let i = 0;
    const fail = () => { throw new SyntaxError('Invalid JSON at position ' + i); };
    const skip = () => { for (let c; i < n && ((c = text.charCodeAt(i)) === 32 || c === 10 || c === 13 || c === 9);) i++; };
    const NUMBER = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
    const STRING = /"(?:[^"\\\u0000-\u001f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*"/y;
    const string = () => {
      STRING.lastIndex = i;
      const m = STRING.exec(text);
      if (!m) fail();
      i = STRING.lastIndex;
      return JSON.parse(m[0]);
    };
    const value = (indent) => {
      skip();
      const c = text[i], inner = indent + '  ';
      if (c === '{') {
        i++;
        const members = new Map();   // a key given twice: the last one counts, as everywhere else
        skip();
        if (text[i] === '}') { i++; return '{}'; }
        for (;;) {
          skip();
          const key = string();
          skip();
          if (text[i] !== ':') fail();
          i++;
          members.set(key, value(inner));
          skip();
          if (text[i] === ',') { i++; continue; }
          if (text[i] === '}') { i++; break; }
          fail();
        }
        return '{\n' + Array.from(members.keys()).sort().map((k) => inner + JSON.stringify(k) + ': ' + members.get(k)).join(',\n') + '\n' + indent + '}';
      }
      if (c === '[') {
        i++;
        const items = [];
        skip();
        if (text[i] === ']') { i++; return '[]'; }
        for (;;) {
          items.push(inner + value(inner));
          skip();
          if (text[i] === ',') { i++; continue; }
          if (text[i] === ']') { i++; break; }
          fail();
        }
        return '[\n' + items.join(',\n') + '\n' + indent + ']';
      }
      if (c === '"') return JSON.stringify(string());
      for (const word of ['true', 'false', 'null']) if (text.startsWith(word, i)) { i += word.length; return word; }
      NUMBER.lastIndex = i;
      const m = NUMBER.exec(text);
      if (!m) fail();
      i = NUMBER.lastIndex;
      return m[0];
    };
    const out = value('');
    skip();
    if (i !== n) fail();
    return out + '\n';
  }

  const transforms = {
    lowercase: (t) => t.toLowerCase(),
    uppercase: (t) => t.toUpperCase(),
    sortLines: (t) => {
      const s = splitLines(t);
      s.lines.sort((x, y) => (x < y ? -1 : x > y ? 1 : 0));
      return joinLines(s.lines, s.eolChars, s.finalNewline);
    },
    joinLines: (t) => splitLines(t).lines.map((x) => x.trim()).filter((x) => x !== '').join(' '),
    trim: (t) => {
      const s = splitLines(t);
      return joinLines(s.lines.map((x) => x.trim()), s.eolChars, s.finalNewline);
    },
    removeBlankLines: (t) => {
      const s = splitLines(t);
      return joinLines(s.lines.filter((x) => !isBlank(x)), s.eolChars, s.finalNewline);
    },
    dedupeLines: (t) => {
      const s = splitLines(t);
      const seen = new Set();
      return joinLines(s.lines.filter((x) => (seen.has(x) ? false : (seen.add(x), true))), s.eolChars, s.finalNewline);
    },
    formatJson,   // throws on invalid JSON
  };

  return {
    ROW_EQUAL, ROW_REMOVED, ROW_ADDED, ROW_CHANGED, ROW_IGNORED, ROW_REPLACED,
    diffInts, diffIds, splitLines, joinLines, isBlank, makePrep, diffLines, compute,
    inlineDiff, rowInline, unifiedPatch, transforms, stats, ALGORITHMS, merge3, mergeResult,
    lcsLimits: { budget: LCS_BUDGET, maxTokens: LCS_MAX_TOKENS },
  };
})();

// Worker entry point: { id, left, right, opts } -> result with transferable arrays.
if (typeof self !== 'undefined' && typeof window === 'undefined' && typeof importScripts === 'function') {
  self.onmessage = (e) => {
    const { id, left, right, opts } = e.data;
    try {
      const res = DiffEngine.compute(left, right, opts);
      res.id = id;
      const move = [res.type.buffer, res.li.buffer, res.ri.buffer, res.blocks.buffer];
      if (res.inl) for (const key of ['lo', 'lr', 'lf', 'ro', 'rr', 'rf']) move.push(res.inl[key].buffer);
      self.postMessage(res, move);
    } catch (err) {
      self.postMessage({ id, error: String(err && err.message || err) });
    }
  };
}
