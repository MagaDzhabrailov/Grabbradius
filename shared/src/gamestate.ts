// The authoritative reducer: createGame builds a match; applyIntent validates and
// applies one player action, returning the events it produced. The server is the
// only caller that mutates real state with this.

import { PLAYER_COLORS, TEAMS_BOARD, TURN_SECONDS, clampTurnSeconds } from "./constants";
import { resolveBoard } from "./maps";
import { createTiles, orbAt, pieceAt, piecesOf, placeStartingPieces, placeTeamStartingPieces } from "./board";
import { GamePhase } from "./types";
import type { GameState } from "./types";
import { makeRng } from "./rng";
import { isLegalMove, legalMoves } from "./rules/movement";
import { advanceTurn } from "./rules/turn";
import { checkWin, rebuildTurnOrder, updateElimination } from "./rules/win";
import { pickupOrb, spawnOrbs } from "./rules/orbs";
import { POWER_DEFS, POWER_RESOLVERS } from "./powers/registry";
import { PowerId } from "./powers/types";
import { TileKind } from "./types";
import type { GameEvent, Intent } from "./protocol";
import { playerName, pushLog } from "./util";

export interface PlayerSeed {
  id: string;
  name: string;
  color?: string; // resolved (collision-free) piece colour; falls back to the seat default
  team?: number;  // teams mode: which squad this player belongs to (omit for FFA)
}

export interface IntentResult {
  events: GameEvent[];
  error?: string;
}

export function createGame(seed: number, seeds: PlayerSeed[], mapId?: string, playerCount?: number, turnSeconds?: number): GameState {
  const isTeams = seeds.some((s) => s.team != null);
  const board = isTeams ? TEAMS_BOARD : resolveBoard(mapId, playerCount ?? seeds.length);

  const state: GameState = {
    phase: GamePhase.Playing,
    width: board.width,
    height: board.height,
    tiles: createTiles(board.width, board.height),
    pieces: {},
    orbs: {},
    players: seeds.map((s, i) => ({
      id: s.id,
      name: s.name,
      color: s.color ?? PLAYER_COLORS[i % PLAYER_COLORS.length],
      team: s.team ?? null,
      seat: i,
      alive: true,
      connected: true,
    })),
    turnOrder: [],
    currentPlayerId: seeds[0].id,
    round: 0,
    ply: 0,
    turnSeconds: turnSeconds === undefined ? TURN_SECONDS : clampTurnSeconds(turnSeconds),
    movedThisTurn: false,
    bonusMoves: 0,
    selectedPieceId: null,
    turnDeadline: null,
    winner: null,
    winningTeam: null,
    rng: makeRng(seed),
    nextPieceId: 0,
    nextOrbId: 0,
    nextLogId: 1,
    log: [],
  };

  if (isTeams) {
    placeTeamStartingPieces(state, seeds.map((s) => ({ id: s.id, team: s.team ?? 0 })), TEAMS_BOARD.piecesPerTeam);
  } else {
    placeStartingPieces(state, state.players.map((p) => p.id), board as Parameters<typeof placeStartingPieces>[2]);
  }
  rebuildTurnOrder(state);
  pushLog(state, "system", "Game started");
  return state;
}

export function applyIntent(state: GameState, playerId: string, intent: Intent, now: number): IntentResult {
  const events: GameEvent[] = [];

  // Chat is allowed in any phase and on any turn.
  if (intent.type === "chat") {
    const text = intent.text.trim().slice(0, 300);
    if (text) pushLog(state, "chat", `${playerName(state, playerId)}: ${text}`, playerId);
    return { events };
  }

  if (state.phase !== GamePhase.Playing) return { events, error: "Game is not in progress" };

  // Resign can happen on anyone's turn.
  if (intent.type === "resign") return doResign(state, playerId, now, events);

  // Selection is cosmetic UI state (shared outline + theme). Only the current player
  // can set it; non-current players are ignored silently (no error) so the deselect
  // that follows a move — which already cleared selection via advanceTurn — is a no-op.
  if (intent.type === "select") {
    if (playerId !== state.currentPlayerId) return { events };
    if (intent.pieceId === null) {
      state.selectedPieceId = null;
    } else {
      const piece = state.pieces[intent.pieceId];
      if (!piece || piece.owner !== playerId) return { events, error: "No such piece" };
      state.selectedPieceId = intent.pieceId;
    }
    return { events };
  }

  if (playerId !== state.currentPlayerId) return { events, error: "It's not your turn" };

  switch (intent.type) {
    case "endTurn":
      advanceTurn(state, now, events);
      return { events };
    case "move":
      return doMove(state, playerId, intent, now, events);
    case "activatePower":
      return doActivate(state, playerId, intent, now, events);
    default:
      return { events, error: "Unknown action" };
  }
}

function doMove(
  state: GameState,
  playerId: string,
  intent: Extract<Intent, { type: "move" }>,
  now: number,
  events: GameEvent[],
): IntentResult {
  const piece = state.pieces[intent.pieceId];
  if (!piece || piece.owner !== playerId) return { events, error: "No such piece" };
  if (state.movedThisTurn) return { events, error: "You already moved this turn" };
  if (piece.flags.disabledForTurns > 0) return { events, error: "That piece is disabled" };
  if (!isLegalMove(state, piece, intent.x, intent.y)) return { events, error: "Illegal move" };

  const fromX = piece.x;
  const fromY = piece.y;
  const target = pieceAt(state, intent.x, intent.y);
  if (target) {
    delete state.pieces[target.id];
    events.push({ type: "captured", pieceId: target.id, x: intent.x, y: intent.y, cause: "capture" });
  }
  piece.x = intent.x;
  piece.y = intent.y;
  events.push({ type: "moved", pieceId: piece.id, fromX, fromY, toX: intent.x, toY: intent.y });
  pushLog(state, "move", `${playerName(state, playerId)} moved`, playerId);

  // Entering a lava tile is instant death; mark it so it becomes Scorched when lava expires.
  const destTile = state.tiles[intent.y * state.width + intent.x];
  if (destTile.kind === TileKind.Lava && !destTile.scorchOnExpire && state.pieces[piece.id]) {
    delete state.pieces[piece.id];
    events.push({ type: "captured", pieceId: piece.id, x: intent.x, y: intent.y, cause: "lava" });
    destTile.scorchOnExpire = true;
    events.push({ type: "tilesChanged", tiles: [{ x: intent.x, y: intent.y }] });
  } else {
    const orb = orbAt(state, intent.x, intent.y);
    if (orb) pickupOrb(state, piece, orb, events);
  }

  state.movedThisTurn = true;
  updateElimination(state, events);
  if (checkWin(state, events)) return { events };

  // Double Turn: spend a queued bonus action instead of ending the turn.
  if (state.bonusMoves > 0) {
    state.bonusMoves--;
    state.movedThisTurn = false;
    return { events };
  }
  advanceTurn(state, now, events); // moving is the final action of a turn
  return { events };
}

function doActivate(
  state: GameState,
  playerId: string,
  intent: Extract<Intent, { type: "activatePower" }>,
  now: number,
  events: GameEvent[],
): IntentResult {
  const piece = state.pieces[intent.pieceId];
  if (!piece || piece.owner !== playerId) return { events, error: "No such piece" };
  if (state.movedThisTurn) return { events, error: "Activate powers before you move" };
  if (piece.flags.disabledForTurns > 0) return { events, error: "That piece is disabled" };

  const def = POWER_DEFS[intent.power];
  if (!def || !def.implemented) return { events, error: "That power isn't available yet" };
  if (def.trigger !== "consumable") return { events, error: "That's a passive power" };

  const slot = piece.powers.findIndex((p) => p.id === intent.power);
  if (slot < 0) return { events, error: "That piece doesn't carry that power" };

  const resolver = POWER_RESOLVERS[intent.power];
  if (!resolver) return { events, error: "That power isn't available yet" };

  // Snapshot the orb count BEFORE the resolver wipes them, so Orbic Rehash can respawn
  // at least as many as it cleared (refresh positions, don't shrink the pool).
  const prevOrbCount = intent.power === PowerId.OrbicRehash ? Object.keys(state.orbs).length : 0;

  const error = resolver({ state, piece, target: intent.target, now, events });
  if (error) return { events, error };

  piece.powers.splice(slot, 1); // consume one instance
  if (intent.power === PowerId.OrbicRehash) spawnOrbs(state, events, prevOrbCount); // respawn a fresh set
  events.push({ type: "powerActivated", pieceId: piece.id, power: intent.power, player: playerId });
  pushLog(state, "power", `${playerName(state, playerId)} activated ${def.name}`, playerId);

  updateElimination(state, events);
  checkWin(state, events); // a power can win the game; if so, no further turns
  return { events };
}

function doResign(state: GameState, playerId: string, now: number, events: GameEvent[]): IntentResult {
  const player = state.players.find((p) => p.id === playerId);
  if (!player || !player.alive) return { events, error: "You're already out" };

  const wasCurrent = state.currentPlayerId === playerId;
  for (const id of Object.keys(state.pieces)) {
    const p = state.pieces[id];
    if (p.owner === playerId) {
      delete state.pieces[id];
      events.push({ type: "captured", pieceId: id, x: p.x, y: p.y, cause: "resign" });
    }
  }
  player.alive = false;
  events.push({ type: "playerEliminated", player: playerId });
  pushLog(state, "system", `${player.name} resigned`, playerId);
  rebuildTurnOrder(state);

  if (checkWin(state, events)) return { events };
  if (wasCurrent) advanceTurn(state, now, events);
  return { events };
}

/**
 * True if `playerId` could actually do something this turn — move a piece, or
 * activate a consumable power. Used to auto-skip a turn where the player is fully
 * stuck (e.g. their only piece is EMP-disabled or boxed into a corner) instead of
 * forcing everyone to wait out the clock.
 */
export function playerHasLegalAction(state: GameState, playerId: string): boolean {
  for (const p of piecesOf(state, playerId)) {
    if (p.flags.disabledForTurns > 0) continue; // EMP'd piece can neither move nor cast
    if (legalMoves(state, p).length > 0) return true;
    if (p.powers.some((pw) => POWER_DEFS[pw.id]?.trigger === "consumable")) return true;
  }
  return false;
}
