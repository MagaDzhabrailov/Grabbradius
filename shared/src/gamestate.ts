// The authoritative reducer: createGame builds a match; applyIntent validates and
// applies one player action, returning the events it produced. The server is the
// only caller that mutates real state with this.

import { BOSS_MAX_HP, BOSS_MOVES_PER_ROUND, BOSS_NAME, KING_CRIMSON_COOLDOWN_PLIES, PLAYER_COLORS, TEAMS_BOARD, TURN_SECONDS, clampTurnSeconds } from "./constants";
import { resolveBoard } from "./maps";
import type { MapBoard } from "./maps";
import { bossCenter, createTiles, destroyPiece, isBossTile, orbAt, pieceAt, piecesOf, placeStartingPieces, placeTeamStartingPieces } from "./board";
import { bossTileHitByPower, damageBoss } from "./rules/boss";
import { GamePhase } from "./types";
import type { GameState } from "./types";
import { makeRng } from "./rng";
import { areAllies, isLegalMove, legalMoves } from "./rules/movement";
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
    turrets: {},
    nextGoblinId: 0,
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
    nextTurretId: 0,
    nextLogId: 1,
    log: [],
  };

  if (isTeams) {
    placeTeamStartingPieces(state, seeds.map((s) => ({ id: s.id, team: s.team ?? 0 })), TEAMS_BOARD.piecesPerTeam);
  } else {
    placeStartingPieces(state, state.players.map((p) => p.id), board as Parameters<typeof placeStartingPieces>[2]);
  }

  // Boss Mode: drop Majin Buu on the centre footprint. FFA only. The standard corner
  // layouts leave the centre empty, but clear any stray piece off the footprint
  // defensively before reserving it.
  if (!isTeams && (board as MapBoard).boss) {
    const c = bossCenter(state.width, state.height);
    state.boss = { name: BOSS_NAME, cx: c.x, cy: c.y, hp: BOSS_MAX_HP, maxHp: BOSS_MAX_HP, movesPerRound: BOSS_MOVES_PER_ROUND, stunnedActs: 0 };
    for (const id of Object.keys(state.pieces)) {
      const p = state.pieces[id];
      if (isBossTile(state, p.x, p.y)) delete state.pieces[id];
    }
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

  // Boss Mode — ram: a legal "move" onto Buu's footprint sacrifices the piece (it does
  // not relocate) and deals 1 damage. A Dragonball-Fusion life soaks the charge instead,
  // and Buu takes no hit (the piece survives where it stood).
  if (state.boss && isBossTile(state, intent.x, intent.y)) {
    const hx = intent.x;
    const hy = intent.y;
    const sacrificed = destroyPiece(state, piece, "destroy", events);
    if (sacrificed) {
      pushLog(state, "capture", `${playerName(state, playerId)} hurled a piece at ${state.boss.name}`, playerId);
      if (damageBoss(state, playerId, hx, hy, events)) return { events }; // killing blow ended the match
    } else {
      pushLog(state, "capture", `${playerName(state, playerId)}'s fused piece survived the charge`, playerId);
    }
    state.movedThisTurn = true;
    updateElimination(state, events);
    if (checkWin(state, events)) return { events };
    if (state.bonusMoves > 0) { state.bonusMoves--; state.movedThisTurn = false; return { events }; }
    advanceTurn(state, now, events);
    return { events };
  }

  const fromX = piece.x;
  const fromY = piece.y;
  const target = pieceAt(state, intent.x, intent.y);
  let moved = true; // did the attacker actually relocate? (false on KC rewind / Fusion repel)

  if (target && target.flags.kingCrimson && !areAllies(state, target.owner, playerId) && state.ply >= target.flags.kcReadyPly) {
    // King Crimson (Time Skip): cancel the capture, rewind the attacker to where it
    // started (it never moves), and consume their whole turn. 10-turn cooldown.
    target.flags.kcReadyPly = state.ply + KING_CRIMSON_COOLDOWN_PLIES;
    events.push({ type: "kingCrimsonTriggered", pieceId: target.id, x: target.x, y: target.y, attackerId: piece.id, fromX, fromY });
    pushLog(state, "power", `${playerName(state, target.owner)}'s King Crimson erased an attack`, target.owner);
    moved = false;
  } else if (target && !destroyPiece(state, target, "capture", events)) {
    // The target soaked the capture on a Dragonball Fusion extra life — attacker repelled.
    pushLog(state, "capture", `${playerName(state, target.owner)}'s fused piece survived a hit`, target.owner);
    moved = false;
  } else {
    // Normal move (the captured piece, if any, was already removed by destroyPiece above).
    piece.x = intent.x;
    piece.y = intent.y;
    events.push({ type: "moved", pieceId: piece.id, fromX, fromY, toX: intent.x, toY: intent.y });
    pushLog(state, "move", `${playerName(state, playerId)} moved`, playerId);

    // Entering a lava tile is instant death; mark it so it becomes Scorched when lava expires.
    const destTile = state.tiles[intent.y * state.width + intent.x];
    if (destTile.kind === TileKind.Lava && !destTile.scorchOnExpire && state.pieces[piece.id]) {
      if (destroyPiece(state, piece, "lava", events)) {
        destTile.scorchOnExpire = true;
        events.push({ type: "tilesChanged", tiles: [{ x: intent.x, y: intent.y }] });
      }
    } else {
      const orb = orbAt(state, intent.x, intent.y);
      if (orb) pickupOrb(state, piece, orb, events);
    }
  }

  state.movedThisTurn = true;
  updateElimination(state, events);
  if (checkWin(state, events)) return { events };

  // Double Turn: spend a queued bonus action instead of ending the turn — but a
  // King-Crimson rewind / Fusion repel consumes the turn outright (no bonus carry).
  if (state.bonusMoves > 0 && moved) {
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

  const evBefore = events.length; // boss-hit detection scans only this activation's events
  const error = resolver({ state, piece, target: intent.target, now, events });
  if (error) return { events, error };

  piece.powers.splice(slot, 1); // consume one instance
  if (intent.power === PowerId.OrbicRehash) spawnOrbs(state, events, prevOrbCount); // respawn a fresh set
  events.push({ type: "powerActivated", pieceId: piece.id, power: intent.power, player: playerId });
  pushLog(state, "power", `${playerName(state, playerId)} activated ${def.name}`, playerId);

  // Boss Mode — an offensive ability whose area covers Buu's footprint deals 1 damage.
  if (state.boss) {
    const hit = bossTileHitByPower(state, piece, intent.power, events.slice(evBefore));
    if (hit && damageBoss(state, playerId, hit.x, hit.y, events)) return { events }; // killing blow ended the match
  }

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
