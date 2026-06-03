import type { ClientGameState } from "@quadradius/shared";
import { clear, h } from "./dom";

export interface HudCallbacks {
  onChat: (text: string) => void;
  onResign: () => void;
  onToggleMute: () => boolean;
}

export class Hud {
  private cb: HudCallbacks;
  private leftPanel: HTMLElement;
  private rosterEl: HTMLElement;
  private turnEl: HTMLElement;
  private timerEl: HTMLElement;
  private logEl: HTMLElement;
  private bannerEl: HTMLElement;
  private toastEl: HTMLElement;
  private muteBtn: HTMLElement;
  private state: ClientGameState | null = null;

  constructor(parent: HTMLElement, cb: HudCallbacks) {
    this.cb = cb;
    this.turnEl = h("div", { class: "turn" });
    this.timerEl = h("div", { class: "timer" }, ["0:45"]);
    this.rosterEl = h("div", { class: "roster" });
    this.logEl = h("div", { class: "log" });

    const chatInput = h("input", { class: "chat", placeholder: "Chat / press Enter", maxlength: "200" }) as HTMLInputElement;
    chatInput.addEventListener("keydown", (e) => {
      if ((e as KeyboardEvent).key === "Enter" && chatInput.value.trim()) {
        this.cb.onChat(chatInput.value.trim());
        chatInput.value = "";
      }
    });

    this.muteBtn = h("button", { class: "icon", title: "Mute", onclick: () => { const m = this.cb.onToggleMute(); this.muteBtn.textContent = m ? "🔇" : "🔊"; } }, ["🔊"]);
    const resignBtn = h("button", { class: "icon", title: "Resign", onclick: () => { if (confirm("Resign this game?")) this.cb.onResign(); } }, ["🏳"]);
    const fsBtn = h("button", { class: "icon", title: "Fullscreen", onclick: () => this.toggleFullscreen() }, ["⛶"]);

    this.leftPanel = h("div", { class: "panel hud-left", style: "display:none" }, [
      h("div", { class: "hud-head" }, [
        h("span", { class: "logo tiny" }, ["GRABBRADIUS"]),
        h("div", { class: "controls" }, [this.muteBtn, fsBtn, resignBtn]),
      ]),
      h("div", { class: "turnbar" }, [this.turnEl, this.timerEl]),
      this.rosterEl,
      h("div", { class: "logwrap" }, [this.logEl, chatInput]),
    ]);
    parent.append(this.leftPanel);

    this.bannerEl = h("div", { class: "banner", style: "display:none" });
    parent.append(this.bannerEl);
    this.toastEl = h("div", { class: "toast", style: "display:none" });
    parent.append(this.toastEl);

    setInterval(() => this.tickTimer(), 250);
  }

  show(): void {
    this.leftPanel.style.display = "";
  }

  update(state: ClientGameState): void {
    this.state = state;
    const maxOrb = Math.max(1, ...state.players.map((p) => p.orbControl));

    clear(this.rosterEl);
    for (const p of state.players) {
      const isTurn = p.id === state.currentPlayerId && state.phase === "playing";
      const row = h("div", { class: "prow" + (isTurn ? " active" : "") + (p.alive ? "" : " dead") }, [
        h("span", { class: "swatch", style: `background:${p.color}` }),
        h("span", { class: "pname" }, [p.name + (p.id === state.youId ? " (you)" : "")]),
        h("span", { class: "pcount", title: "Pieces" }, [String(p.pieceCount)]),
        p.connected ? document.createTextNode("") : h("span", { class: "tag wait" }, ["off"]),
      ]);
      const bar = h("div", { class: "orbbar" }, [
        h("span", { class: "orbfill", style: `width:${(p.orbControl / maxOrb) * 100}%;background:${p.color}` }),
      ]);
      this.rosterEl.append(row, bar);
    }

    const cur = state.players.find((p) => p.id === state.currentPlayerId);
    if (state.phase === "ended") {
      this.turnEl.textContent = "Game over";
    } else if (state.currentPlayerId === state.youId) {
      this.turnEl.innerHTML = `<b class="you">Your turn</b> · round ${state.round}`;
    } else {
      this.turnEl.textContent = `${cur?.name ?? "—"}'s turn · round ${state.round}`;
    }

    this.renderLog(state);
    this.tickTimer();
  }

  private renderLog(state: ClientGameState): void {
    clear(this.logEl);
    for (const entry of state.log.slice(-40)) {
      this.logEl.append(h("div", { class: "logline " + entry.kind }, [entry.text]));
    }
    this.logEl.scrollTop = this.logEl.scrollHeight;
  }

  private tickTimer(): void {
    const s = this.state;
    if (!s || s.phase !== "playing" || s.turnDeadline == null) {
      this.timerEl.textContent = "—";
      this.timerEl.classList.remove("low");
      return;
    }
    const left = Math.max(0, Math.ceil((s.turnDeadline - Date.now()) / 1000));
    const m = Math.floor(left / 60);
    const sec = left % 60;
    this.timerEl.textContent = `${m}:${sec.toString().padStart(2, "0")}`;
    this.timerEl.classList.toggle("low", left <= 10);
  }

  banner(text: string): void {
    this.bannerEl.textContent = text;
    this.bannerEl.style.display = "";
  }

  clearBanner(): void {
    this.bannerEl.style.display = "none";
  }

  private toastTimer = 0;
  toast(text: string): void {
    this.toastEl.textContent = text;
    this.toastEl.style.display = "";
    window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => (this.toastEl.style.display = "none"), 2600);
  }

  private toggleFullscreen(): void {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void document.documentElement.requestFullscreen();
  }
}
