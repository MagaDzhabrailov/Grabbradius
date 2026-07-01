# Quadradius — project guide

A real-time multiplayer board game. Server-authoritative: the server owns game state and
rules; the client renders state snapshots and sends intents. TypeScript throughout, npm
workspaces (`shared`, `server`, `client`), Three.js renderer, WebSocket transport.

## Commands

```bash
npm run dev        # server (tsx watch) + client (vite) together
npm run build      # vite production build of the client
npm start          # run the server only (tsx)
npm test           # vitest run (unit tests live in shared/test)
npm run typecheck  # tsc for shared, then server, then client
```

Verify changes with `npm run typecheck` and `npm test`. Running the actual game needs two
players + a server, so prefer typecheck/build/tests over trying to drive it headless.

## Layout — where things live

### `shared/` — game logic used by BOTH server and client (the source of truth)
Public surface is re-exported from `shared/src/index.ts`; import via `@quadradius/shared`.
- `types.ts`, `gamestate.ts` — core game/piece/state types.
- `constants.ts` — board dims, elevation limits, footprints, tunables.
- `maps.ts` — the map catalog (`GAME_MAPS`) + player-count rules. Add maps here.
- `board.ts`, `util.ts`, `rng.ts` — board helpers + seeded RNG (determinism matters).
- `protocol.ts` — client⇄server message shapes.
- `profiles.ts` — profile colours + achievements catalogs.
- `powers/` — `registry.ts` (every power's definition/behaviour — the big one),
  `types.ts`, `aoe.ts` (area-of-effect tile math).
- `rules/` — `movement.ts`, `turn.ts`, `win.ts`, `orbs.ts`, `boss.ts` (boss-mode rules).

### `server/` — authoritative runtime
- `index.ts` — entry / HTTP+WS bootstrap.
- `room.ts` — the match: holds state, applies moves, runs the turn loop (largest file).
- `lobby.ts` — pre-game lobby, map/count/mode selection, teams.
- `net.ts` — WebSocket wiring; `clock.ts` — server tick.
- `profiles.ts` — persistent profiles via `node:sqlite` (`server/data/profiles.db`).

### `client/` — renderer + UI (Three.js, no framework)
- `main.ts` — app entry; owns the `App`, wires net → state → render → audio.
- `net/connection.ts` — WebSocket client.
- `render/` — the 3D layer:
  - **`view.ts`** — the `View` class: scene/camera/renderer/composer setup, board & tile
    build, per-state sync of tiles/pieces/orbs, picking, the frame loop, killcam & nuke
    cinematics, boss token, and low-level spawn/geometry helpers.
  - **`viewEffects.ts`** — power-animation methods (`triggerPowerEffect` dispatcher + every
    `start*Effect`). These are **split out of `view.ts` but are still methods of `View`**,
    attached via `View.prototype` + `declare module "./view"` interface merging. See the
    note below before touching this.
  - `renderTextures.ts` — pure procedural canvas-texture factories (no `View` state).
  - `shieldMaterial.ts` — Jump-Proof flow-shield shader. `tileFx.ts` — animated
    lava/hole/wall/trench surfaces. `orb.ts` — jelly/glass power orbs. `boss.ts` — Majin
    Buu 2.5D token.
- `ui/` — DOM UI panels: `hud.ts`, `lobby.ts`, `powerpanel.ts`/`powercontrols.ts`,
  `results.ts`, `profile.ts`, `mapbrowser.ts`/`mapthumb.ts`, `jukebox.ts`, `bossbar.ts`,
  `gambitmenu.ts`, `sandbox.ts`, `panelchrome.ts`, `dom.ts`.
- `audio/audio.ts` — procedural Web Audio SFX engine. `jukebox/` — in-game music.
- `input/rules.ts` — client-side move legality (mirrors shared rules for previews).

`docs/` holds design notes: `ROADMAP.md`, `VISUALS.md`, `PIECES.md`, `EXPANSION.md`, `IDEAS.md`.

## The `view.ts` / `viewEffects.ts` split — read before editing

`view.ts` was ~6.3k lines; the power-effect methods were moved to `viewEffects.ts` to keep
each file focused. They remain part of the single `View` class:

- `viewEffects.ts` declares the methods on `View` via `declare module "./view" { interface
  View { … } }` and assigns the bodies to `View.prototype.<name> = function () { … }`.
  Inside them, `this` is the live `View` instance — every field/method is available.
- `main.ts` has `import "./render/viewEffects";` **for its side effect** — it augments the
  prototype before any `new View()`. Do not remove it or the effect methods vanish at runtime.
- Members that `viewEffects.ts` reaches through `this` are **not `private`** on purpose
  (TS enforces `private` across files). If you add an effect that touches a new `View`
  field/method, drop `private` on that member's declaration in `view.ts`.
- To add a new power animation: add the method to `viewEffects.ts` (both the `interface View`
  signature and the `View.prototype` assignment) and dispatch it from `triggerPowerEffect`.

## Conventions

- 2-space indent; ES modules; `strict` TypeScript with `isolatedModules`.
- UI styling: flat amber/ember theme, **no gradients**, generous spacing; keep CSS in
  `client/src/style.css`.
- Determinism: game logic in `shared/` must stay deterministic (seeded `rng.ts`) so server
  and client agree — no `Math.random()` in rules.
