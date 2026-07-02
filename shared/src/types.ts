// Core game-state types (authoritative model held by the server).

import type { PowerInstance } from "./powers/types";
import type { RngState } from "./rng";

export interface Vec2 {
  x: number;
  y: number;
}

export enum TileKind {
  Normal   = "normal",
  Hole     = "hole",     // permanent impassable pit — created by Acidic Blast
  Scorched = "scorched", // permanent impassable at normal elevation — lava-killed tiles
  Lava     = "lava",
  Bug      = "bug",      // reserved (post-MVP Spyware)
}

export interface Tile {
  x: number;
  y: number;
  elevation: number; // clamped to [ELEV_MIN, ELEV_MAX]
  kind: TileKind;
  expiresPly?: number;    // for Lava: revert when ply reaches this value
  scorchOnExpire?: boolean; // if true, lava tile becomes Scorched (not Normal) when it expires
}

export interface PieceFlags {
  diagonal: boolean; // Diagonal Move
  climb: boolean; // Climb Tile
  jumpProof: boolean; // Jump Proof
  growLevel: number; // Grow Quadradius stacks (0..MAX_GROW)
  disabledForTurns: number; // EMP Shock: unusable on the owner's next N turns
  bugged: string[]; // Spyware: player ids who can see this piece's inventory
  immuneForTurns: number; // Immunity (Counter-UAV): ignores offensive abilities for the owner's next N turns; one block consumes it
  // --- Gambit ultra-rares (permanent) ---
  kingCrimson: boolean; // King Crimson: cancels & rewinds an attacker (10-turn cooldown)
  kcReadyPly: number;   // ply at/after which King Crimson can trigger again
  doubleTurnPerm: boolean; // Dragonball Fusion: this piece acts twice per round
  lives: number;        // extra lives (Fusion grants 2); a lethal hit spends one instead of dying
}

export function defaultFlags(): PieceFlags {
  return {
    diagonal: false, climb: false, jumpProof: false, growLevel: 0,
    disabledForTurns: 0, bugged: [], immuneForTurns: 0,
    kingCrimson: false, kcReadyPly: 0, doubleTurnPerm: false, lives: 0,
  };
}

export interface Piece {
  id: string;
  owner: string; // PlayerId
  x: number;
  y: number;
  powers: PowerInstance[]; // inventory (redacted for enemies before sending)
  flags: PieceFlags;
}

export interface Player {
  id: string;
  name: string;
  color: string; // hex per-player colour (used for the under-glow / ID ring)
  team: number | null; // team index in teams mode; null = free-for-all
  seat: number; // stable seat index (0-based)
  alive: boolean;
  connected: boolean;
}

/** Special orb kinds. A plain power orb (kind omitted) hides its power until pickup;
 *  "nuke"/"gambit" orbs are pre-determined, visible on the board, and time-limited. */
export type OrbKind = "nuke" | "gambit";

export interface Orb {
  id: string;
  x: number;
  y: number;
  // The granted power is decided at pickup (kept out of state so it can't leak)…
  kind?: OrbKind;        // …unless this is a special, publicly-visible orb.
  expiresRound?: number; // special orbs vanish if uncollected by this round.
}

/** A deployed Turret (from the Turret orb): scans a 5×5 area each turn and sprays
 *  any non-Jump-Proof enemy that enters it. Lives for a fixed number of rounds. */
export interface Turret {
  id: string;
  owner: string;     // PlayerId
  x: number;
  y: number;
  expiresRound: number; // removed once state.round passes this
}

/** Boss Mode: an AI-controlled neutral hazard (Majin Buu) occupying a fixed
 *  BOSS_FOOTPRINT×BOSS_FOOTPRINT block at the board centre. It is NOT a Player —
 *  it never appears in `players`/`turnOrder` and is excluded from win/elimination
 *  checks. It acts at the top of each round (see runBossTurn), takes damage when
 *  rammed or hit by an offensive ability, and a killing blow wins the match for
 *  the attacker. */
export interface BossState {
  name: string;
  cx: number;            // footprint origin (min-corner tile), footprint spans [cx, cx+BOSS_FOOTPRINT)
  cy: number;
  hp: number;            // current hit points
  maxHp: number;
  movesPerRound: number; // mayhem actions per round
  targetPlayerId?: string; // player Buu is currently stalking (rotates to face + chases them)
  chaseRoundsLeft?: number; // rounds left on the current target before re-randomizing
  stunnedActs: number; // EMP Shock hit his footprint: skips this many of his acts entirely (no mayhem, no chase step)
}

export enum GamePhase {
  Lobby = "lobby",
  Playing = "playing",
  Ended = "ended",
}

export type LogKind = "move" | "capture" | "power" | "orb" | "system" | "chat";

export interface LogEntry {
  id: number;
  kind: LogKind;
  text: string;
  player?: string;
}

export interface GameState {
  phase: GamePhase;
  width: number;
  height: number;
  tiles: Tile[]; // row-major, index = y * width + x
  pieces: Record<string, Piece>;
  orbs: Record<string, Orb>;
  turrets: Record<string, Turret>; // deployed Turret orbs (scan + spray each turn)
  nextGoblinId: number; // Goblins orb: monotonic id so the client can tell each roll's events apart
  players: Player[]; // seat order
  turnOrder: string[]; // alive players in seat order
  currentPlayerId: string;
  round: number;
  ply: number; // total turns taken (monotonic)
  turnSeconds: number; // host-chosen seconds per turn (clamped to [TURN_SECONDS_MIN, TURN_SECONDS_MAX])
  movedThisTurn: boolean;
  bonusMoves: number; // Double Turn: extra actions queued for the current player
  selectedPieceId: string | null; // current player's selected piece (theme + shared outline); cleared at turn end
  turnDeadline: number | null; // epoch ms, server-authoritative
  winner: string | null;       // FFA winner playerId (null in teams or on draw)
  winningTeam: number | null;  // teams-mode winning team index (null in FFA / draw)
  rng: RngState;
  nextPieceId: number;
  nextOrbId: number;
  nextTurretId: number;
  nextLogId: number;
  log: LogEntry[];
  sandbox?: boolean; // dev/sandbox match: win/elimination never ends it (see checkWin)
  boss?: BossState;  // Boss Mode only: the central AI hazard (see BossState)
}
