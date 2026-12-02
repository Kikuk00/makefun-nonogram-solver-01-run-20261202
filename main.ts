// Nonogram solver: exact DP line solving to a fixed point, then deterministic
// depth-first search. Branching picks the unsolved line with the fewest
// consistent placements and tries those placements in fixed order; when every
// line still has many placements it falls back to branching on a single cell
// of the most constrained line. All search limits are deterministic work
// counts (line solves) - the wall clock, Date, Math.random and the
// environment are never read, so two runs produce identical bytes.
//
// Usage: node main.ts, reading /input/<id>/puzzle.txt (or
// MAKEFUN_INPUT_DIR) and writing /output/<id>/solution.txt (or
// MAKEFUN_OUTPUT_DIR). Every instance always gets a format-valid answer.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;

// Deterministic work budgets, counted in line solves. Calibrated so the
// whole 10-puzzle set stays well inside the 60 s wall on a slow 1-CPU box.
const TOTAL_WORK = 600000;
const PER_PUZZLE_WORK = 200000;
const BRANCH_PLACEMENT_CAP = 128;

const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

let workLeft = TOTAL_WORK;

function parsePuzzle(text) {
  const lines = text.trim().split('\n');
  const parts = lines[0].trim().split(/\s+/);
  const width = Number(parts[0]);
  const height = Number(parts[1]);
  const clue = (l) => (l.trim() === '0' ? [] : l.trim().split(/\s+/).map(Number));
  const rows = [];
  const cols = [];
  for (let y = 0; y < height; y++) rows.push(clue(lines[1 + y]));
  for (let x = 0; x < width; x++) cols.push(clue(lines[1 + height + x]));
  return { width, height, rows, cols };
}

// ---------------------------------------------------------------------------
// Exact line solver (forward/backward DP over block placements).
// solveLine(line, clue, out, scratch): returns false on contradiction.
// out[i] is FILLED / EMPTY when every consistent placement agrees, else
// UNKNOWN. `line` and `out` are array-likes of length L.
// ---------------------------------------------------------------------------
class LineSolver {
  constructor(maxLen, maxBlocks) {
    this.maxLen = maxLen;
    this.maxBlocks = maxBlocks;
    const W = maxLen + 1;
    this.fwd = new Uint8Array((maxBlocks + 1) * W);
    this.bwd = new Uint8Array((maxBlocks + 1) * (maxLen + 2));
    this.prefF = new Int32Array(maxLen + 1);
    this.prefE = new Int32Array(maxLen + 1);
    this.fillMark = new Int32Array(maxLen + 1);
    this.canEmpty = new Uint8Array(maxLen);
  }

  // Solve one line. Scratch arrays are reused; only `out` is written per call.
  solve(line, clue, out) {
    const L = line.length;
    const k = clue.length;
    const W1 = L + 1;
    const W2 = L + 2;
    const fwd = this.fwd;
    const bwd = this.bwd;
    const prefF = this.prefF;
    const prefE = this.prefE;
    prefF[0] = 0;
    prefE[0] = 0;
    for (let i = 0; i < L; i++) {
      prefF[i + 1] = prefF[i] + (line[i] === FILLED ? 1 : 0);
      prefE[i + 1] = prefE[i] + (line[i] === EMPTY ? 1 : 0);
    }
    const noEmpty = (a, b) => prefE[b] - prefE[a] === 0;
    const noFilled = (a, b) => prefF[b] - prefF[a] === 0;

    // fwd[j][i]: first j blocks fit inside [0, i).
    for (let i = 0; i <= L; i++) fwd[i] = noFilled(0, i) ? 1 : 0;
    for (let j = 1; j <= k; j++) {
      const len = clue[j - 1];
      const base = j * W1;
      const prev = (j - 1) * W1;
      fwd[base] = 0; // first j >= 1 blocks cannot fit in an empty prefix
      for (let i = 1; i <= L; i++) {
        let ok = 0;
        if (line[i - 1] !== FILLED && fwd[base + i - 1]) ok = 1;
        if (!ok) {
          const s = i - len;
          if (s >= 0 && noEmpty(s, i)) {
            if (j === 1) {
              if (fwd[s]) ok = 1;
            } else if (s >= 1 && line[s - 1] !== FILLED && fwd[prev + s - 1]) {
              ok = 1;
            }
          }
        }
        fwd[base + i] = ok;
      }
    }
    if (!fwd[k * W1 + L]) return false;

    // bwd[j][i]: blocks j..k-1 fit inside [i, L).
    for (let i = 0; i <= L; i++) bwd[k * W2 + i] = noFilled(i, L) ? 1 : 0;
    for (let j = k - 1; j >= 0; j--) {
      const len = clue[j];
      const base = j * W2;
      const next = (j + 1) * W2;
      bwd[base + L] = 0; // remaining blocks cannot fit in an empty suffix
      for (let i = L - 1; i >= 0; i--) {
        let ok = 0;
        if (line[i] !== FILLED && bwd[base + i + 1]) ok = 1;
        if (!ok) {
          const e = i + len;
          if (e <= L && noEmpty(i, e)) {
            if (j === k - 1) {
              if (bwd[k * W2 + e]) ok = 1;
            } else if (e < L && line[e] !== FILLED && bwd[next + e + 1]) {
              ok = 1;
            }
          }
        }
        bwd[base + i] = ok;
      }
    }

    // A cell may be empty when some split point j leaves both sides feasible.
    const canEmpty = this.canEmpty;
    for (let c = 0; c < L; c++) {
      if (line[c] === FILLED) {
        canEmpty[c] = 0;
        continue;
      }
      let e = 0;
      for (let j = 0; j <= k; j++) {
        if (fwd[j * W1 + c] && bwd[j * W2 + c + 1]) {
          e = 1;
          break;
        }
      }
      canEmpty[c] = e;
    }
    // A cell may be filled when some block covers it with both sides feasible.
    const fillMark = this.fillMark;
    for (let i = 0; i <= L; i++) fillMark[i] = 0;
    for (let j = 0; j < k; j++) {
      const len = clue[j];
      for (let s = 0; s + len <= L; s++) {
        if (!noEmpty(s, s + len)) continue;
        let left;
        if (j === 0) left = fwd[s] === 1;
        else left = s >= 1 && line[s - 1] !== FILLED && fwd[j * W1 + s - 1] === 1;
        if (!left) continue;
        const e = s + len;
        let right;
        if (j === k - 1) right = bwd[k * W2 + e] === 1;
        else right = e < L && line[e] !== FILLED && bwd[(j + 1) * W2 + e + 1] === 1;
        if (!right) continue;
        fillMark[s]++;
        fillMark[e]--;
      }
    }
    let run = 0;
    for (let c = 0; c < L; c++) {
      run += fillMark[c];
      const f = run > 0;
      const e = canEmpty[c] === 1;
      if (!f && !e) return false;
      out[c] = f && e ? UNKNOWN : f ? FILLED : EMPTY;
    }
    return true;
  }

  // Number of placements consistent with `line`, capped at cap+1.
  countPlacements(line, clue, cap) {
    const L = line.length;
    const k = clue.length;
    const W1 = L + 1;
    const prefF = this.prefF;
    const prefE = this.prefE;
    prefF[0] = 0;
    prefE[0] = 0;
    for (let i = 0; i < L; i++) {
      prefF[i + 1] = prefF[i] + (line[i] === FILLED ? 1 : 0);
      prefE[i + 1] = prefE[i] + (line[i] === EMPTY ? 1 : 0);
    }
    const noEmpty = (a, b) => prefE[b] - prefE[a] === 0;
    const noFilled = (a, b) => prefF[b] - prefF[a] === 0;
    // Reuse fwd as a count table (values capped, fits in Uint8 only if cap
    // is small; use a dedicated Int32Array view instead).
    const cnt = this.countTable;
    for (let i = 0; i <= L; i++) cnt[i] = noFilled(0, i) ? 1 : 0;
    for (let j = 1; j <= k; j++) {
      const len = clue[j - 1];
      const base = j * W1;
      const prev = (j - 1) * W1;
      cnt[base] = 0; // first j >= 1 blocks cannot fit in an empty prefix
      for (let i = 1; i <= L; i++) {
        let n = 0;
        if (line[i - 1] !== FILLED) n = cnt[base + i - 1];
        const s = i - len;
        if (s >= 0 && noEmpty(s, i)) {
          let add = 0;
          if (j === 1) add = cnt[s];
          else if (s >= 1 && line[s - 1] !== FILLED) add = cnt[prev + s - 1];
          n += add;
        }
        cnt[base + i] = n > cap ? cap + 1 : n;
      }
    }
    return cnt[k * W1 + L];
  }
}

// ---------------------------------------------------------------------------
// Puzzle solver: propagation + DFS.
// ---------------------------------------------------------------------------
class PuzzleSolver {
  constructor(puzzle) {
    this.p = puzzle;
    const { width: W, height: H } = puzzle;
    this.W = W;
    this.H = H;
    let maxBlocks = 0;
    for (const c of puzzle.rows) maxBlocks = Math.max(maxBlocks, c.length);
    for (const c of puzzle.cols) maxBlocks = Math.max(maxBlocks, c.length);
    this.ls = new LineSolver(Math.max(W, H), maxBlocks);
    this.ls.countTable = new Int32Array((maxBlocks + 1) * (Math.max(W, H) + 1));
    this.rowBuf = new Int8Array(W);
    this.rowOut = new Int8Array(W);
    this.colBuf = new Int8Array(H);
    this.colOut = new Int8Array(H);
    // Reused propagation queues (avoids an allocation per propagate call).
    // Total pushes are bounded by one per cell change plus the initial set.
    this.rowQ = new Int32Array(W * H + W + H);
    this.colQ = new Int32Array(W * H + W + H);
    this.rowInQ = new Uint8Array(H);
    this.colInQ = new Uint8Array(W);
    this.budget = 0; // line solves left for this puzzle
    this.best = null; // best partial grid seen (most known cells)
    this.bestKnown = -1;
    this.exhausted = false;
  }

  knownCount(grid) {
    let n = 0;
    for (let i = 0; i < grid.length; i++) if (grid[i] !== UNKNOWN) n++;
    return n;
  }

  noteBest(grid) {
    const n = this.knownCount(grid);
    if (n > this.bestKnown) {
      this.bestKnown = n;
      this.best = grid.slice();
    }
  }

  // Propagate from the dirty lines until fixpoint.
  // rowDirty/colDirty are Uint8Array flags consumed in place (cleared).
  // Returns 'solved' | 'stuck' | 'contradiction' | 'budget'.
  propagate(grid, rowDirty, colDirty) {
    const { width: W, height: H, rows, cols } = this.p;
    const ls = this.ls;
    const rowQ = this.rowQ;
    const colQ = this.colQ;
    const rowInQ = this.rowInQ;
    const colInQ = this.colInQ;
    rowInQ.fill(0);
    colInQ.fill(0);
    let rowQLen = 0;
    let colQLen = 0;
    for (let y = 0; y < H; y++) if (rowDirty[y]) { rowQ[rowQLen++] = y; rowInQ[y] = 1; }
    for (let x = 0; x < W; x++) if (colDirty[x]) { colQ[colQLen++] = x; colInQ[x] = 1; }
    let rq = 0;
    let cq = 0;
    while (rq < rowQLen || cq < colQLen) {
      while (rq < rowQLen) {
        const y = rowQ[rq++];
        rowInQ[y] = 0;
        const base = y * W;
        let unknown = 0;
        for (let x = 0; x < W; x++) {
          this.rowBuf[x] = grid[base + x];
          if (this.rowBuf[x] === UNKNOWN) unknown++;
        }
        if (unknown === 0) continue;
        if (this.budget <= 0 || workLeft <= 0) { this.exhausted = true; return 'budget'; }
        this.budget--;
        workLeft--;
        if (!ls.solve(this.rowBuf, rows[y], this.rowOut)) return 'contradiction';
        for (let x = 0; x < W; x++) {
          if (this.rowOut[x] !== this.rowBuf[x]) {
            grid[base + x] = this.rowOut[x];
            if (!colInQ[x]) { colQ[colQLen++] = x; colInQ[x] = 1; }
          }
        }
      }
      while (cq < colQLen) {
        const x = colQ[cq++];
        colInQ[x] = 0;
        let unknown = 0;
        for (let y = 0; y < H; y++) {
          this.colBuf[y] = grid[y * W + x];
          if (this.colBuf[y] === UNKNOWN) unknown++;
        }
        if (unknown === 0) continue;
        if (this.budget <= 0 || workLeft <= 0) { this.exhausted = true; return 'budget'; }
        this.budget--;
        workLeft--;
        if (!ls.solve(this.colBuf, cols[x], this.colOut)) return 'contradiction';
        for (let y = 0; y < H; y++) {
          if (this.colOut[y] !== this.colBuf[y]) {
            grid[y * W + x] = this.colOut[y];
            if (!rowInQ[y]) { rowQ[rowQLen++] = y; rowInQ[y] = 1; }
          }
        }
      }
    }
    for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) return 'stuck';
    return this.verify(grid) ? 'solved' : 'contradiction';
  }

  verify(grid) {
    const { width: W, height: H, rows, cols } = this.p;
    for (let y = 0; y < H; y++) {
      if (!sameClue(grid.subarray(y * W, (y + 1) * W), rows[y])) return false;
    }
    for (let x = 0; x < W; x++) {
      for (let y = 0; y < H; y++) this.colBuf[y] = grid[y * W + x];
      if (!sameClue(this.colBuf, cols[x])) return false;
    }
    return true;
  }

  // Enumerate placements of one line (array-like of cells + clue) into
  // `out` (array of Uint8Array patterns), at most `cap` of them, in fixed
  // left-to-right order. Returns the number generated (cap+1 if capped).
  enumPlacements(line, clue, cap, out) {
    const L = line.length;
    const k = clue.length;
    const starts = new Int32Array(k);
    let generated = 0;
    const rec = (j, pos) => {
      if (generated > cap) return;
      if (j === k) {
        for (let i = pos; i < L; i++) if (line[i] === FILLED) return;
        const pat = new Uint8Array(L);
        for (let b = 0; b < k; b++) {
          for (let t = 0; t < clue[b]; t++) pat[starts[b] + t] = 1;
        }
        out.push(pat);
        generated++;
        return;
      }
      const len = clue[j];
      // Latest start so the remaining blocks still fit.
      let minTail = 0;
      for (let b = j + 1; b < k; b++) minTail += clue[b] + 1;
      const maxS = L - len - minTail;
      for (let s = pos; s <= maxS; s++) {
        if (generated > cap) return;
        // Cells [pos, s) must be empty in this placement.
        let ok = true;
        for (let i = pos; i < s; i++) if (line[i] === FILLED) { ok = false; break; }
        if (!ok) break; // a filled cell before s can never be skipped
        for (let i = s; i < s + len; i++) if (line[i] === EMPTY) { ok = false; break; }
        if (!ok) continue;
        if (j < k - 1) {
          const sep = s + len;
          if (line[sep] === FILLED) continue;
        }
        starts[j] = s;
        // After the last block there is no separator cell; for earlier
        // blocks the next block starts after the one separator cell.
        rec(j + 1, s + len + (j < k - 1 ? 1 : 0));
      }
    };
    rec(0, 0);
    return generated;
  }

  // Choose the branch. Counting placements for every line at every node is
  // far too slow, so only the few lines with the fewest unknown cells are
  // counted (each count is charged to the work budget like a line solve).
  // Returns the line with fewest placements (<= cap), else the line with
  // fewest unknown cells for a single-cell branch.
  chooseBranch(grid) {
    const { width: W, height: H, rows, cols } = this.p;
    const ls = this.ls;
    // Collect the most constrained lines by unknown count (top candidates).
    const cands = []; // {isRow, idx, unknowns, first}
    const consider = (isRow, idx, line) => {
      let unknowns = 0;
      let first = -1;
      for (let i = 0; i < line.length; i++) {
        if (line[i] === UNKNOWN) { unknowns++; if (first < 0) first = i; }
      }
      if (unknowns === 0) return;
      cands.push({ isRow, idx, unknowns, first });
    };
    for (let y = 0; y < H; y++) consider(true, y, grid.subarray(y * W, (y + 1) * W));
    for (let x = 0; x < W; x++) {
      for (let y = 0; y < H; y++) this.colBuf[y] = grid[y * W + x];
      consider(false, x, this.colBuf);
    }
    if (cands.length === 0) return { bestLine: null, bestCellLine: null };
    cands.sort((a, b) => a.unknowns - b.unknowns || (a.isRow === b.isRow ? a.idx - b.idx : a.isRow ? -1 : 1));
    const bestCellLine = cands[0];
    let bestLine = null;
    const top = cands.slice(0, 8);
    for (const c of top) {
      if (bestLine && bestLine.count <= 2) break;
      if (this.budget <= 0 || workLeft <= 0) { this.exhausted = true; break; }
      this.budget--;
      workLeft--;
      let line;
      let clue;
      if (c.isRow) {
        line = grid.subarray(c.idx * W, (c.idx + 1) * W);
        clue = rows[c.idx];
      } else {
        for (let y = 0; y < H; y++) this.colBuf[y] = grid[y * W + c.idx];
        line = this.colBuf;
        clue = cols[c.idx];
      }
      const n = ls.countPlacements(line, clue, BRANCH_PLACEMENT_CAP);
      if (n >= 2 && (!bestLine || n < bestLine.count)) {
        bestLine = { isRow: c.isRow, idx: c.idx, count: n };
      }
    }
    return { bestLine, bestCellLine };
  }

  // Probing: try both values for unknown cells; a value that contradicts is
  // ruled out, and cells both trials agree on are fixed. Runs on `grid` in
  // place (already propagated to a fixpoint). At most `maxTrials` cells are
  // tried per call, in row-major order. Returns 'solved' | 'stuck' |
  // 'contradiction' | 'budget'. Trial work is charged to the same budget.
  probe(grid, maxTrials) {
    const { width: W, height: H } = this.p;
    let trials = 0;
    for (let pass = 0; pass < 4; pass++) {
      let changed = false;
      for (let cell = 0; cell < grid.length; cell++) {
        if (grid[cell] !== UNKNOWN) continue;
        if (trials >= maxTrials || this.exhausted || this.budget <= 0 || workLeft <= 0) {
          if (this.budget <= 0 || workLeft <= 0) this.exhausted = true;
          return changed ? 'stuck' : 'stuck';
        }
        trials++;
        const y = (cell / W) | 0;
        const x = cell % W;
        const gA = grid.slice();
        gA[cell] = FILLED;
        const rdA = new Uint8Array(H);
        const cdA = new Uint8Array(W);
        rdA[y] = 1;
        cdA[x] = 1;
        const sA = this.propagate(gA, rdA, cdA);
        if (sA === 'solved') {
          grid.set(gA);
          return 'solved';
        }
        const gB = grid.slice();
        gB[cell] = EMPTY;
        const rdB = new Uint8Array(H);
        const cdB = new Uint8Array(W);
        rdB[y] = 1;
        cdB[x] = 1;
        const sB = this.propagate(gB, rdB, cdB);
        if (sB === 'solved') {
          grid.set(gB);
          return 'solved';
        }
        if (sA === 'budget' || sB === 'budget') return 'budget';
        if (sA === 'contradiction' && sB === 'contradiction') return 'contradiction';
        if (sA === 'contradiction') {
          grid.set(gB);
          changed = true;
        } else if (sB === 'contradiction') {
          grid.set(gA);
          changed = true;
        } else {
          // Cells both trials agree on are forced.
          const rd = new Uint8Array(H);
          const cd = new Uint8Array(W);
          let any = false;
          for (let i = 0; i < grid.length; i++) {
            if (grid[i] === UNKNOWN && gA[i] !== UNKNOWN && gA[i] === gB[i]) {
              grid[i] = gA[i];
              rd[(i / W) | 0] = 1;
              cd[i % W] = 1;
              any = true;
            }
          }
          if (any) {
            changed = true;
            const s = this.propagate(grid, rd, cd);
            if (s === 'solved') return 'solved';
            if (s === 'contradiction') return 'contradiction';
            if (s === 'budget') return 'budget';
          }
        }
      }
      if (!changed) return 'stuck';
    }
    return 'stuck';
  }

  dfs(grid, rowDirty, colDirty, depth) {
    const status = this.propagate(grid, rowDirty, colDirty);
    if (status === 'solved') return grid;
    if (status !== 'stuck') {
      this.noteBest(grid);
      return null;
    }
    this.noteBest(grid);
    // Probe at every node while shallow; deeper nodes rely on branching.
    // (Probing is what cracks the mid-size puzzles; it is capped per call
    // so a propagation-poor big puzzle cannot burn the whole budget here.)
    if (depth <= 2) {
      const ps = this.probe(grid, 100000);
      if (ps === 'solved') return grid;
      if (ps === 'contradiction' || ps === 'budget') {
        this.noteBest(grid);
        return null;
      }
      this.noteBest(grid);
    }
    const { bestLine, bestCellLine } = this.chooseBranch(grid);
    const { width: W, height: H } = this.p;
    if (bestLine && bestLine.count <= BRANCH_PLACEMENT_CAP) {
      // Line branch: try each placement of the chosen line in fixed order.
      const placements = [];
      if (bestLine.isRow) {
        const y = bestLine.idx;
        this.enumPlacements(grid.subarray(y * W, (y + 1) * W), this.p.rows[y], BRANCH_PLACEMENT_CAP, placements);
        for (const pat of placements) {
          if (this.exhausted || this.budget <= 0 || workLeft <= 0) break;
          const g = grid.slice();
          const rd = new Uint8Array(H);
          const cd = new Uint8Array(W);
          for (let x = 0; x < W; x++) {
            if (g[y * W + x] === UNKNOWN) {
              g[y * W + x] = pat[x] ? FILLED : EMPTY;
              cd[x] = 1;
            }
          }
          const r = this.dfs(g, rd, cd, depth + 1);
          if (r) return r;
        }
      } else {
        const x = bestLine.idx;
        for (let y = 0; y < H; y++) this.colBuf[y] = grid[y * W + x];
        this.enumPlacements(this.colBuf, this.p.cols[x], BRANCH_PLACEMENT_CAP, placements);
        for (const pat of placements) {
          if (this.exhausted || this.budget <= 0 || workLeft <= 0) break;
          const g = grid.slice();
          const rd = new Uint8Array(H);
          const cd = new Uint8Array(W);
          for (let y = 0; y < H; y++) {
            if (g[y * W + x] === UNKNOWN) {
              g[y * W + x] = pat[y] ? FILLED : EMPTY;
              rd[y] = 1;
            }
          }
          const r = this.dfs(g, rd, cd, depth + 1);
          if (r) return r;
        }
      }
      return null;
    }
    // Cell branch: first unknown cell of the most constrained line.
    if (!bestCellLine) return null;
    let cell;
    if (bestCellLine.isRow) {
      cell = bestCellLine.idx * W + bestCellLine.first;
    } else {
      cell = bestCellLine.first * W + bestCellLine.idx;
    }
    for (const v of [FILLED, EMPTY]) {
      if (this.exhausted || this.budget <= 0 || workLeft <= 0) break;
      const g = grid.slice();
      g[cell] = v;
      const rd = new Uint8Array(H);
      const cd = new Uint8Array(W);
      rd[(cell / W) | 0] = 1;
      cd[cell % W] = 1;
      const r = this.dfs(g, rd, cd, depth + 1);
      if (r) return r;
    }
    return null;
  }

  solve() {
    this.budget = Math.min(PER_PUZZLE_WORK, workLeft);
    const { width: W, height: H } = this.p;
    const grid = new Int8Array(W * H);
    const rd = new Uint8Array(H).fill(1);
    const cd = new Uint8Array(W).fill(1);
    const solved = this.dfs(grid, rd, cd, 0);
    if (solved) return solved;
    // Fallback: best partial grid seen, unknowns written as empty.
    const out = this.best ?? grid;
    const res = new Int8Array(W * H);
    for (let i = 0; i < res.length; i++) res[i] = out[i] === FILLED ? FILLED : EMPTY;
    return res;
  }
}

function sameClue(cells, clue) {
  const got = [];
  let run = 0;
  for (let i = 0; i < cells.length; i++) {
    if (cells[i] === FILLED) run++;
    else if (run > 0) { got.push(run); run = 0; }
  }
  if (run > 0) got.push(run);
  if (got.length !== clue.length) return false;
  for (let i = 0; i < got.length; i++) if (got[i] !== clue[i]) return false;
  return true;
}

function gridText(puzzle, grid) {
  const { width: W, height: H } = puzzle;
  const lines = [];
  for (let y = 0; y < H; y++) {
    let row = '';
    for (let x = 0; x < W; x++) row += grid[y * W + x] === FILLED ? '#' : '.';
    lines.push(row);
  }
  return lines.join('\n') + '\n';
}

function main() {
  const ids = readdirSync(INPUT_DIR).sort();
  // Small puzzles first so they finish before the big ones draw on the
  // shared work budget.
  const jobs = ids.map((id) => {
    const text = readFileSync(join(INPUT_DIR, id, 'puzzle.txt'), 'utf8');
    const puzzle = parsePuzzle(text);
    return { id, puzzle, area: puzzle.width * puzzle.height };
  });
  jobs.sort((a, b) => a.area - b.area || (a.id < b.id ? -1 : 1));
  const results = new Map();
  for (const { id, puzzle } of jobs) {
    let grid;
    try {
      const solver = new PuzzleSolver(puzzle);
      grid = solver.solve();
    } catch {
      grid = new Int8Array(puzzle.width * puzzle.height);
    }
    results.set(id, gridText(puzzle, grid));
  }
  for (const id of ids) {
    mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
    writeFileSync(join(OUTPUT_DIR, id, 'solution.txt'), results.get(id));
  }
}

main();
