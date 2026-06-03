// Pure power type definitions (no game-state dependency, to avoid import cycles).
//
// A power id is a string. The named ids below are the "bases"; Row/Column/Radial
// powers and Wall/Trench are split into separate collectible powers at runtime
// with generated ids like "destroy_row" or "wall_column" (see registry.ts).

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
  Destroy: "destroy", // split -> _row/_column/_radial
  Kamikaze: "kamikaze", // split
  AcidicBlast: "acidic_blast", // split
  ClusterBomb: "cluster_bomb",
  Lava: "lava", // split -> _row/_column
  // Defense, Utility & Network
  JumpProof: "jump_proof",
  Invisible: "invisible",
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
 *  - R/C/Rad powers: orientation        (Destroy, Acidic Blast, EMP Shock)
 *  - piece powers: pieceId              (reserved for post-MVP)
 */
export interface PowerTarget {
  x?: number;
  y?: number;
  delta?: 1 | -1;
  orientation?: Orientation;
  pieceId?: string;
}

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
}
