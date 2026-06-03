// Area-of-effect tile selectors for Row / Column / Radial powers.
// Grow Quadradius (growLevel) thickens rows/columns and widens the radial.

import { inBounds } from "../board";
import type { GameState, Piece, Vec2 } from "../types";
import type { Orientation } from "./types";

/** Full row(s) through the piece; growLevel adds rows on each side. */
export function rowTiles(state: GameState, piece: Piece, grow: number): Vec2[] {
  const out: Vec2[] = [];
  for (let dy = -grow; dy <= grow; dy++) {
    const y = piece.y + dy;
    if (y < 0 || y >= state.height) continue;
    for (let x = 0; x < state.width; x++) out.push({ x, y });
  }
  return out;
}

/** Full column(s) through the piece; growLevel adds columns on each side. */
export function columnTiles(state: GameState, piece: Piece, grow: number): Vec2[] {
  const out: Vec2[] = [];
  for (let dx = -grow; dx <= grow; dx++) {
    const x = piece.x + dx;
    if (x < 0 || x >= state.width) continue;
    for (let y = 0; y < state.height; y++) out.push({ x, y });
  }
  return out;
}

/** Square ring around the piece (Chebyshev radius 1 + grow), including center. */
export function radialTiles(state: GameState, piece: Piece, grow: number): Vec2[] {
  const radius = 1 + grow;
  const out: Vec2[] = [];
  for (let dy = -radius; dy <= radius; dy++) {
    for (let dx = -radius; dx <= radius; dx++) {
      const x = piece.x + dx;
      const y = piece.y + dy;
      if (inBounds(state, x, y)) out.push({ x, y });
    }
  }
  return out;
}

export function rcrTiles(state: GameState, piece: Piece, orientation: Orientation, grow: number): Vec2[] {
  switch (orientation) {
    case "row":
      return rowTiles(state, piece, grow);
    case "column":
      return columnTiles(state, piece, grow);
    case "radial":
      return radialTiles(state, piece, grow);
  }
}
