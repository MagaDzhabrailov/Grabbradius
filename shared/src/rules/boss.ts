// Boss Mode (Majin Buu) — the central AI hazard's per-round mayhem + its damage
// chokepoint. The boss is NOT a Player: it lives in `state.boss`, acts at the top
// of each round (runBossTurn, called from onRoundStart), and is hurt by rams /
// offensive abilities (damageBoss). A killing blow ends the match for the attacker.

import { BOSS_CHASE_ROUNDS_MAX, BOSS_CHASE_ROUNDS_MIN, BOSS_FOOTPRINT, BOSS_KIBLAST_CHANCE, BOSS_LAVA_CHANCE, BOSS_RETARGET_CHANCE } from "../constants";
import { bossFootprintCenter, bossTiles, destroyPiece, isBossTile, orbAt, pieceAt, piecesOf, tileAt } from "../board";
import { GamePhase, TileKind } from "../types";
import type { BossState, GameState, Piece, Vec2 } from "../types";
import { nextFloat, pick, randInt } from "../rng";
import type { GameEvent } from "../protocol";
import { rcrTiles } from "../powers/aoe";
import type { Orientation } from "../powers/types";
import { clampElevation, playerName, pushLog } from "../util";

/** Offensive area powers (base ids). Their AoE is caster-relative (rcrTiles), so a
 *  hit on Buu = the area overlaps his footprint. Matches the spec's "Acid / Kamikaze". */
const OFFENSIVE_AOE_BASES = new Set<string>(["acidic_blast", "kamikaze", "lava"]);

/**
 * Apply 1 damage to Buu from `attackerId`'s hit at (x,y). Emits `bossDamaged`; on a
 * killing blow it emits `bossDefeated` + `gameOver`, ends the match, and credits the
 * attacker as the winner. Returns true iff the match just ended (caller should stop).
 */
export function damageBoss(state: GameState, attackerId: string, x: number, y: number, events: GameEvent[]): boolean {
  const b = state.boss;
  if (!b || b.hp <= 0 || state.phase !== GamePhase.Playing) return false;
  b.hp = Math.max(0, b.hp - 1);
  if (b.hp > 0) {
    events.push({ type: "bossDamaged", hp: b.hp, maxHp: b.maxHp, x, y });
    pushLog(state, "system", `${b.name} took a hit! (${b.hp}/${b.maxHp})`);
    return false;
  }

  // Killing blow → the attacker wins outright (even if the ram cost them their last piece).
  // Buu is removed (he explodes); the defeat event carries his centre for the blast VFX.
  const centre = bossFootprintCenter(b);
  events.push({ type: "bossDefeated", player: attackerId, x: centre.x, y: centre.y });
  state.boss = undefined;
  state.phase = GamePhase.Ended;
  state.winner = attackerId;
  state.winningTeam = null;
  state.turnDeadline = null;
  pushLog(state, "system", `${playerName(state, attackerId)} felled ${b.name} and wins!`, attackerId);
  events.push({ type: "gameOver", winner: attackerId });
  return true;
}

/**
 * Did this offensive activation strike Buu? RCR powers (Acid/Kamikaze/Lava) are
 * caster-relative areas — derive the orientation from the (split) power id and test
 * the area against the footprint. Cluster Bomb is random, so scan the tiles it changed.
 * Returns the first struck boss tile, or null.
 */
export function bossTileHitByPower(state: GameState, piece: Piece, powerId: string, activationEvents: GameEvent[]): Vec2 | null {
  if (!state.boss) return null;
  const m = /^(.*)_(row|column|radial)$/.exec(powerId);
  const base = m ? m[1] : powerId;
  const orientation = m ? (m[2] as Orientation) : undefined;

  if (OFFENSIVE_AOE_BASES.has(base) && orientation) {
    for (const c of rcrTiles(state, piece, orientation, piece.flags.growLevel)) {
      if (isBossTile(state, c.x, c.y)) return c;
    }
    return null;
  }
  if (base === "cluster_bomb") {
    for (const e of activationEvents) {
      if (e.type === "tilesChanged") for (const t of e.tiles) if (isBossTile(state, t.x, t.y)) return t;
    }
  }
  return null;
}

/** Buu's turn: BOSS_MOVES_PER_ROUND mayhem actions, each weighted between warping a
 *  tile cluster's height (common), dropping a permanent lava tile (rare — it's a
 *  lasting hazard), and unleashing the Ki Blast Barrage ultimate (rarer still). Then
 *  he frequently reconsiders who to stalk before taking his chase step. Deterministic
 *  (drives off state.rng) so every client sees the same chaos from the event stream. */
export function runBossTurn(state: GameState, events: GameEvent[]): void {
  const b = state.boss;
  if (!b || state.phase !== GamePhase.Playing) return;
  // EMP Shock caught his footprint: sit this act out entirely — no mayhem, no chase
  // step — same "can neither move nor cast" treatment a disabled piece gets.
  if (b.stunnedActs > 0) {
    b.stunnedActs--;
    events.push({ type: "bossStunned", roundsLeft: b.stunnedActs });
    return;
  }
  for (let i = 0; i < b.movesPerRound; i++) {
    const roll = nextFloat(state.rng);
    if (roll < BOSS_KIBLAST_CHANCE) bossKiBlastBarrage(state, b, events);
    else if (roll < BOSS_KIBLAST_CHANCE + BOSS_LAVA_CHANCE) bossLavaHazard(state, b, events);
    else bossTileWarp(state, b, events);
  }
  // Dynamic aggro: after unleashing his mayhem, Buu often reconsiders his target
  // outright (on top of the normal chaseRoundsLeft countdown), so no one player gets
  // stalked the whole match.
  if (b.targetPlayerId !== undefined && nextFloat(state.rng) < BOSS_RETARGET_CHANCE) b.chaseRoundsLeft = 0;
  bossChaseStep(state, b, events);
}

/** Pick a living player with pieces left on the board, at random — excluding `exclude`
 *  (the player Buu is leaving) whenever someone else still qualifies, so a retarget
 *  always locks onto another enemy instead of re-rolling straight back onto the same
 *  one and squandering the switch. */
function pickChaseTarget(state: GameState, exclude?: string): string | undefined {
  const all = state.players.filter((p) => p.alive && piecesOf(state, p.id).length > 0).map((p) => p.id);
  const others = exclude !== undefined ? all.filter((id) => id !== exclude) : all;
  const candidates = others.length ? others : all;
  return candidates.length ? pick(state.rng, candidates) : undefined;
}

/** Buu picks (and periodically re-picks) one player to stalk, rotates his face toward
 *  their nearest piece, and steps his footprint one tile closer. Walking onto an
 *  occupied tile crushes the piece there (destroyPiece) — this is on top of, not
 *  instead of, the ram/ability damage vectors. Deterministic off state.rng. */
function bossChaseStep(state: GameState, b: BossState, events: GameEvent[]): void {
  const targetStillValid = b.targetPlayerId !== undefined
    && state.players.some((p) => p.id === b.targetPlayerId && p.alive)
    && piecesOf(state, b.targetPlayerId).length > 0;
  const newTarget = !targetStillValid || b.chaseRoundsLeft === undefined || b.chaseRoundsLeft <= 0;
  if (newTarget) {
    // Only exclude the outgoing target when it's a deliberate switch (still alive with
    // pieces on the board) — if it's gone/eliminated there's nothing to exclude.
    b.targetPlayerId = pickChaseTarget(state, targetStillValid ? b.targetPlayerId : undefined);
    b.chaseRoundsLeft = randInt(state.rng, BOSS_CHASE_ROUNDS_MIN, BOSS_CHASE_ROUNDS_MAX);
  }
  if (!b.targetPlayerId) return;
  b.chaseRoundsLeft!--;

  const targets = piecesOf(state, b.targetPlayerId);
  if (!targets.length) return;
  const centre = bossFootprintCenter(b);
  let nearest = targets[0];
  let bestDist = Infinity;
  for (const p of targets) {
    const d = Math.max(Math.abs(p.x - centre.x), Math.abs(p.y - centre.y));
    if (d < bestDist) { bestDist = d; nearest = p; }
  }

  const dx = Math.sign(nearest.x - centre.x);
  const dy = Math.sign(nearest.y - centre.y);
  const nx = Math.max(0, Math.min(state.width - BOSS_FOOTPRINT, b.cx + dx));
  const ny = Math.max(0, Math.min(state.height - BOSS_FOOTPRINT, b.cy + dy));

  if (nx !== b.cx || ny !== b.cy) {
    const oldTiles = bossTiles(b);
    b.cx = nx;
    b.cy = ny;
    const newTiles = bossTiles(b);
    const enteredTiles = newTiles.filter((t) => !oldTiles.some((o) => o.x === t.x && o.y === t.y));
    for (const t of newTiles) {
      const crushed = pieceAt(state, t.x, t.y);
      if (crushed) destroyPiece(state, crushed, "destroy", events);
      const orb = orbAt(state, t.x, t.y);
      if (orb) delete state.orbs[orb.id];
    }

    // Stomp: each newly-entered footprint tile permanently sinks by one level,
    // leaving a visible scar along Buu's chase trail (skips already-lowest tiles).
    const stomped: Vec2[] = [];
    for (const c of enteredTiles) {
      const t = tileAt(state, c.x, c.y);
      if (t.kind === TileKind.Hole || t.kind === TileKind.Scorched) continue;
      const ne = clampElevation(t.elevation - 1);
      if (ne !== t.elevation) {
        t.elevation = ne;
        stomped.push(c);
      }
    }

    events.push({ type: "tilesChanged", tiles: newTiles });
    if (stomped.length) events.push({ type: "tilesChanged", tiles: stomped });
    events.push({ type: "bossMoved", cx: b.cx, cy: b.cy, facingX: nearest.x, facingY: nearest.y, newTarget, stomped });
    return;
  }
  events.push({ type: "bossMoved", cx: b.cx, cy: b.cy, facingX: nearest.x, facingY: nearest.y, newTarget, stomped: [] });
}

/** Raise or lower a random 2×2..(BOSS_FOOTPRINT+1)² cluster (off the footprint) by one level. */
function bossTileWarp(state: GameState, b: BossState, events: GameEvent[]): void {
  const size = randInt(state.rng, 2, BOSS_FOOTPRINT + 1); // varies the warp cluster size
  const delta = pick(state.rng, [1, -1] as const);

  let cluster: Vec2[] | null = null;
  let centreX = b.cx;
  let centreY = b.cy;
  for (let attempt = 0; attempt < 12 && !cluster; attempt++) {
    const ox = randInt(state.rng, 0, state.width - size);
    const oy = randInt(state.rng, 0, state.height - size);
    const cells: Vec2[] = [];
    for (let dy = 0; dy < size; dy++) {
      for (let dx = 0; dx < size; dx++) {
        const x = ox + dx;
        const y = oy + dy;
        if (isBossTile(state, x, y)) continue; // never warp our own footprint
        const t = tileAt(state, x, y);
        if (t.kind === TileKind.Hole || t.kind === TileKind.Scorched) continue;
        cells.push({ x, y });
      }
    }
    if (cells.length) {
      cluster = cells;
      centreX = Math.round(ox + (size - 1) / 2);
      centreY = Math.round(oy + (size - 1) / 2);
    }
  }
  if (!cluster) return;

  const changed: Vec2[] = [];
  for (const c of cluster) {
    const t = tileAt(state, c.x, c.y);
    const ne = clampElevation(t.elevation + delta);
    if (ne !== t.elevation) {
      t.elevation = ne;
      changed.push(c);
    }
  }
  if (changed.length) events.push({ type: "tilesChanged", tiles: changed });
  // Always emit the cinematic so the beam fires even if every tile was already clamped.
  events.push({ type: "bossActed", action: "tiles", tiles: cluster, targetX: centreX, targetY: centreY });
}

/** Turn a random off-footprint Normal tile into permanent deadly lava. */
function bossLavaHazard(state: GameState, b: BossState, events: GameEvent[]): void {
  const candidates: Vec2[] = [];
  for (let y = 0; y < state.height; y++) {
    for (let x = 0; x < state.width; x++) {
      if (isBossTile(state, x, y)) continue;
      if (tileAt(state, x, y).kind !== TileKind.Normal) continue;
      candidates.push({ x, y });
    }
  }
  if (!candidates.length) return;
  const c = pick(state.rng, candidates);
  const t = tileAt(state, c.x, c.y);
  t.kind = TileKind.Lava;
  t.expiresPly = undefined; // no expiry → permanent (turn.ts only reverts lava with an expiry)
  events.push({ type: "tilesChanged", tiles: [c] });
  events.push({ type: "bossActed", action: "lava", tiles: [c], targetX: c.x, targetY: c.y });
}

/** Buu's ultimate: gathers a boiling orb of ki and fires exactly 3 blasts at random
 *  off-footprint tiles, instantly destroying any piece caught underneath (an artillery
 *  strike — it doesn't touch terrain). Deterministic off state.rng; targetX/Y is the
 *  centroid of the impact tiles, for the client to aim Buu's charge-up at. */
function bossKiBlastBarrage(state: GameState, b: BossState, events: GameEvent[]): void {
  const pool: Vec2[] = [];
  for (let y = 0; y < state.height; y++) {
    for (let x = 0; x < state.width; x++) {
      if (isBossTile(state, x, y)) continue;
      pool.push({ x, y });
    }
  }
  if (!pool.length) return;

  const targets: Vec2[] = [];
  for (let i = 0; i < 3 && pool.length; i++) {
    const idx = randInt(state.rng, 0, pool.length - 1);
    targets.push(pool.splice(idx, 1)[0]);
  }
  for (const t of targets) {
    const hit = pieceAt(state, t.x, t.y);
    if (hit) destroyPiece(state, hit, "destroy", events);
    // A ki blast strong enough to destroy a piece also wipes out any orb caught
    // underneath it — otherwise it's left floating on the scorched tile, an artifact
    // of an impact that should have vaporized it too (mirrors bossChaseStep's crush).
    const orb = orbAt(state, t.x, t.y);
    if (orb) delete state.orbs[orb.id];
  }

  const targetX = Math.round(targets.reduce((s, t) => s + t.x, 0) / targets.length);
  const targetY = Math.round(targets.reduce((s, t) => s + t.y, 0) / targets.length);
  events.push({ type: "bossActed", action: "kiblast", tiles: targets, targetX, targetY });
}
