// Turn advancement: pick the next alive player by seat, track rounds, expire
// per-turn effects, and trigger periodic orb spawns.

import { ORB_SPAWN_EVERY_ROUNDS, TURN_SECONDS } from "../constants";
import { piecesOf } from "../board";
import { TileKind } from "../types";
import type { GameState } from "../types";
import type { GameEvent } from "../protocol";
import { spawnOrbs } from "./orbs";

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
  }
  const next = state.players.find((p) => p.seat === nextSeat)!;
  state.currentPlayerId = next.id;
  state.movedThisTurn = false;
  state.ply++;
  state.turnDeadline = now + (state.turnSeconds || TURN_SECONDS) * 1000;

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

  events.push({ type: "turnChanged", player: next.id, round: state.round, deadline: state.turnDeadline });
}

function onRoundStart(state: GameState, events: GameEvent[]): void {
  if (state.round > 0 && state.round % ORB_SPAWN_EVERY_ROUNDS === 0) {
    spawnOrbs(state, events);
  }
}
