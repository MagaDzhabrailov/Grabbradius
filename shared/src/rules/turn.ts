// Turn advancement: pick the next alive player by seat, track rounds, expire
// per-turn effects, and trigger periodic orb spawns.

import { BOSS_ACT_EVERY_ROUNDS, ORB_SPAWN_EVERY_ROUNDS, TURN_SECONDS, TURRET_RANGE } from "../constants";
import { destroyPiece, piecesOf } from "../board";
import { TileKind } from "../types";
import type { GameState } from "../types";
import type { GameEvent } from "../protocol";
import { spawnOrbs } from "./orbs";
import { areAllies } from "./movement";
import { runBossTurn } from "./boss";
import { checkWin, updateElimination } from "./win";

function chebyshev(ax: number, ay: number, bx: number, by: number): number {
  return Math.max(Math.abs(ax - bx), Math.abs(ay - by));
}

export function advanceTurn(state: GameState, now: number, events: GameEvent[]): void {
  const finishing = state.currentPlayerId;
  const fromPlayer = state.players.find((p) => p.id === finishing);

  // The finishing player's turn is ending: tick down EMP disables on their pieces.
  if (fromPlayer) {
    for (const pc of piecesOf(state, finishing)) {
      if (pc.flags.disabledForTurns > 0) pc.flags.disabledForTurns--;
    }
  }
  state.bonusMoves = 0; // any unused Double Turn lapses at end of turn
  state.selectedPieceId = null; // selection (and its theme) ends with the turn

  const n = state.players.length;
  const fromSeat = fromPlayer ? fromPlayer.seat : -1;
  let nextSeat = -1;
  let wrapped = false;
  for (let step = 1; step <= n; step++) {
    const seat = (((fromSeat + step) % n) + n) % n;
    const cand = state.players.find((p) => p.seat === seat);
    if (cand && cand.alive) {
      nextSeat = seat;
      wrapped = fromSeat >= 0 && seat <= fromSeat;
      break;
    }
  }
  if (nextSeat < 0) return; // no alive players (win handled separately)

  if (wrapped) {
    state.round++;
    onRoundStart(state, events);
    // Buu's chase step can crush pieces underfoot — re-check elimination/win before
    // handing the turn to whoever is next (they may already be the winner, or gone).
    updateElimination(state, events);
    if (checkWin(state, events)) return;
  }
  const next = state.players.find((p) => p.seat === nextSeat)!;
  state.currentPlayerId = next.id;
  state.movedThisTurn = false;
  state.ply++;
  state.turnDeadline = now + (state.turnSeconds || TURN_SECONDS) * 1000;

  // Start-of-turn per-piece upkeep for the incoming player:
  //  • Immunity (Counter-UAV) counts down here (not at activation) so the activation
  //    turn isn't burned and it shields the intervening enemy turns.
  //  • Dragonball Fusion grants a bonus action per fused piece → "act twice per round".
  for (const pc of piecesOf(state, next.id)) {
    if (pc.flags.immuneForTurns > 0) {
      pc.flags.immuneForTurns--;
      if (pc.flags.immuneForTurns === 0) events.push({ type: "immunityExpired", pieceId: pc.id, x: pc.x, y: pc.y });
    }
    if (pc.flags.doubleTurnPerm) state.bonusMoves++;
  }

  // Kill any pieces standing on lava tiles. Mark the tile so it becomes Scorched
  // (permanent obsidian) when the lava expires rather than reverting to Normal.
  for (const id of Object.keys(state.pieces)) {
    const p = state.pieces[id];
    if (!p) continue;
    const t = state.tiles[p.y * state.width + p.x];
    if (!t || t.kind !== TileKind.Lava || t.scorchOnExpire) continue;
    delete state.pieces[id];
    events.push({ type: "captured", pieceId: id, x: p.x, y: p.y, cause: "lava" });
    t.scorchOnExpire = true; // lava stays; becomes Scorched when it expires
    events.push({ type: "tilesChanged", tiles: [{ x: t.x, y: t.y }] });
  }

  // Expire transient Lava tiles. Tiles with scorchOnExpire become Scorched; others revert.
  const reverted: { x: number; y: number }[] = [];
  for (const t of state.tiles) {
    if (t.kind === TileKind.Lava && t.expiresPly !== undefined && state.ply >= t.expiresPly) {
      t.kind = t.scorchOnExpire ? TileKind.Scorched : TileKind.Normal;
      t.expiresPly = undefined;
      t.scorchOnExpire = undefined;
      reverted.push({ x: t.x, y: t.y });
    }
  }
  if (reverted.length) events.push({ type: "tilesChanged", tiles: reverted });

  // Deployed turrets scan + spray, and any time-limited special orbs expire.
  const turretKilled = tickTurrets(state, events);
  expireSpecialOrbs(state);
  if (turretKilled) {
    updateElimination(state, events);
    if (checkWin(state, events)) return; // a turret kill can end the match
  }

  events.push({ type: "turnChanged", player: next.id, round: state.round, deadline: state.turnDeadline });
}

/** Each turret sprays every non-Jump-Proof enemy inside its 5×5 footprint, then
 *  retires once its lifetime elapses. Returns true if anything was destroyed. */
function tickTurrets(state: GameState, events: GameEvent[]): boolean {
  // Retire expired turrets first.
  for (const id of Object.keys(state.turrets)) {
    if (state.round > state.turrets[id].expiresRound) delete state.turrets[id];
  }
  let killed = false;
  for (const tid of Object.keys(state.turrets)) {
    const tr = state.turrets[tid];
    for (const pid of Object.keys(state.pieces)) {
      const p = state.pieces[pid];
      if (!p) continue;
      if (areAllies(state, p.owner, tr.owner)) continue;          // never hits the owner / allies
      if (chebyshev(tr.x, tr.y, p.x, p.y) > TURRET_RANGE) continue;
      if (p.flags.jumpProof) continue;                             // Jump Proof = turret-immune
      const px = p.x, py = p.y;
      events.push({ type: "turretFired", turretId: tr.id, fromX: tr.x, fromY: tr.y, x: px, y: py });
      if (destroyPiece(state, p, "destroy", events)) killed = true; // Fusion lives may soak it
    }
  }
  return killed;
}

/** Remove time-limited special orbs (e.g. the Nuke orb) that weren't collected in time.
 *  The client reconciles `orbs` from state, so no explicit event is needed. */
function expireSpecialOrbs(state: GameState): void {
  for (const id of Object.keys(state.orbs)) {
    const o = state.orbs[id];
    if (o.expiresRound !== undefined && state.round >= o.expiresRound) delete state.orbs[id];
  }
}

function onRoundStart(state: GameState, events: GameEvent[]): void {
  if (state.round > 0 && state.round % ORB_SPAWN_EVERY_ROUNDS === 0) {
    spawnOrbs(state, events);
  }
  // Boss Mode: Buu's distinct phase. He only acts every BOSS_ACT_EVERY_ROUNDS rounds —
  // i.e. he waits for every player to take that many turns before unleashing his mayhem.
  if (state.boss && state.round % BOSS_ACT_EVERY_ROUNDS === 0) runBossTurn(state, events);
}
