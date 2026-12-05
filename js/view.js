/*
 * Orbit Rings — BoardView (Canvas 2D). Driven only by StepResult commands; never mutates the model.
 * Implements the GDD §6 feel spec and §7 palette with 2D stand-ins for the URP materials.
 */
(function (root) {
  'use strict';
  const Core = root.ORCore;
  const mod = Core.mod;

  const PALETTE = { 1: '#FF2E88', 2: '#A6FF2E', 3: '#FF8A1F', 4: '#2EC8FF', 5: '#A64DFF' };
  const SHAPES = { 1: 'circle', 2: 'triangle', 3: 'square', 4: 'diamond', 5: 'hexagon' };
  const CORE_CALM = '#E8F6FF', CORE_HOT = '#FF4A3D';

  const TIMING = {
    rotateMs: 90, overshoot: 1.15, leanBackMs: 120,
    flashMs: 60, shatterAt: 120, refillAt: 160, refillStagger: 40, spawnMs: 140,
    nearMs: 300, popupMs: 600, corePulseMs: 200, comboMs: 400, tierSpinMs: 900,
    goDesat: 600, goDrop: 600, goSpinStop: 1400,
  };

  // ---------------------------------------------------------------- helpers
  const clamp01 = t => (t < 0 ? 0 : t > 1 ? 1 : t);
  const E = {
    outQuad: t => 1 - (1 - t) * (1 - t),
    outCubic: t => 1 - Math.pow(1 - t, 3),
    inOutCubic: t => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2),
    inOutSine: t => -(Math.cos(Math.PI * t) - 1) / 2,
    outBack: (t, s = 1.70158) => { const c = s + 1; return 1 + c * Math.pow(t - 1, 3) + s * Math.pow(t - 1, 2); },
  };
  const DEG = Math.PI / 180;
  function hexRgb(h) { const n = parseInt(h.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }
  function mix(a, b, t) {
    const A = typeof a === 'string' ? hexRgb(a) : a, B = typeof b === 'string' ? hexRgb(b) : b;
    return [A[0] + (B[0] - A[0]) * t, A[1] + (B[1] - A[1]) * t, A[2] + (B[2] - A[2]) * t];
  }
  const rgba = (c, a = 1) => `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${a})`;
  const grey = h => { const [r, g, b] = hexRgb(h); const l = 0.3 * r + 0.59 * g + 0.11 * b; return [l * 0.8, l * 0.8, l * 0.85]; };

  function shapePath(ctx, shape, s) {
    ctx.beginPath();
    const poly = (n, rad, rot, sx = 1) => {
      for (let i = 0; i < n; i++) {
        const a = rot + (i / n) * Math.PI * 2;
        const x = Math.cos(a) * rad * sx, y = Math.sin(a) * rad;
        i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
      }
      ctx.closePath();
    };
    switch (shape) {
      case 'circle': ctx.arc(0, 0, s * 0.82, 0, Math.PI * 2); break;
      case 'triangle': ctx.translate(0, s * 0.15); poly(3, s * 1.12, -Math.PI / 2); ctx.translate(0, -s * 0.15); break;
      case 'square': ctx.rect(-s * 0.74, -s * 0.74, s * 1.48, s * 1.48); break;
      case 'diamond': poly(4, s * 1.12, -Math.PI / 2, 0.78); break;
      case 'hexagon': poly(6, s * 1.0, 0); break;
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
      this.bg = [];
      this.mode = 'attract';
      this.boldShapes = false;
      this.hint = null;
      this.allHints = null;
      this.fingerHint = false;
      this.selectedRing = -1;
      this.pDisplay = 0; this.pTarget = 0;
      this.chain = 0; this.chainLeft = 0; this.comboWindow = 3; this.comboMult = 1;
      this.corePulseT0 = -1e9; this.coreFlare = null; this.chainPunchT0 = -1e9;
      this.shake = null; this.tierSpin = null; this.gameOverT0 = null;
      this.T = TIMING;
    }

    // ------------------------------------------------ layout (GDD §7.5 framing, adapted to 2D)
    resize() {
      const rect = this.canvas.getBoundingClientRect();
      this.dpr = Math.min(root.devicePixelRatio || 1, 2.5);
      this.W = rect.width; this.H = rect.height;
      this.canvas.width = Math.round(this.W * this.dpr);
      this.canvas.height = Math.round(this.H * this.dpr);
      this.computeLayout();
      this.buildSprites();
      this.bg = [];
      for (let i = 0; i < 70; i++) this.bg.push({ x: Math.random() * this.W, y: Math.random() * this.H, r: 0.6 + Math.random() * 1.8, v: 4 + Math.random() * 12, ph: Math.random() * 6.28 });
    }

    computeLayout() {
      const W = this.W, H = this.H, R = this.R;
      const D = Math.min(W, 0.58 * H);           // fit width, cap at 58% height
      const Rout = (D / 2) / 1.06;                // 6% margin
      const cx = W / 2, cy = H * 0.54;           // centre at 46% from bottom
      const coreR = Rout * 0.2;
      const start = coreR + Rout * 0.09;
      const bw = (Rout - start) / R;
      const bands = [];
      for (let r = 0; r < R; r++) bands.push({ inner: start + r * bw, outer: start + (r + 1) * bw, mid: start + (r + 0.5) * bw });
      Object.assign(this, { cx, cy, Rout, coreR, bands, bw, gemR: bw * 0.37 });
      this.inputLayout = { cx, cy, coreR, bands };
      const g = this.ctx.createLinearGradient(cx - Rout, cy - Rout, cx + Rout, cy + Rout);
      [[0, '#f6f8fd'], [0.16, '#8e94a8'], [0.3, '#eef1f8'], [0.46, '#5d6278'], [0.6, '#c8ccd8'], [0.78, '#3e4258'], [0.9, '#b3b8c9'], [1, '#6c7186']]
        .forEach(([o, c]) => g.addColorStop(o, c));
      this.chromeGrad = g;
    }

    buildSprites() {
      this.spriteGemR = this.gemR;
      this.sprites = {}; this.greySprites = {};
      for (let c = 1; c <= 5; c++) {
        this.sprites[c] = this.renderGem(PALETTE[c], SHAPES[c]);
        this.greySprites[c] = this.renderGem(grey(PALETTE[c]), SHAPES[c]);
      }
    }

    renderGem(base, shape) {
      const R = this.gemR, dpr = this.dpr, ext = R * 1.75;
      const cv = document.createElement('canvas');
      cv.width = cv.height = Math.ceil(ext * 2 * dpr);
      const g = cv.getContext('2d');
      g.scale(dpr, dpr); g.translate(ext, ext);
      const B = typeof base === 'string' ? hexRgb(base) : base;
      // emission glow (bloom stand-in)
      let rg = g.createRadialGradient(0, 0, R * 0.6, 0, 0, ext);
      rg.addColorStop(0, rgba(B, 0.5)); rg.addColorStop(1, rgba(B, 0));
      g.fillStyle = rg; g.beginPath(); g.arc(0, 0, ext, 0, Math.PI * 2); g.fill();
      // body
      rg = g.createRadialGradient(-R * 0.35, -R * 0.4, R * 0.05, 0, 0, R);
      rg.addColorStop(0, rgba(mix(B, [255, 255, 255], 0.6)));
      rg.addColorStop(0.45, rgba(B));
      rg.addColorStop(1, rgba(mix(B, [0, 0, 0], 0.5)));
      g.fillStyle = rg; g.beginPath(); g.arc(0, 0, R, 0, Math.PI * 2); g.fill();
      // facet ring
      g.strokeStyle = rgba(mix(B, [255, 255, 255], 0.3), 0.55); g.lineWidth = R * 0.07;
      g.beginPath(); g.arc(0, 0, R * 0.8, 0, Math.PI * 2); g.stroke();
      // embossed icon
      const s = R * 0.42;
      g.save(); g.translate(R * 0.04, R * 0.06); shapePath(g, shape, s); g.fillStyle = 'rgba(0,0,0,0.3)'; g.fill(); g.restore();
      g.save(); shapePath(g, shape, s);
      if (this.boldShapes) {
        g.fillStyle = 'rgba(255,255,255,0.95)'; g.fill();
        g.lineWidth = R * 0.09; g.strokeStyle = 'rgba(10,6,30,0.75)'; g.stroke();
      } else {
        g.fillStyle = rgba(mix(B, [255, 255, 255], 0.5), 0.8); g.fill();
      }
      g.restore();
      // specular
      g.save(); g.translate(-R * 0.33, -R * 0.45); g.rotate(-0.5); g.scale(1, 0.5);
      rg = g.createRadialGradient(0, 0, 0, 0, 0, R * 0.42);
      rg.addColorStop(0, 'rgba(255,255,255,0.75)'); rg.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = rg; g.beginPath(); g.arc(0, 0, R * 0.42, 0, Math.PI * 2); g.fill(); g.restore();
      g.strokeStyle = 'rgba(255,255,255,0.25)'; g.lineWidth = 1;
      g.beginPath(); g.arc(0, 0, R - 0.5, 0, Math.PI * 2); g.stroke();
      cv.ext = ext;
      return cv;
    }

    setBoldShapes(on) { this.boldShapes = on; if (this.gemR) this.buildSprites(); }

    // ------------------------------------------------ model -> view
    build(board, mode) {
      this.R = board.R; this.S = board.S;
      this.computeLayout();
      if (this.spriteGemR !== this.gemR) this.buildSprites();
      this.rings = [];
      for (let r = 0; r < this.R; r++) {
        const off = board.offset[r];
        const gems = [];
        for (let l = 0; l < this.S; l++) {
          const c = board.get(r, mod(l + off, this.S));
          gems.push({ colour: c, show: c, state: 'idle', flashT0: 0, spawnAt: 0, spawnT0: 0, nearT0: -1e9 });
        }
        this.rings.push({ from: off * 45, to: off * 45, t0: -1e9, lean: 0, leanTarget: 0, dragging: false, leanFrom: 0, leanT0: -1e9, tremble: 0, attract: 0, spin: 0, spinVel: 0 });
        this.rings[r].gems = gems;
      }
      this.particles = []; this.popups = []; this.waves = []; this.beams = [];
      this.hint = null; this.tierSpin = null; this.gameOverT0 = null; this.shake = null; this.coreFlare = null;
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

    setLean(r, deg) { const ring = this.rings[r]; if (!ring) return; ring.dragging = true; ring.leanTarget = deg; }
    releaseLean(r, now) { const ring = this.rings[r]; if (!ring) return; ring.dragging = false; ring.leanFrom = ring.lean; ring.leanT0 = now; }

    play(res, now) {
      const S = this.S, R = this.R;
      // rotation: retarget from the current visual angle, never snap
      const ring = this.rings[res.ring];
      ring.from = this.baseAngle(ring, now);
      ring.to = res.offsets[res.ring] * 45;
      ring.t0 = now;
      // sparks at the chrome tooth (12 o'clock)
      const b = this.bands[res.ring];
      const n = 2 + (this.fx.float() < 0.5 ? 1 : 0);
      for (let i = 0; i < n; i++) {
        const [x, y] = this.polar(b.outer, 0);
        this.spark(x, y, (res.dir > 0 ? -1 : 1) * this.fx.range(60, 160), this.fx.range(-120, -20), '#fff6d0');
      }
      this.hint = null;

      const colAt = (r, w) => this.rings[r].gems[mod(w - res.offsets[r], S)];

      if (res.matched.length) {
        let px = 0, py = 0;
        for (const m of res.matched) {
          for (let r = 0; r < R; r++) {
            const g = colAt(r, m.w);
            g.show = m.colour; g.state = 'flash'; g.flashT0 = now; g.spawnAt = 0;
          }
          this.beams.push({ w: m.w, colour: m.colour, t0: now });
          const [x, y] = this.polar(this.bands[R - 1].outer + this.bw * 0.3, m.w * 45);
          px += x; py += y;
        }
        px /= res.matched.length; py /= res.matched.length;
        this.popups.push({ text: '+' + res.scoreDelta, x: px, y: py, t0: now + this.T.shatterAt, colour: PALETTE[res.matched[0].colour] });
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
          const g = colAt(r, f.w);
          g.colour = f.colours[r];
          g.spawnAt = now + this.T.refillAt + this.T.refillStagger * r;
        }
      }
      for (const nm of res.nearMisses) {
        for (let r = 0; r < R; r++) if (r !== nm.odd) colAt(r, nm.w).nearT0 = now;
        this.waves.push({ kind: 'shimmer', w: nm.w, colour: PALETTE[nm.colour], t0: now, dur: this.T.nearMs });
      }
      if (res.tierChanged) {
        this.tierSpin = now;
        this.waves.push({ kind: 'shock', t0: now, dur: 900, colour: '#ffffff' });
      }
      this.pTarget = res.pAfter;
      this.chain = res.chain; this.chainLeft = res.chainLeft; this.comboMult = res.comboMult;
    }

    /** debug assertion: every GemView colour id equals the model */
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
    shatter(x, y, colour, dirDeg) {
      const u = this.Rout / 3; // GDD units -> px
      const n = 12 + this.fx.int(5);
      for (let i = 0; i < n; i++) {
        const a = (dirDeg + this.fx.range(-80, 80)) * DEG;
        const sp = this.fx.range(4, 7) * u * this.fx.range(0.5, 1);
        const p = this.mkP('shard', x, y, Math.sin(a) * sp, -Math.cos(a) * sp, colour, 600, this.fx.range(2, 5.5), u * 3);
        p.drag = 0.94;
        this.particles.push(p);
      }
      this.particles.push(this.mkP('flash', x, y, 0, 0, colour, 180, this.gemR * 2.2, 0));
    }

    // ------------------------------------------------ update
    update(now, dt) {
      const T = this.T, S = this.S;
      const warn = this.mode === 'playing' && this.pDisplay >= 80 && !this.gameOverT0;
      this.rings.forEach((ring, r) => {
        if (ring.dragging) ring.lean += (ring.leanTarget - ring.lean) * Math.min(1, dt * 30);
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
            const a = this.gemAngle(r, l, now);
            const [x, y] = this.polar(this.bands[r].mid, a);
            this.shatter(x, y, PALETTE[g.show], a);
          }
          if (g.spawnAt && now >= g.spawnAt && g.state !== 'flash') {
            g.state = 'spawn'; g.spawnT0 = g.spawnAt; g.spawnAt = 0; g.show = g.colour;
            const [x, y] = this.polar(this.coreR, this.gemAngle(r, l, now));
            for (let i = 0; i < 3; i++) this.particles.push(this.mkP('dot', x, y, this.fx.range(-40, 40), this.fx.range(-40, 40), PALETTE[g.colour], 300, 1.8, 0));
            if (this.onPop) this.onPop(r);
          }
          if (g.state === 'spawn' && now - g.spawnT0 >= T.spawnMs) g.state = 'idle';
        });
      });
      if (this.tierSpin && now - this.tierSpin > T.tierSpinMs) this.tierSpin = null;

      // game over: gems detach and fall
      if (this.gameOverT0 && !this.dropped && now - this.gameOverT0 >= T.goDrop) {
        this.dropped = true;
        this.rings.forEach((ring, r) => ring.gems.forEach((g, l) => {
          if (g.state === 'hidden') return;
          const [x, y] = this.polar(this.bands[r].mid, this.gemAngle(r, l, now));
          const p = this.mkP('gem', x, y, this.fx.range(-90, 90) + (x - this.cx) * 0.6, this.fx.range(-260, -60), g.show, 1600, 1, 900);
          p.drag = 0.995; p.vr = this.fx.range(-4, 4);
          this.particles.push(p);
          g.state = 'hidden';
        }));
        for (let i = 0; i < 50; i++) {
          const a = this.fx.range(0, 360);
          const sp = this.fx.range(100, 420);
          this.particles.push(this.mkP('dot', this.cx, this.cy, Math.sin(a * DEG) * sp, -Math.cos(a * DEG) * sp, '#ffffff', 700, 2.5, 0));
        }
      }
      if (!this.gameOverT0) this.dropped = false;

      // embers in warning state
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
      // background gradient + particle field
      let g = ctx.createLinearGradient(0, 0, 0, H);
      g.addColorStop(0, '#1B1446'); g.addColorStop(1, '#07061A');
      ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = 'rgba(58,47,140,0.3)';
      for (const b of this.bg) { ctx.beginPath(); ctx.arc(b.x, b.y, b.r * (0.8 + 0.2 * Math.sin(now / 900 + b.ph)), 0, 6.283); ctx.fill(); }
      if (!this.rings.length) return;

      ctx.save();
      if (this.shake) {
        const t = (now - this.shake.t0) / this.shake.dur;
        if (t < 1) { const a = this.shake.amp * (1 - t); ctx.translate(this.fx.range(-a, a), this.fx.range(-a, a)); } else this.shake = null;
      }
      const goK = this.gameOverT0 ? clamp01((now - this.gameOverT0) / this.T.goDesat) : 0;

      this.drawLanes(ctx, now);
      for (let r = 0; r < this.R; r++) this.drawRing(ctx, r, now, goK);
      this.drawHint(ctx, now);
      this.drawBeamsUnder(ctx, now);
      for (let r = 0; r < this.R; r++) this.drawGems(ctx, r, now, goK);
      this.drawWaves(ctx, now);
      this.drawCore(ctx, now);
      this.drawParticles(ctx, now, goK);
      this.drawPopups(ctx, now);
      if (this.fingerHint && this.mode === 'playing' && !this.gameOverT0) this.drawFinger(ctx, now);
      ctx.restore();

      // vignette
      g = ctx.createRadialGradient(W / 2, H * 0.5, Math.min(W, H) * 0.35, W / 2, H * 0.5, Math.max(W, H) * 0.75);
      g.addColorStop(0, 'rgba(7,6,26,0)'); g.addColorStop(1, 'rgba(7,6,26,0.55)');
      ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    }

    drawLanes(ctx, now) {
      const outer = this.bands[this.R - 1].outer + 2;
      ctx.save();
      for (let w = 0; w < this.S; w++) {
        const a0 = (w * 45 - 90 - 14) * DEG, a1 = (w * 45 - 90 + 14) * DEG;
        ctx.beginPath(); ctx.moveTo(this.cx, this.cy); ctx.arc(this.cx, this.cy, outer + this.bw * 0.35, a0, a1); ctx.closePath();
        const g = ctx.createRadialGradient(this.cx, this.cy, this.coreR, this.cx, this.cy, outer + this.bw * 0.35);
        g.addColorStop(0, 'rgba(160,150,255,0.0)'); g.addColorStop(0.5, 'rgba(160,150,255,0.05)'); g.addColorStop(1, 'rgba(160,150,255,0.1)');
        ctx.fillStyle = g; ctx.fill();
      }
      // fixed chrome tooth at 12 o'clock
      const [x, y] = this.polar(outer + 3, 0);
      ctx.fillStyle = '#e8ebf3';
      ctx.beginPath(); ctx.moveTo(x - 6, y - 9); ctx.lineTo(x + 6, y - 9); ctx.lineTo(x, y); ctx.closePath(); ctx.fill();
      ctx.restore();
    }

    drawRing(ctx, r, now, goK) {
      const b = this.bands[r], cx = this.cx, cy = this.cy;
      const inner = b.inner + 1.5, outer = b.outer - 1.5, bev = (outer - inner) * 0.16;
      const angle = this.ringAngle(r, now);
      ctx.save();
      // chrome body (reflection fixed in world space)
      ctx.beginPath(); ctx.arc(cx, cy, outer, 0, 6.2832); ctx.arc(cx, cy, inner, 0, 6.2832, true);
      ctx.fillStyle = this.chromeGrad; ctx.fill();
      // groove where gems sit
      ctx.beginPath(); ctx.arc(cx, cy, outer - bev, 0, 6.2832); ctx.arc(cx, cy, inner + bev, 0, 6.2832, true);
      const g = ctx.createRadialGradient(cx, cy, inner + bev, cx, cy, outer - bev);
      g.addColorStop(0, '#0f0b26'); g.addColorStop(0.5, '#231c48'); g.addColorStop(1, '#0f0b26');
      ctx.fillStyle = g; ctx.fill();
      // edges
      ctx.lineWidth = 1;
      ctx.strokeStyle = 'rgba(255,255,255,0.55)'; ctx.beginPath(); ctx.arc(cx, cy, outer - 0.5, 0, 6.2832); ctx.stroke();
      ctx.strokeStyle = 'rgba(0,0,0,0.5)'; ctx.beginPath(); ctx.arc(cx, cy, inner + 0.5, 0, 6.2832); ctx.stroke();
      // rotating notches between slots (makes rotation readable)
      ctx.strokeStyle = 'rgba(25,20,50,0.75)'; ctx.lineWidth = 2;
      for (let l = 0; l < this.S; l++) {
        const a = (angle + l * 45 + 22.5) * DEG;
        const s = Math.sin(a), c = Math.cos(a);
        ctx.beginPath(); ctx.moveTo(cx + s * (outer - bev), cy - c * (outer - bev)); ctx.lineTo(cx + s * outer, cy - c * outer); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(cx + s * inner, cy - c * inner); ctx.lineTo(cx + s * (inner + bev), cy - c * (inner + bev)); ctx.stroke();
      }
      if (r === this.selectedRing && this.mode === 'playing') {
        ctx.strokeStyle = 'rgba(255,255,255,0.35)'; ctx.lineWidth = 3;
        ctx.beginPath(); ctx.arc(cx, cy, b.mid, 0, 6.2832); ctx.stroke();
      }
      if (goK > 0) { // desaturate
        ctx.beginPath(); ctx.arc(cx, cy, outer, 0, 6.2832); ctx.arc(cx, cy, inner, 0, 6.2832, true);
        ctx.fillStyle = `rgba(30,28,40,${0.45 * goK})`; ctx.fill();
      }
      ctx.restore();
    }

    drawGems(ctx, r, now, goK) {
      const T = this.T, ring = this.rings[r], mid = this.bands[r].mid;
      ring.gems.forEach((g, l) => {
        if (g.state === 'hidden' || !g.show) return;
        const a = this.gemAngle(r, l, now);
        let rad = mid, scale = 1, emission = 1;
        if (g.state === 'flash') {
          const t = now - g.flashT0;
          emission = 1 + 3 * clamp01(t / T.flashMs);
          scale = 1 + 0.12 * E.outQuad(clamp01(t / T.shatterAt));
        } else if (g.state === 'spawn') {
          const t = clamp01((now - g.spawnT0) / T.spawnMs);
          scale = Math.max(0, E.outBack(t));
          rad = this.coreR + (mid - this.coreR) * E.outCubic(t);
        }
        const nt = (now - g.nearT0) / T.nearMs;
        if (nt >= 0 && nt < 1) emission = Math.max(emission, 1 + 0.6 * E.inOutSine(Math.sin(Math.PI * nt)));
        if (this.allHints && this.allHints.has(r)) emission = Math.max(emission, 1.25);
        const [x, y] = this.polar(rad, a);
        this.drawGem(ctx, g.show, x, y, scale, emission, goK);
      });
    }

    drawGem(ctx, colour, x, y, scale, emission, greyK) {
      const spr = this.sprites[colour];
      if (!spr) return;
      const size = spr.ext * 2 * scale;
      ctx.globalAlpha = 1 - (greyK || 0);
      if (ctx.globalAlpha > 0) ctx.drawImage(spr, x - size / 2, y - size / 2, size, size);
      if (greyK > 0) { ctx.globalAlpha = greyK; ctx.drawImage(this.greySprites[colour], x - size / 2, y - size / 2, size, size); }
      ctx.globalAlpha = 1;
      if (emission > 1.01) {
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = clamp01((emission - 1) / 2.2);
        ctx.drawImage(spr, x - size / 2, y - size / 2, size, size);
        if (emission > 2) {
          const rg = ctx.createRadialGradient(x, y, 0, x, y, this.gemR * 1.4 * scale);
          rg.addColorStop(0, 'rgba(255,255,255,0.8)'); rg.addColorStop(1, 'rgba(255,255,255,0)');
          ctx.globalAlpha = clamp01((emission - 2) / 2);
          ctx.fillStyle = rg; ctx.beginPath(); ctx.arc(x, y, this.gemR * 1.4 * scale, 0, 6.2832); ctx.fill();
        }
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
        ctx.strokeStyle = `rgba(255,255,255,${0.7 * (1 - t)})`; ctx.lineWidth = this.gemR * 0.35;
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
          ctx.strokeStyle = `rgba(255,255,255,${0.6 * (1 - t)})`; ctx.lineWidth = 6 * (1 - t) + 1;
          ctx.beginPath(); ctx.arc(this.cx, this.cy, rad, 0, 6.2832); ctx.stroke();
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
      let flareWhite = 0;
      if (this.gameOverT0) { const t = (now - this.gameOverT0) / 600; flareWhite = t < 1 ? Math.sin(Math.PI * clamp01(t)) : 0; scale += flareWhite * 0.6; }
      if (this.mode === 'attract') scale *= 1 + 0.04 * Math.sin(now / 500);
      if (p >= 0.8 && !this.gameOverT0) scale *= 1 + 0.03 * Math.sin(now / 800 * Math.PI * 2);
      col = mix(col, [255, 255, 255], flareWhite);
      const R = this.coreR * scale;
      // glow (emission 2..6 driven by pressure)
      const glowR = R * (2.0 + p * 1.4);
      ctx.save(); ctx.globalCompositeOperation = 'lighter';
      let g = ctx.createRadialGradient(cx, cy, R * 0.3, cx, cy, glowR);
      g.addColorStop(0, rgba(col, 0.55 + 0.35 * p)); g.addColorStop(1, rgba(col, 0));
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(cx, cy, glowR, 0, 6.2832); ctx.fill();
      if (this.coreFlare) {
        const t = (now - this.coreFlare.t0) / this.T.comboMs;
        if (t < 1) {
          const fr = R * (1.2 + 2.5 * E.outCubic(t));
          g = ctx.createRadialGradient(cx, cy, R * 0.5, cx, cy, fr);
          g.addColorStop(0, rgba(hexRgb(this.coreFlare.colour), 0.8 * (1 - t))); g.addColorStop(1, rgba(hexRgb(this.coreFlare.colour), 0));
          ctx.fillStyle = g; ctx.beginPath(); ctx.arc(cx, cy, fr, 0, 6.2832); ctx.fill();
        } else this.coreFlare = null;
      }
      ctx.restore();
      g = ctx.createRadialGradient(cx - R * 0.25, cy - R * 0.3, R * 0.05, cx, cy, R);
      g.addColorStop(0, '#ffffff'); g.addColorStop(0.55, rgba(col)); g.addColorStop(1, rgba(mix(col, [0, 0, 0], 0.35)));
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(cx, cy, R * 0.82, 0, 6.2832); ctx.fill();

      if (this.mode !== 'playing') return;
      // pressure arc gauge
      const gr = this.coreR + this.Rout * 0.025;
      ctx.lineCap = 'round';
      ctx.strokeStyle = 'rgba(255,255,255,0.1)'; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.arc(cx, cy, gr, 0, 6.2832); ctx.stroke();
      if (p > 0.002) {
        ctx.strokeStyle = p >= 0.8 ? `rgba(255,74,61,${0.75 + 0.25 * Math.sin(now / 120)})` : rgba(mix('#9fd8ff', CORE_HOT, p));
        ctx.beginPath(); ctx.arc(cx, cy, gr, -Math.PI / 2, -Math.PI / 2 + p * Math.PI * 2); ctx.stroke();
      }
      // chain window ring
      if (this.chain >= 1 && this.chainLeft > 0) {
        const cr = gr + this.Rout * 0.035;
        ctx.strokeStyle = 'rgba(255,211,77,0.9)'; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(cx, cy, cr, -Math.PI / 2, -Math.PI / 2 + (this.chainLeft / this.comboWindow) * Math.PI * 2); ctx.stroke();
      }
      // combo label
      if (this.chain >= 2 && this.chainLeft > 0) {
        const t = clamp01((now - this.chainPunchT0) / 250);
        const s = 1 + 0.4 * (1 - E.outQuad(t));
        ctx.save(); ctx.translate(cx, cy); ctx.scale(s, s);
        ctx.font = `800 ${Math.round(this.coreR * 0.55)}px ui-rounded, "Segoe UI", system-ui, sans-serif`;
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
        if (p.kind === 'gem') {
          ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.rot);
          this.drawGem(ctx, p.colour, 0, 0, 1, 1, goK);
          ctx.restore();
          continue;
        }
        ctx.globalCompositeOperation = p.kind === 'confetti' ? 'source-over' : 'lighter';
        if (p.kind === 'shard') {
          ctx.globalAlpha = k;
          ctx.fillStyle = p.colour;
          ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.rot);
          ctx.beginPath(); ctx.moveTo(0, -p.size * 1.3); ctx.lineTo(p.size, p.size); ctx.lineTo(-p.size * 0.8, p.size * 0.6); ctx.closePath(); ctx.fill();
          ctx.restore();
        } else if (p.kind === 'spark') {
          ctx.globalAlpha = k; ctx.strokeStyle = p.colour; ctx.lineWidth = p.size;
          ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(p.x - p.vx * 0.03, p.y - p.vy * 0.03); ctx.stroke();
        } else if (p.kind === 'flash') {
          ctx.globalAlpha = k;
          const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.size);
          g.addColorStop(0, 'rgba(255,255,255,0.9)'); g.addColorStop(0.4, rgba(hexRgb(p.colour), 0.6)); g.addColorStop(1, rgba(hexRgb(p.colour), 0));
          ctx.fillStyle = g; ctx.beginPath(); ctx.arc(p.x, p.y, p.size, 0, 6.2832); ctx.fill();
        } else if (p.kind === 'confetti') {
          ctx.globalAlpha = Math.min(1, k * 3); ctx.fillStyle = p.colour;
          ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.rot); ctx.scale(1, Math.abs(Math.sin(p.rot * 2)) + 0.2);
          ctx.fillRect(-p.size / 2, -p.size / 4, p.size, p.size / 2); ctx.restore();
        } else { // dot, ember
          ctx.globalAlpha = k; ctx.fillStyle = p.colour;
          ctx.beginPath(); ctx.arc(p.x, p.y, p.size * (0.5 + 0.5 * k), 0, 6.2832); ctx.fill();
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
      ctx.strokeStyle = `rgba(255,255,255,${0.35 + 0.45 * pulse})`;
      ctx.lineWidth = this.bw * 0.22; ctx.lineCap = 'round';
      ctx.beginPath(); ctx.arc(this.cx, this.cy, mid, Math.min(a0, a1), Math.max(a0, a1)); ctx.stroke();
      // arrow head
      const ah = a1, ex = this.cx + Math.cos(ah) * mid, ey = this.cy + Math.sin(ah) * mid;
      const tx = -Math.sin(ah) * h.d, ty = Math.cos(ah) * h.d; // tangent in move direction
      const nx = Math.cos(ah), ny = Math.sin(ah), s = this.bw * 0.45;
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
      ctx.beginPath(); ctx.arc(x, y, this.bw * 0.32, 0, 6.2832); ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.4)'; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(x, y, this.bw * 0.5, 0, 6.2832); ctx.stroke();
      ctx.globalAlpha = 1;
      ctx.font = `700 ${Math.round(this.Rout * 0.09)}px ui-rounded, "Segoe UI", system-ui, sans-serif`;
      ctx.textAlign = 'center'; ctx.fillStyle = 'rgba(255,255,255,0.9)';
      ctx.fillText('Swipe to spin', this.cx, this.cy - this.Rout - this.Rout * 0.12);
      ctx.restore();
    }
  }

  root.ORView = { BoardView, PALETTE, SHAPES, TIMING };
})(window);
