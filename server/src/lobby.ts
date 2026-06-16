// Connection hub: tracks every WebSocket, owns the set of rooms, and routes
// client messages to the right room.

import { WebSocket } from "ws";
import { MAX_PLAYERS, MIN_PLAYERS, QUADRADIUS_VERSION } from "@quadradius/shared";
import type { ClientMessage } from "@quadradius/shared";
import { Room } from "./room";
import { randomCode, send } from "./net";

interface ClientCtx {
  roomCode: string | null;
  playerId: string | null;
}

export class Hub {
  private rooms = new Map<string, Room>();
  private clients = new Map<WebSocket, ClientCtx>();

  onConnect(ws: WebSocket): void {
    this.clients.set(ws, { roomCode: null, playerId: null });
    send(ws, { type: "hello", version: QUADRADIUS_VERSION });
  }

  onClose(ws: WebSocket): void {
    const ctx = this.clients.get(ws);
    this.clients.delete(ws);
    if (!ctx?.roomCode || !ctx.playerId) return;
    const room = this.rooms.get(ctx.roomCode);
    if (!room) return;
    room.onDisconnect(ctx.playerId);
    if (!room.hasConnected()) this.rooms.delete(room.code);
  }

  onMessage(ws: WebSocket, raw: string): void {
    let msg: ClientMessage;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    const ctx = this.clients.get(ws);
    if (!ctx) return;

    switch (msg.type) {
      case "createRoom":
        return this.createRoom(ws, ctx, msg.name, msg.playerCount);
      case "joinRoom":
        return this.joinRoom(ws, ctx, msg.code, msg.name);
      case "rejoin":
        return this.rejoin(ws, ctx, msg.code, msg.token);
      case "setReady":
        return this.withRoom(ctx, (room) => room.setReady(ctx.playerId!, msg.ready));
      case "startGame":
        return this.withRoom(ctx, (room) => {
          const err = room.start(ctx.playerId!);
          if (err) send(ws, { type: "error", message: err });
        });
      case "kickPlayer":
        return this.withRoom(ctx, (room) => {
          const kicked = room.kick(ctx.playerId!, msg.playerId);
          if (kicked) {
            send(kicked, { type: "kicked" });
            const kctx = this.clients.get(kicked); // detach them from the room server-side
            if (kctx) { kctx.roomCode = null; kctx.playerId = null; }
          }
        });
      case "rematch":
        return this.withRoom(ctx, (room) => room.setRematch(ctx.playerId!, msg.vote));
      case "jukebox":
        return this.withRoom(ctx, (room) => room.setJukebox(ctx.playerId!, msg.index, msg.playing));
      case "intent":
        return this.withRoom(ctx, (room) => room.handleIntent(ctx.playerId!, msg.intent));
      case "debugGivePowers":
        return this.withRoom(ctx, (room) => room.debugGivePowers(ctx.playerId!));
      case "debugGivePower":
        return this.withRoom(ctx, (room) => room.debugGivePower(ctx.playerId!, msg.powerId, msg.pieceId));
      case "ping":
        return send(ws, { type: "pong" });
      default:
        return;
    }
  }

  private withRoom(ctx: ClientCtx, fn: (room: Room) => void): void {
    if (!ctx.roomCode || !ctx.playerId) return;
    const room = this.rooms.get(ctx.roomCode);
    if (room) fn(room);
  }

  private createRoom(ws: WebSocket, ctx: ClientCtx, name: string, playerCount: number): void {
    let code = randomCode();
    while (this.rooms.has(code)) code = randomCode();
    const room = new Room(code, clampCount(playerCount));
    this.rooms.set(code, room);
    const m = room.addMember(name, ws);
    ctx.roomCode = code;
    ctx.playerId = m.id;
    send(ws, { type: "roomJoined", code, youId: m.id, token: m.token, lobby: room.lobbyView() });
    room.broadcastLobby();
  }

  private joinRoom(ws: WebSocket, ctx: ClientCtx, code: string, name: string): void {
    const room = this.rooms.get((code ?? "").toUpperCase());
    if (!room) return send(ws, { type: "error", message: "Room not found" });
    if (room.game) return send(ws, { type: "error", message: "That game has already started" });
    if (room.isFull()) return send(ws, { type: "error", message: "Room is full" });
    const m = room.addMember(name, ws);
    ctx.roomCode = room.code;
    ctx.playerId = m.id;
    send(ws, { type: "roomJoined", code: room.code, youId: m.id, token: m.token, lobby: room.lobbyView() });
    room.broadcastLobby();
  }

  private rejoin(ws: WebSocket, ctx: ClientCtx, code: string, token: string): void {
    const room = this.rooms.get((code ?? "").toUpperCase());
    if (!room) return send(ws, { type: "error", message: "Room not found" });
    const m = room.memberByToken(token);
    if (!m) return send(ws, { type: "error", message: "Could not rejoin this room" });
    room.reattach(m, ws);
    ctx.roomCode = room.code;
    ctx.playerId = m.id;
    send(ws, { type: "roomJoined", code: room.code, youId: m.id, token: m.token, lobby: room.lobbyView() });
    if (room.game) { room.broadcastState([]); room.sendJukebox(ws); } // re-sync the current track
    else room.broadcastLobby();
  }
}

function clampCount(n: number): number {
  const v = Math.floor(Number(n) || MIN_PLAYERS);
  return Math.max(MIN_PLAYERS, Math.min(MAX_PLAYERS, v));
}
