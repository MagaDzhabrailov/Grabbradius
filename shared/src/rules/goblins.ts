// Goblins orb: neutral, hostile little critters. Each one re-rolls a fresh random
// orthogonal heading on every single tile, but never reverses back onto the tile it
// just came from — so the path branches outward (straight or a turn) instead of
// doubling back on itself — resolving its entire wander in one shot (this turn) until
// it hits an obstacle (dies), falls off the board (dies), or crashes into a piece
// (destroys it and dies itself). Deterministic off state.rng.

import { destroyPiece, inBounds, isBossTile, pieceAt, tileAt } from "../board";
import { TileKind } from "../types";
import type { GameState, Vec2 } from "../types";
import { randInt } from "../rng";
import type { GameEvent } from "../protocol";

const DIRS4 = [
  { x: 1, y: 0 },
  { x: -1, y: 0 },
  { x: 0, y: 1 },
  { x: 0, y: -1 },
] as const;

/** Unleash one goblin at (x,y): pick a brand-new random orthogonal direction before
 *  every step — excluding a U-turn back the way it came, so it always branches
 *  outward — and wander until it dies, emitting the whole path as a sequence of
 *  events for the client to animate. A generous step cap guards against an absurdly
 *  unlucky RNG run wandering forever inside one synchronous resolver call. */
export function spawnGoblin(state: GameState, owner: string, x: number, y: number, events: GameEvent[]): void {
  const id = "g" + state.nextGoblinId++;
  events.push({ type: "goblinSpawned", goblinId: id, x, y });

  let cx = x;
  let cy = y;
  let lastDir: Vec2 | null = null;
  const maxSteps = state.width * state.height * 4;
  for (let step = 0; step < maxSteps; step++) {
    // Any orthogonal direction except doubling back the way it just came.
    const choices: readonly Vec2[] = lastDir ? DIRS4.filter((d) => d.x !== -lastDir!.x || d.y !== -lastDir!.y) : DIRS4;
    const d: Vec2 = choices[randInt(state.rng, 0, choices.length - 1)];
    const nx = cx + d.x;
    const ny = cy + d.y;

    if (!inBounds(state, nx, ny)) {
      events.push({ type: "goblinDied", goblinId: id, x: cx, y: cy, cause: "edge" });
      return;
    }

    const from = tileAt(state, cx, cy);
    const t = tileAt(state, nx, ny);
    const blocked = t.kind === TileKind.Hole || t.kind === TileKind.Scorched
      || isBossTile(state, nx, ny)
      || t.elevation - from.elevation > 1; // can hop down any drop, but not up more than 1
    if (blocked) {
      events.push({ type: "goblinDied", goblinId: id, x: cx, y: cy, cause: "wall" });
      return;
    }

    const hit = pieceAt(state, nx, ny);
    if (hit) {
      destroyPiece(state, hit, "destroy", events);
      events.push({ type: "goblinDied", goblinId: id, x: nx, y: ny, cause: "impact" });
      return;
    }

    events.push({ type: "goblinMoved", goblinId: id, fromX: cx, fromY: cy, toX: nx, toY: ny });
    cx = nx;
    cy = ny;
    lastDir = d;
  }
  events.push({ type: "goblinDied", goblinId: id, x: cx, y: cy, cause: "wall" });
}
