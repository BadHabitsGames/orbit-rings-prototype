/*
 * Orbit Rings — Platform: haptics (navigator.vibrate, Android browsers only) and save (localStorage).
 */
(function (root) {
  'use strict';

  const Haptics = {
    enabled: true,
    _v(p) { if (this.enabled && navigator.vibrate) { try { navigator.vibrate(p); } catch (e) { /* ignore */ } } },
    light() { this._v(10); },
    medium() { this._v(20); },
    heavy(ms) { this._v(ms || 30); },
    double() { this._v([10, 40, 10]); },
    medium2() { this._v([20, 60, 20]); },
    success() { this._v([15, 50, 15, 50, 40]); },
  };

  const KEY = 'orbitRings.proto.jelly.v1';
  const DEFAULTS = {
    best: 0, firstRunDone: false, gamesPlayed: 0, lastSeed: 0,
    settings: { sound: true, haptics: true, boldShapes: false, idleHint: true, zen: false, multiStep: true, fifthColour: true, clogs: true, tide: true, economy: true, dial: true },
  };
  const Save = {
    data: null,
    load() {
      let d = {};
      try { d = JSON.parse(localStorage.getItem(KEY)) || {}; } catch (e) { d = {}; }
      this.data = Object.assign({}, DEFAULTS, d, { settings: Object.assign({}, DEFAULTS.settings, d.settings) });
      return this.data;
    },
    save() { try { localStorage.setItem(KEY, JSON.stringify(this.data)); } catch (e) { /* ignore */ } },
  };

  root.ORHaptics = Haptics;
  root.ORSave = Save;
})(window);
