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
import type { GameEvent, GameState, Intent, LobbyPlayer, LobbyView, MatchSummary, PlayerMatchStat } from "@quadradius/shared";
import { TurnClock } from "./clock";
import { buildClientState, cleanName, randomToken, send, shortId } from "./net";

interface StatAccum { captures: number; orbs: number; powers: number; lost: number }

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
  readonly mapId: string;
  playerCount: number;
  hostId = "";
  members = new Map<string, Member>();
  game: GameState | null = null;
  private clock = new TurnClock();
  private seed: number = (Math.random() * 0x7fffffff) | 0;

  // Per-match analytics + replay state.
  private stats = new Map<string, StatAccum>();
  private startedAt = 0;
  private rematchVotes = new Set<string>();

  // Host-controlled in-game jukebox. The track LIST lives client-side (assets); the
  // server is only authoritative about which index is selected + whether it's playing,
  // and relays the host's choice to everyone. `nonce` bumps on every change so clients
  // can tell a fresh "play this track now" apart from a mere play/pause toggle.
  private jukebox = { index: 0, playing: false, nonce: 0 };

  constructor(code: string, mapId: string, playerCount: number) {
    this.code = code;
    this.mapId = mapId;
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
    this.beginGame(seats);
    this.broadcastLobby();
    this.broadcastState([]);
    this.broadcastJukebox(); // start the in-game bed at track 0
    this.syncClock();
    return null;
  }

  /** Build a fresh match for the given seats and reset per-match analytics. Shared
   *  by the initial start and by rematch restarts (each uses a fresh board seed). */
  private beginGame(seats: Member[]): void {
    this.seed = (Math.random() * 0x7fffffff) | 0;
    this.game = createGame(this.seed, seats.map((m) => ({ id: m.id, name: m.name })), this.mapId, this.playerCount);
    this.game.turnDeadline = Date.now() + TURN_SECONDS * 1000;
    this.startedAt = Date.now();
    this.rematchVotes.clear();
    this.stats.clear();
    for (const m of seats) this.stats.set(m.id, { captures: 0, orbs: 0, powers: 0, lost: 0 });
    // Kick the in-game bed off at the first track each fresh match (clients fall back to
    // a default playlist if the host hasn't added their own). The host can skip from here.
    this.jukebox = { index: 0, playing: true, nonce: this.jukebox.nonce + 1 };
  }

  // --- jukebox (host-controlled in-game music) ----------------------------
  /** Host picks a track / toggles playback. Index bounds are resolved client-side
   *  (only the client knows how many tracks exist), so we just store + relay. */
  setJukebox(requesterId: string, index: number, playing: boolean): void {
    if (requesterId !== this.hostId) return; // only the host drives the music
    const idx = Math.max(0, Math.floor(Number(index) || 0));
    this.jukebox = { index: idx, playing: !!playing, nonce: this.jukebox.nonce + 1 };
    this.broadcastJukebox();
  }

  broadcastJukebox(): void {
    const { index, playing, nonce } = this.jukebox;
    for (const m of this.members.values()) send(m.ws, { type: "jukebox", index, playing, nonce });
  }

  /** Sync one socket (a rejoiner) to the current track. */
  sendJukebox(ws: WebSocket): void {
    const { index, playing, nonce } = this.jukebox;
    send(ws, { type: "jukebox", index, playing, nonce });
  }

  // --- host controls ------------------------------------------------------
  /** Host removes a member while still in the lobby. Returns the kicked socket
   *  (for the hub to notify + detach), or null if the kick wasn't allowed. */
  kick(requesterId: string, targetId: string): WebSocket | null {
    if (this.game) return null;                 // can't kick mid-match
    if (requesterId !== this.hostId) return null;
    if (targetId === this.hostId) return null;
    const target = this.members.get(targetId);
    if (!target) return null;
    const ws = target.ws;
    this.members.delete(targetId);
    this.rematchVotes.delete(targetId);
    this.broadcastLobby();
    return ws;
  }

  // --- rematch ------------------------------------------------------------
  setRematch(playerId: string, vote: boolean): void {
    if (!this.game || this.game.phase !== GamePhase.Ended) return;
    if (!this.members.has(playerId)) return;
    if (vote) this.rematchVotes.add(playerId);
    else this.rematchVotes.delete(playerId);
    this.broadcastState([]);
    this.maybeRestart();
  }

  /** When every connected member has voted to rematch, kick off a fresh match. */
  private maybeRestart(): void {
    if (!this.game || this.game.phase !== GamePhase.Ended) return;
    const connected = [...this.members.values()].filter((m) => m.connected);
    if (connected.length >= MIN_PLAYERS && connected.every((m) => this.rematchVotes.has(m.id))) {
      this.beginGame(connected);
      this.broadcastState([]);
      this.broadcastJukebox(); // fresh match → restart the bed at track 0
      this.syncClock();
    }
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
      mapId: this.mapId,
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
    const owners = this.ownerSnapshot();
    const { events, error } = applyIntent(this.game, playerId, intent, Date.now());
    if (error) {
      send(this.members.get(playerId)?.ws ?? null, { type: "error", message: error });
      return;
    }
    this.accrue(playerId, events, owners);
    this.broadcastState(events);
    this.syncClock();
  }

  // --- match analytics ----------------------------------------------------
  private ownerSnapshot(): Map<string, string> {
    const m = new Map<string, string>();
    if (this.game) for (const p of Object.values(this.game.pieces)) m.set(p.id, p.owner);
    return m;
  }

  /** Tally captures/orbs/powers/losses from one batch of events. The acting
   *  player is credited for captures; the pre-action owner map attributes losses. */
  private accrue(actorId: string, events: GameEvent[], owners: Map<string, string>): void {
    for (const e of events) {
      if (e.type === "orbCollected") this.bump(e.player, "orbs");
      else if (e.type === "powerActivated") this.bump(e.player, "powers");
      else if (e.type === "captured") {
        const victimOwner = owners.get(e.pieceId);
        if (victimOwner) this.bump(victimOwner, "lost");
        if (e.cause !== "resign") this.bump(actorId, "captures");
      }
    }
  }

  private bump(id: string, key: keyof StatAccum): void {
    const s = this.stats.get(id);
    if (s) s[key]++;
  }

  private summary(): MatchSummary | null {
    if (!this.game || this.game.phase !== GamePhase.Ended) return null;
    const stats: PlayerMatchStat[] = this.game.players.map((pl) => {
      const s = this.stats.get(pl.id) ?? { captures: 0, orbs: 0, powers: 0, lost: 0 };
      return { id: pl.id, captures: s.captures, orbs: s.orbs, powers: s.powers, lost: s.lost, survived: pl.alive };
    });
    let mvpId: string | null = null;
    let best = -1;
    for (const s of stats) {
      const score = s.captures * 3 + s.orbs * 2 + s.powers + (s.survived ? 5 : 0);
      if (score > best) { best = score; mvpId = s.id; }
    }
    return { stats, mvpId, rounds: this.game.round, durationMs: Date.now() - this.startedAt };
  }

  private syncClock(): void {
    if (!this.game) return;
    this.clock.schedule(this.game.turnDeadline, () => this.onTimeout());
  }

  private onTimeout(): void {
    if (!this.game || this.game.phase !== GamePhase.Playing) return;
    const cur = this.game.currentPlayerId;
    pushLog(this.game, "system", `${playerName(this.game, cur)}'s turn timed out`);
    const owners = this.ownerSnapshot();
    const { events } = applyIntent(this.game, cur, { type: "endTurn" }, Date.now());
    this.accrue(cur, events, owners);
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
      this.rematchVotes.delete(playerId);
      this.broadcastState([]); // their turns simply time out until they rejoin
      this.maybeRestart();      // remaining players may now be unanimous on a rematch
    }
  }

  // --- broadcasting -------------------------------------------------------
  broadcastLobby(): void {
    const view = this.lobbyView();
    for (const m of this.members.values()) send(m.ws, { type: "lobby", lobby: view });
  }

  broadcastState(events: GameEvent[]): void {
    if (!this.game) return;
    const summary = this.summary();
    const rematchReady = [...this.rematchVotes];
    for (const m of this.members.values()) {
      if (!m.ws) continue;
      send(m.ws, { type: "state", state: buildClientState(this.game, m.id, { summary, rematchReady, hostId: this.hostId }), events });
    }
  }
}
