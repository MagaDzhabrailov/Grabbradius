import { DEFAULT_MAP_ID, MAP_BY_ID, MIN_PLAYERS, PLAYER_COUNTS, resolveBoard } from "@quadradius/shared";
import type { LobbyView } from "@quadradius/shared";
import { avatar, clear, h } from "./dom";
import { MapBrowser } from "./mapbrowser";
import { mapThumbSvg } from "./mapthumb";

export interface LobbyCallbacks {
  onCreate: (name: string, mapId: string, playerCount: number) => void;
  onJoin: (code: string, name: string) => void;
  onReady: (ready: boolean) => void;
  onStart: () => void;
  onKick: (playerId: string) => void;
}

/** Handles into the persistent room DOM so updates patch in place (no flicker). */
interface RoomDyn {
  readyFill: HTMLElement;
  meta: HTMLElement;
  readyBtn: HTMLButtonElement;
  startBtn: HTMLButtonElement | null;
  rows: Map<string, { row: HTMLElement; tag: HTMLElement }>;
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

  // New-game selection (player count + map), chosen on the entry screen.
  private mapBrowser: MapBrowser;
  private createMapId = DEFAULT_MAP_ID;
  private createCount = MIN_PLAYERS;
  // Patchable bits of the New-game card (count pills + map summary tile).
  private newGame: { segBtns: Map<number, HTMLElement>; summary: HTMLElement } | null = null;

  constructor(parent: HTMLElement, cb: LobbyCallbacks) {
    this.cb = cb;
    this.root = h("div", { class: "lobby panel" });
    parent.append(this.root);
    this.mapBrowser = new MapBrowser(parent);
  }

  private savedName(): string {
    return localStorage.getItem("qr.name") ?? "";
  }

  showEntry(prefillCode = ""): void {
    this.root.style.display = "";
    this.roomSig = "";        // returning to entry invalidates any built room
    this.roomDyn = null;
    this.mapBrowser.close();
    clear(this.root);

    const name = h("input", { class: "field", placeholder: "Your name", value: this.savedName(), maxlength: "16" }) as HTMLInputElement;
    const code = h("input", { class: "field", placeholder: "Room code", value: prefillCode, maxlength: "4" }) as HTMLInputElement;

    // Player-count segmented control.
    const seg = h("div", { class: "segmented" });
    const segBtns = new Map<number, HTMLElement>();
    for (const n of PLAYER_COUNTS) {
      const b = h("button", { type: "button", class: "seg", onclick: () => this.pickCount(n) }, [String(n)]);
      segBtns.set(n, b);
      seg.append(b);
    }

    // Selected-map summary tile → opens the map browser.
    const summary = h("button", { type: "button", class: "map-summary", onclick: () => this.openMapBrowser() });

    const create = h("button", {
      class: "btn primary",
      onclick: () => {
        localStorage.setItem("qr.name", name.value.trim());
        this.cb.onCreate(name.value.trim() || "Player", this.createMapId, this.createCount);
      },
    }, ["Create game"]);
    const join = h("button", {
      class: "btn",
      onclick: () => {
        localStorage.setItem("qr.name", name.value.trim());
        this.cb.onJoin(code.value.trim().toUpperCase(), name.value.trim() || "Player");
      },
    }, ["Join game"]);

    this.newGame = { segBtns, summary };
    this.refreshNewGame();

    this.root.append(
      h("h1", { class: "logo" }, ["GRABBRADIUS"]),
      h("p", { class: "tagline" }, ["It's finally here."]),
      h("div", { class: "form" }, [
        h("label", {}, ["Name", name]),
        h("div", { class: "setup-card" }, [
          h("div", { class: "setup-head" }, ["New game"]),
          h("div", { class: "setup-field" }, [h("span", { class: "sf-lbl" }, ["Players"]), seg]),
          summary,
          create,
        ]),
        h("div", { class: "setup-card" }, [
          h("div", { class: "setup-head" }, ["Existing game"]),
          h("div", { class: "join-row" }, [code, join]),
        ]),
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

    const map = MAP_BY_ID[this.createMapId] ?? MAP_BY_ID[DEFAULT_MAP_ID];
    const board = resolveBoard(this.createMapId, this.createCount);
    clear(ng.summary);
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
    const sig = `${youId}|${isHost ? "host" : "guest"}|${lobby.players.map((p) => `${p.id}:${p.isHost ? "h" : ""}`).join(",")}`;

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

    // Room code with a one-tap copy-invite control.
    const copyBtn = h("button", { class: "copybtn", title: "Copy invite link" }, ["Copy"]);
    copyBtn.addEventListener("click", () => {
      const url = `${location.origin}/#${lobby.code}`;
      void navigator.clipboard?.writeText(url).then(
        () => { copyBtn.textContent = "Copied!"; copyBtn.classList.add("done"); setTimeout(() => { copyBtn.textContent = "Copy"; copyBtn.classList.remove("done"); }, 1400); },
        () => { copyBtn.textContent = "Failed"; setTimeout(() => (copyBtn.textContent = "Copy"), 1400); },
      );
    });

    const readyFill = h("span", { class: "readyfill" });
    const meta = h("span", {});

    const list = h("div", { class: "playerlist" });
    const rows = new Map<string, { row: HTMLElement; tag: HTMLElement }>();
    for (const p of lobby.players) {
      const tag = h("span", { class: "tag" });
      const row = h("div", { class: "playerrow" }, [
        avatar(p.name, p.color, 30),
        h("span", { class: "pname" }, [p.name + (p.id === youId ? " (you)" : "")]),
        p.isHost ? h("span", { class: "tag host" }, ["host"]) : document.createTextNode(""),
        tag,
      ]);
      // Host can remove other players before the game starts.
      if (isHost && !p.isHost) {
        row.append(h("button", {
          class: "kick", title: `Remove ${p.name}`,
          onclick: () => this.cb.onKick(p.id),
        }, ["✕"]));
      }
      rows.set(p.id, { row, tag });
      list.append(row);
    }

    const readyBtn = h("button", {
      class: "btn",
      onclick: () => this.cb.onReady(!this.myReady),
    }, ["Ready up"]) as HTMLButtonElement;

    const startBtn = isHost
      ? (h("button", { class: "btn primary", onclick: () => this.cb.onStart() }, ["Start game"]) as HTMLButtonElement)
      : null;

    this.root.append(
      h("h1", { class: "logo small" }, ["GRABBRADIUS"]),
      h("div", { class: "roomcode" }, ["Room code", h("b", {}, [lobby.code]), copyBtn]),
      h("div", { class: "lobbymeta" }, [
        meta,
        h("span", { class: "specchip" }, [map.name]),
        h("span", { class: "specchip" }, [`${board.width}×${board.height}`]),
      ]),
      h("div", { class: "readybar" }, [readyFill]),
      list,
      h("div", { class: "row" }, [readyBtn, startBtn ?? document.createTextNode("")]),
      isHost
        ? h("p", { class: "hint" }, ["You're the host. Start once everyone is ready."])
        : h("p", { class: "hint" }, ["Waiting for the host to start…"]),
    );

    this.roomDyn = { readyFill, meta, readyBtn, startBtn, rows };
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

    for (const p of lobby.players) {
      const r = d.rows.get(p.id);
      if (!r) continue;
      r.row.classList.toggle("off", !p.connected);
      r.tag.className = "tag " + (p.ready ? "ok" : "wait");
      clear(r.tag);
      if (p.ready) r.tag.append(h("span", { class: "chk" }, ["✓"]), document.createTextNode("ready"));
      else r.tag.append(document.createTextNode("waiting"));
    }

    d.readyBtn.textContent = this.myReady ? "Not ready" : "Ready up";
    d.readyBtn.classList.toggle("primary", !this.myReady);

    if (d.startBtn) {
      if (isHost && connected >= MIN_PLAYERS) d.startBtn.removeAttribute("disabled");
      else d.startBtn.setAttribute("disabled", "disabled");
    }
  }

  hide(): void {
    this.root.style.display = "none";
    this.mapBrowser.close();
  }
}
