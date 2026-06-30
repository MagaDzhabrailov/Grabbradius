// Orb spawning (territory-biased), territory control, and pickup (GDD §3/§4/§10).

import {
  GAMBIT_ORB_CHANCE, NUKE_ORB_CHANCE, NUKE_ORB_ROUNDS, ORB_MIN_PER_SPAWN, ORB_SPAWN_DIVISOR,
} from "../constants";
import { isBossTile, orbAt, pieceAt, tileAt } from "../board";
import { TileKind } from "../types";
import type { GameState, Orb, Piece, Vec2 } from "../types";
import { nextFloat, weightedPick } from "../rng";
import type { GameEvent } from "../protocol";
import { applyPickup, rollPower } from "../powers/registry";
import { PowerId } from "../powers/types";
import { playerName, pushLog } from "../util";

/** Approximate per-player territory: nearest-piece (Manhattan) ownership of each tile. */
export function territoryControl(state: GameState): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const p of state.players) counts[p.id] = 0;
  const pieces = Object.values(state.pieces);
  if (pieces.length === 0) return counts;
  for (let y = 0; y < state.height; y++) {
    for (let x = 0; x < state.width; x++) {
      if (tileAt(state, x, y).kind === TileKind.Hole) continue;
      let best = Infinity;
      let owner: string | null = null;
      let tie = false;
      for (const pc of pieces) {
        const d = Math.abs(pc.x - x) + Math.abs(pc.y - y);
        if (d < best) {
          best = d;
          owner = pc.owner;
          tie = false;
        } else if (d === best && pc.owner !== owner) {
          tie = true;
        }
      }
      if (owner && !tie) counts[owner] = (counts[owner] ?? 0) + 1;
    }
  }
  return counts;
}

export function territoryLeader(state: GameState): string | null {
  const c = territoryControl(state);
  let best = -1;
  let leader: string | null = null;
  for (const id in c) {
    if (c[id] > best) {
      best = c[id];
      leader = id;
    }
  }
  return leader;
}

/**
 * Spawns a batch of orbs in empty tiles, biased toward the territory leader.
 * `minCount` lets a caller (e.g. Orbic Rehash) keep the board's orb population from
 * shrinking — the wipe-and-respawn should refresh positions, not thin the pool.
 */
export function spawnOrbs(state: GameState, events: GameEvent[], minCount = 0): void {
  const total = state.width * state.height;
  const batch = Math.max(ORB_MIN_PER_SPAWN, Math.round(total / ORB_SPAWN_DIVISOR));
  const count = Math.max(batch, minCount);
  const leader = territoryLeader(state);

  const empties: Vec2[] = [];
  for (let y = 0; y < state.height; y++) {
    for (let x = 0; x < state.width; x++) {
      if (tileAt(state, x, y).kind !== TileKind.Normal) continue;
      if (isBossTile(state, x, y)) continue; // Buu's footprint is reserved
      if (pieceAt(state, x, y) || orbAt(state, x, y)) continue;
      empties.push({ x, y });
    }
  }

  const spawned: Vec2[] = [];
  for (let i = 0; i < count && empties.length > 0; i++) {
    const choice = weightedPick(state.rng, empties, (c) => tileWeight(state, c, leader));
    const ix = empties.indexOf(choice);
    if (ix >= 0) empties.splice(ix, 1);
    const id = "o" + state.nextOrbId++;
    const orb: Orb = { id, x: choice.x, y: choice.y };
    // Roll a rare special orb: Nuke (ultra-rare, time-limited) then Gambit (rare).
    const r = nextFloat(state.rng);
    if (r < NUKE_ORB_CHANCE) {
      orb.kind = "nuke";
      orb.expiresRound = state.round + NUKE_ORB_ROUNDS;
    } else if (r < NUKE_ORB_CHANCE + GAMBIT_ORB_CHANCE) {
      orb.kind = "gambit";
    }
    state.orbs[id] = orb;
    spawned.push({ x: choice.x, y: choice.y });
  }

  if (spawned.length) {
    events.push({ type: "orbsSpawned", positions: spawned });
    pushLog(state, "orb", `${spawned.length} power orb${spawned.length > 1 ? "s" : ""} appeared`);
  }
}

function tileWeight(state: GameState, c: Vec2, leader: string | null): number {
  if (!leader) return 1;
  let best = Infinity;
  for (const id in state.pieces) {
    const p = state.pieces[id];
    if (p.owner !== leader) continue;
    const d = Math.abs(p.x - c.x) + Math.abs(p.y - c.y);
    if (d < best) best = d;
  }
  if (best === Infinity) return 1;
  return 1 + 6 / (1 + best); // tiles near the leader are up to ~7× likelier
}

/** A piece lands on an orb: grant a power. A normal orb rolls a random rarity-weighted
 *  power (hidden from foes); a special orb grants its pre-determined Nuke / Gambit power. */
export function pickupOrb(state: GameState, piece: Piece, orb: Orb, events: GameEvent[]): void {
  const id = orb.kind === "nuke" ? PowerId.Nuke : orb.kind === "gambit" ? PowerId.Gambit : rollPower(state.rng);
  applyPickup(piece, id);
  delete state.orbs[orb.id];
  events.push({ type: "orbCollected", pieceId: piece.id, x: orb.x, y: orb.y, player: piece.owner });
  const label = orb.kind === "nuke" ? "the NUKE" : orb.kind === "gambit" ? "a Gambit orb" : "a power orb";
  pushLog(state, "orb", `${playerName(state, piece.owner)} collected ${label}`, piece.owner);
}
