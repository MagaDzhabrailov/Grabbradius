// Movement and capture legality (GDD §3).

import { inBounds, pieceAt, tileAt } from "../board";
import { TileKind } from "../types";
import type { GameState, Piece, Vec2 } from "../types";

const DIRS4: Vec2[] = [
  { x: 1, y: 0 },
  { x: -1, y: 0 },
  { x: 0, y: 1 },
  { x: 0, y: -1 },
];
const DIRS8: Vec2[] = [
  ...DIRS4,
  { x: 1, y: 1 },
  { x: 1, y: -1 },
  { x: -1, y: 1 },
  { x: -1, y: -1 },
];

export function isPieceUsable(piece: Piece): boolean {
  return piece.flags.disabledForTurns <= 0;
}

/** True when two players are allies — same owner, or (teams mode) the same team. */
export function areAllies(state: GameState, a: string, b: string): boolean {
  if (a === b) return true;
  const ta = state.players.find((p) => p.id === a)?.team ?? null;
  const tb = state.players.find((p) => p.id === b)?.team ?? null;
  return ta !== null && ta === tb;
}

/**
 * Legal destinations for a piece this turn: one tile orthogonally (or 8-way with
 * Diagonal Move). Up at most one elevation level, down any (Climb ignores this).
 * Holes are impassable; landing on an enemy captures it unless it's Jump Proof.
 */
export function legalMoves(state: GameState, piece: Piece): Vec2[] {
  if (piece.flags.disabledForTurns > 0) return [];
  const from = tileAt(state, piece.x, piece.y);
  const dirs = piece.flags.diagonal ? DIRS8 : DIRS4;
  const out: Vec2[] = [];
  for (const d of dirs) {
    const nx = piece.x + d.x;
    const ny = piece.y + d.y;
    if (!inBounds(state, nx, ny)) continue;
    const t = tileAt(state, nx, ny);
    if (t.kind === TileKind.Hole || t.kind === TileKind.Scorched) continue;
    if (t.kind === TileKind.Lava && t.scorchOnExpire) continue; // obsidian piece blocks movement
    if (!piece.flags.climb && t.elevation - from.elevation > 1) continue; // only blocks climbing UP
    const occ = pieceAt(state, nx, ny);
    if (occ) {
      if (areAllies(state, occ.owner, piece.owner)) continue; // can't land on an ally / teammate
      if (occ.flags.jumpProof) continue; // can't standard-capture
    }
    out.push({ x: nx, y: ny });
  }
  return out;
}

export function isLegalMove(state: GameState, piece: Piece, x: number, y: number): boolean {
  return legalMoves(state, piece).some((m) => m.x === x && m.y === y);
}
