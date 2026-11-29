// Rubik's Cube solver — a from-scratch two-phase search (Kociemba-style) with
// iterative-deepening over the total length, so the first solution found at a
// given total is the shortest two-phase solution at that total, and the search
// keeps improving it until a fixed, deterministic node budget runs out.
//
// Layout of the search
//   Phase 1: reach the subgroup G1 (corners/edges oriented, E-slice edges in
//   the slice) using coordinates twist (3^7), flip (2^11) and slice positions
//   (C(12,4)), pruned by two combined BFS tables (flip x slice, twist x slice).
//   Phase 2: inside G1, solve with the 10 subgroup moves using coordinates
//   corner permutation (8!), UD-edge permutation (8!) and slice permutation
//   (4!), pruned by two combined BFS tables (corner x slice, UD-edge x slice).
//   The outer loop tries total lengths from the best found so far downwards,
//   so every cube gets a valid answer first and then the best one the budget
//   allows. All tables are built at start-up by deterministic BFS; the whole
//   run is budgeted by counted search nodes, never by the wall clock, so two
//   runs on the same input are byte-identical.
//
// The move definitions (the six face turns as cubie permutations and the
// facelet layout) are the competition kit's own published spec
// (generator/subject/cube.mjs): faces U,R,F,D,L,B, move m = face*3 + power
// with power 0 = quarter turn, 1 = half turn, 2 = counter-quarter turn.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------------------
// Spec constants: the six face turns (cube.mjs BASIC), facelet layout.
// ---------------------------------------------------------------------------
const FACES = 'URFDLB';
const CP_M: number[][] = [
  [3, 0, 1, 2, 4, 5, 6, 7],
  [4, 1, 2, 0, 7, 5, 6, 3],
  [1, 5, 2, 3, 0, 4, 6, 7],
  [0, 1, 2, 3, 5, 6, 7, 4],
  [0, 2, 6, 3, 4, 1, 5, 7],
  [0, 1, 3, 7, 4, 5, 2, 6],
];
const CO_M: number[][] = [
  [0, 0, 0, 0, 0, 0, 0, 0],
  [2, 0, 0, 1, 1, 0, 0, 2],
  [1, 2, 0, 0, 2, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 2, 0, 0, 2, 1, 0],
  [0, 0, 1, 2, 0, 0, 2, 1],
];
const EP_M: number[][] = [
  [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11],
  [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0],
  [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11],
  [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11],
  [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11],
  [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7],
];
const EO_M: number[][] = [
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1],
];
const F = (face: string, n: number): number => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET: number[][] = [
  [F('U', 9), F('R', 1), F('F', 3)], [F('U', 7), F('F', 1), F('L', 3)],
  [F('U', 1), F('L', 1), F('B', 3)], [F('U', 3), F('B', 1), F('R', 3)],
  [F('D', 3), F('F', 9), F('R', 7)], [F('D', 1), F('L', 9), F('F', 7)],
  [F('D', 7), F('B', 9), F('L', 7)], [F('D', 9), F('R', 9), F('B', 7)],
];
const EDGE_FACELET: number[][] = [
  [F('U', 6), F('R', 2)], [F('U', 8), F('F', 2)], [F('U', 4), F('L', 2)], [F('U', 2), F('B', 2)],
  [F('D', 6), F('R', 8)], [F('D', 2), F('F', 8)], [F('D', 4), F('L', 8)], [F('D', 8), F('B', 8)],
  [F('F', 6), F('R', 4)], [F('F', 4), F('L', 6)], [F('B', 6), F('L', 4)], [F('B', 4), F('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// ---------------------------------------------------------------------------
// Small combinatorics helpers.
// ---------------------------------------------------------------------------
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
// C[n][k] for n <= 12.
const CNK: number[][] = [];
for (let n = 0; n <= 12; n++) {
  CNK.push([]);
  for (let k = 0; k <= 12; k++) CNK[n].push(0);
  CNK[n][0] = 1;
  for (let k = 1; k <= n; k++) CNK[n][k] = CNK[n - 1][k - 1] + CNK[n - 1][k];
}
const POW3 = [1, 3, 9, 27, 81, 243, 729];
const POW2 = [1, 2, 4, 8, 16, 32, 64, 128, 256, 512, 1024];

// Factorial rank of a permutation of 0..n-1.
function permRank(p: number[]): number {
  let r = 0;
  const n = p.length;
  for (let i = 0; i < n; i++) {
    let c = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) c++;
    r += c * FACT[n - 1 - i];
  }
  return r;
}
// Inverse of permRank: write the permutation of 0..n-1 with rank r into out.
function permUnrank(r: number, n: number, out: number[]): void {
  const avail: number[] = [];
  for (let i = 0; i < n; i++) avail.push(i);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const q = (r / f) | 0;
    r -= q * f;
    out[i] = avail[q];
    avail.splice(q, 1);
  }
}
// Rank of a 4-subset of 0..11 given as sorted positions p0<p1<p2<p3.
function sliceRank(p: number[]): number {
  return CNK[p[0]][1] + CNK[p[1]][2] + CNK[p[2]][3] + CNK[p[3]][4];
}
// Inverse of sliceRank: positions of the 4 slice edges for rank r.
function sliceUnrank(r: number, out: number[]): void {
  for (let k = 4; k >= 1; k--) {
    let p = k - 1;
    while (CNK[p + 1][k] <= r) p++;
    out[k - 1] = p;
    r -= CNK[p][k];
  }
}
const SLICE_GOAL = sliceRank([8, 9, 10, 11]); // slice edges in the slice: 494

// ---------------------------------------------------------------------------
// Cubie state: cp/co (8 corners), ep/eo (12 edges). A move is applied as in
// cube.mjs: newX[to] = oldX[perm[to]] (plus the orientation delta).
// ---------------------------------------------------------------------------
interface Cubie { cp: number[]; co: number[]; ep: number[]; eo: number[]; }

function solvedCubie(): Cubie {
  return {
    cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  };
}
// Apply one quarter turn of face f (0..5) to c, in place.
function quarterTurn(c: Cubie, f: number): void {
  const cpM = CP_M[f], coM = CO_M[f], epM = EP_M[f], eoM = EO_M[f];
  const ocp = c.cp, oco = c.co, oep = c.ep, oeo = c.eo;
  const ncp = new Array<number>(8), nco = new Array<number>(8);
  const nep = new Array<number>(12), neo = new Array<number>(12);
  for (let i = 0; i < 8; i++) { ncp[i] = ocp[cpM[i]]; nco[i] = (oco[cpM[i]] + coM[i]) % 3; }
  for (let i = 0; i < 12; i++) { nep[i] = oep[epM[i]]; neo[i] = (oeo[epM[i]] + eoM[i]) % 2; }
  c.cp = ncp; c.co = nco; c.ep = nep; c.eo = neo;
}
// Apply move m (face*3+power) to c, in place.
function applyMove(c: Cubie, m: number): void {
  const f = (m / 3) | 0;
  const times = (m % 3) + 1;
  for (let k = 0; k < times; k++) quarterTurn(c, f);
}

// Parse a 54-letter facelet string into a cubie state (kit spec decoding).
function fromFacelets(s: string): Cubie | null {
  if (!/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = solvedCubie();
  const seenC = new Set<number>();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j;
    c.co[i] = ori;
  }
  const seenE = new Set<number>();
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
    c.ep[i] = j;
    c.eo[i] = o;
  }
  return c;
}

// Coordinates of a cubie state.
function twistOf(c: Cubie): number {
  let t = 0;
  for (let i = 0; i < 7; i++) t += c.co[i] * POW3[6 - i];
  return t;
}
function flipOf(c: Cubie): number {
  let f = 0;
  for (let i = 0; i < 11; i++) f += c.eo[i] * POW2[10 - i];
  return f;
}
function sliceOf(c: Cubie): number {
  const p: number[] = [];
  for (let i = 0; i < 12; i++) if (c.ep[i] >= 8) p.push(i);
  return sliceRank(p);
}
function cpRankOf(c: Cubie): number { return permRank(c.cp); }
function epUdRankOf(c: Cubie): number { return permRank(c.ep.slice(0, 8)); }
function spRankOf(c: Cubie): number {
  return permRank([c.ep[8] - 8, c.ep[9] - 8, c.ep[10] - 8, c.ep[11] - 8]);
}

// ---------------------------------------------------------------------------
// Coordinate move tables (built once, deterministically).
// ---------------------------------------------------------------------------
const NTWIST = 2187, NFLIP = 2048, NSLICE = 495, NCP = 40320, NSP = 24;
// Phase-2 moves: U U2 U' D D2 D' R2 L2 F2 B2 (move numbers).
const P2MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];
const NMOVES2 = P2MOVES.length;

// twistMove[twist*18+m], flipMove[flip*18+m], sliceMove[slice*18+m].
let TWIST_MOVE!: Uint16Array;
let FLIP_MOVE!: Uint16Array;
let SLICE_MOVE!: Uint16Array;
// cpMove2[cp*10+k], epMove2[ep*10+k], spMove2[sp*10+k] for phase-2 moves.
let CP_MOVE2!: Uint16Array;
let EP_MOVE2!: Uint16Array;
let SP_MOVE2!: Uint16Array;
// Pruning tables (BFS distance to the goal coordinate, 255 = unreached).
let FLIP_SLICE!: Uint8Array; // [flip*495+slice]
let TWIST_SLICE!: Uint8Array; // [twist*495+slice]
let CP_SP!: Uint8Array; // [cp*24+sp]
let EP_SP!: Uint8Array; // [ep*24+sp]

function buildCoordTables(): void {
  TWIST_MOVE = new Uint16Array(NTWIST * 18);
  FLIP_MOVE = new Uint16Array(NFLIP * 18);
  SLICE_MOVE = new Uint16Array(NSLICE * 18);
  // Build-time helpers: apply `times` quarter turns of face f to a copy of
  // the given corner/edge orientation or edge permutation array.
  const turnCo = (src: number[], f: number, times: number): number[] => {
    let cur = src.slice();
    let nxt = new Array<number>(8);
    for (let k = 0; k < times; k++) {
      for (let i = 0; i < 8; i++) nxt[i] = (cur[CP_M[f][i]] + CO_M[f][i]) % 3;
      const tmp = cur; cur = nxt; nxt = tmp;
    }
    return cur;
  };
  const turnEo = (src: number[], f: number, times: number): number[] => {
    let cur = src.slice();
    let nxt = new Array<number>(12);
    for (let k = 0; k < times; k++) {
      for (let i = 0; i < 12; i++) nxt[i] = (cur[EP_M[f][i]] + EO_M[f][i]) % 2;
      const tmp = cur; cur = nxt; nxt = tmp;
    }
    return cur;
  };
  const turnEp = (src: number[], f: number, times: number): number[] => {
    let cur = src.slice();
    let nxt = new Array<number>(12);
    for (let k = 0; k < times; k++) {
      for (let i = 0; i < 12; i++) nxt[i] = cur[EP_M[f][i]];
      const tmp = cur; cur = nxt; nxt = tmp;
    }
    return cur;
  };
  const turnCp = (src: number[], f: number, times: number): number[] => {
    let cur = src.slice();
    let nxt = new Array<number>(8);
    for (let k = 0; k < times; k++) {
      for (let i = 0; i < 8; i++) nxt[i] = cur[CP_M[f][i]];
      const tmp = cur; cur = nxt; nxt = tmp;
    }
    return cur;
  };
  const co = new Array<number>(8);
  const eo = new Array<number>(12);
  const ep = new Array<number>(12);
  const pos = new Array<number>(4);
  for (let t = 0; t < NTWIST; t++) {
    let r = t;
    for (let i = 6; i >= 0; i--) { co[i] = r % 3; r = (r / 3) | 0; }
    let s = 0;
    for (let i = 0; i < 7; i++) s += co[i];
    co[7] = (3 - (s % 3)) % 3;
    for (let m = 0; m < 18; m++) {
      const f = (m / 3) | 0;
      const cur = turnCo(co, f, (m % 3) + 1);
      let idx = 0;
      for (let i = 0; i < 7; i++) idx += cur[i] * POW3[6 - i];
      TWIST_MOVE[t * 18 + m] = idx;
    }
  }
  for (let fl = 0; fl < NFLIP; fl++) {
    let r = fl;
    for (let i = 10; i >= 0; i--) { eo[i] = r % 2; r = (r / 2) | 0; }
    let s = 0;
    for (let i = 0; i < 11; i++) s += eo[i];
    eo[11] = s % 2;
    for (let m = 0; m < 18; m++) {
      const f = (m / 3) | 0;
      const cur = turnEo(eo, f, (m % 3) + 1);
      let idx = 0;
      for (let i = 0; i < 11; i++) idx += cur[i] * POW2[10 - i];
      FLIP_MOVE[fl * 18 + m] = idx;
    }
  }
  for (let sl = 0; sl < NSLICE; sl++) {
    sliceUnrank(sl, pos);
    for (let i = 0; i < 12; i++) ep[i] = -1;
    for (let k = 0; k < 4; k++) ep[pos[k]] = 8 + k;
    let v = 0;
    for (let i = 0; i < 12; i++) if (ep[i] < 0) ep[i] = v++;
    for (let m = 0; m < 18; m++) {
      const f = (m / 3) | 0;
      const cur = turnEp(ep, f, (m % 3) + 1);
      const p2: number[] = [];
      for (let i = 0; i < 12; i++) if (cur[i] >= 8) p2.push(i);
      SLICE_MOVE[sl * 18 + m] = sliceRank(p2);
    }
  }
  // Phase-2 move tables. cpMove2 / epMove2 / spMove2 apply a phase-2 move
  // to the full cubie arrays (a phase-2 move keeps UD edges in UD positions
  // and slice edges in the slice), then re-rank the coordinates.
  CP_MOVE2 = new Uint16Array(NCP * NMOVES2);
  EP_MOVE2 = new Uint16Array(NCP * NMOVES2);
  SP_MOVE2 = new Uint16Array(NSP * NMOVES2);
  const cp = new Array<number>(8);
  const e12 = new Array<number>(12);
  const e8tmp = new Array<number>(8);
  const s4 = new Array<number>(4);
  for (let idx = 0; idx < NCP; idx++) {
    permUnrank(idx, 8, cp);
    permUnrank(idx, 8, e12); // e12[0..7] = permutation; slice set below
    e12[8] = 8; e12[9] = 9; e12[10] = 10; e12[11] = 11;
    for (let k = 0; k < NMOVES2; k++) {
      const m = P2MOVES[k];
      const f = (m / 3) | 0;
      const times = (m % 3) + 1;
      const ncp = turnCp(cp, f, times);
      const nep = turnEp(e12, f, times);
      CP_MOVE2[idx * NMOVES2 + k] = permRank(ncp);
      for (let i = 0; i < 8; i++) e8tmp[i] = nep[i];
      EP_MOVE2[idx * NMOVES2 + k] = permRank(e8tmp);
    }
  }
  for (let idx = 0; idx < NSP; idx++) {
    permUnrank(idx, 4, s4);
    const full = [0, 1, 2, 3, 4, 5, 6, 7, 8 + s4[0], 8 + s4[1], 8 + s4[2], 8 + s4[3]];
    for (let k = 0; k < NMOVES2; k++) {
      const m = P2MOVES[k];
      const f = (m / 3) | 0;
      const cur = turnEp(full, f, (m % 3) + 1);
      const nsp = [cur[8] - 8, cur[9] - 8, cur[10] - 8, cur[11] - 8];
      SP_MOVE2[idx * NMOVES2 + k] = permRank(nsp);
    }
  }
}

// BFS over a combined coordinate (a, b) with the given move tables.
// moveA[a*nMoves+m], moveB[b*nMoves+m]; start index startA*sizeB+startB.
// Returns a Uint8Array of distances (255 = unreached).
function bfsCombined(
  moveA: Uint16Array, sizeA: number, moveB: Uint16Array, sizeB: number,
  nMoves: number, startA: number, startB: number,
): Uint8Array {
  const total = sizeA * sizeB;
  const dist = new Uint8Array(total);
  dist.fill(255);
  const queue = new Int32Array(total);
  const start = startA * sizeB + startB;
  dist[start] = 0;
  queue[0] = start;
  let head = 0, tail = 1;
  while (head < tail) {
    const cur = queue[head++];
    const a = (cur / sizeB) | 0;
    const b = cur - a * sizeB;
    const d = dist[cur] + 1;
    const baseA = a * nMoves;
    const baseB = b * nMoves;
    for (let m = 0; m < nMoves; m++) {
      const nidx = moveA[baseA + m] * sizeB + moveB[baseB + m];
      if (dist[nidx] === 255) {
        dist[nidx] = d;
        queue[tail++] = nidx;
      }
    }
  }
  return dist;
}

function buildPruningTables(): void {
  FLIP_SLICE = bfsCombined(FLIP_MOVE, NFLIP, SLICE_MOVE, NSLICE, 18, 0, SLICE_GOAL);
  TWIST_SLICE = bfsCombined(TWIST_MOVE, NTWIST, SLICE_MOVE, NSLICE, 18, 0, SLICE_GOAL);
  CP_SP = bfsCombined(CP_MOVE2, NCP, SP_MOVE2, NSP, NMOVES2, 0, 0);
  EP_SP = bfsCombined(EP_MOVE2, NCP, SP_MOVE2, NSP, NMOVES2, 0, 0);
}

// ---------------------------------------------------------------------------
// Search. One shared node budget per cube; everything deterministic.
// ---------------------------------------------------------------------------
const NODE_LIMIT_PER_CUBE = 12000000;
const LEAF_PHASE2_NODE_CAP = 150000;
const LEAF_PHASE2_NODE_CAP_A = 200000;
const MAX_D2 = 18;

let nodesUsed = 0;
let aborted = false;
// Soft cap for the phase-2 search of a single leaf: exceeding it fails that
// leaf only. Hard cap for the whole cube: exceeding it stops the cube.
let softLimit = Infinity;
const ABORT = { tag: 'budget' };
const LEAF_ABORT = { tag: 'leaf-budget' };

function checkBudget(): void {
  if (nodesUsed > NODE_LIMIT_PER_CUBE) { aborted = true; throw ABORT; }
  if (nodesUsed > softLimit) throw LEAF_ABORT;
}

const OPP: number[] = [3, 4, 5, 0, 1, 2]; // opposite face of each face

// Phase-2 state while searching: cp, ep (UD-edge perm), sp ranks.
let p2Path: number[] = [];

function h2(cp: number, ep: number, sp: number): number {
  const a = CP_SP[cp * NSP + sp];
  const b = EP_SP[ep * NSP + sp];
  return a > b ? a : b;
}

function dfs2(depth: number, cp: number, ep: number, sp: number, lastFace: number): boolean {
  if (depth === 0) return cp === 0 && ep === 0 && sp === 0;
  for (let k = 0; k < NMOVES2; k++) {
    const m = P2MOVES[k];
    const face = (m / 3) | 0;
    if (face === lastFace) continue;
    if (OPP[face] === lastFace && face < lastFace) continue;
    const ncp = CP_MOVE2[cp * NMOVES2 + k];
    const nep = EP_MOVE2[ep * NMOVES2 + k];
    const nsp = SP_MOVE2[sp * NMOVES2 + k];
    if (h2(ncp, nep, nsp) > depth - 1) continue;
    nodesUsed++;
    if ((nodesUsed & 1023) === 0) checkBudget();
    p2Path.push(m);
    if (dfs2(depth - 1, ncp, nep, nsp, face)) return true;
    p2Path.pop();
  }
  return false;
}

// Solve phase 2 from (cp, ep, sp), looking only up to depth maxD; returns
// the move list or null. A leaf-budget abort returns null for this leaf only.
function solvePhase2(cp: number, ep: number, sp: number, nodeCap: number, maxD: number): number[] | null {
  const lo = h2(cp, ep, sp);
  if (lo > maxD) return null;
  softLimit = nodesUsed + nodeCap;
  try {
    for (let d = lo; d <= maxD; d++) {
      p2Path = [];
      try {
        if (dfs2(d, cp, ep, sp, -1)) return p2Path.slice();
      } catch (e) {
        if (e === ABORT) return null;
        throw e;
      }
      if (aborted) return null;
    }
  } catch (e) {
    if (e === LEAF_ABORT) return null;
    throw e;
  } finally {
    softLimit = Infinity;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Phase-1 search: enumerate leaves (states in G1) at exactly `depth` moves.
// On each leaf, `onLeaf(path)` is called; enumeration stops early when it
// returns false.
// ---------------------------------------------------------------------------
let p1Path: number[] = [];

function h1(twist: number, flip: number, slice: number): number {
  const a = FLIP_SLICE[flip * NSLICE + slice];
  const b = TWIST_SLICE[twist * NSLICE + slice];
  return a > b ? a : b;
}

function dfs1(
  depth: number, twist: number, flip: number, slice: number, lastFace: number,
  onLeaf: (path: number[]) => boolean,
): boolean {
  if (depth === 0) {
    if (twist === 0 && flip === 0 && slice === SLICE_GOAL) return onLeaf(p1Path);
    return true;
  }
  for (let m = 0; m < 18; m++) {
    const face = (m / 3) | 0;
    if (face === lastFace) continue;
    if (OPP[face] === lastFace && face < lastFace) continue;
    const nt = TWIST_MOVE[twist * 18 + m];
    const nf = FLIP_MOVE[flip * 18 + m];
    const ns = SLICE_MOVE[slice * 18 + m];
    if (h1(nt, nf, ns) > depth - 1) continue;
    nodesUsed++;
    if ((nodesUsed & 1023) === 0) checkBudget();
    p1Path.push(m);
    const keepGoing = dfs1(depth - 1, nt, nf, ns, face, onLeaf);
    p1Path.pop();
    if (!keepGoing) return false;
  }
  return true;
}

// Replay a phase-1 path to get the phase-2 start coordinates.
function phase2Coords(startCube: Cubie, path: number[]): { cp: number; ep: number; sp: number } {
  const c: Cubie = {
    cp: startCube.cp.slice(), co: startCube.co.slice(),
    ep: startCube.ep.slice(), eo: startCube.eo.slice(),
  };
  for (const m of path) applyMove(c, m);
  return { cp: cpRankOf(c), ep: epUdRankOf(c), sp: spRankOf(c) };
}

// Phase A: enumerate up to maxLeaves phase-1 leaves at depth d1; for each,
// solve phase 2 optimally and keep the shortest total in `best`.
function tryDepth(
  d1: number, init: { twist: number; flip: number; slice: number },
  startCube: Cubie, maxLeaves: number,
  best: { moves: number[] | null },
): void {
  let leaves = 0;
  p1Path = [];
  try {
    dfs1(d1, init.twist, init.flip, init.slice, -1, (path) => {
      leaves++;
      if (leaves > maxLeaves) return false;
      const { cp, ep, sp } = phase2Coords(startCube, path);
      const sol2 = solvePhase2(cp, ep, sp, LEAF_PHASE2_NODE_CAP_A, MAX_D2);
      if (sol2 !== null) {
        const total = path.concat(sol2);
        if (best.moves === null || total.length < best.moves.length) {
          best.moves = total;
        }
      }
      if (aborted) return false;
      return leaves < maxLeaves;
    });
  } catch (e) {
    if (e !== ABORT) throw e;
  }
}

// Phase B: improve `best` at phase-1 depth d1. Enumerate many leaves, but
// only attempt phase 2 for leaves whose lower bound can still beat best
// (d1 + h2 < best length), and only up to the depth that would beat best.
// Cheap filtering is what lets thousands of leaves be considered. Leaves
// are enumerated round-robin over the first move, so the sample is diverse
// instead of sharing one long prefix.
function improveDepth(
  d1: number, init: { twist: number; flip: number; slice: number },
  startCube: Cubie, maxLeaves: number,
  best: { moves: number[] | null },
): void {
  if (best.moves === null) return;
  let leaves = 0;
  const perFirst = Math.max(1, Math.ceil(maxLeaves / 18));
  const onLeaf = (path: number[]): boolean => {
    leaves++;
    if (leaves > maxLeaves) return false;
    const bestLen = best.moves === null ? 99 : best.moves.length;
    const { cp, ep, sp } = phase2Coords(startCube, path);
    const h = h2(cp, ep, sp);
    if (d1 + h < bestLen) {
      const sol2 = solvePhase2(cp, ep, sp, LEAF_PHASE2_NODE_CAP, bestLen - 1 - d1);
      if (sol2 !== null) {
        const total = path.concat(sol2);
        if (total.length < bestLen) best.moves = total;
      }
    }
    if (aborted) return false;
    return leaves < maxLeaves;
  };
  try {
    for (let m0 = 0; m0 < 18; m0++) {
      if (leaves >= maxLeaves || aborted) break;
      const nt = TWIST_MOVE[init.twist * 18 + m0];
      const nf = FLIP_MOVE[init.flip * 18 + m0];
      const ns = SLICE_MOVE[init.slice * 18 + m0];
      if (h1(nt, nf, ns) > d1 - 1) continue;
      nodesUsed++;
      p1Path = [m0];
      let firstLeaves = 0;
      dfs1(d1 - 1, nt, nf, ns, (m0 / 3) | 0, (path) => {
        firstLeaves++;
        if (firstLeaves > perFirst) return false;
        return onLeaf(path);
      });
      p1Path = [];
    }
  } catch (e) {
    if (e !== ABORT) throw e;
  }
}

function solveCube(startCube: Cubie): number[] {
  const init = { twist: twistOf(startCube), flip: flipOf(startCube), slice: sliceOf(startCube) };
  const lb = h1(init.twist, init.flip, init.slice);
  const best: { moves: number[] | null } = { moves: null };
  nodesUsed = 0;
  aborted = false;
  // Phase A: first valid answer. Scan phase-1 depths from the lower bound
  // up to 12 (the diameter of phase 1), a few leaves each, phase 2 solved
  // well, keeping the best total found.
  for (let d1 = lb; d1 <= 12 && !aborted; d1++) {
    tryDepth(d1, init, startCube, 2, best);
  }
  // Phase B: improve. Every improvement on the practice set came from a
  // phase-1 depth of 8-13 (sweet spot 10-12), so spend the whole budget
  // there, best depths first, and skip the rest entirely.
  if (best.moves !== null) {
    const order: { d1: number; leaves: number }[] = [
      { d1: 11, leaves: 40000 }, { d1: 12, leaves: 40000 }, { d1: 10, leaves: 30000 },
      { d1: 9, leaves: 15000 }, { d1: 13, leaves: 20000 }, { d1: 8, leaves: 10000 },
    ];
    for (const { d1, leaves } of order) {
      if (aborted) break;
      if (best.moves === null || d1 >= best.moves.length) continue;
      if (d1 < lb) continue;
      if (best.moves.length <= lb) break;
      improveDepth(d1, init, startCube, leaves, best);
    }
  }
  if (best.moves === null) {
    // Last resort: widen the fallback (should not happen for these cubes).
    nodesUsed = 0;
    aborted = false;
    for (let d1 = lb; d1 <= 12 && best.moves === null; d1++) {
      tryDepth(d1, init, startCube, 40, best);
    }
  }
  return best.moves ?? [];
}

function moveName(m: number): string {
  return FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];
}

// ---------------------------------------------------------------------------
// Main: read /input/<id>/cube.txt, write /output/<id>/solution.txt.
// ---------------------------------------------------------------------------
function main(): void {
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  buildCoordTables();
  buildPruningTables();
  const ids = readdirSync(I).sort();
  for (const id of ids) {
    const text = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
    const cube = fromFacelets(text);
    if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
    const moves = solveCube(cube);
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, 'solution.txt'), (moves.length ? moves.map(moveName).join(' ') : '') + '\n');
  }
}

main();
