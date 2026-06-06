import { BOARD_SPECS, MAX_PLAYERS, MIN_PLAYERS } from "@quadradius/shared";
import type { LobbyView } from "@quadradius/shared";
import { avatar, clear, h } from "./dom";

export interface LobbyCallbacks {
  onCreate: (name: string, playerCount: number) => void;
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

  constructor(parent: HTMLElement, cb: LobbyCallbacks) {
    this.cb = cb;
    this.root = h("div", { class: "lobby panel" });
    parent.append(this.root);
  }

  private savedName(): string {
    return localStorage.getItem("qr.name") ?? "";
  }

  showEntry(prefillCode = ""): void {
    this.root.style.display = "";
    this.roomSig = "";        // returning to entry invalidates any built room
    this.roomDyn = null;
    clear(this.root);
    const name = h("input", { class: "field", placeholder: "Your name", value: this.savedName(), maxlength: "16" }) as HTMLInputElement;
    const count = h("select", { class: "field" }) as HTMLSelectElement;
    for (let n = MIN_PLAYERS; n <= MAX_PLAYERS; n++) count.append(h("option", { value: n }, [`${n} players`]));
    const code = h("input", { class: "field", placeholder: "Room code", value: prefillCode, maxlength: "4" }) as HTMLInputElement;

    // Live board preview for the chosen player count.
    const spec = h("p", { class: "specline" });
    const refreshSpec = () => {
      const s = BOARD_SPECS[Number(count.value)];
      spec.textContent = s ? `${s.width}×${s.height} board · ${s.piecesPerPlayer} pieces each` : "";
    };
    count.addEventListener("change", refreshSpec);
    refreshSpec();

    const create = h("button", {
      class: "btn primary",
      onclick: () => {
        localStorage.setItem("qr.name", name.value.trim());
        this.cb.onCreate(name.value.trim() || "Player", Number(count.value));
      },
    }, ["Create game"]);
    const join = h("button", {
      class: "btn",
      onclick: () => {
        localStorage.setItem("qr.name", name.value.trim());
        this.cb.onJoin(code.value.trim().toUpperCase(), name.value.trim() || "Player");
      },
    }, ["Join game"]);

    this.root.append(
      h("h1", { class: "logo" }, ["GRABBRADIUS"]),
      h("p", { class: "tagline" }, ["It's finally here."]),
      h("div", { class: "form" }, [
        h("label", {}, ["Name", name]),
        h("div", { class: "row2" }, [
          h("label", {}, ["New game", count, spec, create]),
          h("label", {}, ["Existing game", code, join]),
        ]),
      ]),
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
    const spec = BOARD_SPECS[lobby.playerCount];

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
        spec ? h("span", { class: "specchip" }, [`${spec.width}×${spec.height}`]) : document.createTextNode(""),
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
  }
}
