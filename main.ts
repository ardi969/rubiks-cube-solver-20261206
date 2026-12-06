// Two-phase Rubik's Cube solver (Kociemba-style), written from scratch.
//
// Reads /input/<id>/cube.txt (54-letter Kociemba facelet strings, i001..i010)
// and writes /output/<id>/solution.txt for each, in one run. Node 22, no
// dependencies, no clock reads, no randomness: the search is budgeted by
// node count only, so two executions write identical bytes.
//
// Method: cubie model (cp/co, ep/eo) with coordinates twist (3^7), flip
// (2^11), slice (C(12,4), mirrored so solved = 0), corner permutation
// (8!), UD-edge permutation (8!) and slice-edge order (4!). Phase 1 (all 18
// moves) reaches twist = flip = slice = 0, guided by BFS pruning tables
// flip x slice and twist x slice; phase 2 (U/D quarters and R/L/F/B halves)
// solves the rest, guided by cp x slice-order and ep x slice-order tables.
// Both phases are IDA* with canonical move ordering (no same-face repeats,
// opposite faces only in increasing face order). Node budgets keep the
// whole set inside the 60 s wall on one CPU.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// ---------------------------------------------------------------- cube spec
// Faces U R F D L B. The facelet layout, the corner/edge facelet tables and
// the six face turns are the competition's published spec
// (kit program/generator/subject/cube.mjs, itself ported from cubejs 1.3.2).
const FACES = 'URFDLB';
const faceIdx = (ch) => FACES.indexOf(ch);
const f = (face, n) => 9 * faceIdx(face) + n - 1;

const CORNER_FACELET = [
  [f('U', 9), f('R', 1), f('F', 3)], [f('U', 7), f('F', 1), f('L', 3)],
  [f('U', 1), f('L', 1), f('B', 3)], [f('U', 3), f('B', 1), f('R', 3)],
  [f('D', 3), f('F', 9), f('R', 7)], [f('D', 1), f('L', 9), f('F', 7)],
  [f('D', 7), f('B', 9), f('L', 7)], [f('D', 9), f('R', 9), f('B', 7)],
];
const EDGE_FACELET = [
  [f('U', 6), f('R', 2)], [f('U', 8), f('F', 2)], [f('U', 4), f('L', 2)], [f('U', 2), f('B', 2)],
  [f('D', 6), f('R', 8)], [f('D', 2), f('F', 8)], [f('D', 4), f('L', 8)], [f('D', 8), f('B', 8)],
  [f('F', 6), f('R', 4)], [f('F', 4), f('L', 6)], [f('B', 6), f('L', 4)], [f('B', 4), f('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// The six face turns as cubie permutations and orientation changes
// (cubejs's Cube.moves, U R F D L B). Corners URF UFL ULB UBR DFR DLF DBL
// DRB are 0..7; edges UR UF UL UB DR DF DL DB FR FL BL BR are 0..11.
const BASIC_CP = [
  [3, 0, 1, 2, 4, 5, 6, 7],
  [4, 1, 2, 0, 7, 5, 6, 3],
  [1, 5, 2, 3, 0, 4, 6, 7],
  [0, 1, 2, 3, 5, 6, 7, 4],
  [0, 2, 6, 3, 4, 1, 5, 7],
  [0, 1, 3, 7, 4, 5, 2, 6],
];
const BASIC_CO = [
  [0, 0, 0, 0, 0, 0, 0, 0],
  [2, 0, 0, 1, 1, 0, 0, 2],
  [1, 2, 0, 0, 2, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 2, 0, 0, 2, 1, 0],
  [0, 0, 1, 2, 0, 0, 2, 1],
];
const BASIC_EP = [
  [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11],
  [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0],
  [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11],
  [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11],
  [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11],
  [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7],
];
const BASIC_EO = [
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1],
];

// A move is face * 3 + power: power 0 quarter, 1 half, 2 counter-quarter.
export const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];
export const moveFace = (m) => (m / 3) | 0;
const OPP = [3, 4, 5, 0, 1, 2]; // opposite face of U R F D L B

// Composed (cp, co, ep, eo) of each of the 18 moves, built by applying the
// face's basic turn power + 1 times, exactly as the spec's turn() does.
function composeMoves() {
  const cp = new Uint8Array(18 * 8);
  const co = new Uint8Array(18 * 8);
  const ep = new Uint8Array(18 * 12);
  const eo = new Uint8Array(18 * 12);
  for (let m = 0; m < 18; m++) {
    const face = (m / 3) | 0;
    const times = (m % 3) + 1;
    // start from the identity cube
    const c = [0, 1, 2, 3, 4, 5, 6, 7];
    const o = [0, 0, 0, 0, 0, 0, 0, 0];
    const e = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    const d = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    for (let k = 0; k < times; k++) {
      const nc = new Array(8);
      const no = new Array(8);
      const ne = new Array(12);
      const nd = new Array(12);
      for (let to = 0; to < 8; to++) {
        nc[to] = c[BASIC_CP[face][to]];
        no[to] = (o[BASIC_CP[face][to]] + BASIC_CO[face][to]) % 3;
      }
      for (let to = 0; to < 12; to++) {
        ne[to] = e[BASIC_EP[face][to]];
        nd[to] = (d[BASIC_EP[face][to]] + BASIC_EO[face][to]) % 2;
      }
      for (let i = 0; i < 8; i++) { c[i] = nc[i]; o[i] = no[i]; }
      for (let i = 0; i < 12; i++) { e[i] = ne[i]; d[i] = nd[i]; }
    }
    for (let i = 0; i < 8; i++) { cp[m * 8 + i] = c[i]; co[m * 8 + i] = o[i]; }
    for (let i = 0; i < 12; i++) { ep[m * 12 + i] = e[i]; eo[m * 12 + i] = d[i]; }
  }
  return { cp, co, ep, eo };
}
const MOVE = composeMoves();
const MOVE_CP = MOVE.cp;
const MOVE_CO = MOVE.co;
const MOVE_EP = MOVE.ep;
const MOVE_EO = MOVE.eo;
// Inverse of each move: same face, quarter <-> counter-quarter, half itself.
const MOVE_INV = new Uint8Array(18);
for (let m = 0; m < 18; m++) {
  const p = m % 3;
  MOVE_INV[m] = m - p + (p === 1 ? 1 : 2 - p);
}

// ------------------------------------------------------------ facelet parse
export function toFacelets(st) {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++)
    for (let n = 0; n < 3; n++)
      out[CORNER_FACELET[i][(n + st.co[i]) % 3]] = CORNER_COLOR[st.cp[i]][n];
  for (let i = 0; i < 12; i++)
    for (let n = 0; n < 2; n++)
      out[EDGE_FACELET[i][(n + st.eo[i]) % 2]] = EDGE_COLOR[st.ep[i]][n];
  return out.join('');
}

export function parseFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  const seenC = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex(
      (cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2,
    );
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    cp[i] = j;
    co[i] = ori;
  }
  const seenE = new Set();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    ep[i] = j;
    eo[i] = o;
  }
  const st = { cp, co, ep, eo };
  if (toFacelets(st) !== s) return null;
  return st;
}

// Apply move m to a cubie state in place (same rule as the spec's turn()).
export function applyMoveToState(st, m) {
  const nc = new Array(8);
  const no = new Array(8);
  const ne = new Array(12);
  const nd = new Array(12);
  for (let to = 0; to < 8; to++) {
    nc[to] = st.cp[MOVE_CP[m * 8 + to]];
    no[to] = (st.co[MOVE_CP[m * 8 + to]] + MOVE_CO[m * 8 + to]) % 3;
  }
  for (let to = 0; to < 12; to++) {
    ne[to] = st.ep[MOVE_EP[m * 12 + to]];
    nd[to] = (st.eo[MOVE_EP[m * 12 + to]] + MOVE_EO[m * 12 + to]) % 2;
  }
  st.cp = nc;
  st.co = no;
  st.ep = ne;
  st.eo = nd;
  return st;
}

export function isSolvedState(st) {
  for (let i = 0; i < 8; i++) if (st.cp[i] !== i || st.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (st.ep[i] !== i || st.eo[i] !== 0) return false;
  return true;
}

// ------------------------------------------------------------- coordinates
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
// Binomial coefficients C[n][k] for 0 <= n <= 12, 0 <= k <= 4.
const BINOM = [];
for (let n = 0; n <= 12; n++) {
  BINOM.push([]);
  for (let k = 0; k <= 4; k++) {
    if (k === 0) BINOM[n][k] = 1;
    else if (k > n) BINOM[n][k] = 0;
    else BINOM[n][k] = BINOM[n - 1][k - 1] + BINOM[n - 1][k];
  }
}

// Lehmer-code rank of a permutation p (length n, values 0..n-1).
function permRank(p, n) {
  let r = 0;
  for (let i = 0; i < n; i++) {
    let c = 0;
    const pi = p[i];
    for (let j = i + 1; j < n; j++) if (p[j] < pi) c++;
    r += c * FACT[n - 1 - i];
  }
  return r;
}

// Inverse: rank -> permutation, written into out (length n).
function permUnrank(r, n, out) {
  let mask = (1 << n) - 1;
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const d = (r / f) | 0;
    r -= d * f;
    let b = 0;
    let k = -1;
    for (;;) {
      if (mask & (1 << b)) {
        k++;
        if (k === d) break;
      }
      b++;
    }
    out[i] = b;
    mask &= ~(1 << b);
  }
}

// Corner orientation: twist = sum co[i] * 3^i over i = 0..6 (co[7] follows
// from the sum being 0 mod 3). Range 0..2186.
function coToTwist(co) {
  let t = 0;
  for (let i = 6; i >= 0; i--) t = t * 3 + co[i];
  return t;
}
function twistToCo(t, co) {
  let s = 0;
  for (let i = 0; i < 7; i++) {
    co[i] = t % 3;
    s += co[i];
    t = (t / 3) | 0;
  }
  co[7] = (3 - (s % 3)) % 3;
}

// Edge orientation: flip = sum eo[i] * 2^i over i = 0..10 (eo[11] follows
// from the sum being 0 mod 2). Range 0..2047.
function eoToFlip(eo) {
  let f = 0;
  for (let i = 10; i >= 0; i--) f = f * 2 + eo[i];
  return f;
}
function flipToEo(f, eo) {
  let s = 0;
  for (let i = 0; i < 11; i++) {
    eo[i] = f % 2;
    s += eo[i];
    f >>= 1;
  }
  eo[11] = s % 2;
}

// Slice: the four slice edges (ep values 8..11, FR FL BL BR) sit at four of
// the twelve edge positions. The coordinate is 494 minus the colex rank of
// those positions, so the solved cube (slice edges at 8,9,10,11) is 0.
// Range 0..494.
function maskToSlice(mask) {
  let r = 0;
  let idx = 1;
  for (let i = 0; i < 12; i++) {
    if (mask & (1 << i)) {
      r += BINOM[i][idx];
      idx++;
    }
  }
  return 494 - r;
}
function sliceToMask(s) {
  let r = 494 - s;
  let mask = 0;
  for (let k = 4; k >= 1; k--) {
    let c = k - 1;
    while (BINOM[c + 1][k] <= r) c++;
    mask |= 1 << c;
    r -= BINOM[c][k];
  }
  return mask;
}
function epToSlice(ep) {
  let mask = 0;
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) mask |= 1 << i;
  return maskToSlice(mask);
}

// ------------------------------------------------------------- move tables
// All tables are built once, by decode -> apply the move -> encode, so
// they are correct by construction against the move definitions above.
const NTWIST = 2187;
const NFLIP = 2048;
const NSLICE = 495;
const NCP = 40320;
const NEP = 40320;
const NSP = 24;
// Phase-2 moves: U U2 U' D D2 D' R2 L2 F2 B2 (move numbers).
const P2 = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];

function buildMoveTables() {
  const twistMove = new Uint16Array(NTWIST * 18);
  const flipMove = new Uint16Array(NFLIP * 18);
  const sliceMove = new Uint16Array(NSLICE * 18);
  const cpMove = new Uint16Array(NCP * 10);
  const epMove = new Uint16Array(NEP * 10);
  const spMove = new Uint16Array(NSP * 10);
  const co = new Array(8);
  const eo = new Array(12);
  const cp = new Array(8);
  const ep = new Array(12);
  const epFull = new Array(12);
  const sp = new Array(4);

  for (let t = 0; t < NTWIST; t++) {
    twistToCo(t, co);
    for (let m = 0; m < 18; m++) {
      const base = m * 8;
      // Horner from the top index down: v = sum newCo[i] * 3^i.
      let v = 0;
      for (let i = 6; i >= 0; i--) v = v * 3 + ((co[MOVE_CP[base + i]] + MOVE_CO[base + i]) % 3);
      twistMove[t * 18 + m] = v;
    }
  }
  for (let fl = 0; fl < NFLIP; fl++) {
    flipToEo(fl, eo);
    for (let m = 0; m < 18; m++) {
      const base = m * 12;
      let v = 0;
      for (let i = 10; i >= 0; i--) v = v * 2 + ((eo[MOVE_EP[base + i]] + MOVE_EO[base + i]) % 2);
      flipMove[fl * 18 + m] = v;
    }
  }
  for (let s = 0; s < NSLICE; s++) {
    const mask = sliceToMask(s);
    for (let m = 0; m < 18; m++) {
      const base = m * 12;
      let nm = 0;
      for (let to = 0; to < 12; to++) {
        if (mask & (1 << MOVE_EP[base + to])) nm |= 1 << to;
      }
      sliceMove[s * 18 + m] = maskToSlice(nm);
    }
  }
  for (let c = 0; c < NCP; c++) {
    permUnrank(c, 8, cp);
    for (let pm = 0; pm < 10; pm++) {
      const m = P2[pm];
      const base = m * 8;
      const nc = new Array(8);
      for (let to = 0; to < 8; to++) nc[to] = cp[MOVE_CP[base + to]];
      cpMove[c * 10 + pm] = permRank(nc, 8);
    }
  }
  for (let e = 0; e < NEP; e++) {
    permUnrank(e, 8, ep);
    for (let i = 0; i < 8; i++) epFull[i] = ep[i];
    for (let i = 8; i < 12; i++) epFull[i] = i; // slice edges in place
    for (let pm = 0; pm < 10; pm++) {
      const m = P2[pm];
      const base = m * 12;
      const ne = new Array(8);
      for (let to = 0; to < 8; to++) ne[to] = epFull[MOVE_EP[base + to]];
      epMove[e * 10 + pm] = permRank(ne, 8);
    }
  }
  for (let s = 0; s < NSP; s++) {
    permUnrank(s, 4, sp);
    for (let i = 0; i < 8; i++) epFull[i] = i; // UD edges in place
    for (let i = 0; i < 4; i++) epFull[8 + i] = sp[i] + 8;
    for (let pm = 0; pm < 10; pm++) {
      const m = P2[pm];
      const base = m * 12;
      const ns = new Array(4);
      for (let to = 0; to < 4; to++) ns[to] = epFull[MOVE_EP[base + 8 + to]] - 8;
      spMove[s * 10 + pm] = permRank(ns, 4);
    }
  }
  return { twistMove, flipMove, sliceMove, cpMove, epMove, spMove };
}

// ----------------------------------------------------------- pruning tables
function bfsFlat(n, moves, tab) {
  const dist = new Uint8Array(n).fill(255);
  const q = new Int32Array(n);
  let head = 0;
  let tail = 0;
  dist[0] = 0;
  q[tail++] = 0;
  while (head < tail) {
    const s = q[head++];
    const d = dist[s] + 1;
    const base = s * moves;
    for (let m = 0; m < moves; m++) {
      const t = tab[base + m];
      if (dist[t] === 255) {
        dist[t] = d;
        q[tail++] = t;
      }
    }
  }
  return dist;
}

function bfsProd(nA, nB, moves, tabA, tabB) {
  const n = nA * nB;
  const dist = new Uint8Array(n).fill(255);
  const q = new Int32Array(n);
  let head = 0;
  let tail = 0;
  dist[0] = 0;
  q[tail++] = 0;
  while (head < tail) {
    const s = q[head++];
    const d = dist[s] + 1;
    const a = (s / nB) | 0;
    const b = s % nB;
    const baseA = a * moves;
    const baseB = b * moves;
    for (let m = 0; m < moves; m++) {
      const t = tabA[baseA + m] * nB + tabB[baseB + m];
      if (dist[t] === 255) {
        dist[t] = d;
        q[tail++] = t;
      }
    }
  }
  return dist;
}

function buildPruningTables(mt) {
  return {
    // phase 1: combined tables (each dominates its singles)
    flipSlice: bfsProd(NFLIP, NSLICE, 18, mt.flipMove, mt.sliceMove),
    twistSlice: bfsProd(NTWIST, NSLICE, 18, mt.twistMove, mt.sliceMove),
    // phase 2: combined tables + singles
    cpSlice: bfsProd(NCP, NSP, 10, mt.cpMove, mt.spMove),
    epSlice: bfsProd(NEP, NSP, 10, mt.epMove, mt.spMove),
    cpD: bfsFlat(NCP, 10, mt.cpMove),
    epD: bfsFlat(NEP, 10, mt.epMove),
    spD: bfsFlat(NSP, 10, mt.spMove),
  };
}

// ------------------------------------------------------------------ search
// Node budgets: per cube at most 12,000,000 nodes, the whole set at most
// 120,000,000, with a 500,000 floor per cube so a first solution is always
// found. Budgets are node counts, never wall time, so runs are identical.
// On one CPU the whole set takes ~19 s, inside the 60 s wall with room
// for a harder final set and a slower sandbox.
const PER_CUBE_NODES = 12000000;
const SET_NODES = 120000000;
const FLOOR_NODES = 500000;
const MAX_P1_SOLUTIONS = 100000;
const MAX_P1_DEPTH = 12;
const MAX_P2_DEPTH = 18;
// Nodes a single phase-2 call may spend. Proving a phase-2 optimum whose
// heuristic is far below the true depth costs millions of nodes (the IDA*
// must fail every shallower limit first); capping the call keeps one bad
// phase-1 solution from eating the whole cube budget, and the search simply
// moves on to the next phase-1 solution. Cheap calls (small gap between
// heuristic and true depth) are unaffected.
const PHASE2_CALL_CAP = 1000000;

const MT = buildMoveTables();
const PT = buildPruningTables(MT);

const TMP_CP = new Array(8);
const TMP_EP = new Array(12);
function applyMoveArr(cpArr, epArr, m) {
  const cb = m * 8;
  const eb = m * 12;
  for (let i = 0; i < 8; i++) TMP_CP[i] = cpArr[MOVE_CP[cb + i]];
  for (let i = 0; i < 8; i++) cpArr[i] = TMP_CP[i];
  for (let i = 0; i < 12; i++) TMP_EP[i] = epArr[MOVE_EP[eb + i]];
  for (let i = 0; i < 12; i++) epArr[i] = TMP_EP[i];
}

function phase2Heuristic(cp, ep, sp) {
  return Math.max(
    PT.cpSlice[cp * 24 + sp],
    PT.epSlice[ep * 24 + sp],
    PT.cpD[cp],
    PT.epD[ep],
    PT.spD[sp],
  );
}

function dfs2(cp, ep, sp, depth, limit, prevFace, path, budget) {
  if (++budget.nodes > budget.max) {
    budget.exhausted = true;
    return false;
  }
  if (budget.nodes - budget.callStart > budget.callCap) {
    budget.callExhausted = true;
    return false;
  }
  if (cp === 0 && ep === 0 && sp === 0) return true;
  if (depth + phase2Heuristic(cp, ep, sp) > limit) return false;
  for (let pm = 0; pm < 10; pm++) {
    const m = P2[pm];
    const f = (m / 3) | 0;
    if (f === prevFace) continue;
    if (prevFace >= 0 && f === OPP[prevFace] && f < prevFace) continue;
    path.push(m);
    if (
      dfs2(
        MT.cpMove[cp * 10 + pm],
        MT.epMove[ep * 10 + pm],
        MT.spMove[sp * 10 + pm],
        depth + 1,
        limit,
        f,
        path,
        budget,
      )
    )
      return true;
    path.pop();
    if (budget.exhausted) return false;
  }
  return false;
}

// Minimal phase-2 solution (move numbers) up to maxDepth, or null.
// A call that would need more than PHASE2_CALL_CAP nodes (its heuristic
// far below its true depth) is abandoned: null, without touching the
// caller's budget-exhausted flag, so phase-1 enumeration continues.
function searchPhase2(cp, ep, sp, maxDepth, budget) {
  if (maxDepth < 0) return null;
  const h0 = phase2Heuristic(cp, ep, sp);
  budget.callStart = budget.nodes;
  budget.callCap = PHASE2_CALL_CAP;
  budget.callExhausted = false;
  for (let limit = h0; limit <= maxDepth; limit++) {
    const path = [];
    if (dfs2(cp, ep, sp, 0, limit, -1, path, budget)) return path;
    if (budget.exhausted || budget.callExhausted) return null;
  }
  return null;
}

function dfs1(twist, flip, slice, cpArr, epArr, depth, limit, prevFace, path, ctx) {
  if (++ctx.budget.nodes > ctx.budget.max) {
    ctx.budget.exhausted = true;
    return;
  }
  if (twist === 0 && flip === 0 && slice === 0) {
    if (depth === limit) {
      ctx.count++;
      const cpC = permRank(cpArr, 8);
      const epC = permRank(
        [epArr[0], epArr[1], epArr[2], epArr[3], epArr[4], epArr[5], epArr[6], epArr[7]],
        8,
      );
      const spC = permRank([epArr[8] - 8, epArr[9] - 8, epArr[10] - 8, epArr[11] - 8], 4);
      const h2 = phase2Heuristic(cpC, epC, spC);
      const d2max = Math.min(MAX_P2_DEPTH, ctx.bestTotal - limit - 1);
      if (h2 <= d2max && !ctx.budget.exhausted) {
        const sol2 = searchPhase2(cpC, epC, spC, d2max, ctx.budget);
        if (sol2 !== null) {
          ctx.bestTotal = limit + sol2.length;
          ctx.best = path.concat(sol2);
        }
      }
      if (ctx.count >= ctx.maxP1) ctx.capHit = true;
    }
    return; // never extend a phase-2 state
  }
  const h = Math.max(PT.flipSlice[flip * 495 + slice], PT.twistSlice[twist * 495 + slice]);
  if (depth + h > limit) return;
  for (let m = 0; m < 18; m++) {
    if (ctx.capHit || ctx.budget.exhausted) return;
    const f = (m / 3) | 0;
    if (f === prevFace) continue;
    if (prevFace >= 0 && f === OPP[prevFace] && f < prevFace) continue;
    const tw2 = MT.twistMove[twist * 18 + m];
    const fl2 = MT.flipMove[flip * 18 + m];
    const sl2 = MT.sliceMove[slice * 18 + m];
    applyMoveArr(cpArr, epArr, m);
    path.push(m);
    dfs1(tw2, fl2, sl2, cpArr, epArr, depth + 1, limit, f, path, ctx);
    path.pop();
    applyMoveArr(cpArr, epArr, MOVE_INV[m]);
    if (ctx.capHit || ctx.budget.exhausted) return;
  }
}

// Solve one parsed cube. Returns an array of move numbers, or null when no
// solution was found inside the budgets (the caller then writes a
// format-valid placeholder). setBudget.remaining is charged for the nodes
// spent, so the whole set stays inside SET_NODES.
export function solveCube(parsed, setBudget) {
  const twist0 = coToTwist(parsed.co);
  const flip0 = eoToFlip(parsed.eo);
  const slice0 = epToSlice(parsed.ep);
  const maxNodes = Math.min(PER_CUBE_NODES, Math.max(FLOOR_NODES, setBudget.remaining));
  const budget = { nodes: 0, max: maxNodes, exhausted: false };
  const ctx = { budget, best: null, bestTotal: Infinity, count: 0, capHit: false, maxP1: MAX_P1_SOLUTIONS };
  const cpArr = parsed.cp.slice();
  const epArr = parsed.ep.slice();
  const h1 = Math.max(PT.flipSlice[flip0 * 495 + slice0], PT.twistSlice[twist0 * 495 + slice0]);
  for (let d1 = h1; d1 <= MAX_P1_DEPTH; d1++) {
    if (budget.exhausted) break;
    if (d1 >= ctx.bestTotal) break;
    ctx.count = 0;
    ctx.capHit = false;
    dfs1(twist0, flip0, slice0, cpArr, epArr, 0, d1, -1, [], ctx);
  }
  setBudget.remaining -= budget.nodes;
  if (setBudget.remaining < 0) setBudget.remaining = 0;
  if (ctx.best === null && !budget.exhausted) {
    // No solution found without hitting the budget (should not happen: a
    // phase-1 solution always exists within depth 12). One uncapped retry
    // with a fresh budget, so the instance is never left unanswered.
    const budget2 = { nodes: 0, max: 5000000, exhausted: false };
    const ctx2 = { budget: budget2, best: null, bestTotal: Infinity, count: 0, capHit: false, maxP1: Infinity };
    const cp2 = parsed.cp.slice();
    const ep2 = parsed.ep.slice();
    for (let d1 = h1; d1 <= MAX_P1_DEPTH; d1++) {
      if (budget2.exhausted) break;
      if (d1 >= ctx2.bestTotal) break;
      ctx2.count = 0;
      ctx2.capHit = false;
      dfs1(twist0, flip0, slice0, cp2, ep2, 0, d1, -1, [], ctx2);
    }
    setBudget.remaining -= budget2.nodes;
    if (setBudget.remaining < 0) setBudget.remaining = 0;
    if (ctx2.best !== null) ctx.best = ctx2.best;
  }
  if (ctx.best !== null) {
    // Self-check: replay the solution on the parsed cube.
    const check = { cp: parsed.cp.slice(), co: parsed.co.slice(), ep: parsed.ep.slice(), eo: parsed.eo.slice() };
    for (const m of ctx.best) applyMoveToState(check, m);
    if (isSolvedState(check)) return ctx.best;
  }
  return null;
}

// --------------------------------------------------------------------- main
function main() {
  const setBudget = { remaining: SET_NODES };
  const ids = readdirSync(INPUT_DIR).sort();
  for (const id of ids) {
    let text = 'U\n';
    try {
      const facelets = readFileSync(join(INPUT_DIR, id, 'cube.txt'), 'utf8').trim();
      const parsed = parseFacelets(facelets);
      if (parsed !== null) {
        const moves = solveCube(parsed, setBudget);
        if (moves !== null) text = moves.map(moveName).join(' ') + '\n';
      }
    } catch {
      // keep the format-valid placeholder; never crash the run
    }
    mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
    writeFileSync(join(OUTPUT_DIR, id, 'solution.txt'), text);
  }
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) main();

// Exports for local verification (the test harness imports these).
export { MT, PT, P2, MOVE_CP, MOVE_CO, MOVE_EP, MOVE_EO, MOVE_INV, coToTwist, eoToFlip, epToSlice, permRank, permUnrank, maskToSlice, sliceToMask, buildMoveTables, buildPruningTables, dfs1, dfs2, searchPhase2, phase2Heuristic, PER_CUBE_NODES, SET_NODES, FLOOR_NODES, MAX_P1_SOLUTIONS, MAX_P1_DEPTH, MAX_P2_DEPTH };
