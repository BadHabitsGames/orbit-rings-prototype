/*
 * Orbit Rings — BoardView (Canvas 2D). Driven only by StepResult commands; never mutates the model.
 * Branch experiment/jelly-loss: cells are jellies filling their whole ring segment (chrome borders only),
 * plus clog jellies, rising-tide push animation and a softer, tunable feel.
 */
(function (root) {
  'use strict';
  const Core = root.ORCore;
  const mod = Core.mod;
  const CLOG = Core.CLOG;

  const PALETTE = { 1: '#FF2E88', 2: '#A6FF2E', 3: '#FF8A1F', 4: '#2EC8FF', 5: '#A64DFF', 7: '#575170' };
  const SHAPES = { 1: 'circle', 2: 'triangle', 3: 'square', 4: 'diamond', 5: 'hexagon', 7: 'cross' };
  const CORE_CALM = '#E8F6FF', CORE_HOT = '#FF4A3D';

  const TIMING = {
    rotateMs: 190, overshoot: 0.9, leanBackMs: 240, leanFollow: 14,
    flashMs: 60, shatterAt: 120, refillAt: 160, refillStagger: 40, spawnMs: 220,
    nearMs: 300, popupMs: 600, corePulseMs: 200, comboMs: 400, tierSpinMs: 900,
    pushMs: 320, goDesat: 600, goDrop: 600, goSpinStop: 1400,
  };

  // ---------------------------------------------------------------- helpers
  const clamp01 = t => (t < 0 ? 0 : t > 1 ? 1 : t);
  const E = {
    outQuad: t => 1 - (1 - t) * (1 - t),
    outCubic: t => 1 - Math.pow(1 - t, 3),
    inOutCubic: t => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2),
    inOutSine: t => -(Math.cos(Math.PI * t) - 1) / 2,
    outBack: (t, s = 1.70158) => { const c = s + 1; return 1 + c * Math.pow(t - 1, 3) + s * Math.pow(t - 1, 2); },
    outElastic: t => (t <= 0 ? 0 : t >= 1 ? 1 : Math.pow(2, -9 * t) * Math.sin((t * 10 - 0.75) * (2 * Math.PI) / 3.2) + 1),
  };
  const DEG = Math.PI / 180;
  const TAU = Math.PI * 2;
  function hexRgb(h) { const n = parseInt(h.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }
  function mix(a, b, t) {
    const A = typeof a === 'string' ? hexRgb(a) : a, B = typeof b === 'string' ? hexRgb(b) : b;
    return [A[0] + (B[0] - A[0]) * t, A[1] + (B[1] - A[1]) * t, A[2] + (B[2] - A[2]) * t];
  }
  const rgba = (c, a = 1) => `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${a})`;
  const toGrey = c => { const l = 0.3 * c[0] + 0.59 * c[1] + 0.11 * c[2]; return [l * 0.75, l * 0.75, l * 0.8]; };
  const wrap180 = d => { d = ((d + 180) % 360 + 360) % 360 - 180; return d; };

  function shapePath(ctx, shape, s) {
    ctx.beginPath();
    const poly = (n, rad, rot, sx = 1) => {
      for (let i = 0; i < n; i++) {
        const a = rot + (i / n) * TAU;
        const x = Math.cos(a) * rad * sx, y = Math.sin(a) * rad;
        i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
      }
      ctx.closePath();
    };
    switch (shape) {
      case 'circle': ctx.arc(0, 0, s * 0.82, 0, TAU); break;
      case 'triangle': ctx.translate(0, s * 0.15); poly(3, s * 1.12, -Math.PI / 2); ctx.translate(0, -s * 0.15); break;
      case 'square': ctx.rect(-s * 0.74, -s * 0.74, s * 1.48, s * 1.48); break;
      case 'diamond': poly(4, s * 1.12, -Math.PI / 2, 0.78); break;
      case 'hexagon': poly(6, s * 1.0, 0); break;
      case 'cross': {
        const a = s * 0.85, w = s * 0.3;
        ctx.moveTo(-a, -a + w); ctx.lineTo(-a + w, -a); ctx.lineTo(0, -w); ctx.lineTo(a - w, -a); ctx.lineTo(a, -a + w); ctx.lineTo(w, 0);
        ctx.lineTo(a, a - w); ctx.lineTo(a - w, a); ctx.lineTo(0, w); ctx.lineTo(-a + w, a); ctx.lineTo(-a, a - w); ctx.lineTo(-w, 0); ctx.closePath();
        break;
      }
    }
  }

  // ---------------------------------------------------------------- view
  class BoardView {
    constructor(canvas) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.fx = new Core.Rng(0xC0FFEE); // cosmetic stream, never touches gameplay RNG
      this.R = 4; this.S = 8;
      this.rings = [];
      this.particles = [];
      this.popups = [];
      this.waves = [];
      this.beams = [];
      this.delayed = [];
      this.bg = [];
      this.mode = 'attract';
      this.boldShapes = false;
      this.hint = null;
      this.fingerHint = false;
      this.selectedRing = -1;
      this.pDisplay = 0; this.pTarget = 0;
      this.chain = 0; this.chainLeft = 0; this.comboWindow = 3; this.comboMult = 1;
      this.tideLeft = 0; this.tideEvery = 0; this.tidePulseT0 = -1e9;
      this.corePulseT0 = -1e9; this.coreFlare = null; this.chainPunchT0 = -1e9;
      this.shake = null; this.tierSpin = null; this.gameOverT0 = null;
      this.T = Object.assign({}, TIMING);
    }

    applyFeel(feel) {
      if (!feel) return;
      for (const k of ['rotateMs', 'overshoot', 'leanBackMs', 'leanFollow']) if (feel[k] != null) this.T[k] = feel[k];
    }

    // ------------------------------------------------ layout
    resize() {
      const rect = this.canvas.getBoundingClientRect();
      this.dpr = Math.min(root.devicePixelRatio || 1, 2.5);
      this.W = rect.width; this.H = rect.height;
      this.canvas.width = Math.round(this.W * this.dpr);
      this.canvas.height = Math.round(this.H * this.dpr);
      this.computeLayout();
      this.bg = [];
      for (let i = 0; i < 70; i++) this.bg.push({ x: Math.random() * this.W, y: Math.random() * this.H, r: 0.6 + Math.random() * 1.8, v: 4 + Math.random() * 12, ph: Math.random() * 6.28 });
    }

    computeLayout() {
      const W = this.W, H = this.H, R = this.R;
      const D = Math.min(W, 0.58 * H);
      const Rout = (D / 2) / 1.06;
      const cx = W / 2, cy = H * 0.54;
      const coreR = Rout * 0.2;
      const start = coreR + Rout * 0.09;
      const bw = (Rout - start) / R;
      const rim = Math.max(2, bw * 0.09);  // chrome rim thickness
      const bands = [];
      for (let r = 0; r < R; r++) {
        const inner = start + r * bw, outer = start + (r + 1) * bw;
        bands.push({ inner, outer, mid: (inner + outer) / 2, j0: inner + rim + 1.5, j1: outer - rim - 1.5 });
      }
      Object.assign(this, { cx, cy, Rout, coreR, bands, bw, rim, gemR: bw * 0.37 });
      this.inputLayout = { cx, cy, coreR, bands };
      const g = this.ctx.createLinearGradient(cx - Rout, cy - Rout, cx + Rout, cy + Rout);
      [[0, '#f6f8fd'], [0.16, '#8e94a8'], [0.3, '#eef1f8'], [0.46, '#5d6278'], [0.6, '#c8ccd8'], [0.78, '#3e4258'], [0.9, '#b3b8c9'], [1, '#6c7186']]
        .forEach(([o, c]) => g.addColorStop(o, c));
      this.chromeGrad = g;
    }

    setBoldShapes(on) { this.boldShapes = on; }

    // ------------------------------------------------ model -> view
    newGem(c) { return { colour: c, show: c, state: 'idle', flashT0: 0, spawnAt: 0, spawnT0: 0, inPlace: false, nearT0: -1e9, pushFrom: -1, pushT0: 0, pushSrcAngle: 0, phase: this.fx.range(0, 6.28) }; }

    build(board, mode) {
      this.R = board.R; this.S = board.S;
      this.computeLayout();
      this.rings = [];
      for (let r = 0; r < this.R; r++) {
        const off = board.offset[r];
        const gems = [];
        for (let l = 0; l < this.S; l++) gems.push(this.newGem(board.get(r, mod(l + off, this.S))));
        this.rings.push({ gems, from: off * 45, to: off * 45, t0: -1e9, lean: 0, leanTarget: 0, dragging: false, leanFrom: 0, leanT0: -1e9, tremble: 0, attract: 0, spin: 0, spinVel: 0, jiggleT0: -1e9 });
      }
      this.particles = []; this.popups = []; this.waves = []; this.beams = []; this.delayed = [];
      this.hint = null; this.tierSpin = null; this.gameOverT0 = null; this.shake = null; this.coreFlare = null; this.dropped = false;
      this.pDisplay = this.pTarget = 0; this.chain = 0; this.chainLeft = 0;
      this.mode = mode || 'playing';
    }

    baseAngle(ring, now) {
      const t = (now - ring.t0) / this.T.rotateMs;
      return t >= 1 ? ring.to : ring.from + (ring.to - ring.from) * E.outBack(clamp01(t), this.T.overshoot);
    }
    ringAngle(r, now) {
      const ring = this.rings[r];
      let a = this.baseAngle(ring, now) + ring.lean + ring.tremble + ring.attract + ring.spin;
      if (this.tierSpin) a += 360 * E.inOutCubic(clamp01((now - this.tierSpin) / this.T.tierSpinMs));
      return a;
    }
    gemAngle(r, l, now) { return this.ringAngle(r, now) + l * 45; }
    polar(radius, deg) { return [this.cx + radius * Math.sin(deg * DEG), this.cy - radius * Math.cos(deg * DEG)]; }
    locate(gem) {
      for (let r = 0; r < this.rings.length; r++) { const l = this.rings[r].gems.indexOf(gem); if (l >= 0) return { r, l }; }
      return null;
    }
    later(ms, fn, now) { this.delayed.push({ at: now + ms, fn }); }

    /** direct = follow the finger 1:1 (dial control) instead of a smoothed rubber-band lean */
    setLean(r, deg, direct) { const ring = this.rings[r]; if (!ring) return; ring.dragging = true; ring.direct = !!direct; ring.leanTarget = deg; if (direct) ring.lean = deg; }
    releaseLean(r, now) { const ring = this.rings[r]; if (!ring) return; ring.dragging = false; ring.direct = false; ring.leanFrom = ring.lean; ring.leanT0 = now; }

    /** opts.instant: the finger already shows the turn (dial drag), so commit the notch without a tween */
    play(res, now, opts) {
      const S = this.S, R = this.R;
      const ring = this.rings[res.ring];
      if (opts && opts.instant) {
        ring.from = ring.to = res.offsets[res.ring] * 45;
        ring.t0 = -1e9;
      } else {
        ring.from = this.baseAngle(ring, now);
        ring.to = res.offsets[res.ring] * 45;
        ring.t0 = now;
      }
      ring.jiggleT0 = now;
      // sparks at the chrome tooth (12 o'clock)
      const b = this.bands[res.ring];
      const n = 2 + (this.fx.float() < 0.5 ? 1 : 0);
      for (let i = 0; i < n; i++) {
        const [x, y] = this.polar(b.outer, 0);
        this.spark(x, y, (res.dir > 0 ? -1 : 1) * this.fx.range(60, 160), this.fx.range(-120, -20), '#fff6d0');
      }
      this.hint = null;

      const gemAt = (r, w) => this.rings[r].gems[mod(w - res.offsets[r], S)];

      if (res.matched.length) {
        let px = 0, py = 0;
        for (const m of res.matched) {
          for (let r = 0; r < R; r++) {
            const g = gemAt(r, m.w);
            g.show = m.colour; g.state = 'flash'; g.flashT0 = now; g.spawnAt = 0;
          }
          this.beams.push({ w: m.w, colour: m.colour, t0: now });
          const [x, y] = this.polar(this.bands[R - 1].outer + this.bw * 0.3, m.w * 45);
          px += x; py += y;
        }
        px /= res.matched.length; py /= res.matched.length;
        this.popups.push({ text: '+' + res.scoreDelta, x: px, y: py, t0: now + this.T.shatterAt });
        this.corePulseT0 = now;
        if (res.matched.length >= 2) {
          this.shake = { t0: now, dur: 150, amp: this.Rout * 0.035 };
          for (let i = 0; i < 40; i++) {
            const a = (i / 40) * 360;
            const [x, y] = this.polar(this.bands[R - 1].outer + 4, a);
            this.particles.push(this.mkP('dot', x, y, Math.sin(a * DEG) * 60, -Math.cos(a * DEG) * 60, '#ffffff', 500, 2.2, 0));
          }
        }
        if (res.chain >= 3) { this.coreFlare = { colour: PALETTE[res.matched[0].colour], t0: now }; this.chainPunchT0 = now; }
        else if (res.chain >= 2) this.chainPunchT0 = now;
      }
      for (const f of res.refills) {
        for (let r = 0; r < R; r++) {
          const g = gemAt(r, f.w);
          g.colour = f.colours[r];
          g.spawnAt = now + this.T.refillAt + this.T.refillStagger * r;
          g.inPlace = false;
        }
      }
      for (const dv of res.dissolved || []) {
        const g = gemAt(dv.r, dv.s);
        g.colour = dv.colour;
        this.later(this.T.shatterAt + 40, t => {
          const loc = this.locate(g); if (!loc) return;
          const [x, y] = this.polar(this.bands[loc.r].mid, this.gemAngle(loc.r, loc.l, t));
          this.splat(x, y, PALETTE[CLOG], 0.7);
          g.show = g.colour; g.state = 'spawn'; g.spawnT0 = t; g.inPlace = true;
          if (this.onDissolve) this.onDissolve();
        }, now);
      }
      for (const nm of res.nearMisses) {
        for (let r = 0; r < R; r++) if (r !== nm.odd) gemAt(r, nm.w).nearT0 = now;
        this.waves.push({ kind: 'shimmer', w: nm.w, colour: PALETTE[nm.colour], t0: now, dur: this.T.nearMs });
      }
      if (res.push) this.playPush(res, now, gemAt);
      if (res.tierChanged) {
        this.tierSpin = now;
        this.waves.push({ kind: 'shock', t0: now, dur: 900, colour: '#ffffff' });
      }
      this.pTarget = res.pAfter;
      this.chain = res.chain; this.chainLeft = res.chainLeft; this.comboMult = res.comboMult;
      this.tideLeft = res.tideLeft; this.tideEvery = res.tideEvery;
    }

    /** rising tide: columns shift outward; rim jellies are ejected; new inner jellies spawn from the core */
    playPush(res, now, gemAt) {
      const R = this.R, S = this.S, push = res.push;
      const delay = this.T.rotateMs + (res.matched.length ? 120 : 20);
      const pushT0 = now + delay;
      for (let w = 0; w < S; w++) {
        // eject the rim jelly (after the delay, from wherever it is drawn)
        const out = gemAt(R - 1, w);
        const outColour = push.ejected[w];
        const visible = out.state !== 'hidden' && !out.spawnAt;
        this.later(delay, t => {
          if (!visible || !outColour) return;
          const a = w * 45;
          const [x, y] = this.polar(this.bands[R - 1].mid, a);
          const sp = this.Rout * 1.6;
          const p = this.mkP('blob', x, y, Math.sin(a * DEG) * sp, -Math.cos(a * DEG) * sp, PALETTE[outColour], 700, this.bw * 0.32, 500);
          p.drag = 0.96; this.particles.push(p);
          this.splat(x, y, PALETTE[outColour], 0.4);
        }, now);
        // shift columns outward: gem objects move to the next ring
        for (let r = R - 1; r >= 1; r--) {
          const g = gemAt(r - 1, w);
          this.rings[r].gems[mod(w - res.offsets[r], S)] = g;
          g.pushFrom = r - 1; g.pushT0 = pushT0;
        }
        const ng = this.newGem(push.inner[w]);
        ng.show = push.inner[w]; ng.state = 'hidden'; ng.spawnAt = pushT0 + 40; ng.inPlace = false;
        this.rings[0].gems[mod(w - res.offsets[0], S)] = ng;
      }
      if (push.rescued) {
        for (let r = 0; r < R; r++) {
          const g = gemAt(r, push.rescued.w);
          g.colour = push.rescued.colours[r];
          const gg = g;
          this.later(delay + this.T.pushMs, t => { gg.show = gg.colour; if (gg.state !== 'hidden' || !gg.spawnAt) { gg.state = 'spawn'; gg.spawnT0 = t; gg.inPlace = true; } }, now);
        }
      }
      this.later(delay, t => {
        this.waves.push({ kind: 'shock', t0: t, dur: 600, colour: '#9fd8ff' });
        this.tidePulseT0 = t;
        for (const ring of this.rings) ring.jiggleT0 = t;
        if (this.onPush) this.onPush(push);
      }, now);
    }

    /** debug assertion: every jelly colour id equals the model */
    checkConsistency(board) {
      let bad = 0;
      for (let r = 0; r < board.R; r++) {
        for (let s = 0; s < board.S; s++) if (this.rings[r].gems[mod(s - board.offset[r], board.S)].colour !== board.get(r, s)) bad++;
      }
      return bad;
    }

    showHint(h, now) { this.hint = h ? Object.assign({ t0: now }, h) : null; }

    startGameOver(now) {
      this.gameOverT0 = now;
      for (const ring of this.rings) { ring.spinVel = this.fx.range(-160, 160); ring.dragging = false; ring.leanFrom = ring.lean; ring.leanT0 = now; }
      this.waves.push({ kind: 'shock', t0: now, dur: 700, colour: '#ffffff' });
    }

    confetti() {
      for (let i = 0; i < 120; i++) {
        const c = PALETTE[1 + (i % 5)];
        this.particles.push(this.mkP('confetti', this.W * this.fx.float(), -10 - this.fx.float() * 80, this.fx.range(-40, 40), this.fx.range(60, 200), c, 2600, this.fx.range(4, 8), 160));
      }
    }

    // ------------------------------------------------ particles
    mkP(kind, x, y, vx, vy, colour, life, size, g) {
      return { kind, x, y, vx, vy, colour, life, max: life, size, g, rot: this.fx.range(0, 6.28), vr: this.fx.range(-12, 12), drag: 0.985 };
    }
    spark(x, y, vx, vy, colour) { this.particles.push(this.mkP('spark', x, y, vx, vy, colour, 260, 1.6, 400)); }
    /** jelly burst: droplets of varying size */
    splat(x, y, colour, amount) {
      const u = this.Rout / 3;
      const n = Math.round((10 + this.fx.int(5)) * (amount || 1));
      for (let i = 0; i < n; i++) {
        const a = this.fx.range(0, TAU);
        const sp = this.fx.range(1.5, 6) * u;
        const p = this.mkP('blob', x, y, Math.cos(a) * sp, Math.sin(a) * sp, colour, this.fx.range(450, 750), this.fx.range(1.8, this.bw * 0.16), u * 4);
        p.drag = 0.93;
        this.particles.push(p);
      }
      this.particles.push(this.mkP('flash', x, y, 0, 0, colour, 200, this.bw * 0.9, 0));
    }

    // ------------------------------------------------ update
    update(now, dt) {
      const T = this.T;
      const warn = this.mode === 'playing' && this.pDisplay >= 80 && !this.gameOverT0;
      for (let i = this.delayed.length - 1; i >= 0; i--) {
        if (now >= this.delayed[i].at) { const d = this.delayed[i]; this.delayed.splice(i, 1); d.fn(now); }
      }
      this.rings.forEach((ring, r) => {
        if (ring.dragging && ring.direct) ring.lean = ring.leanTarget;
        else if (ring.dragging) ring.lean += (ring.leanTarget - ring.lean) * Math.min(1, dt * T.leanFollow);
        else ring.lean = ring.leanFrom * (1 - E.outQuad(clamp01((now - ring.leanT0) / T.leanBackMs)));
        ring.tremble = warn ? this.fx.range(-0.5, 0.5) : 0;
        if (this.mode === 'attract') ring.attract += dt * (r % 2 ? -1 : 1) * (6 + r * 3);
        if (this.gameOverT0) {
          const k = 1 - E.outQuad(clamp01((now - this.gameOverT0) / T.goSpinStop));
          ring.spin += ring.spinVel * k * dt;
        }
        ring.gems.forEach((g, l) => {
          if (g.state === 'flash' && now - g.flashT0 >= T.shatterAt) {
            g.state = 'hidden';
            const [x, y] = this.polar(this.bands[r].mid, this.gemAngle(r, l, now));
            this.splat(x, y, PALETTE[g.show], 1);
          }
          if (g.spawnAt && now >= g.spawnAt && g.state !== 'flash') {
            g.state = 'spawn'; g.spawnT0 = g.spawnAt; g.spawnAt = 0; g.show = g.colour;
            const [x, y] = this.polar(this.coreR, this.gemAngle(r, l, now));
            for (let i = 0; i < 3; i++) this.particles.push(this.mkP('dot', x, y, this.fx.range(-40, 40), this.fx.range(-40, 40), PALETTE[g.colour], 300, 1.8, 0));
            if (this.onPop) this.onPop(r);
          }
          if (g.state === 'spawn' && now - g.spawnT0 >= T.spawnMs) { g.state = 'idle'; g.inPlace = false; }
          if (g.pushFrom >= 0 && now - g.pushT0 >= T.pushMs) g.pushFrom = -1;
        });
      });
      if (this.tierSpin && now - this.tierSpin > T.tierSpinMs) this.tierSpin = null;

      // game over: jellies detach and fall
      if (this.gameOverT0 && !this.dropped && now - this.gameOverT0 >= T.goDrop) {
        this.dropped = true;
        this.rings.forEach((ring, r) => ring.gems.forEach((g, l) => {
          if (g.state === 'hidden' || !g.show) return;
          const [x, y] = this.polar(this.bands[r].mid, this.gemAngle(r, l, now));
          const p = this.mkP('blob', x, y, this.fx.range(-90, 90) + (x - this.cx) * 0.6, this.fx.range(-260, -60), PALETTE[g.show], 1600, this.bw * 0.3, 900);
          p.drag = 0.995; p.grey = true;
          this.particles.push(p);
          g.state = 'hidden';
        }));
        for (let i = 0; i < 50; i++) {
          const a = this.fx.range(0, 360);
          const sp = this.fx.range(100, 420);
          this.particles.push(this.mkP('dot', this.cx, this.cy, Math.sin(a * DEG) * sp, -Math.cos(a * DEG) * sp, '#ffffff', 700, 2.5, 0));
        }
      }

      if (warn && this.fx.float() < dt * 18) {
        const a = this.fx.range(0, 360);
        const [x, y] = this.polar(this.coreR * 0.7, a);
        this.particles.push(this.mkP('ember', x, y, this.fx.range(-15, 15), this.fx.range(-70, -30), '#FF6A3D', 1100, this.fx.range(1.2, 2.6), -20));
      }

      for (let i = this.particles.length - 1; i >= 0; i--) {
        const p = this.particles[i];
        p.life -= dt * 1000;
        if (p.life <= 0) { this.particles.splice(i, 1); continue; }
        p.vy += p.g * dt; p.vx *= p.drag; p.vy *= p.drag;
        p.x += p.vx * dt; p.y += p.vy * dt; p.rot += p.vr * dt;
      }
      if (this.particles.length > 900) this.particles.splice(0, this.particles.length - 900);
      this.popups = this.popups.filter(p => now - p.t0 < T.popupMs);
      this.waves = this.waves.filter(w => now - w.t0 < w.dur);
      this.beams = this.beams.filter(b => now - b.t0 < 260);
      this.pDisplay += (this.pTarget - this.pDisplay) * Math.min(1, dt * 8);
      for (const b of this.bg) { b.y -= b.v * dt; if (b.y < -4) { b.y = this.H + 4; b.x = Math.random() * this.W; } }
    }

    // ------------------------------------------------ draw
    draw(now) {
      const ctx = this.ctx, W = this.W, H = this.H;
      ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      let g = ctx.createLinearGradient(0, 0, 0, H);
      g.addColorStop(0, '#1B1446'); g.addColorStop(1, '#07061A');
      ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = 'rgba(58,47,140,0.3)';
      for (const b of this.bg) { ctx.beginPath(); ctx.arc(b.x, b.y, b.r * (0.8 + 0.2 * Math.sin(now / 900 + b.ph)), 0, TAU); ctx.fill(); }
      if (!this.rings.length) return;

      ctx.save();
      if (this.shake) {
        const t = (now - this.shake.t0) / this.shake.dur;
        if (t < 1) { const a = this.shake.amp * (1 - t); ctx.translate(this.fx.range(-a, a), this.fx.range(-a, a)); } else this.shake = null;
      }
      const goK = this.gameOverT0 ? clamp01((now - this.gameOverT0) / this.T.goDesat) : 0;

      this.drawTooth(ctx);
      for (let r = 0; r < this.R; r++) this.drawRing(ctx, r, now, goK);
      this.drawBeamsUnder(ctx, now);
      for (let r = 0; r < this.R; r++) this.drawJellies(ctx, r, now, goK);
      for (let r = 0; r < this.R; r++) this.drawDividers(ctx, r, now);
      this.drawHint(ctx, now);
      this.drawWaves(ctx, now);
      this.drawCore(ctx, now);
      this.drawParticles(ctx, now, goK);
      this.drawPopups(ctx, now);
      if (this.fingerHint && this.mode === 'playing' && !this.gameOverT0) this.drawFinger(ctx, now);
      ctx.restore();

      g = ctx.createRadialGradient(W / 2, H * 0.5, Math.min(W, H) * 0.35, W / 2, H * 0.5, Math.max(W, H) * 0.75);
      g.addColorStop(0, 'rgba(7,6,26,0)'); g.addColorStop(1, 'rgba(7,6,26,0.55)');
      ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    }

    drawTooth(ctx) {
      const outer = this.bands[this.R - 1].outer + 2;
      const [x, y] = this.polar(outer + 3, 0);
      ctx.fillStyle = '#e8ebf3';
      ctx.beginPath(); ctx.moveTo(x - 6, y - 9); ctx.lineTo(x + 6, y - 9); ctx.lineTo(x, y); ctx.closePath(); ctx.fill();
    }

    /** chrome ring: rims + dark groove (jellies fill the groove) */
    drawRing(ctx, r, now, goK) {
      const b = this.bands[r], cx = this.cx, cy = this.cy;
      const inner = b.inner + 1, outer = b.outer - 1, rim = this.rim;
      ctx.save();
      ctx.beginPath(); ctx.arc(cx, cy, outer, 0, TAU); ctx.arc(cx, cy, inner, 0, TAU, true);
      ctx.fillStyle = this.chromeGrad; ctx.fill();
      ctx.beginPath(); ctx.arc(cx, cy, outer - rim, 0, TAU); ctx.arc(cx, cy, inner + rim, 0, TAU, true);
      ctx.fillStyle = '#0c0920'; ctx.fill();
      ctx.lineWidth = 1;
      ctx.strokeStyle = 'rgba(255,255,255,0.6)'; ctx.beginPath(); ctx.arc(cx, cy, outer - 0.5, 0, TAU); ctx.stroke();
      ctx.strokeStyle = 'rgba(0,0,0,0.5)'; ctx.beginPath(); ctx.arc(cx, cy, inner + 0.5, 0, TAU); ctx.stroke();
      if (r === this.selectedRing && this.mode === 'playing') {
        ctx.strokeStyle = 'rgba(255,255,255,0.5)'; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(cx, cy, outer + 1.5, 0, TAU); ctx.stroke();
      }
      if (goK > 0) {
        ctx.beginPath(); ctx.arc(cx, cy, outer, 0, TAU); ctx.arc(cx, cy, inner, 0, TAU, true);
        ctx.fillStyle = `rgba(30,28,40,${0.45 * goK})`; ctx.fill();
      }
      ctx.restore();
    }

    /** chrome spokes between segments, rotating with the ring (drawn over jelly edges) */
    drawDividers(ctx, r, now) {
      const b = this.bands[r], cx = this.cx, cy = this.cy;
      const a0 = this.ringAngle(r, now);
      ctx.save(); ctx.lineCap = 'round';
      for (let l = 0; l < this.S; l++) {
        const a = (a0 + l * 45 + 22.5) * DEG, s = Math.sin(a), c = Math.cos(a);
        const x0 = cx + s * (b.inner + 1), y0 = cy - c * (b.inner + 1), x1 = cx + s * (b.outer - 1), y1 = cy - c * (b.outer - 1);
        ctx.strokeStyle = 'rgba(20,16,40,0.9)'; ctx.lineWidth = 4;
        ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke();
        ctx.strokeStyle = 'rgba(214,218,232,0.85)'; ctx.lineWidth = 1.6;
        ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke();
      }
      ctx.restore();
    }

    drawJellies(ctx, r, now, goK) {
      const T = this.T, ring = this.rings[r], band = this.bands[r];
      const jig = now - ring.jiggleT0;
      const jiggle = jig < 700 ? Math.exp(-jig / 170) * Math.sin(jig / 30) : 0;
      ring.gems.forEach((g, l) => {
        if (g.state === 'hidden' || !g.show) return;
        let angle = this.gemAngle(r, l, now);
        let j0 = band.j0, j1 = band.j1;
        let sTan = 1, sRad = 1, emission = 1, radShift = 0;
        // tide push: slide outward from the previous ring
        if (g.pushFrom >= 0) {
          const src = this.bands[g.pushFrom];
          const k = now < g.pushT0 ? 0 : E.outBack(clamp01((now - g.pushT0) / T.pushMs), 1.2);
          j0 = src.j0 + (band.j0 - src.j0) * k; j1 = src.j1 + (band.j1 - src.j1) * k;
          const lsrc = mod(Math.round((angle - this.ringAngle(g.pushFrom, now)) / 45), this.S);
          const srcAngle = this.ringAngle(g.pushFrom, now) + lsrc * 45;
          angle = srcAngle + wrap180(angle - srcAngle) * k;
        }
        if (g.state === 'flash') {
          const t = now - g.flashT0;
          emission = 1 + 3 * clamp01(t / T.flashMs);
          const sw = 0.1 * E.outQuad(clamp01(t / T.shatterAt));
          sTan += sw; sRad += sw;
        } else if (g.state === 'spawn') {
          const t = clamp01((now - g.spawnT0) / T.spawnMs);
          const s = Math.max(0.05, E.outElastic(t));
          sTan *= s; sRad *= s;
          if (!g.inPlace) radShift = -((j0 + j1) / 2 - this.coreR) * (1 - E.outCubic(t));
        }
        // jelly wobble: jiggle after the ring turns, plus gentle idle breathing
        const wob = jiggle * 0.07 * (0.8 + 0.4 * Math.sin(g.phase));
        sTan *= 1 + wob; sRad *= 1 - wob * 0.7;
        sRad *= 1 + 0.015 * Math.sin(now / 650 + g.phase);
        const nt = (now - g.nearT0) / T.nearMs;
        if (nt >= 0 && nt < 1) emission = Math.max(emission, 1 + 0.6 * Math.sin(Math.PI * nt));
        this.drawJelly(ctx, g.show, j0 + radShift, j1 + radShift, angle, sTan, sRad, emission, goK);
      });
    }

    /** one jelly: rounded annular sector filling the segment between chrome borders */
    drawJelly(ctx, colour, j0, j1, angleDeg, sTan, sRad, emission, greyK) {
      const cx = this.cx, cy = this.cy;
      const rm = (j0 + j1) / 2, th = (j1 - j0);
      const halfDeg = 22.5 - (2.5 / rm) / DEG; // leave room for the divider
      const cr = Math.min(th * 0.28, rm * halfDeg * DEG * 0.45); // corner radius
      // shrink by corner radius; stroke with 2*cr round joins = rounded sector
      const r0 = rm - (th / 2) * sRad + cr, r1 = rm + (th / 2) * sRad - cr;
      const half = Math.max(0.001, (halfDeg * DEG) * sTan - cr / rm);
      if (r1 <= r0) return;
      const a = (angleDeg - 90) * DEG;
      let base = hexRgb(PALETTE[colour] || '#888888');
      if (greyK > 0) base = mix(base, toGrey(base), greyK);
      const isClog = colour === CLOG;
      if (emission > 1) base = mix(base, [255, 255, 255], clamp01((emission - 1) / 6));

      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, r1, a - half, a + half);
      ctx.arc(cx, cy, r0, a + half, a - half, true);
      ctx.closePath();
      const g = ctx.createRadialGradient(cx, cy, rm - th / 2, cx, cy, rm + th / 2);
      g.addColorStop(0, rgba(mix(base, [0, 0, 0], 0.42)));
      g.addColorStop(0.35, rgba(base));
      g.addColorStop(0.78, rgba(mix(base, [255, 255, 255], isClog ? 0.08 : 0.22)));
      g.addColorStop(1, rgba(mix(base, [0, 0, 0], 0.25)));
      ctx.fillStyle = g; ctx.strokeStyle = g;
      ctx.lineJoin = 'round'; ctx.lineWidth = cr * 2;
      ctx.fill(); ctx.stroke();

      // translucent inner glow + rim
      ctx.globalCompositeOperation = 'lighter';
      ctx.lineWidth = Math.max(1, cr * 0.5);
      ctx.strokeStyle = rgba(base, 0.25);
      ctx.stroke();
      ctx.globalCompositeOperation = 'source-over';

      // gloss: soft arc near the outer edge + specular dot
      const gr = rm + (th / 2) * sRad * 0.55;
      ctx.lineCap = 'round';
      ctx.strokeStyle = `rgba(255,255,255,${isClog ? 0.12 : 0.42})`;
      ctx.lineWidth = Math.max(1.5, th * 0.1);
      ctx.beginPath(); ctx.arc(cx, cy, gr, a - half * 0.75, a + half * 0.15); ctx.stroke();
      const sa = a - half * 0.82;
      ctx.fillStyle = `rgba(255,255,255,${isClog ? 0.15 : 0.6})`;
      ctx.beginPath(); ctx.arc(cx + Math.cos(sa) * gr, cy + Math.sin(sa) * gr, Math.max(1.2, th * 0.07), 0, TAU); ctx.fill();

      // clog: cracks
      const mx = cx + Math.cos(a) * rm, my = cy + Math.sin(a) * rm;
      if (isClog) {
        ctx.strokeStyle = 'rgba(15,10,30,0.55)'; ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.moveTo(mx - th * 0.35, my - th * 0.1); ctx.lineTo(mx - th * 0.05, my + th * 0.05); ctx.lineTo(mx + th * 0.1, my - th * 0.25);
        ctx.moveTo(mx - th * 0.05, my + th * 0.05); ctx.lineTo(mx + th * 0.05, my + th * 0.3);
        ctx.stroke();
      }

      // embossed shape icon (colour-blind support)
      const s = th * 0.3 * Math.min(sTan, sRad);
      ctx.translate(mx, my);
      ctx.save(); ctx.translate(s * 0.12, s * 0.16); shapePath(ctx, SHAPES[colour], s); ctx.fillStyle = 'rgba(0,0,0,0.28)'; ctx.fill(); ctx.restore();
      shapePath(ctx, SHAPES[colour], s);
      if (this.boldShapes) {
        ctx.fillStyle = 'rgba(255,255,255,0.95)'; ctx.fill();
        ctx.lineWidth = Math.max(1, s * 0.22); ctx.strokeStyle = 'rgba(10,6,30,0.75)'; ctx.stroke();
      } else {
        ctx.fillStyle = rgba(mix(base, [255, 255, 255], isClog ? 0.3 : 0.65), 0.95); ctx.fill();
      }
      ctx.restore();

      if (emission > 1.01) {
        ctx.save(); ctx.globalCompositeOperation = 'lighter';
        const rg = ctx.createRadialGradient(mx, my, 0, mx, my, th * 1.1);
        rg.addColorStop(0, rgba(base, 0.6 * clamp01((emission - 1) / 3))); rg.addColorStop(1, rgba(base, 0));
        ctx.fillStyle = rg; ctx.beginPath(); ctx.arc(mx, my, th * 1.1, 0, TAU); ctx.fill();
        ctx.restore();
      }
    }

    drawBeamsUnder(ctx, now) {
      if (!this.beams.length) return;
      ctx.save(); ctx.globalCompositeOperation = 'lighter';
      for (const b of this.beams) {
        const t = (now - b.t0) / 260;
        const a = b.w * 45;
        const [x0, y0] = this.polar(this.coreR, a), [x1, y1] = this.polar(this.bands[this.R - 1].outer + 6, a);
        ctx.strokeStyle = rgba(hexRgb(PALETTE[b.colour]), 0.9 * (1 - t));
        ctx.lineWidth = this.gemR * 1.6 * (1 - t * 0.5); ctx.lineCap = 'round';
        ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke();
      }
      ctx.restore();
    }

    drawWaves(ctx, now) {
      ctx.save(); ctx.globalCompositeOperation = 'lighter';
      for (const w of this.waves) {
        const t = (now - w.t0) / w.dur;
        if (w.kind === 'shimmer') {
          const a = w.w * 45;
          const [x0, y0] = this.polar(this.bands[0].inner, a), [x1, y1] = this.polar(this.bands[this.R - 1].outer, a);
          const g = ctx.createLinearGradient(x0, y0, x1, y1);
          const p = clamp01(t);
          g.addColorStop(Math.max(0, p - 0.25), 'rgba(255,255,255,0)');
          g.addColorStop(p, rgba(hexRgb(w.colour), 0.5));
          g.addColorStop(Math.min(1, p + 0.01), 'rgba(255,255,255,0)');
          ctx.strokeStyle = g; ctx.lineWidth = 3;
          ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke();
        } else if (w.kind === 'shock') {
          const rad = this.coreR + (this.Rout * 1.6) * E.outCubic(t);
          ctx.strokeStyle = rgba(hexRgb(w.colour), 0.6 * (1 - t)); ctx.lineWidth = 6 * (1 - t) + 1;
          ctx.beginPath(); ctx.arc(this.cx, this.cy, rad, 0, TAU); ctx.stroke();
        }
      }
      ctx.restore();
    }

    drawCore(ctx, now) {
      const cx = this.cx, cy = this.cy, p = clamp01(this.pDisplay / 100);
      let col = mix(CORE_CALM, CORE_HOT, p);
      let scale = 1;
      const pt = (now - this.corePulseT0) / this.T.corePulseMs;
      if (pt >= 0 && pt < 1) scale += 0.15 * Math.sin(Math.PI * pt);
      const tp = (now - this.tidePulseT0) / 350;
      if (tp >= 0 && tp < 1) scale += 0.25 * Math.sin(Math.PI * tp);
      let flareWhite = 0;
      if (this.gameOverT0) { const t = (now - this.gameOverT0) / 600; flareWhite = t < 1 ? Math.sin(Math.PI * clamp01(t)) : 0; scale += flareWhite * 0.6; }
      if (this.mode === 'attract') scale *= 1 + 0.04 * Math.sin(now / 500);
      if (p >= 0.8 && !this.gameOverT0) scale *= 1 + 0.03 * Math.sin(now / 800 * TAU);
      col = mix(col, [255, 255, 255], flareWhite);
      const R = this.coreR * scale;
      const glowR = R * (2.0 + p * 1.4);
      ctx.save(); ctx.globalCompositeOperation = 'lighter';
      let g = ctx.createRadialGradient(cx, cy, R * 0.3, cx, cy, glowR);
      g.addColorStop(0, rgba(col, 0.55 + 0.35 * p)); g.addColorStop(1, rgba(col, 0));
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(cx, cy, glowR, 0, TAU); ctx.fill();
      if (this.coreFlare) {
        const t = (now - this.coreFlare.t0) / this.T.comboMs;
        if (t < 1) {
          const fr = R * (1.2 + 2.5 * E.outCubic(t));
          g = ctx.createRadialGradient(cx, cy, R * 0.5, cx, cy, fr);
          g.addColorStop(0, rgba(hexRgb(this.coreFlare.colour), 0.8 * (1 - t))); g.addColorStop(1, rgba(hexRgb(this.coreFlare.colour), 0));
          ctx.fillStyle = g; ctx.beginPath(); ctx.arc(cx, cy, fr, 0, TAU); ctx.fill();
        } else this.coreFlare = null;
      }
      ctx.restore();
      g = ctx.createRadialGradient(cx - R * 0.25, cy - R * 0.3, R * 0.05, cx, cy, R);
      g.addColorStop(0, '#ffffff'); g.addColorStop(0.55, rgba(col)); g.addColorStop(1, rgba(mix(col, [0, 0, 0], 0.35)));
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(cx, cy, R * 0.82, 0, TAU); ctx.fill();

      if (this.mode !== 'playing') return;
      // pressure arc gauge
      const gr = this.coreR + this.Rout * 0.025;
      ctx.lineCap = 'round';
      ctx.strokeStyle = 'rgba(255,255,255,0.1)'; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.arc(cx, cy, gr, 0, TAU); ctx.stroke();
      if (p > 0.002) {
        ctx.strokeStyle = p >= 0.8 ? `rgba(255,74,61,${0.75 + 0.25 * Math.sin(now / 120)})` : rgba(mix('#9fd8ff', CORE_HOT, p));
        ctx.beginPath(); ctx.arc(cx, cy, gr, -Math.PI / 2, -Math.PI / 2 + p * TAU); ctx.stroke();
      }
      // chain window ring
      if (this.chain >= 1 && this.chainLeft > 0) {
        const cr = gr + this.Rout * 0.035;
        ctx.strokeStyle = 'rgba(255,211,77,0.9)'; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(cx, cy, cr, -Math.PI / 2, -Math.PI / 2 + (this.chainLeft / this.comboWindow) * TAU); ctx.stroke();
      }
      // tide countdown pips inside the core edge (filled = moves left before the next push)
      if (this.tideEvery > 0 && !this.gameOverT0) {
        const n = this.tideEvery, pr = this.coreR * 0.62;
        const urgent = this.tideLeft <= 1;
        for (let i = 0; i < n; i++) {
          const a = -Math.PI / 2 + (i / n) * TAU;
          const on = i < this.tideLeft;
          const rad = Math.max(1.4, this.coreR * 0.07) * (urgent && on ? 1 + 0.35 * (0.5 + 0.5 * Math.sin(now / 90)) : 1);
          ctx.fillStyle = on ? (urgent ? 'rgba(40,120,255,0.95)' : 'rgba(30,40,90,0.75)') : 'rgba(30,40,90,0.15)';
          ctx.beginPath(); ctx.arc(cx + Math.cos(a) * pr, cy + Math.sin(a) * pr, rad, 0, TAU); ctx.fill();
        }
      }
      if (this.chain >= 2 && this.chainLeft > 0) {
        const t = clamp01((now - this.chainPunchT0) / 250);
        const s = 1 + 0.4 * (1 - E.outQuad(t));
        ctx.save(); ctx.translate(cx, cy); ctx.scale(s, s);
        ctx.font = `800 ${Math.round(this.coreR * 0.5)}px ui-rounded, "Segoe UI", system-ui, sans-serif`;
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillStyle = 'rgba(20,10,40,0.85)';
        ctx.fillText('×' + this.comboMult.toFixed(1), 0, 1);
        ctx.restore();
      }
    }

    drawParticles(ctx, now, goK) {
      ctx.save();
      for (const p of this.particles) {
        const k = p.life / p.max;
        if (p.kind === 'blob') {
          let c = hexRgb(p.colour);
          if (p.grey && goK > 0) c = mix(c, toGrey(c), goK);
          ctx.globalCompositeOperation = 'source-over';
          ctx.globalAlpha = Math.min(1, k * 2.5);
          const sz = p.size * (0.6 + 0.4 * k);
          ctx.fillStyle = rgba(c);
          ctx.beginPath(); ctx.ellipse(p.x, p.y, sz * 1.08, sz * 0.92, p.rot, 0, TAU); ctx.fill();
          ctx.fillStyle = 'rgba(255,255,255,0.55)';
          ctx.beginPath(); ctx.arc(p.x - sz * 0.35, p.y - sz * 0.35, sz * 0.28, 0, TAU); ctx.fill();
          continue;
        }
        ctx.globalCompositeOperation = p.kind === 'confetti' ? 'source-over' : 'lighter';
        if (p.kind === 'spark') {
          ctx.globalAlpha = k; ctx.strokeStyle = p.colour; ctx.lineWidth = p.size;
          ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(p.x - p.vx * 0.03, p.y - p.vy * 0.03); ctx.stroke();
        } else if (p.kind === 'flash') {
          ctx.globalAlpha = k;
          const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.size);
          g.addColorStop(0, 'rgba(255,255,255,0.9)'); g.addColorStop(0.4, rgba(hexRgb(p.colour), 0.6)); g.addColorStop(1, rgba(hexRgb(p.colour), 0));
          ctx.fillStyle = g; ctx.beginPath(); ctx.arc(p.x, p.y, p.size, 0, TAU); ctx.fill();
        } else if (p.kind === 'confetti') {
          ctx.globalAlpha = Math.min(1, k * 3); ctx.fillStyle = p.colour;
          ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.rot); ctx.scale(1, Math.abs(Math.sin(p.rot * 2)) + 0.2);
          ctx.fillRect(-p.size / 2, -p.size / 4, p.size, p.size / 2); ctx.restore();
        } else {
          ctx.globalAlpha = k; ctx.fillStyle = p.colour;
          ctx.beginPath(); ctx.arc(p.x, p.y, p.size * (0.5 + 0.5 * k), 0, TAU); ctx.fill();
        }
      }
      ctx.restore();
    }

    drawPopups(ctx, now) {
      for (const p of this.popups) {
        const t = now - p.t0;
        if (t < 0) continue;
        const k = t / this.T.popupMs;
        const y = p.y - this.Rout * 0.2 * E.outCubic(clamp01(k));
        const s = 1.3 - 0.3 * E.outQuad(clamp01(t / 150));
        const alpha = k > (400 / 600) ? 1 - (k - 400 / 600) / (200 / 600) : 1;
        ctx.save(); ctx.translate(p.x, y); ctx.scale(s, s); ctx.globalAlpha = clamp01(alpha);
        ctx.font = `900 ${Math.round(this.Rout * 0.13)}px ui-rounded, "Segoe UI", system-ui, sans-serif`;
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.lineWidth = 4; ctx.strokeStyle = 'rgba(10,6,30,0.8)'; ctx.strokeText(p.text, 0, 0);
        ctx.fillStyle = '#fff'; ctx.fillText(p.text, 0, 0);
        ctx.restore();
      }
    }

    drawHint(ctx, now) {
      const h = this.hint;
      if (!h || this.mode !== 'playing') return;
      const pulse = 0.5 + 0.5 * Math.sin((now - h.t0) / 180);
      const mid = this.bands[h.r].mid;
      const a0 = ((h.w - h.d) * 45 - 90) * DEG, a1 = (h.w * 45 - 90) * DEG;
      ctx.save();
      ctx.strokeStyle = `rgba(255,255,255,${0.45 + 0.45 * pulse})`;
      ctx.lineWidth = this.bw * 0.16; ctx.lineCap = 'round';
      ctx.beginPath(); ctx.arc(this.cx, this.cy, mid, Math.min(a0, a1), Math.max(a0, a1)); ctx.stroke();
      const ah = a1, ex = this.cx + Math.cos(ah) * mid, ey = this.cy + Math.sin(ah) * mid;
      const tx = -Math.sin(ah) * h.d, ty = Math.cos(ah) * h.d;
      const nx = Math.cos(ah), ny = Math.sin(ah), s = this.bw * 0.4;
      ctx.fillStyle = ctx.strokeStyle;
      ctx.beginPath(); ctx.moveTo(ex + tx * s, ey + ty * s); ctx.lineTo(ex + nx * s * 0.6, ey + ny * s * 0.6); ctx.lineTo(ex - nx * s * 0.6, ey - ny * s * 0.6); ctx.closePath(); ctx.fill();
      ctx.restore();
    }

    drawFinger(ctx, now) {
      const r = this.R - 1, mid = this.bands[r].mid;
      const t = (now % 1700) / 1700;
      const k = E.inOutSine(clamp01(t / 0.8));
      const a = -40 + 80 * k;
      const alpha = t < 0.8 ? 1 : 1 - (t - 0.8) / 0.2;
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.strokeStyle = 'rgba(255,255,255,0.5)'; ctx.lineWidth = 4; ctx.lineCap = 'round';
      ctx.beginPath(); ctx.arc(this.cx, this.cy, mid, (-40 - 90) * DEG, (a - 90) * DEG); ctx.stroke();
      const [x, y] = this.polar(mid, a);
      ctx.fillStyle = 'rgba(255,255,255,0.85)';
      ctx.beginPath(); ctx.arc(x, y, this.bw * 0.32, 0, TAU); ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.4)'; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(x, y, this.bw * 0.5, 0, TAU); ctx.stroke();
      ctx.globalAlpha = 1;
      ctx.font = `700 ${Math.round(this.Rout * 0.09)}px ui-rounded, "Segoe UI", system-ui, sans-serif`;
      ctx.textAlign = 'center'; ctx.fillStyle = 'rgba(255,255,255,0.9)';
      ctx.fillText('Swipe to spin', this.cx, this.cy - this.Rout - this.Rout * 0.12);
      ctx.restore();
    }
  }

  root.ORView = { BoardView, PALETTE, SHAPES, TIMING };
})(window);
