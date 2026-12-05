/*
 * Orbit Rings — Core (pure logic, no DOM).
 * Mirrors GDD §2, §4, §5, §9.3: Board, RNG, matches, moves, spawner, scoring, pressure, session.
 * Branch experiment/jelly-loss adds three switchable loss mechanics:
 *   - start clogs:        N clog cells at run start; never match; dissolve when an adjacent wedge clears
 *   - rising tide:        every few moves the core pushes a new jelly into every wedge, the rim ejects one (+pressure)
 *   - escalating economy: cost ramps with moves, relief drops per tier, from tier 3 refills don't guarantee a 1-step match
 * Works in the browser (window.ORCore) and in Node (module.exports) for tests.
 */
(function (root) {
  'use strict';

  const CLOG = 7; // special cell value: never matches

  // ---------------------------------------------------------------- tuning
  const DEFAULT_TUNING = {
    R: 4,                 // rings (index 0 = innermost)
    S: 8,                 // slots per ring (45° per step)
    relief: 30,           // pressure relief per matched wedge (economy overrides per tier)
    chainRelief: 5,       // extra relief per chain step above 1
    chainReliefCap: 3,    // max chain steps that add relief (uncapped = a good player never loses)
    comboWindow: 3,       // steps
    comboStep: 0.5,       // comboMult = 1 + comboStep*(chain-1)
    comboMax: 4.0,
    warnP: 80,
    maxP: 100,
    maxAttempts: 32,      // refill attempts before rescue
    initialIterations: 200,
    fifthColour: true,    // violet at tier 4
    zen: false,           // no game over
    tiers: [
      { minClears: 0,  cost: 4, minHints: 3, maxHints: 6, K: 4 },
      { minClears: 10, cost: 5, minHints: 2, maxHints: 4, K: 4 },
      { minClears: 25, cost: 6, minHints: 1, maxHints: 3, K: 4 },
      { minClears: 50, cost: 6, minHints: 1, maxHints: 2, K: 5 },
      { minClears: 90, cost: 7, minHints: 1, maxHints: 2, K: 5, costGrowEvery: 40, costCap: 9 },
    ],
    clogs: { enabled: true, count: 5 },
    tide: { enabled: true, everyByTier: [14, 10, 8, 6, 5], pressurePerJelly: 1.5 },
    economy: {
      enabled: true,
      costRampEvery: 30,                    // +1 move cost every N moves made
      costCap: 16,
      reliefByTier: [30, 26, 22, 19, 16],
      minHintsByTier: [3, 2, 0, 0, 0],      // 0 = no 1-step guarantee (a 2-step setup always exists)
    },
    feel: {
      rotateMs: 190,      // ring turn duration
      overshoot: 0.9,     // OutBack strength
      stepFrac: 0.09,     // swipe distance per notch, fraction of screen width
      maxLeanDeg: 14,     // rubber-band lean toward the finger
      leanFollow: 14,     // lean smoothing (higher = stiffer)
      leanBackMs: 240,
      maxSteps: 3,        // notches per gesture (multi-step drag)
    },
  };

  function cloneTuning(t) {
    const base = JSON.parse(JSON.stringify(DEFAULT_TUNING));
    if (!t) return base;
    const src = JSON.parse(JSON.stringify(t));
    // shallow-merge nested sections so old saved tunings pick up new keys
    for (const k of Object.keys(src)) {
      if (src[k] && typeof src[k] === 'object' && !Array.isArray(src[k]) && base[k] && typeof base[k] === 'object' && !Array.isArray(base[k])) base[k] = Object.assign(base[k], src[k]);
      else base[k] = src[k];
    }
    return base;
  }
  const mod = (a, n) => ((a % n) + n) % n;

  function tierParams(t, clears, step) {
    step = step || 0;
    let i = 0;
    for (let k = 0; k < t.tiers.length; k++) if (clears >= t.tiers[k].minClears) i = k;
    const b = t.tiers[i];
    let cost = b.cost;
    if (b.costGrowEvery) cost = Math.min(b.costCap, b.cost + Math.floor((clears - b.minClears) / b.costGrowEvery));
    const K = t.fifthColour ? b.K : Math.min(b.K, 4);
    let relief = t.relief, minHints = b.minHints;
    const eco = t.economy;
    if (eco && eco.enabled) {
      cost = Math.min(eco.costCap, cost + Math.floor(step / eco.costRampEvery));
      relief = eco.reliefByTier[Math.min(i, eco.reliefByTier.length - 1)];
      minHints = eco.minHintsByTier[Math.min(i, eco.minHintsByTier.length - 1)];
    }
    return { index: i, number: i + 1, cost, relief, minHints, maxHints: b.maxHints, K };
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
    countClogs() { let n = 0; for (let i = 0; i < this.cells.length; i++) if (this.cells[i] === CLOG) n++; return n; }
    hash() { // FNV-1a over cells
      let h = 0x811C9DC5;
      for (let i = 0; i < this.cells.length; i++) { h ^= this.cells[i]; h = Math.imul(h, 0x01000193); }
      return (h >>> 0).toString(16).padStart(8, '0');
    }
  }

  // ---------------------------------------------------------------- matches
  function wedgeMatches(b, w) {
    const c = b.get(0, w);
    if (!c || c === CLOG) return false;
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
  /** wedges where R-1 rings agree on a colour and one ring differs (possibly a clog) */
  function findNearMisses(b) {
    const out = [];
    for (let w = 0; w < b.S; w++) {
      for (let odd = 0; odd < b.R; odd++) {
        let c = 0, ok = true;
        for (let r = 0; r < b.R; r++) {
          if (r === odd) continue;
          const v = b.get(r, w);
          if (!v || v === CLOG || (c && v !== c)) { ok = false; break; }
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
  /** a match is reachable within 2 moves */
  const reachable = b => hintCount(b) > 0 || !!findTwoStepMove(b);

  // ---------------------------------------------------------------- spawner
  const randColour = (rng, K) => 1 + rng.int(K);
  const randColourExcept = (rng, K, c) => { if (c < 1 || c > K) return randColour(rng, K); let v = 1 + rng.int(K - 1); if (v >= c) v++; return v; };
  const hintDistance = (h, tp) => (h < Math.max(1, tp.minHints) ? Math.max(1, tp.minHints) - h : h > tp.maxHints ? h - tp.maxHints : 0);

  /** Guaranteed refill (GDD §5): rotating ring r by d completes wedge w. Picks the candidate closest to the hint range. */
  function constructRescue(b, w, rng, tp) {
    const S = b.S, R = b.R, K = tp.K;
    const cands = [];
    for (let r = 0; r < R; r++) for (const d of DIRS) cands.push({ r, d });
    for (let i = cands.length - 1; i > 0; i--) { const j = rng.int(i + 1); [cands[i], cands[j]] = [cands[j], cands[i]]; }
    let best = null, bestDist = Infinity;
    for (const { r, d } of cands) {
      const c = b.get(r, mod(w - d, S));
      if (!c || c === CLOG) continue; // empty or clog source
      const cols = [];
      for (let q = 0; q < R; q++) cols.push(q === r ? randColourExcept(rng, K, c) : c);
      for (let q = 0; q < R; q++) b.set(q, w, cols[q]);
      const dist = hintDistance(hintCount(b), tp);
      if (dist < bestDist) { bestDist = dist; best = cols; }
      if (dist === 0) break;
    }
    if (!best) {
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
      if (h >= tp.minHints && h <= tp.maxHints && (h > 0 || tp.minHints > 0 || findTwoStepMove(b))) return { colours: cols.slice(), rescued: false };
    }
    return { colours: constructRescue(b, w, rng, tp), rescued: true };
  }

  function placeClogs(b, rng, n) {
    // at most one clog per wedge, never on the same ring twice in a row of wedges for readability
    const wedges = [];
    for (let w = 0; w < b.S; w++) wedges.push(w);
    for (let i = wedges.length - 1; i > 0; i--) { const j = rng.int(i + 1); [wedges[i], wedges[j]] = [wedges[j], wedges[i]]; }
    for (let i = 0; i < Math.min(n, b.S); i++) b.set(rng.int(b.R), wedges[i], CLOG);
  }

  function initialBoard(rng, tp, t) {
    const b = new Board(t.R, t.S);
    const clogN = t.clogs && t.clogs.enabled ? t.clogs.count : 0;
    const minH = Math.max(1, tp.minHints);
    for (let it = 0; it < t.initialIterations; it++) {
      for (let i = 0; i < b.cells.length; i++) b.cells[i] = randColour(rng, tp.K);
      if (clogN) placeClogs(b, rng, clogN);
      let guard = 0, m;
      while ((m = findMatches(b)).length && guard++ < 50) {
        for (const w of m) { const r = rng.int(b.R); b.set(r, w, randColourExcept(rng, tp.K, b.get(r, w))); }
      }
      const h = hintCount(b);
      if (!findMatches(b).length && h >= minH && h <= tp.maxHints) return b;
    }
    for (let w = 0; w < b.S && hintCount(b) < minH; w++) constructRescue(b, w, rng, tp);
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
      this.pushes = 0;
      this.tier = tierParams(this.t, 0, 0);
      this.board = initialBoard(this.spawnRng, this.tier, this.t);
      this.tideLeft = this.tideEvery();
    }
    get R() { return this.board.R; }
    tideOn() { return !!(this.t.tide && this.t.tide.enabled); }
    tideEvery() { const e = this.t.tide.everyByTier; return e[Math.min(this.tier.index, e.length - 1)]; }
    comboMult() { return Math.min(1 + this.t.comboStep * (Math.max(1, this.chain) - 1), this.t.comboMax); }
    chainWindowLeft() {
      if (this.chain < 1) return 0;
      return Math.max(0, this.t.comboWindow - (this.step - this.lastMatchStep));
    }
    hash() { return this.board.hash(); }

    /** clogs on wedges adjacent to cleared wedges dissolve into a colour that can't auto-match */
    dissolveClogs(wedges) {
      const b = this.board, S = b.S, out = [];
      const cleared = new Set(wedges);
      const targets = new Set();
      for (const w of wedges) for (const d of DIRS) { const w2 = mod(w + d, S); if (!cleared.has(w2)) targets.add(w2); }
      for (const w of targets) {
        for (let r = 0; r < b.R; r++) {
          if (b.get(r, w) !== CLOG) continue;
          let c = randColour(this.spawnRng, this.tier.K);
          b.set(r, w, c);
          if (wedgeMatches(b, w)) { c = randColourExcept(this.spawnRng, this.tier.K, c); b.set(r, w, c); }
          out.push({ r, s: w, colour: c });
        }
      }
      return out;
    }

    /** rising tide: every wedge shifts outward one ring; the rim ejects; the core spawns a new inner jelly */
    tidePush() {
      const b = this.board, R = b.R, S = b.S, rng = this.spawnRng, K = this.tier.K;
      const ejected = [], inner = [];
      for (let w = 0; w < S; w++) {
        ejected.push(b.get(R - 1, w));
        for (let r = R - 1; r >= 1; r--) b.set(r, w, b.get(r - 1, w));
        let c = randColour(rng, K);
        b.set(0, w, c);
        if (wedgeMatches(b, w)) { c = randColourExcept(rng, K, c); b.set(0, w, c); }
        inner.push(c);
      }
      let rescued = null;
      if (!reachable(b)) { // keep the board honest: something must be reachable
        const w = rng.int(S);
        const cols = constructRescue(b, w, rng, Object.assign({}, this.tier, { minHints: 1 }));
        rescued = { w, colours: cols };
      }
      const jellies = ejected.filter(c => c && c !== CLOG).length;
      const pressure = jellies * this.t.tide.pressurePerJelly;
      this.pushes++;
      return { ejected, inner, rescued, pressure };
    }

    applyStep(r, d) {
      if (this.gameOver) return null;
      const t = this.t, b = this.board;
      const tierBefore = this.tier;
      const pBefore = this.P;
      this.step++;
      this.moves.push([r, d]);
      const tpNow = tierParams(t, this.clears, this.step);
      b.rotate(r, d);

      const wedges = findMatches(b);
      const W = wedges.length;
      const matched = wedges.map(w => ({ w, colour: b.get(0, w) }));
      const nearMisses = W ? [] : findNearMisses(b);

      // pressure step 1: cost
      this.P += tpNow.cost;

      let scoreDelta = 0, refills = [], dissolved = [];
      if (W > 0) {
        this.chain = (this.step - this.lastMatchStep <= t.comboWindow) ? this.chain + 1 : 1;
        this.lastMatchStep = this.step;
        scoreDelta = Math.round(10 * b.R * W * W * this.comboMult());
        this.score += scoreDelta;
        // pressure step 2: relief
        this.P = Math.max(0, this.P - tpNow.relief * W - t.chainRelief * Math.min(this.chain - 1, t.chainReliefCap ?? Infinity));
        for (const w of wedges) for (let q = 0; q < b.R; q++) b.set(q, w, 0);
        this.clears += W;
        this.tier = tierParams(t, this.clears, this.step);
        dissolved = this.dissolveClogs(wedges);
        refills = wedges.slice().sort((a, c) => a - c).map(w => {
          const f = fillWedge(b, w, this.spawnRng, this.tier, t);
          return { w, colours: f.colours, rescued: f.rescued };
        });
      } else {
        this.tier = tierParams(t, this.clears, this.step);
        if (this.step - this.lastMatchStep > t.comboWindow) this.chain = 0;
      }

      // rising tide
      let push = null;
      if (this.tideOn()) {
        this.tideLeft--;
        if (this.tideLeft <= 0) {
          push = this.tidePush();
          this.P += push.pressure;
          this.tideLeft = this.tideEvery();
        }
      }

      // pressure step 3: check
      if (t.zen) this.P = Math.min(this.P, t.maxP - 1);
      if (this.P >= t.maxP) { this.P = t.maxP; this.gameOver = true; }

      return {
        step: this.step,
        ring: r, dir: d,
        offsets: Array.from(b.offset),
        matched, nearMisses, refills, dissolved, push,
        tideLeft: this.tideOn() ? this.tideLeft : 0, tideEvery: this.tideOn() ? this.tideEvery() : 0,
        scoreDelta, score: this.score,
        chain: this.chain, comboMult: this.comboMult(), chainLeft: this.chainWindowLeft(),
        pBefore, pAfter: this.P, cost: tpNow.cost,
        tier: this.tier, tierChanged: this.tier.index !== tierBefore.index,
        clears: this.clears,
        gameOver: this.gameOver,
      };
    }

    forceGameOver() { this.P = this.t.maxP; this.gameOver = true; }
  }

  // ---------------------------------------------------------------- bots (tuning reports)
  /** 'random' swipes blindly; 'greedy' takes any visible match, else sets one up in 2 moves, else random */
  function botMove(kind, session, rng) {
    const b = session.board;
    if (kind === 'greedy') {
      const one = findOneStepMoves(b);
      if (one.length) { one.sort((a, c) => c.wedges.length - a.wedges.length); return [one[0].r, one[0].d]; }
      const two = findTwoStepMove(b);
      if (two) return [two.first.r, two.first.d];
    }
    return [rng.int(b.R), rng.int(2) ? 1 : -1];
  }
  function simulate(kind, tuning, runs, seedBase, maxSteps) {
    const t = cloneTuning(tuning); t.zen = false;
    let steps = 0, score = 0, maxTier = 0, survived = 0;
    const tiers = new Array(t.tiers.length).fill(0), lens = [];
    for (let i = 0; i < runs; i++) {
      const s = new GameSession((seedBase || 5000) + i, t), rng = new Rng(i + 1);
      while (!s.gameOver && s.step < (maxSteps || 3000)) { const [r, d] = botMove(kind, s, rng); s.applyStep(r, d); tiers[s.tier.index]++; }
      if (!s.gameOver) survived++;
      steps += s.step; score += s.score; maxTier = Math.max(maxTier, s.tier.number); lens.push(s.step);
    }
    lens.sort((a, c) => a - c);
    return { runs, avgSteps: steps / runs, medianSteps: lens[runs >> 1], avgScore: score / runs, maxTier, survived, stepsPerTier: tiers.map(n => n / runs) };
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
    CLOG, DEFAULT_TUNING, cloneTuning, tierParams, mod,
    Rng, Board,
    wedgeMatches, findMatches, findNearMisses,
    hintCount, findOneStepMoves, findTwoStepMove, reachable,
    fillWedge, constructRescue, initialBoard,
    GameSession, botMove, simulate, encodeMoves, decodeMoves,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = Core;
  else root.ORCore = Core;
})(typeof window !== 'undefined' ? window : globalThis);
