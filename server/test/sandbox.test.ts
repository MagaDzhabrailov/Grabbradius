import { describe, expect, it } from "vitest";
import { Hub } from "../src/lobby";
import type { ClientGameState, ServerMessage } from "@quadradius/shared";

// Dev tools are gated off in production; enable them for these tests.
process.env.QR_SANDBOX = "1";

// Same FakeWS pattern as hub.test — readyState OPEN + captured sends.
class FakeWS {
  readyState = 1;
  sent: ServerMessage[] = [];
  send(s: string) { this.sent.push(JSON.parse(s) as ServerMessage); }
  lastOfType<T extends ServerMessage["type"]>(type: T): Extract<ServerMessage, { type: T }> | undefined {
    for (let i = this.sent.length - 1; i >= 0; i--) if (this.sent[i].type === type) return this.sent[i] as any;
    return undefined;
  }
}
function msg(hub: Hub, ws: FakeWS, m: object) { hub.onMessage(ws as any, JSON.stringify(m)); }
function state(ws: FakeWS): ClientGameState { return ws.lastOfType("state")!.state; }

describe("sandbox", () => {
  it("creates a solo god-mode game with inert bots, no win-end, and live board editing", () => {
    const hub = new Hub();
    const ws = new FakeWS();
    hub.onConnect(ws as any);

    msg(hub, ws, { type: "createSandbox" });
    const youId = ws.lastOfType("roomJoined")!.youId;
    let s = state(ws);

    // Auto-started, flagged sandbox, human + 3 bots, no turn clock.
    expect(s.sandbox).toBe(true);
    expect(s.phase).toBe("playing");
    expect(s.players).toHaveLength(4);
    expect(s.turnDeadline).toBeNull();

    // God mode reveals every piece's inventory (so you can drive any of them).
    for (const p of s.pieces) expect(p.flags).toBeDefined();

    // --- god move: relocate a BOT's piece (server impersonates the owner) ---
    const botPiece = s.pieces.find((p) => p.owner !== youId)!;
    const occupied = new Set(s.pieces.map((p) => p.x + "," + p.y));
    const dest = [[1, 0], [-1, 0], [0, 1], [0, -1]]
      .map(([dx, dy]) => ({ x: botPiece.x + dx, y: botPiece.y + dy }))
      .find((c) => c.x >= 0 && c.y >= 0 && c.x < s.width && c.y < s.height && !occupied.has(c.x + "," + c.y))!;
    msg(hub, ws, { type: "intent", intent: { type: "move", pieceId: botPiece.id, x: dest.x, y: dest.y } });
    s = state(ws);
    const moved = s.pieces.find((p) => p.id === botPiece.id)!;
    expect([moved.x, moved.y]).toEqual([dest.x, dest.y]);

    // --- spawn a piece for yourself on an empty tile ---
    const before = s.pieces.length;
    const empty = (() => {
      const occ = new Set(s.pieces.map((p) => p.x + "," + p.y));
      for (let y = 0; y < s.height; y++) for (let x = 0; x < s.width; x++) if (!occ.has(x + "," + y)) return { x, y };
      return { x: 0, y: 0 };
    })();
    msg(hub, ws, { type: "debugSpawnPiece", owner: youId, x: empty.x, y: empty.y });
    s = state(ws);
    expect(s.pieces.length).toBe(before + 1);
    expect(s.pieces.some((p) => p.x === empty.x && p.y === empty.y && p.owner === youId)).toBe(true);

    // --- clearing the board must NOT end the game (win disabled in sandbox) ---
    msg(hub, ws, { type: "debugClearPieces" });
    s = state(ws);
    expect(s.pieces).toHaveLength(0);
    expect(s.phase).toBe("playing");

    // --- reset re-seeds a fresh board ---
    msg(hub, ws, { type: "debugResetBoard" });
    s = state(ws);
    expect(s.pieces.length).toBeGreaterThan(0);
    expect(s.sandbox).toBe(true);
  });

  it("ignores sandbox-only debug edits in a normal room", () => {
    const hub = new Hub();
    const host = new FakeWS();
    const guest = new FakeWS();
    hub.onConnect(host as any);
    hub.onConnect(guest as any);
    msg(hub, host, { type: "createRoom", name: "Host", mapId: "standard", playerCount: 2 });
    const code = host.lastOfType("roomJoined")!.code;
    msg(hub, guest, { type: "joinRoom", code, name: "Guest" });
    msg(hub, host, { type: "setReady", ready: true });
    msg(hub, guest, { type: "setReady", ready: true });
    msg(hub, host, { type: "startGame" });

    const before = state(host).pieces.length;
    msg(hub, host, { type: "debugClearPieces" });   // must be a no-op outside sandbox
    expect(state(host).pieces.length).toBe(before);
    expect(state(host).sandbox).toBeFalsy();
  });

  it("ignores createSandbox entirely in production (dev tools off)", () => {
    const savedQR = process.env.QR_SANDBOX;
    const savedLE = process.env.npm_lifecycle_event;
    delete process.env.QR_SANDBOX;
    process.env.npm_lifecycle_event = "start"; // simulate a production `npm start`
    try {
      const hub = new Hub();
      const ws = new FakeWS();
      hub.onConnect(ws as any);
      msg(hub, ws, { type: "createSandbox" });
      expect(ws.lastOfType("roomJoined")).toBeUndefined(); // no room created
      expect(ws.lastOfType("state")).toBeUndefined();
    } finally {
      if (savedQR === undefined) delete process.env.QR_SANDBOX; else process.env.QR_SANDBOX = savedQR;
      if (savedLE === undefined) delete process.env.npm_lifecycle_event; else process.env.npm_lifecycle_event = savedLE;
    }
  });
});
