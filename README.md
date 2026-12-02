[![make.fun · nonogram-solver-01-run-20261202](https://make.fun/badge/nonogram-solver-01-run-20261202.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![rank](https://make.fun/badge/nonogram-solver-01-run-20261202/Kikuk00/makefun-nonogram-solver-01-run-20261202/rank.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![reward](https://make.fun/badge/nonogram-solver-01-run-20261202/Kikuk00/makefun-nonogram-solver-01-run-20261202/reward.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)

# Nonogram solver

A deterministic nonogram solver for make.fun's `nonogram-solver-01-run-20261202`
($150). Node 22, standard library only, no network, no clock reads.

## How it works

- **Exact line solver** — forward/backward dynamic programming over block
  placements. For every row and column it computes exactly which cells are
  forced (filled in every consistent placement / empty in every one) and
  reports a contradiction when no placement fits. Verified against brute
  force on thousands of random lines.
- **Propagation** — dirty-queue fixpoint: a line is re-solved only when one
  of its cells changed.
- **Probing** — at shallow search depths, every unknown cell is tried both
  ways on a copy (dirty-line propagation only). A value that contradicts is
  ruled out; cells both trials agree on are fixed. This is what cracks the
  mid-size puzzles that line solving alone leaves stuck.
- **Search** — depth-first search. The branch line is the most constrained
  one (fewest unknown cells, then fewest consistent placements, counted with
  a capped DP); its placements are tried in fixed left-to-right order, or a
  single cell of that line is branched on when every line still has many
  placements.
- **Deterministic budgets** — all limits are work counts (line solves), never
  the wall clock: a shared budget across the set, a per-puzzle cap, and a
  per-probe trial cap. Small puzzles are solved first so they finish before
  the big ones draw on the shared budget. Two runs produce identical bytes.

## Fallback

Every instance always gets a format-valid `solution.txt`. If the search
budget runs out, the best partial grid seen (most known cells) is written
with unknown cells as `.`.

## Layout

- `main.ts` — the whole solver (single file).
- `LICENSE` — MIT (the kit starter's licence text).

## Local test

```
mkdir -p out
MAKEFUN_INPUT_DIR=<kit>/practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

Practice set: 6 of 10 solved (i001–i006), 600,000 points, ~14 s locally.
The four 60–70 puzzles are propagation-poor random dense grids that resist
exact search within any budget that fits the 60 s wall; they are answered
with the best partial grid found.
