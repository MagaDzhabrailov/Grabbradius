// A single match + its lobby. Holds the authoritative GameState, runs the turn
// clock, validates intents through the shared reducer, and broadcasts redacted
// state to every member.

import { WebSocket } from "ws";
import {
  DEFAULT_MAP_ID,
  GamePhase,
  MIN_PLAYERS,
  PLAYER_COLORS,
  PROFILE_COLORS,
  TEAM_COUNT,
  TURN_SECONDS,
  ZERO_STATS,
  applyIntent,
  applyPickup,
  areAllies,
  clampTurnSeconds,
  createGame,
  defaultFlags,
  isColorUnlocked,
  piecesOf,
  playerHasLegalAction,
  playerName,
  pushLog,
  POWER_LIST,
} from "@quadradius/shared";
import type { GameEvent, GameMode, GameState, Intent, LobbyPlayer, LobbyView, MatchSummary, PlayerMatchStat } from "@quadradius/shared";
import { TurnClock } from "./clock";
import { ProfileStore } from "./profiles";
import { buildClientState, cleanName, computeSharedState, randomToken, send, shortId } from "./net";

interface StatAccum { captures: number; orbs: number; powers: number; lost: number }

export interface Member {
  id: string;
  name: string;
  token: string;
  profileId?: string; // linked persistent profile (for stats + colour)
  color?: string;     // preferred piece colour from the profile (may collide → resolved at seat time)
  team: number | null; // chosen squad in teams mode (null until picked / FFA)
  ready: boolean;
  connected: boolean;
  bot?: boolean;       // sandbox: an inert dummy opponent (no socket, never acts)
  ws: WebSocket | null;
}

/** Sandbox tuning: a solo dev game seats the human + this many inert bots, each
 *  starting with a handful of pieces so the board is clean but not empty. */
export const SANDBOX_BOTS = 3;
const SANDBOX_PIECES_PER_PLAYER = 4;

export class Room {
  readonly code: string;
  readonly mapId: string;
  readonly mode: GameMode;
  readonly sandbox: boolean;
  playerCount: number;
  hostId = "";
  members = new Map<string, Member>();
  game: GameState | null = null;
  /** Host-chosen seconds per turn (lobby control, 5–60). Applied at game start. */
  private turnSeconds = TURN_SECONDS;
  private clock = new TurnClock();
  private store: ProfileStore;
  private seed: number = (Math.random() * 0x7fffffff) | 0;

  // Per-match analytics + replay state.
  private stats = new Map<string, StatAccum>();
  private startedAt = 0;
  private recorded = false; // guards the once-per-match write to lifetime profiles
  private rematchVotes = new Set<string>();

  // Host-controlled in-game jukebox. The track LIST lives client-side (assets); the
  // server is only authoritative about which index is selected + whether it's playing,
  // and relays the host's choice to everyone. `nonce` bumps on every change so clients
  // can tell a fresh "play this track now" apart from a mere play/pause toggle.
  private jukebox = { index: 0, playing: false, nonce: 0 };

  constructor(code: string, mapId: string, playerCount: number, store: ProfileStore, mode: GameMode = "ffa", sandbox = false) {
    this.code = code;
    this.mapId = mapId;
    this.playerCount = playerCount;
    this.store = store;
    this.mode = mode;
    this.sandbox = sandbox;
  }

  // --- sandbox / dev mode -------------------------------------------------
  /** Seat an inert dummy opponent (no socket, never takes a turn). */
  addBot(name: string): Member {
    const m: Member = {
      id: shortId(),
      name: cleanName(name),
      token: randomToken(),
      color: this.freeColor(),
      team: null,
      ready: true,
      connected: false,
      bot: true,
      ws: null,
    };
    this.members.set(m.id, m);
    return m;
  }

  /** Seat the default roster of inert bots for a fresh sandbox. */
  seedSandboxBots(): void {
    for (let i = 0; i < SANDBOX_BOTS; i++) this.addBot(`Dummy ${i + 1}`);
  }

  /** Kick off (or restart) the sandbox match: a fresh board with a handful of
   *  pieces per player, no turn clock, and win/elimination disabled. */
  startSandbox(): void {
    const seats = [...this.members.values()];
    this.beginGame(seats);
    const g = this.game!;
    g.sandbox = true;
    g.turnDeadline = null;     // no countdown pressure while tinkering
    this.trimSandboxPieces();  // thin the starting armies down to a clean few each
    this.broadcastState([]);
    this.broadcastJukebox();
  }

  /** Keep only the first N pieces per owner (nearest each home edge), so the board
   *  starts clean and you spawn the rest with the debug tools. */
  private trimSandboxPieces(): void {
    if (!this.game) return;
    const kept = new Map<string, number>();
    for (const id of Object.keys(this.game.pieces)) {
      const owner = this.game.pieces[id].owner;
      const n = kept.get(owner) ?? 0;
      if (n >= SANDBOX_PIECES_PER_PLAYER) delete this.game.pieces[id];
      else kept.set(owner, n + 1);
    }
  }

  // --- membership ---------------------------------------------------------
  isFull(): boolean {
    return this.members.size >= this.playerCount;
  }

  hasConnected(): boolean {
    for (const m of this.members.values()) if (m.connected) return true;
    return false;
  }

  addMember(name: string, ws: WebSocket, profileId?: string | null): Member {
    // A linked profile is the source of truth for the display name + colour.
    const profile = profileId ? this.store.getPublic(profileId) : null;
    const m: Member = {
      id: shortId(),
      name: profile ? profile.name : cleanName(name),
      token: randomToken(),
      profileId: profileId ?? undefined,
      // Auto-assign a room-unique colour (preferred profile colour if it's free).
      color: this.freeColor(profile?.color),
      team: null, // teams mode: everyone starts "choosing" and picks a side in the lobby
      ready: false,
      connected: true,
      ws,
    };
    this.members.set(m.id, m);
    if (!this.hostId) this.hostId = m.id;
    return m;
  }

  /** Lobby team pick (teams mode only, pre-game). */
  setTeam(playerId: string, team: number): void {
    if (this.game || this.mode !== "teams") return;
    if (team < 0 || team >= TEAM_COUNT) return;
    const m = this.members.get(playerId);
    if (!m) return;
    m.team = team;
    this.broadcastLobby();
  }

  /** Host changes the per-turn time limit in the lobby (clamped to 5–60s). */
  setTurnSeconds(requesterId: string, seconds: number): void {
    if (this.game) return;                       // locked once the match begins
    if (requesterId !== this.hostId) return;     // host-only control
    this.turnSeconds = clampTurnSeconds(seconds);
    this.broadcastLobby();
  }

  /** Lobby colour pick — must be unlocked by the player AND not taken by anyone
   *  else in this room (so two players can never share a colour). Persists as the
   *  player's profile default too. */
  setColor(playerId: string, hex: string): void {
    if (this.game) return;
    const m = this.members.get(playerId);
    if (m) this.applyColor(m, hex);
  }

  private applyColor(m: Member, hex: string): boolean {
    const stats = (m.profileId ? this.store.getPublic(m.profileId)?.stats : undefined) ?? ZERO_STATS;
    if (!isColorUnlocked(hex, stats)) return false;          // not a real / unlocked colour
    if (!this.colorFree(hex, m.id)) return false;            // already taken in this room
    m.color = hex;
    if (m.profileId) this.store.updateProfile(m.profileId, { color: hex }); // remember as default
    this.broadcastLobby();
    return true;
  }

  /** Is `hex` unclaimed by every member except `exceptId`? */
  private colorFree(hex: string, exceptId?: string): boolean {
    for (const m of this.members.values()) if (m.id !== exceptId && m.color === hex) return false;
    return true;
  }

  /** A room-unique colour: the preferred one if free, else the first free swatch. */
  private freeColor(preferred?: string | null): string {
    if (preferred && this.colorFree(preferred)) return preferred;
    for (const c of PROFILE_COLORS) if (c.rarity === "free" && this.colorFree(c.hex)) return c.hex;
    return preferred ?? PLAYER_COLORS[0];
  }

  /** Live rename / recolour from the profile card. Locked once a game starts —
   *  active matches keep the name + colour each player began with. */
  syncMemberProfile(memberId: string, name: string, color: string | null): void {
    const m = this.members.get(memberId);
    if (!m) return;
    m.name = name;
    // Honour a profile-default colour change only if it's still free in this room
    // (the lobby picker is the room-unique authority).
    if (color && this.colorFree(color, m.id)) m.color = color;
    if (!this.game) this.broadcastLobby();
  }

  /** Order seats so squads alternate (team0, team1, team0, …) — gives a fair,
   *  ping-pong turn order after rebuildTurnOrder sorts by seat. */
  private interleaveTeams(seats: Member[]): Member[] {
    const buckets: Member[][] = Array.from({ length: TEAM_COUNT }, () => []);
    for (const m of seats) buckets[m.team ?? 0].push(m);
    const out: Member[] = [];
    const max = Math.max(0, ...buckets.map((b) => b.length));
    for (let i = 0; i < max; i++) for (const b of buckets) if (i < b.length) out.push(b[i]);
    return out;
  }

  /** Assign every member a distinct board colour: honour preferred (profile)
   *  colours where they don't collide, then fill the rest from the default
   *  palette. Shared by the lobby preview and the actual match so they agree. */
  private resolveSeatColors(members: Member[]): Map<string, string> {
    const used = new Set<string>();
    const out = new Map<string, string>();
    for (const m of members) {
      if (m.color && !used.has(m.color)) { out.set(m.id, m.color); used.add(m.color); }
    }
    let next = 0;
    for (const m of members) {
      if (out.has(m.id)) continue;
      let guard = 0;
      while (used.has(PLAYER_COLORS[next % PLAYER_COLORS.length]) && guard < PLAYER_COLORS.length) { next++; guard++; }
      const c = PLAYER_COLORS[next % PLAYER_COLORS.length];
      out.set(m.id, c); used.add(c); next++;
    }
    return out;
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
    if (this.game) return false;
    const connected = [...this.members.values()].filter((m) => m.connected);
    if (connected.length < MIN_PLAYERS || !connected.every((m) => m.ready)) return false;
    if (this.mode === "teams") {
      if (connected.some((m) => m.team == null)) return false; // everyone must pick a side
      for (let t = 0; t < TEAM_COUNT; t++) {
        if (!connected.some((m) => m.team === t)) return false; // both sides must be filled
      }
    }
    return true;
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
    // In teams mode, interleave the squads so turns alternate sides (A,B,A,B…).
    const ordered = this.mode === "teams" ? this.interleaveTeams(seats) : seats;
    const colors = this.resolveSeatColors(ordered);
    this.game = createGame(
      this.seed,
      ordered.map((m) => ({ id: m.id, name: m.name, color: colors.get(m.id), team: this.mode === "teams" ? (m.team ?? 0) : undefined })),
      this.mapId,
      this.playerCount,
      this.turnSeconds,
    );
    this.game.turnDeadline = Date.now() + this.game.turnSeconds * 1000;
    this.startedAt = Date.now();
    this.recorded = false; // arm the once-per-match stat write for the new game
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
    const members = [...this.members.values()];
    const colors = this.resolveSeatColors(members);
    const players: LobbyPlayer[] = members.map((m) => ({
      id: m.id,
      name: m.name,
      color: colors.get(m.id) ?? PLAYER_COLORS[0],
      team: this.mode === "teams" ? m.team : null,
      ready: m.ready,
      connected: m.connected,
      isHost: m.id === this.hostId,
    }));
    return {
      code: this.code,
      mode: this.mode,
      mapId: this.mapId,
      playerCount: this.playerCount,
      turnSeconds: this.turnSeconds,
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
    // Chat slash-commands (/w whisper, /team) are delivered privately — they never
    // touch the shared game log. A plain message falls through to normal public chat.
    if (intent.type === "chat" && this.routePrivateChat(playerId, intent.text)) return;
    // Sandbox god-mode: act AS whoever owns the targeted piece (and make it their
    // turn) so a single human can drive any piece, anytime, with powers.
    const actorId = this.sandbox ? this.sandboxImpersonate(playerId, intent) : playerId;
    const owners = this.ownerSnapshot();
    const { events, error } = applyIntent(this.game, actorId, intent, Date.now());
    if (error) {
      send(this.members.get(playerId)?.ws ?? null, { type: "error", message: error });
      return;
    }
    this.accrue(actorId, events, owners);
    this.autoSkipStuck(events);
    if (this.sandbox) this.game.turnDeadline = null; // sandbox never runs the clock
    this.broadcastState(events);
    this.syncClock();
  }

  /** Relay a purely-visual tile ping to every member, tagged with the sender's seat
   *  colour. No game-state effect — it's a communication marker only. Rate-limiting
   *  lives on the client (cooldown after a rapid burst); the server just validates
   *  the player + bounds and fans it out. */
  boardPing(playerId: string, x: number, y: number): void {
    if (!this.game || this.game.phase !== GamePhase.Playing) return;
    if (!this.members.has(playerId)) return;
    if (!Number.isInteger(x) || !Number.isInteger(y)) return;
    if (x < 0 || y < 0 || x >= this.game.width || y >= this.game.height) return;
    const color = this.memberColor(playerId);
    for (const m of this.members.values()) {
      if (m.connected) send(m.ws, { type: "boardPing", x, y, color, player: playerId });
    }
  }

  /** A player's color (for chat styling) — the in-game seat colour, falling back to lobby. */
  private memberColor(id: string): string {
    return this.game?.players.find((p) => p.id === id)?.color ?? this.members.get(id)?.color ?? "#cfd8e3";
  }

  /**
   * Route a `/w <name> <msg>` whisper or `/team <msg>` message to just the relevant
   * sockets (never the broadcast log). Returns true if the text WAS such a command
   * (so the caller skips public chat); false for an ordinary message.
   */
  private routePrivateChat(senderId: string, raw: string): boolean {
    const text = raw.trim();
    const lower = text.toLowerCase();
    const sender = this.members.get(senderId);
    if (!sender) return false;
    const sp = text.indexOf(" ");

    if (lower.startsWith("/w ") || lower.startsWith("/whisper ")) {
      const body = sp < 0 ? "" : text.slice(sp + 1).trim();
      const gap = body.indexOf(" ");
      if (gap < 0) { send(sender.ws, { type: "error", message: "Usage: /w <player> <message>" }); return true; }
      const targetName = body.slice(0, gap);
      const msg = body.slice(gap + 1).trim().slice(0, 300);
      if (!msg) return true;
      const target = [...this.members.values()].find((m) => m.id !== senderId && m.name.toLowerCase() === targetName.toLowerCase());
      if (!target) { send(sender.ws, { type: "error", message: `No player named "${targetName}"` }); return true; }
      const fromColor = this.memberColor(senderId);
      send(target.ws, { type: "chatMessage", scope: "whisper", from: sender.name, fromColor, toName: target.name, text: msg, mine: false });
      send(sender.ws, { type: "chatMessage", scope: "whisper", from: sender.name, fromColor, toName: target.name, text: msg, mine: true });
      return true;
    }

    if (lower.startsWith("/t ") || lower.startsWith("/team ")) {
      if (this.mode !== "teams") { send(sender.ws, { type: "error", message: "Team chat is only available in teams mode" }); return true; }
      const msg = (sp < 0 ? "" : text.slice(sp + 1).trim()).slice(0, 300);
      if (!msg) return true;
      const team = this.game?.players.find((p) => p.id === senderId)?.team ?? sender.team ?? null;
      if (team == null) return true;
      const fromColor = this.memberColor(senderId);
      for (const m of this.members.values()) {
        const mt = this.game?.players.find((p) => p.id === m.id)?.team ?? m.team ?? null;
        if (mt === team) send(m.ws, { type: "chatMessage", scope: "team", from: sender.name, fromColor, text: msg, mine: m.id === senderId });
      }
      return true;
    }
    return false;
  }

  /**
   * Auto-end the turn for a current player who has no legal action at all (e.g. their
   * only piece is EMP-disabled or boxed into a corner), so the table isn't forced to
   * wait out the clock. Loops in case several players in a row are stuck; bounded by the
   * player count so an all-stuck board can't spin forever.
   */
  private autoSkipStuck(events: GameEvent[]): void {
    if (!this.game || this.sandbox) return;
    let guard = this.game.players.length + 1;
    while (this.game.phase === GamePhase.Playing && guard-- > 0) {
      const cur = this.game.currentPlayerId;
      const pl = this.game.players.find((p) => p.id === cur);
      if (!pl || !pl.alive || playerHasLegalAction(this.game, cur)) break;
      pushLog(this.game, "system", `${playerName(this.game, cur)} has no legal move — turn skipped`);
      const r = applyIntent(this.game, cur, { type: "endTurn" }, Date.now());
      for (const e of r.events) events.push(e);
    }
  }

  /** Make the targeted piece's owner the current (alive) player so the human can
   *  control every piece in a sandbox room. Returns the id to act as. */
  private sandboxImpersonate(humanId: string, intent: Intent): string {
    const g = this.game!;
    let owner: string | undefined;
    if (intent.type === "move" || intent.type === "activatePower") owner = g.pieces[intent.pieceId]?.owner;
    else if (intent.type === "select" && intent.pieceId) owner = g.pieces[intent.pieceId]?.owner;
    const actor = owner ?? humanId;
    g.currentPlayerId = actor;
    g.movedThisTurn = false;
    const pl = g.players.find((p) => p.id === actor);
    if (pl) pl.alive = true;
    return actor;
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
        // Credit a "capture" only for taking an ENEMY piece — never your own (lava /
        // Kamikaze / Cluster Bomb self-kills) or a teammate; resign forfeits aren't kills.
        if (e.cause !== "resign" && victimOwner && this.game && !areAllies(this.game, actorId, victimOwner)) {
          this.bump(actorId, "captures");
        }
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

  /** Commit this match into each seated player's lifetime profile — exactly once,
   *  the first time we broadcast an ended state. The data is already trusted
   *  (server-tallied in `this.stats`), so profiles can't be forged from clients. */
  private recordIfEnded(): void {
    if (this.recorded || !this.game || this.game.phase !== GamePhase.Ended) return;
    this.recorded = true;
    const winner = this.game.winner;
    const winningTeam = this.game.winningTeam;
    const teams = this.mode === "teams";
    const durationMs = Date.now() - this.startedAt;
    for (const pl of this.game.players) {
      const m = this.members.get(pl.id);
      if (!m?.profileId) continue;
      const s = this.stats.get(pl.id) ?? { captures: 0, orbs: 0, powers: 0, lost: 0 };
      // Teams: every member of the surviving squad wins; FFA: the last player standing.
      const won = teams ? winningTeam != null && pl.team === winningTeam : winner === pl.id;
      const lostGame = teams ? winningTeam != null && pl.team !== winningTeam : winner !== null && winner !== pl.id;
      this.store.recordMatch(m.profileId, {
        won,
        lostGame,
        captures: s.captures, lost: s.lost, orbs: s.orbs, powers: s.powers,
        durationMs,
      });
      // Push the refreshed lifetime profile so their card updates without a reload.
      const updated = this.store.getPublic(m.profileId);
      if (updated && m.ws) send(m.ws, { type: "profile", profile: updated });
    }
  }

  private syncClock(): void {
    if (!this.game || this.sandbox) return; // sandbox turns never time out
    this.clock.schedule(this.game.turnDeadline, () => this.onTimeout());
  }

  private onTimeout(): void {
    if (!this.game || this.game.phase !== GamePhase.Playing) return;
    const cur = this.game.currentPlayerId;
    pushLog(this.game, "system", `${playerName(this.game, cur)}'s turn timed out`);
    const owners = this.ownerSnapshot();
    const { events } = applyIntent(this.game, cur, { type: "endTurn" }, Date.now());
    this.accrue(cur, events, owners);
    this.autoSkipStuck(events);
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
    // Sandbox: a pieceId may belong to any player (you control them all), so look it
    // up globally; outside sandbox, fall back to one of the requester's own pieces.
    const target = pieceId
      ? this.game.pieces[pieceId]
      : piecesOf(this.game, playerId)[0];
    if (!target) return;
    applyPickup(target, powerId);
    this.broadcastState([]);
  }

  // --- sandbox board editing (no-ops outside a sandbox room) --------------
  spawnPiece(owner: string, x: number, y: number): void {
    if (!this.sandbox || !this.game) return;
    const g = this.game;
    if (x < 0 || y < 0 || x >= g.width || y >= g.height) return;
    if (Object.values(g.pieces).some((p) => p.x === x && p.y === y)) return; // tile occupied
    if (!g.players.some((p) => p.id === owner)) return;                       // unknown owner
    const id = "p" + g.nextPieceId++;
    g.pieces[id] = { id, owner, x, y, powers: [], flags: defaultFlags() };
    const pl = g.players.find((p) => p.id === owner);
    if (pl) pl.alive = true; // revive an owner you'd previously wiped out
    this.broadcastState([]);
  }

  removePiece(pieceId: string): void {
    if (!this.sandbox || !this.game || !this.game.pieces[pieceId]) return;
    delete this.game.pieces[pieceId];
    this.broadcastState([]);
  }

  clearPieces(owner?: string): void {
    if (!this.sandbox || !this.game) return;
    for (const id of Object.keys(this.game.pieces)) {
      if (!owner || this.game.pieces[id].owner === owner) delete this.game.pieces[id];
    }
    this.broadcastState([]);
  }

  resetSandbox(): void {
    if (this.sandbox) this.startSandbox();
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
    this.recordIfEnded();
    const summary = this.summary();
    const rematchReady = [...this.rematchVotes];
    const shared = computeSharedState(this.game); // territory + piece counts: computed once, reused for every recipient
    for (const m of this.members.values()) {
      if (!m.ws) continue;
      send(m.ws, { type: "state", state: buildClientState(this.game, m.id, { summary, rematchReady, hostId: this.hostId, ...shared }), events });
    }
  }

  /** Tear-down when the room is abandoned: stop the turn clock so it can't keep
   *  rescheduling itself and pinning this Room (and its GameState) in memory. */
  dispose(): void {
    this.clock.clear();
  }
}
