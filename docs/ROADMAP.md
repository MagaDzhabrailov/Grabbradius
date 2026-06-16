# Grabbradius — Roadmap

A sequenced plan distilled from [VISUALS](VISUALS.md), [IDEAS](IDEAS.md), [PIECES](PIECES.md),
and [EXPANSION](EXPANSION.md). Those docs are the *menu*; this is the *order to eat in*.
Each sprint has a theme, a goal, concrete items (cross-referenced to the source doc), and a
rough effort tag (🟢 small / 🟡 medium / 🔴 big). Sprints are roughly 1–2 sittings each.

---

## ✅ Shipped so far

- **Sprint 1 (VISUALS)** — beveled tiles (normal-map), animated tile transitions, capture
  dissolve + shockwave, selective bloom (threshold fix), ACES. *(AgX/vignette/CA/grain/
  reflective-floor/RectAreaLights were tried and reverted per review.)*
- **Pieces** — three switchable art directions (coin / crystal / totem) + universal wins
  (under-glow pool, fresnel rim, hover bob, heartbeat core, carry motes).
- **Audio/UI** — outro/suspense music, theme switcher, screen shake + hit-stop, capture
  soul-wisp, power loadout drawer.
- **This session:**
  - **Jump-Proof → Droideka flow-shield** (real pmndrs flow-shield GLSL: fresnel + hex grid
    + flowing simplex noise + noise-dissolve reveal; team-coloured). `shieldMaterial.ts`.
  - **Music fixes** — outro path (`.opus`) + in-game bed wired up (`audio.ts`).
  - **Tile FX glow-up** (`tileFx.ts`): **lava** = flowing molten shader + pulsing cracks +
    breathing + rising embers + heat shimmer + warm bounce tint; **holes** = void abyss disc
    with inner glow + falling motes + crumbling rim + inward-collapse debris on creation;
    **walls** = energised scanline. **Grow antenna** now tilts 45° NE (reads from top-down).

> This knocked out most of **VISUALS Sprint 2 §4** (lava, holes, wall shimmer). What remains
> of the old "Sprint 2" — quality tiers, art-direction commitment, LUT, move juice, orbs,
> material upgrades — is folded into **Sprint A / B** below.

---

## Guiding principles (don't lose these between sprints)

1. **Commit to ONE art direction** (VISUALS §9). The single biggest 7→10 lever. Recommend
   **A) Neon Holo War-Table** (closest to today). Then **limit the palette** — team colours
   are the only saturated hues, everything else neutral.
2. **Gate heavy FX behind a quality tier.** GTAO is already built and off; DoF/SSR/dynamic
   lights should ship the same way so weak machines stay at 60fps.
3. **Every new power needs a counter + a tell** (EXPANSION §1). Combos are the skill ceiling.
4. **Readability beats spectacle.** A move you can't read isn't fun no matter how shiny.

---

## Sprint A — "Finish the look" (visual cohesion) ⭐ do next

**Goal:** the board stops looking like three vibes and becomes one graded, cohesive scene.

- 🟡 **Quality-tier setting (Low/Med/High)**, persisted, wired to the Settings popover. Flips
  the already-built **GTAO** on for Med/High; High later adds DoF + dynamic lights. *Do this
  first — it gates everything heavy.* (VISUALS §11.1)
- 🟡 **Pick the art direction + limit the palette** (VISUALS §9, PIECES §8). Neon Holo:
  brighter emissive seams, kill remaining matte, team-colour-only saturation.
- ~~🟡 **Color-grade LUT pass** (`LUTPass`) — one cinematic palette; the "why does AAA look
  graded" secret sauce. (VISUALS §2)~~ **✅ shipped** — procedural display-space ShaderPass
  (teal-orange split-tone: `lift/gain/sat` uniforms, no asset needed); also tightened
  key/fill ratio (key 1.0→1.4, hemi 0.85→0.55) + slow rim-light drift so highlights crawl.
- ~~🟡 **Scorched terrain polish** — completes the lava/hole/scorched trio: glow-then-cool on
  fresh scorch + drifting ash wisps + a spreading scorch decal. (VISUALS §4)~~ **✅ shipped** —
  persistent `ashMotes` particle pool (warm grey, rising, shared across all scorched tiles,
  mirrors the ember/holeMote pattern); expanding charred decal ring added to `startScorchCooldown`
  on the lava→ash transition.
- 🟢 **Material upgrade** — piece body → `MeshPhysicalMaterial` clearcoat so highlights mill
  the metal; subtle tile roughness variation. (VISUALS §6, §11.7)

## Sprint B — "Game feel / juice"

**Goal:** every move and capture feels satisfying.

- 🟡 **Move juice** — arced hop + squash/stretch + landing dust + short motion trail, with
  anticipation/overshoot easing instead of linear lerp. (PIECES §5, VISUALS §6)
- 🟡 **Selection upgrade** — light beam from above + ground ripple + slight lift. (PIECES §5)
- 🟡 **Orb glow-up** — flat sprite → rotating refractive gem + vertical light beacon +
  ground-glow decal + a **collect streak** into the piece (the `orbCollected` event exists).
  (VISUALS §7, EXPANSION §7)
- 🟢 **Idle breathing + turn pulse** — all of the active player's pieces breathe their
  under-glow once at turn start. (PIECES §5)
- 🟢 **True noise-clip capture dissolve** with a hot team-colour edge (upgrade the stylised
  one). (VISUALS §6)

## Sprint C — "Readability & control" ⭐ highest gameplay value per hour

**Goal:** the player always knows what's possible and what's threatening.

- ⭐🟡 **Inline range / AOE preview** — hovering a power/piece paints the exact tiles it hits
  before committing. Reuses `computeCandidates`/`computePieceTargets`. (IDEAS §1)
- ⭐🟢 **Threat overlay (danger heatmap)** — hold a key to tint every tile an enemy can reach/
  hit next turn. Reuses `clientLegalMoves`. (IDEAS §10)
- ⭐🟢 **Turn-order tracker** + **end-of-turn recap toast** ("+2 captured · −1 lost · gained
  Teleport"). (EXPANSION §5, IDEAS §10)
- 🟢 **Keyboard shortcuts** (Space end turn, Esc deselect, 1–9 powers, Tab cycle pieces) +
  **animated AOE tooltips**. (IDEAS §4, §10)

## Sprint D — "Signature moments & audio depth"

**Goal:** memorable highs + a soundtrack that reacts to the match.

- ⭐🔴 **Animated killcam** (flagship) — on a team's last-piece capture: freeze, letterbox,
  2–3 slow-mo angles graded in the victim's hue. Uses `cameraBase` + `hitStop`. (IDEAS §10)
- 🟡 **Dynamic music intensity** — now that the in-game bed plays, layer percussion/tension
  as total board pieces drop; **low-health heartbeat** when you're down to your last piece.
  (IDEAS §3, §10)
- 🟡 **Victory podium** + 🟢 **reusable cinematic letterbox** layer. (IDEAS §10)
- 🟢 **Per-player capture stingers** (pitch by seat) + **announcer VO** ("Double capture!").
  (IDEAS §3)

## Sprint E — "Depth & replayability" (bigger bets, pick à la carte)

**Goal:** more reasons to come back. Each is independently shippable.

- 🟡 **New powers** — a spread with built-in counters: **Charge, Railgun, Chain Lightning,
  Shield, Rally, Scan**. (EXPANSION §1)
- 🔴 **Game modes** — Blitz, King of the Hill, Fog of War, Last Stand. (EXPANSION §4)
- 🟡 **Board features** — teleport pads + smashable crates + one roaming hazard (most
  variety per unit of work). (EXPANSION §7)
- 🟡 **Mid-match random events + a weekly modifier** — leans on the existing deterministic
  seed + event stream. (EXPANSION §8)
- 🔴 **Single-player AI** (greedy → minimax) — unlocks practice/offline; big reach, big effort.

---

## Tech backbone (adopt as the sprints above demand it)

Recommended migration order from EXPANSION §2 — don't do these for their own sake, pull them
in when a sprint needs them:

- **pmndrs `postprocessing`** — merges Bloom + LUT + Vignette + DoF + SMAA into one cheap
  pass and gives true SelectiveBloom. Pull in with Sprint A's LUT. 🟡
- **N8AO** — better/cheaper AO than GTAO; swap in behind the quality tier. 🟡
- **three-custom-shader-material (CSM)** — extend PBR materials with shader chunks while
  keeping lighting/shadows; ideal for the clearcoat/anodize/dissolve work in Sprint A/B. 🟡
- **three.quarks** — GPU particle system; promote the hand-rolled embers/motes/dust here when
  counts grow. 🟡
- **GSAP** — timelines/springs for the Sprint B juice + the Sprint D killcam. 🟢
- 🟢 **Code-split the bundle** (lazy-load the renderer) — Vite warns the chunk is >500 kB.
- 🟡 **Reconcile `powers2.test.ts`** — known pre-existing failures referencing registry powers.

---

### TL;DR — if you do nothing else, do this order
**A** (quality tiers → art direction → LUT) → **C** (range preview + threat overlay) →
**B** (move juice + orbs) → **D** (killcam) → **E** (powers/modes as appetite allows).
Sprint A makes it *look* finished; Sprint C makes it *play* better; both are higher-leverage
than more powers right now.
