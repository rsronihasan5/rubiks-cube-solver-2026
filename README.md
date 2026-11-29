# Rubik's Cube Solver — two-phase search, tuned for short solutions

[![make.fun](https://make.fun/badge/rubiks-cube-solver-01-run-20261129.svg)](https://make.fun/c/rubiks-cube-solver-01-run-20261129)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/rsronihasan5/rubiks-cube-solver-2026/rank.svg)](https://make.fun/c/rubiks-cube-solver-01-run-20261129)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/rsronihasan5/rubiks-cube-solver-2026/reward.svg)](https://make.fun/c/rubiks-cube-solver-01-run-20261129)

A from-scratch solver for the [make.fun "Build the best Rubik's Cube solver, 29 November 2026" bounty](https://make.fun/c/rubiks-cube-solver-01-run-20261129). It reads `/input/<id>/cube.txt` for `i001`..`i010`
(54-letter Kociemba facelet strings) and writes `/output/<id>/solution.txt`
for each, in the half-turn metric.

## How it works

Kociemba-style two-phase search, written from scratch, with iterative
deepening over the total length:

- **Phase 1** reaches the subgroup G1 (corners and edges oriented, E-slice
  edges in the slice) using coordinates twist (3^7), flip (2^11) and slice
  positions (C(12,4)), pruned by two combined BFS tables (flip x slice,
  twist x slice).
- **Phase 2** solves inside G1 with the 10 subgroup moves using corner
  permutation (8!), UD-edge permutation (8!) and slice permutation (4!),
  pruned by two combined BFS tables (corner x slice, UD-edge x slice).
- The outer loop first finds a valid answer, then keeps improving it:
  phase-1 leaves are enumerated round-robin over the first move, filtered
  by their phase-2 lower bound, and only leaves that can beat the current
  best get a full phase-2 search. Phase-1 depths 8-13 carry the search,
  with 10-12 the sweet spot.
- All tables are built at start-up by deterministic BFS. The whole run is
  budgeted by counted search nodes, never by the wall clock, so two runs
  on the same input are byte-identical.

## Run

```
node main.ts            # reads /input, writes /output
```

Node 22, standard library only, single file (`main.ts`, erasable
TypeScript). Practice set: **665,843** (move counts 16, 20, 20, 20, 19,
20, 20, 19, 20, 20; pars 14, 15, 14, 14, 16, 14, 14, 15, 16, 15),
in ~23s for all 10 cubes on one CPU — well inside the 60s wall budget.

## Licence

MIT — see `LICENSE`.
