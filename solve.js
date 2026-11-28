// diff-speed-01: a faster drop-in for makefun-diff 1.0.0.
// Same patch for every input, byte for byte; only the work is different.
//
// The reference spends its time building a linked list of path objects, one
// allocation per edit step, and comparing lines as strings. This module does
// the same Myers greedy search, with the same tie-break (a deletion wins when
// deletion and insertion reach the same point) and the same snake-following,
// but over lines hashed once to small integers, with the furthest-x per
// diagonal kept in flat Int32Arrays and the whole V history in one flat array
// that is reused across cases. No objects are allocated in the search loop.
//
// Lines are kept as the split parts of the text (without their "\n"); a line
// is identified by its content plus a flag bit for the one line that can end
// its text without a newline, which is the only way two lines of the same
// content can differ. run(input) returns makefun-diff 1.0.0's patch of
// { old, new } as one string.

const FORMAT = 'makefun-diff/1';
const CONTEXT = 3;
const KEEP = 0;
const DELETE = 1;
const INSERT = 2;
/** The flag bit marking the last line of a text that ends without "\n". */
const NO_NL = 0x40000000;

// The V history, reused across cases: snapshot d starts at flat offset d*d
// and holds 2d+1 entries (diagonal k at index k+d); -1 means no path.
let hist = new Int32Array(64 * 64);
let histCap = 64;
function ensureHist(d) {
  if ((d + 1) * (d + 1) <= hist.length) return;
  let nc = histCap;
  while ((d + 1) * (d + 1) > nc * nc) nc *= 2;
  const nh = new Int32Array(nc * nc);
  nh.set(hist);
  hist = nh;
  histCap = nc;
}

/**
 * Myers's greedy search on hashed lines, returning the edit runs
 * [{ kind, count }] for a[0..n) into b[0..m): the same script makefun-diff's
 * search finds, with its tie-break and its snake-following.
 */
function editRuns(a, b, n, m) {
  // d = 0: the snake from (0, 0).
  ensureHist(0);
  let x = 0;
  let y = 0;
  while (x < n && y < m && a[x] === b[y]) {
    x++;
    y++;
  }
  hist[0] = x;
  let D = -1;
  if (x >= n && y >= m) {
    D = 0;
  } else {
    const maxEdit = n + m;
    outer: for (let d = 1; d <= maxEdit; d++) {
      ensureHist(d);
      const base = d * d;
      const prev = (d - 1) * (d - 1);
      const pm = d - 1;
      // k = -d: only the insertion from diagonal -d+1 can reach it.
      let k = -d;
      {
        const v = hist[prev + (k + 1) + pm];
        if (v >= 0 && v - (k + 1) < m) {
          let xx = v;
          let yy = xx - k;
          while (xx < n && yy < m && a[xx] === b[yy]) {
            xx++;
            yy++;
          }
          hist[base + k + d] = xx;
          if (xx >= n && yy >= m) {
            D = d;
            break outer;
          }
        } else {
          hist[base + k + d] = -1;
        }
      }
      // -d < k < d: both candidates, deletion winning the tie.
      for (k = -d + 2; k <= d - 2; k += 2) {
        const vDel = hist[prev + (k - 1) + pm];
        const vIns = hist[prev + (k + 1) + pm];
        let xx;
        if (vDel >= 0 && vDel < n && (vIns < 0 || vIns - (k + 1) >= m || vDel + 1 >= vIns)) xx = vDel + 1;
        else if (vIns >= 0 && vIns - (k + 1) < m) xx = vIns;
        else {
          hist[base + k + d] = -1;
          continue;
        }
        let yy = xx - k;
        while (xx < n && yy < m && a[xx] === b[yy]) {
          xx++;
          yy++;
        }
        hist[base + k + d] = xx;
        if (xx >= n && yy >= m) {
          D = d;
          break outer;
        }
      }
      // k = d: only the deletion from diagonal d-1 can reach it.
      k = d;
      {
        const v = hist[prev + (k - 1) + pm];
        if (v >= 0 && v < n) {
          let xx = v + 1;
          let yy = xx - k;
          while (xx < n && yy < m && a[xx] === b[yy]) {
            xx++;
            yy++;
          }
          hist[base + k + d] = xx;
          if (xx >= n && yy >= m) {
            D = d;
            break outer;
          }
        } else {
          hist[base + k + d] = -1;
        }
      }
    }
  }
  if (D < 0) throw new Error('makefun-diff: the search ended without reaching both ends');

  // Backtrack from (n, m) at depth D, re-applying the same choice rule.
  const rev = [];
  let cx = n;
  let cy = m;
  for (let d = D; d >= 1; d--) {
    const k = cx - cy;
    const prev = (d - 1) * (d - 1);
    const pm = d - 1;
    let byDel = -2;
    let pxDel = 0;
    if (k - 1 >= -(d - 1) && k - 1 <= d - 1) {
      const v = hist[prev + (k - 1) + pm];
      if (v >= 0 && v < n) {
        byDel = v + 1;
        pxDel = v;
      }
    }
    let byIns = -2;
    let pxIns = 0;
    if (k + 1 >= -(d - 1) && k + 1 <= d - 1) {
      const v = hist[prev + (k + 1) + pm];
      if (v >= 0 && v - (k + 1) < m) {
        byIns = v;
        pxIns = v;
      }
    }
    if (byDel >= byIns) {
      const snake = cx - byDel;
      if (snake > 0) rev.push(KEEP, snake);
      rev.push(DELETE, 1);
      cx = pxDel;
      cy = pxDel - (k - 1);
    } else {
      const snake = cx - byIns;
      if (snake > 0) rev.push(KEEP, snake);
      rev.push(INSERT, 1);
      cx = pxIns;
      cy = pxIns - (k + 1);
    }
  }
  if (cx > 0) rev.push(KEEP, cx);
  const runs = [];
  for (let i = rev.length - 2; i >= 0; i -= 2) {
    const kind = rev[i];
    const count = rev[i + 1];
    const last = runs.length > 0 ? runs[runs.length - 1] : null;
    if (last !== null && last.kind === kind) last.count += count;
    else runs.push({ kind, count });
  }
  return runs;
}

/** A text's lines as split parts, without their "\n". */
function tokenize(text) {
  const parts = text.split('\n');
  // A trailing "" after the last "\n" is not a line; the empty text has none.
  if (parts.length > 0 && parts[parts.length - 1] === '') parts.length -= 1;
  return parts;
}

/** make.fun's own patch of input.old into input.new (the header). */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const aLines = tokenize(input.old);
  const bLines = tokenize(input.new);
  const n = aLines.length;
  const m = bLines.length;
  // The last line ends without a newline exactly when the text does not end in one.
  const aNoNl = n > 0 && !input.old.endsWith('\n');
  const bNoNl = m > 0 && !input.new.endsWith('\n');

  // Hash every line to an integer id, once; the search compares ids. The
  // last line of a text that ends without a newline carries the NO_NL bit,
  // so it can never equal the same content with a newline.
  const ids = new Map();
  const a = new Int32Array(n);
  const b = new Int32Array(m);
  for (let i = 0; i < n; i++) {
    const s = aLines[i];
    let id = ids.get(s);
    if (id === undefined) {
      id = ids.size;
      ids.set(s, id);
    }
    a[i] = i === n - 1 && aNoNl ? id | NO_NL : id;
  }
  for (let i = 0; i < m; i++) {
    const s = bLines[i];
    let id = ids.get(s);
    if (id === undefined) {
      id = ids.size;
      ids.set(s, id);
    }
    b[i] = i === m - 1 && bNoNl ? id | NO_NL : id;
  }

  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && a[n - 1 - suffix] === b[m - 1 - suffix]) suffix++;
  const runs = [];
  if (prefix > 0) runs.push({ kind: KEEP, count: prefix });
  const n2 = n - prefix - suffix;
  const m2 = m - prefix - suffix;
  if (n2 > 0 || m2 > 0) {
    const mid = editRuns(a.subarray(prefix, n - suffix), b.subarray(prefix, m - suffix), n2, m2);
    for (const r of mid) {
      const last = runs.length > 0 ? runs[runs.length - 1] : null;
      if (last !== null && last.kind === r.kind) last.count += r.count;
      else runs.push(r);
    }
  }
  if (suffix > 0) {
    const last = runs.length > 0 ? runs[runs.length - 1] : null;
    if (last !== null && last.kind === KEEP) last.count += suffix;
    else runs.push({ kind: KEEP, count: suffix });
  }

  // The change runs: each a stretch of deletions and insertions between two kept lines, at old line o and new line p.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const r of runs) {
    if (r.kind === KEEP) {
      o += r.count;
      p += r.count;
      continue;
    }
    let c = changes.length > 0 ? changes[changes.length - 1] : undefined;
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (r.kind === DELETE) {
      c.dels += r.count;
      o += r.count;
      deleted += r.count;
    } else {
      c.ins += r.count;
      p += r.count;
      inserted += r.count;
    }
  }

  // The hunks: change runs at most 2 * CONTEXT kept lines apart share one.
  const hunks = [];
  for (const c of changes) {
    const h = hunks.length > 0 ? hunks[hunks.length - 1] : undefined;
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }
  // A line as the patch writes it: its op, the line, a newline, and "%" on a
  // line of its own when it ends its text without one.
  const written = (op, lines, i, noNlLast) => {
    const last = i === lines.length - 1 && noNlLast;
    return last ? op + lines[i] + '\n%\n' : op + lines[i] + '\n';
  };
  const out = [FORMAT + ' old=' + n + ' new=' + m + ' hunks=' + hunks.length + ' deleted=' + deleted + ' inserted=' + inserted + '\n'];
  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push('@ ' + (oldStart + 1) + ' ' + (oldEnd - oldStart) + ' ' + (newStart + 1) + ' ' + (newEnd - newStart) + '\n');
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) out.push(written('=', aLines, at, aNoNl));
      for (let i = 0; i < c.dels; i++) out.push(written('-', aLines, c.o + i, aNoNl));
      for (let i = 0; i < c.ins; i++) out.push(written('+', bLines, c.p + i, bNoNl));
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) out.push(written('=', aLines, at, aNoNl));
  }
  return out.join('');
}
