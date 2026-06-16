import { describe, expect, it } from "vitest";
import {
  BOARD_SPECS,
  GAME_MAPS,
  MAP_BY_ID,
  mapsForCount,
  resolveBoard,
  sanitizeSelection,
  GamePhase,
  MAX_GROW,
  POWER_RESOLVERS,
  PowerId,
  TileKind,
  applyIntent,
  applyPickup,
  columnTiles,
  countPieces,
  createGame,
  defaultFlags,
  isLegalMove,
  legalMoves,
  radialTiles,
  rcrVariant,
  rowTiles,
  spawnOrbs,
  territoryControl,
  tileAt,
} from "@quadradius/shared";
import type { GameEvent, GameState, Piece, PowerId as PowerIdT } from "@quadradius/shared";

// --- helpers ---------------------------------------------------------------

function freshState(seed = 1, ids = ["A", "B"]): GameState {
  const s = createGame(seed, ids.map((id) => ({ id, name: id })));
  s.pieces = {};
  s.orbs = {};
  return s;
}

function put(s: GameState, id: string, owner: string, x: number, y: number, powers: PowerIdT[] = []): Piece {
  const p: Piece = { id, owner, x, y, powers: powers.map((pid) => ({ id: pid })), flags: defaultFlags() };
  s.pieces[id] = p;
  return p;
}

function activate(s: GameState, who: string, pieceId: string, power: PowerIdT, target: object) {
  return applyIntent(s, who, { type: "activatePower", pieceId, power, target }, 0);
}

// --- movement --------------------------------------------------------------

describe("movement", () => {
  it("allows 4 orthogonal moves on a flat open board", () => {
    const s = freshState();
    const p = put(s, "a", "A", 5, 4);
    expect(legalMoves(s, p)).toHaveLength(4);
  });

  it("allows 8 moves with Diagonal Move", () => {
    const s = freshState();
    const p = put(s, "a", "A", 5, 4);
    p.flags.diagonal = true;
    expect(legalMoves(s, p)).toHaveLength(8);
  });

  it("gates elevation: up at most 1, down any", () => {
    const s = freshState();
    const p = put(s, "a", "A", 5, 4);
    tileAt(s, 6, 4).elevation = 2; // +2 is a wall
    tileAt(s, 4, 4).elevation = -2; // down any is fine
    expect(isLegalMove(s, p, 6, 4)).toBe(false);
    expect(isLegalMove(s, p, 4, 4)).toBe(true);
    tileAt(s, 6, 4).elevation = 1; // +1 is allowed
    expect(isLegalMove(s, p, 6, 4)).toBe(true);
  });

  it("treats holes as impassable", () => {
    const s = freshState();
    const p = put(s, "a", "A", 5, 4);
    tileAt(s, 6, 4).kind = TileKind.Hole;
    expect(isLegalMove(s, p, 6, 4)).toBe(false);
  });

  it("captures enemies, is blocked by allies and Jump Proof", () => {
    const s = freshState();
    const p = put(s, "a", "A", 5, 4);
    put(s, "enemy", "B", 6, 4);
    put(s, "ally", "A", 4, 4);
    const jp = put(s, "jp", "B", 5, 5);
    jp.flags.jumpProof = true;
    expect(isLegalMove(s, p, 6, 4)).toBe(true); // capture
    expect(isLegalMove(s, p, 4, 4)).toBe(false); // ally
    expect(isLegalMove(s, p, 5, 5)).toBe(false); // jump proof
  });
});

// --- AoE selectors ---------------------------------------------------------

describe("aoe selectors", () => {
  it("row/column span the board and grow thickens them", () => {
    const s = freshState();
    const p = put(s, "a", "A", 5, 4);
    expect(rowTiles(s, p, 0)).toHaveLength(s.width);
    expect(rowTiles(s, p, 1)).toHaveLength(s.width * 3);
    expect(columnTiles(s, p, 0)).toHaveLength(s.height);
  });

  it("radial is 3x3 at grow 0 and clips at edges", () => {
    const s = freshState();
    expect(radialTiles(s, put(s, "c", "A", 5, 4), 0)).toHaveLength(9);
    expect(radialTiles(s, put(s, "e", "A", 0, 0), 0)).toHaveLength(4);
    expect(radialTiles(s, put(s, "g", "A", 5, 4), 1)).toHaveLength(25);
  });
});

// --- power resolvers -------------------------------------------------------

describe("power resolvers", () => {
  it("Teleport moves to an empty tile and rejects bad targets", () => {
    const s = freshState();
    const p = put(s, "a", "A", 5, 4);
    put(s, "b", "B", 1, 1);
    const events: GameEvent[] = [];
    expect(POWER_RESOLVERS[PowerId.Teleport]!({ state: s, piece: p, target: { x: 8, y: 6 }, now: 0, events })).toBeNull();
    expect(p.x).toBe(8);
    expect(p.y).toBe(6);
    expect(POWER_RESOLVERS[PowerId.Teleport]!({ state: s, piece: p, target: { x: 1, y: 1 }, now: 0, events })).toMatch(/occupied/i);
  });

  it("Raise/Lower changes an adjacent tile and clamps", () => {
    const s = freshState();
    const p = put(s, "a", "A", 5, 4);
    const ev: GameEvent[] = [];
    POWER_RESOLVERS[PowerId.RaiseLowerTile]!({ state: s, piece: p, target: { x: 5, y: 5, delta: 1 }, now: 0, events: ev });
    expect(tileAt(s, 5, 5).elevation).toBe(1);
    expect(POWER_RESOLVERS[PowerId.RaiseLowerTile]!({ state: s, piece: p, target: { x: 0, y: 0, delta: 1 }, now: 0, events: ev })).toMatch(/adjacent/i);
  });

  it("Wall (row) raises a whole row", () => {
    const s = freshState();
    const p = put(s, "a", "A", 5, 4);
    POWER_RESOLVERS[rcrVariant(PowerId.Wall, "row")]!({ state: s, piece: p, target: {}, now: 0, events: [] });
    for (let x = 0; x < s.width; x++) expect(tileAt(s, x, 4).elevation).toBe(1);
  });

  it("Destroy removes enemies in range (including Jump Proof) but not allies", () => {
    const s = freshState();
    const p = put(s, "a", "A", 5, 4);
    put(s, "e1", "B", 0, 4);
    const jp = put(s, "e2", "B", 9, 4);
    jp.flags.jumpProof = true;
    put(s, "ally", "A", 3, 4);
    POWER_RESOLVERS[rcrVariant(PowerId.Destroy, "row")]!({ state: s, piece: p, target: {}, now: 0, events: [] });
    expect(s.pieces["e1"]).toBeUndefined();
    expect(s.pieces["e2"]).toBeUndefined(); // powers bypass jump proof
    expect(s.pieces["ally"]).toBeDefined();
  });

  it("Acidic Blast kills enemies and leaves holes", () => {
    const s = freshState();
    const p = put(s, "a", "A", 5, 4);
    put(s, "e", "B", 5, 5);
    POWER_RESOLVERS[rcrVariant(PowerId.AcidicBlast, "radial")]!({ state: s, piece: p, target: {}, now: 0, events: [] });
    expect(s.pieces["e"]).toBeUndefined();
    expect(tileAt(s, 5, 5).kind).toBe(TileKind.Hole);
  });

  it("Multiply spawns a powerless allied piece", () => {
    const s = freshState();
    const p = put(s, "a", "A", 5, 4);
    const before = countPieces(s, "A");
    POWER_RESOLVERS[PowerId.Multiply]!({ state: s, piece: p, target: { x: 5, y: 5 }, now: 0, events: [] });
    expect(countPieces(s, "A")).toBe(before + 1);
  });

  it("applyPickup sets permanent flags and caps Grow", () => {
    const p: Piece = { id: "a", owner: "A", x: 0, y: 0, powers: [], flags: defaultFlags() };
    applyPickup(p, PowerId.DiagonalMove);
    applyPickup(p, PowerId.JumpProof);
    expect(p.flags.diagonal).toBe(true);
    expect(p.flags.jumpProof).toBe(true);
    for (let i = 0; i < 5; i++) applyPickup(p, PowerId.GrowQuadradius);
    expect(p.flags.growLevel).toBe(MAX_GROW);
  });
});

// --- game flow -------------------------------------------------------------

describe("game flow", () => {
  it("creates the right board and piece counts for 2 players", () => {
    const s = createGame(1, [{ id: "A", name: "A" }, { id: "B", name: "B" }]);
    expect(s.width).toBe(BOARD_SPECS[2].width);
    expect(s.phase).toBe(GamePhase.Playing);
    expect(countPieces(s, "A")).toBe(20);
    expect(countPieces(s, "B")).toBe(20);
    expect(s.currentPlayerId).toBe("A");
  });

  it("uses the 16x16 block layout for 5 players", () => {
    const ids = ["A", "B", "C", "D", "E"];
    const s = createGame(1, ids.map((id) => ({ id, name: id })));
    expect(s.width).toBe(16);
    expect(s.height).toBe(16);
    for (const id of ids) expect(countPieces(s, id)).toBe(12);
    const blockOf = (id: string) => Object.values(s.pieces).filter((p) => p.owner === id);
    // P1 top center (x6-9,y0-2), P3 right center (x13-15,y6-9), P5 bottom right (x11-14,y13-15)
    expect(blockOf("A").every((p) => p.x >= 6 && p.x <= 9 && p.y >= 0 && p.y <= 2)).toBe(true);
    expect(blockOf("C").every((p) => p.x >= 13 && p.x <= 15 && p.y >= 6 && p.y <= 9)).toBe(true);
    expect(blockOf("E").every((p) => p.x >= 11 && p.x <= 14 && p.y >= 13 && p.y <= 15)).toBe(true);
  });

  it("builds the compact 10x10 / 5-player map with fewer pieces", () => {
    const ids = ["A", "B", "C", "D", "E"];
    const s = createGame(1, ids.map((id) => ({ id, name: id })), "compact", 5);
    expect(s.width).toBe(10);
    expect(s.height).toBe(10);
    for (const id of ids) expect(countPieces(s, id)).toBe(6);
    // Every starting piece sits inside the 10x10 board.
    for (const p of Object.values(s.pieces)) {
      expect(p.x).toBeGreaterThanOrEqual(0);
      expect(p.x).toBeLessThan(10);
      expect(p.y).toBeGreaterThanOrEqual(0);
      expect(p.y).toBeLessThan(10);
    }
  });

  it("resolves the Standard map per chosen player count", () => {
    const ids = ["A", "B", "C"];
    const s = createGame(1, ids.map((id) => ({ id, name: id })), "standard", 3);
    expect(s.width).toBe(BOARD_SPECS[3].width);
    expect(s.height).toBe(BOARD_SPECS[3].height);
    for (const id of ids) expect(countPieces(s, id)).toBe(BOARD_SPECS[3].piecesPerPlayer);
  });

  it("rejects out-of-turn actions and auto-ends the turn on a move", () => {
    const s = createGame(1, [{ id: "A", name: "A" }, { id: "B", name: "B" }]);
    const aPiece = Object.values(s.pieces).find((p) => p.owner === "A" && p.y === 1)!;
    expect(applyIntent(s, "B", { type: "move", pieceId: aPiece.id, x: aPiece.x, y: 2 }, 0).error).toMatch(/turn/i);
    const res = applyIntent(s, "A", { type: "move", pieceId: aPiece.id, x: aPiece.x, y: 2 }, 0);
    expect(res.error).toBeUndefined();
    expect(s.currentPlayerId).toBe("B"); // moving ends the turn
  });

  it("eliminates a player on losing their last piece and declares a winner", () => {
    const s = freshState();
    put(s, "a", "A", 5, 4);
    put(s, "b", "B", 5, 5);
    const res = applyIntent(s, "A", { type: "move", pieceId: "a", x: 5, y: 5 }, 0);
    expect(res.error).toBeUndefined();
    expect(s.phase).toBe(GamePhase.Ended);
    expect(s.winner).toBe("A");
  });

  it("lets a power win the game", () => {
    const s = freshState();
    put(s, "a", "A", 5, 4, [rcrVariant(PowerId.Destroy, "row")]);
    put(s, "b", "B", 0, 4);
    const res = activate(s, "A", "a", rcrVariant(PowerId.Destroy, "row"), {});
    expect(res.error).toBeUndefined();
    expect(s.phase).toBe(GamePhase.Ended);
    expect(s.winner).toBe("A");
  });

  it("EMP disables an enemy piece for exactly one of its turns", () => {
    const s = freshState();
    put(s, "a", "A", 5, 4, [rcrVariant(PowerId.EmpShock, "radial")]);
    put(s, "b1", "B", 5, 3);
    put(s, "b2", "B", 1, 1);
    activate(s, "A", "a", rcrVariant(PowerId.EmpShock, "radial"), {});
    expect(s.pieces["b1"].flags.disabledForTurns).toBe(1);

    applyIntent(s, "A", { type: "endTurn" }, 0);
    expect(s.currentPlayerId).toBe("B");
    expect(legalMoves(s, s.pieces["b1"])).toHaveLength(0);
    expect(applyIntent(s, "B", { type: "move", pieceId: "b1", x: 5, y: 2 }, 0).error).toMatch(/disabled/i);

    applyIntent(s, "B", { type: "move", pieceId: "b2", x: 1, y: 2 }, 0); // ends B's turn
    expect(s.pieces["b1"].flags.disabledForTurns).toBe(0);
    expect(s.currentPlayerId).toBe("A");
  });

  it("resign hands the win to the last player standing", () => {
    const s = freshState();
    put(s, "a", "A", 5, 4);
    put(s, "b", "B", 5, 5);
    const res = applyIntent(s, "B", { type: "resign" }, 0); // B resigns on A's turn
    expect(res.error).toBeUndefined();
    expect(s.winner).toBe("A");
  });
});

// --- map catalog -----------------------------------------------------------

describe("map catalog", () => {
  it("offers Standard at every count and Compact only at 5", () => {
    const at5 = mapsForCount(5).map((m) => m.id);
    expect(at5).toContain("standard");
    expect(at5).toContain("compact");
    const at2 = mapsForCount(2).map((m) => m.id);
    expect(at2).toContain("standard");
    expect(at2).not.toContain("compact"); // compact is 5-player only
  });

  it("resolveBoard falls back to the Standard board for an unknown map", () => {
    const board = resolveBoard("nope-not-real", 4);
    expect(board.width).toBe(BOARD_SPECS[4].width);
    expect(board.height).toBe(BOARD_SPECS[4].height);
  });

  it("sanitizeSelection clamps invalid pairs to a startable map + count", () => {
    // Compact can't host 3 players → count clamps into its supported set (5).
    expect(sanitizeSelection("compact", 3)).toEqual({ mapId: "compact", count: 5 });
    // Coming-soon / unknown maps fall back to Standard.
    expect(sanitizeSelection("boss-core", 5).mapId).toBe("standard");
    expect(sanitizeSelection("ghost", 4)).toEqual({ mapId: "standard", count: 4 });
  });

  it("marks placeholder maps as coming soon (not startable)", () => {
    const boss = MAP_BY_ID["boss-core"];
    expect(boss.comingSoon).toBe(true);
    expect(GAME_MAPS.some((m) => m.category === "boss")).toBe(true);
  });
});

// --- orbs ------------------------------------------------------------------

describe("orbs", () => {
  it("spawns deterministically for a given seed", () => {
    const a = createGame(42, [{ id: "A", name: "A" }, { id: "B", name: "B" }]);
    const b = createGame(42, [{ id: "A", name: "A" }, { id: "B", name: "B" }]);
    spawnOrbs(a, []);
    spawnOrbs(b, []);
    const pos = (s: GameState) => Object.values(s.orbs).map((o) => `${o.x},${o.y}`).sort();
    expect(pos(a)).toEqual(pos(b));
    expect(pos(a).length).toBeGreaterThan(0);
  });

  it("computes per-player territory control", () => {
    const s = createGame(1, [{ id: "A", name: "A" }, { id: "B", name: "B" }]);
    const c = territoryControl(s);
    expect(c["A"]).toBeGreaterThan(0);
    expect(c["B"]).toBeGreaterThan(0);
  });
});
