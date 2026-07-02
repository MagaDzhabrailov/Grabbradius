// The full power pool (GDD §12). Definitions for all 33; resolvers for the 10
// MVP powers. Permanent powers are applied on pickup (applyPickup); consumables
// run through POWER_RESOLVERS on activation.

import {
  BOSS_EMP_STUN_ACTS, ELEV_MAX, ELEV_MIN, FUSION_LIVES, GOBLIN_COUNT, IMMUNITY_TURNS, KING_CRIMSON_COOLDOWN_PLIES,
  LAVA_TURNS, LUNGE_DISTANCE, MAX_GROW, POWER_SPAWN_WEIGHTS, RARITY_WEIGHTS, TURRET_ROUNDS,
} from "../constants";
import { destroyPiece, inBounds, isBossTile, orbAt, pieceAt, tileAt } from "../board";
import { TileKind, defaultFlags } from "../types";
import type { GameState, Piece } from "../types";
import { randInt, shuffle, weightedPick } from "../rng";
import type { RngState } from "../rng";
import { clampElevation, playerName, pushLog } from "../util";
import type { GameEvent } from "../protocol";
import { areAllies } from "../rules/movement";
import { spawnGoblin } from "../rules/goblins";
import { rcrTiles } from "./aoe";
import { GAMBIT_CHOICES, PowerId } from "./types";
import type { Orientation, PowerDef, PowerTarget, Rarity } from "./types";

type KillCause = "destroy" | "acid" | "lava" | "bomb";

export interface PowerContext {
  state: GameState;
  piece: Piece;
  target: PowerTarget;
  now: number;
  events: GameEvent[];
}

/** Returns an error string, or null on success. */
export type PowerResolver = (ctx: PowerContext) => string | null;

// --- shared effect helpers -------------------------------------------------

function killPiece(state: GameState, p: Piece, cause: KillCause, events: GameEvent[]): void {
  destroyPiece(state, p, cause, events); // routes through Fusion's extra-lives chokepoint
}

/** If `p` is shielded by Immunity (Counter-UAV), consume the immunity, emit the
 *  drone-intercept event, and return true (the caller skips harming it). One offensive
 *  ability is absorbed per activation; the immunity then ends. */
function blockedByImmunity(p: Piece, events: GameEvent[]): boolean {
  if (p.flags.immuneForTurns > 0) {
    p.flags.immuneForTurns = 0;
    events.push({ type: "immunityBlocked", pieceId: p.id, x: p.x, y: p.y });
    return true;
  }
  return false;
}

function chebyshev(ax: number, ay: number, bx: number, by: number): number {
  return Math.max(Math.abs(ax - bx), Math.abs(ay - by));
}

function swapPositions(a: Piece, b: Piece, events: GameEvent[]): void {
  const ax = a.x;
  const ay = a.y;
  const bx = b.x;
  const by = b.y;
  a.x = bx;
  a.y = by;
  b.x = ax;
  b.y = ay;
  events.push({ type: "moved", pieceId: a.id, fromX: ax, fromY: ay, toX: bx, toY: by });
  events.push({ type: "moved", pieceId: b.id, fromX: bx, fromY: by, toX: ax, toY: ay });
}

function stripPowers(p: Piece): void {
  p.powers = [];
  p.flags.diagonal = false;
  p.flags.climb = false;
  p.flags.jumpProof = false;
  p.flags.growLevel = 0;
  // Permanent Gambit perks are stripped too (Pilfer/Beneficiary strip the donor).
  p.flags.kingCrimson = false;
  p.flags.doubleTurnPerm = false;
  p.flags.lives = 0;
}

// --- resolvers (MVP) -------------------------------------------------------

const teleport: PowerResolver = ({ state, piece, events }) => {
  // Collect all valid empty Normal tiles (exclude own position).
  const valid: { x: number; y: number }[] = [];
  for (let ty = 0; ty < state.height; ty++) {
    for (let tx = 0; tx < state.width; tx++) {
      if (tx === piece.x && ty === piece.y) continue;
      if (tileAt(state, tx, ty).kind !== TileKind.Normal) continue;
      if (isBossTile(state, tx, ty)) continue; // never teleport into Buu
      if (pieceAt(state, tx, ty)) continue;
      if (orbAt(state, tx, ty)) continue;
      valid.push({ x: tx, y: ty });
    }
  }
  if (valid.length === 0) return "No valid destination";
  const dest = valid[randInt(state.rng, 0, valid.length - 1)];
  const fromX = piece.x;
  const fromY = piece.y;
  piece.x = dest.x;
  piece.y = dest.y;
  events.push({ type: "moved", pieceId: piece.id, fromX, fromY, toX: dest.x, toY: dest.y });
  return null;
};

const raiseLowerTile: PowerResolver = ({ state, piece, target, events }) => {
  const { delta } = target;
  if (delta !== 1 && delta !== -1) return "Choose raise or lower";
  const t = tileAt(state, piece.x, piece.y);
  if (t.kind === TileKind.Hole || t.kind === TileKind.Scorched) return "Can't change this tile";
  if (delta === 1 && t.elevation >= ELEV_MAX) return "Already at maximum elevation";
  if (delta === -1 && t.elevation <= ELEV_MIN) return "Already at minimum elevation";
  t.elevation = clampElevation(t.elevation + delta);
  events.push({ type: "tilesChanged", tiles: [{ x: piece.x, y: piece.y }] });
  return null;
};

const wallTrench: PowerResolver = ({ state, piece, target, events }) => {
  const { orientation, delta } = target;
  if (orientation !== "row" && orientation !== "column") return "Pick row or column";
  if (delta !== 1 && delta !== -1) return "Choose wall (+) or trench (-)";
  // Wall snaps to max elevation; Trench snaps to min — creating true barriers
  // that require Climb Tile to cross (elevation diff > 1).
  const targetElev = delta === 1 ? ELEV_MAX : ELEV_MIN;
  const changed: { x: number; y: number }[] = [];
  for (const c of rcrTiles(state, piece, orientation, piece.flags.growLevel)) {
    const t = tileAt(state, c.x, c.y);
    if (t.kind === TileKind.Hole || t.kind === TileKind.Scorched) continue;
    if (t.elevation !== targetElev) { t.elevation = targetElev; changed.push(c); }
  }
  if (changed.length) events.push({ type: "tilesChanged", tiles: changed });
  return null;
};

const acidicBlast: PowerResolver = ({ state, piece, target, events }) => {
  const { orientation } = target;
  if (!orientation) return "Pick row, column, or radial";
  const set = tileKeySet(state, piece, orientation);
  if (!Object.values(state.pieces).some((p) => p.owner !== piece.owner && set.has(p.x + "," + p.y)))
    return "No pieces in range";
  const changed: { x: number; y: number }[] = [];
  for (const id of Object.keys(state.pieces)) {
    const p = state.pieces[id];
    if (!p || p.owner === piece.owner) continue;
    if (set.has(p.x + "," + p.y)) {
      if (blockedByImmunity(p, events)) continue; // Counter-UAV drone soaks the acid
      const tx = p.x;
      const ty = p.y;
      killPiece(state, p, "acid", events);
      tileAt(state, tx, ty).kind = TileKind.Hole;
      changed.push({ x: tx, y: ty });
    }
  }
  if (changed.length) events.push({ type: "tilesChanged", tiles: changed });
  return null;
};

const empShock: PowerResolver = ({ state, piece, target, events }) => {
  const { orientation } = target;
  if (!orientation) return "Pick row, column, or radial";
  const set = tileKeySet(state, piece, orientation);
  const bossHit = !!state.boss && [...set].some((k) => {
    const [x, y] = k.split(",").map(Number);
    return isBossTile(state, x, y);
  });
  if (!bossHit && !Object.values(state.pieces).some((p) => p.owner !== piece.owner && set.has(p.x + "," + p.y)))
    return "No pieces in range";
  for (const id of Object.keys(state.pieces)) {
    const p = state.pieces[id];
    if (!p || p.owner === piece.owner) continue;
    if (set.has(p.x + "," + p.y)) {
      if (blockedByImmunity(p, events)) continue; // drone intercepts the EMP pulse
      p.flags.disabledForTurns = Math.max(p.flags.disabledForTurns, 2);
    }
  }
  if (bossHit && state.boss) {
    state.boss.stunnedActs = Math.max(state.boss.stunnedActs, BOSS_EMP_STUN_ACTS);
    pushLog(state, "power", `${playerName(state, piece.owner)}'s EMP Shock fried ${state.boss.name}'s circuits!`, piece.owner);
  }
  return null;
};

const multiply: PowerResolver = ({ state, piece, target, events }) => {
  const { x, y } = target;
  if (x === undefined || y === undefined) return "Pick an adjacent tile";
  if (!inBounds(state, x, y)) return "Out of bounds";
  if (chebyshev(piece.x, piece.y, x, y) !== 1) return "Tile must be adjacent";
  if (tileAt(state, x, y).kind !== TileKind.Normal) return "Can't spawn there";
  if (isBossTile(state, x, y)) return "Can't spawn there";
  if (pieceAt(state, x, y)) return "That tile is occupied";
  if (orbAt(state, x, y)) return "That tile has an orb";
  const id = "p" + state.nextPieceId++;
  state.pieces[id] = { id, owner: piece.owner, x, y, powers: [], flags: defaultFlags() };
  events.push({ type: "pieceSpawned", pieceId: id, x, y });
  return null;
};

// --- terrain ---------------------------------------------------------------

const spire: PowerResolver = ({ state, piece, target, events }) => {
  const { x, y } = target;
  if (x === undefined || y === undefined) return "Pick an adjacent tile";
  if (!inBounds(state, x, y)) return "Out of bounds";
  if (chebyshev(piece.x, piece.y, x, y) !== 1) return "Tile must be adjacent";
  const t = tileAt(state, x, y);
  if (t.kind === TileKind.Hole || t.kind === TileKind.Scorched) return "Can't change this tile";
  if (isBossTile(state, x, y)) return "Can't change this tile";
  t.elevation = ELEV_MAX;
  events.push({ type: "tilesChanged", tiles: [{ x, y }] });
  return null;
};

const faultLine: PowerResolver = ({ state, piece, target, events }) => {
  const { orientation } = target;
  if (orientation !== "row" && orientation !== "column") return "Pick row or column";
  const changed: { x: number; y: number }[] = [];
  for (const c of rcrTiles(state, piece, orientation, piece.flags.growLevel)) {
    const t = tileAt(state, c.x, c.y);
    if (t.kind === TileKind.Hole || t.kind === TileKind.Scorched) continue;
    t.elevation = ELEV_MIN;
    changed.push(c);
  }
  if (changed.length) events.push({ type: "tilesChanged", tiles: changed });
  return null;
};

const moat: PowerResolver = ({ state, piece, events }) => {
  const changed: { x: number; y: number }[] = [];
  const center = tileAt(state, piece.x, piece.y);
  if (center.kind !== TileKind.Hole) {
    center.elevation = clampElevation(center.elevation + 1);
    changed.push({ x: piece.x, y: piece.y });
  }
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      if (dx === 0 && dy === 0) continue;
      const x = piece.x + dx;
      const y = piece.y + dy;
      if (!inBounds(state, x, y)) continue;
      const t = tileAt(state, x, y);
      if (t.kind === TileKind.Hole || t.kind === TileKind.Scorched) continue;
      t.elevation = clampElevation(t.elevation - 1);
      changed.push({ x, y });
    }
  }
  events.push({ type: "tilesChanged", tiles: changed });
  return null;
};

const tectonicShift: PowerResolver = ({ state, events }) => {
  const all: { x: number; y: number }[] = [];
  for (let y = 0; y < state.height; y++) {
    for (let x = 0; x < state.width; x++) if (tileAt(state, x, y).kind !== TileKind.Hole) all.push({ x, y });
  }
  shuffle(state.rng, all);
  const raise = randInt(state.rng, 3, 5);
  const lower = randInt(state.rng, 3, 5);
  const changed: { x: number; y: number }[] = [];
  let i = 0;
  for (let k = 0; k < raise && i < all.length; k++, i++) {
    const t = tileAt(state, all[i].x, all[i].y);
    t.elevation = clampElevation(t.elevation + 1);
    changed.push(all[i]);
  }
  for (let k = 0; k < lower && i < all.length; k++, i++) {
    const t = tileAt(state, all[i].x, all[i].y);
    t.elevation = clampElevation(t.elevation - 1);
    changed.push(all[i]);
  }
  if (changed.length) events.push({ type: "tilesChanged", tiles: changed });
  return null;
};

// Range within which Collapse Zone may be centred, from the casting piece (Grow extends
// it). Previously unbounded, which let a single piece trap a 3×3 of enemies from anywhere
// on the board — way too strong. Now it's a close-quarters terrain tool.
const COLLAPSE_RANGE = 2;

const collapseZone: PowerResolver = ({ state, piece, target, events }) => {
  const { x, y } = target;
  if (x === undefined || y === undefined) return "Pick a tile";
  if (!inBounds(state, x, y)) return "Out of bounds";
  if (chebyshev(piece.x, piece.y, x, y) > COLLAPSE_RANGE + piece.flags.growLevel) return "Target is out of range";
  const changed: { x: number; y: number }[] = [];
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const tx = x + dx;
      const ty = y + dy;
      if (!inBounds(state, tx, ty)) continue;
      const t = tileAt(state, tx, ty);
      if (t.kind === TileKind.Hole || t.kind === TileKind.Scorched) continue;
      t.elevation = ELEV_MIN;
      changed.push({ x: tx, y: ty });
    }
  }
  if (changed.length) events.push({ type: "tilesChanged", tiles: changed });
  return null;
};

// --- combat ----------------------------------------------------------------

const kamikaze: PowerResolver = ({ state, piece, target, events }) => {
  const { orientation } = target;
  if (!orientation) return "Pick row, column, or radial";
  const set = tileKeySet(state, piece, orientation);
  if (!Object.values(state.pieces).some((p) => set.has(p.x + "," + p.y)))
    return "No pieces in range";
  for (const id of Object.keys(state.pieces)) {
    const p = state.pieces[id];
    if (!p) continue;
    if (set.has(p.x + "," + p.y)) {
      if (blockedByImmunity(p, events)) continue; // an immune piece's drone saves it from the blast
      killPiece(state, p, "destroy", events); // allies + activator included
    }
  }
  return null;
};

const lava: PowerResolver = ({ state, piece, target, events }) => {
  const { orientation } = target;
  if (orientation !== "row" && orientation !== "column" && orientation !== "radial") return "Pick row, column or radial";
  const expiry = state.ply + LAVA_TURNS + 1;
  const changed: { x: number; y: number }[] = [];
  for (const c of rcrTiles(state, piece, orientation, piece.flags.growLevel)) {
    if (c.x === piece.x && c.y === piece.y) continue; // don't strand the caster
    const t = tileAt(state, c.x, c.y);
    if (t.kind === TileKind.Hole || t.kind === TileKind.Scorched) continue;
    t.kind = TileKind.Lava;
    t.expiresPly = expiry;
    changed.push(c);
  }
  if (!changed.length) return null;
  events.push({ type: "tilesChanged", tiles: changed });
  // Instantly destroy any pieces already standing on the new lava; scorch those tiles.
  for (const c of changed) {
    const p = pieceAt(state, c.x, c.y);
    if (!p) continue;
    killPiece(state, p, "lava", events);
    const t = tileAt(state, c.x, c.y);
    // Keep the tile as Lava so it glows orange underneath the obsidian piece.
    // When the lava expires it becomes Scorched (permanent obsidian) rather than Normal.
    t.scorchOnExpire = true;
    events.push({ type: "tilesChanged", tiles: [{ x: c.x, y: c.y }] });
  }
  return null;
};

const clusterBomb: PowerResolver = ({ state, events }) => {
  const tiles: { x: number; y: number }[] = [];
  for (let y = 0; y < state.height; y++) for (let x = 0; x < state.width; x++) tiles.push({ x, y });
  shuffle(state.rng, tiles);
  const changed: { x: number; y: number }[] = [];
  for (let i = 0; i < 3 && i < tiles.length; i++) {
    const c = tiles[i];
    const occ = pieceAt(state, c.x, c.y);
    if (occ && !blockedByImmunity(occ, events)) killPiece(state, occ, "bomb", events);
    const t = tileAt(state, c.x, c.y);
    if (t.kind !== TileKind.Hole) t.elevation = clampElevation(t.elevation - 1);
    changed.push(c);
  }
  if (changed.length) events.push({ type: "tilesChanged", tiles: changed });
  return null;
};

const goblins: PowerResolver = ({ state, piece, events }) => {
  for (let i = 0; i < GOBLIN_COUNT; i++) spawnGoblin(state, piece.owner, piece.x, piece.y, events);
  return null;
};

const sniperSight: PowerResolver = ({ state, piece, target, events }) => {
  const id = target.pieceId;
  if (!id) return "Pick an enemy exactly 2 tiles away";
  const tgt = state.pieces[id];
  if (!tgt) return "No such piece";
  if (tgt.owner === piece.owner) return "Must target an enemy";
  const dx = Math.abs(tgt.x - piece.x);
  const dy = Math.abs(tgt.y - piece.y);
  const ortho2 = (dx === 2 && dy === 0) || (dy === 2 && dx === 0);
  const diag2 = dx === 2 && dy === 2;
  if (!ortho2 && !diag2) return "Target must be exactly 2 tiles away (straight or diagonal)";
  if (blockedByImmunity(tgt, events)) return null; // Counter-UAV drone intercepts the shot
  // Balance (post-alpha): a Jump-Proof piece isn't destroyed outright. The shot
  // shatters only the Jump Proof upgrade — the piece survives, now capturable.
  if (tgt.flags.jumpProof) {
    tgt.flags.jumpProof = false;
    tgt.powers = tgt.powers.filter((p) => p.id !== PowerId.JumpProof);
    events.push({ type: "upgradeStripped", pieceId: tgt.id, x: tgt.x, y: tgt.y, upgrade: "jumpProof" });
    pushLog(state, "power", `${playerName(state, piece.owner)}'s Sniper Sight shattered a Jump Proof shield`, piece.owner);
    return null;
  }
  killPiece(state, tgt, "destroy", events);
  return null;
};

// --- repositioning ---------------------------------------------------------

const shadowStep: PowerResolver = ({ state, piece, target, events }) => {
  const id = target.pieceId;
  if (!id) return "Pick an enemy within 3 tiles";
  const tgt = state.pieces[id];
  if (!tgt) return "No such piece";
  if (tgt.owner === piece.owner) return "Must target an enemy";
  if (chebyshev(piece.x, piece.y, tgt.x, tgt.y) > 3) return "Target must be within 3 tiles";
  if (blockedByImmunity(tgt, events)) return null; // drone repels the shadow-swap
  swapPositions(piece, tgt, events);
  return null;
};

const switcheroo: PowerResolver = ({ state, piece, target, events }) => {
  const id = target.pieceId;
  if (!id) return "Pick an allied piece";
  const tgt = state.pieces[id];
  if (!tgt) return "No such piece";
  if (tgt.owner !== piece.owner) return "Must target an allied piece";
  if (tgt.id === piece.id) return "Pick a different piece";
  swapPositions(piece, tgt, events);
  return null;
};

const scramble: PowerResolver = ({ state, piece, target, events }) => {
  const { orientation } = target;
  if (!orientation) return "Pick row, column, or radial";
  const tiles = rcrTiles(state, piece, orientation, piece.flags.growLevel).filter((c) => tileAt(state, c.x, c.y).kind === TileKind.Normal && !isBossTile(state, c.x, c.y));
  const set = new Set(tiles.map((t) => t.x + "," + t.y));
  const inRange: Piece[] = [];
  for (const id of Object.keys(state.pieces)) {
    const p = state.pieces[id];
    if (!set.has(p.x + "," + p.y)) continue;
    if (!areAllies(state, p.owner, piece.owner) && blockedByImmunity(p, events)) continue; // immune enemies stay put
    inRange.push(p);
  }
  const dests = tiles.slice();
  shuffle(state.rng, dests);
  for (let i = 0; i < inRange.length && i < dests.length; i++) {
    const p = inRange[i];
    const d = dests[i];
    if (p.x !== d.x || p.y !== d.y) events.push({ type: "moved", pieceId: p.id, fromX: p.x, fromY: p.y, toX: d.x, toY: d.y });
    p.x = d.x;
    p.y = d.y;
  }
  return null;
};

const vortex: PowerResolver = ({ state, piece, events }) => {
  const claimed = new Set<string>();
  const moves: { p: Piece; nx: number; ny: number }[] = [];
  for (const id of Object.keys(state.pieces)) {
    const p = state.pieces[id];
    if (p.id === piece.id) continue;
    if (!areAllies(state, p.owner, piece.owner) && blockedByImmunity(p, events)) continue; // immune enemies resist the pull
    const dist = chebyshev(piece.x, piece.y, p.x, p.y);
    if (dist < 1 || dist > 2) continue;
    const nx = p.x + Math.sign(piece.x - p.x);
    const ny = p.y + Math.sign(piece.y - p.y);
    if (!inBounds(state, nx, ny)) continue;
    if (nx === piece.x && ny === piece.y) continue;
    if (tileAt(state, nx, ny).kind === TileKind.Hole) continue;
    if (isBossTile(state, nx, ny)) continue; // can't pull a piece into Buu
    if (pieceAt(state, nx, ny)) continue;
    const key = nx + "," + ny;
    if (claimed.has(key)) continue;
    claimed.add(key);
    moves.push({ p, nx, ny });
  }
  for (const m of moves) {
    events.push({ type: "moved", pieceId: m.p.id, fromX: m.p.x, fromY: m.p.y, toX: m.nx, toY: m.ny });
    m.p.x = m.nx;
    m.p.y = m.ny;
  }
  return null;
};

const lunge: PowerResolver = ({ state, piece, target, events }) => {
  const { x, y } = target;
  if (x === undefined || y === undefined) return "Pick a lunge target";
  if (!inBounds(state, x, y)) return "Out of bounds";
  const dx = x - piece.x;
  const dy = y - piece.y;
  const straight = dx === 0 || dy === 0 || Math.abs(dx) === Math.abs(dy);
  if (!straight || chebyshev(piece.x, piece.y, x, y) !== LUNGE_DISTANCE) return `Must lunge exactly ${LUNGE_DISTANCE} tiles in a straight line`;
  const t = tileAt(state, x, y);
  if (t.kind === TileKind.Hole || t.kind === TileKind.Scorched) return "Can't land there";
  if (isBossTile(state, x, y)) return "Can't land on Buu";
  if (orbAt(state, x, y)) return "That tile has an orb";
  const occ = pieceAt(state, x, y);
  if (occ && areAllies(state, occ.owner, piece.owner)) return "Can't lunge into an ally";
  if (occ && blockedByImmunity(occ, events)) return null; // drone intercepts the catapult strike; caster stays put

  const fromX = piece.x;
  const fromY = piece.y;
  piece.x = x;
  piece.y = y;
  events.push({ type: "moved", pieceId: piece.id, fromX, fromY, toX: x, toY: y });

  // Catapult impact: landing on an enemy destroys them both, no exceptions.
  if (occ) {
    killPiece(state, occ, "destroy", events);
    killPiece(state, piece, "destroy", events);
  }
  return null;
};

// --- utility / network -----------------------------------------------------

const refurb: PowerResolver = ({ state, piece, target, events }) => {
  const { orientation } = target;
  if (!orientation) return "Pick row, column, or radial";
  const changed: { x: number; y: number }[] = [];
  for (const c of rcrTiles(state, piece, orientation, piece.flags.growLevel)) {
    const t = tileAt(state, c.x, c.y);
    // Refurb cleanses everything — acid holes, obsidian pieces, lava, and elevation.
    const dirty = t.kind !== TileKind.Normal || t.elevation !== 0 || t.scorchOnExpire;
    if (dirty) {
      t.kind = TileKind.Normal;
      t.elevation = 0;
      t.expiresPly = undefined;
      t.scorchOnExpire = undefined;
      changed.push(c);
    }
  }
  if (changed.length) events.push({ type: "tilesChanged", tiles: changed });
  return null;
};

const spyware: PowerResolver = ({ state, piece, target }) => {
  const { orientation } = target;
  if (!orientation) return "Pick row, column, or radial";
  const set = tileKeySet(state, piece, orientation);
  if (!Object.values(state.pieces).some((p) => p.owner !== piece.owner && set.has(p.x + "," + p.y)))
    return "No pieces in range";
  for (const id of Object.keys(state.pieces)) {
    const p = state.pieces[id];
    if (!p || p.owner === piece.owner) continue;
    if (set.has(p.x + "," + p.y) && !p.flags.bugged.includes(piece.owner)) p.flags.bugged.push(piece.owner);
  }
  return null;
};

const orbicRehash: PowerResolver = ({ state }) => {
  for (const id of Object.keys(state.orbs)) delete state.orbs[id];
  return null; // gamestate respawns a fresh set after this resolves
};

const recruit: PowerResolver = ({ state, piece, target, events }) => {
  const { orientation } = target;
  if (!orientation) return "Pick row, column, or radial";
  const set = tileKeySet(state, piece, orientation);
  if (!Object.values(state.pieces).some((p) => p.owner !== piece.owner && set.has(p.x + "," + p.y)))
    return "No pieces in range";
  for (const id of Object.keys(state.pieces)) {
    const p = state.pieces[id];
    if (!p || p.owner === piece.owner) continue;
    if (set.has(p.x + "," + p.y)) {
      if (blockedByImmunity(p, events)) continue; // drone blocks the conversion
      p.owner = piece.owner;
      p.flags.bugged = [];
    }
  }
  return null;
};

// --- synergy ---------------------------------------------------------------

const learn: PowerResolver = ({ state, piece, target }) => {
  const { orientation } = target;
  if (!orientation) return "Pick row, column, or radial";
  const set = tileKeySet(state, piece, orientation);
  // Learns from ALLIES (own pieces, and teammates in teams mode) — non-destructive.
  // applyPickup re-applies permanent flags too, so Diagonal/Climb/Jump-Proof/Grow copy across.
  if (!Object.values(state.pieces).some((p) => areAllies(state, p.owner, piece.owner) && p.id !== piece.id && set.has(p.x + "," + p.y)))
    return "No allied pieces in range";
  for (const id of Object.keys(state.pieces)) {
    const p = state.pieces[id];
    if (!p || p.id === piece.id || !areAllies(state, p.owner, piece.owner)) continue;
    if (set.has(p.x + "," + p.y)) for (const inst of [...p.powers]) applyPickup(piece, inst.id);
  }
  return null;
};

const pilfer: PowerResolver = ({ state, piece, target, events }) => {
  const { orientation } = target;
  if (!orientation) return "Pick row, column, or radial";
  const set = tileKeySet(state, piece, orientation);
  // Steals from ENEMIES only (never allies / teammates).
  if (!Object.values(state.pieces).some((p) => !areAllies(state, p.owner, piece.owner) && set.has(p.x + "," + p.y)))
    return "No enemy pieces in range";
  for (const id of Object.keys(state.pieces)) {
    const p = state.pieces[id];
    if (!p || areAllies(state, p.owner, piece.owner)) continue;
    if (set.has(p.x + "," + p.y)) {
      if (blockedByImmunity(p, events)) continue; // drone guards the inventory from theft
      for (const inst of [...p.powers]) applyPickup(piece, inst.id);
      stripPowers(p);
    }
  }
  return null;
};

const beneficiary: PowerResolver = ({ state, piece }) => {
  // Consolidates the whole squad's powers (own pieces AND teammates in teams mode)
  // onto this single champion, stripping the donors. applyPickup carries permanents too.
  for (const id of Object.keys(state.pieces)) {
    const p = state.pieces[id];
    if (!p || p.id === piece.id || !areAllies(state, p.owner, piece.owner)) continue;
    for (const inst of [...p.powers]) applyPickup(piece, inst.id);
    stripPowers(p);
  }
  return null;
};

const doubleTurn: PowerResolver = ({ state }) => {
  state.bonusMoves += 1;
  return null;
};

// --- new standard orbs (Phase 3) -------------------------------------------

function turretAt(state: GameState, x: number, y: number) {
  for (const id in state.turrets) {
    const t = state.turrets[id];
    if (t.x === x && t.y === y) return t;
  }
  return undefined;
}

const immunity: PowerResolver = ({ piece, events }) => {
  // Held → activate any time. Grants a Counter-UAV escort for the next couple of
  // turns; the first offensive ability it faces is intercepted (drone sacrificed).
  piece.flags.immuneForTurns = IMMUNITY_TURNS;
  events.push({ type: "immunityActivated", pieceId: piece.id, x: piece.x, y: piece.y });
  return null;
};

const turret: PowerResolver = ({ state, piece, target, events }) => {
  const { x, y } = target;
  if (x === undefined || y === undefined) return "Pick an adjacent tile";
  if (!inBounds(state, x, y)) return "Out of bounds";
  if (chebyshev(piece.x, piece.y, x, y) !== 1) return "Tile must be adjacent";
  if (tileAt(state, x, y).kind !== TileKind.Normal) return "Can't deploy there";
  if (isBossTile(state, x, y)) return "Can't deploy there";
  if (pieceAt(state, x, y)) return "That tile is occupied";
  if (orbAt(state, x, y)) return "That tile has an orb";
  if (turretAt(state, x, y)) return "A turret is already there";
  const id = "t" + state.nextTurretId++;
  state.turrets[id] = { id, owner: piece.owner, x, y, expiresRound: state.round + TURRET_ROUNDS };
  events.push({ type: "turretDeployed", turretId: id, x, y, owner: piece.owner });
  return null;
};

const nuke: PowerResolver = ({ state, piece, target, events }) => {
  const id = target.pieceId;
  if (!id) return "Pick one of your pieces to shield";
  const saved = state.pieces[id];
  if (!saved) return "No such piece";
  if (saved.owner !== piece.owner) return "Shield one of YOUR pieces";

  // Wipe EVERY other piece unconditionally (lives don't survive a nuke).
  for (const pid of Object.keys(state.pieces)) {
    const p = state.pieces[pid];
    if (!p || p.id === saved.id) continue;
    delete state.pieces[pid];
    events.push({ type: "captured", pieceId: pid, x: p.x, y: p.y, cause: "destroy" });
  }
  // Scorch the whole board except the shielded piece's tile (kept standable); clear
  // every orb and turret.
  const changed: { x: number; y: number }[] = [];
  for (const t of state.tiles) {
    if (t.x === saved.x && t.y === saved.y) {
      if (t.kind !== TileKind.Normal || t.elevation !== 0) {
        t.kind = TileKind.Normal; t.elevation = 0; t.expiresPly = undefined; t.scorchOnExpire = undefined;
        changed.push({ x: t.x, y: t.y });
      }
      continue;
    }
    if (t.kind !== TileKind.Scorched) {
      t.kind = TileKind.Scorched; t.elevation = 0; t.expiresPly = undefined; t.scorchOnExpire = undefined;
      changed.push({ x: t.x, y: t.y });
    }
  }
  for (const oid of Object.keys(state.orbs)) delete state.orbs[oid];
  for (const tid of Object.keys(state.turrets)) delete state.turrets[tid];
  if (changed.length) events.push({ type: "tilesChanged", tiles: changed });
  events.push({ type: "nukeDetonated", savedPieceId: saved.id, x: saved.x, y: saved.y, player: piece.owner });
  // doActivate then runs updateElimination + checkWin → only the shielded owner remains.
  return null;
};

// --- Gambit (sacrifice → choose a reward) ----------------------------------
const gambit: PowerResolver = ({ state, piece, target, events }) => {
  const choice = target.choice;
  if (!choice || !(GAMBIT_CHOICES as readonly string[]).includes(choice)) return "Choose a Gambit reward";
  const sacId = target.pieceId;
  if (!sacId) return "Pick one of your pieces to sacrifice";
  const sac = state.pieces[sacId];
  if (!sac) return "No such piece";
  if (sac.owner !== piece.owner) return "Sacrifice one of YOUR pieces";
  if (sac.id === piece.id) return "Pick a different piece to sacrifice";

  const fromX = sac.x, fromY = sac.y;

  if (choice === PowerId.Fusion) {
    // Dragonball Fusion: merge the partner INTO the carrier — a double-turn, 2-life champ.
    delete state.pieces[sac.id];
    piece.flags.doubleTurnPerm = true;
    piece.flags.lives = Math.max(piece.flags.lives, FUSION_LIVES);
    events.push({ type: "captured", pieceId: sac.id, x: fromX, y: fromY, cause: "destroy" });
    events.push({ type: "fusionPerformed", pieceId: piece.id, x: piece.x, y: piece.y, fromX, fromY });
    return null;
  }

  // Upgrade / King Crimson: sacrifice the chosen piece, apply the reward to the carrier.
  delete state.pieces[sac.id];
  events.push({ type: "captured", pieceId: sac.id, x: fromX, y: fromY, cause: "destroy" });
  if (choice === PowerId.KingCrimson) {
    applyPickup(piece, PowerId.KingCrimson);
    piece.flags.kcReadyPly = state.ply; // armed immediately
  } else {
    applyPickup(piece, choice); // one of the four permanent upgrades
  }
  return null;
};

function tileKeySet(state: GameState, piece: Piece, orientation: "row" | "column" | "radial"): Set<string> {
  const set = new Set<string>();
  for (const c of rcrTiles(state, piece, orientation, piece.flags.growLevel)) set.add(c.x + "," + c.y);
  return set;
}

/** Apply a power when a piece collects it from an orb. */
export function applyPickup(piece: Piece, id: PowerId): void {
  const def = POWER_DEFS[id];
  if (!def) return; // unknown / unregistered id — silently ignore
  if (def.trigger === "permanent") {
    switch (id) {
      case PowerId.DiagonalMove:
        piece.flags.diagonal = true;
        break;
      case PowerId.JumpProof:
        piece.flags.jumpProof = true;
        break;
      case PowerId.GrowQuadradius:
        piece.flags.growLevel = Math.min(MAX_GROW, piece.flags.growLevel + 1);
        break;
      case PowerId.ClimbTile:
        piece.flags.climb = true;
        break;
      case PowerId.KingCrimson:
        piece.flags.kingCrimson = true; // kcReadyPly is set by the caller (needs state.ply)
        break;
      default:
        break;
    }
  }
  piece.powers.push({ id });
}

let rollable: PowerId[] | null = null;
function rollablePowers(): PowerId[] {
  // spawnable === false → granted only by a special orb or the Gambit menu, never rolled.
  if (!rollable) rollable = Object.values(POWER_DEFS).filter((d) => d.implemented && d.spawnable !== false).map((d) => d.id);
  return rollable;
}

/** Pick a random implemented power, weighted by rarity AND any per-power spawn
 *  multiplier (POWER_SPAWN_WEIGHTS) — for orb pickups. */
export function rollPower(rng: RngState): PowerId {
  return weightedPick(
    rng,
    rollablePowers(),
    (id) => RARITY_WEIGHTS[POWER_DEFS[id].rarity] * (POWER_SPAWN_WEIGHTS[id] ?? 1),
  );
}

export function getDef(id: PowerId): PowerDef {
  return POWER_DEFS[id];
}

/** Build a split power's id, e.g. (AcidicBlast, "row") -> "acidic_blast_row". */
export function rcrVariant(base: PowerId, o: Orientation): PowerId {
  return `${base}_${o}`;
}

// --- definition table + resolver map ---------------------------------------
// Row/Column/Radial powers and Wall/Trench are split into separate collectible
// powers, each with a baked orientation (no in-power orientation choice).

function def(d: PowerDef): PowerDef {
  return d;
}

const O3: Orientation[] = ["row", "column", "radial"];
const O2: Orientation[] = ["row", "column"];
const OLABEL: Record<Orientation, string> = { row: "Row", column: "Column", radial: "Radial" };
const OAREA: Record<Orientation, string> = { row: "row", column: "column", radial: "radial area" };

// Powers that are NOT split (fixed defs).
const STATIC_DEFS: PowerDef[] = [
  def({ id: PowerId.DiagonalMove, name: "Diagonal Move", category: "Mobility", trigger: "permanent", rarity: "common", aoe: "self", target: "none", implemented: true, description: "Piece can permanently move and capture diagonally." }),
  def({ id: PowerId.ClimbTile, name: "Climb Tile", category: "Mobility", trigger: "permanent", rarity: "common", aoe: "self", target: "none", implemented: true, description: "Can move onto any tile regardless of height differential." }),
  def({ id: PowerId.DoubleTurn, name: "Double Turn", category: "Mobility", trigger: "consumable", rarity: "uncommon", aoe: "self", target: "none", implemented: true, description: "Take another action immediately (move again this turn)." }),
  def({ id: PowerId.Teleport, name: "Teleport", category: "Mobility", trigger: "consumable", rarity: "uncommon", aoe: "global", target: "none", implemented: true, description: "Instantly jump to a random empty tile anywhere on the board." }),
  def({ id: PowerId.ShadowStep, name: "Shadow Step", category: "Mobility", trigger: "consumable", rarity: "uncommon", aoe: "single", target: "piece", implemented: true, description: "Swap positions with any enemy piece within 3 tiles." }),
  def({ id: PowerId.Switcheroo, name: "Switcheroo", category: "Mobility", trigger: "consumable", rarity: "rare", aoe: "global", target: "piece", implemented: true, description: "Swap position with any allied piece." }),
  def({ id: PowerId.Vortex, name: "Vortex", category: "Mobility", trigger: "consumable", rarity: "rare", aoe: "radial", target: "none", implemented: true, description: "Pulls all pieces within 2 tiles one tile closer to this piece." }),
  def({ id: PowerId.Lunge, name: "Lunge", category: "Mobility", trigger: "consumable", rarity: "uncommon", aoe: "single", target: "tile", implemented: true, description: `Catapults this piece exactly ${LUNGE_DISTANCE} tiles in a straight line, jumping clean over walls and pieces. Landing on an enemy destroys both.` }),
  def({ id: PowerId.RaiseLowerTile, name: "Raise / Lower Tile", category: "Terrain", trigger: "consumable", rarity: "common", aoe: "self", target: "none", signed: true, implemented: true, description: "Raise or lower the tile this piece stands on by 1 level." }),
  def({ id: PowerId.Moat, name: "Moat", category: "Terrain", trigger: "consumable", rarity: "common", aoe: "area", target: "none", implemented: true, description: "Lowers the 8 surrounding tiles by -1; raises the center tile by +1." }),
  def({ id: PowerId.Spire, name: "Spire", category: "Terrain", trigger: "consumable", rarity: "uncommon", aoe: "single", target: "tile", implemented: true, description: "Raises a chosen adjacent tile to maximum height." }),
  def({ id: PowerId.TectonicShift, name: "Tectonic Shift", category: "Terrain", trigger: "consumable", rarity: "rare", aoe: "global", target: "none", implemented: true, description: "Randomly raises 3–5 tiles by +1 and lowers 3–5 tiles by -1." }),
  def({ id: PowerId.CollapseZone, name: "Collapse Zone", category: "Terrain", trigger: "consumable", rarity: "rare", aoe: "area", target: "tile", implemented: true, description: "Forces a 3×3 grid (centered on the chosen tile) to the lowest elevation." }),
  def({ id: PowerId.SniperSight, name: "Sniper Sight", category: "Combat", trigger: "consumable", rarity: "uncommon", aoe: "single", target: "piece", implemented: true, description: "Capture an enemy exactly 2 tiles away — straight line or diagonal." }),
  def({ id: PowerId.ClusterBomb, name: "Cluster Bomb", category: "Combat", trigger: "consumable", rarity: "rare", aoe: "global", target: "none", implemented: true, description: "Drops 3 random bombs; destroys hit pieces and punches tiles down 1 level." }),
  def({ id: PowerId.Goblins, name: "Goblins", category: "Combat", trigger: "consumable", rarity: "rare", aoe: "area", target: "none", implemented: true, description: `Unleashes ${GOBLIN_COUNT} goblins that wander randomly, changing direction every tile, until one hits a wall (dies), falls off the board (dies), or crashes into a piece (destroying it too).` }),
  def({ id: PowerId.JumpProof, name: "Jump Proof", category: "Defense", trigger: "permanent", rarity: "common", aoe: "self", target: "none", implemented: true, description: "Cannot be captured by standard capture (still vulnerable to powers/swaps)." }),
  def({ id: PowerId.GrowQuadradius, name: "Grow Grabbradius", category: "Utility", trigger: "permanent", rarity: "uncommon", aoe: "self", target: "none", implemented: true, description: "Permanently extends the range of this piece's row/column/radial powers." }),
  def({ id: PowerId.Multiply, name: "Multiply", category: "Utility", trigger: "consumable", rarity: "rare", aoe: "single", target: "tile", implemented: true, description: "Spawns a new, powerless allied piece on an adjacent tile." }),
  def({ id: PowerId.OrbicRehash, name: "Orbic Rehash", category: "Utility", trigger: "consumable", rarity: "rare", aoe: "global", target: "none", implemented: true, description: "Wipes all uncollected orbs from the board and respawns a fresh set." }),
  def({ id: PowerId.Beneficiary, name: "Beneficiary", category: "Synergy", trigger: "consumable", rarity: "rare", aoe: "global", target: "none", implemented: true, description: "All other allied pieces transfer their powers onto this single piece." }),
  // --- new standard orbs (Phase 3) ---
  def({ id: PowerId.Turret, name: "Turret", category: "Combat", trigger: "consumable", rarity: "uncommon", aoe: "single", target: "tile", implemented: true, description: "Deploy a turret on an adjacent tile. For 10 rounds it sprays any enemy that enters its 5×5 area (Jump Proof pieces are immune)." }),
  def({ id: PowerId.Immunity, name: "Immunity", category: "Defense", trigger: "consumable", rarity: "uncommon", aoe: "self", target: "none", implemented: true, description: "A Counter-UAV drone shields this piece from offensive abilities for ~2 rounds (or until it intercepts one)." }),
  // Special-orb-only powers (never in the random roll pool):
  def({ id: PowerId.Nuke, name: "Nuke", category: "Combat", trigger: "consumable", rarity: "rare", aoe: "global", target: "piece", implemented: true, spawnable: false, description: "Shield one of your pieces, then wipe the entire board — every other piece and tile is destroyed. You instantly win." }),
  def({ id: PowerId.Gambit, name: "Gambit", category: "Synergy", trigger: "consumable", rarity: "rare", aoe: "single", target: "piece", implemented: true, spawnable: false, description: "Sacrifice one of your pieces to choose a permanent upgrade — or an ultra-rare (King Crimson / Dragonball Fusion)." }),
  // Gambit-menu-only powers (granted via Gambit, never directly collected):
  def({ id: PowerId.KingCrimson, name: "King Crimson", category: "Defense", trigger: "permanent", rarity: "rare", aoe: "self", target: "none", implemented: true, spawnable: false, description: "Time Skip: when an enemy tries to destroy this piece, their turn is consumed and rewound (10-turn cooldown)." }),
  def({ id: PowerId.Fusion, name: "Dragonball Fusion", category: "Utility", trigger: "permanent", rarity: "rare", aoe: "self", target: "none", implemented: true, spawnable: false, description: "Fuse two of your pieces into one champion with a double turn each round and 2 lives." }),
];

const STATIC_RESOLVERS: [PowerId, PowerResolver][] = [
  [PowerId.Teleport, teleport],
  [PowerId.RaiseLowerTile, raiseLowerTile],
  [PowerId.Multiply, multiply],
  [PowerId.Spire, spire],
  [PowerId.Moat, moat],
  [PowerId.TectonicShift, tectonicShift],
  [PowerId.CollapseZone, collapseZone],
  [PowerId.ClusterBomb, clusterBomb],
  [PowerId.SniperSight, sniperSight],
  [PowerId.ShadowStep, shadowStep],
  [PowerId.Switcheroo, switcheroo],
  [PowerId.Vortex, vortex],
  [PowerId.Lunge, lunge],
  [PowerId.Goblins, goblins],
  [PowerId.DoubleTurn, doubleTurn],
  [PowerId.OrbicRehash, orbicRehash],
  [PowerId.Beneficiary, beneficiary],
  [PowerId.Turret, turret],
  [PowerId.Immunity, immunity],
  [PowerId.Nuke, nuke],
  [PowerId.Gambit, gambit],
];

interface SplitSpec {
  id: PowerId;
  name: string;
  category: string;
  rarity: Rarity;
  resolver: PowerResolver;
  orientations: Orientation[];
  desc: (area: string) => string;
  delta?: 1 | -1;
}

const SPLITS: SplitSpec[] = [
  { id: PowerId.AcidicBlast, name: "Acidic Blast", category: "Combat", rarity: "common", resolver: acidicBlast, orientations: O3, desc: (a) => `Destroys enemies in the ${a}; tiles where they die become permanent holes.` },
  { id: PowerId.Kamikaze, name: "Kamikaze", category: "Combat", rarity: "rare", resolver: kamikaze, orientations: O3, desc: (a) => `Destroys everything in the ${a}, including allies and the activator.` },
  { id: PowerId.EmpShock, name: "EMP Shock", category: "Utility", rarity: "common", resolver: empShock, orientations: O3, desc: (a) => `Disables enemy pieces in the ${a} for 2 turns.` },
  { id: PowerId.Refurb, name: "Refurb", category: "Utility", rarity: "common", resolver: refurb, orientations: O3, desc: (a) => `Resets the ${a} to default: clears hazards and restores flat elevation.` },
  { id: PowerId.Spyware, name: "Spyware", category: "Utility", rarity: "common", resolver: spyware, orientations: O3, desc: (a) => `Bugs enemies in the ${a}, revealing their inventory to you.` },
  { id: PowerId.Recruit, name: "Recruit", category: "Network", rarity: "rare", resolver: recruit, orientations: O3, desc: (a) => `Converts enemies in the ${a} to your squadron, keeping their powers.` },
  { id: PowerId.Learn, name: "Learn", category: "Synergy", rarity: "uncommon", resolver: learn, orientations: O3, desc: (a) => `Learns all powers of allied pieces in the ${a}.` },
  { id: PowerId.Pilfer, name: "Pilfer", category: "Synergy", rarity: "uncommon", resolver: pilfer, orientations: O3, desc: (a) => `Steals all powers from enemies in the ${a}, leaving them empty.` },
  { id: PowerId.Scramble, name: "Scramble", category: "Mobility", rarity: "rare", resolver: scramble, orientations: O3, desc: (a) => `Randomly redistributes all pieces in the ${a}.` },
  { id: PowerId.FaultLine, name: "Fault Line", category: "Terrain", rarity: "uncommon", resolver: faultLine, orientations: O2, desc: (a) => `Forces the ${a} to the lowest elevation.` },
  { id: PowerId.Lava, name: "Lava", category: "Combat", rarity: "rare", resolver: lava, orientations: O3, desc: (a) => `Turns the ${a} into lava — instant death to anything entering, for a few turns.` },
  { id: PowerId.Wall, name: "Wall", category: "Terrain", rarity: "common", resolver: wallTrench, orientations: O2, delta: 1, desc: (a) => `Snaps the entire ${a} to maximum height — impassable without Climb Tile.` },
  { id: PowerId.Trench, name: "Trench", category: "Terrain", rarity: "common", resolver: wallTrench, orientations: O2, delta: -1, desc: (a) => `Snaps the entire ${a} to minimum depth — impassable without Climb Tile.` },
];

/** Wraps a resolver so it always acts with a fixed orientation/delta. */
function inject(base: PowerResolver, extra: Partial<PowerTarget>): PowerResolver {
  return (ctx) => base({ ...ctx, target: { ...ctx.target, ...extra } });
}

const builtDefs: Record<string, PowerDef> = {};
const builtResolvers: Record<string, PowerResolver> = {};
for (const d of STATIC_DEFS) builtDefs[d.id] = d;
for (const [id, r] of STATIC_RESOLVERS) builtResolvers[id] = r;
for (const s of SPLITS) {
  for (const o of s.orientations) {
    const vid = rcrVariant(s.id, o);
    builtDefs[vid] = def({
      id: vid,
      name: `${s.name} ${OLABEL[o]}`,
      category: s.category,
      trigger: "consumable",
      rarity: s.rarity,
      aoe: o,
      target: "none",
      bakedOrientation: o,
      implemented: true,
      description: s.desc(OAREA[o]),
    });
    builtResolvers[vid] = inject(s.resolver, s.delta !== undefined ? { orientation: o, delta: s.delta } : { orientation: o });
  }
}

export const POWER_DEFS: Record<string, PowerDef> = builtDefs;
export const POWER_RESOLVERS: Record<string, PowerResolver> = builtResolvers;
export const POWER_LIST: PowerDef[] = Object.values(POWER_DEFS);
