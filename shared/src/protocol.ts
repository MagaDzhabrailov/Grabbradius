// Wire contracts between client and server, plus the redacted client-facing view
// of game state (the bluff layer is enforced by what the server puts in here).

import type { BossState, GamePhase, LogEntry, Orb, PieceFlags, Tile, Turret } from "./types";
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
  | { type: "upgradeStripped"; pieceId: string; x: number; y: number; upgrade: "jumpProof" } // a permanent upgrade was destroyed but the piece survives (Sniper Sight vs Jump Proof)
  | { type: "pieceSpawned"; pieceId: string; x: number; y: number }
  // --- Turret orb ---
  | { type: "turretDeployed"; turretId: string; x: number; y: number; owner: string }
  | { type: "turretFired"; turretId: string; fromX: number; fromY: number; x: number; y: number }
  // --- Immunity orb (Counter-UAV) ---
  | { type: "immunityActivated"; pieceId: string; x: number; y: number }
  | { type: "immunityBlocked"; pieceId: string; x: number; y: number }   // drone intercepts an attack, sacrifices itself
  | { type: "immunityExpired"; pieceId: string; x: number; y: number }   // drone powers down & breaks off
  // --- Nuke orb ---
  | { type: "nukeDetonated"; savedPieceId: string; x: number; y: number; player: string } // board wiped; only savedPiece survives
  // --- Gambit ultra-rares ---
  | { type: "kingCrimsonTriggered"; pieceId: string; x: number; y: number; attackerId: string; fromX: number; fromY: number } // attacker cancelled & rewound
  | { type: "fusionPerformed"; pieceId: string; x: number; y: number; fromX: number; fromY: number } // two pieces merged into one at (x,y), the other came from (fromX,fromY)
  | { type: "playerEliminated"; player: string }
  // --- Boss Mode (Majin Buu) ---
  | { type: "bossActed"; action: "tiles" | "lava" | "kiblast"; tiles: { x: number; y: number }[]; targetX: number; targetY: number } // Buu warps terrain / drops lava — face + beam toward (targetX,targetY); "kiblast" = Ki Blast Barrage, tiles = the (up to 3) impact tiles, targetX/Y = their centroid
  | { type: "bossDamaged"; hp: number; maxHp: number; x: number; y: number } // hit at (x,y); drives the squash/flash + health bar
  | { type: "bossDefeated"; player: string; x: number; y: number } // killing blow at (x,y) → this player wins (a gameOver follows)
  | { type: "bossMoved"; cx: number; cy: number; facingX: number; facingY: number; newTarget: boolean; stomped: { x: number; y: number }[] } // Buu stepped his footprint toward his chase target and turned to face them; newTarget marks a fresh pick vs. a routine step; stomped = newly-entered tiles whose elevation just sank
  | { type: "bossStunned"; roundsLeft: number } // EMP Shock caught his footprint — he sits this act out entirely (no mayhem, no chase step); roundsLeft = acts still remaining stunned
  // --- Goblins orb ---
  | { type: "goblinSpawned"; goblinId: string; x: number; y: number }
  | { type: "goblinMoved"; goblinId: string; fromX: number; fromY: number; toX: number; toY: number }
  | { type: "goblinDied"; goblinId: string; x: number; y: number; cause: "wall" | "edge" | "impact" } // "wall" = blocked by terrain/elevation, "edge" = fell off the board, "impact" = crashed into a piece (which it also destroyed)
  | { type: "turnChanged"; player: string; round: number; deadline: number | null }
  | { type: "gameOver"; winner: string | null; winningTeam?: number | null };

/** Match format chosen by the host when creating a room. */
export type GameMode = "ffa" | "teams";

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
  // Public power-up cues, visible to everyone (permanent buffs show on the piece):
  cueJumpProof?: boolean;
  cueClimb?: boolean;
  cueGrow?: number;
  cueDiagonal?: boolean;
  cueImmune?: boolean;        // Immunity active → orbiting Counter-UAV drone
  cueKingCrimson?: boolean;   // King Crimson → pink/red checkerboard skin
  cueFused?: boolean;         // Dragonball Fusion → glowing fused champion
  cueLives?: number;          // extra lives remaining (Fusion)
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
  color: string;             // per-player colour (under-glow / ID ring)
  team: number | null;       // teams mode squad index; null in FFA
  teamColor: string | null;  // the squad's colour (piece body) in teams mode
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
  turrets: Turret[];
  boss?: BossState; // Boss Mode only: the central AI hazard (nothing hidden — copied verbatim)
  players: ClientPlayer[];
  currentPlayerId: string;
  round: number;
  bonusMoves: number;
  selectedPieceId: string | null; // current player's selected piece — public, drives shared outline + theme
  turnDeadline: number | null;
  turnSeconds: number;  // host-chosen seconds per turn (drives the countdown ring)
  serverTime: number;   // server epoch ms at send time — lets the client correct for wall-clock skew
  winner: string | null;
  winningTeam: number | null; // teams mode: winning squad index (null in FFA / draw)
  youId: string;
  hostId: string; // the room host — only they may drive the jukebox / start / kick
  sandbox?: boolean; // dev/sandbox room: god-mode controls + no win-end (see Room.sandbox)
  log: LogEntry[];
  // Present once the game has ended (phase === "ended"):
  summary?: MatchSummary | null;
  // Player ids who have voted to rematch (only meaningful in the ended phase).
  rematchReady?: string[];
}

// ---------------------------------------------------------------------------
// Persistent player profiles (server-authoritative, stored in SQLite).
// Identity is a guest token {id, secret}: the client keeps both in localStorage,
// the server only ever sends back the public view (+ the secret once, on create).
// ---------------------------------------------------------------------------
export interface ProfileStats {
  games: number;          // matches started while seated
  wins: number;
  losses: number;         // a game someone else won (resign/timeout included)
  piecesDestroyed: number;
  piecesLost: number;
  orbs: number;
  powers: number;
  playtimeMs: number;
  currentStreak: number;  // +N win streak, -N loss streak, 0 after a draw
  bestStreak: number;     // longest win streak ever
  recent: string;         // last ≤12 results, oldest→newest, chars W/L/D
}
export interface PublicProfile {
  id: string;
  name: string;
  color: string | null;   // chosen piece colour (null until they pick one)
  title: string | null;   // equipped achievement id shown as a flair (null = none)
  createdAt: number;
  alphaTester: boolean;    // pre-launch playtester — earns a persistent Alpha Tester badge
  stats: ProfileStats;
}

// A friend as seen on someone's roster (online status is computed live by the Hub).
export interface FriendInfo {
  id: string;
  name: string;
  color: string | null;
  online: boolean;
  games: number;
  wins: number;
  alphaTester: boolean;
}

// ---------------------------------------------------------------------------
// Lobby views.
// ---------------------------------------------------------------------------
export interface LobbyPlayer {
  id: string;
  name: string;
  color: string;
  team: number | null; // chosen squad in teams mode (null = unassigned / FFA)
  ready: boolean;
  connected: boolean;
  isHost: boolean;
}
export interface LobbyView {
  code: string;
  mode: GameMode;      // "ffa" or "teams"
  mapId: string;       // selected map (look up in GAME_MAPS for board/label)
  playerCount: number; // target number of players for this match (from the map)
  turnSeconds: number; // host-chosen seconds per turn (5–60)
  phase: GamePhase;
  players: LobbyPlayer[];
}

// ---------------------------------------------------------------------------
// Messages.
// ---------------------------------------------------------------------------
export type ClientMessage =
  | { type: "createRoom"; name: string; mapId: string; playerCount: number; mode?: GameMode }
  | { type: "joinRoom"; code: string; name: string }
  | { type: "rejoin"; code: string; token: string }
  | { type: "setReady"; ready: boolean }
  | { type: "setTeam"; team: number } // teams mode: pick a squad in the lobby
  | { type: "setColor"; hex: string } // lobby: pick your (room-unique) piece/ID colour
  | { type: "setTurnSeconds"; seconds: number } // host: change seconds-per-turn in the lobby (5–60)
  | { type: "startGame" }
  | { type: "kickPlayer"; playerId: string } // host removes a member from the lobby
  | { type: "rematch"; vote: boolean }       // vote (or un-vote) to replay after a game ends
  | { type: "jukebox"; index: number; playing: boolean } // host-only in-game music control
  | { type: "createProfile"; name: string }              // mint a fresh guest profile
  | { type: "authProfile"; id: string; secret: string }  // re-auth an existing profile
  | { type: "updateProfile"; name?: string; color?: string; title?: string | null } // rename / pick a colour / equip a title
  | { type: "addFriend"; code: string }                  // befriend by friend code (= profile id)
  | { type: "removeFriend"; id: string }
  | { type: "listFriends" }                              // ask for a fresh roster (live online status)
  | { type: "intent"; intent: Intent }
  | { type: "debugGivePowers" }
  | { type: "debugGivePower"; powerId: string; pieceId?: string }
  // --- sandbox / dev-mode (only honoured in a sandbox room) ---
  | { type: "createSandbox" }                                  // spin up a solo dev game with inert bots
  | { type: "debugSpawnPiece"; x: number; y: number; owner: string } // place a piece for any player
  | { type: "debugRemovePiece"; pieceId: string }
  | { type: "debugClearPieces"; owner?: string }               // wipe all pieces (or just one owner's)
  | { type: "debugResetBoard" }                                // re-seed a fresh sandbox board
  | { type: "leaveRoom" }
  | { type: "boardPing"; x: number; y: number } // purely-visual tile ping (no game-state effect)
  | { type: "ping" };

export type ServerMessage =
  | { type: "hello"; version: string }
  | { type: "error"; message: string }
  | { type: "roomJoined"; code: string; youId: string; token: string; lobby: LobbyView }
  | { type: "lobby"; lobby: LobbyView }
  | { type: "state"; state: ClientGameState; events: GameEvent[] }
  // Private chat delivered only to the relevant recipients (NOT in the shared game log):
  // "whisper" = sender + one target; "team" = the sender's squad. `mine` marks the
  // sender's own echo so the client can render it as "you → X" / "you (team)".
  | { type: "chatMessage"; scope: "whisper" | "team"; from: string; fromColor: string; toName?: string; text: string; mine: boolean }
  | { type: "jukebox"; index: number; playing: boolean; nonce: number } // current in-game track
  | { type: "profile"; profile: PublicProfile; secret?: string } // secret present only on create
  | { type: "profileError"; message: string } // auth failed (e.g. DB reset) — client re-creates
  | { type: "friends"; friends: FriendInfo[] } // your roster (sent on auth + after changes + presence)
  | { type: "kicked" } // you were removed from the room by the host
  | { type: "boardPing"; x: number; y: number; color: string; player: string } // a room member pinged a tile
  | { type: "pong" };
