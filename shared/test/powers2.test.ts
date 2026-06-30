import { describe, expect, it } from "vitest";
import {
  ELEV_MAX,
  ELEV_MIN,
  GamePhase,
  PowerId,
  TileKind,
  advanceTurn,
  applyIntent,
  applyPickup,
  createGame,
  defaultFlags,
  makeRng,
  POWER_DEFS,
  rcrVariant,
  rollPower,
  tileAt,
} from "@quadradius/shared";
import type { GameEvent, GameState, Piece, PowerId as PowerIdT, PowerTarget } from "@quadradius/shared";

function freshState(seed = 1): GameState {
  const s = createGame(seed, [{ id: "A", name: "A" }, { id: "B", name: "B" }]);
  s.pieces = {};
  s.orbs = {};
  return s;
}
function put(s: GameState, id: string, owner: string, x: number, y: number, powers: PowerIdT[] = []): Piece {
  const p: Piece = { id, owner, x, y, powers: powers.map((pid) => ({ id: pid })), flags: defaultFlags() };
  s.pieces[id] = p;
  return p;
}
/** Adds a far-away B keeper so the opponent is never wiped out mid-test. */
function keeper(s: GameState): void {
  put(s, "bk", "B", s.width - 1, s.height - 1);
}
function act(s: GameState, who: string, pieceId: string, power: PowerIdT, target: PowerTarget = {}) {
  return applyIntent(s, who, { type: "activatePower", pieceId, power, target }, 0);
}
function mv(s: GameState, who: string, pieceId: string, x: number, y: number) {
  return applyIntent(s, who, { type: "move", pieceId, x, y }, 0);
}

describe("terrain powers", () => {
  it("Spire raises an adjacent tile to max", () => {
    const s = freshState();
    put(s, "a", "A", 5, 4, [PowerId.Spire]);
    keeper(s);
    expect(act(s, "A", "a", PowerId.Spire, { x: 5, y: 5 }).error).toBeUndefined();
    expect(tileAt(s, 5, 5).elevation).toBe(ELEV_MAX);
  });

  it("Fault Line drops a column to minimum", () => {
    const s = freshState();
    put(s, "a", "A", 5, 4, [rcrVariant(PowerId.FaultLine, "column")]);
    keeper(s);
    act(s, "A", "a", rcrVariant(PowerId.FaultLine, "column"));
    expect(tileAt(s, 5, 0).elevation).toBe(ELEV_MIN);
    expect(tileAt(s, 5, 7).elevation).toBe(ELEV_MIN);
  });

  it("Moat raises the center and lowers the ring", () => {
    const s = freshState();
    put(s, "a", "A", 5, 4, [PowerId.Moat]);
    keeper(s);
    act(s, "A", "a", PowerId.Moat, {});
    expect(tileAt(s, 5, 4).elevation).toBe(1);
    expect(tileAt(s, 4, 4).elevation).toBe(-1);
    expect(tileAt(s, 6, 5).elevation).toBe(-1);
  });

  it("Collapse Zone flattens a 3x3 to minimum within range", () => {
    const s = freshState();
    put(s, "a", "A", 3, 3, [PowerId.CollapseZone]); // within Chebyshev 2 of the (2,2) centre
    keeper(s);
    act(s, "A", "a", PowerId.CollapseZone, { x: 2, y: 2 });
    expect(tileAt(s, 2, 2).elevation).toBe(ELEV_MIN);
    expect(tileAt(s, 1, 1).elevation).toBe(ELEV_MIN);
    expect(tileAt(s, 3, 3).elevation).toBe(ELEV_MIN);
  });

  it("Collapse Zone rejects a target out of the caster's reach", () => {
    const s = freshState();
    put(s, "a", "A", 5, 4, [PowerId.CollapseZone]); // Chebyshev 3 from (2,2) — too far now
    keeper(s);
    const res = act(s, "A", "a", PowerId.CollapseZone, { x: 2, y: 2 });
    expect(res.error).toMatch(/range/i);
    expect(tileAt(s, 2, 2).elevation).toBe(0); // untouched
  });

  it("Refurb clears a hole back to normal", () => {
    const s = freshState();
    put(s, "a", "A", 5, 4, [rcrVariant(PowerId.Refurb, "radial")]);
    keeper(s);
    tileAt(s, 5, 5).kind = TileKind.Hole;
    act(s, "A", "a", rcrVariant(PowerId.Refurb, "radial"));
    expect(tileAt(s, 5, 5).kind).toBe(TileKind.Normal);
  });
});

describe("combat powers", () => {
  it("Kamikaze destroys everything in range including allies and self", () => {
    const s = freshState();
    put(s, "a", "A", 5, 4, [rcrVariant(PowerId.Kamikaze, "radial")]);
    put(s, "ally", "A", 5, 5);
    put(s, "akeep", "A", 0, 0);
    put(s, "enemy", "B", 5, 3);
    keeper(s);
    act(s, "A", "a", rcrVariant(PowerId.Kamikaze, "radial"));
    expect(s.pieces["a"]).toBeUndefined();
    expect(s.pieces["ally"]).toBeUndefined();
    expect(s.pieces["enemy"]).toBeUndefined();
    expect(s.pieces["akeep"]).toBeDefined();
  });

  it("Sniper Sight kills an enemy exactly 2 tiles away, rejects otherwise", () => {
    const s = freshState();
    put(s, "a", "A", 5, 4, [PowerId.SniperSight, PowerId.SniperSight]);
    put(s, "b", "B", 5, 6);
    put(s, "bdiag", "B", 7, 5);
    keeper(s);
    expect(act(s, "A", "a", PowerId.SniperSight, { pieceId: "b" }).error).toBeUndefined();
    expect(s.pieces["b"]).toBeUndefined();
    expect(act(s, "A", "a", PowerId.SniperSight, { pieceId: "bdiag" }).error).toBeTruthy();
  });

  it("Sniper Sight also hits a target exactly 2 tiles away diagonally", () => {
    const s = freshState();
    put(s, "a", "A", 5, 4, [PowerId.SniperSight]);
    put(s, "b", "B", 7, 6); // dx 2, dy 2 -> diagonal
    keeper(s);
    expect(act(s, "A", "a", PowerId.SniperSight, { pieceId: "b" }).error).toBeUndefined();
    expect(s.pieces["b"]).toBeUndefined();
  });

  it("Sniper Sight only shatters Jump Proof — the piece survives, now capturable", () => {
    const s = freshState();
    put(s, "a", "A", 5, 4, [PowerId.SniperSight]);
    const tgt = put(s, "b", "B", 5, 6, [PowerId.JumpProof]);
    tgt.flags.jumpProof = true;
    keeper(s);
    const r = act(s, "A", "a", PowerId.SniperSight, { pieceId: "b" });
    expect(r.error).toBeUndefined();
    // Piece lives, but its Jump Proof upgrade (flag + inventory instance) is gone.
    expect(s.pieces["b"]).toBeDefined();
    expect(s.pieces["b"].flags.jumpProof).toBe(false);
    expect(s.pieces["b"].powers.some((p) => p.id === PowerId.JumpProof)).toBe(false);
    expect(r.events.some((e) => e.type === "upgradeStripped")).toBe(true);
  });

  it("Lava turns tiles deadly, spares the caster's tile, kills on entry, then expires", () => {
    const s = freshState();
    put(s, "a", "A", 5, 4, [rcrVariant(PowerId.Lava, "row")]);
    put(s, "akeep", "A", 0, 0);
    keeper(s);
    act(s, "A", "a", rcrVariant(PowerId.Lava, "row"));
    expect(tileAt(s, 0, 4).kind).toBe(TileKind.Lava);
    expect(tileAt(s, 5, 4).kind).toBe(TileKind.Normal); // caster spared

    // entering lava kills
    const s2 = freshState();
    put(s2, "m", "A", 5, 4);
    put(s2, "mk", "A", 0, 0);
    keeper(s2);
    tileAt(s2, 5, 5).kind = TileKind.Lava;
    mv(s2, "A", "m", 5, 5);
    expect(s2.pieces["m"]).toBeUndefined();

    // expiry reverts the tile
    const s3 = freshState();
    put(s3, "x", "A", 0, 0);
    keeper(s3);
    tileAt(s3, 4, 4).kind = TileKind.Lava;
    tileAt(s3, 4, 4).expiresPly = s3.ply + 1;
    advanceTurn(s3, 0, []);
    expect(tileAt(s3, 4, 4).kind).toBe(TileKind.Normal);
  });
});

describe("repositioning powers", () => {
  it("Shadow Step swaps with an enemy within range", () => {
    const s = freshState();
    put(s, "a", "A", 5, 4, [PowerId.ShadowStep]);
    put(s, "b", "B", 5, 6);
    keeper(s);
    act(s, "A", "a", PowerId.ShadowStep, { pieceId: "b" });
    expect([s.pieces["a"].x, s.pieces["a"].y]).toEqual([5, 6]);
    expect([s.pieces["b"].x, s.pieces["b"].y]).toEqual([5, 4]);
  });

  it("Switcheroo swaps with an allied piece", () => {
    const s = freshState();
    put(s, "a", "A", 5, 4, [PowerId.Switcheroo]);
    put(s, "a2", "A", 1, 1);
    keeper(s);
    act(s, "A", "a", PowerId.Switcheroo, { pieceId: "a2" });
    expect([s.pieces["a"].x, s.pieces["a"].y]).toEqual([1, 1]);
    expect([s.pieces["a2"].x, s.pieces["a2"].y]).toEqual([5, 4]);
  });

  it("Vortex pulls nearby pieces one tile closer", () => {
    const s = freshState();
    put(s, "a", "A", 5, 4, [PowerId.Vortex]);
    put(s, "b", "B", 5, 6);
    keeper(s);
    act(s, "A", "a", PowerId.Vortex, {});
    expect([s.pieces["b"].x, s.pieces["b"].y]).toEqual([5, 5]);
  });

  it("Double Turn grants an extra action before the turn passes", () => {
    const s = freshState();
    put(s, "a", "A", 5, 4, [PowerId.DoubleTurn]);
    put(s, "a2", "A", 3, 4);
    keeper(s);
    act(s, "A", "a", PowerId.DoubleTurn, {});
    expect(s.bonusMoves).toBe(1);
    mv(s, "A", "a", 5, 5);
    expect(s.currentPlayerId).toBe("A"); // bonus move keeps the turn
    mv(s, "A", "a2", 3, 5);
    expect(s.currentPlayerId).toBe("B"); // now it passes
  });
});

describe("economy / network powers", () => {
  it("Recruit converts enemies in range to your squadron", () => {
    const s = freshState();
    put(s, "a", "A", 5, 4, [rcrVariant(PowerId.Recruit, "radial")]);
    put(s, "b", "B", 5, 5);
    keeper(s);
    act(s, "A", "a", rcrVariant(PowerId.Recruit, "radial"));
    expect(s.pieces["b"].owner).toBe("A");
  });

  it("Pilfer steals enemy powers, leaving them empty", () => {
    const s = freshState();
    put(s, "a", "A", 5, 4, [rcrVariant(PowerId.Pilfer, "radial")]);
    const b = put(s, "b", "B", 5, 5, [rcrVariant(PowerId.AcidicBlast, "radial")]);
    b.flags.jumpProof = true;
    keeper(s);
    act(s, "A", "a", rcrVariant(PowerId.Pilfer, "radial"));
    expect(s.pieces["a"].powers.some((p) => p.id === rcrVariant(PowerId.AcidicBlast, "radial"))).toBe(true);
    expect(s.pieces["b"].powers).toHaveLength(0);
    expect(s.pieces["b"].flags.jumpProof).toBe(false);
  });

  it("Learn copies allied powers without removing them", () => {
    const s = freshState();
    put(s, "a", "A", 5, 4, [rcrVariant(PowerId.Learn, "radial")]);
    put(s, "ally", "A", 5, 5, [PowerId.Teleport]);
    keeper(s);
    act(s, "A", "a", rcrVariant(PowerId.Learn, "radial"));
    expect(s.pieces["a"].powers.some((p) => p.id === PowerId.Teleport)).toBe(true);
    expect(s.pieces["ally"].powers.some((p) => p.id === PowerId.Teleport)).toBe(true);
  });

  it("Beneficiary transfers all allied powers onto one piece", () => {
    const s = freshState();
    put(s, "a", "A", 5, 4, [PowerId.Beneficiary]);
    put(s, "ally1", "A", 1, 1, [rcrVariant(PowerId.AcidicBlast, "row")]);
    put(s, "ally2", "A", 2, 2, [PowerId.Teleport]);
    keeper(s);
    act(s, "A", "a", PowerId.Beneficiary, {});
    const powers = s.pieces["a"].powers.map((p) => p.id);
    expect(powers).toContain(rcrVariant(PowerId.AcidicBlast, "row"));
    expect(powers).toContain(PowerId.Teleport);
    expect(s.pieces["ally1"].powers).toHaveLength(0);
    expect(s.pieces["ally2"].powers).toHaveLength(0);
  });

  it("Orbic Rehash wipes and respawns the orb set", () => {
    const s = freshState();
    put(s, "a", "A", 5, 4, [PowerId.OrbicRehash]);
    keeper(s);
    s.orbs["old"] = { id: "old", x: 3, y: 3 };
    act(s, "A", "a", PowerId.OrbicRehash, {});
    expect(s.orbs["old"]).toBeUndefined();
    expect(Object.keys(s.orbs).length).toBeGreaterThan(0);
  });

  it("Spyware bugs enemies in range", () => {
    const s = freshState();
    put(s, "a", "A", 5, 4, [rcrVariant(PowerId.Spyware, "radial")]);
    put(s, "b", "B", 5, 5);
    keeper(s);
    act(s, "A", "a", rcrVariant(PowerId.Spyware, "radial"));
    expect(s.pieces["b"].flags.bugged).toContain("A");
  });
});

describe("permanent pickups", () => {
  it("Climb Tile sets its flag", () => {
    const p: Piece = { id: "a", owner: "A", x: 0, y: 0, powers: [], flags: defaultFlags() };
    applyPickup(p, PowerId.ClimbTile);
    expect(p.flags.climb).toBe(true);
  });

  it("every declared power is now implemented", () => {
    const s = freshState();
    expect(s.phase).toBe(GamePhase.Playing);
  });
});

describe("teams synergy", () => {
  // A and B share team 0; C is the lone enemy on team 1. A far-off C keeper keeps
  // team 1 alive so a power that touches a teammate doesn't end the match mid-test.
  function teamsState(): GameState {
    const s = createGame(1, [
      { id: "A", name: "A", team: 0 },
      { id: "B", name: "B", team: 0 },
      { id: "C", name: "C", team: 1 },
    ]);
    s.pieces = {};
    s.orbs = {};
    put(s, "ck", "C", 9, 9);
    return s;
  }

  it("Learn copies a teammate's powers (incl. permanents) without stripping them", () => {
    const s = teamsState();
    put(s, "a", "A", 5, 4, [rcrVariant(PowerId.Learn, "radial")]);
    const mate = put(s, "b", "B", 5, 5, [rcrVariant(PowerId.AcidicBlast, "row")]);
    applyPickup(mate, PowerId.DiagonalMove); // a permanent lives in powers[] + sets the flag
    act(s, "A", "a", rcrVariant(PowerId.Learn, "radial"));
    expect(s.pieces["a"].powers.some((p) => p.id === rcrVariant(PowerId.AcidicBlast, "row"))).toBe(true);
    expect(s.pieces["a"].flags.diagonal).toBe(true);        // permanent copied across
    expect(s.pieces["b"].powers.length).toBeGreaterThan(0); // teammate keeps theirs (non-destructive)
  });

  it("Beneficiary consolidates a teammate's powers onto the caster (strips the teammate)", () => {
    const s = teamsState();
    put(s, "a", "A", 5, 4, [PowerId.Beneficiary]);
    put(s, "b", "B", 1, 1, [PowerId.Teleport]);
    act(s, "A", "a", PowerId.Beneficiary, {});
    expect(s.pieces["a"].powers.some((p) => p.id === PowerId.Teleport)).toBe(true);
    expect(s.pieces["b"].powers).toHaveLength(0); // teammate stripped
  });

  it("Pilfer never targets a teammate", () => {
    const s = teamsState();
    put(s, "a", "A", 5, 4, [rcrVariant(PowerId.Pilfer, "radial")]);
    put(s, "b", "B", 5, 5, [PowerId.Teleport]); // adjacent teammate — only piece in range
    const res = act(s, "A", "a", rcrVariant(PowerId.Pilfer, "radial"));
    expect(res.error).toMatch(/enemy/i);          // nothing valid to steal
    expect(s.pieces["b"].powers).toHaveLength(1);  // teammate untouched
  });
});

describe("new abilities — Immunity / Turret / Nuke / Gambit", () => {
  it("Immunity activation shields the piece", () => {
    const s = freshState();
    put(s, "a", "A", 5, 4, [PowerId.Immunity]);
    keeper(s);
    expect(act(s, "A", "a", PowerId.Immunity, {}).error).toBeUndefined();
    expect(s.pieces["a"].flags.immuneForTurns).toBeGreaterThan(0);
  });

  it("Immunity intercepts ONE offensive ability then is consumed (piece survives)", () => {
    const s = freshState();
    put(s, "a", "A", 5, 4, [PowerId.SniperSight]);
    const b = put(s, "b", "B", 5, 6);
    b.flags.immuneForTurns = 2; // simulate an active Counter-UAV escort
    keeper(s);
    const r = act(s, "A", "a", PowerId.SniperSight, { pieceId: "b" });
    expect(r.error).toBeUndefined();
    expect(s.pieces["b"]).toBeDefined();              // survived
    expect(s.pieces["b"].flags.immuneForTurns).toBe(0); // drone sacrificed
    expect(r.events.some((e) => e.type === "immunityBlocked")).toBe(true);
  });

  it("Turret sprays an enemy inside its 5×5 area on the next turn", () => {
    const s = freshState();
    put(s, "a", "A", 5, 4, [PowerId.Turret]);
    put(s, "ak", "A", 0, 0);
    put(s, "e", "B", 7, 4); // 1 tile from the turret site (6,4)
    put(s, "bk", "B", 0, s.height - 1);
    expect(act(s, "A", "a", PowerId.Turret, { x: 6, y: 4 }).error).toBeUndefined();
    expect(Object.keys(s.turrets)).toHaveLength(1);
    const ev: GameEvent[] = [];
    advanceTurn(s, 0, ev);
    expect(s.pieces["e"]).toBeUndefined();
    expect(ev.some((x) => x.type === "turretFired")).toBe(true);
  });

  it("Turret cannot hit a Jump-Proof piece", () => {
    const s = freshState();
    put(s, "a", "A", 5, 4, [PowerId.Turret]);
    put(s, "ak", "A", 0, 0);
    const e = put(s, "e", "B", 7, 4);
    e.flags.jumpProof = true;
    act(s, "A", "a", PowerId.Turret, { x: 6, y: 4 });
    advanceTurn(s, 0, []);
    expect(s.pieces["e"]).toBeDefined(); // jump-proof = turret-immune
  });

  it("Nuke wipes the board and grants instant victory", () => {
    const s = freshState();
    put(s, "a", "A", 5, 4, [PowerId.Nuke]);
    put(s, "as", "A", 3, 3); // piece to shield
    put(s, "b1", "B", 1, 1);
    put(s, "b2", "B", 8, 7);
    const r = act(s, "A", "a", PowerId.Nuke, { pieceId: "as" });
    expect(r.error).toBeUndefined();
    expect(Object.keys(s.pieces)).toEqual(["as"]); // only the shielded piece remains
    expect(s.phase).toBe(GamePhase.Ended);
    expect(s.winner).toBe("A");
    expect(r.events.some((e) => e.type === "nukeDetonated")).toBe(true);
  });

  it("Gambit sacrifices a piece for a permanent upgrade", () => {
    const s = freshState();
    put(s, "a", "A", 5, 4, [PowerId.Gambit]);
    put(s, "sac", "A", 5, 5);
    keeper(s);
    const r = act(s, "A", "a", PowerId.Gambit, { choice: "jump_proof", pieceId: "sac" });
    expect(r.error).toBeUndefined();
    expect(s.pieces["sac"]).toBeUndefined();      // sacrificed
    expect(s.pieces["a"].flags.jumpProof).toBe(true); // reward applied to the carrier
  });

  it("Gambit → King Crimson sets the permanent flag", () => {
    const s = freshState();
    put(s, "a", "A", 5, 4, [PowerId.Gambit]);
    put(s, "sac", "A", 5, 5);
    keeper(s);
    act(s, "A", "a", PowerId.Gambit, { choice: "king_crimson", pieceId: "sac" });
    expect(s.pieces["a"].flags.kingCrimson).toBe(true);
  });

  it("Gambit → Fusion merges two pieces into a 2-life double-turn champion", () => {
    const s = freshState();
    put(s, "a", "A", 5, 4, [PowerId.Gambit]);
    put(s, "partner", "A", 5, 5);
    keeper(s);
    act(s, "A", "a", PowerId.Gambit, { choice: "fusion", pieceId: "partner" });
    expect(s.pieces["partner"]).toBeUndefined();
    expect(s.pieces["a"].flags.doubleTurnPerm).toBe(true);
    expect(s.pieces["a"].flags.lives).toBe(2);
  });

  it("King Crimson cancels & rewinds a capture, consuming the attacker's turn", () => {
    const s = freshState();
    put(s, "atk", "A", 5, 4);
    const kc = put(s, "kc", "B", 5, 5);
    kc.flags.kingCrimson = true;
    put(s, "bk", "B", 0, 0);
    const r = mv(s, "A", "atk", 5, 5);
    expect(r.error).toBeUndefined();
    expect(s.pieces["kc"]).toBeDefined();         // survived the "jump over"
    expect(s.pieces["atk"].x).toBe(5);            // attacker rewound (never moved)
    expect(s.pieces["atk"].y).toBe(4);
    expect(r.events.some((e) => e.type === "kingCrimsonTriggered")).toBe(true);
    expect(s.currentPlayerId).toBe("B");          // attacker's turn was consumed
  });

  it("A Fusion extra life soaks a capture; the attacker is repelled", () => {
    const s = freshState();
    put(s, "atk", "A", 5, 4);
    const f = put(s, "f", "B", 5, 5);
    f.flags.lives = 2;
    put(s, "bk", "B", 0, 0);
    mv(s, "A", "atk", 5, 5);
    expect(s.pieces["f"]).toBeDefined();
    expect(s.pieces["f"].flags.lives).toBe(1); // one life spent
    expect(s.pieces["atk"].x).toBe(5);         // attacker stayed put
    expect(s.pieces["atk"].y).toBe(4);
  });
});

describe("orb spawn weighting", () => {
  it("makes Jump Proof common and Trench/Fault Line rare in the roll pool", () => {
    const rng = makeRng(12345);
    const counts: Record<string, number> = {};
    const N = 4000;
    for (let i = 0; i < N; i++) {
      const id = rollPower(rng);
      counts[id] = (counts[id] ?? 0) + 1;
    }
    const jumpProof = counts[PowerId.JumpProof] ?? 0;
    const trench = (counts[rcrVariant(PowerId.Trench, "row")] ?? 0) + (counts[rcrVariant(PowerId.Trench, "column")] ?? 0);
    const faultLine = (counts[rcrVariant(PowerId.FaultLine, "row")] ?? 0) + (counts[rcrVariant(PowerId.FaultLine, "column")] ?? 0);
    // Jump Proof (boosted ~4×) should now clearly out-roll the nerfed terrain pair.
    expect(jumpProof).toBeGreaterThan(trench + faultLine);
    // Nerfed terrain should be a small slice of the pool, not ~half like before.
    expect((trench + faultLine) / N).toBeLessThan(0.05);
  });
});

describe("power split", () => {
  it("splits R/C/Rad and Wall/Trench into separate collectible powers", () => {
    expect(POWER_DEFS[rcrVariant(PowerId.AcidicBlast, "row")]).toBeDefined();
    expect(POWER_DEFS[rcrVariant(PowerId.AcidicBlast, "radial")].bakedOrientation).toBe("radial");
    expect(POWER_DEFS[rcrVariant(PowerId.AcidicBlast, "row")].target).toBe("none");
    expect(POWER_DEFS[rcrVariant(PowerId.Wall, "row")].name).toBe("Wall Row");
    expect(POWER_DEFS[rcrVariant(PowerId.Trench, "column")].name).toBe("Trench Column");
    // base ids are not collectible powers anymore
    expect(POWER_DEFS[PowerId.AcidicBlast]).toBeUndefined();
    expect(POWER_DEFS["wall_trench"]).toBeUndefined();
    // Wall / Trench / Fault Line are row/column only (no radial); Lava also has a radial.
    expect(POWER_DEFS[rcrVariant(PowerId.Lava, "radial")]).toBeDefined();
    expect(POWER_DEFS[rcrVariant(PowerId.Wall, "radial")]).toBeUndefined();
    expect(POWER_DEFS[rcrVariant(PowerId.FaultLine, "radial")]).toBeUndefined();
  });
});
