import { describe, expect, it } from "vitest";
import { Hub } from "../src/lobby";
import type { ClientGameState, ServerMessage } from "@quadradius/shared";

// Minimal stand-in for a ws WebSocket: readyState OPEN (1) + capturing send().
class FakeWS {
  readyState = 1;
  sent: ServerMessage[] = [];
  send(s: string) {
    this.sent.push(JSON.parse(s) as ServerMessage);
  }
  lastOfType<T extends ServerMessage["type"]>(type: T): Extract<ServerMessage, { type: T }> | undefined {
    for (let i = this.sent.length - 1; i >= 0; i--) if (this.sent[i].type === type) return this.sent[i] as any;
    return undefined;
  }
}

function msg(hub: Hub, ws: FakeWS, m: object) {
  hub.onMessage(ws as any, JSON.stringify(m));
}

describe("server hub", () => {
  it("runs a full 2-player match through redacted state", () => {
    const hub = new Hub();
    const host = new FakeWS();
    const guest = new FakeWS();

    hub.onConnect(host as any);
    hub.onConnect(guest as any);
    expect(host.lastOfType("hello")).toBeDefined();

    msg(hub, host, { type: "createRoom", name: "Host", mapId: "standard", playerCount: 2 });
    const joined = host.lastOfType("roomJoined")!;
    expect(joined.code).toHaveLength(4);
    const hostId = joined.youId;

    msg(hub, guest, { type: "joinRoom", code: joined.code, name: "Guest" });
    const guestId = guest.lastOfType("roomJoined")!.youId;
    expect(guestId).not.toBe(hostId);

    // Both ready, host starts.
    msg(hub, host, { type: "setReady", ready: true });
    msg(hub, guest, { type: "setReady", ready: true });
    msg(hub, host, { type: "startGame" });

    const state = host.lastOfType("state")!.state as ClientGameState;
    expect(state.phase).toBe("playing");
    expect(state.currentPlayerId).toBe(hostId);

    // Redaction: own pieces carry inventories/flags; enemy pieces don't.
    const own = state.pieces.find((p) => p.owner === hostId)!;
    const enemy = state.pieces.find((p) => p.owner !== hostId)!;
    expect(own.flags).toBeDefined();
    expect(own.powers).toBeDefined();
    expect(enemy.powers).toBeUndefined();
    expect(enemy.flags).toBeUndefined();
    expect(enemy.carriesPower).toBe(false);

    // Host moves a front-row piece forward; the turn passes to the guest.
    const mover = state.pieces.find((p) => p.owner === hostId && p.y === 1)!;
    msg(hub, host, { type: "intent", intent: { type: "move", pieceId: mover.id, x: mover.x, y: 2 } });
    expect(host.lastOfType("state")!.state.currentPlayerId).toBe(guestId);

    // Out-of-turn move is rejected.
    msg(hub, host, { type: "intent", intent: { type: "move", pieceId: mover.id, x: mover.x, y: 3 } });
    expect(host.lastOfType("error")!.message).toMatch(/turn/i);

    // Guest resigns -> host wins, game ends (which also clears the turn clock).
    msg(hub, guest, { type: "intent", intent: { type: "resign" } });
    const final = host.lastOfType("state")!.state;
    expect(final.phase).toBe("ended");
    expect(final.winner).toBe(hostId);
  });
});
