// Wire contracts between client and server, plus the redacted client-facing view
// of game state (the bluff layer is enforced by what the server puts in here).

import type { GamePhase, LogEntry, Orb, PieceFlags, Tile } from "./types";
import type { PowerId, PowerInstance, PowerTarget } from "./powers/types";

// ---------------------------------------------------------------------------
// Player intents (client -> server). Validated by applyIntent on the server.
// ---------------------------------------------------------------------------
export type Intent =
  | { type: "move"; pieceId: string; x: number; y: number }
  | { type: "activatePower"; pieceId: string; power: PowerId; target: PowerTarget }
  | { type: "select"; pieceId: string | null } // highlight a piece for everyone + play its theme
  | { type: "endTurn" }
  | { type: "resign" }
  | { type: "chat"; text: string };

// ---------------------------------------------------------------------------
// Game events (server -> client) used for animation, sound, and the log.
// The full redacted state always accompanies these, so clients may also just
// re-render from state; events are hints for transitions.
// ---------------------------------------------------------------------------
export type GameEvent =
  | { type: "moved"; pieceId: string; fromX: number; fromY: number; toX: number; toY: number }
  | { type: "captured"; pieceId: string; x: number; y: number; cause: "capture" | "destroy" | "acid" | "resign" | "lava" | "bomb" }
  | { type: "orbCollected"; pieceId: string; x: number; y: number; player: string }
  | { type: "orbsSpawned"; positions: { x: number; y: number }[] }
  | { type: "powerActivated"; pieceId: string; power: PowerId; player: string }
  | { type: "tilesChanged"; tiles: { x: number; y: number }[] }
  | { type: "pieceSpawned"; pieceId: string; x: number; y: number }
  | { type: "playerEliminated"; player: string }
  | { type: "turnChanged"; player: string; round: number; deadline: number | null }
  | { type: "gameOver"; winner: string | null };

// ---------------------------------------------------------------------------
// Redacted client view of the game.
// ---------------------------------------------------------------------------
export interface ClientPiece {
  id: string;
  owner: string;
  x: number;
  y: number;
  disabled: boolean; // EMP state is public (activations are logged)
  invisible?: boolean; // own invisible pieces render translucent
  // Public power-up cues, visible to everyone (permanent buffs show on the piece):
  cueJumpProof?: boolean;
  cueClimb?: boolean;
  cueGrow?: number;
  cueDiagonal?: boolean;
  bugged?: string[]; // spy ids — render a star in each spy's color
  // Present only on the recipient's own pieces (or enemy pieces you've bugged):
  powers?: PowerInstance[];
  flags?: PieceFlags;
  // Present only on enemy pieces:
  carriesPower?: boolean;
}

export interface ClientPlayer {
  id: string;
  name: string;
  color: string;
  seat: number;
  alive: boolean;
  connected: boolean;
  pieceCount: number;
  orbControl: number; // approximate territory control (tiles)
}

export interface ClientGameState {
  phase: GamePhase;
  width: number;
  height: number;
  tiles: Tile[];
  pieces: ClientPiece[];
  orbs: Orb[];
  players: ClientPlayer[];
  currentPlayerId: string;
  round: number;
  bonusMoves: number;
  selectedPieceId: string | null; // current player's selected piece — public, drives shared outline + theme
  turnDeadline: number | null;
  winner: string | null;
  youId: string;
  log: LogEntry[];
}

// ---------------------------------------------------------------------------
// Lobby views.
// ---------------------------------------------------------------------------
export interface LobbyPlayer {
  id: string;
  name: string;
  color: string;
  ready: boolean;
  connected: boolean;
  isHost: boolean;
}
export interface LobbyView {
  code: string;
  playerCount: number; // target number of players for this match
  phase: GamePhase;
  players: LobbyPlayer[];
}

// ---------------------------------------------------------------------------
// Messages.
// ---------------------------------------------------------------------------
export type ClientMessage =
  | { type: "createRoom"; name: string; playerCount: number }
  | { type: "joinRoom"; code: string; name: string }
  | { type: "rejoin"; code: string; token: string }
  | { type: "setReady"; ready: boolean }
  | { type: "startGame" }
  | { type: "intent"; intent: Intent }
  | { type: "debugGivePowers" }
  | { type: "debugGivePower"; powerId: string; pieceId?: string }
  | { type: "ping" };

export type ServerMessage =
  | { type: "hello"; version: string }
  | { type: "error"; message: string }
  | { type: "roomJoined"; code: string; youId: string; token: string; lobby: LobbyView }
  | { type: "lobby"; lobby: LobbyView }
  | { type: "state"; state: ClientGameState; events: GameEvent[] }
  | { type: "pong" };
