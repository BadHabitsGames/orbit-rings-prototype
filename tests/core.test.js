// Run: node tests/core.test.js [seeds=1000] [moves=200]
// Covers GDD §9.5 (Core + SwipeResolver) plus a random-swipe bot report.
'use strict';
const Core = require('../js/core.js');
const Swipe = require('../js/swipe.js');

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('  ok   ' + name); }
  catch (e) { failed++; console.log('  FAIL ' + name + '\n       ' + e.message); }
}
function eq(a, b, msg) { if (a !== b) throw new Error((msg || '') + ` expected ${b}, got ${a}`); }
function ok(c, msg) { if (!c) throw new Error(msg || 'assertion failed'); }

// GDD invariants are checked with the branch's loss mechanics switched off ("classic")
const classic = () => { const t = Core.cloneTuning(); t.clogs.enabled = false; t.tide.enabled = false; t.economy.enabled = false; return t; };
const T = classic();
const boardFrom = rows => { // rows[r] = array of S colours
  const b = new Core.Board(rows.length, rows[0].length);
  rows.forEach((row, r) => row.forEach((v, s) => b.set(r, s, v)));
  return b;
};

console.log('Board');
test('rotate +1 then -1 is identity; 8 x +1 is identity; offset tracked', () => {
  const rng = new Core.Rng(7), b = new Core.Board(4, 8);
  for (let i = 0; i < 32; i++) b.cells[i] = 1 + rng.int(4);
  const h = b.hash();
  b.rotate(2, 1); b.rotate(2, -1); eq(b.hash(), h); eq(b.offset[2], 0);
  for (let i = 0; i < 8; i++) b.rotate(1, 1);
  eq(b.hash(), h); eq(b.offset[1], 8);
});
test('rotate +1 is clockwise: new[s] = old[s-1]', () => {
  const b = boardFrom([[1, 2, 3, 4, 1, 2, 3, 4]]);
  b.rotate(0, 1);
  eq(b.get(0, 1), 1); eq(b.get(0, 0), 4);
});

console.log('Matches');
test('none / single / multiple / all-8 / near-miss', () => {
  let b = boardFrom([[1, 2, 3, 4, 1, 2, 3, 4], [2, 3, 4, 1, 2, 3, 4, 1], [1, 1, 1, 1, 1, 1, 1, 1], [1, 1, 1, 1, 1, 1, 1, 1]]);
  eq(Core.findMatches(b).length, 0);
  b.set(1, 0, 1); eq(Core.findMatches(b).join(), '0');
  b.set(1, 4, 1); eq(Core.findMatches(b).join(), '0,4');
  const all = boardFrom([[3, 3, 3, 3, 3, 3, 3, 3], [3, 3, 3, 3, 3, 3, 3, 3], [3, 3, 3, 3, 3, 3, 3, 3], [3, 3, 3, 3, 3, 3, 3, 3]]);
  eq(Core.findMatches(all).length, 8);
  b = boardFrom([[1, 2, 2, 2, 2, 2, 2, 2], [1, 3, 3, 3, 3, 3, 3, 3], [1, 4, 4, 4, 4, 4, 4, 4], [2, 1, 1, 1, 1, 1, 1, 1]]);
  const nm = Core.findNearMisses(b);
  eq(nm.length, 1); eq(nm[0].w, 0); eq(nm[0].odd, 3); eq(nm[0].colour, 1);
});

console.log('Spawner');
test('ConstructRescue yields an exact one-step match and no instant match', () => {
  for (let seed = 1; seed <= 500; seed++) {
    const rng = new Core.Rng(seed), tp = Core.tierParams(T, 0);
    const b = Core.initialBoard(rng, tp, T);
    const w = rng.int(8);
    for (let q = 0; q < 4; q++) b.set(q, w, 0);
    Core.constructRescue(b, w, rng, tp);
    ok(!Core.wedgeMatches(b, w), 'instant match at seed ' + seed);
    ok(Core.hintCount(b) >= 1, 'no hint at seed ' + seed);
  }
});

console.log('Session');
test('pressure order: matching step at P=98 survives; non-matching at P=97 (cost 4) dies', () => {
  const s = new Core.GameSession(42, classic());
  const mv = Core.findOneStepMoves(s.board)[0];
  s.P = 98; const r1 = s.applyStep(mv.r, mv.d);
  ok(r1.matched.length > 0 && !r1.gameOver, 'should survive');
  const s2 = new Core.GameSession(42, classic());
  // find a non-matching move
  const hits = new Set(Core.findOneStepMoves(s2.board).map(m => m.r + ':' + m.d));
  let mv2 = null;
  for (let r = 0; r < 4 && !mv2; r++) for (const d of [1, -1]) if (!hits.has(r + ':' + d)) { mv2 = { r, d }; break; }
  s2.P = 97; const r2 = s2.applyStep(mv2.r, mv2.d);
  ok(r2.gameOver, 'should die');
});
test('score table (§2.8)', () => {
  const s = new Core.GameSession(1, classic());
  const f = (W, chain) => { s.chain = chain; return Math.round(10 * 4 * W * W * s.comboMult()); };
  eq(f(1, 1), 40); eq(f(2, 1), 160); eq(f(1, 3), 80); eq(f(2, 4), 400);
});
test('chain window: match 3 steps after previous continues, 4 steps resets', () => {
  const t = classic();
  for (const [gap, expect] of [[3, 2], [4, 1]]) {
    const s = new Core.GameSession(5, t);
    s.chain = 1; s.lastMatchStep = 10; s.step = 10 + gap - 1;
    const mv = Core.findOneStepMoves(s.board)[0];
    const r = s.applyStep(mv.r, mv.d);
    eq(r.chain, expect, 'gap ' + gap);
  }
});
test('determinism: same seed + moves => same hash, score, P', () => {
  const run = () => {
    const s = new Core.GameSession(1234, classic()), rng = new Core.Rng(99);
    for (let i = 0; i < 300 && !s.gameOver; i++) s.applyStep(rng.int(4), rng.int(2) ? 1 : -1);
    return [s.hash(), s.score, s.P, s.step].join('|');
  };
  eq(run(), run());
});

const SEEDS = +process.argv[2] || 1000, MOVES = +process.argv[3] || 200;
test(`property: ${SEEDS} seeds x ${MOVES} random moves — no at-rest match, hints >= min after refill`, () => {
  const t = classic(); t.zen = true;
  const t0 = Date.now();
  let refills = 0, rescues = 0, belowMin = 0;
  for (let seed = 1; seed <= SEEDS; seed++) {
    const s = new Core.GameSession(seed, t), rng = new Core.Rng(seed * 7 + 1);
    ok(!Core.findMatches(s.board).length, 'initial match seed ' + seed);
    ok(Core.hintCount(s.board) >= 1, 'initial hints seed ' + seed);
    for (let i = 0; i < MOVES; i++) {
      const res = s.applyStep(rng.int(4), rng.int(2) ? 1 : -1);
      ok(!Core.findMatches(s.board).length, `at-rest match seed ${seed} step ${i}`);
      if (res.refills.length) {
        refills++; rescues += res.refills.filter(f => f.rescued).length;
        const h = Core.hintCount(s.board);
        ok(h >= 1, `no hint after refill seed ${seed} step ${i}`);
        if (h < res.tier.minHints) belowMin++;
      }
    }
  }
  console.log(`       ${refills} refill steps, ${rescues} rescues, ${belowMin} below tier minHints (rescue accepted), ${Date.now() - t0} ms`);
});

console.log('SwipeResolver');
const layout = { cx: 0, cy: 0, coreR: 40, bands: [0, 1, 2, 3].map(r => ({ inner: 50 + r * 30, outer: 80 + r * 30 })) };
test('ring picking: core / bands / band-edge / outer tolerance / far', () => {
  eq(Swipe.pickRing(0, -20, layout), -1);
  eq(Swipe.pickRing(0, -65, layout), 0);
  eq(Swipe.pickRing(0, -155, layout), 3);
  eq(Swipe.pickRing(0, -81, layout), 1, 'boundary goes to nearest band centre');
  eq(Swipe.pickRing(0, -170, layout), 3);
  eq(Swipe.pickRing(0, -225, layout), 3, 'within outer x1.35');
  eq(Swipe.pickRing(0, -240, layout), -1);
});
test('direction sign at 12/3/6/9 o\'clock', () => {
  const g = new Swipe.GestureTracker();
  const cases = [[0, -95, 30, 0, 1], [95, 0, 0, 30, 1], [0, 95, 30, 0, -1], [-95, 0, 0, 30, -1]];
  for (const [x, y, dx, dy, exp] of cases) {
    g.begin(x, y, 0, layout, 20);
    const r = g.move(x + dx, y + dy);
    eq(r.steps.join(), String(exp), `at ${x},${y}`);
  }
});
test('dead zone (>45° radial) and ratchet max 3 steps', () => {
  const g = new Swipe.GestureTracker();
  g.begin(0, -95, 0, layout, 20);
  eq(g.move(10, -125).steps.length, 0, 'radial drag ignored');
  g.begin(0, -95, 0, layout, 20);
  let n = 0;
  for (let x = 5; x <= 200; x += 5) n += g.move(x, -95).steps.length;
  eq(n, 3);
});
test('flick: short quick gesture fires 1 step; slow one does not', () => {
  const g = new Swipe.GestureTracker();
  g.begin(0, -95, 0, layout, 20); g.move(9, -95); eq(g.end(9, -95, 100).steps.join(), '1');
  g.begin(0, -95, 0, layout, 20); g.move(9, -95); eq(g.end(9, -95, 400).steps.length, 0);
});
test('swipe ratchet: reversing direction is not blocked by the 3-step cap', () => {
  const g = new Swipe.GestureTracker();
  const arc = deg => [Math.sin(deg * Math.PI / 180) * 95, -Math.cos(deg * Math.PI / 180) * 95];
  g.begin(...arc(0), 0, layout, 20);
  let cw = 0, ccw = 0;
  for (let a = 2; a <= 90; a += 2) cw += g.move(...arc(a)).steps.length;      // follows the ring, hits the cap
  for (let a = 88; a >= 50; a -= 2) ccw += g.move(...arc(a)).steps.length;    // reverse
  eq(cw, 3); ok(ccw >= 2, 'reverse steps after cap: ' + ccw);
});

// dial: finger circling at radius 150 (outer ring tolerance zone), angle in degrees clockwise from 12
const at = deg => [Math.sin(deg * Math.PI / 180) * 150, -Math.cos(deg * Math.PI / 180) * 150];
function dialSweep(d, from, to, stepDeg) {
  const out = []; const s = Math.sign(to - from) * (stepDeg || 5);
  for (let a = from + s; s > 0 ? a <= to : a >= to; a += s) out.push(...d.move(...at(a)).steps);
  return out;
}
test('dial: full turn = 8 notches clockwise, unlimited, residual follows the finger', () => {
  const d = new Swipe.DialTracker();
  eq(d.begin(...at(0), 0, layout), 3);
  const steps = dialSweep(d, 0, 360);
  eq(steps.length, 8); ok(steps.every(s => s === 1));
  eq(Math.round(d.residual()), 0);
  eq(dialSweep(d, 360, 1080).length, 16, 'keeps going: two more full turns');
});
test('dial: notch commits at the half-way point; reversing works mid-gesture', () => {
  const d = new Swipe.DialTracker();
  d.begin(...at(0), 0, layout);
  eq(dialSweep(d, 0, 20, 1).length, 0, 'under 22.5° nothing commits');
  eq(dialSweep(d, 20, 25, 1).join(), '1', 'past 22.5° one notch');
  eq(Math.round(d.residual()), -20, 'ring leans back toward the finger');
  eq(dialSweep(d, 25, -70, 5).join(), '-1,-1,-1', 'reverse: 25° → -70° crosses 3 half-way points');
});
test('dial: centre dead zone ignored; quick small flick fires one notch; dropped notch re-fires', () => {
  const d = new Swipe.DialTracker();
  d.begin(...at(0), 0, layout);
  eq(d.move(1, 1).steps.length, 0, 'near centre ignored');
  d.move(...at(10));
  eq(d.end(...at(10), 100).steps.join(), '1', 'flick');
  d.begin(...at(0), 0, layout);
  const s = dialSweep(d, 0, 30, 1); eq(s.join(), '1');
  d.unfire(1);
  eq(d.move(...at(31)).steps.join(), '1', 're-fires after a drop');
});

console.log('Loss mechanics (branch experiment/jelly-loss)');
test('start clogs: placed at run start, never match, dissolve next to a cleared wedge', () => {
  const t = Core.cloneTuning(); t.tide.enabled = false;
  const s = new Core.GameSession(3, t);
  ok(s.board.countClogs() >= 1 && s.board.countClogs() <= t.clogs.count, 'clog count ' + s.board.countClogs());
  const b = new Core.Board(4, 8);
  for (let r = 0; r < 4; r++) for (let w = 0; w < 8; w++) b.set(r, w, 1 + ((r + w) % 4));
  for (let r = 0; r < 4; r++) b.set(r, 2, Core.CLOG);
  eq(Core.findMatches(b).length, 0, 'all-clog wedge must not match');
  s.board = b; s.dissolveClogs([1]);
  eq(b.countClogs(), 0, 'clogs next to cleared wedge 1 dissolve');
  ok(!Core.wedgeMatches(b, 2), 'dissolve cannot auto-match');
});
test('rising tide: columns shift outward, rim ejects, no instant match, pressure added', () => {
  const t = classic(); t.tide.enabled = true; t.tide.everyByTier = [1, 1, 1, 1, 1];
  for (let seed = 1; seed <= 50; seed++) {
    const s = new Core.GameSession(seed, t);
    const hits = new Set(Core.findOneStepMoves(s.board).map(m => m.r + ':' + m.d));
    let mv = null;
    for (let r = 0; r < 4 && !mv; r++) for (const d of [1, -1]) if (!hits.has(r + ':' + d)) { mv = [r, d]; break; }
    const b2 = s.board.clone(); b2.rotate(mv[0], mv[1]);
    const res = s.applyStep(mv[0], mv[1]);
    ok(res.push, 'push every move');
    eq(Core.findMatches(s.board).length, 0, 'no at-rest match after push');
    eq(res.pAfter, Math.min(100, res.cost + res.push.pressure), 'pressure = cost + ejected jellies');
    if (res.push.rescued) continue;
    for (let w = 0; w < 8; w++) {
      eq(res.push.ejected[w], b2.get(3, w), 'ejected rim w' + w);
      for (let r = 1; r < 4; r++) eq(s.board.get(r, w), b2.get(r - 1, w), `shift r${r} w${w}`);
    }
  }
});
test('economy: cost ramps with moves, relief falls with tier, tier 3 drops the 1-step guarantee', () => {
  const t = Core.cloneTuning();
  ok(Core.tierParams(t, 0, 300).cost > Core.tierParams(t, 0, 0).cost, 'cost ramps');
  ok(Core.tierParams(t, 95, 0).relief < Core.tierParams(t, 0, 0).relief, 'relief drops');
  eq(Core.tierParams(t, 30, 0).minHints, 0);
});
{
  const N = Math.max(200, Math.round(SEEDS / 5));
  test(`property (all mechanics on): ${N} seeds x ${MOVES} moves — no at-rest match, a match always reachable within 2 moves`, () => {
    const t = Core.cloneTuning(); t.zen = true;
    for (let seed = 1; seed <= N; seed++) {
      const s = new Core.GameSession(seed, t), rng = new Core.Rng(seed * 13 + 5);
      ok(Core.reachable(s.board), 'initial reachable seed ' + seed);
      for (let i = 0; i < MOVES; i++) {
        const res = s.applyStep(rng.int(4), rng.int(2) ? 1 : -1);
        ok(!Core.findMatches(s.board).length, `at-rest match seed ${seed} step ${i}`);
        if (res.refills.length || res.push) ok(Core.reachable(s.board), `unreachable after refill/push seed ${seed} step ${i}`);
      }
    }
  });
}

console.log('Bot sim (report only), 100 runs each, capped at 3000 steps');
for (const [name, t] of [['classic (GDD)', classic()], ['all mechanics', Core.cloneTuning()]]) {
  for (const kind of ['random', 'greedy']) {
    const r = Core.simulate(kind, t, 100, 10000, 3000);
    console.log(`       ${name.padEnd(14)} ${kind.padEnd(6)} median ${r.medianSteps} steps, survived ${r.survived}/${r.runs}, max tier ${r.maxTier}`);
  }
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
