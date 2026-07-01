// Board construction, coordinate helpers, and starting-piece placement.

import { TileKind, defaultFlags } from "./types";
import type { BossState, GameState, Piece, Tile, Vec2 } from "./types";
import type { MapBoard } from "./maps";
import type { GameEvent } from "./protocol";
import { BOSS_FOOTPRINT } from "./constants";

/** Cause tags carried on a `captured` event. */
export type CaptureCause = "capture" | "destroy" | "acid" | "resign" | "lava" | "bomb";

/**
 * Remove a piece as a casualty — UNLESS it has Dragonball Fusion extra lives, in which
 * case it spends one and survives. Returns true if the piece was actually destroyed.
 * This is the single chokepoint for piece death so lives protect against every source
 * (capture, power kills, lava, turret spray). Resign bypasses lives (you're leaving).
 */
export function destroyPiece(state: GameState, p: Piece, cause: CaptureCause, events: GameEvent[]): boolean {
  if (cause !== "resign" && p.flags.lives > 0) {
    p.flags.lives--;
    events.push({ type: "tilesChanged", tiles: [{ x: p.x, y: p.y }] }); // poke a cue re-render
    return false;
  }
  delete state.pieces[p.id];
  events.push({ type: "captured", pieceId: p.id, x: p.x, y: p.y, cause });
  return true;
}

export function idx(width: number, x: number, y: number): number {
  return y * width + x;
}

export function inBounds(state: GameState, x: number, y: number): boolean {
  return x >= 0 && y >= 0 && x < state.width && y < state.height;
}

export function tileAt(state: GameState, x: number, y: number): Tile {
  return state.tiles[idx(state.width, x, y)];
}

// --- Boss Mode footprint helpers -------------------------------------------
/** Footprint origin (min-corner tile) for Buu's spawn on a board of this size,
 *  clamped so the whole BOSS_FOOTPRINT×BOSS_FOOTPRINT block stays in bounds. */
export function bossCenter(width: number, height: number): Vec2 {
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
  return {
    x: clamp(Math.floor((width - BOSS_FOOTPRINT) / 2), 0, width - BOSS_FOOTPRINT),
    y: clamp(Math.floor((height - BOSS_FOOTPRINT) / 2), 0, height - BOSS_FOOTPRINT),
  };
}

/** The BOSS_FOOTPRINT² tiles Buu occupies. */
export function bossTiles(boss: BossState): Vec2[] {
  const out: Vec2[] = [];
  for (let dy = 0; dy < BOSS_FOOTPRINT; dy++) {
    for (let dx = 0; dx < BOSS_FOOTPRINT; dx++) out.push({ x: boss.cx + dx, y: boss.cy + dy });
  }
  return out;
}

/** True if (x,y) is inside Buu's footprint. Boss tiles are reserved: nothing may
 *  occupy them (orbs/pieces are kept off), and moving onto one is a ram, not a step. */
export function isBossTile(state: GameState, x: number, y: number): boolean {
  const b = state.boss;
  if (!b) return false;
  return x >= b.cx && x < b.cx + BOSS_FOOTPRINT && y >= b.cy && y < b.cy + BOSS_FOOTPRINT;
}

/** World-space (tile-space, possibly fractional) centre of Buu's footprint —
 *  BOSS_FOOTPRINT is even, so the true centre sits between tiles. */
export function bossFootprintCenter(boss: BossState): Vec2 {
  const off = (BOSS_FOOTPRINT - 1) / 2;
  return { x: boss.cx + off, y: boss.cy + off };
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

export type Edge = "bottom" | "top" | "left" | "right";
export interface Region {
  edge: Edge;
  from: number; // fraction [0,1] along the edge axis
  to: number;
}

// Each player gets a home region on a board edge. For 5–6 players the long
// edges are split in half so per-player spacing stays comparable to 2P.
// Exported so the lobby map-thumbnail can preview generic-layout home zones.
export const LAYOUTS: Record<number, Region[]> = {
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

/**
 * Places starting pieces for each player (seat order). Uses the board's explicit
 * block layout when it has one, otherwise the generic edge regions sized by the
 * board's piecesPerPlayer. Mutates `state.pieces` and `state.nextPieceId`.
 */
export function placeStartingPieces(state: GameState, playerIds: string[], board: MapBoard): void {
  if (board.blocks) {
    playerIds.forEach((playerId, seat) => {
      const b = board.blocks![seat];
      if (!b) return; // fewer seats than blocks: leave the unused home regions empty
      for (let y = b.y0; y <= b.y1; y++) {
        for (let x = b.x0; x <= b.x1; x++) {
          const id = "p" + state.nextPieceId++;
          state.pieces[id] = { id, owner: playerId, x, y, powers: [], flags: defaultFlags() };
        }
      }
    });
    return;
  }

  placeGenericRegions(state, playerIds, board);
}

/**
 * Teams placement: each team fields `piecesPerTeam` pieces on the rows nearest its
 * home edge (team 0 = bottom, team 1 = top), split into contiguous near-even chunks
 * per member. Because the team total is fixed, uneven sides (e.g. 3v2) still field
 * equal forces — they're just shared among more players.
 */
export function placeTeamStartingPieces(
  state: GameState,
  members: { id: string; team: number }[],
  piecesPerTeam: number,
): void {
  const { width: W, height: H } = state;
  const byTeam = new Map<number, string[]>();
  for (const m of members) (byTeam.get(m.team) ?? byTeam.set(m.team, []).get(m.team)!).push(m.id);

  for (const [team, ids] of byTeam) {
    // Home tiles, nearest the team's edge first, row by row.
    const tiles: Vec2[] = [];
    for (let d = 0; d < H && tiles.length < piecesPerTeam; d++) {
      const y = team === 0 ? H - 1 - d : d; // team 0 bottom edge, team 1 top edge
      for (let x = 0; x < W && tiles.length < piecesPerTeam; x++) tiles.push({ x, y });
    }
    // Round-robin the tiles across members (near-even, e.g. 20 / 3 → 7,7,6) so
    // every teammate gets pieces on BOTH home rows — nobody is boxed in behind a
    // teammate, and each has front-line pieces with room to advance.
    const n = ids.length || 1;
    tiles.forEach((c, i) => {
      const pid = "p" + state.nextPieceId++;
      state.pieces[pid] = { id: pid, owner: ids[i % n], x: c.x, y: c.y, powers: [], flags: defaultFlags() };
    });
  }
}

/** Generic edge-region placement (FFA), sized by the board's piecesPerPlayer. */
function placeGenericRegions(state: GameState, playerIds: string[], board: MapBoard): void {
  const layout = LAYOUTS[playerIds.length];
  const claimed = new Set<string>();

  playerIds.forEach((playerId, seat) => {
    const candidates = regionCandidates(state.width, state.height, layout[seat]);
    let placed = 0;
    for (const c of candidates) {
      if (placed >= board.piecesPerPlayer) break;
      const key = c.x + "," + c.y;
      if (claimed.has(key)) continue;
      claimed.add(key);
      const id = "p" + state.nextPieceId++;
      state.pieces[id] = { id, owner: playerId, x: c.x, y: c.y, powers: [], flags: defaultFlags() };
      placed++;
    }
  });
}
