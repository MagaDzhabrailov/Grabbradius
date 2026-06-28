// Connection hub: tracks every WebSocket, owns the set of rooms, and routes
// client messages to the right room.

import { WebSocket } from "ws";
import { QUADRADIUS_VERSION, sanitizeSelection } from "@quadradius/shared";
import type { ClientMessage } from "@quadradius/shared";
import { Room } from "./room";
import { ProfileStore } from "./profiles";
import { randomCode, send } from "./net";

interface ClientCtx {
  roomCode: string | null;
  playerId: string | null;
  profileId: string | null; // bound by createProfile / authProfile
}

export class Hub {
  private rooms = new Map<string, Room>();
  private clients = new Map<WebSocket, ClientCtx>();

  constructor(private store: ProfileStore) {}

  onConnect(ws: WebSocket): void {
    this.clients.set(ws, { roomCode: null, playerId: null, profileId: null });
    send(ws, { type: "hello", version: QUADRADIUS_VERSION });
  }

  onClose(ws: WebSocket): void {
    const ctx = this.clients.get(ws);
    this.clients.delete(ws); // remove first so presence reflects this socket as gone
    if (ctx?.profileId && !this.socketsFor(ctx.profileId).length) {
      this.notifyFriendsPresence(ctx.profileId); // last socket closed → I'm offline to friends
    }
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
        return this.createRoom(ws, ctx, msg.name, msg.mapId, msg.playerCount, msg.mode);
      case "joinRoom":
        return this.joinRoom(ws, ctx, msg.code, msg.name);
      case "rejoin":
        return this.rejoin(ws, ctx, msg.code, msg.token);
      case "setReady":
        return this.withRoom(ctx, (room) => room.setReady(ctx.playerId!, msg.ready));
      case "setTeam":
        return this.withRoom(ctx, (room) => room.setTeam(ctx.playerId!, msg.team));
      case "setColor":
        return this.withRoom(ctx, (room) => room.setColor(ctx.playerId!, msg.hex));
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
      case "createProfile":
        return this.createProfile(ws, ctx, msg.name);
      case "authProfile":
        return this.authProfile(ws, ctx, msg.id, msg.secret);
      case "updateProfile":
        return this.updateProfile(ws, ctx, msg);
      case "addFriend":
        return this.addFriend(ws, ctx, msg.code);
      case "removeFriend":
        return this.removeFriend(ws, ctx, msg.id);
      case "listFriends":
        return this.sendFriends(ws, ctx);
      case "intent":
        return this.withRoom(ctx, (room) => room.handleIntent(ctx.playerId!, msg.intent));
      case "debugGivePowers":
        return this.withRoom(ctx, (room) => room.debugGivePowers(ctx.playerId!));
      case "debugGivePower":
        return this.withRoom(ctx, (room) => room.debugGivePower(ctx.playerId!, msg.powerId, msg.pieceId));
      case "leaveRoom":
        return this.leaveRoom(ws, ctx);
      case "ping":
        return send(ws, { type: "pong" });
      default:
        return;
    }
  }

  private leaveRoom(ws: WebSocket, ctx: ClientCtx): void {
    if (!ctx.roomCode || !ctx.playerId) return;
    const room = this.rooms.get(ctx.roomCode);
    if (room) {
      room.onDisconnect(ctx.playerId);
      if (!room.hasConnected()) this.rooms.delete(room.code);
    }
    ctx.roomCode = null;
    ctx.playerId = null;
    send(ws, { type: "kicked" }); // reuse "kicked" to trigger the client's go-home flow
  }

  private withRoom(ctx: ClientCtx, fn: (room: Room) => void): void {
    if (!ctx.roomCode || !ctx.playerId) return;
    const room = this.rooms.get(ctx.roomCode);
    if (room) fn(room);
  }

  // --- profiles -----------------------------------------------------------
  private createProfile(ws: WebSocket, ctx: ClientCtx, name: string): void {
    const { profile, secret } = this.store.createProfile(name);
    ctx.profileId = profile.id;
    send(ws, { type: "profile", profile, secret });
    this.sendFriends(ws, ctx);
    this.notifyFriendsPresence(profile.id);
  }

  private authProfile(ws: WebSocket, ctx: ClientCtx, id: string, secret: string): void {
    const profile = this.store.authProfile(id, secret);
    if (!profile) return send(ws, { type: "profileError", message: "Profile not found" });
    ctx.profileId = profile.id;
    send(ws, { type: "profile", profile });
    this.sendFriends(ws, ctx);
    this.notifyFriendsPresence(profile.id); // friends already online see me come online
  }

  private updateProfile(ws: WebSocket, ctx: ClientCtx, patch: { name?: string; color?: string; title?: string | null }): void {
    if (!ctx.profileId) return;
    const profile = this.store.updateProfile(ctx.profileId, patch);
    if (!profile) return;
    send(ws, { type: "profile", profile });
    // Reflect a rename / recolour into the lobby they're sitting in (locked once a
    // game starts — active players keep the name + colour they began with).
    if (ctx.roomCode && ctx.playerId) {
      this.rooms.get(ctx.roomCode)?.syncMemberProfile(ctx.playerId, profile.name, profile.color);
    }
  }

  // --- friends ------------------------------------------------------------
  private addFriend(ws: WebSocket, ctx: ClientCtx, code: string): void {
    if (!ctx.profileId) return;
    const { friend, error } = this.store.addFriend(ctx.profileId, code);
    if (error || !friend) return send(ws, { type: "error", message: error ?? "Could not add friend" });
    this.sendFriends(ws, ctx);                              // my roster gains them
    for (const fws of this.socketsFor(friend.id)) this.sendFriendsFor(fws, friend.id); // their roster gains me
  }

  private removeFriend(ws: WebSocket, ctx: ClientCtx, friendId: string): void {
    if (!ctx.profileId) return;
    this.store.removeFriend(ctx.profileId, friendId);
    this.sendFriends(ws, ctx);
    for (const fws of this.socketsFor(friendId)) this.sendFriendsFor(fws, friendId);
  }

  private sendFriends(ws: WebSocket, ctx: ClientCtx): void {
    if (ctx.profileId) this.sendFriendsFor(ws, ctx.profileId);
  }

  private sendFriendsFor(ws: WebSocket, profileId: string, online?: Set<string>): void {
    const on = online ?? this.onlineProfileIds();
    const friends = this.store.friendInfos(profileId).map((f) => ({ ...f, online: on.has(f.id) }));
    send(ws, { type: "friends", friends });
  }

  /** Profile ids with at least one open socket right now. */
  private onlineProfileIds(): Set<string> {
    const s = new Set<string>();
    for (const [ws, c] of this.clients) if (c.profileId && ws.readyState === WebSocket.OPEN) s.add(c.profileId);
    return s;
  }

  private socketsFor(profileId: string): WebSocket[] {
    const out: WebSocket[] = [];
    for (const [ws, c] of this.clients) if (c.profileId === profileId && ws.readyState === WebSocket.OPEN) out.push(ws);
    return out;
  }

  /** A profile's online status changed — push fresh rosters to any of their
   *  friends who are currently connected so presence dots update live. */
  private notifyFriendsPresence(profileId: string): void {
    const online = this.onlineProfileIds();
    for (const fid of this.store.friendIds(profileId)) {
      for (const fws of this.socketsFor(fid)) this.sendFriendsFor(fws, fid, online);
    }
  }

  private createRoom(ws: WebSocket, ctx: ClientCtx, name: string, mapId: string, playerCount: number, mode?: string): void {
    let code = randomCode();
    while (this.rooms.has(code)) code = randomCode();
    const sel = sanitizeSelection(mapId, playerCount);
    const room = new Room(code, sel.mapId, sel.count, this.store, mode === "teams" ? "teams" : "ffa");
    this.rooms.set(code, room);
    const m = room.addMember(name, ws, ctx.profileId);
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
    const m = room.addMember(name, ws, ctx.profileId);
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
    if (ctx.profileId) m.profileId = ctx.profileId; // (re)bind identity after a reconnect
    room.reattach(m, ws);
    ctx.roomCode = room.code;
    ctx.playerId = m.id;
    send(ws, { type: "roomJoined", code: room.code, youId: m.id, token: m.token, lobby: room.lobbyView() });
    if (room.game) { room.broadcastState([]); room.sendJukebox(ws); } // re-sync the current track
    else room.broadcastLobby();
  }
}
