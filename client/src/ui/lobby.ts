import { MAX_PLAYERS, MIN_PLAYERS } from "@quadradius/shared";
import type { LobbyView } from "@quadradius/shared";
import { clear, h } from "./dom";

export interface LobbyCallbacks {
  onCreate: (name: string, playerCount: number) => void;
  onJoin: (code: string, name: string) => void;
  onReady: (ready: boolean) => void;
  onStart: () => void;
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
      h("p", { class: "tagline" }, ["Turn-based glass-and-neon strategy"]),
      h("div", { class: "form" }, [
        h("label", {}, ["Name", name]),
        h("div", { class: "row2" }, [
          h("label", {}, ["New game", count, create]),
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

    const list = h("div", { class: "playerlist" });
    for (const p of lobby.players) {
      list.append(
        h("div", { class: "playerrow" }, [
          h("span", { class: "swatch", style: `background:${p.color}` }),
          h("span", { class: "pname" }, [p.name + (p.id === youId ? " (you)" : "")]),
          p.isHost ? h("span", { class: "tag host" }, ["host"]) : document.createTextNode(""),
          h("span", { class: "tag " + (p.ready ? "ok" : "wait") }, [p.ready ? "ready" : "waiting"]),
        ]),
      );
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
      h("div", { class: "roomcode" }, ["Room code: ", h("b", {}, [lobby.code])]),
      h("p", { class: "tagline" }, [`Share the code (or this URL) — ${connected}/${lobby.playerCount} joined`]),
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
