// Central, tunable game constants. Several GDD values were inconsistent; the
// chosen defaults are documented inline so they're easy to change later.

/** Elevation range. GDD: "roughly from -2 to +2". */
export const ELEV_MIN = -2;
export const ELEV_MAX = 2;

/** Server-authoritative seconds per turn (GDD §5, "default 45s"). */
export const TURN_SECONDS = 45;
/** Host-configurable turn-length bounds (lobby control). */
export const TURN_SECONDS_MIN = 5;
export const TURN_SECONDS_MAX = 60;
/** Clamp an arbitrary turn-length choice into the allowed range, falling back to the default. */
export function clampTurnSeconds(v: unknown): number {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n)) return TURN_SECONDS;
  return Math.max(TURN_SECONDS_MIN, Math.min(TURN_SECONDS_MAX, n));
}

/**
 * Orb spawn cadence in rounds. GDD is inconsistent: §3/§4 say ~3 rounds, §10
 * says ~7. We default to 3 (matches the "game opens up after ~3 rounds" pacing).
 */
export const ORB_SPAWN_EVERY_ROUNDS = 3;
/** Orbs per spawn ≈ tiles / divisor, floored to a minimum. */
export const ORB_SPAWN_DIVISOR = 40;
export const ORB_MIN_PER_SPAWN = 2;

/** Grow Quadradius is a one-time permanent buff (growLevel 0 → 1). */
export const MAX_GROW = 1;

/** How many turns a Lava tile stays lethal before reverting to normal. */
export const LAVA_TURNS = 3;

export const MIN_PLAYERS = 2;
export const MAX_PLAYERS = 6;

/**
 * Board size + pieces-per-player by player count (GDD §10 table).
 * §10 text says "2–5" but the table goes to 6, so we support 2–6 (superset).
 */
export interface BoardSpec {
  width: number;
  height: number;
  piecesPerPlayer: number;
}
// Per-player piece counts are chosen so each side forms a clean, equal rectangular
// CORNER block (see STANDARD_*_BLOCKS in maps.ts): 2P = two full rows (20), 3P = a
// 4×4 wedge (16), 4/5/6P = a 4×3 corner squad (12). Densities land ~30–40%.
export const BOARD_SPECS: Record<number, BoardSpec> = {
  2: { width: 10, height: 8, piecesPerPlayer: 20 },
  3: { width: 12, height: 10, piecesPerPlayer: 16 },
  4: { width: 14, height: 12, piecesPerPlayer: 12 },
  5: { width: 16, height: 16, piecesPerPlayer: 12 },
  6: { width: 16, height: 14, piecesPerPlayer: 12 },
};

/** Team mode: two squads share a board. Each member keeps a distinct per-player
 *  colour (used for the under-glow / ID ring) while their pieces wear the team
 *  colour. See TEAMS_BOARD for the fixed arena. */
export const TEAM_COUNT = 2;
export const TEAM_COLORS = [
  "#ff4d54", // Crimson
  "#3b8cff", // Azure
];
export const TEAM_NAMES = ["Crimson", "Azure"];
/** Fixed teams arena: a simple 10×10 board with 20 pieces per team (split among
 *  members), so uneven sides (e.g. 3v2) still field equal forces. */
export const TEAMS_BOARD = { width: 10, height: 10, piecesPerTeam: 20 };

/** Distinct, saturated neon colors per player (GDD §7 "per-player color"). */
export const PLAYER_COLORS = [
  "#ff3b6b", // magenta-red
  "#36c5ff", // cobalt
  "#3bff9d", // emerald
  "#ffd23b", // gold
  "#b06bff", // violet
  "#ff8f3b", // orange
];

/** Spawn-weight by rarity for the orb generator (GDD §12.1). */
export const RARITY_WEIGHTS: Record<"common" | "uncommon" | "rare", number> = {
  common: 60,
  uncommon: 30,
  rare: 10,
};

/** Max log entries retained in game state. */
export const LOG_LIMIT = 120;
