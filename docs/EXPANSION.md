# Grabbradius — Mega Brainstorm (powers · tech · animation · features · UI · colors · board · events)

The kitchen-sink session. Grounded in the current game: ~54 powers across Mobility /
Terrain / Combat / Defense / Utility / Synergy / Network (common/uncommon/rare; triggers
consumable/passive/permanent), tile kinds Normal/Wall/Trench/Hole/Scorched/Lava + an
elevation system, orbs that grant powers, 6 team colors, three.js addon EffectComposer +
UnrealBloom.

Legend: 🟢 cheap / 🟡 medium / 🔴 heavy · ⭐ = standout.

---

## 1. New POWERS (by category — names + one-line effect)

### Mobility
- ⭐ **Charge** — slide in a straight line until blocked; capture the first enemy you hit.
- **Blink Dash** — move, then take one extra step.
- **Phase Walk** — pass *through* one enemy/wall this move.
- **Leap** — jump exactly 2 tiles over anything (ignores terrain).
- **Grapple** — pull one enemy within 3 tiles one step toward you.
- **Recall** — teleport back to your starting tile.
- **Slipstream** — if you end next to an ally, it also gets to move.
- ⭐ **Comet** — long dash that leaves a scorched trail behind you.
- **Zephyr** — move twice this turn, but you can't capture.
- **Anchor** (passive) — can't be pulled/pushed/teleported by enemies.
- **Tunnel** — move underneath a wall/trench to the other side.

### Terrain
- ⭐ **Bridge** — lay a temporary tile across a hole/trench for N turns.
- **Quicksand** — mark a tile; the next piece to enter is trapped one turn.
- **Frost Tile** — pieces entering slide one extra tile in their travel direction.
- **Conveyor** — tile shoves whatever's on it one direction each turn.
- **Pillar** — raise a single impassable column (taller than a wall).
- **Geyser** — launch a piece up and set it down on a chosen nearby tile.
- ⭐ **Teleport Pads** — place two linked tiles; step on one, exit the other.
	- new maps 
- **Minefield** — bury 1–3 hidden mines on chosen tiles.
- **Sinkhole** — a tile that deepens each round until it becomes a hole.
- **Overgrowth** — vines block a tile for a few turns, then wither.
- **Magnetize** — a tile that pulls adjacent pieces onto it.
- **Salt the Earth** — a tile that can't be built on or buffed.

### Combat
- ⭐ **Railgun** — pierce a straight line, capturing every enemy in it.
- **Mortar** — lob over walls onto a tile; small AOE on impact.
- ⭐ **Chain Lightning** — arcs between adjacent enemies, capturing the chain.
- **Flamethrower** — a cone of fire that captures + scorches.
- **Cryo Blast** — freeze enemies in a radius; they skip their next move.
- **Venom** — poison a piece; it dies in 2 turns unless cleansed.
- **Shockwave** — push all adjacent enemies back one tile.
- **Execute** — instantly capture an enemy that's already isolated/cornered.
- **Sacrifice** — destroy your own piece to take all adjacent enemies with it.
- **Ricochet Shot** — a shot that bounces off walls to hit around corners.
- **Decoy Bomb** — drop a fake "piece" that detonates when an enemy is near.

### Defense
- ⭐ **Shield** — block the next capture (one-time).
- **Bunker** — immobile but immune for 2 turns.
- **Counter** — auto-capture anything that captures this piece.
- **Stoneform** — become an immovable wall for a turn (blocks + protects).
- **Regenerate** — the first time this piece is captured, it respawns once.
- **Aegis** — adjacent allies can't be captured while you live.
- **Smokescreen** — hide a 3×3 area from enemies for a turn.
- **Ward** — immune to all powers for 2 turns.
- **Hologram** — spawn a decoy copy; enemies can't tell which is real.

### Utility
- ⭐ **Scan** — reveal every enemy inventory within a radius (bluff-buster).
- **Jammer** — disable enemy powers within a radius for a turn.
- **Hack** — take control of one enemy piece for a single move.
- **Beacon** — mark a tile now; teleport to it on a later turn.
- **Drone** — deploy a scout that reveals fog / spots invisible pieces.
- **Duplicate** — copy an adjacent ally's currently-held power.
- **Time Bank** — store an unused move to spend on a future turn.
- **Cleanse** — strip debuffs from a piece (anti-venom/EMP/poison).
- **Foresight** — preview where the next orbs will spawn.

### Synergy
- ⭐ **Rally** — all your pieces gain +1 move this turn.
- **Formation** — adjacent allies share each other's permanent buffs.
- **Phalanx** — allies in a line can't be captured from the front.
- **Link** — bind two pieces; they move together as one.
- **Resonance** (passive) — stronger the more allies are adjacent.
- **Inspire** — adjacent allies may move again this turn.
- **Hive** (passive) — pieces clustered together slowly regen powers.

### Network (tech / sabotage)
- ⭐ **Virus** — disables a piece and spreads to an adjacent enemy each turn.
- **Trojan** — gift an enemy a "power" that's secretly a delayed bomb.
- **Firewall** — a line your powers pass but enemy powers don't.
- **Overload Node** — sabotage a tile so the next power cast on it backfires.
- **Surveillance Grid** — permanent vision of a quadrant.

### New categories worth opening
- **⏳ Temporal** — *Rewind* (undo the last enemy action), *Time Stop* (skip an enemy's
  next turn), *Haste/Slow*, *Echo* (repeat your last action), *Stasis* (freeze a piece:
  can't move but can't be captured).
- **🎭 Illusion** — *Mirage* (a field of fake pieces), *Doppelganger* (clone an enemy),
  *Cloak* (invisible until it acts).
- **💰 Economy/Orb** — *Orb Magnet* (pull orbs toward you), *Prospector* (orbs grant +1),
  *Alchemy* (fuse two commons → one uncommon).
- **🐣 Summon** — *Turret* (a stationary auto-capturer for N turns), *Totem* (buffs nearby
  allies), *Swarm* (spawn two fragile minion pieces).
- ** new maps
 	like a map that is split up by a gap and only way to pass is by a teleport pad or something like that
> Design knobs to keep it balanced: every power needs a **counter** (Cleanse vs debuffs,
> Ward vs powers, Scan vs bluff), a **rarity** that gates power level, and a **tell** so
> opponents can read/anticipate it. Lean on the **Synergy** category to make combos the
> skill ceiling.

---

## 2. Rendering / shaders / post-processing stack (three.js)
You're on three r171 with the addon `EffectComposer`. Recommended modern stack:
- ⭐ **pmndrs `postprocessing`** (`npm i postprocessing`) — THE library. Merges Bloom (+
  **SelectiveBloom**), Vignette, Chromatic Aberration, Noise/grain, DoF, SMAA, God Rays,
  LUT3D into a single efficient pass. Replace the addon composer with this.
- ⭐ **N8AO** (`npm i n8ao`) — best-in-class ambient occlusion for three; plugs into
  `postprocessing`. Beats three's built-in SSAO/GTAO on quality+perf.
- ⭐ **three-custom-shader-material (CSM)** (`npm i three-custom-shader-material`) — extend
  built-in PBR/standard materials with your own shader chunks **while keeping lighting,
  shadows, and the env map**. Perfect for fresnel rims, dissolve, flowing lava, anodized
  tints — without rewriting materials from scratch. Huge time-saver vs raw `ShaderMaterial`.
- ⭐ **three.quarks** (`npm i three.quarks`) — a real GPU-friendly particle system for
  embers, dust, dissolve debris, soul-wisps, orb sparkles. Way nicer than hand-rolled Points.
- **GSAP** (`npm i gsap`) — timelines + easings/springs for both UI and 3D property tweens.
  Replaces hand-written lerps; anticipation/overshoot for free.
- **Theatre.js** (`@theatre/core`) — keyframe + sequence the camera for the killcam, match
  intros, victory orbits. Visual editor in dev, plays back in prod.
- **lygia** — drop-in GLSL function library (noise, sdf, lighting) for custom shaders.
- **lil-gui + stats.js** — live tuning + an FPS readout while you dial effects.
- **Trails**: `three.meshline` or a GPU trail for piece motion streaks.

**Future-facing (optional):** three's **TSL (Three Shading Language)** + **WebGPURenderer**
(`three/webgpu`, `three/tsl`) — write shaders as JS nodes, run on WebGPU with a WebGL2
fallback, and unlock compute (huge particle counts, GPU sims). It's the direction three is
heading; adopt when you want compute particles or to escape GLSL. **Stay on WebGL2 +
`postprocessing` for now**; it's stable and ships everywhere.

**Recommended migration order:** postprocessing (selective bloom + vignette/CA/grain) →
N8AO → CSM for piece fresnel + tile/lava shaders → three.quarks for particles → GSAP for
motion → Theatre.js when you build the killcam.

---

## 3. Animations to add / improve
- **Pieces:** arced hop + squash/stretch on move; capture **dissolve/shatter** in team
  color + shockwave ring; spawn **assemble/materialize**; 
  selection **lift + ground ripple**; power-pickup flourish (you have some); banking/tilt
  into travel; motion trail.
- **Tiles:** animate **every** state change (wall **rises** w/ grind+dust, trench **sinks**,
  lava **erupts**, hole **caves in**); flowing lava; scorch **glow-then-cool**; wall shimmer.
- **Orbs:** spawn portal + descent; idle float/rotate; **collect streak** sucked into the piece.
- **Camera:** idle breathing/parallax; rack focus to selection; **killcam**; match-intro
  flyover; victory orbit.
- **UI:** number **ticking** (piece counts, scores); staggered list reveals (you do some);
  card pops (have); button press depress; hover micro-motions; toast polish.
- **Transitions:** lobby→game **wipe**, game→results, rematch reset (clean fade, not a snap).
- **Feel layer:** screen shake + hit-stop (have) → add **freeze-frames** + **time dilation**
  on big captures; choreograph/stagger so things don't all fire at once.
- **Easing pass:** replace remaining linear lerps with eased/spring motion (GSAP). This one
  change quietly lifts the whole game's polish.

---

## 4. More game features
- **Modes:** Blitz (10–15s turns), King of the Hill (hold center tiles), Fog of War, Last
  Stand (orbs ramp as you lose), Teams (2v2/2v3/4v1), Capture-the-Flag, Control Points,
  Survival vs neutral waves.
- **Maps:** non-rectangular boards (cross, ring, asymmetric), pre-placed terrain, a **map
  pool**, eventually a **map editor**. Map = huge replay value for near-zero engine cost.
- **Custom games:** configurable turn timer, orb frequency, which power categories are in
  the pool, starting powers, friendly fire — a rules panel in the lobby.
- **Power draft / ban-pick** pre-match.
- **Single-player:** AI bots (greedy → minimax), **puzzle mode** ("win in 3 moves"),
  **campaign** with set-piece boards.
- **Progression:** profiles/stats (earlier doc), MMR/ranked, **leaderboards**, seasons,
  achievements, cosmetic unlocks, **power mastery**.
- **Social:** spectators, **replays** (you already keep the event stream), friends,
  tournaments/brackets, Discord rich presence.
- **Accessibility/QoL:** quality tiers, keybinds, colorblind modes, reduced-motion path.

## 5. UI elements & lobby improvements
**Lobby**
- ⭐ **Mode + map selector** with a thumbnail and a rules summary chip.
- ⭐ **Team assignment** UI (drag players into team columns; pick team colors).
- **Spinning board preview** behind the lobby panel (live 3D ambience).
- **Player cards** with level / win-rate / avatar; later, avatar customization.
- **Ready-check + auto-countdown** when everyone's ready (you have ready/progress).
- **Lobby chat**, **region/ping** display, **spectator slots**, **invite QR** (you have
  copy-link), Discord presence.
- **Faction / loadout pick** if you add factions.

**In-game HUD**
- ⭐ **Turn-order tracker** (who's up next, around the table).
- ⭐ **Threat overlay** (toggle: tiles enemies can reach next turn).
- **Minimap** for big boards; **power radial** quick-cast; **end-of-turn recap** toast.
- **Pings** ("attack here", "careful", "help") + an emote wheel (you have emotes).
- **Scoreboard (Tab)** with live per-player stats; **objective tracker** for modes.
- **Action/history timeline** with click-to-highlight tiles.
- **Animated AOE tooltips** (the visual half of inline range preview).
- **Settings**: quality tier, keybinds, accessibility, separate music/SFX volume.

## 6. Better team colors
Current set (#ff3b6b, #36c5ff, #3bff9d, #ffd23b, #b06bff, #ff8f3b) is decent but
**red/orange/gold blur** at small size and it isn't colorblind-tested. Goals: max **hue +
value** separation, colorblind-safe, all readable as a small glowing dot.

A refined neon set (test in a CVD simulator before committing):
| Seat | Name | Hex | Note |
|---|---|---|---|
| 1 | Vermilion | `#ff4d4d` | warm red, distinct from orange |
| 2 | Azure | `#39b6ff` | clean blue |
| 3 | Emerald | `#33e0a1` | blue-green (separates from yellow) |
| 4 | Amber | `#ffc23d` | yellow-gold |
| 5 | Violet | `#b06bff` | purple |
| 6 | Magenta | `#ff5bd0` | pink (separates from red + violet) |

Notes:
- This drops the clashy **orange** for **magenta**, so red/pink/violet stay distinct.
- Consider an **Okabe-Ito**-inspired palette for a guaranteed colorblind-safe option,
  selectable in Settings (you already have high-contrast mode to build on).
- Pair every color with a **secondary cue** (per-team glyph/emblem + rim pattern) so
  identity survives at 6 players and for colorblind users.
- Give teams **names + crests** (not just "Red") — instant flavor and a hook for cosmetics.

## 7. Orbs & other things ON the board
**Orb glow-up:** 3D refractive gem, rarity-colored, with a **light beacon** + orbiting
sparkles + a ground glow; a **spawn portal** that opens and drops it; a **collect streak**
into the piece.

**Orb *types* (not just "power orb"):**
- ⭐ **Power orb** (current) · **Bonus-move orb** · **Score/treasure orb** (for point modes)
  · **Mystery orb** (random good *or* bad) · **Cursed orb** (great power, small risk) ·
  **Elemental orbs** tied to terrain (fire orb near lava buffs fire powers).

**Things on the board besides orbs:**
- ⭐ **Terrain features:** water, ice, **portals/teleport pads**, **jump pads**, healing
  tiles, buff tiles, spike/hazard tiles, **conveyor belts**, bridges, fog tiles.
- **Pickups:** power-up **crates** (smash for an orb), **relics/artifacts** (carry one for a
  persistent bonus), **bombs**, **keys/doors** (gate areas).
- **Neutral entities:** wandering **creeps**, destructible **obstacles** (crates/boulders),
  **shrines/totems** (capture for a buff), **turrets**.
- **Objectives:** **flags**, **control points**, an extractable **VIP**, a central **crown**
  tile worth holding.
- **Roaming hazards:** a moving **lava front**, **meteor strikes**, a rising **flood**, a
  storm cell that sweeps the board.
- **Ambience (off the play grid):** floating debris, distant structures, banners, a central
  **monument**, parallax background layers — depth without affecting rules.

## 8. Events — limited-time, rare, random, and details
**Mid-match random events** (low chance each game, big drama):
- ⭐ **Meteor shower** — random tiles crater into holes.
- ⭐ **Orb storm** — a flood of orbs spawns.
- **Solar flare** — everyone's powers supercharged for one turn.
- **Earthquake** — board-wide elevation reshuffle.
- **Eclipse** — temporary fog of war rolls in.
- **Power surge** — every player draws a free power.
- **Gravity flip / board rotates** 90°.
- **Tile of Fortune** — a golden tile appears; capturing it grants a reward.
- **Boss spawn** — a tough neutral piece everyone must deal with.

**Rare events** (uncommon, high stakes): a **Relic** spawns (carry-to-win bonus), a
**portal** to a bonus mini-board, a roaming **Champion** neutral that drops a rare power.

**Limited-time / seasonal (live-game cadence):**
- ⭐ **Weekly modifier** ("this week: 10s turns" / "double orbs" / "all-Combat pool").
- **Seasonal skins** — Halloween (pumpkin orbs, fog board), Winter (ice board), etc.
- **Daily challenge seed** (everyone plays the same board/orbs).
- **Event playlists** — a special mode live for a weekend.
- **Community goals** — collectively capture N pieces this week → unlock a board skin.
- **Leaderboard races** with cosmetic rewards.

**Details / soul (the small stuff that sells it):**
- Match **intro**: camera flyover + a "VS" splash in the teams' colors.
- **Announcer / crowd** reactions on big plays ("Triple capture!").
- Piece **personality** — idle fidgets, lean away from nearby enemies.
- **Weather / time-of-day** tint on the board.
- **Easter eggs** — a secret power, a rare cosmetic, a code.
- **Loading tips / lore** + varied win/lose **title cards** (you already have title cards).
- Reactive **particles** on events; ambient distant **sounds**.

---

### If you only chase a few of these
- **Powers:** ship **Charge, Railgun, Chain Lightning, Shield, Rally, Scan** — a spread that
  adds offense, defense, vision, and a combo enabler. Each has an obvious counter.
- **Tech:** **postprocessing + N8AO + CSM + three.quarks** is the engine glow-up backbone.
- **Board:** **teleport pads + crates + one roaming hazard** add the most play-variety per
  unit of work.
- **Events:** a **weekly modifier** + **2–3 mid-match random events** make every session feel
  alive for very little code (you already have a deterministic seed + event stream to build on).
