# Orbit Rings — Game Design Document (MVP)

| | |
|---|---|
| Genre | Hypercasual rotational match puzzle |
| Platform | Android / iOS phones, **portrait only** |
| Engine | Unity 6 (6000.x LTS), URP, C# |
| Session | 2–6 min endless runs |
| Status | Pre-production, development-ready draft |

All numbers marked *(tunable)* are starting values and live in one `GameTuning` ScriptableObject.

---

## 1. Pitch & Pillars

**Pitch.** A glowing core sits inside four polished chrome rings, each set with eight glossy gems. Swipe along a ring and it clicks one notch around. Line up one colour from the outer ring all the way to the core and the wedge shatters into shards, scores, and new gems pop out of the core to fill the gap. Every swipe moves something, every match pays out light, sound and a buzz in your hand, and the core slowly heats up while you play. Keep it cool by matching. When it overloads, the run ends.

| Pillar | Meaning | Feel goal it serves |
|---|---|---|
| **One flick, one click** | Every valid swipe moves exactly one ring by one notch, with an audible and haptic ratchet. No swipe does nothing. | Near-thoughtless swiping; small input, visible change |
| **Chaos snaps to order** | The board starts scrambled. A match is a clean radial line that reads instantly and bursts. | "Chaos becomes order" satisfaction; the completion "click" |
| **Juice is the reward** | Bloom, shards, rising pitch, haptics, score popups. Feedback within 1 frame of input. | Immediate juicy feedback |
| **Gentle rising heat** | Core Pressure creeps up with each move and drops with each match. Pace is the player's own, with no clock. | Growth/escalation tension without stress |

---

## 2. Core Loop & Rules

### 2.1 Loop
```
Swipe ring -> ring rotates 1 step -> check all 8 wedges
   -> match?  yes -> shatter -> score + pressure relief -> refill from core -> (combo chain)
              no  -> pressure +cost
   -> pressure >= 100 ? -> Game Over : next swipe
```

### 2.2 Board representation (pure C#)
| Item | Definition |
|---|---|
| `R` rings | 4 *(tunable 3–5)*. Index `r = 0` is the **innermost** ring and `R-1` the outermost. |
| `S` slots per ring | 8 *(fixed for MVP; 45° per step)* |
| Cells | `byte[] cells` of length `R*S`, index `r*S + s`. Value `0 = empty`, `1..K` = colour id. Bits 5–7 are reserved for special flags (later). |
| Slot orientation | `s = 0` sits at 12 o'clock and slots increase **clockwise**. |
| Wedge `w` | The set `{ (r, w) : r in 0..R-1 }`, meaning the same slot index on every ring. Wedges are fixed in screen space and rings move through them. |
| Rotation | `Rotate(r, +1)` (clockwise): `new[s] = old[(s-1+S)%S]`. `-1` is the inverse. The model also tracks `ringOffset[r]` (an int counter) so the view knows the cumulative angle. |
| Colours `K` | 4 in MVP. A 5th colour unlocks at Tier 4 (§4). |

Alternatives considered: storing per-ring offsets and never shifting arrays (faster, but match code becomes harder to read). Shifting 8 bytes is trivially cheap.

### 2.3 Input mapping (portrait)
Resolved by a pure function `SwipeResolver.Resolve(startPos, currentPos, boardCenter, ringBands) -> (ring, dir) | none`, so it can be unit tested.

1. **Ring pick on touch-down.** Convert the touch to board space and compute radius `ρ` from the board centre.
   - `ρ < coreRadius` → ignored (core is reserved for later features).
   - `ρ` inside ring band `r` → ring `r`. The band is extended ±15% of band width into the gap, so the nearest band wins.
   - `ρ` between the outer ring and `outerRadius × 1.35` → outer ring. This gives fat-finger tolerance at the screen edges.
   - Anything farther out → ignored, so stray touches in the HUD area do nothing.
   - The ring is **locked for the whole gesture**. Sliding across bands never switches ring.
2. **Direction.** With `u` = unit radial vector at touch-down and `t = perp(u)` = clockwise tangent, the drag delta `d` gives `tang = dot(d, t)` and `rad = dot(d, u)`.
   - Accept only if `|tang| >= 1.0 × |rad|` (within ~45° of the tangent). Otherwise the gesture is in the dead zone and nothing happens.
   - `sign(tang)` gives the direction: `+1` is clockwise. A rightward swipe at 12 o'clock is therefore clockwise and a rightward swipe at 6 o'clock is counter-clockwise, which matches intuition.
3. **Step threshold.** A step fires **while the finger is still moving**, as soon as accumulated `|tang|` ≥ `stepDistance = 7% of screen width` *(tunable)*. It does not wait for release, which keeps latency at about 0 ms.
4. **Continuous drag = ratchet.** After a step fires, the accumulator resets. Dragging another `stepDistance` fires another step, up to `maxStepsPerGesture = 3` *(tunable)*. Each step is a full logical move (pressure cost, match check).
5. **Visual follow.** Between steps the ring visually leans toward the finger by up to 8° *(tunable)* of rubber-band rotation and springs back if no step fires. This is presentation only.
6. **Flick.** A gesture that ends < 180 ms after touch-down with `|tang|` ≥ 40% of `stepDistance` (but never reached it) still fires 1 step. Short flicks always count.

Alternatives considered: (a) a horizontal swipe anywhere on screen rotates a "selected" ring. This makes ring choice ambiguous. (b) Free analog rotation that snaps on release. This was rejected because it blurs the "one input = one notch" feel and allows passing through matches.

### 2.4 Radial push variant (optional, evaluated)
Evaluation: **rejected for MVP**, parked as a possible later power-up ("core pulse").
- It conflicts with the radial dead zone, so ring-rotate misfires would rise noticeably on inner rings.
- It doubles the move space (8 → 16 moves), which is harder to read and less thoughtless.
- Refilling after a push needs inward/outward shifting, which complicates the "core spawns gems" fiction.

### 2.5 Match detection
After every step, `MatchResolver` scans all `S` wedges. Wedge `w` matches if every `cells[r*S+w]` is the same non-zero colour (wildcards come later). Several wedges can match at once (`W` = number of matched wedges in this step). Cost is O(R·S) = 32 byte compares.

A **near-miss** is a wedge where `R-1` rings agree and one does not. It is reported for juice and hints only.

### 2.6 Clear & refill algorithm
Because a match empties an entire wedge, refill never needs gravity or shifting.
1. Set every cell in each matched wedge to 0. Emit `WedgeCleared(w, colour)`.
2. For each cleared wedge (ascending `w`), call `Spawner.FillWedge(board, w, tier)`:
   - Up to `maxAttempts = 32` *(tunable)*: draw `R` colours from the seeded RNG.
   - **Reject** if all `R` are equal (no instant auto-match).
   - **Reject** if `HintCount(board) < minHints(tier)` or `> maxHints(tier)` (see §5).
   - Accept the first candidate that passes.
   - **Fallback (always succeeds):** call `ConstructRescue(board, w)` (§5).
3. Emit `WedgeRefilled(w, colours[])`. The view animates core → outward.

### 2.7 Cascades & combos
- **No cascades in MVP.** Refills are constructed never to auto-match, so the player always causes every match. This keeps cause and effect readable.
- **Multi-match:** `W` wedges matched by one step multiply score (`W²`).
- **Combo chain** (move-based, so it is deterministic): `chain` increments if a step matches within `comboWindow = 3` steps *(tunable)* of the previous matching step. Otherwise it resets to 1. A visible chain ring around the core shows the remaining window.

Alternative considered: a time-based combo window (2.5 s). That was rejected because it adds clock pressure, punishes thinking, and makes replays non-deterministic.

### 2.8 Scoring
```
wedgeBase  = 10 × R                          // 40 with 4 rings
comboMult  = min(1 + 0.5 × (chain - 1), 4.0)  // tunable
stepScore  = wedgeBase × W² × comboMult
```
| Event | Example |
|---|---|
| Single match, no chain | 40 |
| Double match (W=2) | 160 |
| Single match, chain 3 | 80 |
| Double match, chain 4 | 400 |

### 2.9 Core Pressure (loss condition)
`P ∈ [0, 100]`, starting at 0. Resolution order per step (this order matters):
1. `P += stepCost(tier)`
2. If matches: `P -= relief × W + 5 × (chain - 1)`, clamped to ≥ 0. `relief = 30` *(tunable)*
3. If `P >= 100` → **Game Over**. Because relief is applied before the check, a matching step can never kill the player.

At `P ≥ 80` the game enters the warning state (§6).

---

## 3. Game Mode Decision

**MVP = Endless with Core Pressure.** Levels come later and reuse the same model (with a fixed seed, a target score and a move cap).

| Option | Thoughtless feel | Tension | Verdict |
|---|---|---|---|
| Timer | Poor. It punishes looking at the board. | High, stressful | Rejected |
| Move limit (fixed N) | Medium. It makes every move feel costly, like a puzzle. | Abrupt end | Used for later Levels mode |
| **Pressure meter** | **Good.** No clock, so swiping freely is fine and only a long streak without matches hurts. | Builds slowly and is visible in the glowing core | **MVP** |
| Board fill (rings gain gems) | Good | Good | Needs a variable-size model, so it comes later |

Why pressure works: with Tier 1 tuning, a random swipe still matches about 35% of the time (§5 guarantees ≥3 one-step matches out of 8 possible moves). Expected relief ≈ 0.35 × 30 ≈ 10.5 > cost 4, so **mindless swiping survives early**. At Tier 3+ (cost 6, ≥1 hint) random play drains about +2.4 P/step, so the player must start looking. Tension rises on its own without new rules.

---

## 4. Difficulty & Progression

Tier is driven by **total wedges cleared** in the run, not by score, so combos don't skip content.

| Tier | Clears | stepCost | minHints | maxHints | Colours | Notes |
|---|---|---|---|---|---|---|
| 1 | 0–9 | 4 | 3 | 6 | 4 | Onboarding: near-impossible to lose |
| 2 | 10–24 | 5 | 2 | 4 | 4 | |
| 3 | 25–49 | 6 | 1 | 3 | 4 | Player must look |
| 4 | 50–89 | 6 | 1 | 2 | 5 (+violet) | Tier-up fanfare + new colour |
| 5 | 90+ | 7, +1 per 40 clears (cap 9) | 1 | 2 | 5 | Endgame climb |

All values are *(tunable)*.

| Feature | MVP | Later |
|---|---|---|
| 4 rings × 8 slots, 4 colours | ✔ | |
| 5th colour at Tier 4 | ✔ (behind a flag, default ON) | |
| Idle hint (pulse a valid move after 6 s idle) | ✔ | |
| Ring count growth (start with 3, the 4th ring "slots in" at Tier 2) | | ✔ Strong escalation moment |
| **Wildcard / prism gem**: matches any colour (a wedge needs ≥1 real colour) | | ✔ |
| **Locked gem**: chained, its ring cannot rotate for 3 steps or until an adjacent wedge clears | | ✔ |
| **Bomb gem**: when cleared, also clears all same-coloured gems on its ring | | ✔ |
| **Core pulse** (tap core, once per run): reshuffle, or the radial push from §2.4 | | ✔ |
| Levels mode (seeded, target score, move cap, 3 stars) | | ✔ |
| Daily seed | | ✔ |

---

## 5. Solvability & Fairness

**Definitions**
- *One-step move*: one of the `2R = 8` moves (`ring × ±1`).
- `HintCount(board)`: the number of one-step moves that produce ≥1 match. Brute force is 8 moves × 32 compares, which is trivial.

**Invariants (checked in tests)**
1. The board never contains a match at rest, either after generation or after refill.
2. After every refill (and at start), `HintCount >= minHints(tier)`.
3. A dead board is impossible: rotations are reversible, and the invariants above guarantee a reachable match at every refill. Between refills, if the player wanders into a state with `HintCount = 0`, the idle hint searches 2-step moves (64 states) and shows one. The game never "rescues" silently mid-run, so the board stays honest.

**Rescue construction (guaranteed refill)**
```
pick ring r and dir d (seeded RNG)
c = cells[r, (w - d) mod S]       // the gem that will rotate into wedge w
for each ring q != r: cells[q, w] = c
cells[r, w] = random colour != c
```
Rotating ring `r` by `d` now completes wedge `w`. Because `cells[r,w] != c`, there is no instant match. Refilling only touches wedge `w`, so it cannot create matches anywhere else. If `minHints` is still not met after the rescue, accept it anyway; the rescue already guarantees ≥1.

**Initial board.** Fill randomly. Repair any matching wedge by re-rolling one gem. Repeat until `HintCount ∈ [minHints, maxHints]`, with a cap of 200 iterations, then fall back to rescue on wedge 0.

**RNG**
- A custom `Pcg32` (or xorshift128+) struct in Core. Do not use `UnityEngine.Random` or `System.Random`; the custom generator gives identical sequences in Editor, IL2CPP, tests and across .NET versions.
- Seed: `uint` from the time at run start, shown in the debug overlay and stored as `lastSeed`.
- **Determinism contract:** `same seed + same move list => same board hash, score and pressure`. This enables bug replays and Levels mode.
- Separate RNG streams: `spawnRng` (gameplay) and `fxRng` (particles, pitch jitter), so cosmetic randomness never desyncs gameplay.

---

## 6. Feel & Juice Spec

**Input rule:** the model applies a step **instantly**. The view catches up. Input is never blocked for more than **150 ms**.
- **Buffering:** during the 120 ms "match read" window after a match, incoming steps go into a FIFO (max 2). Extra steps are dropped. When the window ends, buffered steps apply one by one, one per frame.
- **Retargeting:** if a ring receives a new step while its rotation tween is still playing, the tween is retargeted from the current visual angle to the new target. It never queues behind the old tween and never snaps.
- Gem views are children of the ring pivot, so a ring can rotate mid-refill. A gem that is still scaling in and gets matched cancels its tween and shatters at once.

| Event | Timing (ms) | Animation & easing | Particles / VFX | Sound | Haptics |
|---|---|---|---|---|---|
| **Drag lean** | continuous | Ring leans ≤8° toward the finger; spring back 120 ms `OutQuad` | — | — | — |
| **Rotate step** | 0 → 90 | Ring rotates 45°, `OutBack` (overshoot 1.15) | 2–3 sparks at the chrome "tooth" at 12 o'clock | Ratchet tick. Pitch by ring: inner = higher (+0/+2/+4/+7 semitones from outer). ±3% random jitter | Light tick, 10 ms |
| **Near-miss** (after step) | 0 → 300 | The 3 agreeing gems pulse emission ×1.6, `InOutSine`, once | Faint shimmer line along the wedge | Soft glassy "ting" (−12 dB) | none |
| **Match** | 0–60 flash, 60–120 hold, 120 shatter | Wedge gems emission ×4, scale 1.0→1.12 `OutQuad`; at 120 the gems hide | 12–16 shards per gem (presentation physics: radial impulse 4–7 u/s, gravity 0.3, lifetime 600 ms, fade); bloom spike; core pulse scale 1.0→1.15→1.0 over 200 ms | Crystal shatter + chime. Chime pitch +1 semitone per chain step (cap +12) | Medium impact, 20 ms |
| **Score popup** | 120 → 720 | "+80" rises 0.6 u `OutCubic` and fades over the last 200 ms; scale punch 1.3→1.0 | — | — | — |
| **Refill** | 160 → ~460 | Gems emerge from the core, staggered 40 ms per ring (inner first); each scales 0→1 over 140 ms `OutBack` while sliding out from the core radius | Small sparkle at spawn | Soft "pop" per gem, rising pitch inner→outer | none |
| **Multi-match (W≥2)** | +0 | As Match, all wedges at once; camera shake 0.06 u, 150 ms | Extra ring-wide sparkle sweep | Layered chord | Heavy impact, 30 ms |
| **Combo chain ≥3** | 0 → 400 | Chain ring around the core fills; label "×2.0" punch | Core flare in the matched colour | Whoosh + pitch rise | Double tick (10 ms, gap 40 ms, 10 ms) |
| **Tier up** | 0 → 900 | Rings spin a full 360° in sync `InOutCubic` (visual only, logical slots unchanged); new colour revealed | Radial shockwave ring | Rising arpeggio | Medium ×2 |
| **Pressure warning (P≥80)** | loop 800 | Core colour lerps cool white → hot red; rings tremble ±0.5° | Embers from the core | Low heartbeat hum, volume ∝ P | Soft pulse every 1.6 s (max 3 times, then stop) |
| **Game Over** | 0–600, 600–1400, 1500 | Rings desaturate and slow-spin to a stop `OutQuad`; core flares white; gems detach and fall (presentation rigidbodies) | Core burst, gem rain | Power-down sweep + low boom | Heavy, 60 ms |
| **New best** | on Game Over panel | Score counts up over 800 ms; "NEW BEST" stamps in with `OutBack` | Confetti shards in the palette colours | Fanfare sting | Success pattern |

Global: 60 FPS target (`Application.targetFrameRate = 60`; 120 optional). Pool all shards, popups and gems with zero runtime `Instantiate` in gameplay.

---

## 7. Visual & Art Direction

### 7.1 Palette
| Role | Hex | Shape / icon (colour-blind support) |
|---|---|---|
| Background top | `#1B1446` | — |
| Background bottom | `#07061A` | — |
| Background particles | `#3A2F8C` @ 30% alpha | — |
| Gem 1 — Hot Pink | `#FF2E88` | **Circle** (round cabochon facet) |
| Gem 2 — Electric Lime | `#A6FF2E` | **Triangle** |
| Gem 3 — Bright Orange | `#FF8A1F` | **Square** |
| Gem 4 — Sky Blue | `#2EC8FF` | **Diamond** |
| Gem 5 — Violet (Tier 4) | `#A64DFF` | **Hexagon** |
| Chrome base | `#C8CCD8` | — |
| Core (calm → hot) | `#E8F6FF` → `#FF4A3D` | — |
| UI text | `#FFFFFF`, secondary `#B8B4E0` | — |

- Each gem has an **embossed facet icon** (a normal-map plus a slightly brighter emission mask), always subtly visible. The *Bold Shapes* setting raises icon contrast.
- Problem pairs: pink/orange under protanopia and lime/orange under deuteranopia. The icons and a luminance spread (lime and blue are bright, pink and violet darker) resolve these. Verify with a colour-blindness simulator in M4.

### 7.2 Materials (URP)
| Material | Shader | Settings |
|---|---|---|
| Chrome rings | URP/Lit | Metallic 1.0, Smoothness 0.92, Base `#C8CCD8`. Needs a **custom reflection cubemap**: a soft studio gradient with 2–3 bright strip lights, baked and assigned to a Reflection Probe (Box, Baked). Without it chrome looks black on a dark background. |
| Gems | URP/Lit (MVP) | Metallic 0.0, Smoothness 0.95, Base = palette colour, Emission = colour × 0.35 (HDR) so bloom picks them up. Normal map with facet icon. Match flash animates emission via `MaterialPropertyBlock` (no material instances). |
| Gems (later) | Shader Graph Lit | Fresnel rim + fake inner refraction (matcap) for a "glass gem" look. Avoid Complex Lit clear coat on low-end Android. |
| Core | Unlit HDR | Emission intensity 2–6, driven by pressure |
| Shards | Unlit/Particles + additive glow sprite | Mesh shards in the gem colour, 3 mesh variants |
| Background | Unlit gradient quad + particle field | No lighting cost |

### 7.3 Lighting
- One Directional key light, warm white `#FFF4E8`, intensity 1.2, from the upper-left (rotation ~(40°, -30°, 0)). **No realtime shadows.**
- Ambient: Gradient mode, sky `#2A2366`, ground `#0A0820`.
- Rim/spec comes from the reflection probe, which is the main source of shine.

### 7.4 Post-processing (single global Volume)
| Override | Value |
|---|---|
| Bloom | Threshold 0.9, Intensity 0.8, Scatter 0.7, High Quality Filtering off (mobile) |
| Tonemapping | **Neutral**. ACES shifts saturated pink/orange, so it is avoided. |
| Color Adjustments | Saturation +10, Contrast +8 |
| Vignette | Intensity 0.30, Smoothness 0.4, colour `#07061A` |
| Chromatic Aberration | 0, briefly 0.3 on Game Over only |

URP asset: HDR on, MSAA 4×, Render Scale 1.0 (0.85 on low-end), Post-processing on, Depth/Opaque texture off.

### 7.5 Camera & framing
- **Perspective, FOV 22° vertical** *(tunable)*. A narrow FOV looks nearly orthographic (readable) but keeps some depth, so chrome bevels catch light and shards fly toward the camera. The board faces the camera, with an optional 4° tilt.
- `CameraFramer` runs on start and on resolution or safe-area change:
  - Board diameter `D` (outer ring + 6% margin).
  - Fit to **width**: `dist = (D/2) / tan(hFov/2)`, where `hFov = 2·atan(tan(vFov/2)·aspect)`.
  - If the board would then exceed **58% of the safe-area height** (tablets, 3:4), fit to height instead.
  - Board centre sits at **46% of safe-area height** from the bottom, leaving the top 20% for the HUD and the bottom 15% for the hint and thumb space.
- Tested aspects: 9:16, 9:19.5, 9:20, 9:21, 3:4 (iPad), plus a notch / punch-hole safe area.
- Expected ring band width at 9:19.5 / 1080 px: about 95 px per ring (≈7 mm). This is the minimum comfortable touch target, so **do not exceed 4 rings on phones**.

---

## 8. UI / Screens

UI is built with uGUI + TextMeshPro (TMP ships inside `com.unity.ugui` 2.x in Unity 6). There is one scene, and screens are Canvas groups toggled by `ScreenManager`. Font: a single rounded bold sans with an OFL licence.

| Screen | Contents | Notes |
|---|---|---|
| **HUD** | Top centre: score (large). Under it: `BEST 3,900` (small). Top right: pause button. Pressure is shown **diegetically** through core glow, plus a thin arc gauge around the core. Combo label near the core. | No full-width bars, keeping the board clean |
| **Start** | Logo, board idling (slow auto-spin, attract mode), "Tap to play", best score, settings cog. Optional personal line (see Open Questions). | The first tap starts the run with no extra screen |
| **First-run hint** | Animated finger arc on the outer ring: "Swipe to spin". It disappears after the first match. | Shown only on the first run (saved flag) |
| **Pause** | Resume, Restart, Settings, Home. Auto-pause on `OnApplicationPause(true)`. | Board blurred/dimmed behind |
| **Game Over** | "OVERLOAD", score count-up, best, "NEW BEST" stamp, Play Again (large, thumb zone), Home. | Play Again is reachable within 1.5 s |
| **Settings** | Toggles: Sound, Music, Haptics, Bold Shapes. Version string. | Saved immediately |

---

## 9. Technical Architecture (Unity 6 + URP)

### 9.1 Packages
| Package | Use |
|---|---|
| Universal RP 17.x | Rendering |
| Input System 1.x | `EnhancedTouch` API for touches; mouse emulation in the Editor |
| uGUI 2.x (incl. TextMeshPro) | UI |
| Test Framework | EditMode tests |
| **Tweening** | **Recommended: PrimeTween (MIT licence, zero-alloc, free).** Alternative: DOTween (the free version uses its own permissive licence and is fine for a non-commercial gift; Pro is paid). Or a ~200-line custom `Tweener` if no third-party code is wanted. Put all tween calls behind `IFeedbackAnimator` so the library can be swapped. |
| Haptics | Small custom native bridge: Android `VibrationEffect` via `AndroidJavaObject`; iOS a ~30-line `.mm` plugin using `UIImpactFeedbackGenerator`. `Handheld.Vibrate` is too coarse. |

### 9.2 Folder structure
```
Assets/_Project/
  Scripts/
    Core/            OrbitRings.Core.asmdef   (noEngineReferences = true)
    Game/            OrbitRings.Game.asmdef   (refs Core)
    UI/              OrbitRings.UI.asmdef     (refs Core, Game)
    Platform/        Haptics bridges, SaveSystem
  Tests/EditMode/    OrbitRings.Tests.asmdef  (refs Core, nunit)
  Art/ Materials/ Meshes/ Textures/ Cubemaps/ VFX/
  Audio/ SFX/ Music/ Mixer/
  Prefabs/ Board/ UI/ FX/
  Settings/ URP/ Volume/ GameTuning.asset
  Scenes/ Main.unity
Plugins/iOS/ HapticsBridge.mm
```

### 9.3 Classes
| Class | Asm | Responsibility |
|---|---|---|
| `BoardConfig` | Core | Plain data: R, S, K, tier table. Built from the `GameTuning` SO. |
| `BoardModel` | Core | `byte[] cells`, `ringOffset[]`, `Rotate(r,d)`, `Get/Set`, `Hash()`, `Clone()` |
| `Pcg32` (`IRandom`) | Core | Deterministic RNG; separate gameplay/fx streams |
| `MatchResolver` | Core | `FindMatches(board) -> List<int>`, `FindNearMisses(board)` |
| `MoveAnalyzer` | Core | `HintCount`, `FindOneStepMoves`, `FindTwoStepMove` |
| `Spawner` | Core | Initial board, `FillWedge`, `ConstructRescue` |
| `ScoreSystem` | Core | Chain tracking, `stepScore` formula |
| `PressureSystem` | Core | P update order, tier lookup, game-over flag |
| `GameSession` | Core | Orchestrator: `StepResult ApplyStep(int ring, int dir)`. Owns all of the above and keeps a move log. |
| `StepResult` | Core | Immutable struct: rotation, matched wedges + colours, near-misses, refills, scoreDelta, chain, P before/after, tierChanged, gameOver |
| `SwipeResolver` | Core | Pure gesture math (§2.3), unit testable |
| `GameController` | Game | MonoBehaviour root: state machine (Attract → Playing → Paused → GameOver), owns `GameSession`, input buffer/lock window, dispatches `StepResult` |
| `InputController` | Game | Reads `EnhancedTouch`, feeds `SwipeResolver`, raises `OnStep(ring,dir)` and `OnDragLean(ring,angle)` |
| `BoardView` / `RingView` / `GemView` | Game | Builds the board from the model; ring pivot rotation with retargeting tweens; gem pool; plays clears/refills from `StepResult` |
| `FeedbackController` | Game | Maps events to VFX, camera shake, popups, post-FX pulses |
| `AudioManager` | Game | Pooled `AudioSource`s, pitch control, Mixer groups (SFX/Music), mute flags |
| `HapticsService` | Platform | `Light/Medium/Heavy/Pattern`, respects the setting, no-op in the Editor |
| `CameraFramer` | Game | §7.5 framing and safe area |
| `SaveSystem` | Platform | PlayerPrefs: `best`, `settings.*`, `firstRunDone`, `gamesPlayed`, `lastSeed` |
| `ScreenManager` + `HudView`, `StartScreen`, `PauseScreen`, `GameOverScreen`, `SettingsScreen` | UI | Display only; subscribe to controller events |
| `DebugOverlay` | Game | Dev builds: seed, hash, P, tier, hint count, "show hints", "force game over" |

### 9.4 Model/view separation & event flow
```
Touch -> InputController -> SwipeResolver -> GameController.RequestStep(r,d)
   -> [lock window? -> buffer] -> GameSession.ApplyStep(r,d) -> StepResult
   -> C# events: OnStepResolved(StepResult)
        |- BoardView.Play(result)        (rotation, shatter, refill)
        |- FeedbackController.Play(result)
        |- AudioManager / HapticsService
        '- HudView.Refresh(score, best, P, chain)
```
- Core has **no** UnityEngine references (enforced by asmdef). The view never mutates the model, and the model never knows about the view.
- The view is driven only by `StepResult` commands. A **debug assertion** after each step compares every `GemView` colour id with the model.
- `GameTuning` (ScriptableObject) → `BoardConfig` at run start. Tuning changes take effect on the next run.

### 9.5 EditMode tests (Core only)
- Rotate `+1` then `-1` = identity; 8 × `+1` = identity; offset counter correct.
- Match detection: none, single, multiple, all-8 wedges; near-miss detection.
- Refill never produces an at-rest match (property test: 10,000 seeds × 200 random moves).
- `HintCount >= minHints` after every refill and at start (same property test).
- `ConstructRescue` always yields an exact one-step match and no instant match.
- Determinism: same seed + move list → same `Hash()`, score and P.
- Score formula table (§2.8) and chain window edge cases (steps 3 vs 4).
- Pressure order: a matching step at P=98 does not end the game; a non-matching step at P=97 with cost 4 does.
- `SwipeResolver`: ring picking at band edges, core/outside ignore, direction sign at 12/3/6/9 o'clock, dead zone at 45°, multi-step ratchet, flick.
- Bot sim (non-asserting report test): a random-swipe bot's average run length per tier. Use it for tuning.

---

## 10. MVP Scope & Milestones

**In MVP:** endless mode, 4×8 board, 4+1 colours, pressure, tiers 1–5, combos, idle hint, full juice spec, the screens in §8, best score, Android + iOS builds.
**Out of MVP:** special gems, levels, ring growth, daily seed, music variations, mid-run save (a run is lost when the app is killed; it auto-pauses on background).

### M1 — Logic + debug view
- [ ] Create a Unity 6 URP project (Mobile template), set portrait-only, and add the asmdefs from §9.2
- [ ] Implement `BoardModel`, `Pcg32`, `MatchResolver`, `MoveAnalyzer`, `Spawner` (incl. rescue)
- [ ] Implement `ScoreSystem`, `PressureSystem`, `GameSession`, `StepResult`
- [ ] Write the EditMode tests in §9.5 (except SwipeResolver)
- [ ] Debug view: IMGUI or simple quads in a circle, coloured by id; keyboard 1–4 + ←/→ rotate rings
- **Accept:** all tests green; a 10k-seed property test runs in < 10 s; a full run is playable with the keyboard to game over; the debug overlay shows seed, hash, P and hints.

### M2 — Input + rotation feel
- [ ] `SwipeResolver` + tests; `InputController` with EnhancedTouch (+ mouse in the Editor)
- [ ] `RingView` pivot rotation, `OutBack` 90 ms, retargeting, drag lean
- [ ] Ratchet tick sound + light haptic (placeholder assets OK)
- [ ] `CameraFramer` with safe area
- **Accept:** on a real phone, 20 consecutive swipes on each ring rotate the intended ring 100% of the time (tester log); time from step fire to visible motion ≤ 1 frame; rapid flicks (5/s) are never lost or doubled; layout correct on 9:16 and 9:20 + notch.

### M3 — Match, refill, score in the real view
- [ ] Gem prefabs (placeholder meshes), pooled `GemView`
- [ ] Match flash → hide → refill animation from the core, driven by `StepResult`
- [ ] 120 ms lock window + 2-step buffer
- [ ] HUD score/best/pressure arc/combo label (basic)
- [ ] View↔model consistency assertion
- **Accept:** 15-minute soak with random fast swipes: zero desync assertions; never an at-rest match; a new player loses their first run in no less than 90 s on average (3 testers) and says "one more".

### M4 — Juice & visuals
- [ ] Final ring/gem meshes with facet icons; chrome/gem materials; reflection cubemap; lighting
- [ ] Post-processing Volume (§7.4); background gradient and particles
- [ ] Shards, sparks, popups, core states, camera shake, tier-up, warning, game-over sequence
- [ ] Final SFX set with pitch logic; haptics bridges (Android/iOS)
- [ ] Colour-blind check (simulator) and Bold Shapes setting
- **Accept:** every row of §6 is implemented and timed (verified with slow-mo capture); 60 FPS stable on the target low-end Android device (e.g. a 4-year-old mid-range phone) during a multi-match; all 5 colours are distinguishable in protan/deutan/tritan simulation by shape alone.

### M5 — UI + save
- [ ] Start (attract mode), first-run hint, Pause, Game Over, Settings screens
- [ ] `SaveSystem` (best, settings, firstRunDone, gamesPlayed, lastSeed)
- [ ] Auto-pause on background; Android back button = pause/back
- **Accept:** cold start → playing in ≤ 2 taps; the best score survives an app kill; settings toggles take effect immediately and persist; no UI overlaps the board on any tested aspect ratio.

### M6 — Android / iOS builds
- [ ] Android: IL2CPP, ARM64, min API per the Unity 6 default, App Bundle + APK for sideloading; icon and splash
- [ ] iOS: Xcode project, signing, TestFlight or direct device install; haptics plugin verified
- [ ] Performance pass: draw calls < 60, no GC alloc per step (Profiler), build size < 60 MB
- [ ] Final tuning pass using bot-sim reports + playtests
- **Accept:** installs and runs on at least 1 Android and 1 iOS device; 30-minute session with no crash, no stutter > 50 ms, and no battery or thermal complaints; the friend can play without any explanation.

---

## 11. Open Questions (need a human decision)

1. **Loss model:** Is Core Pressure (move-based, no clock) the right tension, or should there also be a pure "Zen" mode with no loss for relaxing?
2. **Multi-step drag:** keep the ratchet (up to 3 steps per gesture), or strictly 1 step per swipe for maximum simplicity?
3. **Ring count onboarding:** start every run at 3 rings and add the 4th at Tier 2 (a stronger growth moment, more view work), or fixed 4 rings for MVP?
4. **5th colour:** add violet at Tier 4 (planned), or keep the strict 4-colour palette and escalate only through cost and hints?
5. **Personal touch:** include a personal message or name on the Start screen or a special "new best" line for the friend? Any favourite colour to swap in?
6. **Target platforms:** Android only, or iOS too? iOS needs an Apple developer account (or a 7-day free-signing reinstall cycle).
7. **Tween library:** PrimeTween (MIT), DOTween (free tier), or custom? Any rule against third-party code?
8. **Audio sourcing:** create SFX ourselves, use CC0 libraries, or buy a pack? Is music wanted at all?
9. **Idle hint:** on by default after 6 s, opt-in via settings, or never (purist)?
10. **Combo window:** move-based (3 steps, deterministic) as specified, or does a time-based window feel better in playtests?
11. **Distribution:** sideloaded APK / TestFlight only, or publish to the stores (needs a privacy policy, store assets, age rating)?
12. **Mid-run save:** acceptable to lose a run when the OS kills the app, or add session serialization in MVP?
