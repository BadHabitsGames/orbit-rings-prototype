/*
 * Orbit Rings — procedural SFX via WebAudio (placeholder for the final SFX set, GDD §6).
 */
(function (root) {
  'use strict';
  const semis = n => Math.pow(2, n / 12);

  class Sfx {
    constructor() { this.ctx = null; this.enabled = true; this.hum = null; }

    ensure() {
      if (!this.enabled) return null;
      if (!this.ctx) {
        const AC = root.AudioContext || root.webkitAudioContext;
        if (!AC) return null;
        const c = this.ctx = new AC();
        const comp = c.createDynamicsCompressor();
        comp.threshold.value = -16; comp.ratio.value = 4;
        this.master = c.createGain(); this.master.gain.value = 0.55;
        this.master.connect(comp); comp.connect(c.destination);
        const len = c.sampleRate;
        this.noiseBuf = c.createBuffer(1, len, c.sampleRate);
        const d = this.noiseBuf.getChannelData(0);
        for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
      }
      if (this.ctx.state === 'suspended') this.ctx.resume();
      return this.ctx;
    }

    setEnabled(on) {
      this.enabled = on;
      if (!on && this.hum) this.hum.gain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.05);
    }

    _env(g, t, a, peak, d) {
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), t + a);
      g.gain.exponentialRampToValueAtTime(0.0001, t + a + d);
    }

    tone(freq, o = {}) {
      const c = this.ensure(); if (!c) return;
      const { type = 'sine', at = 0, a = 0.003, d = 0.15, gain = 0.2, to = null } = o;
      const t = c.currentTime + at;
      const osc = c.createOscillator(), g = c.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, t);
      if (to) osc.frequency.exponentialRampToValueAtTime(to, t + a + d);
      this._env(g, t, a, gain, d);
      osc.connect(g); g.connect(this.master);
      osc.start(t); osc.stop(t + a + d + 0.05);
    }

    noise(o = {}) {
      const c = this.ensure(); if (!c) return;
      const { at = 0, a = 0.002, d = 0.1, gain = 0.2, type = 'bandpass', freq = 2000, q = 1, to = null } = o;
      const t = c.currentTime + at;
      const src = c.createBufferSource(); src.buffer = this.noiseBuf;
      const f = c.createBiquadFilter(); f.type = type; f.Q.value = q;
      f.frequency.setValueAtTime(freq, t);
      if (to) f.frequency.exponentialRampToValueAtTime(to, t + a + d);
      const g = c.createGain();
      this._env(g, t, a, gain, d);
      src.connect(f); f.connect(g); g.connect(this.master);
      src.start(t, Math.random() * 0.5); src.stop(t + a + d + 0.05);
    }

    /** ratchet tick; inner ring higher (+0/+2/+4/+7 from outer) */
    tick(ring, R, jitter) {
      const table = [0, 2, 4, 7, 9];
      const f = 1900 * semis(table[Math.min(R - 1 - ring, 4)]) * jitter;
      this.tone(f, { type: 'square', d: 0.022, gain: 0.045 });
      this.tone(f / 2, { type: 'triangle', d: 0.04, gain: 0.06 });
      this.noise({ d: 0.018, gain: 0.12, freq: 5200, q: 3 });
    }
    ting() { this.tone(2637, { d: 0.28, gain: 0.03 }); this.tone(3951, { at: 0.012, d: 0.2, gain: 0.018 }); }
    shatter(chain) {
      this.noise({ d: 0.28, gain: 0.32, type: 'highpass', freq: 2800, q: 0.7 });
      this.noise({ d: 0.12, gain: 0.22, freq: 7000, q: 4 });
      const base = 880 * semis(Math.min(chain - 1, 12));
      this.tone(base, { d: 0.55, gain: 0.11 });
      this.tone(base * 1.5, { at: 0.03, d: 0.45, gain: 0.06 });
      this.tone(base * 2, { at: 0.06, d: 0.35, gain: 0.045 });
    }
    chord() { [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => this.tone(f, { type: 'triangle', at: i * 0.018, d: 0.7, gain: 0.07 })); }
    pop(ring) { const f = 520 * semis(ring * 3); this.tone(f, { d: 0.07, gain: 0.06, to: f * 1.7 }); }
    whoosh() { this.noise({ a: 0.08, d: 0.35, gain: 0.2, freq: 350, to: 3200, q: 1.4 }); }
    arpeggio() { [0, 4, 7, 12, 16, 19, 24].forEach((s, i) => this.tone(523.25 * semis(s), { type: 'triangle', at: i * 0.07, d: 0.3, gain: 0.08 })); }
    /** rising tide push: low squelchy thump + bubble */
    tide() {
      this.tone(160, { d: 0.25, gain: 0.25, to: 60 });
      this.noise({ a: 0.01, d: 0.22, gain: 0.15, type: 'lowpass', freq: 900, to: 200, q: 2 });
      this.tone(300, { at: 0.06, d: 0.12, gain: 0.06, to: 620 });
    }
    /** clog dissolving: soft squelch */
    dissolve() {
      this.noise({ d: 0.14, gain: 0.14, freq: 700, to: 2200, q: 3 });
      this.tone(380, { d: 0.1, gain: 0.05, to: 760 });
    }
    gameOver() {
      this.tone(520, { type: 'sawtooth', d: 1.2, gain: 0.08, to: 40 });
      this.tone(70, { at: 0.05, d: 1.1, gain: 0.35, to: 28 });
      this.noise({ d: 0.9, gain: 0.3, type: 'lowpass', freq: 500, to: 60, q: 0.6 });
    }
    fanfare() {
      [[0, 0], [4, 0.12], [7, 0.24], [12, 0.36]].forEach(([s, at]) => {
        this.tone(523.25 * semis(s), { type: 'triangle', at, d: s === 12 ? 0.9 : 0.25, gain: 0.09 });
        this.tone(523.25 * semis(s) * 2, { at, d: s === 12 ? 0.7 : 0.2, gain: 0.03 });
      });
    }

    /** continuous low heartbeat hum, level 0..1 */
    setHum(level) {
      if (!this.enabled) level = 0;
      if (!this.hum) {
        if (level <= 0) return;
        const c = this.ensure(); if (!c) return;
        const gain = c.createGain(); gain.gain.value = 0;
        const beat = c.createGain(); beat.gain.value = 0.6;
        const lfo = c.createOscillator(); lfo.frequency.value = 1.25; lfo.type = 'sine';
        const lfoAmt = c.createGain(); lfoAmt.gain.value = 0.4;
        lfo.connect(lfoAmt); lfoAmt.connect(beat.gain);
        const o1 = c.createOscillator(); o1.frequency.value = 55; o1.type = 'sine';
        const o2 = c.createOscillator(); o2.frequency.value = 82.4; o2.type = 'triangle';
        const o2g = c.createGain(); o2g.gain.value = 0.3;
        o1.connect(beat); o2.connect(o2g); o2g.connect(beat); beat.connect(gain); gain.connect(this.master);
        o1.start(); o2.start(); lfo.start();
        this.hum = { gain };
      }
      this.hum.gain.gain.setTargetAtTime(level * 0.35, this.ctx.currentTime, 0.15);
    }
  }

  root.ORSfx = Sfx;
})(window);
