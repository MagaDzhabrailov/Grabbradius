import { TURN_SECONDS } from "@quadradius/shared";
import type { ClientGameState } from "@quadradius/shared";
import { avatar, clear, h } from "./dom";
import { attachPanelChrome } from "./panelchrome";

export interface HudCallbacks {
  onChat: (text: string) => void;
  onResign: () => void;
  onLeave: () => void;
  onToggleMute: () => boolean;
  getVolume: () => number;
  setVolume: (v: number) => void;
  onProfile: () => void;
}

const RING_R = 21;
const RING_C = 2 * Math.PI * RING_R;
const EMOTES = ["gg", "👍", "kys"];


export class Hud {
  private cb: HudCallbacks;
  private leftPanel: HTMLElement;
  private rosterEl: HTMLElement;
  private turnEl: HTMLElement;
  private timerEl: HTMLElement;
  private ringProg!: SVGCircleElement;
  private logEl: HTMLElement;
  private bannerEl: HTMLElement;
  private toastEl: HTMLElement;
  private muteBtn: HTMLElement;
  private latencyEl: HTMLElement;
  private settingsPop: HTMLElement;
  private sweepEl: HTMLElement;
  private state: ClientGameState | null = null;
  private prevAlive = new Map<string, boolean>();

  constructor(parent: HTMLElement, cb: HudCallbacks) {
    this.cb = cb;
    this.turnEl = h("div", { class: "turn" });
    this.timerEl = h("div", { class: "timer" }, ["0:45"]);
    this.rosterEl = h("div", { class: "roster" });
    this.logEl = h("div", { class: "log" });
    this.latencyEl = h("div", { class: "pill latency", title: "Connection latency" }, ["—"]);

    // Circular countdown ring around the timer number.
    const ring = this.makeTimerRing();

    const chatInput = h("input", { class: "chat", placeholder: "Chat / press Enter", maxlength: "200" }) as HTMLInputElement;
    chatInput.addEventListener("keydown", (e) => {
      if ((e as KeyboardEvent).key === "Enter" && chatInput.value.trim()) {
        this.cb.onChat(chatInput.value.trim());
        chatInput.value = "";
      }
    });

    // Quick-chat emotes.
    const emotes = h("div", { class: "emotes" }, EMOTES.map((t) =>
      h("button", { class: "emote", onclick: () => this.cb.onChat(t) }, [t])));

    this.muteBtn = h("button", { class: "wbtn", onclick: () => { const m = this.cb.onToggleMute(); this.muteBtn.textContent = m ? "🔇  Muted" : "🔊  Sound on"; } }, ["🔊  Sound on"]);
    this.settingsPop = this.makeSettingsPopover();
    const settingsBtn = h("button", { class: "icon", title: "Settings", onclick: () => this.settingsPop.classList.toggle("open") }, ["⚙"]);
    const profileBtn = h("button", { class: "icon", title: "Profile", onclick: () => this.cb.onProfile() }, ["👤"]);
    const resignBtn = h("button", { class: "icon", title: "Resign", onclick: () => { if (confirm("Resign this game?")) this.cb.onResign(); } }, ["🏳"]);
    const leaveBtn = h("button", { class: "icon", title: "Leave game", onclick: () => { if (confirm("Leave the game and return to the home screen?")) this.cb.onLeave(); } }, ["🚪"]);
    const fsBtn = h("button", { class: "icon", title: "Fullscreen", onclick: () => this.toggleFullscreen() }, ["⛶"]);

    const head = h("div", { class: "hud-head" }, [
      h("span", { class: "logo tiny" }, ["GRABBRADIUS"]),
      h("div", { class: "controls" }, [profileBtn, settingsBtn, fsBtn, resignBtn, leaveBtn]),
    ]);

    this.leftPanel = h("div", { class: "panel hud-left", style: "display:none" }, [
      head,
      this.settingsPop,
      h("div", { class: "turnbar" }, [
        h("div", { class: "turn-col" }, [this.turnEl, this.latencyEl]),
        ring,
      ]),
      this.rosterEl,
      h("div", { class: "logwrap" }, [this.logEl, emotes, chatInput]),
    ]);
    // Collapse toggle + drag handle (header).
    head.append(attachPanelChrome(this.leftPanel, head, "qr.hud.left"));
    parent.append(this.leftPanel);

    this.bannerEl = h("div", { class: "banner", style: "display:none" });
    parent.append(this.bannerEl);
    this.toastEl = h("div", { class: "toast", style: "display:none" });
    parent.append(this.toastEl);
    this.sweepEl = h("div", { class: "turnsweep", style: "display:none" }, [h("span", {}, ["YOUR TURN"])]);
    parent.append(this.sweepEl);

    setInterval(() => this.tickTimer(), 250);
  }

  private makeTimerRing(): HTMLElement {
    const NS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("viewBox", "0 0 48 48");
    svg.setAttribute("class", "ringsvg");
    const track = document.createElementNS(NS, "circle");
    track.setAttribute("class", "ring-track");
    track.setAttribute("cx", "24"); track.setAttribute("cy", "24"); track.setAttribute("r", String(RING_R));
    const prog = document.createElementNS(NS, "circle");
    prog.setAttribute("class", "ring-prog");
    prog.setAttribute("cx", "24"); prog.setAttribute("cy", "24"); prog.setAttribute("r", String(RING_R));
    prog.setAttribute("stroke-dasharray", String(RING_C));
    prog.setAttribute("stroke-dashoffset", "0");
    svg.append(track, prog);
    this.ringProg = prog;
    return h("div", { class: "timerring" }, [svg, this.timerEl]);
  }

  private makeSettingsPopover(): HTMLElement {
    const vol = h("input", { class: "slider", type: "range", min: "0", max: "100", value: String(Math.round(this.cb.getVolume() * 100)) }) as HTMLInputElement;
    vol.addEventListener("input", () => this.cb.setVolume(Number(vol.value) / 100));

    const cbOn = localStorage.getItem("qr.cb") === "1";
    document.body.classList.toggle("cb-mode", cbOn);
    const cbToggle = h("button", { class: "toggle" + (cbOn ? " on" : "") }, [cbOn ? "On" : "Off"]);
    cbToggle.addEventListener("click", () => {
      const on = !document.body.classList.contains("cb-mode");
      document.body.classList.toggle("cb-mode", on);
      cbToggle.classList.toggle("on", on);
      cbToggle.textContent = on ? "On" : "Off";
      try { localStorage.setItem("qr.cb", on ? "1" : "0"); } catch { /* ignore */ }
    });

    return h("div", { class: "popover settings" }, [
      h("div", { class: "pop-title" }, ["Settings"]),
      h("label", { class: "pop-row" }, ["Volume", vol]),
      h("div", { class: "pop-row" }, ["Sound", this.muteBtn]),
      h("div", { class: "pop-row" }, ["High-contrast", cbToggle]),
    ]);
  }

  show(): void {
    this.leftPanel.style.display = "";
  }

  hide(): void {
    this.leftPanel.style.display = "none";
  }

  /** Brief full-screen "YOUR TURN" sweep (called from main when your turn opens). */
  flashYourTurn(): void {
    this.sweepEl.style.display = "";
    // restart the animation
    this.sweepEl.classList.remove("run");
    void this.sweepEl.offsetWidth;
    this.sweepEl.classList.add("run");
    window.clearTimeout(this.sweepTimer);
    this.sweepTimer = window.setTimeout(() => (this.sweepEl.style.display = "none"), 1400);
  }
  private sweepTimer = 0;

  setLatency(ms: number | null): void {
    if (ms == null) { this.latencyEl.textContent = "offline"; this.latencyEl.dataset.q = "off"; return; }
    this.latencyEl.textContent = `${ms} ms`;
    this.latencyEl.dataset.q = ms < 80 ? "good" : ms < 180 ? "ok" : "bad";
  }

  update(state: ClientGameState): void {
    this.state = state;
    const maxOrb = Math.max(1, ...state.players.map((p) => p.orbControl));

    clear(this.rosterEl);
    for (const p of state.players) {
      const isTurn = p.id === state.currentPlayerId && state.phase === "playing";
      const justDied = this.prevAlive.get(p.id) === true && !p.alive;
      const row = h("div", { class: "prow" + (isTurn ? " active" : "") + (p.alive ? "" : " dead") + (justDied ? " dying" : "") }, [
        avatar(p.name, p.color, 24),
        h("span", { class: "pname" }, [p.name + (p.id === state.youId ? " (you)" : "")]),
        h("span", { class: "pcount", title: "Pieces" }, [String(p.pieceCount)]),
        p.connected ? document.createTextNode("") : h("span", { class: "tag wait" }, ["off"]),
      ]);
      const bar = h("div", { class: "orbbar" }, [
        h("span", { class: "orbfill", style: `width:${(p.orbControl / maxOrb) * 100}%;background:${p.color}` }),
      ]);
      this.rosterEl.append(row, bar);
      this.prevAlive.set(p.id, p.alive);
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
      this.ringProg.style.strokeDashoffset = String(RING_C);
      return;
    }
    const leftMs = Math.max(0, s.turnDeadline - Date.now());
    const left = Math.ceil(leftMs / 1000);
    const m = Math.floor(left / 60);
    const sec = left % 60;
    this.timerEl.textContent = `${m}:${sec.toString().padStart(2, "0")}`;
    const low = left <= 10;
    this.timerEl.classList.toggle("low", low);
    // Ring drains as the turn elapses.
    const frac = Math.max(0, Math.min(1, leftMs / 1000 / TURN_SECONDS));
    this.ringProg.style.strokeDashoffset = String(RING_C * (1 - frac));
    this.ringProg.classList.toggle("low", low);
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
