# Grabbradius — Master Context / Architecture Map

> **Purpose:** A lightweight map of the codebase for AI agents and contributors. Read this
> first to understand *how the game works* and *where to look* before scanning files.
> Last synced against the `board-overhaul` branch. The wire/version constant
> `QUADRADIUS_VERSION` lives in [`shared/src/index.ts`](shared/src/index.ts).

**One-line summary:** A turn-based, free-for-all (and 2-team) strategy board game for the
browser. A **single authoritative Node.js WebSocket server** owns the game state and the
45-second turn clock; **three.js** clients send *intents* and render a **per-player redacted**
view (hidden powers stay hidden — the "bluff layer"). Self-hosted, one TCP port.

---

## 1. Directory Structure

```
Grabbradius/
├── package.json            # npm workspaces root (shared / server / client); dev/build/test scripts
├── tsconfig.base.json      # shared compiler options
├── vite.config.ts          # client build; aliases @quadradius/shared → shared/src (no build step)
├── vitest.config.ts        # test runner config
├── README.md               # player/host-facing docs (install, port-forward, powers, tuning)
├── Quadradius_GDD.md        # original game design document (source of truth for rules)
├── ARCHITECTURE.md         # ← this file
│
├── shared/                 # PURE game model & rules — no I/O. Used by BOTH server & client.
│   └── src/
│       ├── index.ts        # public barrel: re-exports everything below
│       ├── constants.ts    # all tunables: turn length, board specs, colors, rarity weights…
│       ├── types.ts        # GameState, Piece, Tile, Player, Orb, PieceFlags, enums
│       ├── protocol.ts     # wire contracts: Intent, GameEvent, ClientMessage/ServerMessage, ClientGameState (redacted view)
│       ├── gamestate.ts    # ★ THE REDUCER: createGame() + applyIntent() (the only state mutator)
│       ├── board.ts        # tile/coords helpers, piece lookups, starting-piece placement
│       ├── maps.ts         # selectable map catalog (GAME_MAPS) + board resolution per player count
│       ├── rng.ts          # seedable PRNG (mulberry32) — deterministic
│       ├── util.ts         # clampElevation, pushLog, playerName
│       ├── profiles.ts     # cosmetics/progression CATALOG (colors, achievements, XP/rank) — pure data
│       ├── rules/
│       │   ├── movement.ts # legalMoves / isLegalMove / areAllies (elevation + capture rules)
│       │   ├── turn.ts     # advanceTurn: next seat, rounds, lava expiry, EMP tick, orb cadence
│       │   ├── win.ts      # elimination + checkWin (FFA & teams), rebuildTurnOrder
│       │   └── orbs.ts     # territory control, territory-biased orb spawning, pickupOrb
│       └── powers/
│           ├── types.ts    # PowerId base ids, PowerDef/PowerInstance/PowerTarget, Trigger/Rarity
│           ├── aoe.ts      # row/column/radial tile selectors (Grow widens them)
│           └── registry.ts # ★ all power DEFS + RESOLVERS; splits bases into _row/_column/_radial
│
├── server/                 # Authoritative Node WS server (also serves the built client).
│   ├── data/profiles.db    # SQLite file (gitignored) — created at runtime
│   └── src/
│       ├── index.ts        # bootstrap: http static server + WebSocketServer on /ws; LAN print
│       ├── lobby.ts        # Hub: tracks every socket, owns all Rooms, routes ClientMessages, friends/presence
│       ├── room.ts         # ★ one match+lobby: holds GameState, turn clock, stats, jukebox, rematch, broadcast
│       ├── net.ts          # ★ buildClientState() (the redaction / bluff layer) + send/id/name helpers
│       ├── clock.ts        # TurnClock: schedules the turn-deadline timeout
│       └── profiles.ts     # ProfileStore: node:sqlite persistence (profiles + friends + lifetime stats)
│
└── client/                 # three.js browser client.
    ├── index.html
    ├── public/             # static assets served at site root: sfx/, music/, skybox/, matcaps
    └── src/
        ├── main.ts         # ★ App orchestrator: wires net ↔ view ↔ UI ↔ audio; input → intents
        ├── style.css       # ALL styling (flat amber/ember theme, no gradients)
        ├── net/connection.ts   # thin WebSocket wrapper (same-origin /ws)
        ├── input/rules.ts      # clientLegalMoves (move-preview mirror of shared movement)
        ├── render/
        │   ├── view.ts         # ★ MONOLITH (~5.2k lines): the entire 3D renderer + all power cinematics
        │   ├── orb.ts          # power-orb jelly/glass shader visual
        │   ├── tileFx.ts       # lava/hole/wall/trench animated surface shaders
        │   └── shieldMaterial.ts # Jump-Proof flow-shield shader (Droideka preset)
        ├── audio/audio.ts      # procedural Web Audio engine + sample playback; music beds; power SFX
        ├── jukebox/
        │   ├── tracks.ts       # auto-discovers music files in jukebox/music/ (Vite glob) + fallback
        │   └── music/          # host's drop-in tracks (auto-discovered)
        └── ui/
            ├── dom.ts          # tiny h() hyperscript helper
            ├── hud.ts          # in-game HUD: turn banner, timer, players, chat/log, mute/volume
            ├── lobby.ts        # entry + room lobby (create/join, ready, team & color pick, kick)
            ├── mapbrowser.ts   # modal map catalog browser
            ├── mapthumb.ts     # data-driven SVG map thumbnails
            ├── powerpanel.ts   # right-side "My Powers" / "Power Pool" panel
            ├── powercontrols.ts# shared builder for one power's action buttons (panel + drawer)
            ├── panelchrome.ts  # shared panel framing/chrome
            ├── results.ts      # end-game stats overlay + rematch voting
            ├── profile.ts      # profile drawer: stats, achievements, colors, friends
            ├── jukebox.ts      # "Now Playing" card + host transport controls
            └── sandbox.ts      # dev/sandbox debug panel (spawn/give-power/clear/reset) — see §2.9
```

---

## 2. Core Systems & Architecture

### 2.1 The big picture — three packages, one source of truth

```
        ┌──────────────────── shared/ (pure TS, no I/O) ────────────────────┐
        │  types · protocol · gamestate(reducer) · rules · powers · maps    │
        └───────────────▲───────────────────────────────────▲──────────────┘
                        │ imported as @quadradius/shared      │ Vite alias → shared/src/*.ts
              ┌─────────┴──────────┐                ┌─────────┴──────────┐
              │   server/ (Node)   │  ◄── WS /ws ──►│   client/ (three)  │
              │  authoritative     │   ClientMessage│  renders redacted  │
              │  GameState + clock │   ServerMessage│  view, sends intents│
              └────────────────────┘                └────────────────────┘
```

The **server is the single source of truth.** Clients never mutate game state locally — they
send *intents* and re-render whatever redacted state the server broadcasts. The same `shared`
rules run on both sides, but the client's copies (movement preview, power-target candidates)
are **advisory**; the server's `applyIntent` makes the final, authoritative call.

### 2.2 The game loop (request → validate → broadcast)

1. **Client input** (`main.ts`) → click/keyboard → builds an `Intent` → `Connection.send({type:"intent", intent})`.
2. **Routing** (`server/lobby.ts` `Hub.onMessage`) → finds the player's `Room` → `room.handleIntent`.
3. **Validation + mutation** (`room.ts` → `shared/gamestate.ts` `applyIntent`):
   - The reducer validates ownership/turn/legality, **mutates `GameState` in place**, and
     returns a list of `GameEvent`s (moved, captured, orbCollected, tilesChanged, turnChanged, gameOver…).
   - Moving is the *final* action of a turn → `advanceTurn` (unless `bonusMoves` from Double Turn).
4. **Analytics** (`room.ts` `accrue`) tallies captures/orbs/powers/losses from the event batch.
5. **Broadcast** (`room.ts` `broadcastState`) → for **each member**, `net.ts` `buildClientState`
   produces a **per-recipient redacted** `ClientGameState` (+ the raw events) → `{type:"state"}`.
6. **Client apply** (`main.ts` `onState`) → optionally play a **power cinematic** (renderer-owned
   audio+visuals), then `view.setState` + update HUD/panel + per-event SFX.

### 2.3 The turn clock (server-authoritative)

`room.ts` keeps a `TurnClock` (`clock.ts`). After every state change it calls `syncClock`,
which schedules a `setTimeout` for `state.turnDeadline`. On expiry → `onTimeout` injects an
`endTurn` intent for the current player (no penalty). `turnDeadline` is epoch-ms and travels
in the state, so clients render a synced countdown.

### 2.4 The bluff layer (redaction) — `server/net.ts`

`buildClientState(game, recipientId)` is where hidden information is enforced:
- **Own pieces:** full `powers` inventory + `flags`.
- **Enemy pieces:** only `carriesPower` (boolean) + `powersCount` (mote count) — contents hidden,
  unless you've **Spyware**-bugged them (then you see their full inventory).
- **Permanent power-up cues** (Jump Proof / Climb / Grow / Diagonal / bugged-by) are public flags.
- Tests guard this: `server/test/redaction.test.ts`.

### 2.5 Powers system — `shared/powers/`

- **Base ids** are declared in `types.ts` (`PowerId`). Row/Column/Radial powers and Wall/Trench
  are **split at runtime** in `registry.ts` into separate collectible ids (`acidic_blast_row`,
  `wall_column`, …) → **55 distinct collectible powers** from 32 bases.
- `POWER_DEFS` (metadata: name, rarity, target kind, aoe, description) and `POWER_RESOLVERS`
  (the effect functions) are built once at module load.
- **Permanent** powers apply on pickup (`applyPickup` sets a `PieceFlag`); **consumable** powers
  run their resolver on activation, then one instance is spliced from inventory.
- Each resolver takes a `PowerContext {state, piece, target, events}`, mutates state, pushes
  events, and returns an error string or `null`. AoE tile sets come from `aoe.ts` (Grow widens them).

### 2.6 Identity, profiles & persistence

- **Room identity** is a per-room guest token (`Member.token`) for reconnection (`rejoin`).
- **Persistent profiles** are a separate guest-token identity `{id, secret}` stored in
  `localStorage`; the server keeps them in **SQLite** (`server/src/profiles.ts`, `node:sqlite`,
  zero npm deps). Lifetime stats are written **only** from the trusted match-end path
  (`Room.recordIfEnded`) — clients can't forge them. Friends + live presence are layered by the Hub.

### 2.7 Maps & game modes

- **FFA** (`ffa`): 2–6 players; board size/pieces come from `BOARD_SPECS` via the selected map.
- **Teams** (`teams`): two squads on a fixed 10×10 (`TEAMS_BOARD`); team-colour bodies + per-player
  ID under-glow; friendly fire off; a team wins while any member has a piece.
- A **map** (`maps.ts`) declares `supportedCounts` and resolves a concrete board for a chosen
  count. Player-count and map are independent lobby picks. Add maps as `GAME_MAPS` entries.

### 2.8 Audio & music (client)

`audio/audio.ts` is a procedural Web Audio engine that also plays sample files
(`SOUND_FILES`/`POWER_SOUNDS`). It manages several music beds: lobby, in-game (driven by the
**host jukebox**), per-piece "Perfect Piece" theme, and an end-game "outro" suspense layer.
Power cinematics in `view.ts` drive layered, adaptive SFX through `onAudio`/`onCue` callbacks;
when a cinematic runs it **owns all audio** for that power so generic move/capture beeps don't double-fire.

### 2.9 Sandbox / dev mode

A `createSandbox` message spins up a flagged solo room (`Room.sandbox`) seated with the human
+ inert **bot** members, auto-started on a sparse board (`SANDBOX_BOTS`, `startSandbox`). Sandbox
rooms behave specially, all server-gated so normal play is untouched:
- **No win-end** (`checkWin` short-circuits on `state.sandbox`) and **no turn clock** (`syncClock`
  skips; deadline nulled), so you can tinker indefinitely.
- **God mode:** `Room.handleIntent` runs `sandboxImpersonate` — it makes the *targeted piece's
  owner* the current player, so the human can drive any piece, any time, with powers. `net.ts`
  also reveals every piece's inventory in sandbox.
- **Live board editing:** `spawnPiece` / `removePiece` / `clearPieces` / `resetSandbox` (all
  no-ops outside a sandbox room).
- **Client:** `ui/sandbox.ts` is the floating debug panel; `main.ts` gates interaction through
  `canAct()` (= `isMyTurn() || state.sandbox`) and remembers the mode in `localStorage` so a
  refresh / hot-restart re-enters a fresh sandbox instead of the lobby.

### 2.10 Killcam (elimination cutscene)

When an enemy's **last** piece is destroyed, every client plays a short cinematic over the
fresh aftermath. It's a renderer-owned set-piece, mirroring the power-cinematic pattern:

- **Trigger (client):** `App.computeKillcamPlan` (in `main.ts`) inspects each state batch for a
  `playerEliminated` event whose victim lost a real piece this turn (pure-`resign` and `sandbox`
  are skipped). It builds a `KillcamPlan` {focus tile, victim/killer colours+names, `finalBlow`,
  debris tiles} from the **pre-update** snapshot. The plan is stored, then consumed at the end of
  `applyViewUpdate` after the board has settled (piece gone, capture burst fired).
- **Cutscene (renderer):** `View.startKillcam` runs a hard-cut **shot list** (side-above hero
  push-in → top-down orbit → extreme close-up that fills the screen → smooth return), driving the
  camera each `frame()` while it owns `camera` + `bloom.strength` + `toneMappingExposure`. It also
  spawns a colour-keyed death set-piece (`spawnKillcamSpectacle`: light pillar + flash + halo +
  ember burst) and a DOM letterbox/banner overlay (`.killcam` in `style.css`). **Tuning note:** the
  cinematic look comes from a tone-map **exposure crush** (≈0.5), *not* a big bloom boost — boosting
  bloom on the close/low angles washes the very bright skybox/board reflections to white; a crushed
  exposure darkens the frame so the additive spectacle pops white-hot instead.
- **Hand-off:** `startKillcam(plan, onComplete, onAudio)` calls `onComplete` once the camera has
  settled back; the App defers `finishStateUpdate` (results overlay + win/lose fanfare + outro
  music) until then, so the match-ending blow plays its cutscene *before* the results screen. Input
  is suppressed while `killcamRunning()`; `cancelKillcam()` hard-restores camera/bloom/exposure on
  leave/kick/rematch. Audio cues: `killcam_hit` / `killcam_final` / `killcam_whoosh` (`audio.ts`).

### 2.11 New abilities & special orbs (Turret / Immunity / Nuke / Gambit + ultra-rares)

A second wave of powers extended the model beyond the per-piece-inventory pattern:

- **State additions** (`types.ts`): `GameState.turrets` (deployed Turret map) + `nextTurretId`;
  `Orb.kind` (`"nuke"`/`"gambit"`, visible/coloured on the board) + `Orb.expiresRound`;
  `PieceFlags.immuneForTurns` (Counter-UAV), `kingCrimson`/`kcReadyPly`, `doubleTurnPerm`, `lives`.
- **Single death chokepoint:** `board.destroyPiece()` removes a casualty **unless** it has Fusion
  `lives` (then it soaks the hit and survives). Capture (`gamestate`), power kills (`registry.killPiece`),
  lava and turret spray all route through it.
- **Immunity:** offensive resolvers call `blockedByImmunity()` — an immune piece absorbs ONE offensive
  ability (drone sacrificed → `immunityBlocked`), else it expires after ~2 of the owner's turns
  (counted down at turn START in `turn.ts` → `immunityExpired`).
- **Turret:** `turn.ts tickTurrets()` runs each `advanceTurn` — 5×5 Chebyshev scan, sprays non-Jump-Proof
  enemies (`turretFired`), retires after `TURRET_ROUNDS`; win-checked inside `advanceTurn`.
- **Special orbs:** `orbs.ts spawnOrbs` rolls `NUKE_ORB_CHANCE` (1/100, expires) then `GAMBIT_ORB_CHANCE`
  (1/20); `pickupOrb` grants the pre-set Nuke/Gambit power. Non-rollable powers carry `PowerDef.spawnable=false`.
- **Nuke:** `nuke` resolver wipes all other pieces + scorches the board (sparing the shielded piece) →
  the post-resolver `updateElimination`/`checkWin` hands that player the win (`nukeDetonated`).
- **Gambit:** `target.choice` (a `GAMBIT_CHOICES` id) + a sacrifice piece. Client opens `ui/gambitmenu.ts`,
  then enters piece-pick mode. Fusion merges the partner into the carrier (`doubleTurnPerm`+`lives`);
  upgrades/King Crimson apply to the carrier.
- **King Crimson:** `gamestate.doMove` intercepts a capture of a KC piece → cancels + rewinds the attacker,
  consumes their turn, 10-turn cooldown (`kingCrimsonTriggered`).
- **Client cinematics** (`view.ts`): turret models + spray, orbiting immunity drone, special-orb markers,
  King-Crimson screen glitch + rewind streak, Fusion dance (converge → flash → aura ring), and the Nuke
  **detonation cutscene** (`startNukeCinematic`). The Nuke is a full camera-driven set-piece modelled on
  the killcam (§2.10): it OWNS the camera + bloom + tone-map exposure across a 4-shot list (seal push-in →
  high crane → mushroom-cloud drift → return), staging the obsidian box, a falling warhead, a detonation
  flash (exposure spike), a billowing mushroom cloud, a ground shockwave ring and screen shake, then calls
  `onComplete` once the camera settles — so the App **defers the results screen** (`finishStateUpdate`) and
  win fanfare until the blast finishes (`main.ts` `pendingNuke`). `cancelNuke()` hard-restores camera/bloom/
  exposure on leave/kick/rematch without firing `onComplete`. Other cinematics reconciled in
  `syncTurrets`/`syncImmuneDrones`/`syncOrbs`, animated in `updateAttachments`. New tunables live in
  `constants.ts` (`TURRET_*`, `IMMUNITY_TURNS`, `NUKE_ORB_*`, `GAMBIT_ORB_CHANCE` — currently `0` to disable
  gambit-orb spawns during playtests, `KING_CRIMSON_COOLDOWN_PLIES`, `FUSION_LIVES`).

---

## 3. File Index (The Map)

> Format: **path** — responsibility · *depends on / interacts with*.
> `★` = high-traffic file you'll touch most often.

### shared/ (the model — start here for any rules/balance change)

- **`shared/src/index.ts`** — public barrel; re-exports the whole package + `QUADRADIUS_VERSION`. · *everything imports from here as `@quadradius/shared`.*
- **`shared/src/constants.ts`** ★ — every tunable: `TURN_SECONDS`, `BOARD_SPECS`, `ORB_SPAWN_*`, `LAVA_TURNS`, `PLAYER_COLORS`, `TEAM_*`, `RARITY_WEIGHTS`, elevation bounds. · *consumed throughout shared.*
- **`shared/src/types.ts`** ★ — the authoritative `GameState` + `Piece`/`Tile`/`Player`/`Orb`/`PieceFlags` + `TileKind`/`GamePhase` enums. · *the shape everything else operates on.*
- **`shared/src/protocol.ts`** ★ — all wire contracts: `Intent`, `GameEvent`, `ClientMessage`, `ServerMessage`, the redacted `ClientGameState`/`ClientPiece`/`ClientPlayer`, `MatchSummary`, profile/lobby views. · *the client/server contract; edit carefully.*
- **`shared/src/gamestate.ts`** ★★ — **the reducer.** `createGame(seed, seeds, mapId, count)` builds a match; `applyIntent(state, playerId, intent, now)` validates one action, mutates state, returns events. Handles move/capture/lava-death/orb-pickup, power activation, resign, selection, chat. · *imports board, rules/*, powers/registry, maps. Called only by `server/room.ts`.*
- **`shared/src/board.ts`** — coords (`idx`/`inBounds`/`tileAt`), lookups (`pieceAt`/`orbAt`/`piecesOf`/`countPieces`), `createTiles`, and **starting-piece placement** (`placeStartingPieces` block/region, `placeTeamStartingPieces`). `LAYOUTS` = per-count home edges (also used by map thumbnails). · *used by gamestate, rules, registry.*
- **`shared/src/maps.ts`** — `GameMap` catalog (`GAME_MAPS`: standard/compact/boss-core), `resolveBoard`, `sanitizeSelection`, `mapsForCount`, `PLAYER_COUNTS`. · *used by gamestate (board resolution), server Hub (sanitize), client lobby/mapbrowser.*
- **`shared/src/rng.ts`** — seedable mulberry32 PRNG: `makeRng`/`nextFloat`/`randInt`/`shuffle`/`weightedPick`. Deterministic → reproducible orb spawns/random powers. · *used by orbs, registry, tectonic/cluster/scramble.*
- **`shared/src/util.ts`** — `clampElevation`, `pushLog` (caps at `LOG_LIMIT`), `playerName`. · *used widely.*
- **`shared/src/profiles.ts`** — cosmetics/progression **catalog** (pure data + predicates): `PROFILE_COLORS` (free/rare unlocks), `ACHIEVEMENTS`, `ZERO_STATS`, XP/level/`RANKS` (`getProgression`), `isColorUnlocked`, `unlockedAchievements`. · *used by server `profiles.ts` (validation) + client `profile.ts` (rendering).*
- **`shared/src/rules/movement.ts`** — `legalMoves`/`isLegalMove` (1 tile ortho, 8-way w/ Diagonal; up ≤1 level unless Climb; holes/scorched/obsidian block; Jump-Proof blocks standard capture) + `areAllies`. · *used by gamestate; mirrored client-side by `input/rules.ts`.*
- **`shared/src/rules/turn.ts`** — `advanceTurn`: next alive seat, round wrap, **lava expiry/scorch**, **EMP disable tick-down**, periodic orb spawn (`onRoundStart`), sets `turnDeadline`. · *used by gamestate; calls orbs.spawnOrbs.*
- **`shared/src/rules/win.ts`** — `updateElimination` (no pieces → out), `checkWin` (FFA last-standing / teams last-squad), `rebuildTurnOrder`. · *used by gamestate.*
- **`shared/src/rules/orbs.ts`** — `territoryControl` (nearest-piece Manhattan ownership), `spawnOrbs` (territory-biased, leader-weighted), `pickupOrb` (rolls a rarity-weighted power). · *used by gamestate, turn, net (orbControl).*
- **`shared/src/powers/types.ts`** — `PowerId` base ids, `PowerDef`/`PowerInstance`/`PowerTarget`, `Trigger`/`Rarity`/`AoeShape`/`TargetKind`. · *imported by registry, aoe, protocol, client UI.*
- **`shared/src/powers/aoe.ts`** — `rowTiles`/`columnTiles`/`radialTiles`/`rcrTiles` (Grow widens). · *used by registry resolvers + client preview.*
- **`shared/src/powers/registry.ts`** ★★ — all `POWER_DEFS` + `POWER_RESOLVERS` (every power's effect), the Row/Col/Radial & Wall/Trench **split builder**, `applyPickup`, `rollPower`. **This is where you add/edit a power.** · *imports constants, board, aoe, rng. Used by gamestate, orbs, room (debug/grant).*

### server/ (the authority)

- **`server/src/index.ts`** — process bootstrap: HTTP static file server for `client/dist` (with SPA fallback + path-traversal guard), `WebSocketServer` on `/ws`, instantiates `ProfileStore` + `Hub`, prints LAN URLs. · *imports Hub, ProfileStore.*
- **`server/src/lobby.ts`** ★ — **`Hub`**: the per-process singleton. Tracks every socket→`ClientCtx`, owns `rooms: Map<code, Room>`, routes **all** `ClientMessage`s (create/join/rejoin, ready/team/color/start/kick, rematch, jukebox, profile/friends, intent, debug, leave/ping), and manages friends + live presence. · *imports Room, ProfileStore, net helpers, shared.*
- **`server/src/room.ts`** ★★ — **`Room`** = one match + its lobby. Owns `game: GameState`, the `TurnClock`, per-match `stats`, `rematchVotes`, and `jukebox` state. Membership/seating/colour resolution, `start`/`beginGame`/`maybeRestart`, `handleIntent` (→ `applyIntent` → `accrue` → `broadcastState`), `onTimeout`, `recordIfEnded` (writes lifetime profiles once), connection lifecycle. · *imports shared (applyIntent/createGame…), clock, profiles, net.*
- **`server/src/net.ts`** ★ — **`buildClientState`** (the redaction/bluff layer) + `send`, `randomCode`, `randomToken`, `shortId`, `cleanName`. · *imports shared; used by Room.*
- **`server/src/clock.ts`** — `TurnClock`: `schedule(deadline, onExpire)` / `clear` around a single `setTimeout`. · *used by Room.*
- **`server/src/profiles.ts`** ★ — **`ProfileStore`** over `node:sqlite`: schema + migrations, `createProfile`/`authProfile`/`updateProfile`, `recordMatch` (the trusted stat write w/ streaks), friends CRUD, `friendInfos`/`friendIds`. · *imports shared catalog for validation. Used by Hub + Room.*

### client/ (the renderer)

- **`client/src/main.ts`** ★★ — **`App`**: the orchestrator. Owns the `Connection`, `View`, all UI modules, `AudioManager`, and the local mirror (`state`, `selectedId`, `pending`, jukebox mirror, `profile`). Wires every callback, translates pointer/keyboard input into `Intent`s, drives `onState` (cinematic vs. immediate apply, highlights, music transitions), and admin keybinds (Ctrl+Alt+P piece style, Ctrl+Alt+O glass orbs). `window.__qr` debug handle. · *imports basically everything client-side + shared.*
- **`client/src/net/connection.ts`** — thin WS wrapper to same-origin `/ws` (auto `wss://` on HTTPS); JSON encode/decode. · *used by App.*
- **`client/src/input/rules.ts`** — `clientLegalMoves`: move-preview mirror of `shared/rules/movement` (intentionally still offers enemy tiles as capture *attempts* since the client can't see Jump Proof). · *used by App for highlights/click validation.*
- **`client/src/render/view.ts`** ★★ — **the renderer monolith** (~5,200 lines). One `View` class: scene/camera/renderer + `EffectComposer` (bloom/GTAO/output), skybox + particles, board/tile build & sync (incl. lava/hole/wall/trench FX), piece build & sync (3 art styles: coin/crystal/totem; under-glow, fresnel rim, motes, power-up cues: shield/boosters/antenna/stars), raycast `pick`, highlights/selection, the animation `frame` loop, **~20 power cinematics** (`triggerPowerEffect` → clusterBomb/kamikaze/acid/lava/teleport/sniper/tectonic/multiply/refurb/pilfer/learn/beneficiary/EMP/orbicRehash/doubleTurn/recruit/shadowStep…), each with `onComplete` + `onAudio` hooks, **and the elimination `startKillcam`** (multi-shot camera cutscene + colour-keyed death set-piece — owns camera/bloom/exposure, see §2.10). · *imports orb, tileFx, shieldMaterial, three addons, shared. Driven by App.*
- **`client/src/render/orb.ts`** — power-orb jelly/glass shader visual (`createOrbVisual`/`createOrbBodyMesh`, aura+shadow+motes, refraction toggle). · *used by view.ts.*
- **`client/src/render/tileFx.ts`** — animated tile-surface shader materials: lava/heat-haze/abyss(hole)/wall-shimmer/trench-pool/crater/particles. · *used by view.ts.*
- **`client/src/render/shieldMaterial.ts`** — Jump-Proof flow-shield GLSL (verbatim pmndrs Droideka preset) + `uReveal` dissolve uniforms. · *used by view.ts.*
- **`client/src/audio/audio.ts`** ★ — **`AudioManager`**: Web Audio context, master/mute/volume, sample cues (`SOUND_FILES`, `SOUND_VOLUMES`, `POWER_SOUNDS`), procedural synth helpers (`thump`/`boom`), and the music beds (lobby / in-game / jukebox / piece theme / outro). · *driven by App + view cinematics.*
- **`client/src/jukebox/tracks.ts`** — `JUKEBOX_TRACKS`: Vite-glob auto-discovery of files in `jukebox/music/` (+ cover art) with a bundled fallback playlist. · *used by App jukebox logic.*
- **`client/src/ui/dom.ts`** — `h()` hyperscript helper. · *used by every UI module.*
- **`client/src/ui/hud.ts`** — in-game HUD: turn banner/flash, timer, player list, chat + event log, mute/volume, latency, toasts. · *driven by App.*
- **`client/src/ui/lobby.ts`** — entry screen + room lobby: create/join, ready, team & colour pick, host start/kick, profile entry. Uses `MapBrowser`. · *driven by App.*
- **`client/src/ui/mapbrowser.ts`** + **`mapthumb.ts`** — modal map catalog browser + data-driven SVG thumbnails (uses `GAME_MAPS`/`LAYOUTS`). · *used by lobby.*
- **`client/src/ui/powerpanel.ts`** + **`powercontrols.ts`** + **`panelchrome.ts`** — right-side "My Powers" / "Power Pool" panel; `buildPowerControls` is the shared action-button builder (orientation/tile/piece/none) used by panel and loadout drawer; panelchrome = shared framing. · *driven by App via `PowerActions`.*
- **`client/src/ui/results.ts`** — end-game stats overlay (per-player captures/orbs/powers/lost/MVP) + rematch voting. · *driven by App from `state.summary`/`rematchReady`.*
- **`client/src/ui/profile.ts`** — profile drawer: lifetime stats, level/rank, achievements (equip a title), colour picker (rarity-gated), friends list + codes. · *driven by App from `profile`/`friends`.*
- **`client/src/ui/jukebox.ts`** — "Now Playing" card + host transport (prev/next/play-pause). · *driven by App.*
- **`client/src/ui/sandbox.ts`** — dev/sandbox floating panel (spawn/delete pieces, give powers, clear/reset). Shown only when `state.sandbox`; exposes the active board `tool()` read by App's click handler. · *driven by App; see §2.9.*

### config / tests

- **`package.json`** (root) — workspaces + scripts: `dev` (concurrent tsx-watch server + vite), `build`, `start`, `serve`, `test`, `typecheck`.
- **`vite.config.ts`** — root `client/`, **aliases `@quadradius/shared` → `shared/src/index.ts`** (client uses shared TS directly, no build), proxies `/ws` → `:8080` in dev.
- **`shared/test/game.test.ts`**, **`powers2.test.ts`** — rules + every power. **`server/test/hub.test.ts`** — full match flow (lobby→moves→resign→win). **`server/test/redaction.test.ts`** — bluff layer.

---

## 4. Global Variables & State

There is **no global mutable singleton** for game data — state is owned by instances and flows
one way. The layers:

| Layer | Where it lives | Shape | How it's modified |
|---|---|---|---|
| **Authoritative game state** | `Room.game` (one per match), `server/room.ts` | `GameState` (`shared/types.ts`) — tiles, pieces, orbs, players, turn cursor, `rng`, `log` | **Only** through `applyIntent` / `createGame` (`shared/gamestate.ts`). Mutated in place; never by clients. |
| **Per-match analytics** | `Room.stats` (`Map`), `Room.rematchVotes` (`Set`), `Room.jukebox`, `Room.startedAt`, `Room.recorded` | tally accumulators | `Room.accrue` from each event batch; reset in `beginGame`. |
| **Server registry** | `Hub.rooms` (`Map<code,Room>`), `Hub.clients` (`Map<ws,ClientCtx>`) — `server/lobby.ts` | room directory + socket context | Hub message handlers; rooms deleted when last socket leaves. |
| **Persistent profiles** | SQLite file `server/data/profiles.db` via `ProfileStore` | `profiles` + `friends` tables | `recordMatch` (trusted, once per match end), `createProfile`/`updateProfile`, friends CRUD. |
| **Redacted client view** | sent over the wire, mirrored in `App.state` (`client/main.ts`) | `ClientGameState` (`shared/protocol.ts`) | Rebuilt by `net.ts buildClientState` per recipient on every broadcast; **read-only** on the client. |
| **Client UI/session state** | `App` fields: `selectedId`, `pending`, `candidates`, `youId`/`token`/`code`, jukebox mirror, `profile`, `inGame`, `animNonce`, `outroActive` | local interaction state | App methods in response to input + incoming messages. |
| **Client scene graph** | `View` internals (PieceView map, tile meshes, particles, composer) | three.js objects | `View.setState` reconciles against the latest `ClientGameState`; cinematics animate transiently. |
| **Determinism seed** | `state.rng` (`RngState`), seeded per match in `beginGame` | mulberry32 state | advanced only inside the reducer → reproducible orbs/random powers (tested). |

**Tunables / catalogs (edit these to rebalance or extend):**
`shared/src/constants.ts` (timing, board specs, colors, weights) ·
`shared/src/powers/registry.ts` (powers) · `shared/src/maps.ts` (maps) ·
`shared/src/profiles.ts` (colors, achievements, XP/rank).

---

## 5. Current Bottlenecks & Optimization Opportunities

> Notes from the scan — not bugs, just the places most worth refactoring as the game grows.

### 5.1 `client/src/render/view.ts` is a ~5,200-line monolith (highest-value target)
A single `View` class holds scene setup, postprocessing, board/tile sync, piece building (3 art
styles), particles, the raycaster, the frame loop, **and ~20 distinct power cinematics**. It's by
far the largest, densest file and the hardest to navigate or test. The submodule split has already
started (`orb.ts`, `tileFx.ts`, `shieldMaterial.ts`) — continuing it would help most:
extract each `start*Effect` cinematic into `render/effects/<power>.ts` (taking a small `View`-context
handle), and split piece construction (`buildStyledBody`/boosters/antenna/motes/perfect-overlay) into
`render/piece.ts`. Pure upside for readability, reuse, and agent context cost.

### 5.2 Repeated linear scans over `pieces` / `orbs` (algorithmic) — *partially addressed*
Lookups like `pieceAt`/`orbAt`/`piecesOf`/`countPieces` (`shared/board.ts`) each iterate **all**
pieces, and several are called **inside loops** — e.g. `territoryControl` is `O(tiles × pieces)`,
and some resolvers scan `Object.keys(state.pieces)` multiple times.
**Done:** the per-recipient duplication on the broadcast path is fixed — `Room.broadcastState`
now computes `territoryControl` + per-player piece counts **once** via `net.computeSharedState`
and shares them across every recipient's `buildClientState` (was recomputed N× before). The
remaining opportunity (lower priority) is a per-tick **position index** (`Map<"x,y", Piece>`)
rebuilt once per mutation to make `pieceAt`/`orbAt`/resolver scans O(1); not worth the
cross-cutting invasiveness at current board sizes (≤16×16, ≤120 pieces).

### 5.3 Duplicated rules logic across client/shared (drift risk)
Movement legality exists twice (`shared/rules/movement.ts` ↔ `client/input/rules.ts`) and
power-target candidate math is re-derived client-side in `main.ts`
(`computeCandidates`/`computePieceTargets`/`previewOrientation`) separately from the server's
resolvers. This is *intentional* (the client previews without authoritative/hidden info), but the
two copies can silently diverge when a rule changes. Consider a single shared "preview" module that
both the reducer and the client call (with a flag for the optimistic/hidden-info cases), so there's
one place to edit per rule.

### 5.4 Full-state broadcast on every intent (bandwidth)
`broadcastState` serializes the **entire** `ClientGameState` — including the full `tiles[]` array —
to every member on each action, even when only one tile or piece changed (`GameEvent`s already
describe the delta). Cheap now, but on bigger boards or with frequent updates a **delta/patch**
channel (send events + only changed tiles/pieces, keep clients reconciling) would cut traffic
substantially. Lower priority than 5.1–5.3.

*(Minor: `main.ts` `goHome` and `onKicked` are near-duplicate teardown sequences that could share one
`resetToHome(reasonToast?)` helper.)*
