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

const T = Core.cloneTuning();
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
  const s = new Core.GameSession(42, Core.cloneTuning());
  const mv = Core.findOneStepMoves(s.board)[0];
  s.P = 98; const r1 = s.applyStep(mv.r, mv.d);
  ok(r1.matched.length > 0 && !r1.gameOver, 'should survive');
  const s2 = new Core.GameSession(42, Core.cloneTuning());
  // find a non-matching move
  const hits = new Set(Core.findOneStepMoves(s2.board).map(m => m.r + ':' + m.d));
  let mv2 = null;
  for (let r = 0; r < 4 && !mv2; r++) for (const d of [1, -1]) if (!hits.has(r + ':' + d)) { mv2 = { r, d }; break; }
  s2.P = 97; const r2 = s2.applyStep(mv2.r, mv2.d);
  ok(r2.gameOver, 'should die');
});
test('score table (§2.8)', () => {
  const s = new Core.GameSession(1, Core.cloneTuning());
  const f = (W, chain) => { s.chain = chain; return Math.round(10 * 4 * W * W * s.comboMult()); };
  eq(f(1, 1), 40); eq(f(2, 1), 160); eq(f(1, 3), 80); eq(f(2, 4), 400);
});
test('chain window: match 3 steps after previous continues, 4 steps resets', () => {
  const t = Core.cloneTuning();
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
    const s = new Core.GameSession(1234, Core.cloneTuning()), rng = new Core.Rng(99);
    for (let i = 0; i < 300 && !s.gameOver; i++) s.applyStep(rng.int(4), rng.int(2) ? 1 : -1);
    return [s.hash(), s.score, s.P, s.step].join('|');
  };
  eq(run(), run());
});

const SEEDS = +process.argv[2] || 1000, MOVES = +process.argv[3] || 200;
test(`property: ${SEEDS} seeds x ${MOVES} random moves — no at-rest match, hints >= min after refill`, () => {
  const t = Core.cloneTuning(); t.zen = true;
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

console.log('Bot sim (report only): random swiper, 200 runs');
{
  const runs = 200, byTier = [0, 0, 0, 0, 0];
  let steps = 0, score = 0, maxTier = 0;
  for (let i = 0; i < runs; i++) {
    const s = new Core.GameSession(10000 + i, Core.cloneTuning()), rng = new Core.Rng(i);
    while (!s.gameOver && s.step < 5000) { s.applyStep(rng.int(4), rng.int(2) ? 1 : -1); byTier[s.tier.index]++; }
    steps += s.step; score += s.score; maxTier = Math.max(maxTier, s.tier.number);
  }
  console.log(`       avg steps ${(steps / runs).toFixed(1)}, avg score ${(score / runs).toFixed(0)}, max tier ${maxTier}`);
  console.log('       avg steps spent per tier: ' + byTier.map((n, i) => `T${i + 1}=${(n / runs).toFixed(1)}`).join(' '));
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
