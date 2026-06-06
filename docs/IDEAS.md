# Grabbradius — Idea Backlog

A maxed-out brainstorm of things we *could* build next. Nothing here is committed —
it's a menu. Each item has a one-line "why" and, where useful, a "how" hint pointing
at the part of the codebase it'd touch. Check 'em off as you go.

Legend: 🟢 small / 🟡 medium / 🔴 big   ·   ⭐ = high bang-for-buck   ·   ~~struck-through~~ = shipped

> **✅ Shipped so far:** Outro/suspense music · Theme switcher (Ember/Cobalt/Verdant/Mono)
> · Screen shake + hit-stop · Capture soul-wisp particles · Power loadout drawer · UI
> button click SFX · HUD logo fit. (Plus the earlier bug-fix pass: lobby ready flicker,
> entry spacing, HUD overflow, power emoji removal, perfect-theme-on-rematch.)

---

## 1. Game & Mechanics

- [ ] ⭐🟡 **Inline range / AOE preview** — when you hover a power button (or a selected
  piece), paint the exact tiles it will hit *before* you commit: movement radius, the
  3×3 of Collapse Zone, the row/col/radial of an RCR power, blast radius of Kamikaze.
  *Why:* removes guesswork; the #1 readability upgrade. *How:* you already compute
  candidate sets (`computeCandidates`/`computePieceTargets` in `main.ts`) and preview
  RCR (`previewOrientation`); generalise that into a hover handler on every power row
  and feed `view.setHighlights` with a distinct "preview" color.

- [ ] 🟡 **Power synergy combos** — certain power pairs on one piece trigger a bonus
  (e.g. Climb + Diagonal = "Phantom", Jump-Proof + Grow = "Juggernaut"). Surface it in
  the Synergy category you already have.

- [ ] 🔴 **Game modes / rulesets** beyond standard: *Blitz* (15s turns, denser orbs),
  *King of the Hill* (control center tiles for points), *Fog of War* (only see tiles
  near your pieces), *Last Stand* (orbs spawn faster as you lose pieces).

- [ ] 🟡 **Board hazards** — moving lava fronts, drifting orbs, periodic tile collapse on
  a timer. The `tilesChanged` event + tile kinds already exist to build on.

- [ ] 🟢 **Piece veterancy** — a piece that survives N captures gets a small visual crown
  and +1 to one stat. Cheap drama, rewards keeping pieces alive.

- [ ] 🟡 **Draft phase** — before the match, players take turns banning/picking which
  power categories appear in the orb pool. Adds pre-game strategy.

- [ ] 🟢 **Sudden death** — if the turn clock or a round cap is hit with no winner, the
  board starts shrinking (outer ring scorches each round) to force contact.

- [ ] 🟡 **Neutral creeps / orbs that fight back** — a wandering neutral piece that
  captures anyone adjacent, making the center risky.

- [ ] 🔴 **Single-player vs AI** — even a simple greedy/minimax bot unlocks practice and
  offline play. Big reach, big effort.

## 2. UI & Screens

- [ ] ⭐🟢 **Spectator-friendly turn banner** — a slim top-center ticker showing whose
  turn it is + their color, for when the HUD panel is collapsed.

- [x] 🟡 ~~**Power loadout drawer**~~ ✅ — bottom dock of the selected piece's
  consumables as big tappable cards. Shares one `buildPowerControls` builder with the
  side panel (`client/src/ui/loadout.ts` + `powercontrols.ts`).

- [ ] 🟢 **Piece inspector** — click any piece (even enemy) to open a card: owner, public
  buffs, last action. Spyware already reveals hidden inventory — fold that in.

- [ ] 🟡 **Minimap** — tiny board overview in a corner for big boards (5–6 players,
  16×16). Renders piece dots by color; great for situational awareness.

- [ ] 🟢 **Animated number deltas** — when piece count or territory changes, float a
  `+1 / −2` near the roster bar. You already track `pieceCount`/`orbControl`.

- [x] 🟢 ~~**Theme switcher**~~ ✅ — Ember / Cobalt / Verdant / Mono palettes via
  `<html data-theme>`, swatch picker in Settings, persisted. All accents are now
  `rgb(var(--accent-rgb) / a)` so a theme is a 3-line variable swap. *Next:* per-player
  board-tint, or auto-match a theme to your player colour.

- [ ] 🟡 **Replay scrubber** — the server already accumulates the event stream for stats;
  persist it and add a timeline to replay a finished match.

- [ ] 🟢 **Settings: board rotation / camera presets** — top-down vs isometric toggle,
  remember per-player in localStorage (you already persist panel layout there).



## 3. Audio & Music

- [x] ⭐🟢 ~~**Outro song**~~ ✅ — drop `client/public/music/outro.mp3`; it swells in
  when a side is down to 1–2 pieces and ducks to a muffled, far-off mix on the results
  screen (routed through a lowpass `BiquadFilter`).

- [ ] 🟡 **Dynamic music intensity** — layer an in-game bed (`INGAME_MUSIC_FILE` is empty
  today) that adds percussion/tension as total pieces on the board drop.

- [ ] 🟢 **Per-player capture stingers** — pitch the capture sound by the victim's seat so
  you can *hear* who just got hit.

- [ ] 🟢 **Announcer / VO hooks** — "First blood", "Double capture", "Perfect form" — fire
  one-shot voice lines off existing events (`captured`, `perfect_form`).

- [ ] 🟢 **Mute music vs SFX separately** — the volume slider scales SFX only right now;
  add a second slider for the music layer.

## 4. Quality of Life

- [ ] ⭐🟢 **Undo-safe confirmations** — already have a resign confirm; add an optional
  "confirm end turn if you still have moves/powers" toggle.

- [ ] ⭐🟢 **Move/turn history with jump** — clicking a log line highlights the tiles it
  references on the board.

- [ ] 🟢 **Keyboard shortcuts** — `Space` end turn, `Esc` deselect, `F` fullscreen,
  `1–9` activate the Nth power of the selected piece, `Tab` cycle your pieces.

- [ ] 🟢 **Auto-select next actionable piece** — after a move, optionally jump selection to
  your next piece that can still act.

- [ ] 🟢 **Reconnect grace UI** — you already support rejoin; add a visible "reconnecting…"
  overlay + a countdown of how long until a player's turns start auto-passing.

- [ ] 🟢 **Copy room code → also show a QR code** in the lobby for phone joins.

- [ ] 🟢 **Remember last player count & name** (name is saved; persist count too).

- [ ] 🟢 **"Your turn" desktop notification / tab-title blink** when the window is
  unfocused. (`document.hidden` + `Notification` API.)

## 5. Social & Multiplayer

- [ ] 🟡 **Friends / persistent profiles** — a lightweight account (or just a saved
  UUID + nickname) to track W/L across sessions.

- [ ] 🟢 **Richer emotes** — you have quick-chat; add a small wheel of animated board
  emotes (a thumbs-up that floats over your piece). Reuse the `chat` intent.
- [ ] 🟡 **Teams / 2v2** — seat-based alliances; shared vision, no friendly capture.
- [ ] 🟢 **Spectator mode** — join a room as a non-seated watcher (server already redacts
  per-recipient; a spectator just gets the fully-public view).
- [ ] 🟡 **Lobby chat** — chat exists in-game; lift it into the lobby too.
- [ ] 🟢 **Host transfer** — let the host hand the crown to someone before starting.

## 6. Meta & Progression

- [ ] 🔴 **Cosmetics** — unlockable piece skins / matcaps (you already use matcap
  textures), board skyboxes, trail colors. Purely visual, no pay-to-win.
- [ ] 🟡 **Match history + stats page** — you compute `MatchSummary` already; persist it
  and show lifetime captures, MVP count, favorite power.
- [ ] 🟢 **Daily challenge seed** — everyone plays the same board layout/orbs for the day.
  The game already takes a deterministic seed.
- [ ] 🟡 **Achievements** — "Win with 1 piece left", "Use every power in one match",
  "Capture 3 in one turn". The title-card system in `results.ts` is a head start.


## 7. Visual Juice / Polish

- [x] ⭐🟢 ~~**Screen shake & hit-stop**~~ ✅ — explosion-class audio cues drive a camera
  kick (`view.reactToCue`) + a brief sim freeze (`view.hitStop`). Tune amplitudes in
  `SHAKE_BY_CUE`.

- [x] 🟢 ~~**Capture soul wisp**~~ ✅ — every capture puffs a particle burst + a rising
  wisp in the victim's colour (`view.spawnCaptureBurst`).
- [ ] 🟢 **Idle piece breathing** — subtle bob/scale so the board feels alive.
- [ ] 🟢 **Turn-transition wipe** — you have the "YOUR TURN" sweep; add a quick color wash
  in the active player's hue on every turn change.
- [ ] 🟢 **Orb magnetism preview** — when a piece can reach an orb, draw a faint line.
- [ ] 🟡 **Dynamic lighting** — a soft spotlight that follows the selected piece; dim the
  rest of the board slightly to focus attention.

## 8. Accessibility

- [ ] ⭐🟢 **Colorblind mode polish** — you have a high-contrast toggle; add shape/pattern
  glyphs on pieces (not just color) and a colorblind-safe palette option.
- [ ] 🟢 **Reduced-motion already respected** in CSS — extend it to skip the heaviest
  cinematics and just resolve instantly.
- [ ] 🟢 **Font-size / UI-scale slider** for the HUD and panels.
- [ ] 🟢 **Full keyboard play** (ties into the shortcuts above) so the game is playable
  without a mouse.

## 9. Technical / Infra

- [ ] 🟡 **Spectator-safe replays / save files** — serialize the event stream to JSON.
- [ ] 🟢 **Code-split the bundle** — Vite warned the JS chunk is >500 kB (mostly Three.js);
  lazy-load the renderer so the lobby paints instantly.
- [ ] 🟡 **Server-authoritative reconnect tokens with expiry** + room cleanup on empty.
- [ ] 🟢 **Telemetry hooks** (opt-in) — which powers get used/win, to balance the pool.
- [ ] 🟡 **Automated power tests** — there are known pre-existing failures in
  `powers2.test.ts` (referencing `PowerId.Destroy` / split variants not in the
  registry); reconcile the registry or the tests.

---

## 10. Director's cut — fresh ideas (improvise & go big)

*Now that the renderer has a real camera-control hook (shake/hit-stop/cameraBase) and a
particle/effect lane, a whole tier of "feel" features got cheaper. Leaning into that.*

### Signature moments
- [ ] ⭐🔴 **Animated KILLCAM** *(your idea — flagship)* — when a team's **last** piece is
  captured, freeze the sim, slam in letterbox bars, and cut to 2–3 slow-mo close-ups of
  the kill from different angles (orbit + low hero angle + reverse), colour-graded in the
  victim's hue, then snap back. *How:* you already have `cameraBase` + `hitStop`; add a
  `view.playKillcam(pieceId, fromX, fromY)` that keyframes the camera through a few
  `lookAt` poses while the capture cinematic replays at 0.3× speed. Trigger from
  `playerEliminated` (final piece) in main.ts. This is THE highlight-reel feature.
- [ ] 🟡 **Victory podium** — drop the winner's piece onto a tiny lit 3D pedestal behind
  the results card, slowly rotating, lightning crackling if it was a Perfect Piece.
- [ ] 🟡 **MVP relic** — the MVP's piece carries a small glowing trophy into the *next*
  match (cosmetic), so rematches have a reigning champ.
- [ ] 🟢 **Cinematic letterbox** as a reusable layer — bars slide in for any power
  cinematic over a threshold, slide out after. Pairs with hit-stop you already have.

### Mechanics with teeth
- [ ] 🔴 **Factions / commanders** — pick a commander with one passive + one signature
  power (Pyromancer leaves scorch trails; Cartographer sees one extra tile of fog;
  Magnate gets +1 orb value). Instant identity + replayability.
- [ ] 🟡 **Overload combos** — activating 3 powers in a single turn triggers an "OVERLOAD"
  — a board-wide shock, a fat screen shake, and a free bonus move. Rewards big turns.
- [ ] 🟡 **Gambit orbs** — a rare orb offers a choice: take a **rare** power but sacrifice
  an adjacent friendly piece. Risk/reward you opt into.
- [ ] 🟡 **Power fusion at an anvil tile** — stand on a special tile + spend two commons
  to forge one uncommon. Turns junk inventory into agency.
- [ ] 🟢 **Momentum meter** — captures fill a per-player bar; full bar = one free orb.
  Comeback-friendly and readable.
- [ ] 🟡 **Living terrain** — scorch/lava slowly heal back to normal over rounds, so the
  board is a shifting landscape rather than a one-way ratchet.

### Readability & control
- [ ] ⭐🟢 **Threat overlay (danger heatmap)** — hold a key to tint every tile an enemy can
  reach or hit next turn. Huge for tactical depth; reuses `clientLegalMoves`.
- [ ] 🟢 **Radial quick-cast** — right-click your piece for a wheel of its consumables
  (complements the new loadout dock; pure speed).
- [ ] 🟢 **End-of-turn recap toast** — "+2 captured · −1 lost · gained Teleport" so you
  never miss what happened while it wasn't your turn.
- [ ] 🟢 **Animated AOE in tooltips** — the `?` tooltip shows a tiny looping canvas of the
  power's shape, not just text. (This is the visual half of *inline range preview*.)

### Audio depth (the engine's ready for it)
- [ ] 🟡 **Stem-based adaptive score** — an in-game bed built from layers (pad → pulse →
  drums) that fade in as total board pieces drop. `INGAME_MUSIC_FILE` is the hook.
- [ ] 🟢 **Low-health heartbeat** — a slow sub-bass thump when *you* are down to your last
  piece (the personal counterpart to the global outro bed).
- [ ] 🟢 **Stinger on Overload / Killcam** — a dedicated synth flourish for the new
  signature moments.

### Progression & identity
- [ ] 🟡 **Local profile** *(your idea)* — games played, win rate, MVP count, favourite
  power, longest streak. Start as a localStorage blob keyed by your saved name; later
  promote to a server-synced account.
- [ ] 🟢 **Power mastery** — use a power N times to unlock a gold-tinted VFX variant of its
  cinematic. Cheap dopamine, shows off your main.
- [ ] 🟢 **Codex** — each power you use unlocks a flavour/lore card in a collectible book.

---

### my own ideas for later

- [x] **Profiles** — promoted into §10 *Director's cut → Local profile* above (games
  played, win rate, favourite power…). Kept here for posterity.
- [x] **ANIMATED KILLCAM** — promoted into §10 as the **flagship** signature moment
  (2–3 slow-mo close-up angles when a team's last piece dies). Kept here for posterity.

