import "./style.css";
import { rcrTiles, POWER_DEFS, BOSS_FOOTPRINT } from "@quadradius/shared";
import type {
  ClientGameState,
  ClientPiece,
  GameEvent,
  GameState,
  Orientation,
  Piece,
  PowerId,
  PublicProfile,
  ServerMessage,
} from "@quadradius/shared";
import { Connection } from "./net/connection";
import { View } from "./render/view";
import "./render/viewEffects"; // augments View.prototype with the power-animation methods
import type { Highlight, PickResult, SfxInfo, PieceStyle, KillcamPlan } from "./render/view";
import { Hud } from "./ui/hud";
import { LobbyUI } from "./ui/lobby";
import { PowerPanel } from "./ui/powerpanel";
import type { PowerActions } from "./ui/powercontrols";
import { ResultsUI } from "./ui/results";
import { ProfileCard } from "./ui/profile";
import { GambitMenu } from "./ui/gambitmenu";
import { Jukebox } from "./ui/jukebox";
import { SandboxPanel } from "./ui/sandbox";
import { BossBar } from "./ui/bossbar";
import { JUKEBOX_TRACKS } from "./jukebox/tracks";
import { AudioManager, BOSS_MUSIC_FILE } from "./audio/audio";
import { clientLegalMoves } from "./input/rules";

const MOVE_COLOR = 0x3bdc8c;
const CAPTURE_COLOR = 0xff6b8a;
const CANDIDATE_COLOR = 0x36c5ff;
const TARGET_COLOR = 0xff4060;
// Premove highlight tints (amber = queued, dimmer amber = candidate destinations).
const PREMOVE_COLOR = 0xffb43c;
const PREMOVE_CAND_COLOR = 0xc88a2e;

// Boss-turn pacing (see playEvents' "bossActed"/"bossMoved" handling): roughly how long
// each act's own animation takes to land, plus a held beat of suspense before the next
// act (or the chase step) is allowed to fire.
const BOSS_ACT_MS = 700;      // beam + shockwave (bossAct)
const BOSS_KIBLAST_MS = 3300; // charge → orb → fire → impact (bossKiBlastBarrage)
const BOSS_SUSPENSE_MS = 1600;

// Ping rate-limit: up to PING_BURST pings within PING_WINDOW_MS before a temporary
// PING_COOLDOWN_MS lockout, to keep the board from being spammed with markers.
const PING_BURST = 3;
const PING_WINDOW_MS = 3000;
const PING_COOLDOWN_MS = 4000;

class App {
  private conn = new Connection();
  private view: View;
  private hud: Hud;
  private lobby: LobbyUI;
  private panel: PowerPanel;
  private results: ResultsUI;
  private profileCard: ProfileCard;
  private jukebox: Jukebox;
  private sandbox: SandboxPanel;
  private bossbar!: BossBar;
  private gambitMenu!: GambitMenu;
  private audio = new AudioManager();
  private pingAt = 0;
  // Boss Mode: periodic taunting laugh while Buu is alive.
  private bossLaughTimer: number | null = null;

  // Persistent player profile (guest-token identity, server-authoritative stats).
  private profile: PublicProfile | null = null;

  // Jukebox (host-controlled in-game music) mirror of the server's authoritative state.
  private jukeIndex = 0;
  private jukePlaying = false;
  private jukeLoadedUrl: string | null = null;

  private state: ClientGameState | null = null;
  private youId = "";
  private token = "";
  private code = "";

  private selectedId: string | null = null;
  private pending: { pieceId: string; power: PowerId; delta?: 1 | -1; mode: "tile" | "piece"; choice?: string } | null = null;
  // Premove (chess.com style): a move queued while it's NOT your turn, run the instant
  // your turn begins (if still legal). `premoveFrom` is the chosen source awaiting a
  // destination; `premove` is the committed from→to.
  private premove: { pieceId: string; x: number; y: number } | null = null;
  private premoveFrom: string | null = null;
  // Ping cooldown bookkeeping (see PING_* constants).
  private boardPingTimes: number[] = [];
  private boardPingCooldownUntil = 0;
  private perfectThemeActiveTurn: string | null = null;
  private outroActive = false; // end-game suspense bed is currently swelling
  private candidates = new Set<string>();
  private inGame = false;
  private animNonce = 0; // incremented each onState call; stale animation callbacks check this
  // Killcam (elimination cutscene) plan for the current batch + a deferred win/lose
  // fanfare so the cutscene can own its climax timing. See computeKillcamPlan.
  private killcamPlan: KillcamPlan | null = null;
  private pendingFanfare: "win" | "lose" | null = null;
  // Nuke detonation pending for the current batch. Like the killcam, its board-wide
  // cutscene OWNS the climax and we defer the results screen until it settles.
  private pendingNuke: { x: number; y: number } | null = null;
  // Boss (Majin Buu) death pending for the current batch. A boss death always ends the
  // match, so it takes top precedence over a killcam/nuke — its cutscene OWNS the climax
  // and we defer the results screen until it settles.
  private pendingBossDeath: { x: number; y: number } | null = null;

  private spyTooltip = (() => {
    const el = document.createElement("div");
    el.style.cssText =
      "position:fixed;display:none;background:rgba(0,10,20,0.92);border:1px solid #44aaff;" +
      "padding:8px 12px;border-radius:6px;font-size:12px;color:#cce6ff;pointer-events:none;z-index:100;max-width:200px;";
    document.body.append(el);
    return el;
  })();

  // Floating "Premove queued — cancel" chip; click to clear (also right-click on board).
  private premoveChip = (() => {
    const el = document.createElement("button");
    el.className = "premove-chip";
    el.style.display = "none";
    el.title = "Cancel premove";
    el.addEventListener("click", () => this.clearPremove());
    document.body.append(el);
    return el;
  })();

  constructor() {
    const appEl = document.getElementById("app")!;
    const ui = document.createElement("div");
    ui.id = "ui";
    document.body.append(ui);

    this.view = new View(appEl);
    // Pickup / perfect-form stingers fired from inside the renderer's animations.
    this.view.onCue = (evt, info) => this.onSfx(evt, info);
    this.lobby = new LobbyUI(ui, {
      onCreate: (name, mapId, playerCount, mode) => { this.syncName(name); this.conn.send({ type: "createRoom", name, mapId, playerCount, mode }); },
      onJoin: (code, name) => { this.syncName(name); this.conn.send({ type: "joinRoom", code, name }); },
      onReady: (ready) => this.conn.send({ type: "setReady", ready }),
      onStart: () => this.conn.send({ type: "startGame" }),
      onKick: (playerId) => this.conn.send({ type: "kickPlayer", playerId }),
      onSetTeam: (team) => this.conn.send({ type: "setTeam", team }),
      onSetColor: (hex) => this.conn.send({ type: "setColor", hex }),
      onSetTurnSeconds: (seconds) => this.conn.send({ type: "setTurnSeconds", seconds }),
      onOpenProfile: () => this.profileCard.open(),
      onLeave: () => this.goHome(),
      onSandbox: () => this.enterSandbox(),
    });
    this.hud = new Hud(ui, {
      onChat: (text) => this.conn.send({ type: "intent", intent: { type: "chat", text } }),
      onResign: () => this.conn.send({ type: "intent", intent: { type: "resign" } }),
      onLeave: () => this.goHome(),
      onToggleMute: () => this.audio.toggleMute(),
      getVolume: () => this.audio.volume(),
      setVolume: (v) => { this.audio.resume(); this.audio.setVolume(v); },
      onProfile: () => this.profileCard.open(),
      onTick: (s) => this.audio.cue("tick", { i: s }),
    });
    this.results = new ResultsUI(ui, {
      onRematch: (vote) => this.conn.send({ type: "rematch", vote }),
      onLeave: () => this.goHome(),
    });
    this.bossbar = new BossBar(ui);
    this.profileCard = new ProfileCard(ui, {
      onRename: (name) => this.conn.send({ type: "updateProfile", name }),
      onColor: (color) => this.conn.send({ type: "updateProfile", color }),
      onTitle: (id) => this.conn.send({ type: "updateProfile", title: id }),
      onAddFriend: (code) => this.conn.send({ type: "addFriend", code }),
      onRemoveFriend: (id) => this.conn.send({ type: "removeFriend", id }),
      onListFriends: () => this.conn.send({ type: "listFriends" }),
    });
    const powerActions: PowerActions = {
      isMyTurn: () => this.canAct(),
      activateOrientation: (pid, power, o, delta) => this.activateOrientation(pid, power, o, delta),
      activateNone: (pid, power) => this.activateNone(pid, power),
      activateDelta: (pid, power, delta) => this.conn.send({ type: "intent", intent: { type: "activatePower", pieceId: pid, power, target: { delta } } }),
      beginTilePower: (pid, power, delta) => this.beginTilePower(pid, power, delta),
      beginPiecePower: (pid, power) => this.beginPiecePower(pid, power),
      beginGambit: (pid) => this.beginGambit(pid),
      previewOrientation: (pid, power, o) => this.previewOrientation(pid, power, o),
      clearPreview: () => this.recomputeHighlights(),
    };
    this.panel = new PowerPanel(ui, powerActions);
    this.gambitMenu = new GambitMenu(ui);
    this.jukebox = new Jukebox(ui, {
      onPrev: () => this.jukeboxSkip(-1),
      onNext: () => this.jukeboxSkip(1),
      onToggle: () => this.jukeboxToggle(),
    });
    this.sandbox = new SandboxPanel(ui, {
      giveAllPowers: () => this.conn.send({ type: "debugGivePowers" }),
      givePower: (powerId) => { if (this.selectedId) this.conn.send({ type: "debugGivePower", powerId, pieceId: this.selectedId }); },
      clearPieces: (owner) => this.conn.send({ type: "debugClearPieces", owner }),
      resetBoard: () => this.conn.send({ type: "debugResetBoard" }),
      leave: () => this.goHome(),
      getSelected: () => this.selectedId,
    });

    this.wireConnection();
    this.wirePointer();
    this.wireButtonSfx();
    this.wireAdminKeys();
    this.startPing();

    // Debug handle — open browser devtools and call:
    //   __qr.debugGivePowers()      → gives every power to all your pieces
    //   __qr.setPieceStyle('crystal'|'totem'|'coin')  → switch piece art direction
    (window as unknown as { __qr: App }).__qr = this;

    const hashCode = location.hash.replace(/^#/, "").toUpperCase().slice(0, 4);
    this.lobby.showEntry(hashCode);
    this.audio.startLobbyMusic();
    this.conn.connect();
  }

  /** Tactile click for lobby/HUD buttons. Skips power buttons (inside .pctrls)
   *  since those fire their own dedicated SFX. Also unlocks the audio context. */
  private wireButtonSfx(): void {
    document.addEventListener("pointerdown", (e) => {
      const btn = (e.target as HTMLElement | null)?.closest?.("button") as HTMLButtonElement | null;
      if (btn && !btn.disabled && !btn.closest(".pctrls")) {
        this.audio.resume();
        this.audio.cue("ui");
      }
    }, true);
  }

  /** Admin-only piece-style switch. Hidden keybind (not a public setting):
   *  Ctrl+Alt+P cycles Coin → Crystal → Totem. Also callable from the console via
   *  `__qr.setPieceStyle(...)`. The choice persists in localStorage. */
  private wireAdminKeys(): void {
    window.addEventListener("keydown", (e) => {
      if (e.ctrlKey && e.altKey && (e.key === "p" || e.key === "P")) {
        e.preventDefault();
        this.cyclePieceStyle();
      }
      // Ctrl+Alt+O — toggle real-glass (refractive) orbs.
      if (e.ctrlKey && e.altKey && (e.key === "o" || e.key === "O")) {
        e.preventDefault();
        const on = !this.view.orbRefractionId();
        this.view.setOrbRefraction(on);
        this.hud.toast(`Glass orbs: ${on ? "on" : "off"}`);
      }
      // Ctrl+Alt+G — toggle GTAO contact shadows (ambient occlusion).
      if (e.ctrlKey && e.altKey && (e.key === "g" || e.key === "G")) {
        e.preventDefault();
        const on = !this.view.ambientOcclusionId();
        this.view.setAmbientOcclusion(on);
        this.hud.toast(`Contact shadows: ${on ? "on" : "off"}`);
      }
      // Backtick — collapse/expand the sandbox panel (ignored while typing in a field).
      if ((e.key === "`" || e.key === "~") && !(e.target as HTMLElement)?.closest?.("input,textarea,select")) {
        if (this.state?.sandbox) { e.preventDefault(); this.sandbox.toggleCollapse(); }
      }
    });
  }

  setPieceStyle(style: PieceStyle): void {
    this.view.setPieceStyle(style);
    this.hud.toast(`Piece style: ${style}`);
  }

  cyclePieceStyle(): void {
    const order: PieceStyle[] = ["coin", "crystal", "totem"];
    const next = order[(order.indexOf(this.view.pieceStyleId()) + 1) % order.length];
    this.setPieceStyle(next);
  }

  private startPing(): void {
    setInterval(() => {
      if (this.conn.connected) { this.pingAt = Date.now(); this.conn.send({ type: "ping" }); }
      else this.hud.setLatency(null);
    }, 3000);
  }

  debugGivePowers(): void {
    this.conn.send({ type: "debugGivePowers" });
  }

  debugGivePower(powerId: string): void {
    this.conn.send({ type: "debugGivePower", powerId });
  }

  /** Click a piece first, then call this to give the power to that specific piece. */
  debugGivePowerToSelected(powerId: string): void {
    if (!this.selectedId) { console.warn("No piece selected — click one first."); return; }
    this.conn.send({ type: "debugGivePower", powerId, pieceId: this.selectedId });
  }

  // --- connection ---------------------------------------------------------
  private wireConnection(): void {
    this.conn.onOpen = () => {
      this.authOrCreateProfile();
      if (this.token && this.code) this.conn.send({ type: "rejoin", code: this.code, token: this.token });
      else if (this.wantSandbox()) this.conn.send({ type: "createSandbox" }); // refresh → straight back into a sandbox
    };
    this.conn.onClose = () => {
      this.hud.toast("Connection lost — reconnecting…");
      setTimeout(() => this.conn.connect(), 1200);
    };
    this.conn.onMessage = (m) => this.handle(m);
  }

  /** On every (re)connect: re-auth the stored guest profile, or mint a new one. */
  private authOrCreateProfile(): void {
    const raw = localStorage.getItem("qr.profile");
    if (raw) {
      try {
        const { id, secret } = JSON.parse(raw) as { id?: string; secret?: string };
        if (id && secret) { this.conn.send({ type: "authProfile", id, secret }); return; }
      } catch { /* malformed — fall through and create a fresh one */ }
    }
    this.conn.send({ type: "createProfile", name: localStorage.getItem("qr.name") || "Player" });
  }

  /** Authoritative profile from the server. Persist the secret (create only),
   *  keep the saved name in sync, and refresh any open profile/lobby UI. */
  private onProfile(profile: PublicProfile, secret?: string): void {
    this.profile = profile;
    if (secret) {
      try { localStorage.setItem("qr.profile", JSON.stringify({ id: profile.id, secret })); } catch { /* ignore */ }
    }
    try { localStorage.setItem("qr.name", profile.name); } catch { /* ignore */ }
    this.profileCard.setProfile(profile);
    this.lobby.setProfile(profile);
    this.lobby.setName(profile.name);
  }

  /** The entry name field edits the profile name (the server's source of truth),
   *  so push a rename before the room message when it changed. */
  private syncName(name: string): void {
    const n = name.trim();
    if (n && this.profile && n !== this.profile.name) this.conn.send({ type: "updateProfile", name: n });
  }

  private handle(m: ServerMessage): void {
    switch (m.type) {
      case "error":
        // Sandbox: a failed rejoin (the dev server restarted) just means "make a fresh one".
        if (this.wantSandbox() && !this.inGame) { this.token = ""; this.code = ""; this.conn.send({ type: "createSandbox" }); break; }
        this.hud.toast(m.message);
        this.audio.play("error");
        this.panel.unlock(); // rejected intent sends no state update — re-arm the buttons
        break;
      case "roomJoined":
        this.youId = m.youId;
        this.token = m.token;
        this.code = m.code;
        location.hash = m.code;
        if (m.lobby.phase === "lobby") { this.lobby.showRoom(m.lobby, this.youId); this.audio.startLobbyMusic(); }
        else this.lobby.hide();
        break;
      case "lobby":
        if (m.lobby.phase === "lobby") { this.lobby.showRoom(m.lobby, this.youId); this.audio.startLobbyMusic(); }
        else this.lobby.hide();
        break;
      case "state":
        this.onState(m.state, m.events);
        break;
      case "chatMessage":
        this.hud.addPrivateChat(m);
        break;
      case "jukebox":
        this.onJukebox(m.index, m.playing);
        break;
      case "profile":
        this.onProfile(m.profile, m.secret);
        break;
      case "profileError":
        // Stored token is stale (e.g. the DB was reset) — drop it and start fresh.
        try { localStorage.removeItem("qr.profile"); } catch { /* ignore */ }
        this.conn.send({ type: "createProfile", name: localStorage.getItem("qr.name") || "Player" });
        break;
      case "friends":
        this.profileCard.setFriends(m.friends);
        break;
      case "boardPing":
        this.view.spawnPing(m.x, m.y, m.color);
        break;
      case "pong":
        this.hud.setLatency(Math.max(0, Date.now() - this.pingAt));
        break;
      case "kicked":
        this.onKicked();
        break;
      default:
        break;
    }
  }

  /** Dev: jump into a solo sandbox game (remembered so a refresh drops you back in). */
  private enterSandbox(): void {
    try { localStorage.setItem("qr.sandbox", "1"); } catch { /* ignore */ }
    this.conn.send({ type: "createSandbox" });
  }
  private wantSandbox(): boolean {
    if (!import.meta.env.DEV) return false; // never auto-enter sandbox in a production build
    try { return localStorage.getItem("qr.sandbox") === "1"; } catch { return false; }
  }

  private goHome(): void {
    try { localStorage.removeItem("qr.sandbox"); } catch { /* ignore */ } // leaving on purpose: don't auto-recreate
    this.view.cancelKillcam();
    this.view.cancelNuke();
    this.view.cancelBossDeathCinematic();
    this.killcamPlan = null;
    this.pendingNuke = null;
    this.pendingBossDeath = null;
    this.pendingFanfare = null;
    this.sandbox.hide();
    this.conn.send({ type: "leaveRoom" });
    this.token = "";
    this.code = "";
    this.inGame = false;
    this.outroActive = false;
    this.state = null;
    this.selectedId = null;
    this.pending = null;
    this.candidates.clear();
    this.premove = null;
    this.premoveFrom = null;
    this.updatePremoveChip();
    this.perfectThemeActiveTurn = null;
    this.audio.stopOutro();
    this.audio.stopIngameMusic();
    this.audio.fadePieceTheme();
    this.bossbar.hide();
    this.stopBossLaugh();
    this.jukebox.hide();
    this.jukeLoadedUrl = null;
    location.hash = "";
    this.results.hide();
    this.hud.clearBanner();
    this.hud.hide();
    this.panel.hide();
    this.view.setBoardVisible(false);
    this.lobby.showEntry();
    this.audio.startLobbyMusic();
  }

  private onKicked(): void {
    try { localStorage.removeItem("qr.sandbox"); } catch { /* ignore */ }
    this.view.cancelKillcam();
    this.view.cancelNuke();
    this.view.cancelBossDeathCinematic();
    this.killcamPlan = null;
    this.pendingNuke = null;
    this.pendingBossDeath = null;
    this.pendingFanfare = null;
    this.sandbox.hide();
    this.token = "";
    this.code = "";
    this.inGame = false;
    this.outroActive = false;
    this.state = null;
    this.selectedId = null;
    this.pending = null;
    this.candidates.clear();
    this.audio.stopOutro();
    this.audio.stopIngameMusic();
    this.audio.fadePieceTheme();
    this.bossbar.hide();
    this.stopBossLaugh();
    this.jukebox.hide();
    this.jukeLoadedUrl = null;
    location.hash = "";
    this.results.hide();
    this.hud.clearBanner();
    this.hud.hide();
    this.panel.hide();
    this.view.setBoardVisible(false);
    this.lobby.showEntry();
    this.hud.toast("You were removed from the room by the host");
  }

  private onState(state: ClientGameState, events: GameEvent[]): void {
    const prevTurn = this.state?.currentPlayerId;
    const prevState = this.state; // snapshot before update (needed for animations)
    const pa = events.find((e) => e.type === "powerActivated");

    // Rematch: the previous match ended and a fresh board just arrived.
    if (this.state?.phase === "ended" && state.phase === "playing") this.onRematchRestart();

    if (!this.inGame) {
      this.inGame = true;
      this.lobby.hide();
      this.audio.fadeLobbyMusic();
      // The in-game bed is now driven by the jukebox: the server sends a "jukebox"
      // message right after this first state, which starts track 0 (see onJukebox).
      this.hud.show();
      this.panel.show();
      this.jukebox.show();
      this.state = state;
      this.applyViewUpdate(state, events, prevTurn, false);
      return;
    }

    // Each call gets a unique nonce. If a newer onState call runs while an animation
    // is in flight (e.g. a reconnect triggers broadcastState mid-animation), the old
    // callback will see a stale nonce and bail instead of reverting the newer state.
    const nonce = ++this.animNonce;

    // Did an enemy's LAST piece just fall? Stage a killcam after the board settles
    // (consumed inside applyViewUpdate). Runs even when a power cinematic precedes it.
    // Only OVERWRITE with a real plan — never clobber a still-pending plan with null. A
    // stray state mid-cinematic (e.g. a click during the ~2s acid effect) otherwise wiped
    // the elimination's plan before it could play (bug 8).
    const kc = this.computeKillcamPlan(events, prevState, state);
    if (kc) this.killcamPlan = kc;

    // A cinematic owns ALL audio for the power it visualises: its phase hooks
    // (onAudio) drive dedicated, layered, adaptive sounds. When one runs we suppress
    // the generic per-event sfx (move/capture) so nothing double-fires.
    const animated = this.view.triggerPowerEffect(
      events,
      prevState,
      () => {
        if (this.animNonce !== nonce) return; // superseded — a newer state already applied
        this.state = state;
        this.applyViewUpdate(state, events, prevTurn, true, prevState);
      },
      (evt, info) => this.onSfx(evt, info),
    );
    if (!animated) {
      // No cinematic — give immediate "cast" feedback for any activated power, then
      // apply state + play per-event sfx normally.
      if (pa && pa.type === "powerActivated") this.audio.playPower(pa.power);
      this.state = state;
      this.applyViewUpdate(state, events, prevTurn, false, prevState);
    }
  }

  /** Route a phase-sound through the audio engine AND let the renderer turn impact
   *  cues into a camera kick — so the same hit that's voiced also shakes the screen. */
  private onSfx(evt: string, info?: SfxInfo): void {
    this.audio.cue(evt, info);
  }

  /** True while any board cutscene (elimination killcam or nuke detonation) owns the
   *  camera — used to suppress hover/click/ping input for its duration. */
  private cinematicRunning(): boolean {
    return this.view.killcamRunning() || this.view.nukeRunning() || this.view.bossDeathRunning();
  }

  private applyViewUpdate(state: ClientGameState, events: GameEvent[], prevTurn: string | undefined, cinematic: boolean, prevState: ClientGameState | null = null): void {
    // Drop a stale selection (piece captured, or no longer ours — though in a sandbox
    // you may control any piece, so only drop it if the piece is gone).
    if (this.selectedId && !state.pieces.some((p) => p.id === this.selectedId && (state.sandbox || p.owner === this.youId))) {
      this.selectedId = null;
    }
    if (!this.canAct()) this.pending = null;

    // Suck collected orbs into the grabbing piece — must run before setState so the
    // static orb is handed off to the pickup cinematic instead of just fading.
    this.view.consumeOrbPickups(events);
    // A nuke wipes the whole board in a single tick. Applying that instantly would turn
    // every piece to an obsidian husk before the cutscene's warhead even lands — defer
    // the board sync until the cinematic's actual detonation moment (see below).
    const nukeEvt = events.some((e) => e.type === "nukeDetonated");
    if (!nukeEvt) this.view.setState(state);
    this.hud.update(state);
    this.bossbar.update(state);
    this.updateBossLaugh(state);
    this.panel.update(state, this.selectedId);
    this.jukebox.setHost(this.isHost()); // only the host gets transport controls
    if (state.sandbox) this.sandbox.show(state); else this.sandbox.hide();

    // Shared spotlight: prefer the server-broadcast selection (visible to all players)
    // so every observer sees the same spinning ring. Fall back to local selection when
    // no server spotlight is active (e.g. non-turn local browsing).
    const spotlight = state.phase === "playing" ? state.selectedPieceId : null;
    this.view.setSelection(spotlight ?? this.selectedId);
    this.view.setSharedSelection(spotlight);
    const sp = spotlight ? state.pieces.find((p) => p.id === spotlight) : undefined;
    const isPerfectPiece = !!sp && !!sp.cueJumpProof && !!sp.cueClimb && !!sp.cueDiagonal && (sp.cueGrow ?? 0) > 0;
    if (isPerfectPiece) {
      this.perfectThemeActiveTurn = state.currentPlayerId;
      this.audio.startPieceTheme();
    } else if (this.perfectThemeActiveTurn !== null && this.perfectThemeActiveTurn !== state.currentPlayerId) {
      // Turn actually changed — safe to fade now
      this.perfectThemeActiveTurn = null;
      this.audio.fadePieceTheme();
    }
    // If perfectThemeActiveTurn === currentPlayerId but piece was deselected mid-turn,
    // do nothing — theme keeps playing until the turn ends.

    this.recomputeHighlights();

    // If a premove is queued and it just became our turn, fire it now (if still legal).
    this.maybeRunPremove();

    // Nuke's per-piece capture bursts (and its own captured-event sfx) are suppressed
    // inside playEvents when nukeEvt is set — the cutscene stages the destruction itself,
    // timed to the detonation, instead of every victim popping instantly.
    this.playEvents(events, prevTurn, cinematic || nukeEvt, prevState);

    // Killcam: when an enemy's last piece falls we run a cutscene and DEFER the
    // end-screen + outro-result music until the camera has settled back. The board
    // is already updated (piece gone, capture burst fired) so the cutscene orbits the
    // fresh aftermath. With no elimination this just runs the end-of-state work inline.
    const plan = this.killcamPlan;
    this.killcamPlan = null;
    const nuke = this.pendingNuke;
    this.pendingNuke = null;
    const bossDeath = this.pendingBossDeath;
    this.pendingBossDeath = null;
    if (bossDeath) {
      // A boss death always ends the match — it can't co-occur with a killcam (no Player
      // was eliminated) or a nuke (different intent path), but check it first regardless
      // since it takes top precedence.
      this.view.startBossDeathCinematic(bossDeath.x, bossDeath.y, () => this.finishStateUpdate(state), (evt, info) => this.onSfx(evt, info));
    } else if (nuke) {
      // The Nuke's board-wide cutscene owns the finish (and wins the match), so it takes
      // precedence over any elimination killcam this batch. The board sync (pieces gone,
      // obsidian husks on the scorched tiles) happens inside the cinematic, right at the
      // moment of detonation — not before.
      this.view.startNukeCinematic(nuke.x, nuke.y, () => this.finishStateUpdate(state), (evt, info) => this.onSfx(evt, info), () => this.view.setState(state));
    } else if (plan) {
      this.view.startKillcam(plan, () => this.finishStateUpdate(state), (evt, info) => this.onSfx(evt, info));
    } else {
      this.finishStateUpdate(state);
    }
  }

  /** The end-of-state work (suspense music + results overlay). Split out so a killcam
   *  can defer it until its cutscene finishes. */
  private finishStateUpdate(state: ClientGameState): void {
    // A deferred win/lose fanfare (held back so the killcam owns the climax beat).
    if (this.pendingFanfare) { this.audio.play(this.pendingFanfare); this.pendingFanfare = null; }

    // End-game suspense bed: swell as a side nears elimination, muffle on the result.
    this.updateOutroMusic(state);

    if (state.phase === "ended") {
      // A Perfect-Piece theme can still be looping from the deciding turn — stop it
      // so it doesn't bleed across the results screen (and into a rematch).
      if (this.perfectThemeActiveTurn !== null) { this.perfectThemeActiveTurn = null; this.audio.fadePieceTheme(); }
      this.hud.clearBanner();
      this.results.update(state); // results + rematch overlay (replaces the old banner)
    } else {
      this.results.hide();
      this.hud.clearBanner();
    }
  }

  /** Start/stop Buu's periodic taunting laugh while he's alive and the match is live. */
  private updateBossLaugh(state: ClientGameState): void {
    const active = !!state.boss && state.phase === "playing";
    if (active && this.bossLaughTimer == null) {
      this.bossLaughTimer = window.setInterval(() => {
        if (Math.random() < 0.5) this.audio.cue("boss_laugh"); // cue() no-ops while muted
      }, 9000);
    } else if (!active) {
      this.stopBossLaugh();
    }
  }

  private stopBossLaugh(): void {
    if (this.bossLaughTimer != null) { clearInterval(this.bossLaughTimer); this.bossLaughTimer = null; }
  }

  /** Build a killcam plan when an enemy's LAST piece is destroyed this batch, else null.
   *  Focuses the victim's final tile; carries colours/names for the spectacle + banner.
   *  Skips sandbox rooms and pure-resign eliminations (those aren't a "kill"). */
  private computeKillcamPlan(events: GameEvent[], prevState: ClientGameState | null, state: ClientGameState): KillcamPlan | null {
    if (!prevState || state.sandbox) return null;
    // The Nuke runs its own board-wide cinematic — don't also stage an elimination killcam.
    if (events.some((e) => e.type === "nukeDetonated")) return null;
    const elims = events.filter((e): e is Extract<GameEvent, { type: "playerEliminated" }> => e.type === "playerEliminated");
    if (elims.length === 0) return null;
    const caps = events.filter((e): e is Extract<GameEvent, { type: "captured" }> => e.type === "captured");
    if (caps.length === 0) return null;

    const ownerOf = (pieceId: string) => prevState.pieces.find((p) => p.id === pieceId)?.owner;
    const colorOf = (playerId: string | undefined) => prevState.players.find((p) => p.id === playerId)?.color ?? "#ffd089";
    const nameOf = (playerId: string | undefined) => prevState.players.find((p) => p.id === playerId)?.name ?? "Player";

    const over = events.find((e) => e.type === "gameOver");
    // Primary victim = the game-ender if this blow ended the match, else the last out.
    const primaryId = elims[elims.length - 1].player;

    // The victim's lost pieces this batch (skip pure resign — not a "kill"). The last
    // one is their final piece → the killcam's focus tile.
    const victimCaps = caps.filter((c) => ownerOf(c.pieceId) === primaryId && c.cause !== "resign");
    if (victimCaps.length === 0) return null;
    const last = victimCaps[victimCaps.length - 1];

    // Attacker: whoever activated the deciding power, else the player who just moved.
    const pa = events.find((e) => e.type === "powerActivated");
    const killerId = (pa && pa.type === "powerActivated") ? pa.player : prevState.currentPlayerId;

    // Debris: every OTHER piece that fell this blow, for the wider shots.
    const debris = caps
      .filter((c) => !(c.x === last.x && c.y === last.y) && c.cause !== "resign")
      .slice(0, 6)
      .map((c) => ({ x: c.x, y: c.y, color: colorOf(ownerOf(c.pieceId)) }));

    return {
      x: last.x, y: last.y,
      color: colorOf(primaryId),
      killerColor: colorOf(killerId),
      victimName: nameOf(primaryId),
      killerName: nameOf(killerId),
      finalBlow: !!over,
      debris,
    };
  }

  /** End-game suspense / outro layer. Keyed on the most fragile surviving side so
   *  it generalises to any player count: as someone is whittled down to their last
   *  piece or two the custom outro track swells in (clear); once the match is
   *  decided it ducks to a muffled, far-off version under the results screen. */
  private updateOutroMusic(_state: ClientGameState): void {
    // End-game suspense/outro REMOVED per playtest feedback — it wasn't enjoyable. The
    // in-game jukebox bed simply plays through the endgame and results screen now.
  }

  /** A fresh match arrived after a rematch vote — clear end-screen + stale selection. */
  private onRematchRestart(): void {
    this.view.cancelKillcam();
    this.view.cancelNuke();
    this.view.cancelBossDeathCinematic();
    this.killcamPlan = null;
    this.pendingNuke = null;
    this.pendingBossDeath = null;
    this.pendingFanfare = null;
    this.results.hide();
    this.hud.clearBanner();
    this.selectedId = null;
    this.pending = null;
    this.candidates.clear();
    this.premove = null;
    this.premoveFrom = null;
    this.updatePremoveChip();
    this.perfectThemeActiveTurn = null;
    this.audio.fadePieceTheme(); // kill any Perfect-Piece theme left over from last match
    this.outroActive = false;
    this.audio.stopOutro();      // and the end-game suspense bed
    this.audio.resumeIngameMusic(2500); // fresh match — bring the in-game bed back up
    this.view.setSelection(null);
    this.view.setHighlights([]);
  }

  private playEvents(events: GameEvent[], prevTurn?: string, cinematic = false, prevState: ClientGameState | null = null): void {
    // A nuke wipe destroys every other piece as one big batch of "captured" events —
    // the cutscene stages that destruction itself (obsidian husks + mushroom cloud) right
    // at detonation, so skip the generic per-piece burst/sfx entirely for this batch.
    const nukeWipe = events.some((e) => e.type === "nukeDetonated");
    // Boss turn pacing: each act/move beat is scheduled this many ms out (see "bossActed").
    let bossDelay = 0;
    for (const e of events) {
      switch (e.type) {
        // move/capture are visualised (and voiced) by a running cinematic — skip them
        // there so the dedicated phase sounds aren't doubled by generic beeps.
        case "moved":         if (!cinematic) this.audio.play("move"); break;
        case "captured":
          if (nukeWipe) break;
          if (!cinematic) { this.audio.play("capture"); }
          // Soul-wisp burst in the victim's colour (owner taken from the pre-update snapshot).
          this.view.spawnCaptureBurst(e.x, e.y, this.victimColor(e.pieceId, prevState));
          break;
        case "orbCollected":  this.audio.play("orb"); break;
        case "orbsSpawned":   this.audio.play("orbSpawn"); break;
        case "upgradeStripped":
          // Sniper Sight cracked a Jump Proof shield (piece survives). Impact + shatter.
          this.audio.play("capture");
          this.view.spawnShieldShatter(e.x, e.y);
          break;
        case "turretDeployed":
          this.audio.cue("pickup_climb"); // mechanical deploy chirp
          break;
        case "turretFired":
          this.audio.play("capture");
          this.view.spawnTurretSpray(e.fromX, e.fromY, e.x, e.y);
          break;
        case "immunityActivated":
          this.audio.cue("pickup_jumpproof"); // drone spin-up
          break;
        case "immunityBlocked":
          this.audio.play("capture");
          this.view.spawnDroneIntercept(e.x, e.y);
          break;
        case "immunityExpired":
          this.view.spawnDronePowerDown(e.x, e.y);
          break;
        case "nukeDetonated":
          // Defer the cutscene: applyViewUpdate launches it after the board settles and
          // holds the results screen until it finishes (like the killcam). The cinematic
          // owns the blast SFX; the gameOver handler defers the win/lose sting too.
          this.pendingNuke = { x: e.x, y: e.y };
          break;
        case "kingCrimsonTriggered":
          this.audio.play("error"); // glitchy time-skip sting
          this.view.startKingCrimsonGlitch(e.x, e.y, e.fromX, e.fromY);
          break;
        case "fusionPerformed":
          this.audio.cue("perfect_form");
          this.view.startFusionDance(e.x, e.y, e.fromX, e.fromY);
          break;
        // --- Boss Mode (Majin Buu) ---
        // A boss turn is one or more mayhem acts followed by a chase step. Firing them
        // all in the same tick made Buu act and move simultaneously — no suspense. Each
        // act/move beat is instead staged `bossDelay` ms out, and every beat pushes the
        // next one back by its own animation length plus a beat of held suspense so the
        // next act (or the chase step) only starts once the last one has landed.
        case "bossActed": {
          const delay = bossDelay;
          const dur = e.action === "kiblast" ? BOSS_KIBLAST_MS : BOSS_ACT_MS;
          window.setTimeout(() => {
            if (e.action === "kiblast") {
              // Multi-phase cinematic (charge → orb → fire → impact) drives its own SFX
              // beats via onAudio, unlike the immediate cue() calls below.
              this.view.bossKiBlastBarrage(e.targetX, e.targetY, e.tiles, (evt, info) => this.onSfx(evt, info));
            } else {
              this.audio.cue(e.action === "lava" ? "boss_destroy" : "boss_stomp");
              this.audio.cue("boss_laser");
              this.view.bossAct(e.action, e.targetX, e.targetY, e.tiles);
            }
          }, delay);
          bossDelay = delay + dur + BOSS_SUSPENSE_MS;
          break;
        }
        case "bossDamaged":
          this.audio.cue("boss_hit");
          this.view.bossHit(e.x, e.y); // squash/stretch + red flash (bar already drained from state)
          break;
        case "bossStunned":
          this.audio.cue("emp_shock");
          this.view.bossStunned(); // cyan squash — EMP'd, sitting this act out
          break;
        // goblinSpawned/goblinMoved/goblinDied are consumed entirely by the Goblins
        // cinematic (startGoblinsEffect) — no generic handling needed here.
        case "bossDefeated":
          // Defer the cutscene: applyViewUpdate launches it after the board settles and
          // holds the results screen until it finishes (like the killcam/nuke). The
          // cinematic owns its own SFX beats; the gameOver handler defers the win fanfare too.
          this.pendingBossDeath = { x: e.x, y: e.y };
          break;
        case "bossMoved":
          window.setTimeout(() => {
            this.audio.cue(e.newTarget ? "boss_roar" : "boss_stomp");
            this.view.bossMove(e.cx, e.cy, e.facingX, e.facingY);
            if (e.stomped.length) this.view.bossStomp(e.stomped);
            if (e.newTarget) this.view.bossRoar(e.cx, e.cy);
          }, bossDelay);
          break;
        // powerActivated cast is handled in onState (immediate feedback / cinematic-owned).
        case "gameOver": {
          const myTeam = this.state?.players.find((p) => p.id === this.youId)?.team ?? null;
          const won = e.winningTeam != null ? myTeam === e.winningTeam : e.winner === this.youId;
          // If a killcam or nuke cutscene is staging the finish, hold the fanfare for its
          // climax beat (finishStateUpdate plays it once the camera settles).
          if (this.killcamPlan || this.pendingNuke || this.pendingBossDeath) this.pendingFanfare = won ? "win" : "lose";
          else this.audio.play(won ? "win" : "lose");
          break;
        }
        default: break;
      }
    }
    if (this.state && this.state.currentPlayerId !== prevTurn && this.isMyTurn()) {
      this.audio.play("turn");
      this.hud.flashYourTurn();
    }
  }

  // --- jukebox (host-controlled in-game music) ----------------------------
  private isHost(): boolean {
    return !!this.state && this.state.hostId === this.youId;
  }

  /** Host: advance/rewind the playlist (wraps). Server validates host + relays to all. */
  private jukeboxSkip(dir: number): void {
    if (!this.isHost()) return;
    const n = JUKEBOX_TRACKS.length;
    if (!n) return;
    const index = (((this.jukeIndex + dir) % n) + n) % n;
    this.conn.send({ type: "jukebox", index, playing: true });
  }

  /** Host: play/pause the current track for everyone. */
  private jukeboxToggle(): void {
    if (!this.isHost()) return;
    this.conn.send({ type: "jukebox", index: this.jukeIndex, playing: !this.jukePlaying });
  }

  /** Authoritative jukebox state from the server — mirror it into the bed + the UI.
   *  A genuine track change (different URL) (re)starts playback and pops the card;
   *  a same-track message just resumes/pauses. */
  private onJukebox(index: number, playing: boolean): void {
    const n = JUKEBOX_TRACKS.length;
    const idx = n ? (((index % n) + n) % n) : 0;
    const track = JUKEBOX_TRACKS[idx] ?? null;
    this.jukeIndex = idx;
    this.jukePlaying = playing;

    // Boss Mode: the default bed (track 0) is Majin Buu's theme. The host can still skip
    // to another track, which plays normally. (If boss_theme.mp3 is absent the bed is just
    // silent — procedural boss SFX keep the fight audible.)
    const bossBed = !!this.state?.boss && idx === 0;
    const url = bossBed ? BOSS_MUSIC_FILE : track?.url ?? null;

    if (playing && url) {
      if (this.jukeLoadedUrl !== url) {
        this.audio.playJukeboxTrack(url);
        this.jukeLoadedUrl = url;
        if (!bossBed && track) this.jukebox.announce(track); // "Now Playing" card slides up
      } else {
        this.audio.resumeJukebox();
      }
    } else if (!playing) {
      this.audio.pauseJukebox();
    }
    this.jukebox.update(track, idx, n, playing);
  }

  // --- interaction --------------------------------------------------------
  private isMyTurn(): boolean {
    return !!this.state && this.state.phase === "playing" && this.state.currentPlayerId === this.youId;
  }

  /** May the local player act right now? Normally only on their own turn; in a
   *  sandbox they have god-mode control of every piece, any time. */
  private canAct(): boolean {
    return this.isMyTurn() || !!this.state?.sandbox;
  }

  private piece(id: string | null): ClientPiece | undefined {
    return id ? this.state?.pieces.find((p) => p.id === id) : undefined;
  }

  /** Colour of a (now-captured) piece's owner, read from the pre-update snapshot. */
  private victimColor(pieceId: string, prevState: ClientGameState | null): string {
    const victim = prevState?.pieces.find((q) => q.id === pieceId);
    return prevState?.players.find((pl) => pl.id === victim?.owner)?.color ?? "#ffd089";
  }

  /** Double-click ping: fan a visual marker to the room, rate-limited to PING_BURST
   *  pings per PING_WINDOW_MS before a short cooldown. Our own marker comes back via
   *  the server broadcast, so there's no separate local echo. */
  private tryBoardPing(x: number, y: number): void {
    if (!this.state || this.state.phase !== "playing") return;
    const now = performance.now();
    if (now < this.boardPingCooldownUntil) { this.hud.toast("Ping cooling down…"); return; }
    this.boardPingTimes = this.boardPingTimes.filter((t) => now - t < PING_WINDOW_MS);
    this.boardPingTimes.push(now);
    this.conn.send({ type: "boardPing", x, y });
    if (this.boardPingTimes.length >= PING_BURST) {
      this.boardPingCooldownUntil = now + PING_COOLDOWN_MS;
      this.boardPingTimes = [];
      this.hud.toast("Ping on cooldown");
    }
  }

  private wirePointer(): void {
    const dom = this.view.renderer.domElement;
    dom.addEventListener("pointermove", (e) => {
      if (this.cinematicRunning()) { this.view.setHover(null); this.spyTooltip.style.display = "none"; return; }
      const pick = this.view.pick(e.clientX, e.clientY);
      this.view.setHover(pick);
      this.updateSpyTooltip(pick, e.clientX, e.clientY);
    });
    dom.addEventListener("pointerleave", () => { this.spyTooltip.style.display = "none"; });
    dom.addEventListener("pointerdown", () => this.audio.resume());
    dom.addEventListener("click", (e) => { if (this.cinematicRunning()) return; this.handleClick(this.view.pick(e.clientX, e.clientY)); });
    // Double-click any tile to drop a visual ping for the whole room (cooldown-limited).
    dom.addEventListener("dblclick", (e) => {
      if (this.cinematicRunning()) return;
      const point = this.view.pickExactPoint(e.clientX, e.clientY);
      // The server rejects non-integer tile coords, and the raycast hit point is a
      // continuous position across the tile face — round to the tile index it landed on.
      if (point) this.tryBoardPing(Math.round(point.x), Math.round(point.y));
    });
    dom.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      if (this.state?.sandbox) this.sandbox.clearTool(); // cancel spawn/delete mode
      if (this.premove || this.premoveFrom) { this.clearPremove(); return; } // right-click cancels a queued premove first
      this.deselect();
    });
  }

  private updateSpyTooltip(pick: PickResult | null, cx: number, cy: number): void {
    const s = this.state;
    const hide = () => { this.spyTooltip.style.display = "none"; };
    if (!s || !pick?.pieceId) return hide();
    const piece = s.pieces.find((p) => p.id === pick.pieceId);
    if (!piece) return hide();

    const teamOf = (id: string) => s.players.find((p) => p.id === id)?.team ?? null;
    const isMine = piece.owner === this.youId;
    const myTeam = teamOf(this.youId);
    const isAlly = !isMine && myTeam !== null && myTeam === teamOf(piece.owner);
    const buggedByMe = !isMine && !isAlly && (piece.bugged?.includes(this.youId) ?? false);

    let title = "";
    let titleColor = "#44aaff";
    const rows: { text: string; color?: string }[] = [];

    if (isMine && piece.bugged && piece.bugged.length) {
      // Feature 4: tell the owner WHICH players have planted Spyware on this piece.
      title = "SPIED BY";
      titleColor = "#ff5a6a";
      for (const spyId of piece.bugged) {
        const spy = s.players.find((p) => p.id === spyId);
        rows.push({ text: spy?.name ?? "Unknown", color: spy?.color });
      }
    } else if (isAlly && piece.powers?.length) {
      // Feature 5: teammates can read each other's inventory on hover.
      title = "ALLY INTEL";
      titleColor = "#3bff9d";
      for (const pw of piece.powers) rows.push({ text: POWER_DEFS[pw.id]?.name ?? pw.id });
    } else if (buggedByMe && piece.powers?.length) {
      title = "SPY INTEL";
      for (const pw of piece.powers) rows.push({ text: POWER_DEFS[pw.id]?.name ?? pw.id });
    } else {
      return hide();
    }

    // DOM-built (not innerHTML) so player names can't inject markup.
    this.spyTooltip.replaceChildren();
    const head = document.createElement("b");
    head.style.cssText = `color:${titleColor};font-size:11px`;
    head.textContent = title;
    this.spyTooltip.append(head);
    for (const r of rows) {
      this.spyTooltip.append(document.createElement("br"));
      const span = document.createElement("span");
      span.textContent = "• " + r.text;
      if (r.color) span.style.color = r.color;
      this.spyTooltip.append(span);
    }
    this.spyTooltip.style.display = "block";
    this.spyTooltip.style.left = cx + 12 + "px";
    this.spyTooltip.style.top = cy - 8 + "px";
  }

  private handleClick(pick: PickResult | null): void {
    if (!this.state) return;

    // Sandbox board tools (spawn / delete) take priority over normal selection.
    const tool = this.state.sandbox ? this.sandbox.tool() : null;
    if (tool && pick) {
      if (tool.type === "spawn") this.conn.send({ type: "debugSpawnPiece", owner: tool.owner, x: pick.x, y: pick.y });
      else if (tool.type === "delete" && pick.pieceId) this.conn.send({ type: "debugRemovePiece", pieceId: pick.pieceId });
      return;
    }

    // Premove: when it is NOT your turn (real game only), clicks build a queued move
    // instead of doing nothing. It runs automatically the instant your turn starts.
    if (this.state.phase === "playing" && !this.canAct()) {
      this.handlePremoveClick(pick);
      return;
    }

    if (this.pending) {
      const hit = pick && this.candidates.has(pick.x + "," + pick.y);
      if (hit && this.pending.mode === "piece" && pick.pieceId) {
        this.conn.send({
          type: "intent",
          intent: { type: "activatePower", pieceId: this.pending.pieceId, power: this.pending.power, target: { pieceId: pick.pieceId, choice: this.pending.choice } },
        });
      } else if (hit && this.pending.mode === "tile") {
        this.conn.send({
          type: "intent",
          intent: { type: "activatePower", pieceId: this.pending.pieceId, power: this.pending.power, target: { x: pick.x, y: pick.y, delta: this.pending.delta } },
        });
      }
      this.pending = null;
      this.candidates.clear();
      this.recomputeHighlights();
      return;
    }

    if (pick?.pieceId) {
      const p = this.piece(pick.pieceId);
      if (p && (this.state.sandbox || p.owner === this.youId)) {
        this.selectPiece(pick.pieceId);
        return;
      }
    }

    const sel = this.piece(this.selectedId);
    if (sel && this.canAct() && pick && clientLegalMoves(this.state, sel).some((m) => m.x === pick.x && m.y === pick.y)) {
      this.conn.send({ type: "intent", intent: { type: "move", pieceId: sel.id, x: pick.x, y: pick.y } });
      this.deselect();
      return;
    }

    this.deselect();
  }

  private selectPiece(id: string): void {
    this.selectedId = id;
    this.pending = null;
    this.candidates.clear();
    this.audio.resume();
    this.audio.play("select");
    // Broadcast the spotlight → shared outline + theme. In a sandbox this also tells the
    // server which piece you're driving (it makes that piece's owner the current player).
    if (this.canAct()) this.conn.send({ type: "intent", intent: { type: "select", pieceId: id } });
    this.view.setSelection(id);
    this.panel.update(this.state!, id);
    this.recomputeHighlights();
  }

  private deselect(): void {
    // Tell the server to drop the shared spotlight (no-op server-side if the turn
    // already ended, which clears it anyway).
    if (this.canAct() && this.selectedId) this.conn.send({ type: "intent", intent: { type: "select", pieceId: null } });
    this.selectedId = null;
    this.pending = null;
    this.candidates.clear();
    this.view.setSelection(null);
    if (this.state) { this.panel.update(this.state, null); }
    this.recomputeHighlights();
  }

  // --- premove (queue a move while it's not your turn) ---------------------
  /** Build a premove from board clicks: first click picks one of YOUR pieces, the
   *  second picks a (currently-legal-looking) destination. Best-effort like chess.com —
   *  the board may shift before your turn, in which case it's silently dropped. */
  private handlePremoveClick(pick: PickResult | null): void {
    if (!this.state) return;

    // Click one of your own pieces → choose it as the premove source.
    if (pick?.pieceId) {
      const p = this.piece(pick.pieceId);
      if (p && p.owner === this.youId) {
        this.premoveFrom = pick.pieceId;
        this.premove = null;
        this.selectedId = pick.pieceId; // local-only highlight (no server select off-turn)
        this.view.setSelection(pick.pieceId);
        this.panel.update(this.state, pick.pieceId); // show its powers even though it's not our turn
        this.audio.play("select");
        this.updatePremoveChip();
        this.recomputeHighlights();
        return;
      }
    }

    // With a source chosen, click a candidate destination → commit the premove.
    if (this.premoveFrom) {
      const src = this.piece(this.premoveFrom);
      if (src && pick && clientLegalMoves(this.state, src).some((m) => m.x === pick.x && m.y === pick.y)) {
        this.premove = { pieceId: this.premoveFrom, x: pick.x, y: pick.y };
        this.premoveFrom = null;
        this.selectedId = null;
        this.view.setSelection(null);
        this.panel.update(this.state, null);
        this.hud.toast("Premove queued — runs when your turn starts");
        this.updatePremoveChip();
        this.recomputeHighlights();
        return;
      }
    }

    // Clicked empty space / an enemy / a non-candidate → clear any pending premove.
    this.clearPremove();
  }

  /** Run the queued premove the moment it becomes our turn (if it's still legal).
   *  Premoves only ever exist while it's NOT our turn, so the first state that flips
   *  the turn to us is the trigger; the server still validates the emitted move. */
  private maybeRunPremove(): void {
    if (!this.premove || !this.state || !this.isMyTurn()) return;
    const mv = this.premove;
    const src = this.piece(mv.pieceId);
    const legal = !!src && clientLegalMoves(this.state, src).some((m) => m.x === mv.x && m.y === mv.y);
    this.clearPremove();
    if (legal) {
      this.hud.toast("Premove executed");
      this.conn.send({ type: "intent", intent: { type: "move", pieceId: mv.pieceId, x: mv.x, y: mv.y } });
    } else {
      this.hud.toast("Premove cancelled — no longer legal");
    }
  }

  private clearPremove(): void {
    if (!this.premove && !this.premoveFrom) return;
    const wasSource = this.premoveFrom;
    this.premove = null;
    this.premoveFrom = null;
    // Drop the local-only highlight we borrowed for the source (only off-turn).
    if (wasSource && !this.canAct() && this.selectedId === wasSource) {
      this.selectedId = null;
      this.view.setSelection(null);
      if (this.state) this.panel.update(this.state, null);
    }
    this.updatePremoveChip();
    this.recomputeHighlights();
  }

  private updatePremoveChip(): void {
    if (this.premove) {
      this.premoveChip.textContent = "⟳ Premove queued · click to cancel";
      this.premoveChip.style.display = "";
    } else if (this.premoveFrom) {
      this.premoveChip.textContent = "⟳ Pick a destination · click to cancel";
      this.premoveChip.style.display = "";
    } else {
      this.premoveChip.style.display = "none";
    }
  }

  private activateOrientation(pieceId: string, power: PowerId, orientation: Orientation, delta?: 1 | -1): void {
    if (!this.canAct()) return;
    this.conn.send({ type: "intent", intent: { type: "activatePower", pieceId, power, target: { orientation, delta } } });
    this.recomputeHighlights();
  }

  private activateNone(pieceId: string, power: PowerId): void {
    if (!this.canAct()) return;
    this.conn.send({ type: "intent", intent: { type: "activatePower", pieceId, power, target: {} } });
    this.recomputeHighlights();
  }

  private beginTilePower(pieceId: string, power: PowerId, delta?: 1 | -1): void {
    if (!this.canAct() || !this.state) return;
    this.pending = { pieceId, power, delta, mode: "tile" };
    this.candidates = this.computeCandidates(pieceId, power);
    this.hud.toast("Click a highlighted tile (right-click to cancel)");
    this.recomputeHighlights();
  }

  private beginPiecePower(pieceId: string, power: PowerId): void {
    if (!this.canAct() || !this.state) return;
    this.pending = { pieceId, power, mode: "piece" };
    this.candidates = this.computePieceTargets(pieceId, power);
    const msg = (power as string) === "nuke" ? "Click one of YOUR pieces to shield (right-click to cancel)"
      : "Click a highlighted piece (right-click to cancel)";
    this.hud.toast(msg);
    this.recomputeHighlights();
  }

  /** Gambit: pop the reward menu first, then enter piece-pick mode carrying the chosen
   *  reward so the click sends { pieceId, choice }. */
  private beginGambit(pieceId: string): void {
    if (!this.canAct() || !this.state) return;
    this.gambitMenu.open((choice) => {
      if (!this.canAct() || !this.piece(pieceId)) return; // turn/piece may have changed while the menu was open
      this.pending = { pieceId, power: "gambit" as PowerId, mode: "piece", choice };
      this.candidates = this.computePieceTargets(pieceId, "gambit" as PowerId);
      this.hud.toast(choice === "fusion" ? "Click a piece to FUSE with (right-click cancels)" : "Click a piece to SACRIFICE (right-click cancels)");
      this.recomputeHighlights();
    });
  }

  private computeCandidates(pieceId: string, power: PowerId): Set<string> {
    const set = new Set<string>();
    const s = this.state!;
    const p = this.piece(pieceId);
    if (!p) return set;
    const occupied = new Set(s.pieces.map((q) => q.x + "," + q.y));
    const orbAt = new Set(s.orbs.map((o) => o.x + "," + o.y));
    const turretAt = new Set(s.turrets.map((tr) => tr.x + "," + tr.y));
    const tile = (x: number, y: number) => s.tiles[y * s.width + x];
    const cheb = (x: number, y: number) => Math.max(Math.abs(x - p.x), Math.abs(y - p.y));

    for (let y = 0; y < s.height; y++) {
      for (let x = 0; x < s.width; x++) {
        const t = tile(x, y);
        const key = x + "," + y;
        const empty = !occupied.has(key) && !orbAt.has(key);
        if (power === ("teleport" as PowerId)) {
          if (t.kind === "normal" && empty) set.add(key);
        } else if (power === ("multiply" as PowerId)) {
          if (cheb(x, y) === 1 && t.kind === "normal" && empty) set.add(key);
        } else if (power === ("turret" as PowerId)) {
          if (cheb(x, y) === 1 && t.kind === "normal" && empty && !turretAt.has(key)) set.add(key);
        } else if (power === ("spire" as PowerId)) {
          if (cheb(x, y) === 1 && t.kind !== "hole" && t.kind !== "scorched") set.add(key);
        } else if (power === ("collapse_zone" as PowerId)) {
          // 3×3 centre must be within the caster's reach (matches the server's range limit).
          if (cheb(x, y) <= 2 + (p.flags?.growLevel ?? 0)) set.add(key);
        } else if (power === ("lunge" as PowerId)) {
          const dx = x - p.x, dy = y - p.y;
          const straight = dx === 0 || dy === 0 || Math.abs(dx) === Math.abs(dy);
          if (straight && cheb(x, y) === 3 && t.kind !== "hole" && t.kind !== "scorched" && !this.isBossTile(x, y) && !orbAt.has(key)) {
            const occ = s.pieces.find((q) => q.x === x && q.y === y);
            if (!occ || occ.owner !== p.owner) set.add(key);
          }
        }
      }
    }
    return set;
  }

  private computePieceTargets(pieceId: string, power: PowerId): Set<string> {
    const set = new Set<string>();
    const s = this.state!;
    const p = this.piece(pieceId);
    if (!p) return set;
    // Powers are scoped to the ACTING piece's owner, not the human (this.youId) — in a
    // sandbox you may be driving someone else's piece, and the server checks ownership
    // against piece.owner either way.
    const owner = p.owner;
    for (const q of s.pieces) {
      const dx = Math.abs(q.x - p.x);
      const dy = Math.abs(q.y - p.y);
      const cheb = Math.max(dx, dy);
      if (power === ("shadow_step" as PowerId)) {
        if (q.owner !== owner && cheb <= 3 && cheb > 0) set.add(q.x + "," + q.y);
      } else if (power === ("switcheroo" as PowerId)) {
        if (q.owner === owner && q.id !== p.id) set.add(q.x + "," + q.y);
      } else if (power === ("sniper_sight" as PowerId)) {
        if (q.owner !== owner && ((dx === 2 && dy === 0) || (dy === 2 && dx === 0) || (dx === 2 && dy === 2))) set.add(q.x + "," + q.y);
      } else if (power === ("nuke" as PowerId)) {
        if (q.owner === owner) set.add(q.x + "," + q.y); // shield any of the acting owner's pieces (incl. the carrier)
      } else if (power === ("gambit" as PowerId)) {
        if (q.owner === owner && q.id !== p.id) set.add(q.x + "," + q.y); // sacrifice/fuse a DIFFERENT own piece
      }
    }
    return set;
  }

  private previewOrientation(pieceId: string, power: PowerId, orientation: Orientation): void {
    const p = this.piece(pieceId);
    if (!p || !p.flags || !this.state) return;
    const tiles = rcrTiles(this.state as unknown as GameState, p as unknown as Piece, orientation, p.flags.growLevel);
    this.view.setHighlights(tiles.map((t) => ({ x: t.x, y: t.y, color: TARGET_COLOR })));
  }

  /** True if (x,y) is inside Buu's footprint (mirror of the shared isBossTile). */
  private isBossTile(x: number, y: number): boolean {
    const b = this.state?.boss;
    if (!b) return false;
    return x >= b.cx && x < b.cx + BOSS_FOOTPRINT && y >= b.cy && y < b.cy + BOSS_FOOTPRINT;
  }

  private recomputeHighlights(): void {
    if (!this.state) return;
    const list: Highlight[] = [];
    if (this.pending) {
      for (const key of this.candidates) {
        const [x, y] = key.split(",").map(Number);
        list.push({ x, y, color: CANDIDATE_COLOR });
      }
    } else if (this.canAct()) {
      const sel = this.piece(this.selectedId);
      if (sel && (this.state.sandbox || sel.owner === this.youId)) {
        const occupied = new Map(this.state.pieces.map((q) => [q.x + "," + q.y, q] as const));
        for (const m of clientLegalMoves(this.state, sel)) {
          const occ = occupied.get(m.x + "," + m.y);
          // A boss-footprint tile is a ram (sacrifice the piece, damage Buu) — flag it red.
          const color = this.isBossTile(m.x, m.y) ? TARGET_COLOR : occ && occ.owner !== this.youId ? CAPTURE_COLOR : MOVE_COLOR;
          list.push({ x: m.x, y: m.y, color });
        }
      }
    } else {
      // Off-turn: show premove candidates (source chosen) and/or the queued from→to.
      if (this.premoveFrom) {
        const src = this.piece(this.premoveFrom);
        if (src && src.owner === this.youId) {
          for (const m of clientLegalMoves(this.state, src)) list.push({ x: m.x, y: m.y, color: PREMOVE_CAND_COLOR });
        }
      }
      if (this.premove) {
        const src = this.piece(this.premove.pieceId);
        if (src) list.push({ x: src.x, y: src.y, color: PREMOVE_COLOR });
        list.push({ x: this.premove.x, y: this.premove.y, color: PREMOVE_COLOR });
      }
    }
    this.view.setHighlights(list);
  }
}

new App();
