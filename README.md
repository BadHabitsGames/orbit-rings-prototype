# Orbit Rings — JavaScript prototype

A browser prototype of [`orbit_rings_gdd.md`](orbit_rings_gdd.md) (MVP scope). It has no dependencies and no build step: plain JS, Canvas 2D and WebAudio.

## Run
- **Desktop:** open `index.html` in a browser. Double-clicking works because there are no ES modules.
- **Phone (touch + haptics):** serve the folder (`npx serve .` or `python -m http.server`) and open it from the phone on the same network.
- **Tests:** `node tests/core.test.js [seeds] [moves]`. The defaults are 1000 × 200. These are the Core and SwipeResolver tests from GDD §9.5 plus the bot-sim report.

## Controls
| Input | Action |
|---|---|
| Swipe along a ring | Rotates it 1 notch. Dragging further ratchets up to 3 notches; a quick flick counts as 1 |
| Keyboard `1`–`4` / `↑` `↓` | Selects a ring (1 = innermost) |
| `←` `→` | Rotates the selected ring CCW / CW |
| `H` hint · `P`/`Esc` pause · `R` restart · `D` debug overlay | |

## Structure (mirrors GDD §9.3)
| File | GDD counterpart |
|---|---|
| `js/core.js` | Core asm: `Rng` (xoshiro128**, seeded), `Board`, match / near-miss detection, `hintCount` / one-step / two-step moves, `Spawner` (`fillWedge`, `constructRescue`, `initialBoard`), `GameSession.applyStep → StepResult` (score, chain, pressure, tiers). It has no DOM access and also runs in Node. |
| `js/swipe.js` | `SwipeResolver`: ring pick with band tolerance, tangent/radial split, 45° dead zone, ratchet, flick |
| `js/view.js` | `BoardView` / `RingView` / `GemView` + `FeedbackController`. It is driven only by `StepResult`; rotation tweens retarget instead of queueing; it implements every row of the §6 juice table |
| `js/audio.js` | `AudioManager`: procedural placeholder SFX (ratchet tick pitched per ring, shatter + chime rising with chain, pops, chord, arpeggio, heartbeat hum, power-down) |
| `js/platform.js` | `HapticsService` (`navigator.vibrate`, Android browsers only) and `SaveSystem` (localStorage) |
| `js/main.js` | `GameController` (attract → playing ↔ paused → gameover), 120 ms lock window + 2-step FIFO, idle hint, view/model consistency assertion, screens, `DebugOverlay` |

## Prototype extras
- **Debug overlay (`D` or the DBG button):** seed, hash, P, tier, all current one-step hints, chain window, desync counter and FPS. It also has buttons for show hints, force game over, copy a replay link, and an in-browser **bot sim**. It includes a **live tuning JSON editor**, which applies and restarts, and the tuning persists.
- **Replay links:** `index.html?seed=123&moves=0+3-1+...` reproduces a run exactly, using the determinism contract from §5.
- **Settings toggles for open questions (§11):** Zen mode (Q1), multi-step drag on/off (Q2), 5th colour (Q4), idle hint (Q9), plus Bold Shapes.

## Deviations from the GDD
- 2D Canvas stand-ins replace the URP materials, bloom and perspective camera. Chrome is a fixed gradient, and glow uses additive sprites.
- After each ratchet step the drag direction is re-measured at the finger's current position, not only at touch-down, so long drags that follow the ring's curve keep working.
- `constructRescue` tries all 8 (ring, dir) options and keeps the one closest to the tier's hint range, instead of using a single random pick. This still always guarantees at least one hint.

## Tuning finding (worth a look)
The random-swipe bot averages about **60 steps** and rarely leaves Tier 2. About a third of refills fall below the tier's `minHints`. Refilling one wedge seldom raises the hint count to 3, so the rescue is accepted with fewer hints. Because of this, the §3 claim that "mindless swiping survives Tier 1" does not hold with the default numbers. Try relief/cost or the hint rules in the tuning editor, and re-run the bot sim.
