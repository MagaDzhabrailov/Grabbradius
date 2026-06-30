import { DEFAULT_MAP_ID, MAP_BY_ID, MIN_PLAYERS, PLAYER_COUNTS, PROFILE_COLORS, TEAM_COLORS, TEAM_COUNT, TEAM_NAMES, TURN_SECONDS, TURN_SECONDS_MAX, TURN_SECONDS_MIN, ZERO_STATS, achievementById, getProgression, isColorUnlocked, resolveBoard } from "@quadradius/shared";
import type { GameMode, LobbyView, PublicProfile } from "@quadradius/shared";
import { avatar, clear, h } from "./dom";
import { MapBrowser } from "./mapbrowser";
import { mapThumbSvg } from "./mapthumb";

export interface LobbyCallbacks {
  onCreate: (name: string, mapId: string, playerCount: number, mode: GameMode) => void;
  onJoin: (code: string, name: string) => void;
  onReady: (ready: boolean) => void;
  onStart: () => void;
  onKick: (playerId: string) => void;
  onSetTeam: (team: number) => void;
  onSetColor: (hex: string) => void;
  onSetTurnSeconds: (seconds: number) => void;
  onOpenProfile: () => void;
  onLeave: () => void;
  onSandbox: () => void; // dev: jump straight into a solo sandbox game
}

/** Handles into the persistent room DOM so updates patch in place (no flicker). */
interface RoomDyn {
  readyFill: HTMLElement;
  meta: HTMLElement;
  readyBtn: HTMLButtonElement;
  startBtn: HTMLButtonElement | null;
  rows: Map<string, { row: HTMLElement; tag: HTMLElement }> | null; // FFA flat list
  teamCols: { lists: HTMLElement[]; mid: HTMLElement; counts: HTMLElement[] } | null; // teams 3-column board
  swatches: HTMLElement; // lobby colour picker
  turnValue: HTMLElement | null; // host turn-timer display (patched from lobby.turnSeconds)
}

export class LobbyUI {
  readonly root: HTMLElement;
  private cb: LobbyCallbacks;
  private youId = "";

  // The room screen is built once per structural change (player set / host / you)
  // and then patched in place. Rebuilding it on every lobby tick re-ran the row
  // entry animations, which made the list flash/disappear when someone readied up.
  private roomSig = "";
  private roomDyn: RoomDyn | null = null;
  private myReady = false;
  private roomTurnSeconds = TURN_SECONDS; // latest host turn-length (for the +/- buttons)
  // The entry-screen name field, kept so the profile can refresh it asynchronously.
  private nameInput: HTMLInputElement | null = null;
  // Latest profile + handles into the in-lobby "this is you" card (patched in place).
  private profile: PublicProfile | null = null;
  private banner: { avatarSlot: HTMLElement; nameEl: HTMLElement; metaEl: HTMLElement } | null = null;

  // New-game selection (player count + map), chosen on the entry screen.
  private mapBrowser: MapBrowser;
  private createMapId = DEFAULT_MAP_ID;
  private createCount = MIN_PLAYERS;
  private createMode: GameMode = "ffa";
  // Patchable bits of the New-game card (count pills + map summary tile).
  private newGame: { segBtns: Map<number, HTMLElement>; modeBtns: Map<GameMode, HTMLElement>; summary: HTMLElement } | null = null;

  constructor(parent: HTMLElement, cb: LobbyCallbacks) {
    this.cb = cb;
    this.root = h("div", { class: "lobby panel" });
    parent.append(this.root);
    this.mapBrowser = new MapBrowser(parent);
  }

  private savedName(): string {
    return localStorage.getItem("qr.name") ?? "";
  }

  /** Refresh the entry-screen name field when the profile loads or is renamed. */
  setName(name: string): void {
    const el = this.nameInput;
    if (el && el.isConnected && document.activeElement !== el) el.value = name;
  }

  /** Latest profile — drives the in-lobby "you" card (and the entry name field). */
  setProfile(profile: PublicProfile | null): void {
    this.profile = profile;
    this.patchBanner();
  }

  /** Build the clickable "you" card shown at the top of the lobby room. */
  private buildBanner(): HTMLElement {
    const avatarSlot = h("div", { class: "lp-av" });
    const nameEl = h("div", { class: "lp-name" });
    const metaEl = h("div", { class: "lp-meta" });
    this.banner = { avatarSlot, nameEl, metaEl };
    const card = h("button", {
      type: "button", class: "lobby-profile", title: "View & edit your profile",
      onclick: () => this.cb.onOpenProfile(),
    }, [
      avatarSlot,
      h("div", { class: "lp-id" }, [nameEl, metaEl]),
      h("span", { class: "lp-edit" }, ["Edit ▸"]),
    ]);
    this.patchBanner();
    return card;
  }

  private patchBanner(): void {
    const b = this.banner;
    if (!b) return;
    const p = this.profile;
    const name = p?.name ?? "Player";
    const color = p?.color ?? "#ffb43c";
    const stats = p?.stats ?? ZERO_STATS;
    const prog = getProgression(stats);
    clear(b.avatarSlot);
    b.avatarSlot.append(avatar(name, color, 40));
    b.nameEl.textContent = name;
    clear(b.metaEl);
    if (p?.alphaTester) b.metaEl.append(h("span", { class: "alpha-badge", title: "Alpha Tester — thanks for playtesting before launch" }, ["α Alpha Tester"]));
    b.metaEl.append(h("span", {}, [`Lv ${prog.level} · ${prog.rank}`]));
    if (stats.games > 0) {
      const wr = Math.round((stats.wins / stats.games) * 100);
      b.metaEl.append(h("span", {}, [`${wr}% win · ${stats.games} games`]));
    }
    const title = achievementById(p?.title ?? null);
    if (title) b.metaEl.append(h("span", { class: "lp-title" }, [`${title.icon} ${title.name}`]));
  }

  showEntry(prefillCode = ""): void {
    this.root.style.display = "";
    this.roomSig = "";        // returning to entry invalidates any built room
    this.roomDyn = null;
    this.banner = null;       // the room "you" card is gone until the next room build
    this.mapBrowser.close();
    clear(this.root);

    const name = h("input", { class: "field", placeholder: "Your name", value: this.savedName(), maxlength: "16" }) as HTMLInputElement;
    this.nameInput = name;
    const code = h("input", { class: "field", placeholder: "Room code", value: prefillCode, maxlength: "4" }) as HTMLInputElement;

    // Player-count segmented control.
    const seg = h("div", { class: "segmented" });
    const segBtns = new Map<number, HTMLElement>();
    for (const n of PLAYER_COUNTS) {
      const b = h("button", { type: "button", class: "seg", onclick: () => this.pickCount(n) }, [String(n)]);
      segBtns.set(n, b);
      seg.append(b);
    }

    // Mode segmented control (free-for-all vs teams).
    const modeSeg = h("div", { class: "segmented" });
    const modeBtns = new Map<GameMode, HTMLElement>();
    for (const m of [["ffa", "Free-for-all"], ["teams", "Teams"]] as [GameMode, string][]) {
      const b = h("button", { type: "button", class: "seg", onclick: () => this.pickMode(m[0]) }, [m[1]]);
      modeBtns.set(m[0], b);
      modeSeg.append(b);
    }

    // Selected-map summary tile → opens the map browser.
    const summary = h("button", { type: "button", class: "map-summary", onclick: () => this.openMapBrowser() });

    const create = h("button", {
      class: "btn primary",
      onclick: () => {
        localStorage.setItem("qr.name", name.value.trim());
        this.cb.onCreate(name.value.trim() || "Player", this.createMapId, this.createCount, this.createMode);
      },
    }, ["Create game"]);
    const join = h("button", {
      class: "btn",
      onclick: () => {
        localStorage.setItem("qr.name", name.value.trim());
        this.cb.onJoin(code.value.trim().toUpperCase(), name.value.trim() || "Player");
      },
    }, ["Join game"]);

    this.newGame = { segBtns, modeBtns, summary };
    this.refreshNewGame();

    this.root.append(
      h("h1", { class: "logo" }, ["GRABBRADIUS"]),
      h("p", { class: "tagline" }, ["It's finally here."]),
      this.buildBanner(),
      h("div", { class: "form" }, [
        h("label", {}, ["Name", name]),
        h("div", { class: "setup-card" }, [
          h("div", { class: "setup-head" }, ["New game"]),
          h("div", { class: "setup-field" }, [h("span", { class: "sf-lbl" }, ["Mode"]), modeSeg]),
          h("div", { class: "setup-field" }, [h("span", { class: "sf-lbl" }, ["Players"]), seg]),
          summary,
          create,
        ]),
        h("div", { class: "setup-card" }, [
          h("div", { class: "setup-head" }, ["Existing game"]),
          h("div", { class: "join-row" }, [code, join]),
        ]),
        // Dev-only entry. `import.meta.env.DEV` is false under `vite build`, so this
        // branch (and the button) is stripped entirely from production bundles.
        ...(import.meta.env.DEV
          ? [h("button", {
              class: "sandbox-link",
              title: "Jump straight into a solo dev game with inert bots — no lobby",
              onclick: () => this.cb.onSandbox(),
            }, ["🧪 Sandbox (dev)"])]
          : []),
      ]),
    );
  }

  /** Re-validate the count/map pair and patch the New-game card in place. */
  private pickCount(n: number): void {
    this.createCount = n;
    const m = MAP_BY_ID[this.createMapId];
    if (!m || m.comingSoon || !m.supportedCounts.includes(n)) this.createMapId = DEFAULT_MAP_ID;
    this.refreshNewGame();
  }

  private pickMode(mode: GameMode): void {
    this.createMode = mode;
    this.refreshNewGame();
  }

  private openMapBrowser(): void {
    this.mapBrowser.open(this.createMapId, this.createCount, (mapId, count) => {
      this.createMapId = mapId;
      this.createCount = count;
      this.refreshNewGame();
    });
  }

  private refreshNewGame(): void {
    const ng = this.newGame;
    if (!ng) return;
    for (const [n, btn] of ng.segBtns) btn.classList.toggle("active", n === this.createCount);
    for (const [m, btn] of ng.modeBtns) btn.classList.toggle("active", m === this.createMode);

    clear(ng.summary);
    if (this.createMode === "teams") {
      // Teams always use the fixed arena; the map picker doesn't apply.
      ng.summary.append(
        h("div", { class: "ms-thumb teams-thumb" }, ["⚔"]),
        h("div", { class: "ms-body" }, [
          h("div", { class: "ms-name" }, ["Teams Arena"]),
          h("div", { class: "ms-sub" }, ["10×10 · 20 pieces per team · pick a side in the lobby"]),
        ]),
      );
      ng.summary.setAttribute("disabled", "disabled");
      return;
    }
    ng.summary.removeAttribute("disabled");
    const map = MAP_BY_ID[this.createMapId] ?? MAP_BY_ID[DEFAULT_MAP_ID];
    const board = resolveBoard(this.createMapId, this.createCount);
    ng.summary.append(
      h("div", { class: "ms-thumb", html: mapThumbSvg(map, this.createCount) }),
      h("div", { class: "ms-body" }, [
        h("div", { class: "ms-name" }, [map.name]),
        h("div", { class: "ms-sub" }, [`${board.width}×${board.height} board · ${board.piecesPerPlayer} pieces each`]),
      ]),
      h("span", { class: "ms-change" }, ["Change ▸"]),
    );
  }

  showRoom(lobby: LobbyView, youId: string): void {
    this.youId = youId;
    this.root.style.display = "";

    const me = lobby.players.find((p) => p.id === youId);
    const isHost = !!me?.isHost;
    // Signature captures everything that changes the room's *structure*. Ready /
    // connected / count changes do NOT change it, so they patch in place.
    const sig = `${youId}|${isHost ? "host" : "guest"}|${lobby.players.map((p) => `${p.id}:${p.isHost ? "h" : ""}:${p.color}`).join(",")}`;

    if (sig !== this.roomSig || !this.roomDyn) {
      this.buildRoom(lobby, youId, isHost);
      this.roomSig = sig;
    }
    this.updateRoom(lobby, youId, isHost);
  }

  /** (Re)build the full room screen — only on structural changes. */
  private buildRoom(lobby: LobbyView, youId: string, isHost: boolean): void {
    clear(this.root);
    const map = MAP_BY_ID[lobby.mapId] ?? MAP_BY_ID[DEFAULT_MAP_ID];
    const board = resolveBoard(lobby.mapId, lobby.playerCount);

    // Room code with a one-tap copy-invite control. Copies the full connection
    // string — [IP/host]:[port]/[room code] — so a friend can paste it straight in.
    const copyBtn = h("button", { class: "copybtn", title: "Copy connection string" }, ["Copy"]);
    copyBtn.addEventListener("click", () => {
      const port = location.port || (location.protocol === "https:" ? "443" : "80");
      const url = `${location.hostname}:${port}/${lobby.code}`;
      void navigator.clipboard?.writeText(url).then(
        () => { copyBtn.textContent = "Copied!"; copyBtn.classList.add("done"); setTimeout(() => { copyBtn.textContent = "Copy"; copyBtn.classList.remove("done"); }, 1400); },
        () => { copyBtn.textContent = "Failed"; setTimeout(() => (copyBtn.textContent = "Copy"), 1400); },
      );
    });

    const teams = lobby.mode === "teams";
    const readyFill = h("span", { class: "readyfill" });
    const meta = h("span", {});

    // --- roster: a 3-column team board (teams) or a flat list (FFA) ---
    let rows: Map<string, { row: HTMLElement; tag: HTMLElement }> | null = null;
    let teamCols: { lists: HTMLElement[]; mid: HTMLElement; counts: HTMLElement[] } | null = null;
    let roster: HTMLElement;

    if (teams) {
      const lists: HTMLElement[] = [];
      const counts: HTMLElement[] = [];
      const sideCol = (t: number) => {
        const list = h("div", { class: "tc-list" });
        const count = h("span", { class: "tc-count" });
        lists[t] = list; counts[t] = count;
        return h("button", {
          class: "teamcol side", type: "button", style: `--tc:${TEAM_COLORS[t] ?? "#888"}`,
          title: `Join ${TEAM_NAMES[t] ?? `Team ${t + 1}`}`,
          onclick: () => this.cb.onSetTeam(t),
        }, [
          h("div", { class: "tc-head" }, [h("span", { class: "tc-dot" }), TEAM_NAMES[t] ?? `Team ${t + 1}`, count]),
          list,
          h("span", { class: "tc-join" }, ["Join ▸"]),
        ]);
      };
      const left = sideCol(0);
      const mid = h("div", { class: "tc-list" });
      const midCol = h("div", { class: "teamcol mid" }, [h("div", { class: "tc-head" }, ["Choosing…"]), mid]);
      const right = sideCol(1);
      roster = h("div", { class: "teamboard" }, [left, midCol, right]);
      teamCols = { lists, mid, counts };
    } else {
      const list = h("div", { class: "playerlist" });
      rows = new Map();
      for (const p of lobby.players) {
        const tag = h("span", { class: "tag" });
        const row = h("div", { class: "playerrow" }, [
          avatar(p.name, p.color, 30),
          h("span", { class: "pname" }, [p.name + (p.id === youId ? " (you)" : "")]),
          p.isHost ? h("span", { class: "tag host" }, ["host"]) : document.createTextNode(""),
          tag,
        ]);
        if (isHost && !p.isHost) {
          row.append(h("button", { class: "kick", title: `Remove ${p.name}`, onclick: () => this.cb.onKick(p.id) }, ["✕"]));
        }
        rows.set(p.id, { row, tag });
        list.append(row);
      }
      roster = list;
    }

    // --- lobby colour picker (room-unique; taken/locked states patched live) ---
    const swatches = h("div", { class: "swatchrow" });
    for (const c of PROFILE_COLORS) {
      swatches.append(h("button", {
        class: "pc-swatch", type: "button", style: `--sw:${c.hex}`, "data-hex": c.hex, title: c.name,
        onclick: (e: Event) => {
          const el = e.currentTarget as HTMLElement;
          if (el.classList.contains("locked") || el.classList.contains("taken")) return;
          this.cb.onSetColor(c.hex);
        },
      }, [h("span", { class: "pc-lock" }, ["🔒"])]));
    }
    const colorPicker = h("div", { class: "lobby-colors" }, [
      h("span", { class: "sf-lbl" }, [teams ? "Your marker" : "Your colour"]),
      swatches,
    ]);

    // --- turn timer (host adjusts 5–60s in 5s steps; everyone sees the value) ---
    this.roomTurnSeconds = lobby.turnSeconds;
    const turnValue = h("span", { class: "turn-val" }, [`${lobby.turnSeconds}s`]);
    const stepTurn = (d: number) => this.cb.onSetTurnSeconds(
      Math.max(TURN_SECONDS_MIN, Math.min(TURN_SECONDS_MAX, this.roomTurnSeconds + d)));
    const turnControl = h("div", { class: "lobby-turntimer" }, [
      h("span", { class: "sf-lbl" }, ["Turn timer"]),
      ...(isHost
        ? [h("div", { class: "turn-stepper" }, [
            h("button", { class: "seg", type: "button", title: "Less time", onclick: () => stepTurn(-5) }, ["−"]),
            turnValue,
            h("button", { class: "seg", type: "button", title: "More time", onclick: () => stepTurn(5) }, ["+"]),
          ])]
        : [turnValue]),
    ]);

    const readyBtn = h("button", {
      class: "btn",
      onclick: () => this.cb.onReady(!this.myReady),
    }, ["Ready up"]) as HTMLButtonElement;

    const startBtn = isHost
      ? (h("button", { class: "btn primary", onclick: () => this.cb.onStart() }, ["Start game"]) as HTMLButtonElement)
      : null;

    const leaveBtn = h("button", {
      class: "btn leave-btn",
      title: "Leave room and return to home",
      onclick: () => {
        if (confirm("Leave this room and return to the home screen?")) this.cb.onLeave();
      },
    }, ["← Leave"]);

    this.root.append(
      h("div", { class: "room-topbar" }, [
        h("h1", { class: "logo small" }, ["GRABBRADIUS"]),
        leaveBtn,
      ]),
      this.buildBanner(),
      h("div", { class: "roomcode" }, ["Room code", h("b", {}, [lobby.code]), copyBtn]),
      h("div", { class: "lobbymeta" }, [
        meta,
        h("span", { class: "specchip" }, [teams ? "Teams" : map.name]),
        h("span", { class: "specchip" }, [teams ? "10×10" : `${board.width}×${board.height}`]),
      ]),
      roster,
      colorPicker,
      turnControl,
      h("div", { class: "readybar" }, [readyFill]),
      h("div", { class: "row" }, [readyBtn, startBtn ?? document.createTextNode("")]),
      isHost
        ? h("p", { class: "hint" }, [teams ? "You're the host. Start once both sides are picked and everyone's ready." : "You're the host. Start once everyone is ready."])
        : h("p", { class: "hint" }, ["Waiting for the host to start…"]),
    );

    this.roomDyn = { readyFill, meta, readyBtn, startBtn, rows, teamCols, swatches, turnValue };
  }

  /** Patch the dynamic bits (ready states, counts, progress) without re-rendering. */
  private updateRoom(lobby: LobbyView, youId: string, isHost: boolean): void {
    const d = this.roomDyn;
    if (!d) return;
    const connected = lobby.players.filter((p) => p.connected).length;
    const readyCount = lobby.players.filter((p) => p.ready && p.connected).length;
    this.myReady = !!lobby.players.find((p) => p.id === youId)?.ready;

    d.readyFill.style.width = `${(readyCount / Math.max(1, lobby.playerCount)) * 100}%`;
    d.meta.textContent = `${readyCount}/${lobby.playerCount} ready · ${connected} joined`;

    // Turn timer — keep the displayed value (and the +/- math source) in sync.
    this.roomTurnSeconds = lobby.turnSeconds;
    if (d.turnValue) d.turnValue.textContent = `${lobby.turnSeconds}s`;

    // FFA flat list — patch each row's ready/connected state.
    if (d.rows) {
      for (const p of lobby.players) {
        const r = d.rows.get(p.id);
        if (!r) continue;
        r.row.classList.toggle("off", !p.connected);
        r.tag.className = "tag " + (p.ready ? "ok" : "wait");
        clear(r.tag);
        if (p.ready) r.tag.append(h("span", { class: "chk" }, ["✓"]), document.createTextNode("ready"));
        else r.tag.append(document.createTextNode("waiting"));
      }
    }

    // Teams 3-column board — distribute players into their column (or "choosing").
    if (d.teamCols) {
      clear(d.teamCols.mid);
      for (const l of d.teamCols.lists) clear(l);
      for (const p of lobby.players) {
        const target = p.team == null ? d.teamCols.mid : d.teamCols.lists[p.team];
        target?.append(this.teamChip(p, youId));
      }
      for (let t = 0; t < d.teamCols.counts.length; t++) {
        if (d.teamCols.counts[t]) d.teamCols.counts[t].textContent = String(lobby.players.filter((p) => p.team === t).length);
      }
    }

    // Colour swatches — locked (not unlocked by me), taken (another player), or active (mine).
    const myColor = lobby.players.find((p) => p.id === youId)?.color;
    const takenByOthers = new Set(lobby.players.filter((p) => p.id !== youId).map((p) => p.color));
    const stats = this.profile?.stats ?? ZERO_STATS;
    for (const sw of d.swatches.querySelectorAll<HTMLElement>(".pc-swatch")) {
      const hex = sw.dataset.hex ?? "";
      const def = PROFILE_COLORS.find((c) => c.hex === hex);
      const unlocked = isColorUnlocked(hex, stats);
      const taken = unlocked && takenByOthers.has(hex);
      sw.classList.toggle("locked", !unlocked);
      sw.classList.toggle("taken", taken);
      sw.classList.toggle("active", myColor === hex);
      sw.title = !unlocked ? `${def?.name ?? hex} — ${def?.unlock ?? "locked"}` : taken ? `${def?.name ?? hex} — taken` : (def?.name ?? hex);
    }

    d.readyBtn.textContent = this.myReady ? "Not ready" : "Ready up";
    d.readyBtn.classList.toggle("primary", !this.myReady);

    if (d.startBtn) {
      // Teams need both sides filled with nobody still "choosing".
      const teamsOk = lobby.mode !== "teams" ||
        (!lobby.players.some((p) => p.connected && p.team == null) &&
          Array.from({ length: TEAM_COUNT }, (_, t) => lobby.players.some((p) => p.team === t && p.connected)).every(Boolean));
      if (isHost && connected >= MIN_PLAYERS && teamsOk) d.startBtn.removeAttribute("disabled");
      else d.startBtn.setAttribute("disabled", "disabled");
    }
  }

  /** A player chip for the teams board (avatar in their personal colour + name + ready tick). */
  private teamChip(p: LobbyView["players"][number], youId: string): HTMLElement {
    return h("div", { class: "tc-chip" + (p.id === youId ? " you" : "") + (p.connected ? "" : " off") }, [
      avatar(p.name, p.color, 24),
      h("span", { class: "tc-name" }, [p.name + (p.id === youId ? " (you)" : "")]),
      p.ready ? h("span", { class: "tc-rdy", title: "Ready" }, ["✓"]) : document.createTextNode(""),
    ]);
  }

  hide(): void {
    this.root.style.display = "none";
    this.mapBrowser.close();
  }
}
