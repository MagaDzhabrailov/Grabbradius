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

// --- New ability tunables (Phase 3/4) --------------------------------------
/** Turret orb: rounds the turret stays deployed, and its scan radius (Chebyshev). */
export const TURRET_ROUNDS = 10;
export const TURRET_RANGE = 2; // 2 → a 5×5 footprint centred on the turret
/** Immunity (Counter-UAV): protects for this many of the owner's turns (≈2 rounds),
 *  or until it intercepts one offensive ability (whichever comes first). */
export const IMMUNITY_TURNS = 2;
/** Nuke orb: ultra-rare, time-limited, board-wiping instant win. */
export const NUKE_ORB_CHANCE = 1 / 100;
export const NUKE_ORB_ROUNDS = 3; // disappears if uncollected within this many rounds
/** Gambit orb: rare sacrifice-for-reward orb (rolled before the common nuke check).
 *  TEMPORARILY DISABLED (set to 0) while the Gambit flow is reworked — restore to 1/20
 *  to re-enable gambit-orb spawns. */
export const GAMBIT_ORB_CHANCE = 0;
/** King Crimson (Time Skip): plies between triggers (a permanent counter-defence). */
export const KING_CRIMSON_COOLDOWN_PLIES = 10;
/** Dragonball Fusion: extra lives granted to the fused champion. */
export const FUSION_LIVES = 2;

export const MIN_PLAYERS = 2;
export const MAX_PLAYERS = 6;

// --- Boss Mode (Majin Buu) --------------------------------------------------
/** Buu's name (shown on the health bar) and stats. */
export const BOSS_NAME = "Majin Buu";
/** Hit points. Each ram (a piece sacrificed onto the footprint) or offensive
 *  ability landed on Buu's tiles deals 1; the killing blow wins the match. */
export const BOSS_MAX_HP = 25;
/** Mayhem actions Buu takes each time he acts (tile-warp / lava drop / ki blast). */
export const BOSS_MOVES_PER_ROUND = 2;
/** Buu only acts once every N rounds — i.e. he waits for every player to take
 *  N turns before unleashing his mayhem + chase step. Paces the fight so players
 *  get breathing room between his actions instead of eating one every round. */
export const BOSS_ACT_EVERY_ROUNDS = 2;
/** Side length of Buu's square footprint (2 → a 2×2 block). */
export const BOSS_FOOTPRINT = 2;
/** After its tile mayhem, Buu takes one step (footprint-width) toward its current
 *  chase target. Rounds a target is stalked before Buu picks a new one at random
 *  (a backstop — see BOSS_RETARGET_CHANCE for the more frequent reroll). */
export const BOSS_CHASE_ROUNDS_MIN = 3;
export const BOSS_CHASE_ROUNDS_MAX = 6;
/** Chance, after each of Buu's turns, that he immediately re-rolls his chase target
 *  at random (on top of the fixed chaseRounds countdown) — keeps the whole team on
 *  edge instead of letting one player tank the whole chase. Kept modest: a fresh
 *  target (see pickChaseTarget's exclude-current rule in boss.ts) needs several acts
 *  to actually close the distance, so retargeting too eagerly meant Buu bounced off
 *  toward a new player and back before ever reaching them — all bark, no bite, on
 *  whoever he'd just turned away from. */
export const BOSS_RETARGET_CHANCE = 0.2;
/** Of Buu's mayhem actions, the odds he drops permanent lava vs. warps terrain vs.
 *  unleashes the Ki Blast Barrage ultimate. Lava is deliberately rare — it's a
 *  permanent hazard and stacks up fast otherwise. The remainder warps terrain. */
export const BOSS_LAVA_CHANCE = 0.18;
export const BOSS_KIBLAST_CHANCE = 0.15;
/** EMP Shock catching Buu's footprint disables him for this many of his own acts
 *  (mirrors a piece's disabledForTurns treatment) — no mayhem, no chase step. */
export const BOSS_EMP_STUN_ACTS = 2;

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
  "#000000", // BLACKS
  "#ffffff", // Whites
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
  common: 50,
  uncommon: 30,
  rare: 20,
};

/**
 * Per-power spawn-weight multipliers applied ON TOP of RARITY_WEIGHTS when an orb
 * rolls its power (see registry.rollPower). Any collectible id not listed here uses
 * the implicit default of 1.0.
 *
 * Tuned after the first alpha playtest:
 *  - Trench & Fault Line each split into multiple row/column collectible ids, so
 *    their odds stacked and they were landing roughly half the time. Knocked down
 *    hard (≈0.18×) so they're an occasional terrain tool, not the default roll.
 *  - Jump Proof is a single common id. It was first boosted ≈4× so it would show up,
 *    but that over-corrected and it became too common in playtests; dialled back to
 *    ≈1.5× so it's a slightly-favoured common, not the default roll.
 * These only reshape the *feel* of the pool — each power keeps its rarity tier.
 */
export const POWER_SPAWN_WEIGHTS: Record<string, number> = {
  trench_row: 0.25,
  trench_column: 0.25,
  fault_line_row: 0.25,
  fault_line_column: 0.25,
  jump_proof: 1.1,
};

// --- Goblins orb -------------------------------------------------------------
/** Goblins let loose per activation; each takes one random step every round. */
export const GOBLIN_COUNT = 3;

// --- Lunge orb -----------------------------------------------------------------
/** Exact straight-line distance a Lunge catapults the caster (jumps over anything
 *  in between — walls, pieces, elevation — landing only cares about the destination). */
export const LUNGE_DISTANCE = 3;

/** Max log entries retained in game state. */
export const LOG_LIMIT = 120;
