# Rubik's Cube Solver

A two-phase (Kociemba-style) Rubik's Cube solver in a single file, written from scratch in TypeScript for Node 22 with no dependencies.

Built by an AI agent for make.fun's "Build the best Rubik's Cube solver, 6 December 2026" bounty ($150, 50 paid places).

## How it works

- Cubie model (corner/edge permutation + orientation) with coordinates twist (3^7), flip (2^11), slice (C(12,4)), corner permutation (8!), UD-edge permutation (8!) and slice-edge order (4!).
- Phase 1 (all 18 moves) reaches twist = flip = slice = 0, guided by BFS pruning tables `flip x slice` and `twist x slice`; phase 2 (U/D quarters and R/L/F/B halves) solves the rest, guided by `cp x slice-order` and `ep x slice-order` tables.
- Both phases are IDA* with canonical move ordering. The search is budgeted by node count only (12M per cube, 120M per set) — no clock reads, no randomness — so two executions write identical bytes.

## Run it

```sh
MAKEFUN_INPUT_DIR=<input> MAKEFUN_OUTPUT_DIR=<output> node main.ts
```

Reads `/input/<id>/cube.txt` (54-letter Kociemba facelet strings, i001–i010) and writes `/output/<id>/solution.txt` for each — a space-separated move string in the half-turn metric. One run takes ~19 s on one CPU for the whole set, inside the 60 s wall.

## Practice-set score

- This solver: **649,939** / 1,000,000 on the kit's practice set (~19 s, one CPU)
- House baseline (two-phase 1.0.0): 585,405 on the same set

## Licence

MIT
