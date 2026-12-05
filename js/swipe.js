/*
 * Orbit Rings — SwipeResolver (pure gesture math, GDD §2.3). No DOM.
 * Screen coordinates (y down). Positive angle / dir = clockwise.
 */
(function (root) {
  'use strict';

  /** layout: { cx, cy, coreR, bands: [{inner, outer}] (index 0 = innermost) } */
  function pickRing(x, y, layout) {
    const rho = Math.hypot(x - layout.cx, y - layout.cy);
    const bands = layout.bands, R = bands.length;
    if (rho < layout.coreR) return -1;
    const outer = bands[R - 1].outer;
    if (rho > outer) return rho <= outer * 1.35 ? R - 1 : -1;
    let best = -1, bestD = Infinity;
    for (let r = 0; r < R; r++) {
      const b = bands[r], ext = 0.15 * (b.outer - b.inner);
      if (rho >= b.inner - ext && rho <= b.outer + ext) {
        const d = Math.abs(rho - (b.inner + b.outer) / 2);
        if (d < bestD) { bestD = d; best = r; }
      }
    }
    if (best < 0 && rho < bands[0].inner) best = 0; // gap between core and ring 0
    return best;
  }

  /** Decompose drag delta (dx,dy) against the radial basis at (ax,ay). */
  function decompose(ax, ay, cx, cy, dx, dy) {
    let ux = ax - cx, uy = ay - cy;
    const len = Math.hypot(ux, uy) || 1;
    ux /= len; uy /= len;
    const tx = -uy, ty = ux; // clockwise tangent (screen space)
    return { tang: dx * tx + dy * ty, rad: dx * ux + dy * uy };
  }

  const DEFAULTS = { maxSteps: 3, maxLeanDeg: 8, flickMs: 180, flickFrac: 0.4 };

  class GestureTracker {
    constructor(opts) { this.opts = Object.assign({}, DEFAULTS, opts); this.active = false; }

    /** returns ring index or -1 (ignored) */
    begin(x, y, t, layout, stepDistance) {
      const ring = pickRing(x, y, layout);
      this.active = ring >= 0;
      if (!this.active) return -1;
      this.ring = ring; this.t0 = t;
      this.cx = layout.cx; this.cy = layout.cy;
      this.ax = x; this.ay = y; // accumulator anchor
      this.sd = stepDistance;
      this.steps = 0;
      return ring;
    }

    /** returns { steps: [dir...], lean: degrees } */
    move(x, y) {
      const out = { steps: [], lean: 0 };
      if (!this.active) return out;
      const o = this.opts;
      const { tang, rad } = decompose(this.ax, this.ay, this.cx, this.cy, x - this.ax, y - this.ay);
      const inCone = Math.abs(tang) >= Math.abs(rad);
      if (!inCone) return out; // dead zone
      if (Math.abs(tang) >= this.sd && this.steps < o.maxSteps) {
        const n = Math.min(Math.floor(Math.abs(tang) / this.sd), o.maxSteps - this.steps);
        const dir = Math.sign(tang);
        for (let i = 0; i < n; i++) out.steps.push(dir);
        this.steps += n;
        this.ax = x; this.ay = y; // accumulator resets
        return out;
      }
      const lim = this.steps >= o.maxSteps ? 0.35 : 1;
      out.lean = Math.max(-lim, Math.min(lim, tang / this.sd)) * o.maxLeanDeg;
      return out;
    }

    /** returns { steps: [dir] } — flick handling */
    end(x, y, t) {
      const out = { steps: [] };
      if (!this.active) return out;
      this.active = false;
      const o = this.opts;
      if (this.steps === 0 && t - this.t0 < o.flickMs) {
        const { tang, rad } = decompose(this.ax, this.ay, this.cx, this.cy, x - this.ax, y - this.ay);
        if (Math.abs(tang) >= o.flickFrac * this.sd && Math.abs(tang) >= Math.abs(rad)) out.steps.push(Math.sign(tang));
      }
      return out;
    }

    cancel() { this.active = false; }
  }

  const Swipe = { pickRing, decompose, GestureTracker };
  if (typeof module !== 'undefined' && module.exports) module.exports = Swipe;
  else root.ORSwipe = Swipe;
})(typeof window !== 'undefined' ? window : globalThis);
