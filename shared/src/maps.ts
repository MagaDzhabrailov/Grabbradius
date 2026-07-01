// Selectable maps. A *map* is a single concept that declares which player counts
// it supports and resolves a concrete board (size + pieces + starting blocks) for
// a chosen count. The lobby lets the host pick a player count AND a map; the two
// are independent choices, so one map (e.g. "Standard") covers 2–6 players rather
// than appearing as five separate entries.
//
// Standard board sizes come from BOARD_SPECS; the starting formation is explicit,
// symmetric CORNER blocks per count (STANDARD_*_BLOCKS below). Variant / special /
// boss maps are listed explicitly. Future maps slot in as new GAME_MAPS entries —
// the UI (category tabs, count filtering, data-driven thumbnails) scales automatically.

import { BOARD_SPECS, MIN_PLAYERS, MAX_PLAYERS } from "./constants";

/** Inclusive per-seat starting block (0-indexed). y=0 is the far/top edge. */
export interface Block {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** A concrete board resolved for one specific player count. */
export interface MapBoard {
  width: number;
  height: number;
  piecesPerPlayer: number;
  /** Explicit per-seat starting blocks; when omitted the generic edge layout
   *  (LAYOUTS in board.ts) is used instead. */
  blocks?: Block[];
  /** Boss Mode: spawn the central AI hazard (Majin Buu) at the board centre. */
  boss?: boolean;
}

export type MapCategory = "standard" | "special" | "boss";

export interface GameMap {
  id: string;             // stable, wire-safe identifier
  name: string;           // shown on the card / summary
  blurb: string;          // one-line description for the card
  category: MapCategory;
  supportedCounts: number[]; // player counts this map can be played at
  comingSoon?: boolean;   // locked placeholder (renders a card, not startable)
  /** Resolve the board for a chosen player count. */
  board(count: number): MapBoard;
}

// ---------------------------------------------------------------------------
// Starting blocks — explicit, symmetric CORNER squads, one solid rectangle per
// seat. Each block's tile count equals that count's piecesPerPlayer, placed in a
// corner (or a balanced apex) with wide neutral lanes between every side so no two
// armies start adjacent. y=0 is one home edge, y=height-1 the opposite.
// ---------------------------------------------------------------------------

// 3 players — a balanced TRIANGLE on 12×10: an apex squad up top, two base squads
// in the bottom corners. Near-equilateral (base 8, both sides ~7.2). 4×4 = 16 each.
const STANDARD_3_BLOCKS: Block[] = [
  { x0: 4, y0: 6, x1: 7, y1: 9 },   // P1 apex (top-centre)
  { x0: 0, y0: 0, x1: 3, y1: 3 },   // P2 bottom-left
  { x0: 8, y0: 0, x1: 11, y1: 3 },  // P3 bottom-right
];

// 4 players — one squad in each of the four corners of 14×12, ringed in turn order.
// 4×3 = 12 each, with 6-wide / 6-tall neutral lanes between corners.
const STANDARD_4_BLOCKS: Block[] = [
  { x0: 0,  y0: 0,  x1: 3,  y1: 2 },  // P1 bottom-left
  { x0: 0,  y0: 9,  x1: 3,  y1: 11 }, // P2 top-left
  { x0: 10, y0: 9,  x1: 13, y1: 11 }, // P3 top-right
  { x0: 10, y0: 0,  x1: 13, y1: 2 },  // P4 bottom-right
];

// 5 players — the classic 16×16 spread: top-centre, left-/right-centre, bottom-left,
// bottom-right. Five spaced 4×3 / 3×4 blocks of 12.
const STANDARD_5_BLOCKS: Block[] = [
  { x0: 6, y0: 0, x1: 9, y1: 2 },     // P1 top center
  { x0: 0, y0: 6, x1: 2, y1: 9 },     // P2 left center
  { x0: 13, y0: 6, x1: 15, y1: 9 },   // P3 right center
  { x0: 1, y0: 13, x1: 4, y1: 15 },   // P4 bottom left
  { x0: 11, y0: 13, x1: 14, y1: 15 }, // P5 bottom right
];

// 6 players — four corners plus the two long-edge mid-points (two rows of three)
// on 16×14, ringed in turn order. 4×3 = 12 each.
const STANDARD_6_BLOCKS: Block[] = [
  { x0: 0,  y0: 0,  x1: 3,  y1: 2 },   // P1 bottom-left
  { x0: 6,  y0: 0,  x1: 9,  y1: 2 },   // P2 bottom-centre
  { x0: 12, y0: 0,  x1: 15, y1: 2 },   // P3 bottom-right
  { x0: 12, y0: 11, x1: 15, y1: 13 },  // P4 top-right
  { x0: 6,  y0: 11, x1: 9,  y1: 13 },  // P5 top-centre
  { x0: 0,  y0: 11, x1: 3,  y1: 13 },  // P6 top-left
];

/** Standard map's explicit corner layouts by player count. 2P has no entry — it
 *  uses the classic generic two-row edge layout (LAYOUTS in board.ts). */
const STANDARD_BLOCKS: Record<number, Block[]> = {
  3: STANDARD_3_BLOCKS,
  4: STANDARD_4_BLOCKS,
  5: STANDARD_5_BLOCKS,
  6: STANDARD_6_BLOCKS,
};

// Compact Arena (tight 10×10, 6 pieces each). 4 players = four corners (3×2);
// 5 players = the classic five-corner spread (3×2 / 2×3).
const COMPACT_3_BLOCKS: Block[] = [
  { x0: 0, y0: 8, x1: 2, y1: 9 }, // P1 top-left
  { x0: 7, y0: 8, x1: 9, y1: 9 }, // P2 top-right
  { x0: 3, y0: 0, x1: 5, y1: 1 }, // P3 bottom-center
];
const COMPACT_4_BLOCKS: Block[] = [
  { x0: 0, y0: 0, x1: 2, y1: 1 }, // P1 bottom-left
  { x0: 0, y0: 8, x1: 2, y1: 9 }, // P2 top-left
  { x0: 7, y0: 8, x1: 9, y1: 9 }, // P3 top-right
  { x0: 7, y0: 0, x1: 9, y1: 1 }, // P4 bottom-right
];
const COMPACT_5_BLOCKS: Block[] = [
  { x0: 3, y0: 0, x1: 5, y1: 1 }, // P1 top center
  { x0: 0, y0: 4, x1: 1, y1: 6 }, // P2 left center
  { x0: 8, y0: 4, x1: 9, y1: 6 }, // P3 right center
  { x0: 1, y0: 8, x1: 3, y1: 9 }, // P4 bottom-left
  { x0: 6, y0: 8, x1: 8, y1: 9 }, // P5 bottom-right
];

const STANDARD: GameMap = {
  id: "standard",
  name: "Standard",
  blurb: "The classic board — balanced corner squads, scales to your group.",
  category: "standard",
  supportedCounts: [2, 3, 4, 5, 6],
  board(count) {
    const s = BOARD_SPECS[count] ?? BOARD_SPECS[MIN_PLAYERS];
    return {
      width: s.width,
      height: s.height,
      piecesPerPlayer: s.piecesPerPlayer,
      blocks: STANDARD_BLOCKS[count], // undefined for 2P → generic two-row edges
    };
  },
};

const COMPACT: GameMap = {
  id: "compact",
  name: "Compact Arena",
  blurb: "A tight 10×10 skirmish — corner squads, fewer pieces.",
  category: "special",
  supportedCounts: [3, 4, 5],
  board(count) {
    return {
      width: 10,
      height: 10,
      piecesPerPlayer: 6,
      blocks: count === 3 ? COMPACT_3_BLOCKS : count === 4 ? COMPACT_4_BLOCKS : COMPACT_5_BLOCKS,
    };
  },
};

// Boss Mode FFA. Standard corner squads (which leave the centre empty) plus Majin
// Buu occupying a 3×3 at the board centre. Ram him with a piece or hit him with an
// offensive ability; survive his per-round tile-warp / lava mayhem; the killing blow
// wins. See createGame (spawns the boss) and rules/boss.ts (AI + damage).
const BOSS_CORE: GameMap = {
  id: "boss-core",
  name: "The Core",
  blurb: "Majin Buu looms at the center, warping the board. Outlast your rivals — or land the killing blow.",
  category: "boss",
  supportedCounts: [2, 3, 4, 5, 6],
  board(count) {
    const base = STANDARD.board(count);
    // 2P's standard board is only 10×8 with two full-width home rows top/bottom,
    // leaving Buu just 4 middle rows to roam — cramped next to the 3-6P boards
    // (which spawn him inside wide, empty corner-block interiors). Give 2P more
    // vertical room so his chase/mayhem has space to breathe.
    const board = count === 2 ? { ...base, height: 12 } : base;
    return { ...board, boss: true };
  },
};

/** All selectable maps, grouped by category for display. */
export const GAME_MAPS: GameMap[] = [STANDARD, COMPACT, BOSS_CORE];

export const MAP_BY_ID: Record<string, GameMap> = Object.fromEntries(GAME_MAPS.map((m) => [m.id, m]));

export const DEFAULT_MAP_ID = STANDARD.id;

/** Maps playable at a given player count (excludes those that don't support it). */
export function mapsForCount(count: number): GameMap[] {
  return GAME_MAPS.filter((m) => m.supportedCounts.includes(count));
}

/** Whether a map can actually start a match (exists + not a placeholder). */
export function isStartableMap(map: GameMap | undefined): map is GameMap {
  return !!map && !map.comingSoon;
}

/**
 * Resolve a concrete board for play. Prefers a valid, startable map that supports
 * the count; otherwise falls back to the Standard board for that count (this keeps
 * the no-mapId path — e.g. tests — on the classic boards).
 */
export function resolveBoard(mapId: string | undefined, count: number): MapBoard {
  const m = mapId ? MAP_BY_ID[mapId] : undefined;
  if (isStartableMap(m) && m.supportedCounts.includes(count)) return m.board(count);
  return STANDARD.board(count);
}

/**
 * Sanitize a host's (mapId, count) selection to a valid, startable pair. Used by
 * the server when a room is created. Falls back to Standard and clamps the count
 * into the chosen map's supported set.
 */
export function sanitizeSelection(mapId: string | undefined, count: number): { mapId: string; count: number } {
  const map = isStartableMap(mapId ? MAP_BY_ID[mapId] : undefined) ? MAP_BY_ID[mapId!] : STANDARD;
  const c = Math.floor(Number(count) || MIN_PLAYERS);
  const finalCount = map.supportedCounts.includes(c)
    ? c
    : map.supportedCounts.includes(MIN_PLAYERS)
      ? MIN_PLAYERS
      : map.supportedCounts[0];
  return { mapId: map.id, count: finalCount };
}

/** Player counts offered in the lobby (the union the UI iterates over). */
export const PLAYER_COUNTS: number[] = Array.from({ length: MAX_PLAYERS - MIN_PLAYERS + 1 }, (_, i) => MIN_PLAYERS + i);
