import { describe, expect, it } from "vitest";
import { createGame, PowerId } from "@quadradius/shared";
import { buildClientState } from "../src/net";

function game() {
  return createGame(1, [{ id: "A", name: "A" }, { id: "B", name: "B" }]);
}
function aB(g: ReturnType<typeof game>) {
  return Object.values(g.pieces).find((p) => p.owner === "B")!;
}

describe("redaction", () => {
  it("hides invisible enemy pieces except on flicker rounds, but shows them to the owner", () => {
    const g = game();
    g.round = 1; // not a flicker round (round % 3 !== 0)
    const b = aB(g);
    b.flags.invisible = true;

    const a = buildClientState(g, "A");
    expect(a.pieces.find((p) => p.id === b.id)).toBeUndefined();
    const owner = buildClientState(g, "B");
    expect(owner.pieces.find((p) => p.id === b.id)).toBeDefined();

    g.round = 3; // flicker round
    expect(buildClientState(g, "A").pieces.find((p) => p.id === b.id)).toBeDefined();
  });

  it("reveals a bugged enemy's inventory only to the bugger", () => {
    const g = game();
    const b = aB(g);
    b.powers.push({ id: PowerId.Destroy });
    b.flags.bugged.push("A");

    const seen = buildClientState(g, "A").pieces.find((p) => p.id === b.id)!;
    expect(seen.powers).toBeDefined();
    expect(seen.powers!.some((p) => p.id === PowerId.Destroy)).toBe(true);
    expect(seen.carriesPower).toBeUndefined(); // full reveal, not just the bluff flag
  });
});
