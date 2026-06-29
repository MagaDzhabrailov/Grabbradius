# Quadradius

A turn-based, free-for-all strategy board game for the browser — a glass‑and‑neon
grid arena with variable tile elevation and collectible **Power Orbs**. You host
your own server; friends join from a browser over your network or the internet.

Built with **three.js** (client) and a single **Node.js WebSocket** server that is
authoritative (it owns the 45‑second turn clock) and also serves the game on **one
port**, so sharing with friends needs only a single port‑forward.

> Full game: board, movement/capture/elevation, the turn timer, self‑hosted 2–6
> player multiplayer, working HUD, the **glass‑and‑neon visuals** (glass tiles,
> environment reflections, bloom, space backdrop), and **all 32 powers**
> implemented.

---

## Requirements

- **Node.js 18+** (developed on Node 24). That's it.

## Install & run

```bash
npm install        # install all workspaces (shared / server / client)
npm run build      # build the browser client into client/dist
npm start          # start the server on http://localhost:8080
```

Open `http://localhost:8080`, create a game, and share the room code.

### Development (hot reload)

```bash
npm run dev        # Vite client (http://localhost:5173) + auto-reloading server (:8080)
```

In dev the page is served by Vite on **5173**; it proxies the realtime `/ws`
connection to the game server on **8080**. In production (`npm start`) the server
serves both the page and `/ws` on the single port.

### Sandbox / dev mode (fast iteration)

Testing a change normally means create-lobby → open a second window → join → start.
**Sandbox mode** skips all of that: click **🧪 Sandbox (dev)** on the entry screen (or it
auto-resumes — see below) and you drop straight into a running game against a few inert
bots. It's built for tweaking:

- **Control any piece, any time** — click any piece (yours *or* a bot's) and move it or
  fire its powers. No turn waiting; the turn clock is off.
- **Live board editing** via the floating panel (top-centre; press **`` ` ``** to
  collapse it):
  - **Spawn** — pick an owner colour, then click a tile to place a piece.
  - **Delete** — toggle on, then click pieces to remove them.
  - **Give me all powers**, or pick one and **Give → selected**.
  - **Clear all** / **Reset** the board.
- **Never ends** — wiping a side out won't trigger the results screen, so you can keep
  poking at it.
- **Refresh-proof** — a page refresh (or a `tsx`/Vite hot-restart after you edit code)
  drops you **right back into a fresh sandbox**, never the lobby. So the loop is just:
  edit → save → it reloads → you're testing. Click **Exit sandbox** to return to the
  normal entry screen.

Sandbox rooms are server-gated: the god-mode and board-editing controls are inert in any
normal match.

### Useful scripts

| Command | What it does |
|---|---|
| `npm start` | Run the production server (serves `client/dist` + WebSocket on `PORT`, default 8080). |
| `npm run build` | Build the client. |
| `npm run dev` | Client + server with hot reload. |
| `npm test` | Run the shared‑rules + server unit/integration tests (Vitest). |
| `npm run typecheck` | Type‑check all three packages. |

Change the port with an env var: `PORT=9000 npm start` (PowerShell: `$env:PORT=9000; npm start`).

---

## Playing with friends (port forwarding)

The whole game runs on one TCP port (default **8080**), so this is simple:

1. On the host machine: `npm run build` then `npm start`. The console prints your
   LAN address(es), e.g. `http://192.168.1.50:8080`.
2. **Same Wi‑Fi / LAN:** friends just open `http://<your-LAN-ip>:8080`.
3. **Over the internet:** forward **TCP port 8080** on your router to the host
   machine, then share `http://<your-public-ip>:8080`.
   - Find your public IP at e.g. <https://ifconfig.me>.
   - The port‑forward setting lives in your router admin page (often under
     "Port Forwarding" / "Virtual Server"). Forward external `8080` → host's
     LAN IP `8080`, protocol TCP.
   - Windows Firewall may prompt to allow Node the first time — allow it on
     private/public networks as appropriate.

### Can't port‑forward? (CGNAT, locked router) — use a tunnel

Any TCP/HTTP tunnel works because it's a single port. Examples (run after `npm start`):

```bash
# Cloudflare Tunnel (no account needed for a quick tunnel)
cloudflared tunnel --url http://localhost:8080

# or localtunnel
npx localtunnel --port 8080

# or ngrok
ngrok http 8080
```

Share the public URL the tool prints. WebSockets work over these tunnels (the
client auto‑uses `wss://` on HTTPS URLs).

---

## How to play

- **Goal:** be the last squadron with a piece on the board (free‑for‑all elimination).
- **Hover** a tile/piece; **click one of your pieces** to select it. Legal moves
  glow green (red where you'd capture).
- **Move** one tile orthogonally (or 8‑way with *Diagonal Move*). You may move
  **once per turn** — moving ends your turn.
- **Capture** by moving onto an enemy piece.
- **Elevation:** move **down any** number of levels, but **up only one** — higher
  tiles are walls. Holes (from Acidic Blast) are permanent and impassable.
- **Orbs** appear every few rounds; move onto one to gain a random power. Your
  pieces show their powers in the **My Powers** panel; opponents only see that a
  piece *carries something* (the bluff layer).
- **Powers** are activated from the right‑hand panel **before** you move:
  - Row/Column/Radial powers (Destroy, Acidic Blast, EMP) — click the orientation
    button (hover to preview the area).
  - Wall/Trench — pick Wall/Trench × Row/Col.
  - Raise/Lower & Multiply & Teleport — click the action, then click a highlighted
    tile (right‑click to cancel).
- **Turn timer:** 45 seconds, owned by the server. If it runs out your turn just
  ends (no penalty) — any powers you already used still count.

### Powers (the full GDD pool)

Every ability is collected as its own orb. Like the original game, **Row/Column/
Radial powers are three separate powers** (e.g. *Acidic Blast Row*, *Acidic Blast
Column*, *Acidic Blast Radial*) and **Wall** and **Trench** are separate (each as
Row/Column) — **55 distinct collectible powers** in all. The panel adapts to each:
- **Fixed-area** (all the split Row/Col/Radial powers, Wall, Trench, Fault Line,
  Lava…) — a single **Use** button; hover to preview the exact tiles it hits.
- **Adjacent / any tile** (Raise/Lower, Spire, Multiply, Teleport, Collapse Zone)
  — click the action, then a highlighted tile.
- **Pick a piece** (Shadow Step, Switcheroo, Sniper Sight) — click a highlighted
  target piece.
- **Instant** (Moat, Tectonic Shift, Cluster Bomb, Vortex, Orbic Rehash,
  Beneficiary, Double Turn) — a single **Use** button.

The **Power Pool** tab lists every power with its description. Notable mechanics:
**Lava** tiles (lethal to enter; last 3 turns — see `LAVA_TURNS`), **Spyware**
(reveals a bugged enemy's inventory to you), and **Double Turn** (an extra action).

**Power-up cues** — permanent buffs change how a piece looks, **visible to every
player**: *Jump Proof* adds a dark outline, *Climb Tile* adds side booster pods,
*Grow Quadradius* grows a glowing antenna, and a piece hit by *Spyware* shows a
small star in the spying player's color. An *EMP*-disabled piece powers down (its
glow goes dark) and throws random electrical sparks until it recovers.
*Sniper Sight* hits an enemy exactly 2 tiles away — straight **or** diagonal.

---

## Tuning

All gameplay constants live in [`shared/src/constants.ts`](shared/src/constants.ts)
and are easy to change:

- `TURN_SECONDS` (default 45) — turn length.
- `ORB_SPAWN_EVERY_ROUNDS` (default 3) and `ORB_SPAWN_DIVISOR` — orb cadence/amount.
- `LAVA_TURNS` (default 3) — how long lava tiles stay lethal.
- `BOARD_SPECS` — the standard board size & pieces per player for 2–6 players.
- Maps live in [`shared/src/maps.ts`](shared/src/maps.ts) (`GAME_MAPS`). A *map*
  declares which player counts it supports (`supportedCounts`) and resolves a
  board (`width`/`height`/`piecesPerPlayer` + optional starting `blocks`) for a
  given count via `board(count)`. The host picks a player count **and** a map in
  the lobby's map browser; the two are independent choices. Built‑in maps:
  `standard` (2–6, the classic boards — the 5‑player one uses spaced 4×3 / 3×4
  blocks of 12 on a 16×16 grid), `compact` (5 players, a tight 10×10 with 6
  pieces each), and `boss-core` (a locked "coming soon" placeholder that proves
  the special/boss path). Add new special/boss maps as additional `GAME_MAPS`
  entries — the lobby's category tabs, player‑count filtering, and data‑driven
  SVG thumbnails ([`client/src/ui/mapthumb.ts`](client/src/ui/mapthumb.ts)) pick
  them up automatically.
- `PLAYER_COLORS`, `RARITY_WEIGHTS`, elevation bounds, grow cap.

## Swapping sounds

Sound effects are generated in‑browser by default (no files needed). To use your
own audio, open [`client/src/audio/audio.ts`](client/src/audio/audio.ts) and set a
URL for any cue in the `SOUND_FILES` map — e.g.:

```ts
export const SOUND_FILES: Partial<Record<Cue, string>> = {
  orbSpawn: "/sfx/orb_spawn.mp3", // a file in client/public/sfx/
  capture: "/sfx/capture.wav",
};
```

Put the files in `client/public/` (served at the site root). The cue names are
`select`, `move`, `capture`, `orb`, `orbSpawn`, `power`, `turn`, `error`, `win`.
You can also swap a sound at runtime with `audio.setSoundFile(cue, url)`.

---

## Project structure

```
shared/   Pure TypeScript game model & rules (used by client + server)
          types · board · movement · turns · orbs · win · powers · gamestate
server/   Authoritative Node WS server: lobby/rooms, turn clock, redacted state
client/   three.js client: 3D view, input, HUD, lobby, power panel, audio
```

The server is the single source of truth. Clients send *intents* (move, activate
power, end turn, resign, chat); the server validates them through the shared
reducer and broadcasts a **per‑player redacted** view (so hidden powers stay hidden).

## Tests

```bash
npm test
```

Covers movement/elevation/capture (incl. Jump Proof), the AoE selectors and every
implemented power, win/elimination, seeded‑RNG orb determinism, and a full
server‑side match (lobby → moves → redaction → resign → win).

---

## Roadmap

- Visual polish: per‑tile cracked‑glass for holes, animated power effects
  (explosions, acid, EMP arcs, lava bubbling).
- Quality‑of‑life: move/capture animation polish, reconnection UX, spectators.
