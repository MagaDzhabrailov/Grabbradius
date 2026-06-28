// Client-side movement preview. Mirrors the server rule, but intentionally still
// offers enemy-occupied tiles as capture *attempts* — the client can't see Jump
// Proof (hidden info), so the server makes the final call.

import type { ClientGameState, ClientPiece, Vec2 } from "@quadradius/shared";
import { TileKind } from "@quadradius/shared";

const DIRS4: Vec2[] = [
  { x: 1, y: 0 },
  { x: -1, y: 0 },
  { x: 0, y: 1 },
  { x: 0, y: -1 },
];
const DIRS8: Vec2[] = [...DIRS4, { x: 1, y: 1 }, { x: 1, y: -1 }, { x: -1, y: 1 }, { x: -1, y: -1 }];

export function clientLegalMoves(state: ClientGameState, piece: ClientPiece): Vec2[] {
  if (!piece.flags || piece.disabled) return [];
  const occ = new Map<string, ClientPiece>();
  for (const p of state.pieces) occ.set(p.x + "," + p.y, p);
  const teamOf = (owner: string) => state.players.find((p) => p.id === owner)?.team ?? null;
  const myTeam = teamOf(piece.owner);
  const from = state.tiles[piece.y * state.width + piece.x];
  const dirs = piece.flags.diagonal ? DIRS8 : DIRS4;
  const out: Vec2[] = [];
  for (const d of dirs) {
    const nx = piece.x + d.x;
    const ny = piece.y + d.y;
    if (nx < 0 || ny < 0 || nx >= state.width || ny >= state.height) continue;
    const t = state.tiles[ny * state.width + nx];
    if (t.kind === TileKind.Hole) continue;
    if (!piece.flags.climb && t.elevation - from.elevation > 1) continue;
    const o = occ.get(nx + "," + ny);
    if (o && o.owner === piece.owner) continue; // can't land on your own piece
    if (o && myTeam !== null && teamOf(o.owner) === myTeam) continue; // can't land on a teammate
    out.push({ x: nx, y: ny });
  }
  return out;
}
