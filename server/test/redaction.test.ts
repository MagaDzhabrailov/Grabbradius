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
  it("reveals a bugged enemy's inventory only to the bugger", () => {
    const g = game();
    const b = aB(g);
    b.powers.push({ id: PowerId.Teleport });
    b.flags.bugged.push("A");

    const seen = buildClientState(g, "A").pieces.find((p) => p.id === b.id)!;
    expect(seen.powers).toBeDefined();
    expect(seen.powers!.some((p) => p.id === PowerId.Teleport)).toBe(true);
    expect(seen.carriesPower).toBeUndefined(); // full reveal, not just the bluff flag
  });
});
