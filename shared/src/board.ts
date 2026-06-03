// Board construction, coordinate helpers, and starting-piece placement.

import { BOARD_SPECS } from "./constants";
import { TileKind, defaultFlags } from "./types";
import type { GameState, Piece, Tile, Vec2 } from "./types";

export function idx(width: number, x: number, y: number): number {
  return y * width + x;
}

export function inBounds(state: GameState, x: number, y: number): boolean {
  return x >= 0 && y >= 0 && x < state.width && y < state.height;
}

export function tileAt(state: GameState, x: number, y: number): Tile {
  return state.tiles[idx(state.width, x, y)];
}

export function pieceAt(state: GameState, x: number, y: number): Piece | undefined {
  for (const id in state.pieces) {
    const p = state.pieces[id];
    if (p.x === x && p.y === y) return p;
  }
  return undefined;
}

export function orbAt(state: GameState, x: number, y: number) {
  for (const id in state.orbs) {
    const o = state.orbs[id];
    if (o.x === x && o.y === y) return o;
  }
  return undefined;
}

export function piecesOf(state: GameState, playerId: string): Piece[] {
  const out: Piece[] = [];
  for (const id in state.pieces) {
    if (state.pieces[id].owner === playerId) out.push(state.pieces[id]);
  }
  return out;
}

export function countPieces(state: GameState, playerId: string): number {
  let n = 0;
  for (const id in state.pieces) if (state.pieces[id].owner === playerId) n++;
  return n;
}

export function createTiles(width: number, height: number): Tile[] {
  const tiles: Tile[] = new Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      tiles[idx(width, x, y)] = { x, y, elevation: 0, kind: TileKind.Normal };
    }
  }
  return tiles;
}

type Edge = "bottom" | "top" | "left" | "right";
interface Region {
  edge: Edge;
  from: number; // fraction [0,1] along the edge axis
  to: number;
}

// Each player gets a home region on a board edge. For 5–6 players the long
// edges are split in half so per-player spacing stays comparable to 2P.
const LAYOUTS: Record<number, Region[]> = {
  2: [region("bottom"), region("top")],
  3: [region("bottom"), region("top"), region("left")],
  4: [region("bottom"), region("top"), region("left"), region("right")],
  5: [half("bottom", 0), half("bottom", 1), region("top"), region("left"), region("right")],
  6: [half("bottom", 0), half("bottom", 1), half("top", 0), half("top", 1), region("left"), region("right")],
};

function region(edge: Edge): Region {
  return { edge, from: 0, to: 1 };
}
function half(edge: Edge, which: 0 | 1): Region {
  return which === 0 ? { edge, from: 0, to: 0.5 } : { edge, from: 0.5, to: 1 };
}

/** Integer indices in [start, end) ordered from the center outward. */
function centerOut(start: number, end: number): number[] {
  const xs: number[] = [];
  for (let i = start; i < end; i++) xs.push(i);
  const mid = (start + end - 1) / 2;
  xs.sort((a, b) => Math.abs(a - mid) - Math.abs(b - mid));
  return xs;
}

/** Ordered candidate tiles for a region: nearest the home edge first, centered. */
function regionCandidates(width: number, height: number, r: Region): Vec2[] {
  const out: Vec2[] = [];
  if (r.edge === "bottom" || r.edge === "top") {
    const xs = centerOut(Math.floor(r.from * width), Math.ceil(r.to * width));
    for (let d = 0; d < height; d++) {
      const y = r.edge === "bottom" ? d : height - 1 - d;
      for (const x of xs) out.push({ x, y });
    }
  } else {
    const ys = centerOut(Math.floor(r.from * height), Math.ceil(r.to * height));
    for (let d = 0; d < width; d++) {
      const x = r.edge === "left" ? d : width - 1 - d;
      for (const y of ys) out.push({ x, y });
    }
  }
  return out;
}

// Explicit per-player blocks (inclusive x0..x1, y0..y1), 0-indexed. Used where a
// generic edge layout would crowd players together. y=0 is the far/top edge.
interface Block {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}
const BLOCK_LAYOUTS: Record<number, Block[]> = {
  // 5 players on a 16x16 board (user-specified): top-center, left-center,
  // right-center, bottom-left, bottom-right — compact 4x3 / 3x4 blocks of 12.
  5: [
    { x0: 6, y0: 0, x1: 9, y1: 2 }, // P1 top center   (Rows 1-3, Cols 7-10)
    { x0: 0, y0: 6, x1: 2, y1: 9 }, // P2 left center  (Rows 7-10, Cols 1-3)
    { x0: 13, y0: 6, x1: 15, y1: 9 }, // P3 right center (Rows 7-10, Cols 14-16)
    { x0: 1, y0: 13, x1: 4, y1: 15 }, // P4 bottom left  (Rows 14-16, Cols 2-5)
    { x0: 11, y0: 13, x1: 14, y1: 15 }, // P5 bottom right (Rows 14-16, Cols 12-15)
  ],
};

/**
 * Places starting pieces for each player (seat order). Uses an explicit block
 * layout when defined for the player count, otherwise the generic edge regions.
 * Mutates `state.pieces` and `state.nextPieceId`.
 */
export function placeStartingPieces(state: GameState, playerIds: string[]): void {
  const blocks = BLOCK_LAYOUTS[playerIds.length];
  if (blocks) {
    playerIds.forEach((playerId, seat) => {
      const b = blocks[seat];
      for (let y = b.y0; y <= b.y1; y++) {
        for (let x = b.x0; x <= b.x1; x++) {
          const id = "p" + state.nextPieceId++;
          state.pieces[id] = { id, owner: playerId, x, y, powers: [], flags: defaultFlags() };
        }
      }
    });
    return;
  }

  const spec = BOARD_SPECS[playerIds.length];
  const layout = LAYOUTS[playerIds.length];
  const claimed = new Set<string>();

  playerIds.forEach((playerId, seat) => {
    const candidates = regionCandidates(state.width, state.height, layout[seat]);
    let placed = 0;
    for (const c of candidates) {
      if (placed >= spec.piecesPerPlayer) break;
      const key = c.x + "," + c.y;
      if (claimed.has(key)) continue;
      claimed.add(key);
      const id = "p" + state.nextPieceId++;
      state.pieces[id] = { id, owner: playerId, x: c.x, y: c.y, powers: [], flags: defaultFlags() };
      placed++;
    }
  });
}
