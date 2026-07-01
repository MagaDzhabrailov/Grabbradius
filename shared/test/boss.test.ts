import { describe, expect, it } from "vitest";
import {
  BOSS_FOOTPRINT,
  BOSS_MAX_HP,
  ELEV_MIN,
  GamePhase,
  PowerId,
  applyIntent,
  bossCenter,
  createGame,
  defaultFlags,
  isBossTile,
  rcrVariant,
  runBossTurn,
} from "@quadradius/shared";
import type { GameEvent, GameState, Piece, PowerId as PowerIdT } from "@quadradius/shared";

// --- helpers ---------------------------------------------------------------

/** A Boss-Mode game: the "boss-core" map (4–6 players) spawns Majin Buu at centre. */
function bossGame(seed = 1, ids = ["A", "B", "C", "D"]): GameState {
  return createGame(seed, ids.map((id) => ({ id, name: id })), "boss-core", ids.length);
}

function put(s: GameState, id: string, owner: string, x: number, y: number, powers: PowerIdT[] = []): Piece {
  const p: Piece = { id, owner, x, y, powers: powers.map((pid) => ({ id: pid })), flags: defaultFlags() };
  s.pieces[id] = p;
  return p;
}

/** Reset the board to a controlled state with `A` to move (B kept alive so a single
 *  ram/ability doesn't end the match by elimination). */
function arena(seed = 1): { s: GameState; cx: number; cy: number } {
  const s = bossGame(seed);
  s.pieces = {};
  s.currentPlayerId = "A";
  s.movedThisTurn = false;
  put(s, "z", "B", 0, 0); // keep player B alive
  return { s, cx: s.boss!.cx, cy: s.boss!.cy };
}

// --- spawn ------------------------------------------------------------------

describe("boss spawn", () => {
  it("places Majin Buu on the centre footprint of the boss map at full HP", () => {
    const s = bossGame();
    expect(s.boss).toBeTruthy();
    const c = bossCenter(s.width, s.height);
    expect(s.boss!.cx).toBe(c.x);
    expect(s.boss!.cy).toBe(c.y);
    expect(s.boss!.hp).toBe(BOSS_MAX_HP);
    expect(s.boss!.maxHp).toBe(BOSS_MAX_HP);
    // No starting piece sits inside the reserved footprint.
    for (const p of Object.values(s.pieces)) expect(isBossTile(s, p.x, p.y)).toBe(false);
  });

  it("does NOT spawn a boss on a non-boss map", () => {
    const s = createGame(1, ["A", "B"].map((id) => ({ id, name: id })), "standard", 2);
    expect(s.boss).toBeUndefined();
  });
});

// --- damage vector A: ram ---------------------------------------------------

describe("boss ram", () => {
  it("sacrifices the rammer and deals 1 damage", () => {
    const { s, cx, cy } = arena();
    put(s, "a", "A", cx - 1, cy); // adjacent to the footprint edge tile (cx, cy)
    put(s, "a2", "A", 0, s.height - 1); // spare so A isn't eliminated
    expect(isBossTile(s, cx, cy)).toBe(true);

    const r = applyIntent(s, "A", { type: "move", pieceId: "a", x: cx, y: cy }, 0);
    expect(s.boss!.hp).toBe(BOSS_MAX_HP - 1);
    expect(s.pieces["a"]).toBeUndefined(); // the piece was sacrificed, did not relocate
    expect(r.events.some((e) => e.type === "bossDamaged")).toBe(true);
  });

  it("the killing blow ends the match and crowns the rammer", () => {
    const { s, cx, cy } = arena();
    s.boss!.hp = 1;
    put(s, "a", "A", cx - 1, cy);

    const r = applyIntent(s, "A", { type: "move", pieceId: "a", x: cx, y: cy }, 0);
    expect(s.phase).toBe(GamePhase.Ended);
    expect(s.winner).toBe("A");
    expect(s.boss).toBeUndefined(); // Buu is removed on defeat
    expect(r.events.some((e) => e.type === "bossDefeated")).toBe(true);
    expect(r.events.some((e) => e.type === "gameOver")).toBe(true);
  });
});

// --- damage vector B: offensive ability -------------------------------------

describe("boss ability damage", () => {
  it("an offensive ability whose area covers the footprint deals 1 damage", () => {
    const { s, cx, cy } = arena();
    // Kamikaze (radial) centred on a piece adjacent to the footprint overlaps a boss tile.
    const power = rcrVariant(PowerId.Kamikaze, "radial");
    put(s, "a", "A", cx - 1, cy, [power]);
    put(s, "a2", "A", 0, s.height - 1); // spare so A survives the kamikaze

    const r = applyIntent(s, "A", { type: "activatePower", pieceId: "a", power, target: { orientation: "radial" } }, 0);
    expect(r.error).toBeFalsy();
    expect(s.boss!.hp).toBe(BOSS_MAX_HP - 1);
    expect(r.events.some((e) => e.type === "bossDamaged")).toBe(true);
  });

  it("an offensive ability that misses the footprint does NOT damage Buu", () => {
    const { s } = arena();
    const power = rcrVariant(PowerId.Kamikaze, "radial");
    put(s, "a", "A", 0, 0, [power]); // far from centre
    const r = applyIntent(s, "A", { type: "activatePower", pieceId: "a", power, target: { orientation: "radial" } }, 0);
    expect(r.error).toBeFalsy();
    expect(s.boss!.hp).toBe(BOSS_MAX_HP);
  });
});

// --- boss AI ----------------------------------------------------------------

describe("boss mayhem", () => {
  it("acts movesPerRound times and is deterministic for a seed", () => {
    const run = (seed: number) => {
      const s = bossGame(seed);
      s.pieces = {};
      const events: GameEvent[] = [];
      runBossTurn(s, events);
      return events.filter((e) => e.type === "bossActed") as Extract<GameEvent, { type: "bossActed" }>[];
    };

    const a = run(7);
    expect(a.length).toBe(bossGame().boss!.movesPerRound);
    for (const e of a) expect(["tiles", "lava", "kiblast"].includes(e.action)).toBe(true);

    const b = run(7);
    expect(b.map((e) => e.action)).toEqual(a.map((e) => e.action)); // same seed → same chaos
  });

  it("only warps tiles off the footprint and turns lava tiles deadly", () => {
    const s = bossGame(3);
    s.pieces = {};
    const events: GameEvent[] = [];
    runBossTurn(s, events);
    for (const e of events) {
      if (e.type === "tilesChanged") {
        for (const t of e.tiles) expect(isBossTile(s, t.x, t.y)).toBe(false);
      }
    }
  });

  it("picks a chase target, steps the footprint toward it each round, and emits bossMoved", () => {
    const s = bossGame(5);
    s.pieces = {};
    const startCx = s.boss!.cx;
    const startCy = s.boss!.cy;
    put(s, "a", "A", 0, 0); // far corner — Buu should step toward the top-left each round

    // The footprint is BOSS_FOOTPRINT wide; the newly-entered column/row after a
    // step toward (0,0) is the leading edge at (startCx-1, startCy-1)..(startCx-1+size-1, ...).
    const before = new Map<string, number>();
    for (let y = 0; y < s.height; y++) {
      for (let x = 0; x < s.width; x++) before.set(`${x},${y}`, s.tiles[y * s.width + x].elevation);
    }

    const events: GameEvent[] = [];
    runBossTurn(s, events);

    expect(s.boss!.targetPlayerId).toBe("A");
    expect(s.boss!.chaseRoundsLeft).toBeGreaterThanOrEqual(0);
    const moved = events.find((e) => e.type === "bossMoved") as Extract<GameEvent, { type: "bossMoved" }> | undefined;
    expect(moved).toBeTruthy();
    // Buu started at the board centre; a step toward (0,0) moves both axes down by one.
    expect(s.boss!.cx).toBe(startCx - 1);
    expect(s.boss!.cy).toBe(startCy - 1);
    expect(moved!.cx).toBe(s.boss!.cx);
    expect(moved!.cy).toBe(s.boss!.cy);
    expect(moved!.facingX).toBe(0);
    expect(moved!.facingY).toBe(0);

    // Stomp: every tile newly covered by the footprint (i.e. inside the new
    // footprint but outside the old one) sank by 1 elevation (unless already clamped).
    const oldFootprint = new Set<string>();
    for (let y = startCy; y < startCy + BOSS_FOOTPRINT; y++) {
      for (let x = startCx; x < startCx + BOSS_FOOTPRINT; x++) oldFootprint.add(`${x},${y}`);
    }
    let sawEnteredTile = false;
    for (let y = s.boss!.cy; y < s.boss!.cy + BOSS_FOOTPRINT; y++) {
      for (let x = s.boss!.cx; x < s.boss!.cx + BOSS_FOOTPRINT; x++) {
        const key = `${x},${y}`;
        if (oldFootprint.has(key)) continue; // was already part of the footprint — no stomp
        sawEnteredTile = true;
        const prevElev = before.get(key)!;
        const expected = Math.max(ELEV_MIN, prevElev - 1);
        expect(s.tiles[y * s.width + x].elevation).toBe(expected);
      }
    }
    expect(sawEnteredTile).toBe(true);
  });

  it("keeps stalking the same target until chaseRoundsLeft runs out", () => {
    const s = bossGame(5);
    s.pieces = {};
    put(s, "a", "A", 0, 0);
    put(s, "b", "B", s.width - 1, s.height - 1);

    const events: GameEvent[] = [];
    runBossTurn(s, events);
    const firstTarget = s.boss!.targetPlayerId;
    const firstRoundsLeft = s.boss!.chaseRoundsLeft!;
    expect(firstTarget).toBeTruthy();

    if (firstRoundsLeft > 0) {
      runBossTurn(s, events);
      expect(s.boss!.targetPlayerId).toBe(firstTarget); // stays on target mid-chase
      expect(s.boss!.chaseRoundsLeft).toBe(firstRoundsLeft - 1);
    }
  });

  it("flags newTarget only on the round a chase target is (re)picked", () => {
    const s = bossGame(5);
    s.pieces = {};
    put(s, "a", "A", 0, 0);
    put(s, "b", "B", s.width - 1, s.height - 1);

    const firstEvents: GameEvent[] = [];
    runBossTurn(s, firstEvents);
    const firstMoved = firstEvents.find((e) => e.type === "bossMoved") as Extract<GameEvent, { type: "bossMoved" }> | undefined;
    expect(firstMoved?.newTarget).toBe(true);
    const firstRoundsLeft = s.boss!.chaseRoundsLeft!;

    if (firstRoundsLeft > 0) {
      const secondEvents: GameEvent[] = [];
      runBossTurn(s, secondEvents);
      const secondMoved = secondEvents.find((e) => e.type === "bossMoved") as Extract<GameEvent, { type: "bossMoved" }> | undefined;
      expect(secondMoved?.newTarget).toBe(false);
    }
  });
});
