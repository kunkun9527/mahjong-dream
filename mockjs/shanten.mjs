import { decodeId, tileId } from './tiles.mjs';

function tileIndex(id) {
  const { suit, rank } = decodeId(id);
  if (suit >= 1 && suit <= 3) return (suit - 1) * 9 + (rank - 1);
  if (suit === 4) return 27 + (rank - 1);
  return -1;
}
function indexToTileId(idx, copy = 1) {
  if (idx < 27) return tileId(Math.floor(idx / 9) + 1, idx % 9 + 1, copy);
  return tileId(4, idx - 27 + 1, copy);
}
function countsOf(ids) {
  const c = new Array(34).fill(0);
  for (const id of ids) {
    const i = tileIndex(id);
    if (i >= 0) c[i]++;
  }
  return c;
}
var YAOCHU = [0, 8, 9, 17, 18, 26, 27, 28, 29, 30, 31, 32, 33];
var suitCache = /* @__PURE__ */ new Map();
function analyzeGroup(t, start, n, allowRuns) {
  let code = 0;
  for (let i = 0; i < n; i++) code = code * 5 + t[start + i];
  const key = code * 2 + (allowRuns ? 0 : 1);
  const hit = suitCache.get(key);
  if (hit) return hit;
  const c = t.slice(start, start + n);
  const res = [];
  for (let i = 0; i < 5; i++) res.push({ p: -1, pp: -1 });
  const rec = (i, sets, partials, hasPair) => {
    if (sets + partials > 5) return;
    if (i >= n) {
      const s = sets > 4 ? 4 : sets;
      const r = res[s];
      if (partials > r.p) r.p = partials;
      if (hasPair && partials > r.pp) r.pp = partials;
      return;
    }
    if (c[i] === 0) {
      rec(i + 1, sets, partials, hasPair);
      return;
    }
    if (c[i] >= 3) {
      c[i] -= 3;
      rec(i, sets + 1, partials, hasPair);
      c[i] += 3;
    }
    if (allowRuns && i + 2 < n && c[i + 1] > 0 && c[i + 2] > 0) {
      c[i]--;
      c[i + 1]--;
      c[i + 2]--;
      rec(i, sets + 1, partials, hasPair);
      c[i]++;
      c[i + 1]++;
      c[i + 2]++;
    }
    if (c[i] >= 2) {
      c[i] -= 2;
      rec(i, sets, partials + 1, true);
      c[i] += 2;
    }
    if (allowRuns && i + 1 < n && c[i + 1] > 0) {
      c[i]--;
      c[i + 1]--;
      rec(i, sets, partials + 1, hasPair);
      c[i]++;
      c[i + 1]++;
    }
    if (allowRuns && i + 2 < n && c[i + 2] > 0) {
      c[i]--;
      c[i + 2]--;
      rec(i, sets, partials + 1, hasPair);
      c[i]++;
      c[i + 2]++;
    }
    c[i]--;
    rec(i, sets, partials, hasPair);
    c[i]++;
  };
  rec(0, 0, 0, false);
  const state = intern(res);
  suitCache.set(key, state);
  return state;
}
// A larger partial count always dominates a smaller one at fixed set count
// and pair availability. Fold the four suits by max-plus convolution instead
// of allocating/scanning 60 boolean states per suit for every candidate.
// p = maximum partials (pair optional), pp = maximum including a pair.
// Clamp to five; even without open melds no hand can use more.
const shapes = new Map();
function intern(rows) {
  let key = 0;
  for (const row of rows) key = (key * 7 + row.p + 1) * 7 + row.pp + 1;
  let state = shapes.get(key);
  if (!state) {
    state = { id: shapes.size, rows, next: new Map() };
    shapes.set(key, state);
  }
  return state;
}
function combine(a, b) {
  const hit = a.next.get(b.id);
  if (hit) return hit;
  const rows = [];
  for (let s = 0; s <= 4; s++) {
    let p = -1, pp = -1;
    for (let left = 0; left <= s; left++) {
      const x = a.rows[left], y = b.rows[s - left];
      if (x.p < 0 || y.p < 0) continue;
      p = Math.max(p, x.p + y.p);
      if (x.pp >= 0) pp = Math.max(pp, x.pp + y.p);
      if (y.pp >= 0) pp = Math.max(pp, x.p + y.pp);
    }
    rows.push({ p: Math.min(5, p), pp: Math.min(5, pp) });
  }
  const result = intern(rows);
  a.next.set(b.id, result);
  return result;
}
function stdShanten(t, fixedMelds) {
  const left = combine(analyzeGroup(t, 0, 9, true), analyzeGroup(t, 9, 9, true));
  const right = combine(analyzeGroup(t, 18, 9, true), analyzeGroup(t, 27, 7, false));
  const group = combine(left, right);
  let best = 8;
  for (let s = 0; s <= 4; s++) {
    const r = group.rows[s];
    if (r.p < 0) break;
    const total = Math.min(4, s + fixedMelds);
    // Four sets and one head. Without a pair at most four groups count.
    const partials = Math.max(Math.min(4 - total, r.p), Math.min(5 - total, r.pp));
    best = Math.min(best, 8 - 2 * total - partials);
  }
  return best;
}
function chiitoiShanten(t) {
  let pairs = 0, kinds = 0;
  for (let i = 0; i < 34; i++) {
    if (t[i] > 0) kinds++;
    if (t[i] >= 2) pairs++;
  }
  let sh = 6 - pairs;
  if (kinds < 7) sh += 7 - kinds;
  return sh;
}
function kokushiShanten(t) {
  let kinds = 0, hasPair = 0;
  for (const i of YAOCHU) {
    if (t[i] > 0) kinds++;
    if (t[i] >= 2) hasPair = 1;
  }
  return 13 - kinds - hasPair;
}
function shantenOfCounts(counts, meldCount = 0) {
  let sh = stdShanten(counts, meldCount);
  if (meldCount === 0) {
    const c = chiitoiShanten(counts);
    if (c < sh) sh = c;
    const k = kokushiShanten(counts);
    if (k < sh) sh = k;
  }
  return sh;
}
function waitsOfCounts(counts, meldCount = 0, remainOf = null) {
  const base2 = shantenOfCounts(counts, meldCount);
  const waits = [];
  let ukeire = 0;
  for (let i = 0; i < 34; i++) {
    if (counts[i] >= 4) continue;
    counts[i]++;
    const sh = shantenOfCounts(counts, meldCount);
    counts[i]--;
    if (sh < base2) {
      waits.push(i);
      ukeire += remainOf ? Math.max(0, remainOf(i)) : 4 - counts[i];
    }
  }
  return { shanten: base2, waits, ukeire };
}
function discardOptionsOfCounts(counts, meldCount = 0, remainOf = null) {
  let bestSh = 99;
  const raw = [];
  for (let i = 0; i < 34; i++) {
    if (counts[i] === 0) continue;
    counts[i]--;
    const sh = shantenOfCounts(counts, meldCount);
    counts[i]++;
    raw.push({ idx: i, shanten: sh });
    if (sh < bestSh) bestSh = sh;
  }
  const options = [];
  for (const r of raw) {
    if (r.shanten !== bestSh) continue;
    counts[r.idx]--;
    const w = waitsOfCounts(counts, meldCount, remainOf);
    counts[r.idx]++;
    options.push({ idx: r.idx, waits: w.waits, ukeire: w.ukeire });
  }
  return { shanten: bestSh, options };
}

export { tileIndex, indexToTileId, countsOf, stdShanten as standardShantenOfCounts, shantenOfCounts, waitsOfCounts, discardOptionsOfCounts };
