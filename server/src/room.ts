// A single match + its lobby. Holds the authoritative GameState, runs the turn
// clock, validates intents through the shared reducer, and broadcasts redacted
// state to every member.

import { WebSocket } from "ws";
import {
  GamePhase,
  MIN_PLAYERS,
  PLAYER_COLORS,
  TURN_SECONDS,
  applyIntent,
  applyPickup,
  createGame,
  piecesOf,
  playerName,
  pushLog,
  POWER_LIST,
} from "@quadradius/shared";
import type { GameEvent, GameState, Intent, LobbyPlayer, LobbyView } from "@quadradius/shared";
import { TurnClock } from "./clock";
import { buildClientState, cleanName, randomToken, send, shortId } from "./net";

export interface Member {
  id: string;
  name: string;
  token: string;
  ready: boolean;
  connected: boolean;
  ws: WebSocket | null;
}

export class Room {
  readonly code: string;
  playerCount: number;
  hostId = "";
  members = new Map<string, Member>();
  game: GameState | null = null;
  private clock = new TurnClock();
  private seed: number = (Math.random() * 0x7fffffff) | 0;

  constructor(code: string, playerCount: number) {
    this.code = code;
    this.playerCount = playerCount;
  }

  // --- membership ---------------------------------------------------------
  isFull(): boolean {
    return this.members.size >= this.playerCount;
  }

  hasConnected(): boolean {
    for (const m of this.members.values()) if (m.connected) return true;
    return false;
  }

  addMember(name: string, ws: WebSocket): Member {
    const m: Member = {
      id: shortId(),
      name: cleanName(name),
      token: randomToken(),
      ready: false,
      connected: true,
      ws,
    };
    this.members.set(m.id, m);
    if (!this.hostId) this.hostId = m.id;
    return m;
  }

  memberByToken(token: string): Member | undefined {
    for (const m of this.members.values()) if (m.token === token) return m;
    return undefined;
  }

  // --- lobby --------------------------------------------------------------
  setReady(playerId: string, ready: boolean): void {
    const m = this.members.get(playerId);
    if (!m) return;
    m.ready = ready;
    this.broadcastLobby();
  }

  canStart(): boolean {
    const connected = [...this.members.values()].filter((m) => m.connected);
    return !this.game && connected.length >= MIN_PLAYERS && connected.every((m) => m.ready);
  }

  start(requesterId: string): string | null {
    if (this.game) return "Game already started";
    if (requesterId !== this.hostId) return "Only the host can start the game";
    if (!this.canStart()) return "Need at least 2 ready players";
    const seats = [...this.members.values()].filter((m) => m.connected);
    this.game = createGame(this.seed, seats.map((m) => ({ id: m.id, name: m.name })));
    this.game.turnDeadline = Date.now() + TURN_SECONDS * 1000;
    this.broadcastLobby();
    this.broadcastState([]);
    this.syncClock();
    return null;
  }

  lobbyView(): LobbyView {
    const players: LobbyPlayer[] = [...this.members.values()].map((m, i) => ({
      id: m.id,
      name: m.name,
      color: PLAYER_COLORS[i % PLAYER_COLORS.length],
      ready: m.ready,
      connected: m.connected,
      isHost: m.id === this.hostId,
    }));
    return {
      code: this.code,
      playerCount: this.playerCount,
      phase: this.game ? this.game.phase : GamePhase.Lobby,
      players,
    };
  }

  // --- gameplay -----------------------------------------------------------
  handleIntent(playerId: string, intent: Intent): void {
    if (!this.game) {
      send(this.members.get(playerId)?.ws ?? null, { type: "error", message: "No game in progress" });
      return;
    }
    const { events, error } = applyIntent(this.game, playerId, intent, Date.now());
    if (error) {
      send(this.members.get(playerId)?.ws ?? null, { type: "error", message: error });
      return;
    }
    this.broadcastState(events);
    this.syncClock();
  }

  private syncClock(): void {
    if (!this.game) return;
    this.clock.schedule(this.game.turnDeadline, () => this.onTimeout());
  }

  private onTimeout(): void {
    if (!this.game || this.game.phase !== GamePhase.Playing) return;
    const cur = this.game.currentPlayerId;
    pushLog(this.game, "system", `${playerName(this.game, cur)}'s turn timed out`);
    const { events } = applyIntent(this.game, cur, { type: "endTurn" }, Date.now());
    this.broadcastState(events);
    this.syncClock();
  }

  debugGivePowers(playerId: string): void {
    if (!this.game) return;
    const consumable = POWER_LIST.filter((d) => d.implemented && d.trigger === "consumable");
    for (const piece of piecesOf(this.game, playerId)) {
      for (const def of consumable) applyPickup(piece, def.id);
    }
    this.broadcastState([]);
  }

  debugGivePower(playerId: string, powerId: string, pieceId?: string): void {
    if (!this.game) return;
    const pieces = piecesOf(this.game, playerId);
    if (!pieces.length) return;
    const target = pieceId ? pieces.find((p) => p.id === pieceId) : pieces[0];
    if (!target) return;
    applyPickup(target, powerId);
    this.broadcastState([]);
  }

  // --- connection lifecycle ----------------------------------------------
  reattach(member: Member, ws: WebSocket): void {
    member.ws = ws;
    member.connected = true;
    if (this.game) {
      const pl = this.game.players.find((p) => p.id === member.id);
      if (pl) pl.connected = true;
    }
  }

  onDisconnect(playerId: string): void {
    const m = this.members.get(playerId);
    if (!m) return;
    m.connected = false;
    m.ws = null;
    if (!this.game) {
      this.members.delete(playerId);
      if (this.hostId === playerId) this.hostId = [...this.members.keys()][0] ?? "";
      this.broadcastLobby();
    } else {
      const pl = this.game.players.find((p) => p.id === playerId);
      if (pl) pl.connected = false;
      this.broadcastState([]); // their turns simply time out until they rejoin
    }
  }

  // --- broadcasting -------------------------------------------------------
  broadcastLobby(): void {
    const view = this.lobbyView();
    for (const m of this.members.values()) send(m.ws, { type: "lobby", lobby: view });
  }

  broadcastState(events: GameEvent[]): void {
    if (!this.game) return;
    for (const m of this.members.values()) {
      if (!m.ws) continue;
      send(m.ws, { type: "state", state: buildClientState(this.game, m.id), events });
    }
  }
}
