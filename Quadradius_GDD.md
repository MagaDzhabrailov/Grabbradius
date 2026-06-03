
## 2. Game Concept

Quadradius is a turn-based strategy board game played on a grid arena with variable tile elevation. It plays like checkers/chess where every piece is a "king" that moves one tile orthogonally and captures by moving onto an enemy piece — but the twist is a large pool of collectible **Power Orbs** that grant 30+ abilities affecting pieces and the board itself. Underneath the chaos it is fundamentally a **territory-control game with heavy bluffing**: controlling more board space means more orbs spawn on your side, and opponents can't see which power a carried piece holds.

---

## 3. Core Mechanic

Moment to moment, the player:

- Rolls the cursor over their pieces, which light up to show they are selectable.
- Moves a piece **one tile per move**, orthogonally only: left, right, up, or down. No diagonal movement (unless the piece has the *Move Diagonal* power).
- Captures an enemy piece by moving onto its tile ("jumping on" it), removing that piece from the game.
- Collects a Power Orb by moving a piece onto a glowing orb. The piece then visibly changes appearance (tinted in the player's color) to show it carries one or more powers.
- **Power visibility (the bluff layer):** A player can always see the powers on their own pieces. Opponents only see that a piece carries *something* — the specific power is hidden from them.
- Uses powers by clicking the piece, then clicking a power from its inventory menu. A player may activate **any number of powers on their turn, but may only move once**. Each piece has its own independent inventory.
- **Powers must be activated before moving** that piece on a turn.
- A help description for any power is shown by rolling over a question mark at the end of each menu item.

**Area types — Row, Column, Radial.** Many powers come in three variants:

- **Row** — affects all tiles in the piece's horizontal row.
- **Column** — affects all tiles in the piece's vertical column.
- **Radial** — affects the 8 tiles immediately around the piece (orthogonal + diagonal).

Powers stack and combine for compounding effects (see *Grow Quadradius*, *2x*, *Teach/Learn*, networked powers).

**Elevation.** Tiles sit at elevation levels (neutral = 0, ranging roughly from −2 to +2). A piece can move **down any number of levels**, but can only move **up one level at a time** — anything higher is an impassable wall. Many powers raise, lower, invert, or destroy tiles, so elevation becomes a major strategic dimension as the game progresses. Tiles destroyed by acid or bombs become **permanent holes** (uninhabitable for the rest of the game).

> **On "3D":** The board is mechanically a flat 2D grid; per-tile height gates legal moves but there is no free 3D movement and the camera never moves. 

---

## 4. Gameplay Loop

A typical session is turn-based and starts checkers-like: opposing squadrons face off across a mostly flat board. With only orthogonal single-tile moves and capture-by-landing, the opening naturally heads toward a stalemate.

The game opens up once Power Orbs begin spawning (every ~3 rounds, in random unoccupied locations). Pieces detour to collect orbs, then unleash powers to attack, defend, alter terrain, steal/teach abilities, or disrupt opponents — breaking the stalemate and progressively turning the flat board into a chaotic landscape full of holes, walls, trenches, and trapped pieces.

Strategically, the loop rewards **territory control**: the more board space you control, the more orbs spawn near you over the game (a rough estimate is ~80 orbs across a full match). Because there are many pieces and many orbs, randomness evens out and skilled play tends to win, while a single lucky orb can let a losing player claw back. The **bluff layer** runs throughout: since opponents can't see which power a carried piece holds, players threaten, feint, and bait kill powers (roughly a third of orb drops are row/column/radial "kill" powers).

The game continues — moving, collecting, combining powers, reshaping the board — until one squadron remains.

---

## 5. Win / Lose Conditions

- **Win:** Be the last squadron with at least one piece on the board (eliminate all other players' pieces).
- **Lose:** You're eliminated when all of your pieces are destroyed. In a 3–6 player game, an eliminated player is out and the remaining players continue until one squadron is left.
- **Progression:** No score or levels — each match is a single elimination game. No tutorial levels.
- **Structure:** **Free-for-all** (every player for themselves)
- **Turn timer (confirmed):** Turns are **time-limited**. Default **45 seconds per turn** (matches the reference art's 0:45). The **server owns the clock** (authoritative). On expiry, the player's turn **auto-ends** — any powers already activated stand, but the unused move is forfeited for that turn; the player is **not** eliminated for timing out. Duration and expiry behavior are tunable. ⚠️ Confirm 45s and the "auto-end, no penalty" behavior.

---

## 6. Controls

Mouse-driven interface:

- Hover over a piece → it lights up / becomes selectable.
- Click a piece, then click to its destination tile → moves it one tile. 
- Click a piece, then click a power in its pop-up menu → activates that power.
- Roll over a menu item's question mark → shows that power's description.

---

## 7. Visual Style

**Direction:** **Sci-fi glass and neon** is canonical. The aesthetic is high-tech and atmospheric, featuring layered transparent glass blocks and glowing mechanical elements set against a deep space and cloud backdrop.

**Canonical look (from reference art):**

* **Palette:** Icy cool tones (whites, silvers, light blues) for the environment and board, contrasting sharply with highly vibrant, glowing jewel tones (magenta, emerald, cobalt, red) for the active game pieces.
* **Tiles:** Transparent glass cubes stacked at varying heights to create physical depth and elevation. Some tiles feature realistic cracked, shattered, or glowing broken glass effects.
* **Pieces:** Intricate, highly detailed mechanical spheres. Instead of flat discs, they are glowing, complex orbs that emit strong, colored light that reflects off the surrounding glass tiles. Active pieces are highlighted with a bright neon outline.
* **Orbs:** Smaller, brightly glowing energy cores resting directly within or on top of the tiles.
* **UI:** Sleek, semi-transparent frosted glass panels floating on the side. Menus and pop-ups are clean, modern, and translucent, using simple line-art icons and soft glowing borders to indicate selection.
* **Per-player color:** Each player is assigned a distinct, saturated neon color that stands out clearly against the cool glass board, keeping the game easily readable with multiple players.

> **Rendering reality:** Achieving this look requires high-quality glass shaders (for refraction and transparency), strong bloom effects to make the neon pieces glow, and environmental lighting to capture the reflections of the space background across the stacked cubes.
---

## 8. UI Layout (derive from reference art)

Full-Vision HUD elements:

- **Title + player roster:** Each player's color swatch, name, and a number readout, top of the side panel.
- **Player portraits row:** Per-player avatar icons.
- **Orb / turn status:** An orb counter and a **turn indicator** with a **per-turn countdown timer** (default 45s — confirmed, see §5).
- **Chat / event log:** A running feed of moves and power activations ("X activated Trench Column," "Y moved to E2").
- **Power panel with tabs:** **"Power Pool"** and **"My Powers"** tabs listing the selected piece's / player's powers.
- **Orb Control readout:** Per-player territory/orb-control numbers (ties into the territory-control design).
- **Controls:** Resign button, mute/audio toggle, settings/fullscreen.

---

## 9. Audio

- **Music:** Mood matching the visual style direction — soft, atmospheric, gently synth-driven; calm during play with light tension as the board destabilizes. 
- **Sound effects:** Cohesive electronic/soft cues for moves, captures, orb pickups, power activations, and board changes (bombs, acid, elevation shifts). Make it possible to change them myself later.

---

## 10. Scope

- **Players:** Custom games for **2 to 5 human players** (e.g. 1v1, or 5 together). Free-for-all elimination. No AI opponents.
- **Board:** Scales with player count (more players → larger arena). The 2-player baseline is **10 × 8 with 20 pieces per side**.
  - **Proposed specs for 2–6 players** . Goal: keep per-player piece density and spacing roughly comparable to the 2P baseline, with starting pieces split into per-player blocks/edges.

    | Players | Board (W × H) | Tiles | Pieces / player | Total pieces |
    |--------:|:-------------:|:-----:|:---------------:|:------------:|
    | 2       | 10 × 8        | 80    | 20              | 40           |
    | 3       | 12 × 10       | 120   | 16              | 48           |
    | 4       | 14 × 12       | 168   | 14              | 56           |
    | 5       | 16 × 12       | 192   | 12              | 60           |
    | 6       | 16 × 14       | 224   | 12              | 72           |

```

- **Orb cadence:** Orbs spawn every ~7 rounds in random unoccupied tiles; spawn locations bias toward whichever player controls more territory.
- **Modes:** Single custom elimination match, multiplayer only (2–6 humans). No single-player/AI mode, no tutorials.

---

## 12. Power Reference (33 base powers)

> **MVP note:** the MVP implements 10 of these (see fill-in area in §10). The full 33 are the complete power pool.

### 12.1 Power-Up Attribute System

Every power is defined by four core attributes. This standardizes the programming logic and makes UI tooltips consistent.

| Attribute | Types | Description |
|---|---|---|
| **Trigger** | Permanent, Consumable | **Permanent:** Passive buff lasting until the piece is captured. **Consumable:** Active ability consumed upon use. |
| **Targeting** | Self, Melee, Range | **Melee:** Adjacent tiles. **Range:** Varies (R/C/Rad, specific tiles). |
| **Area of Effect** | Single, R/C/Rad, Area | **R/C/Rad:** Row, Column, or Radial. Scalable via Grow Quadradius. |
| **Rarity** | Common, Uncommon, Rare | Defines spawn weight in the orb generator. |

### 12.2 Mobility & Repositioning

| Power Name | Trigger | Target / AoE | Rarity | Effect |
|---|---|---|---|---|
| **Diagonal Move** | Permanent | Self | Common | Piece can permanently move and capture diagonally. |
| **Climb Tile** | Permanent | Self | Common | Can move onto any tile regardless of height differential. |
| **Double Turn** | Consumable | Self | Uncommon | Take another action immediately. |
| **Teleport** | Consumable | Global | Uncommon | Move to any empty tile, ignoring height and distance. |
| **Shadow Step** | Consumable | Range (3) | Uncommon | Swap positions with any enemy piece within 3 tiles. |
| **Switcheroo** | Consumable | Global | Rare | Swap position with any allied piece. |
| **Scramble** | Consumable | R/C/Rad | Rare | Randomly redistributes all pieces in range onto tiles in range. |
| **Vortex** | Consumable | Range (2) | Rare | Pulls all pieces within 2 tiles one tile closer to the activating piece. |

### 12.3 Terrain & Elevation Control

| Power Name | Trigger | Target / AoE | Rarity | Effect |
|---|---|---|---|---|
| **Raise / Lower Tile** | Consumable | Melee (1) | Common | Adjusts a single tile's height by +1 or -1. |
| **Wall / Trench** | Consumable | R/C | Common | Raises (Wall) or Lowers (Trench) an entire Row or Column by 1. |
| **Moat** | Consumable | Area (3×3) | Common | Lowers 8 surrounding tiles by -1; raises center tile by +1. |
| **Spire** | Consumable | Melee (1) | Uncommon | Raises chosen tile to max height. |
| **Fault Line** | Consumable | R/C | Uncommon | Forces entire chosen Row or Column to lowest elevation. |
| **Tectonic Shift** | Consumable | Global | Rare | Randomly raises 3–5 tiles by +1 and lowers 3–5 tiles by -1. |
| **Collapse Zone** | Consumable | Area (3×3) | Rare | Forces a 3×3 grid to lowest elevation. |

### 12.4 Combat & Destruction

| Power Name | Trigger | Target / AoE | Rarity | Effect |
|---|---|---|---|---|
| **Sniper Sight** | Consumable | Range (2) | Uncommon | Can capture an enemy exactly 2 tiles away orthogonally. |
| **Destroy** | Consumable | R/C/Rad | Uncommon | Destroys all enemy pieces in range; allied pieces unharmed. |
| **Kamikaze** | Consumable | R/C/Rad | Rare | Destroys all pieces in range, including allied pieces and the activator. |
| **Acidic Blast** | Consumable | R/C/Rad | Uncommon | Destroys enemies in range; tiles where enemies died become permanent holes. |
| **Cluster Bomb** | Consumable | Global | Rare | Drops 3 random bombs; destroys hit pieces (allied and enemies) and punches tiles down 1 level. |
| **Lava** | Consumable | R/C | Rare | Turns Row/Column into Lava for 1 turn; instant death to anything entering. |

### 12.5 Defense, Utility & Network

| Power Name | Trigger | Target / AoE | Rarity | Effect |
|---|---|---|---|---|
| **Jump Proof** | Permanent | Self | Common | Cannot be captured by standard capture (vulnerable to powers/swaps). |
| **Invisible** | Permanent | Self | Uncommon | Opponent cannot see this piece; flickers once every 3 rounds for enemies. |
| **EMP Shock** | Consumable | R/C/Rad | Common | Disables enemy piece movement and capture for 1 turn. |
| **Refurb** | Consumable | R/C/Rad | Common | Clears hazards (holes, acid, lava, bugs) from tiles in range. Elevation remains. |
| **Spyware** | Consumable | R/C/Rad | Common | Permanently bugs enemies; reveals their inventory and future acquired powers. |
| **Grow Quadradius** | Permanent | Self | Uncommon | Extends the range of this piece's R/C/Rad powers. Stacks up to 3×. |
| **Multiply** | Consumable | Melee (1) | Rare | Spawns a new, powerless allied piece on an adjacent tile. |
| **Orbic Rehash** | Consumable | Global | Rare | Wipes all uncollected orbs from the board and respawns a fresh set. |
| **Recruit** | Consumable | R/C/Rad | Rare | Converts all enemies in range to your squadron, retaining their powers. |

### 12.6 Power Economy & Synergies

| Power Name | Trigger | Target / AoE | Rarity | Effect |
|---|---|---|---|---|
| **Learn** | Consumable | R/C/Rad | Uncommon | This piece learns all powers of allied pieces in range. |
| **Pilfer** | Consumable | R/C/Rad | Uncommon | Steals all powers from enemies in range, leaving them empty. |
| **Beneficiary** | Consumable | Global | Rare | All other allied pieces transfer their powers onto this single piece. |
