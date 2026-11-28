// solve.js — a fast drop-in for makefun-diff 1.0.0.
//
// run(input) returns exactly makefun-diff 1.0.0's patch of { old, new }:
// the same lines, the same Myers search with make.fun's tie-break (a
// deletion wins when deletion and insertion reach one point), the same
// hunks — but computed on integer line ids with flat typed-array traces
// (16-bit rows where they fit, 32-bit otherwise) instead of the
// reference's linked path objects, so no object is allocated per step of
// the search.
//
// The rules, restated from the reference header:
// * A text is cut after every "\n" (the only separator; a "\r" is part of
//   its line), and a last line with no "\n" is a line too. The empty text
//   has no lines; "\n" has one, an empty line. Two lines are equal only
//   when they are the same code units, their "\n" (or its absence)
//   included.
// * The common prefix of lines is kept, then the common suffix of the
//   lines left. Between them, Myers's greedy search runs from the first
//   lines: for d = 0, 1, 2, ... edits and each diagonal k = x - y from -d
//   to d in steps of 2 (x old lines and y new lines consumed), the furthest
//   point a path of d edits reaches on k is either one old line past the
//   furthest (d-1)-point on diagonal k - 1 (a deletion) or one new line
//   past the furthest (d-1)-point on diagonal k + 1 (an insertion),
//   whichever lies further into the old text, and the deletion when both
//   reach the same point; a move past the end of either text is no
//   candidate, and no edge diagonal is pruned. From that point the path
//   keeps every line equal in both texts as far as it can. The first path
//   to reach the ends of both texts is the edit script.
// * The patch: a line "makefun-diff/1 old=N new=M hunks=H deleted=D
//   inserted=I" (the line counts, hunks, deleted and inserted lines), then
//   each hunk's line "@ os ol ns nl" (os one more than the old lines before
//   the hunk, ol the old lines it covers, ns and nl the same in the new
//   text) and one line per line it covers, "=" and the line if kept, "-"
//   if deleted, "+" if inserted; each run of changes lists its deletions
//   before its insertions and shows up to 3 kept lines before and after
//   it, and two runs at most 6 kept lines apart share a hunk. A line that
//   ends its text with no newline is written with one and followed by a
//   line "%". Identical texts are the first line alone.

/** The patch's first word. */
const FORMAT = 'makefun-diff/1';

/** The kept lines a hunk shows before and after each change run. */
const CONTEXT = 3;

/** Run kinds: kept, deleted, inserted. */
const KEEP = 0;
const DELETE = 1;
const INSERT = 2;

/** The op characters the patch writes for each run kind. */
const OP = ['=', '-', '+'];

/**
 * A text's lines, each with its "\n" (the last one without, when the text
 * does not end in one). Mirrors the reference tokenize exactly.
 */
function tokenize(text) {
  const parts = text.split('\n');
  const last = parts.length - 1;
  const lines = new Array(parts.length);
  for (let i = 0; i < last; i++) lines[i] = parts[i] + '\n';
  if (parts[last] !== '') lines[last] = parts[last];
  else lines.length = last;
  return lines;
}

/**
 * Both texts' lines as integer ids, equal lines sharing one id. The ids
 * make the search's equality tests single integer compares and keep the
 * search from chasing string pointers.
 */
function intern(aLines, bLines) {
  const map = new Map();
  const a = new Int32Array(aLines.length);
  const b = new Int32Array(bLines.length);
  let next = 0;
  for (let i = 0; i < aLines.length; i++) {
    const s = aLines[i];
    let id = map.get(s);
    if (id === undefined) {
      id = next++;
      map.set(s, id);
    }
    a[i] = id;
  }
  for (let i = 0; i < bLines.length; i++) {
    const s = bLines[i];
    let id = map.get(s);
    if (id === undefined) {
      id = next++;
      map.set(s, id);
    }
    b[i] = id;
  }
  return [a, b];
}

/**
 * The edit script's runs for the middle slices a[a0..a1) into b[b0..b1),
 * as [kind, count] pairs in order, kinds KEEP/DELETE/INSERT. The search
 * is the reference's, step for step: the same diagonals, the same
 * candidates, the same tie-break, the same snakes, the same first
 * finishing path — only the bookkeeping differs (a flat trace of the
 * furthest x per diagonal per d, stored as x + 1 with 0 for "no path",
 * instead of a linked list of path objects).
 */
function editRuns(a, a0, a1, b, b0, b1) {
  const A = a1 - a0;
  const B = b1 - b0;
  // x + 1 never exceeds 40,002 on this competition's cases (at most
  // 40,000 lines), so a 16-bit trace halves the trace's bytes; larger
  // inputs fall back to 32-bit rows.
  const Row = A < 65000 && B < 65000 ? Uint16Array : Int32Array;
  const trace = [];
  // d = 0: the snake from the first lines.
  let x = 0;
  let y = 0;
  let xx = 0;
  while (x < A && y < B && a[a0 + x] === b[b0 + y]) {
    x++;
    y++;
  }
  // Rows are padded by two slots on each side, so the (d-1) reads at
  // idx - 2 and idx never run off either end: the pad slots read as 0,
  // the "no path" sentinel, exactly like the reference's undefined slot.
  const PAD = 2;
  let row = new Row(1 + 2 * PAD);
  row[PAD] = x + 1;
  trace.push(row);
  let D = 0;
  let K = 0;
  let found = x >= A && y >= B;
  for (let d = 1; !found && d <= A + B; d++) {
    row = new Row(2 * d + 1 + 2 * PAD);
    const prev = trace[d - 1];
    let idx = 0; // k + d, the row slot for k; it advances by 2 per step
    for (let k = -d; k <= d; k += 2, idx += 2) {
      // The (d-1)-points on k - 1 (deletion's source) and k + 1
      // (insertion's source); 0 is "no path", read from a pad slot.
      const sRm = prev[idx - 2 + PAD];
      const sAd = prev[idx + PAD];
      const xRm = sRm - 1;
      const xAd = sAd - 1;
      const canRm = sRm !== 0 && xRm < A;
      const canAd = sAd !== 0 && xAd - (k + 1) < B;
      if (!canRm && !canAd) {
        row[idx + PAD] = 0;
        continue;
      }
      // The move further into the old text; the deletion on a tie.
      if (canRm && (!canAd || xRm + 1 >= xAd)) xx = xRm + 1;
      else xx = xAd;
      let yy = xx - k;
      while (xx < A && yy < B && a[a0 + xx] === b[b0 + yy]) {
        xx++;
        yy++;
      }
      row[idx + PAD] = xx + 1;
      if (xx >= A && yy >= B) {
        D = d;
        K = k;
        found = true;
        break;
      }
    }
    trace.push(row);
  }
  if (!found) throw new Error('diff: the search ended without reaching both ends');

  // Backtrack from (D, K): each step re-derives the move the forward
  // search took into (d, k), records the snake before it as KEEP and the
  // move itself, then steps to the (d-1)-point it came from.
  const rev = [];
  let k = K;
  xx = trace[D][K + D + PAD] - 1;
  for (let d = D; d >= 1; d--) {
    const prev = trace[d - 1];
    const sRm = prev[k + d - 2 + PAD] | 0;
    const sAd = prev[k + d + PAD] | 0;
    const xRm = sRm - 1;
    const xAd = sAd - 1;
    const canRm = sRm !== 0 && xRm < A;
    const canAd = sAd !== 0 && xAd - (k + 1) < B;
    let del;
    let xPre;
    if (canRm && (!canAd || xRm + 1 >= xAd)) {
      del = true;
      xPre = xRm + 1;
    } else {
      del = false;
      xPre = xAd;
    }
    if (xx - xPre > 0) rev.push([KEEP, xx - xPre]);
    rev.push([del ? DELETE : INSERT, 1]);
    if (del) {
      k = k - 1;
      xx = xRm;
    } else {
      k = k + 1;
      xx = xAd;
    }
  }
  if (xx > 0) rev.push([KEEP, xx]);
  // Reverse, merging runs of one kind (the reference's addToPath merges
  // a move into the run before it when the kind matches).
  const runs = [];
  for (let i = rev.length - 1; i >= 0; i--) {
    const [kind, count] = rev[i];
    const last = runs[runs.length - 1];
    if (last !== undefined && last[0] === kind) last[1] += count;
    else runs.push([kind, count]);
  }
  return runs;
}

/** A line as the patch writes it: its op, the line, a newline, and "%" on a line of its own when it had none. */
function written(kind, line) {
  return line.endsWith('\n') ? `${OP[kind]}${line}` : `${OP[kind]}${line}\n%\n`;
}

/** make.fun's own patch of input.old into input.new (the header's rule). */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const a = tokenize(input.old);
  const b = tokenize(input.new);
  const n = a.length;
  const m = b.length;
  const [ai, bi] = intern(a, b);
  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && ai[prefix] === bi[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && ai[n - 1 - suffix] === bi[m - 1 - suffix]) suffix++;
  const runs = [];
  if (prefix > 0) runs.push([KEEP, prefix]);
  runs.push(...editRuns(ai, prefix, n - suffix, bi, prefix, m - suffix));
  if (suffix > 0) runs.push([KEEP, suffix]);

  // The change runs: each a stretch of deletions and insertions between two kept lines, at old line o and new line p.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const [kind, count] of runs) {
    if (kind === KEEP) {
      o += count;
      p += count;
      continue;
    }
    let c = changes[changes.length - 1];
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (kind === DELETE) {
      c.dels += count;
      o += count;
      deleted += count;
    } else {
      c.ins += count;
      p += count;
      inserted += count;
    }
  }

  // The hunks: change runs at most 2 * CONTEXT kept lines apart share one.
  const hunks = [];
  for (const c of changes) {
    const h = hunks[hunks.length - 1];
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }
  const out = [`${FORMAT} old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) out.push(written(KEEP, a[at]));
      for (let i = 0; i < c.dels; i++) out.push(written(DELETE, a[c.o + i]));
      for (let i = 0; i < c.ins; i++) out.push(written(INSERT, b[c.p + i]));
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) out.push(written(KEEP, a[at]));
  }
  return out.join('');
}
