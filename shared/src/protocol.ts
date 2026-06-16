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
// Match summary (end-of-game stats + awards). Built by the server when the game
// ends; drives the results screen + rematch flow.
// ---------------------------------------------------------------------------
export interface PlayerMatchStat {
  id: string;
  captures: number;  // enemy pieces this player took
  orbs: number;      // orbs collected
  powers: number;    // powers activated
  lost: number;      // own pieces lost
  survived: boolean; // alive when the game ended
}
export interface MatchSummary {
  stats: PlayerMatchStat[];
  mvpId: string | null; // highest composite score
  rounds: number;
  durationMs: number;
}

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
  powersCount?: number; // count only — contents stay redacted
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
  hostId: string; // the room host — only they may drive the jukebox / start / kick
  log: LogEntry[];
  // Present once the game has ended (phase === "ended"):
  summary?: MatchSummary | null;
  // Player ids who have voted to rematch (only meaningful in the ended phase).
  rematchReady?: string[];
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
  mapId: string;       // selected map (look up in GAME_MAPS for board/label)
  playerCount: number; // target number of players for this match (from the map)
  phase: GamePhase;
  players: LobbyPlayer[];
}

// ---------------------------------------------------------------------------
// Messages.
// ---------------------------------------------------------------------------
export type ClientMessage =
  | { type: "createRoom"; name: string; mapId: string; playerCount: number }
  | { type: "joinRoom"; code: string; name: string }
  | { type: "rejoin"; code: string; token: string }
  | { type: "setReady"; ready: boolean }
  | { type: "startGame" }
  | { type: "kickPlayer"; playerId: string } // host removes a member from the lobby
  | { type: "rematch"; vote: boolean }       // vote (or un-vote) to replay after a game ends
  | { type: "jukebox"; index: number; playing: boolean } // host-only in-game music control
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
  | { type: "jukebox"; index: number; playing: boolean; nonce: number } // current in-game track
  | { type: "kicked" } // you were removed from the room by the host
  | { type: "pong" };
