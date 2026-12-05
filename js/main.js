/*
 * Orbit Rings — GameController + UI (GDD §8, §9.4).
 * State machine: attract -> playing <-> paused -> gameover.
 * Touch -> GestureTracker -> requestStep -> [lock window? buffer] -> GameSession.applyStep -> StepResult -> view / audio / haptics / HUD
 */
(function () {
  'use strict';
  const Core = window.ORCore, Swipe = window.ORSwipe, View = window.ORView;
  const Haptics = window.ORHaptics, Save = window.ORSave;
  const $ = id => document.getElementById(id);

  // ------------------------------------------------ setup
  const data = Save.load();
  const S = data.settings;
  let tuning = Core.cloneTuning(data.tuning || Core.DEFAULT_TUNING);
  const syncTuning = () => {
    tuning.zen = S.zen; tuning.fifthColour = S.fifthColour;
    tuning.clogs.enabled = S.clogs; tuning.tide.enabled = S.tide; tuning.economy.enabled = S.economy;
  };
  syncTuning();

  const canvas = $('game');
  const view = new View.BoardView(canvas);
  const sfx = new window.ORSfx();
  const fxRng = new Core.Rng(0xF00D);
  const gesture = new Swipe.GestureTracker({});
  const dial = new Swipe.DialTracker({});
  const applyFeel = () => {
    gesture.opts.maxSteps = S.multiStep ? tuning.feel.maxSteps : 1;
    gesture.opts.maxLeanDeg = tuning.feel.maxLeanDeg;
    view.applyFeel(tuning.feel);
  };
  applyFeel();
  sfx.enabled = S.sound;
  Haptics.enabled = S.haptics;
  view.boldShapes = S.boldShapes;
  view.onPop = r => sfx.pop(r);
  view.onPush = () => { sfx.tide(); Haptics.medium(); };
  view.onDissolve = () => sfx.dissolve();

  const LOCK_MS = 120, BUFFER_MAX = 2, IDLE_HINT_MS = 6000;
  let state = 'attract';
  let session = null;
  let lockUntil = 0, buffer = [];
  let lastInput = 0, hintShown = false, debugHints = false;
  let desyncs = 0, warnPulses = 0, lastWarnPulse = 0;
  let pointerId = null, activeRing = -1;
  let kbRing = -1;
  let overTimer = null, settingsBack = 'screenStart';
  const now = () => performance.now();

  // ------------------------------------------------ screens
  const SCREENS = ['screenStart', 'screenPause', 'screenOver', 'screenSettings'];
  function showScreen(id) {
    SCREENS.forEach(s => $(s).classList.toggle('hidden', s !== id));
    $('hud').classList.toggle('hidden', !(state === 'playing' || state === 'paused' || state === 'gameover'));
  }
  function toast(text) {
    const el = $('toast');
    el.textContent = text;
    el.classList.remove('show'); void el.offsetWidth; el.classList.add('show');
  }

  function updateHud() {
    const sc = session ? session.score : 0;
    $('score').textContent = sc.toLocaleString('en-US');
    $('best').textContent = 'BEST ' + Math.max(data.best, sc).toLocaleString('en-US');
    $('tier').textContent = session ? 'TIER ' + session.tier.number : '';
    $('startBest').textContent = data.best.toLocaleString('en-US');
  }

  // ------------------------------------------------ flow
  function enterAttract() {
    clearTimeout(overTimer);
    state = 'attract';
    session = null;
    const demo = new Core.GameSession((Math.random() * 4294967296) >>> 0, tuning);
    view.build(demo.board, 'attract');
    sfx.setHum(0);
    showScreen('screenStart');
    updateHud();
  }

  function startRun(seed, moves) {
    clearTimeout(overTimer);
    if (seed == null) seed = (Date.now() ^ Math.floor(Math.random() * 4294967296)) >>> 0;
    syncTuning();
    session = new Core.GameSession(seed, tuning);
    if (moves && moves.length) for (const [r, d] of moves) if (!session.gameOver) session.applyStep(r, d);
    view.build(session.board, 'playing');
    view.comboWindow = tuning.comboWindow;
    view.pTarget = view.pDisplay = session.P;
    view.tideLeft = session.tideOn() ? session.tideLeft : 0;
    view.tideEvery = session.tideOn() ? session.tideEvery() : 0;
    applyFeel();
    view.fingerHint = !data.firstRunDone;
    state = 'playing';
    lockUntil = 0; buffer = []; lastInput = now(); hintShown = false; desyncs = 0; warnPulses = 0;
    data.lastSeed = seed; data.gamesPlayed++; Save.save();
    showScreen(null);
    updateHud();
    if (session.gameOver) gameOver();
  }

  function pause() {
    if (state !== 'playing') return;
    state = 'paused';
    cancelGesture();
    sfx.setHum(0);
    showScreen('screenPause');
  }
  function resume() {
    if (state !== 'paused') return;
    state = 'playing';
    lastInput = now();
    showScreen(null);
  }

  function gameOver() {
    state = 'gameover';
    cancelGesture();
    const t = now();
    view.startGameOver(t);
    sfx.gameOver(); sfx.setHum(0);
    Haptics.heavy(60);
    const prevBest = data.best;
    const newBest = session.score > prevBest;
    if (newBest) data.best = session.score;
    Save.save();
    overTimer = setTimeout(() => showOver(newBest), 1500);
  }

  function showOver(newBest) {
    showScreen('screenOver');
    const target = session.score, el = $('overScore'), t0 = now();
    $('overBest').textContent = 'BEST ' + data.best.toLocaleString('en-US');
    $('newBest').classList.remove('stamp');
    $('overSeed').textContent = 'seed ' + session.seed + ' · ' + session.step + ' moves · tier ' + session.tier.number;
    const tick = () => {
      const k = Math.min(1, (now() - t0) / 800);
      el.textContent = Math.round(target * (1 - Math.pow(1 - k, 3))).toLocaleString('en-US');
      if (k < 1) requestAnimationFrame(tick);
      else if (newBest) { $('newBest').classList.add('stamp'); sfx.fanfare(); Haptics.success(); view.confetti(); }
    };
    tick();
  }

  // ------------------------------------------------ steps
  /** returns 'applied' | 'buffered' | 'dropped' */
  function requestStep(r, d) {
    if (state !== 'playing' || !session) return 'dropped';
    lastInput = now();
    if (hintShown || view.hint) { hintShown = false; view.showHint(null); }
    if (now() < lockUntil || buffer.length) {
      if (buffer.length < BUFFER_MAX) { buffer.push([r, d]); return 'buffered'; }
      return 'dropped'; // extra steps dropped
    }
    applyStep(r, d);
    return 'applied';
  }

  function applyStep(r, d) {
    const t = now();
    const res = session.applyStep(r, d);
    if (!res) return;
    view.play(res, t, { instant: dialing && r === activeRing });
    feedback(res);
    if (dialing && r === activeRing) refreshDialLean();
    if (res.matched.length) lockUntil = t + LOCK_MS;
    const bad = view.checkConsistency(session.board);
    if (bad) { desyncs++; console.error('[OrbitRings] view/model desync', bad, 'cells at step', res.step); }
    if (debugHints) showFirstHint();
    updateHud();
    if (res.gameOver) gameOver();
  }

  function feedback(res) {
    sfx.tick(res.ring, session.R, 1 + fxRng.range(-0.03, 0.03));
    Haptics.light();
    const W = res.matched.length;
    if (W) {
      sfx.shatter(res.chain);
      if (W >= 2) { sfx.chord(); Haptics.heavy(30); } else Haptics.medium();
      if (res.chain >= 3) { sfx.whoosh(); Haptics.double(); }
      if (!data.firstRunDone) { data.firstRunDone = true; view.fingerHint = false; Save.save(); }
    } else if (res.nearMisses.length) {
      sfx.ting();
    }
    if (res.tierChanged) {
      sfx.arpeggio(); Haptics.medium2();
      const prevK = Core.tierParams(tuning, Math.max(0, res.clears - W)).K;
      toast('TIER ' + res.tier.number + (res.tier.K > prevK ? ' · NEW COLOUR' : ''));
    }
  }

  function findHintMove() {
    const moves = Core.findOneStepMoves(session.board);
    if (moves.length) { const m = moves[0]; return { r: m.r, d: m.d, w: m.wedges[0] }; }
    const two = Core.findTwoStepMove(session.board);
    if (two) return { r: two.first.r, d: two.first.d, w: two.second.wedges[0] };
    return null;
  }
  function showFirstHint() { view.showHint(findHintMove(), now()); }

  // ------------------------------------------------ input: pointer
  function pos(e) { const r = canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; }
  // Two control schemes: 'dial' (grab a ring, circle the finger, ring follows 1:1, unlimited) and the GDD swipe ratchet.
  let dialing = false;
  /** dial lean = finger angle past the committed notch, plus notches still waiting in the input buffer */
  function refreshDialLean() {
    if (!dialing || activeRing < 0) return;
    const pending = buffer.reduce((sum, [r, d]) => sum + (r === activeRing ? d : 0), 0);
    view.setLean(activeRing, dial.residual() + 45 * pending, true);
  }
  function sendDialSteps(steps) {
    for (const d of steps) if (requestStep(activeRing, d) === 'dropped' && state === 'playing') dial.unfire(d);
  }
  function cancelGesture() {
    if (activeRing >= 0) view.releaseLean(activeRing, now());
    gesture.cancel(); dial.cancel(); pointerId = null; activeRing = -1; dialing = false;
  }
  canvas.addEventListener('pointerdown', e => {
    sfx.ensure();
    if (state !== 'playing' || pointerId !== null) return;
    const p = pos(e);
    const useDial = S.dial;
    const ring = useDial
      ? dial.begin(p.x, p.y, now(), view.inputLayout)
      : gesture.begin(p.x, p.y, now(), view.inputLayout, view.W * tuning.feel.stepFrac);
    if (ring < 0) return;
    pointerId = e.pointerId; activeRing = ring; kbRing = -1; dialing = useDial;
    try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* synthetic or already-released pointer */ }
    lastInput = now();
    if (dialing) { view.setLean(ring, 0, true); Haptics.light(); }
  });
  canvas.addEventListener('pointermove', e => {
    if (e.pointerId !== pointerId || state !== 'playing') return;
    const p = pos(e);
    if (dialing) {
      sendDialSteps(dial.move(p.x, p.y).steps);
      refreshDialLean();
      return;
    }
    const res = gesture.move(p.x, p.y);
    for (const d of res.steps) requestStep(activeRing, d);
    view.setLean(activeRing, res.lean);
  });
  const endPointer = e => {
    if (e.pointerId !== pointerId) return;
    const p = pos(e);
    const ring = activeRing;
    if (dialing) {
      const res = dial.end(p.x, p.y, now());
      dialing = false; // release: remaining notches tween normally, lean springs back to the nearest notch
      if (state === 'playing') for (const d of res.steps) requestStep(ring, d);
    } else {
      const res = gesture.end(p.x, p.y, now());
      if (state === 'playing') for (const d of res.steps) requestStep(ring, d);
    }
    view.releaseLean(ring, now());
    pointerId = null; activeRing = -1;
  };
  canvas.addEventListener('pointerup', endPointer);
  canvas.addEventListener('pointercancel', endPointer);

  // ------------------------------------------------ input: keyboard (debug, GDD M1)
  window.addEventListener('keydown', e => {
    if (e.target && (e.target.tagName === 'TEXTAREA' || e.target.tagName === 'INPUT')) return;
    const k = e.key;
    if (k === 'd' || k === 'D') { toggleDebug(); return; }
    if (state === 'attract' && (k === ' ' || k === 'Enter')) { sfx.ensure(); startRun(); return; }
    if (state === 'gameover' && (k === ' ' || k === 'Enter') && !$('screenOver').classList.contains('hidden')) { startRun(); return; }
    if (k === 'Escape' || k === 'p' || k === 'P') { state === 'playing' ? pause() : state === 'paused' ? resume() : null; return; }
    if (state !== 'playing') return;
    const R = session.R;
    if (/^[1-9]$/.test(k) && +k <= R) { kbRing = +k - 1; }
    else if (k === 'ArrowUp') kbRing = Math.min(R - 1, (kbRing < 0 ? R - 1 : kbRing + 1));
    else if (k === 'ArrowDown') kbRing = Math.max(0, (kbRing < 0 ? R - 1 : kbRing - 1));
    else if (k === 'ArrowRight' || k === 'ArrowLeft') {
      if (kbRing < 0) kbRing = R - 1;
      sfx.ensure();
      requestStep(kbRing, k === 'ArrowRight' ? 1 : -1);
    } else if (k === 'h' || k === 'H') { showFirstHint(); hintShown = true; }
    else if (k === 'r' || k === 'R') startRun();
    else return;
    e.preventDefault();
  });

  // ------------------------------------------------ UI wiring
  $('screenStart').addEventListener('click', e => {
    if (e.target.closest('button')) return;
    sfx.ensure();
    startRun();
  });
  $('btnSettingsStart').addEventListener('click', () => openSettings('screenStart'));
  $('btnPause').addEventListener('click', () => { sfx.ensure(); pause(); });
  $('btnResume').addEventListener('click', resume);
  $('btnRestart').addEventListener('click', () => startRun());
  $('btnPauseSettings').addEventListener('click', () => openSettings('screenPause'));
  $('btnHome').addEventListener('click', enterAttract);
  $('btnAgain').addEventListener('click', () => { sfx.ensure(); startRun(); });
  $('btnOverHome').addEventListener('click', enterAttract);
  $('btnSettingsBack').addEventListener('click', () => showScreen(settingsBack));

  const SETTINGS = [
    'Controls',
    ['dial', 'Dial: grab a ring and circle your finger (off = swipe ratchet)'],
    'General',
    ['sound', 'Sound'], ['haptics', 'Haptics (Android)'], ['boldShapes', 'Bold shapes'], ['idleHint', 'Idle hint after 6 s'],
    'Loss mechanics (next run)',
    ['clogs', 'Start clogs'], ['tide', 'Rising tide'], ['economy', 'Escalating economy'],
    'Prototype options',
    ['zen', 'Zen mode (no game over)'], ['multiStep', 'Multi-step swipe (swipe mode)'], ['fifthColour', '5th colour at Tier 4'],
  ];
  function buildSettings() {
    const list = $('settingsList');
    list.innerHTML = '';
    for (const item of SETTINGS) {
      if (typeof item === 'string') { const h = document.createElement('div'); h.className = 'set-head'; h.textContent = item; list.appendChild(h); continue; }
      const [key, label] = item;
      const row = document.createElement('label'); row.className = 'set-row';
      row.innerHTML = `<span>${label}</span><input type="checkbox"><i></i>`;
      const cb = row.querySelector('input');
      cb.checked = !!S[key];
      cb.addEventListener('change', () => { S[key] = cb.checked; Save.save(); applySetting(key); });
      list.appendChild(row);
    }
  }
  function applySetting(key) {
    if (key === 'sound') sfx.setEnabled(S.sound);
    if (key === 'haptics') { Haptics.enabled = S.haptics; Haptics.light(); }
    if (key === 'boldShapes') view.setBoldShapes(S.boldShapes);
    if (key === 'multiStep') applyFeel();
    if (['zen', 'fifthColour', 'clogs', 'tide', 'economy'].includes(key)) syncTuning();
  }
  function openSettings(back) { settingsBack = back; buildSettings(); showScreen('screenSettings'); }

  // auto-pause on background
  document.addEventListener('visibilitychange', () => { if (document.hidden) pause(); });
  window.addEventListener('blur', () => pause());

  // ------------------------------------------------ debug overlay
  const dbg = $('debug');
  function toggleDebug() {
    dbg.classList.toggle('hidden');
    if (!dbg.classList.contains('hidden')) $('tuningJson').value = JSON.stringify(tuning, null, 1);
  }
  $('btnDebug').addEventListener('click', toggleDebug);
  $('btnDbgClose').addEventListener('click', toggleDebug);
  $('btnDbgHints').addEventListener('click', () => {
    debugHints = !debugHints;
    $('btnDbgHints').classList.toggle('on', debugHints);
    if (debugHints && session) showFirstHint(); else view.showHint(null);
  });
  $('btnDbgOver').addEventListener('click', () => { if (state === 'playing') { session.forceGameOver(); view.pTarget = 100; gameOver(); } });
  $('btnDbgReplay').addEventListener('click', () => {
    if (!session) return;
    const url = location.href.split('?')[0] + '?seed=' + session.seed + '&moves=' + Core.encodeMoves(session.moves);
    (navigator.clipboard ? navigator.clipboard.writeText(url) : Promise.reject())
      .then(() => toast('Replay link copied'), () => window.prompt('Replay link', url));
  });
  $('btnDbgApply').addEventListener('click', () => {
    try {
      const t = JSON.parse($('tuningJson').value);
      tuning = Core.cloneTuning(t); data.tuning = t; Save.save(); syncTuning(); applyFeel();
      toast('Tuning applied'); startRun();
    } catch (err) { alert('Invalid JSON: ' + err.message); }
  });
  $('btnDbgReset').addEventListener('click', () => {
    tuning = Core.cloneTuning(); delete data.tuning; Save.save(); syncTuning(); applyFeel();
    $('tuningJson').value = JSON.stringify(tuning, null, 1); toast('Tuning reset');
  });
  $('btnDbgBot').addEventListener('click', () => {
    $('botOut').textContent = 'running...';
    setTimeout(() => {
      const fmt = (k, r) => `${k.padEnd(6)} median ${r.medianSteps} steps (avg ${r.avgSteps.toFixed(0)}), survived ${r.survived}/${r.runs}, max tier ${r.maxTier}, avg score ${r.avgScore.toFixed(0)}`;
      const a = Core.simulate('random', tuning, 60, 5000, 2000), b = Core.simulate('greedy', tuning, 60, 5000, 2000);
      $('botOut').textContent = [fmt('random', a), fmt('greedy', b), '(greedy = takes any visible match, else sets one up in 2 moves; capped at 2000 steps)'].join('\n');
    }, 20);
  });

  let fps = 60, dbgTimer = 0;
  function refreshDebug(t) {
    if (dbg.classList.contains('hidden') || t - dbgTimer < 200) return;
    dbgTimer = t;
    if (!session) { $('debugText').textContent = 'attract mode — tap to play\nkeys: 1-' + tuning.R + ' ring (1 = inner), ←/→ rotate, ↑/↓ ring, H hint, P pause, R restart, D debug'; return; }
    const moves = Core.findOneStepMoves(session.board);
    const tp = session.tier;
    $('debugText').textContent = [
      `seed ${session.seed}   step ${session.step}   hash ${session.hash()}`,
      `P ${session.P.toFixed(0)}   score ${session.score}   clears ${session.clears}`,
      `tier ${tp.number}: cost ${tp.cost}, relief ${tp.relief}, hints ${tp.minHints}-${tp.maxHints}, colours ${tp.K}`,
      `tide ${session.tideOn() ? session.tideLeft + '/' + session.tideEvery() + ' (pushes ' + session.pushes + ')' : 'off'}   clogs ${session.board.countClogs()}   economy ${tuning.economy.enabled ? 'on' : 'off'}`,
      `chain ${session.chain} (x${session.comboMult().toFixed(1)}), window left ${session.chainWindowLeft()}`,
      `hints ${moves.length}: ${moves.map(m => 'r' + m.r + (m.d > 0 ? '+' : '-') + '→w' + m.wedges.join('/')).join('  ') || '(none — 2-step only)'}`,
      `buffer ${buffer.length}   desyncs ${desyncs}   fps ${fps.toFixed(0)}`,
      'keys: 1-' + session.R + ' ring (1 = inner), ←/→ rotate, ↑/↓ ring, H hint, P pause, R restart, D debug',
    ].join('\n');
  }

  // ------------------------------------------------ frame loop
  let last = now();
  function frame() {
    const t = now();
    const dt = Math.min(0.05, (t - last) / 1000);
    last = t;
    fps += ((dt > 0 ? 1 / dt : 60) - fps) * 0.05;
    if (state === 'playing' && session) {
      // buffered steps apply one per frame after the lock window
      if (buffer.length && t >= lockUntil) { const [r, d] = buffer.shift(); applyStep(r, d); refreshDialLean(); }
      // idle hint
      if (S.idleHint && !hintShown && !debugHints && t - lastInput > IDLE_HINT_MS && pointerId === null) {
        showFirstHint(); hintShown = true;
      }
      // pressure warning: hum + up to 3 soft pulses
      const P = session.P;
      if (P >= tuning.warnP && !tuning.zen) {
        sfx.setHum(0.3 + 0.7 * (P - tuning.warnP) / (100 - tuning.warnP));
        if (warnPulses < 3 && t - lastWarnPulse > 1600) { Haptics.light(); warnPulses++; lastWarnPulse = t; }
      } else { sfx.setHum(0); warnPulses = 0; }
    }
    view.selectedRing = dialing ? activeRing : kbRing;
    view.update(t, dt);
    view.draw(t);
    refreshDebug(t);
    requestAnimationFrame(frame);
  }

  // console / automated-test access
  window.ORDebug = { view, get session() { return session; }, get state() { return state; }, get desyncs() { return desyncs; }, startRun, get buffer() { return buffer; } };

  // ------------------------------------------------ boot
  view.resize();
  window.addEventListener('resize', () => view.resize());
  const q = new URLSearchParams(location.search);
  if (q.has('seed')) startRun(+q.get('seed') >>> 0, Core.decodeMoves(q.get('moves')));
  else enterAttract();
  requestAnimationFrame(frame);
})();
