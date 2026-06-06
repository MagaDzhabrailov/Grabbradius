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

export class LobbyUI {
  readonly root: HTMLElement;
  private cb: LobbyCallbacks;
  private youId = "";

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
    clear(this.root);

    const me = lobby.players.find((p) => p.id === youId);
    const isHost = !!me?.isHost;
    const ready = !!me?.ready;
    const connected = lobby.players.filter((p) => p.connected).length;
    const readyCount = lobby.players.filter((p) => p.ready && p.connected).length;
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

    // Ready progress.
    const progress = h("div", { class: "readybar" }, [
      h("span", { class: "readyfill", style: `width:${(readyCount / Math.max(1, lobby.playerCount)) * 100}%` }),
    ]);

    const list = h("div", { class: "playerlist" });
    for (const p of lobby.players) {
      const row = h("div", { class: "playerrow" + (p.connected ? "" : " off") }, [
        avatar(p.name, p.color, 30),
        h("span", { class: "pname" }, [p.name + (p.id === youId ? " (you)" : "")]),
        p.isHost ? h("span", { class: "tag host" }, ["host"]) : document.createTextNode(""),
        h("span", { class: "tag " + (p.ready ? "ok" : "wait") }, [
          p.ready ? h("span", { class: "chk" }, ["✓"]) : document.createTextNode(""),
          p.ready ? "ready" : "waiting",
        ]),
      ]);
      // Host can remove other players before the game starts.
      if (isHost && !p.isHost) {
        row.append(h("button", {
          class: "kick", title: `Remove ${p.name}`,
          onclick: () => this.cb.onKick(p.id),
        }, ["✕"]));
      }
      list.append(row);
    }

    const readyBtn = h("button", {
      class: "btn " + (ready ? "" : "primary"),
      onclick: () => this.cb.onReady(!ready),
    }, [ready ? "Not ready" : "Ready up"]);

    const startBtn = h("button", {
      class: "btn primary",
      disabled: isHost && connected >= MIN_PLAYERS ? null : "disabled",
      onclick: () => this.cb.onStart(),
    }, ["Start game"]);

    this.root.append(
      h("h1", { class: "logo small" }, ["GRABBRADIUS"]),
      h("div", { class: "roomcode" }, ["Room code", h("b", {}, [lobby.code]), copyBtn]),
      h("div", { class: "lobbymeta" }, [
        h("span", {}, [`${readyCount}/${lobby.playerCount} ready · ${connected} joined`]),
        spec ? h("span", { class: "specchip" }, [`${spec.width}×${spec.height}`]) : document.createTextNode(""),
      ]),
      progress,
      list,
      h("div", { class: "row" }, [readyBtn, isHost ? startBtn : document.createTextNode("")]),
      isHost
        ? h("p", { class: "hint" }, ["You're the host. Start once everyone is ready."])
        : h("p", { class: "hint" }, ["Waiting for the host to start…"]),
    );
  }

  hide(): void {
    this.root.style.display = "none";
  }
}
