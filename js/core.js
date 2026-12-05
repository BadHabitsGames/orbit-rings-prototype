/*
 * Orbit Rings — Core (pure logic, no DOM).
 * Mirrors GDD §2, §4, §5, §9.3: Board, RNG, matches, moves, spawner, scoring, pressure, session.
 * Works in the browser (window.ORCore) and in Node (module.exports) for tests.
 */
(function (root) {
  'use strict';

  // ---------------------------------------------------------------- tuning
  const DEFAULT_TUNING = {
    R: 4,                 // rings (index 0 = innermost)
    S: 8,                 // slots per ring (45° per step)
    relief: 30,           // pressure relief per matched wedge
    chainRelief: 5,       // extra relief per chain step above 1
    comboWindow: 3,       // steps
    comboStep: 0.5,       // comboMult = 1 + comboStep*(chain-1)
    comboMax: 4.0,
    warnP: 80,
    maxP: 100,
    maxAttempts: 32,      // refill attempts before rescue
    initialIterations: 200,
    fifthColour: true,    // violet at tier 4
    zen: false,           // prototype option: no game over
    tiers: [
      { minClears: 0,  cost: 4, minHints: 3, maxHints: 6, K: 4 },
      { minClears: 10, cost: 5, minHints: 2, maxHints: 4, K: 4 },
      { minClears: 25, cost: 6, minHints: 1, maxHints: 3, K: 4 },
      { minClears: 50, cost: 6, minHints: 1, maxHints: 2, K: 5 },
      { minClears: 90, cost: 7, minHints: 1, maxHints: 2, K: 5, costGrowEvery: 40, costCap: 9 },
    ],
  };

  function cloneTuning(t) { return JSON.parse(JSON.stringify(t || DEFAULT_TUNING)); }
  const mod = (a, n) => ((a % n) + n) % n;

  function tierParams(t, clears) {
    let i = 0;
    for (let k = 0; k < t.tiers.length; k++) if (clears >= t.tiers[k].minClears) i = k;
    const b = t.tiers[i];
    let cost = b.cost;
    if (b.costGrowEvery) cost = Math.min(b.costCap, b.cost + Math.floor((clears - b.minClears) / b.costGrowEvery));
    const K = t.fifthColour ? b.K : Math.min(b.K, 4);
    return { index: i, number: i + 1, cost, minHints: b.minHints, maxHints: b.maxHints, K };
  }

  // ---------------------------------------------------------------- RNG (xoshiro128**, seeded via splitmix32)
  const rotl = (x, k) => (x << k) | (x >>> (32 - k));
  class Rng {
    constructor(seed) {
      let s = seed >>> 0;
      const sm = () => {
        s = (s + 0x9E3779B9) >>> 0;
        let z = s;
        z = Math.imul(z ^ (z >>> 16), 0x85EBCA6B);
        z = Math.imul(z ^ (z >>> 13), 0xC2B2AE35);
        return (z ^ (z >>> 16)) >>> 0;
      };
      this.s = new Uint32Array([sm(), sm(), sm(), sm()]);
      if (!(this.s[0] | this.s[1] | this.s[2] | this.s[3])) this.s[0] = 1;
    }
    nextU32() {
      const s = this.s;
      const r = Math.imul(rotl(Math.imul(s[1], 5), 7), 9) >>> 0;
      const t = s[1] << 9;
      s[2] ^= s[0]; s[3] ^= s[1]; s[1] ^= s[2]; s[0] ^= s[3]; s[2] ^= t;
      s[3] = rotl(s[3], 11);
      return r;
    }
    float() { return this.nextU32() / 4294967296; }
    int(n) { return Math.floor(this.float() * n); }
    range(a, b) { return a + this.float() * (b - a); }
  }

  // ---------------------------------------------------------------- board
  class Board {
    constructor(R, S) {
      this.R = R; this.S = S;
      this.cells = new Uint8Array(R * S);
      this.offset = new Int32Array(R);
      this._tmp = new Uint8Array(S);
    }
    get(r, s) { return this.cells[r * this.S + s]; }
    set(r, s, v) { this.cells[r * this.S + s] = v; }
    /** d=+1 clockwise: new[s] = old[(s-1+S)%S] */
    rotate(r, d) {
      const S = this.S, base = r * S, tmp = this._tmp;
      for (let s = 0; s < S; s++) tmp[s] = this.cells[base + s];
      for (let s = 0; s < S; s++) this.cells[base + s] = tmp[mod(s - d, S)];
      this.offset[r] += d;
    }
    clone() {
      const b = new Board(this.R, this.S);
      b.cells.set(this.cells); b.offset.set(this.offset);
      return b;
    }
    hash() { // FNV-1a over cells
      let h = 0x811C9DC5;
      for (let i = 0; i < this.cells.length; i++) { h ^= this.cells[i]; h = Math.imul(h, 0x01000193); }
      return (h >>> 0).toString(16).padStart(8, '0');
    }
  }

  // ---------------------------------------------------------------- matches
  function wedgeMatches(b, w) {
    const c = b.get(0, w);
    if (!c) return false;
    for (let r = 1; r < b.R; r++) if (b.get(r, w) !== c) return false;
    return true;
  }
  function findMatches(b) {
    const out = [];
    for (let w = 0; w < b.S; w++) if (wedgeMatches(b, w)) out.push(w);
    return out;
  }
  function anyMatch(b) {
    for (let w = 0; w < b.S; w++) if (wedgeMatches(b, w)) return true;
    return false;
  }
  /** wedges where R-1 rings agree on a colour and one ring differs */
  function findNearMisses(b) {
    const out = [];
    for (let w = 0; w < b.S; w++) {
      for (let odd = 0; odd < b.R; odd++) {
        let c = 0, ok = true;
        for (let r = 0; r < b.R; r++) {
          if (r === odd) continue;
          const v = b.get(r, w);
          if (!v || (c && v !== c)) { ok = false; break; }
          c = v;
        }
        if (ok && b.get(odd, w) !== c) { out.push({ w, colour: c, odd }); break; }
      }
    }
    return out;
  }

  // ---------------------------------------------------------------- move analysis
  const DIRS = [1, -1];
  function hintCount(b) {
    let n = 0;
    for (let r = 0; r < b.R; r++) for (const d of DIRS) {
      b.rotate(r, d);
      if (anyMatch(b)) n++;
      b.rotate(r, -d);
    }
    return n;
  }
  function findOneStepMoves(b) {
    const out = [];
    for (let r = 0; r < b.R; r++) for (const d of DIRS) {
      b.rotate(r, d);
      const m = findMatches(b);
      b.rotate(r, -d);
      if (m.length) out.push({ r, d, wedges: m });
    }
    return out;
  }
  function findTwoStepMove(b) {
    for (let r1 = 0; r1 < b.R; r1++) for (const d1 of DIRS) {
      b.rotate(r1, d1);
      for (let r2 = 0; r2 < b.R; r2++) for (const d2 of DIRS) {
        if (r1 === r2 && d1 === -d2) continue;
        b.rotate(r2, d2);
        const m = findMatches(b);
        b.rotate(r2, -d2);
        if (m.length) { b.rotate(r1, -d1); return { first: { r: r1, d: d1 }, second: { r: r2, d: d2, wedges: m } }; }
      }
      b.rotate(r1, -d1);
    }
    return null;
  }

  // ---------------------------------------------------------------- spawner
  const randColour = (rng, K) => 1 + rng.int(K);
  const randColourExcept = (rng, K, c) => { let v = 1 + rng.int(K - 1); if (v >= c) v++; return v; };
  const hintDistance = (h, tp) => (h < tp.minHints ? tp.minHints - h : h > tp.maxHints ? h - tp.maxHints : 0);

  /** Guaranteed refill (GDD §5): rotating ring r by d completes wedge w. Picks the candidate closest to the hint range. */
  function constructRescue(b, w, rng, tp) {
    const S = b.S, R = b.R, K = tp.K;
    const cands = [];
    for (let r = 0; r < R; r++) for (const d of DIRS) cands.push({ r, d });
    for (let i = cands.length - 1; i > 0; i--) { const j = rng.int(i + 1); [cands[i], cands[j]] = [cands[j], cands[i]]; }
    let best = null, bestDist = Infinity;
    for (const { r, d } of cands) {
      const c = b.get(r, mod(w - d, S));
      if (!c) continue; // source is an empty (just-cleared) cell
      const cols = [];
      for (let q = 0; q < R; q++) cols.push(q === r ? randColourExcept(rng, K, c) : c);
      for (let q = 0; q < R; q++) b.set(q, w, cols[q]);
      const dist = hintDistance(hintCount(b), tp);
      if (dist < bestDist) { bestDist = dist; best = cols; }
      if (dist === 0) break;
    }
    if (!best) { // all neighbours empty (practically impossible): plain non-matching fill
      best = [];
      for (let q = 0; q < R; q++) best.push(randColour(rng, K));
      if (best.every(v => v === best[0])) best[0] = randColourExcept(rng, K, best[0]);
    }
    for (let q = 0; q < R; q++) b.set(q, w, best[q]);
    return best;
  }

  function fillWedge(b, w, rng, tp, t) {
    const R = b.R, cols = new Array(R);
    for (let a = 0; a < t.maxAttempts; a++) {
      for (let q = 0; q < R; q++) cols[q] = randColour(rng, tp.K);
      if (cols.every(v => v === cols[0])) continue;
      for (let q = 0; q < R; q++) b.set(q, w, cols[q]);
      const h = hintCount(b);
      if (h >= tp.minHints && h <= tp.maxHints) return { colours: cols.slice(), rescued: false };
    }
    return { colours: constructRescue(b, w, rng, tp), rescued: true };
  }

  function initialBoard(rng, tp, t) {
    const b = new Board(t.R, t.S);
    for (let it = 0; it < t.initialIterations; it++) {
      for (let i = 0; i < b.cells.length; i++) b.cells[i] = randColour(rng, tp.K);
      let guard = 0, m;
      while ((m = findMatches(b)).length && guard++ < 50) {
        for (const w of m) { const r = rng.int(b.R); b.set(r, w, randColourExcept(rng, tp.K, b.get(r, w))); }
      }
      const h = hintCount(b);
      if (!findMatches(b).length && h >= tp.minHints && h <= tp.maxHints) return b;
    }
    for (let w = 0; w < b.S && hintCount(b) < tp.minHints; w++) constructRescue(b, w, rng, tp);
    return b;
  }

  // ---------------------------------------------------------------- session
  class GameSession {
    constructor(seed, tuning) {
      this.t = tuning || cloneTuning();
      this.seed = seed >>> 0;
      this.spawnRng = new Rng(this.seed);
      this.clears = 0;
      this.score = 0;
      this.chain = 0;
      this.lastMatchStep = -1e9;
      this.step = 0;
      this.P = 0;
      this.gameOver = false;
      this.moves = [];
      this.tier = tierParams(this.t, 0);
      this.board = initialBoard(this.spawnRng, this.tier, this.t);
    }
    get R() { return this.board.R; }
    comboMult() { return Math.min(1 + this.t.comboStep * (Math.max(1, this.chain) - 1), this.t.comboMax); }
    chainWindowLeft() {
      if (this.chain < 1) return 0;
      return Math.max(0, this.t.comboWindow - (this.step - this.lastMatchStep));
    }
    hash() { return this.board.hash(); }

    applyStep(r, d) {
      if (this.gameOver) return null;
      const t = this.t, b = this.board;
      const tierBefore = this.tier;
      const pBefore = this.P;
      this.step++;
      this.moves.push([r, d]);
      b.rotate(r, d);

      const wedges = findMatches(b);
      const W = wedges.length;
      const matched = wedges.map(w => ({ w, colour: b.get(0, w) }));
      const nearMisses = W ? [] : findNearMisses(b);

      // pressure step 1: cost
      this.P += tierBefore.cost;

      let scoreDelta = 0, refills = [];
      if (W > 0) {
        this.chain = (this.step - this.lastMatchStep <= t.comboWindow) ? this.chain + 1 : 1;
        this.lastMatchStep = this.step;
        scoreDelta = Math.round(10 * b.R * W * W * this.comboMult());
        this.score += scoreDelta;
        // pressure step 2: relief (before the game-over check)
        this.P = Math.max(0, this.P - t.relief * W - t.chainRelief * (this.chain - 1));
        for (const w of wedges) for (let q = 0; q < b.R; q++) b.set(q, w, 0);
        this.clears += W;
        this.tier = tierParams(t, this.clears);
        refills = wedges.slice().sort((a, c) => a - c).map(w => {
          const f = fillWedge(b, w, this.spawnRng, this.tier, t);
          return { w, colours: f.colours, rescued: f.rescued };
        });
      } else if (this.step - this.lastMatchStep > t.comboWindow) {
        this.chain = 0;
      }

      // pressure step 3: check
      if (t.zen) this.P = Math.min(this.P, t.maxP - 1);
      if (this.P >= t.maxP) { this.P = t.maxP; this.gameOver = true; }

      return {
        step: this.step,
        ring: r, dir: d,
        offsets: Array.from(b.offset),
        matched, nearMisses, refills,
        scoreDelta, score: this.score,
        chain: this.chain, comboMult: this.comboMult(), chainLeft: this.chainWindowLeft(),
        pBefore, pAfter: this.P,
        tier: this.tier, tierChanged: this.tier.index !== tierBefore.index,
        clears: this.clears,
        gameOver: this.gameOver,
      };
    }

    forceGameOver() { this.P = this.t.maxP; this.gameOver = true; }
  }

  // ---------------------------------------------------------------- replay encoding: "0+3-2+"
  function encodeMoves(moves) { return moves.map(([r, d]) => r + (d > 0 ? '+' : '-')).join(''); }
  function decodeMoves(str) {
    const out = [], re = /(\d)([+-])/g;
    let m;
    while ((m = re.exec(str || ''))) out.push([+m[1], m[2] === '+' ? 1 : -1]);
    return out;
  }

  const Core = {
    DEFAULT_TUNING, cloneTuning, tierParams, mod,
    Rng, Board,
    wedgeMatches, findMatches, findNearMisses,
    hintCount, findOneStepMoves, findTwoStepMove,
    fillWedge, constructRescue, initialBoard,
    GameSession, encodeMoves, decodeMoves,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = Core;
  else root.ORCore = Core;
})(typeof window !== 'undefined' ? window : globalThis);
