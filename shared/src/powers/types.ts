// Pure power type definitions (no game-state dependency, to avoid import cycles).
//
// A power id is a string. The named ids below are the "bases"; Row/Column/Radial
// powers and Wall/Trench are split into separate collectible powers at runtime
// with generated ids like "acidic_blast_row" or "wall_column" (see registry.ts).

/** Named base power ids (used for code references). Full pool is generated. */
export const PowerId = {
  // Mobility & Repositioning
  DiagonalMove: "diagonal_move",
  ClimbTile: "climb_tile",
  DoubleTurn: "double_turn",
  Teleport: "teleport",
  ShadowStep: "shadow_step",
  Switcheroo: "switcheroo",
  Scramble: "scramble", // split -> _row/_column/_radial
  Vortex: "vortex",
  Lunge: "lunge",
  // Terrain & Elevation
  RaiseLowerTile: "raise_lower_tile",
  Wall: "wall", // split -> _row/_column
  Trench: "trench", // split -> _row/_column
  Moat: "moat",
  Spire: "spire",
  FaultLine: "fault_line", // split -> _row/_column
  TectonicShift: "tectonic_shift",
  CollapseZone: "collapse_zone",
  // Combat & Destruction
  SniperSight: "sniper_sight",
  Kamikaze: "kamikaze", // split
  AcidicBlast: "acidic_blast", // split
  ClusterBomb: "cluster_bomb",
  Lava: "lava", // split -> _row/_column/_radial
  Goblins: "goblins",
  // Defense, Utility & Network
  JumpProof: "jump_proof",
  EmpShock: "emp_shock", // split
  Refurb: "refurb", // split
  Spyware: "spyware", // split
  GrowQuadradius: "grow_quadradius",
  Multiply: "multiply",
  OrbicRehash: "orbic_rehash",
  Recruit: "recruit", // split
  // Power Economy & Synergies
  Learn: "learn", // split
  Pilfer: "pilfer", // split
  Beneficiary: "beneficiary",
  // New standard orbs (Phase 3)
  Turret: "turret",
  Immunity: "immunity",
  Nuke: "nuke",       // special orb only (not in the random roll pool)
  Gambit: "gambit",   // special orb only
  // Gambit ultra-rares (Phase 4) — obtained only via the Gambit choice menu
  KingCrimson: "king_crimson",
  Fusion: "fusion",
} as const;

export type PowerId = string;

export type Trigger = "permanent" | "consumable";
export type Rarity = "common" | "uncommon" | "rare";
export type AoeShape = "self" | "single" | "row" | "column" | "radial" | "area" | "global";

/** What the player must pick (if anything) to activate the power. */
export type TargetKind = "none" | "tile" | "rcr" | "piece";

export type Orientation = "row" | "column" | "radial";

/**
 * Flexible activation payload. Each power reads only the fields it needs:
 *  - tile powers: { x, y }              (Teleport, Raise/Lower, Multiply)
 *  - raise/lower & wall/trench: delta   (+1 raise/wall, -1 lower/trench)
 *  - R/C/Rad powers: orientation        (Acidic Blast, EMP Shock)
 *  - piece powers: pieceId              (reserved for post-MVP)
 */
export interface PowerTarget {
  x?: number;
  y?: number;
  delta?: 1 | -1;
  orientation?: Orientation;
  pieceId?: string;
  /** Gambit: the reward the player picked from the choice menu (a PowerId), e.g.
   *  "jump_proof", "king_crimson", "fusion". The sacrificed/fused piece is `pieceId`. */
  choice?: string;
}

/** Gambit reward menu — four permanent upgrades plus the two ultra-rares. */
export const GAMBIT_CHOICES = [
  "diagonal_move",
  "climb_tile",
  "jump_proof",
  "grow_quadradius",
  "king_crimson",
  "fusion",
] as const;

/** A single carried power on a piece's inventory. */
export interface PowerInstance {
  id: PowerId;
}

export interface PowerDef {
  id: PowerId;
  name: string;
  category: string;
  trigger: Trigger;
  rarity: Rarity;
  aoe: AoeShape;
  target: TargetKind;
  description: string;
  implemented: boolean;
  /** For rcr targets: which orientations the player may choose. */
  orientations?: Orientation[];
  /** Requires a +1/-1 choice (e.g. Raise/Lower). */
  signed?: boolean;
  /** A split power's fixed orientation (so the panel can preview its area). */
  bakedOrientation?: Orientation;
  /** False = never appears in the random orb roll (granted only by a special orb or
   *  the Gambit menu). Defaults to true. */
  spawnable?: boolean;
}
