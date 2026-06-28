// Profile cosmetics + progression catalog. Pure data + predicates over a
// profile's lifetime stats, shared by client (rendering the profile card) and
// server (validating colour picks). No DB, no I/O here — see server/src/profiles.ts.

import type { ProfileStats } from "./protocol";

export const ZERO_STATS: ProfileStats = {
  games: 0, wins: 0, losses: 0,
  piecesDestroyed: 0, piecesLost: 0,
  orbs: 0, powers: 0, playtimeMs: 0,
  currentStreak: 0, bestStreak: 0, recent: "",
};

// ---------------------------------------------------------------------------
// Piece colours. "free" swatches are always selectable; "rare" ones unlock from
// lifetime stats, giving the saved-stats a tangible payoff. Kept visually
// distinct so two players never read as the same colour on the board.
// ---------------------------------------------------------------------------
export type ColorRarity = "free" | "rare";
export interface ProfileColor {
  hex: string;
  name: string;
  rarity: ColorRarity;
  unlock?: string;                       // human-readable requirement (rare only)
  req?: (s: ProfileStats) => boolean;    // unlock predicate (rare only)
}

export const PROFILE_COLORS: ProfileColor[] = [
  { hex: "#E6194B", name: "Red", rarity: "free" },
  { hex: "#3CB44B", name: "Green", rarity: "free" },
  { hex: "#ffd23b", name: "Gold", rarity: "free" },
  { hex: "#4363D8", name: "Blue", rarity: "free" },
  { hex: "#F58231", name: "Orange", rarity: "free" },
  { hex: "#911EB4", name: "Violet", rarity: "free" },
  { hex: "#42D4F4", name: "Aqua", rarity: "free" },
  { hex: "#ff00d4", name: "Pink", rarity: "free" },
  { hex: "#BFEF45", name: "Lime", rarity: "free" },
  { hex: "#9A6324", name: "Brown", rarity: "free" },
  { hex: "#469990", name: "Teal", rarity: "free" },
  { hex: "#800000", name: "Burgundy", rarity: "free" },
  { hex: "#A9A9A9", name: "Gray", rarity: "free" },
  // --- rare (unlock from lifetime stats) ---
  { hex: "#FFFFFF", name: "Snow", rarity: "rare", unlock: "swisha 1000kr", req: (s) => s.wins >= 5 },
  { hex: "#000000", name: "Black", rarity: "rare", unlock: "Swisha 10.000kr", req: (s) => s.games >= 25 },
];

const COLOR_BY_HEX = new Map(PROFILE_COLORS.map((c) => [c.hex, c]));

/** Is `hex` a real catalog colour this player may equip given their stats?
 *  Unknown hexes are rejected (server uses this to gate updateProfile). */
export function isColorUnlocked(hex: string, stats: ProfileStats): boolean {
  const c = COLOR_BY_HEX.get(hex);
  if (!c) return false;
  if (c.rarity === "free" || !c.req) return true;
  return c.req(stats);
}

// ---------------------------------------------------------------------------
// Achievements. Derived purely from lifetime stats (no DB column needed): an
// achievement is "unlocked" iff its predicate holds. Add to this list to grow
// the profile card; ordering is the display order.
// ---------------------------------------------------------------------------
export interface Achievement {
  id: string;
  name: string;
  desc: string;
  icon: string;                       // emoji glyph
  req: (s: ProfileStats) => boolean;
}

const HOUR_MS = 3_600_000;

export const ACHIEVEMENTS: Achievement[] = [
  { id: "first_win", name: "First Blood", desc: "Win your first match.", icon: "🩸", req: (s) => s.wins >= 1 },
  { id: "veteran", name: "Veteran", desc: "Play 10 matches.", icon: "🎖", req: (s) => s.games >= 10 },
  { id: "centurion", name: "Centurion", desc: "Destroy 100 enemy pieces.", icon: "⚔", req: (s) => s.piecesDestroyed >= 100 },
  { id: "orb_magnate", name: "Orb Magnate", desc: "Collect 50 orbs.", icon: "🔮", req: (s) => s.orbs >= 50 },
  { id: "arcanist", name: "Arcanist", desc: "Activate 100 powers.", icon: "✨", req: (s) => s.powers >= 100 },
  { id: "on_a_roll", name: "On a Roll", desc: "Win 10 matches.", icon: "🔥", req: (s) => s.wins >= 10 },
  { id: "marathoner", name: "Marathoner", desc: "Play for an hour total.", icon: "⏱", req: (s) => s.playtimeMs >= HOUR_MS },
  { id: "centenary", name: "Centenary", desc: "Play 100 matches.", icon: "🏆", req: (s) => s.games >= 100 },
];

/** Ids of every achievement whose requirement the given stats satisfy. */
export function unlockedAchievements(stats: ProfileStats): string[] {
  return ACHIEVEMENTS.filter((a) => a.req(stats)).map((a) => a.id);
}

const ACH_BY_ID = new Map(ACHIEVEMENTS.map((a) => [a.id, a]));
export function achievementById(id: string | null): Achievement | undefined {
  return id ? ACH_BY_ID.get(id) : undefined;
}

// ---------------------------------------------------------------------------
// Level / rank progression. Derived purely from lifetime stats (no DB column).
// XP rewards every kind of play; the curve is quadratic so early levels come
// fast and later ones earn bragging rights.
// ---------------------------------------------------------------------------
export function profileXp(s: ProfileStats): number {
  return s.games * 10 + s.wins * 25 + s.piecesDestroyed + s.orbs * 3 + s.powers * 2;
}

/** Total XP required to have *reached* the start of a given level (level ≥ 1). */
function xpForLevelStart(level: number): number {
  const n = level - 1; // level 1 starts at 0 xp
  return 50 * n * (n + 1); // 0, 100, 300, 600, 1000, …
}

const RANKS: { min: number; name: string }[] = [
  { min: 1, name: "Recruit" },
  { min: 3, name: "Cadet" },
  { min: 6, name: "Soldier" },
  { min: 10, name: "Veteran" },
  { min: 15, name: "Elite" },
  { min: 21, name: "Master" },
  { min: 30, name: "Grandmaster" },
];

export interface Progression {
  level: number;
  rank: string;
  xp: number;          // lifetime xp
  intoLevel: number;   // xp earned since this level began
  span: number;        // xp from this level to the next
  progress: number;    // 0..1 toward the next level
}

export function getProgression(s: ProfileStats): Progression {
  const xp = profileXp(s);
  let level = 1;
  while (xpForLevelStart(level + 1) <= xp) level++;
  const start = xpForLevelStart(level);
  const span = xpForLevelStart(level + 1) - start;
  const intoLevel = xp - start;
  let rank = RANKS[0].name;
  for (const r of RANKS) if (level >= r.min) rank = r.name;
  return { level, rank, xp, intoLevel, span, progress: span > 0 ? intoLevel / span : 0 };
}
