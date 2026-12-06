export const normUld = (s) => s.toUpperCase().replace(/[^A-Z0-9]/g, '');
const ULD_RE = /^[A-Z]{3}\d{4,5}[A-Z0-9]{2}$/;
const POS_RE = /^(A\d{1,2}[LR]?|C\d{1,2}|\d{2}|BULK)$/i; // C7 = a pallet position in the main-deck centre
const Y_TOL = 6;

// ---- OCR repair helpers --------------------------------------------------------------------------
const CONF = new Set(['1I', '1L', 'IL', '0O', '0Q', '0D', '5S', '8B', '38', '58', '8S', '68', '8E', '6E', '6G', '7T', '2Z', '0U', '4A', '9G', '1T']);
const subCost = (a, b) => (a === b ? 0 : CONF.has([a, b].sort().join('')) ? 0.25 : 1);

/** Levenshtein where look-alike characters (I/1, S/8, 3/8 …) are cheap to swap. */
export function wdist(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++)
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + subCost(a[i - 1], b[j - 1]));
  return d[a.length][b.length];
}

const DIGIT_LOOK = { Z: 2, D: 4, S: 5, G: 6, T: 7, B: 8, I: 1, L: 1, O: 0, E: 6, Q: 0 };

/** 'A4L' stays; OCR junk like 'AdL', 'ASR', 'AzL', 'ATR' becomes A4L/A5R/A2L/A7R. */
function parsePos(str) {
  const t = str.trim().toUpperCase();
  if (POS_RE.test(t)) return { pos: t === 'BULK' ? 'BULK' : t };
  const m = /^A(.{1,2})([LR])$/.exec(t);
  if (m) {
    const n = Number([...m[1]].map((c) => (/\d/.test(c) ? c : DIGIT_LOOK[c] ?? '?')).join(''));
    if (n >= 2 && n <= 12) return { pos: `A${n}${m[2]}` };
    return { pos: null, side: m[2] }; // side known, number lost (e.g. 'AL')
  }
  const m2 = /^A([LR])$/.exec(t);
  return m2 ? { pos: null, side: m2[1] } : null;
}

/** Token that could be an ULD (possibly damaged by OCR): 8-11 chars, 3 leading letters, mostly digit-like after. */
function looksLikeUld(str) {
  const t = normUld(str);
  if (t.length < 8 || t.length > 11 || !/^[A-Z]{3}/.test(t) || /AMAZ|ZON|COMAT|CUSTOM/.test(t)) return false;
  const rest = t.slice(3);
  return [...rest].filter((c) => /[0-9IOSBTZEGQ]/.test(c)).length / rest.length >= 0.6;
}

const median = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : 0; };
/** Splits sorted numbers wherever the gap exceeds `gap`; returns arrays of values. */
function clusters(vals, gap) {
  const s = [...vals].sort((a, b) => a - b), out = [];
  for (const v of s) (out.length && v - out[out.length - 1].at(-1) <= gap ? out[out.length - 1].push(v) : out.push([v]));
  return out;
}

/**
 * Match every row's ULD to the breakdown. All (token, known ULD) pairs are ranked by edit cost (look-alike
 * characters like I/1, S/8, 6/8 are cheap) and assigned best-first, each known ULD used once. A well-formed
 * token that isn't in the breakdown (e.g. an empty can) may only change for a ~single-character difference;
 * a malformed one gets more room. Tokens nothing fits are left exactly as read.
 */
function repairUlds(rows, known) {
  const keys = known.filter((k) => k !== 'BULK');
  const cost = (u, k) => wdist(u, k) + 1.5 * wdist(u.slice(0, 3), k.slice(0, 3)); // the 3-letter prefix matters most
  const pairs = [];
  for (const r of rows) {
    if (r.uld === 'LOOSE') continue;
    const limit = ULD_RE.test(r.uld) ? 1.1 : 3.6;
    for (const k of keys) { const c = r.uld === k ? 0 : cost(r.uld, k); if (c <= limit) pairs.push([c, r, k]); }
  }
  pairs.sort((a, b) => a[0] - b[0]);
  const usedK = new Set(), doneR = new Set();
  for (const [c, r, k] of pairs) {
    if (usedK.has(k) || doneR.has(r)) continue;
    usedK.add(k); doneR.add(r);
    if (r.uld !== k) { r.raw = r.uld; r.uld = k; r.fix = c <= 1.1 ? 'snapped' : 'guessed'; }
  }

  // Leftovers: pair still-unresolved rows with still-unused breakdown ULDs by lowest total cost (same 2-letter
  // family only). Equal counts are strong evidence they're the same containers; otherwise only near-misses pair.
  const open = keys.filter((k) => !usedK.has(k));
  const unresolved = rows.filter((r) => r.uld !== 'LOOSE' && !keys.includes(r.uld));
  if (unresolved.length && unresolved.length <= open.length && open.length <= 8) {
    const cap = unresolved.length === open.length ? 7 : 2;
    const c = (r, k) => (r.uld.slice(0, 2) === k.slice(0, 2) ? wdist(r.uld, k) : 99);
    let best = null;
    const perm = (rest, acc, tot) => {
      if (best && tot >= best.tot) return;
      if (acc.length === unresolved.length) { best = { tot, pick: acc }; return; }
      const r = unresolved[acc.length];
      for (const k of rest) if (c(r, k) <= cap) perm(rest.filter((x) => x !== k), [...acc, k], tot + c(r, k));
    };
    perm(open, [], 0);
    if (best) unresolved.forEach((r, i) => { r.raw = r.uld; r.uld = best.pick[i]; r.fix = 'guessed'; });
  }
}

const LOWER = ['11', '12', '13', '14', '21', '22', '23', '24', '31', '32', '33', '34', '41', '42', '43', 'BULK'];

/**
 * Index = round((cy - offset) / pitch), where offset is the median over rows whose own label was read
 * correctly. A label OCR got wrong (8 -> S) is simply outvoted by the rows that were right.
 */
function indexByAnchors(rows, pitch, anchorIdx) {
  const offs = rows.map((r) => [r, anchorIdx(r)]).filter(([, i]) => i != null).map(([r, i]) => r.cy - i * pitch);
  const off = offs.length ? median(offs) : Math.min(...rows.map((r) => r.cy));
  return (r) => Math.round((r.cy - off) / pitch);
}

/**
 * Finds every container row. ULD tokens are located first (exact, damaged-but-in-a-ULD-column, or LOOSE),
 * repaired against the breakdown (`known`), then each row's position is worked out from the sheet's geometry:
 * left / centre / right ULD columns -> side, row spacing -> A2..A12, A1 above, A13 below, lower deck 11..Bulk.
 */
export function detectRows(items, known = []) {
  const alnum = items.filter((i) => /[A-Za-z0-9]/.test(i.str));
  const labels = alnum.filter((i) => parsePos(i.str));

  // a table row has numeric/percent cells (weights, %Ful); headings like "Destination: YHM" don't
  const isNum = (w) => /^\d{1,3}(,\d{3})*\]?%?$|^\d{3,5}\]?$/.test(w);
  const numCount = (u) => alnum
    .filter((i) => Math.abs(i.cy - u.cy) < Y_TOL && i !== u)
    .reduce((n, i) => n + i.str.split(/\s+/).filter(isNum).length, 0); // PDFs sometimes merge neighbouring cells
  const inTableRow = (u) => numCount(u) >= 2;
  // 1. ULD tokens: strict/looks-like first, then anything sitting in a ULD column
  const strict = alnum.filter(inTableRow).filter((i) => /^loose$/i.test(i.str) || ULD_RE.test(normUld(i.str)) || looksLikeUld(i.str));
  const colXs = clusters(strict.map((i) => i.x), 25).filter((c) => c.length >= 3).map(median);
  const inCol = (i) => colXs.some((c) => Math.abs(i.x - c) <= 12);
  const yMin = Math.min(...strict.map((i) => i.cy)), yMax = Math.max(...strict.map((i) => i.cy)); // the container table's extent
  const ys0 = [...new Set(strict.map((i) => Math.round(i.cy * 2) / 2))].sort((a, b) => a - b);
  const gaps0 = ys0.slice(1).map((v, i) => v - ys0[i]).filter((d) => d > 5 && d < 40).sort((a, b) => a - b);
  const rowH = gaps0.length ? gaps0[Math.floor(gaps0.length / 2)] : 14;
  // A1 sits one row above the first full row; the footer ("Main Deck Adj Wt"...) sits below the last, so no slack below.
  const inTable = (i) => i.cy >= yMin - rowH * 1.6 && i.cy <= yMax + 1;
  const extra = alnum.filter((i) => !strict.includes(i) && inTable(i) && inTableRow(i) && inCol(i) && /^[A-Z]{2}/.test(normUld(i.str)) && (/\d/.test(i.str) ? normUld(i.str).length >= 4 : normUld(i.str).length <= 3) && !/AMAZ|COMAT/i.test(i.str));
  const rows = [...strict, ...extra].map((u) => {
    const isLoose = /^loose$/i.test(u.str);
    const lab = labels.filter((l) => Math.abs(l.cy - u.cy) < Y_TOL && l.x < u.x).sort((a, b) => b.x - a.x)[0];
    const band = alnum.filter((i) => Math.abs(i.cy - u.cy) < Y_TOL);
    return {
      uld: isLoose ? 'LOOSE' : normUld(u.str), x: u.x, cy: u.cy,
      parsed: lab ? parsePos(lab.str) : null,
      labelX: Math.min(...band.filter((i) => i.x < u.x).map((i) => i.x), u.x),
      bandRight: Math.max(...band.map((i) => i.x + i.w)),
    };
  });
  if (!rows.length) return [];
  if (known.length) repairUlds(rows, known);

  // 2. side from the ULD column (majority of the labels read in that column, else left/centre/right order)
  const cols = clusters(rows.map((r) => r.x), 40);
  const colOf = (r) => cols.findIndex((c) => c.includes(r.x));
  const dflt = cols.length === 3 ? ['L', 'C', 'R'] : cols.length === 1 ? ['C'] : cols.map(() => null);
  const colSide = cols.map((_, k) => {
    const sides = rows.filter((r) => colOf(r) === k && r.parsed).map((r) => (r.parsed.pos ? (/^A\d+L$/.test(r.parsed.pos) ? 'L' : /^A\d+R$/.test(r.parsed.pos) ? 'R' : 'C') : r.parsed.side));
    const tally = {}; sides.forEach((x) => x && (tally[x] = (tally[x] || 0) + 1));
    const top = Object.entries(tally).sort((a, b) => b[1] - a[1])[0];
    return top ? top[0] : dflt[k] ?? 'C';
  });
  for (const r of rows) r.side = colSide[colOf(r)];

  // 3. positions
  const lr = rows.filter((r) => r.side === 'L' || r.side === 'R');
  const cs = rows.filter((r) => r.side === 'C');
  const diffs = (rs) => { const y = [...new Set(rs.map((r) => Math.round(r.cy * 2) / 2))].sort((a, b) => a - b); return y.slice(1).map((v, i) => v - y[i]).filter((d) => d > 8); };
  const d0 = diffs(rows);
  // row spacing = the most common gap (the minimum is biased low by OCR jitter and drifts over 16 rows)
  const bins = {};
  d0.forEach((d) => { const k = Math.round(d * 2) / 2; bins[k] = (bins[k] || 0) + 1; });
  const mode = Object.entries(bins).sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]?.[0];
  const pitch = mode ? median(d0.filter((d) => Math.abs(d - mode) <= 1)) : 14.3;

  if (lr.length) {
    const num = (r) => { const m = r.parsed?.pos && /^A(\d+)[LR]$/.exec(r.parsed.pos); return m ? Number(m[1]) - 2 : null; };
    const idx = indexByAnchors(lr, pitch, num);
    for (const r of lr) { const n = idx(r) + 2; if (n >= 2 && n <= 12) r.pos = `A${n}${r.side}`; }
  }
  const maxLR = lr.length ? Math.max(...lr.map((r) => r.cy)) : -Infinity;
  const minLR = lr.length ? Math.min(...lr.map((r) => r.cy)) : Infinity;
  const strictLabel = (r) => (r.parsed?.pos && !/^A\d+[LR]$/.test(r.parsed.pos) ? r.parsed.pos : null);
  for (const r of cs) if (r.parsed?.pos && /^C\d+$/.test(r.parsed.pos)) r.pos = r.parsed.pos; // e.g. C7 between A6 and A8
  const top = cs.filter((r) => !r.pos && r.cy < minLR - pitch * 0.5);
  if (top.length) top.sort((a, b) => b.cy - a.cy)[0].pos = 'A1';
  const below = cs.filter((r) => !r.pos && r.cy > maxLR && r.cy < maxLR + pitch * 1.6);
  if (below.length) below.sort((a, b) => a.cy - b.cy)[0].pos = 'A13';
  const lower = cs.filter((r) => !r.pos && r.cy > maxLR + pitch * 1.6);
  if (lower.length) {
    const first = LOWER.indexOf.bind(LOWER);
    const idx = indexByAnchors(lower, pitch, (r) => (r.uld === 'LOOSE' ? 15 : first(strictLabel(r) ?? '?') >= 0 ? first(strictLabel(r)) : null));
    for (const r of lower) { const i = idx(r); if (i >= 0 && i < LOWER.length) r.pos = LOWER[i]; }
  }

  // 4. one row per physical line and column. A row whose position name couldn't be worked out is kept (named '??')
  //    because placing its number only needs its height and column.
  const seen = new Set();
  return rows
    .filter((r) => { const k = `${r.side}|${Math.round(r.cy)}`; return !seen.has(k) && seen.add(k); })
    .map((r) => ({ ...r, pos: r.pos ?? '??', id: `${r.pos ?? '??'}-${r.side}-${Math.round(r.cy)}` }))
    .sort((a, b) => a.cy - b.cy || a.labelX - b.labelX);
}

/**
 * Where each number goes (displayed points, top-left origin).
 *  - every row EXCEPT right-side (R) ones: just outside the LEFT border of its table, right-aligned
 *  - R rows (either deck): just outside the RIGHT border of its table, left-aligned
 * Rows that share a border (same table edge) are grouped, so each group's numbers sit in one straight column.
 * `s`: { gapLeft, gapRight, pageWidth }
 */
export function computePlacements(rows, s) {
  const gapL = s.gapLeft ?? 14, gapR = s.gapRight ?? 10, W = s.pageWidth ?? Infinity;
  const med = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
  const group = (rs, key) => {
    const sorted = [...rs].sort((a, b) => key(a) - key(b)), out = [];
    for (const r of sorted) (out.length && key(r) - key(out[out.length - 1].at(-1)) <= 45 ? out[out.length - 1].push(r) : out.push([r]));
    return out;
  };
  const marks = [];
  const lefts = rows.filter((r) => r.text && r.side !== 'R');
  const rights = rows.filter((r) => r.text && r.side === 'R');
  for (const g of group(lefts, (r) => r.labelX)) {
    const x = Math.max(16, Math.min(...g.map((r) => r.labelX)) - gapL);
    g.forEach((r) => marks.push({ id: r.id, text: r.text, x, cy: r.cy, align: 'right' }));
  }
  for (const g of group(rights, (r) => r.bandRight)) {
    const x = Math.min(W - 16, med(g.map((r) => r.bandRight)) + gapR); // median: a stray speck can't push the column away
    g.forEach((r) => marks.push({ id: r.id, text: r.text, x, cy: r.cy, align: 'left' }));
  }
  return marks;
}
