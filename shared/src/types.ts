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
}

export function defaultFlags(): PieceFlags {
  return { diagonal: false, climb: false, jumpProof: false, growLevel: 0, disabledForTurns: 0, bugged: [] };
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

export interface Orb {
  id: string;
  x: number;
  y: number;
  // The granted power is decided at pickup (kept out of state so it can't leak).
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
  nextLogId: number;
  log: LogEntry[];
  sandbox?: boolean; // dev/sandbox match: win/elimination never ends it (see checkWin)
}
