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
  onTick: (secondsLeft: number) => void; // countdown audio cue (final 5s of your turn)
}

const RING_R = 21;
const RING_C = 2 * Math.PI * RING_R;
const EMOTES = ["gg", "👍", "kys", "what a save", "å fan", "jo tack"];
const QUICK_CHAT_COOLDOWN_MS = 3000; // anti-spam on the quick-chat emote buttons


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
  // Server/client wall-clock skew (serverTime − local Date.now()), so the countdown is
  // correct even on a machine whose clock is wrong (bug 6: one player saw a frozen 0:00).
  private clockOffset = 0;
  private lastTickSecond = -1; // last whole-second the countdown cue fired for
  // Private chat (whispers + team chat) lives client-side only — it never enters the
  // shared game log. Each line is anchored just after the public log id it arrived with
  // so it interleaves roughly chronologically. See addPrivateChat / renderLog.
  private localLines: { key: number; render: () => HTMLElement }[] = [];
  private localSeq = 0;
  private emoteBtns: HTMLButtonElement[] = [];
  private emoteCooldownUntil = 0;

  constructor(parent: HTMLElement, cb: HudCallbacks) {
    this.cb = cb;
    this.turnEl = h("div", { class: "turn" });
    this.timerEl = h("div", { class: "timer" }, ["0:45"]);
    this.rosterEl = h("div", { class: "roster" });
    this.logEl = h("div", { class: "log" });
    this.latencyEl = h("div", { class: "pill latency", title: "Connection latency" }, ["—"]);

    // Circular countdown ring around the timer number.
    const ring = this.makeTimerRing();

    const chatInput = h("input", { class: "chat", placeholder: "Chat · /w <name> msg · /team msg", maxlength: "200" }) as HTMLInputElement;
    chatInput.addEventListener("keydown", (e) => {
      if ((e as KeyboardEvent).key === "Enter" && chatInput.value.trim()) {
        this.cb.onChat(chatInput.value.trim());
        chatInput.value = "";
      }
    });

    // Quick-chat emotes (rate-limited so they can't be spammed).
    this.emoteBtns = EMOTES.map((t) =>
      h("button", { class: "emote", onclick: () => this.sendQuickChat(t) }, [t]) as HTMLButtonElement);
    const emotes = h("div", { class: "emotes" }, this.emoteBtns);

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

  /** Quick-chat with a short cooldown so the emote buttons can't be machine-gunned. */
  private sendQuickChat(text: string): void {
    const now = Date.now();
    if (now < this.emoteCooldownUntil) return;
    this.emoteCooldownUntil = now + QUICK_CHAT_COOLDOWN_MS;
    this.cb.onChat(text);
    for (const b of this.emoteBtns) b.disabled = true;
    window.setTimeout(() => { for (const b of this.emoteBtns) b.disabled = false; }, QUICK_CHAT_COOLDOWN_MS);
  }

  /** Append a private (whisper / team) chat line — local only, never the shared log. */
  addPrivateChat(m: { scope: "whisper" | "team"; from: string; fromColor: string; toName?: string; text: string; mine: boolean }): void {
    const anchor = this.state?.log[this.state.log.length - 1]?.id ?? 0;
    const seq = ++this.localSeq;
    this.localLines.push({
      key: anchor + 0.5 + seq * 1e-7,
      render: () => {
        const cls = m.scope === "whisper" ? "logline chat whisper" : "logline chat teamchat";
        const who = m.scope === "whisper"
          ? (m.mine ? `you → ${m.toName}` : `${m.from} → you`)
          : (m.mine ? "[team] you" : `[team] ${m.from}`);
        const line = h("div", { class: cls });
        const name = h("span", { class: "pcname", style: `color:${m.fromColor}` }, [who + ": "]);
        line.append(name, document.createTextNode(m.text));
        return line;
      },
    });
    if (this.localLines.length > 60) this.localLines.shift();
    if (this.state) this.renderLog(this.state);
  }

  update(state: ClientGameState): void {
    this.state = state;
    // Re-derive the clock skew from this snapshot's server timestamp. Latency adds a few
    // ms of slack (harmless for a 5–60s countdown); a wrong wall-clock is what this fixes.
    if (typeof state.serverTime === "number") this.clockOffset = state.serverTime - Date.now();
    const maxOrb = Math.max(1, ...state.players.map((p) => p.orbControl));

    clear(this.rosterEl);
    for (const p of state.players) {
      const isTurn = p.id === state.currentPlayerId && state.phase === "playing";
      const justDied = this.prevAlive.get(p.id) === true && !p.alive;
      const isTargeted = p.id === state.boss?.targetPlayerId;
      const row = h("div", { class: "prow" + (isTurn ? " active" : "") + (p.alive ? "" : " dead") + (justDied ? " dying" : "") + (isTargeted ? " targeted" : "") }, [
        avatar(p.name, p.color, 24),
        h("span", { class: "pname" }, [p.name + (p.id === state.youId ? " (you)" : "")]),
        h("span", { class: "pcount", title: "Pieces" }, [String(p.pieceCount)]),
        p.connected ? document.createTextNode("") : h("span", { class: "tag wait" }, ["off"]),
        isTargeted ? h("span", { class: "boss-target-badge", title: "Majin Buu is hunting this player" }, ["🎯"]) : document.createTextNode(""),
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
    // Merge the shared log with local-only private chat lines, ordered by key (public
    // entries key on their log id; private lines anchor just after the id they arrived
    // with), then show the last 40.
    type Item = { key: number; node: () => HTMLElement };
    const items: Item[] = [];
    for (const entry of state.log) items.push({ key: entry.id, node: () => h("div", { class: "logline " + entry.kind }, [entry.text]) });
    for (const l of this.localLines) items.push({ key: l.key, node: l.render });
    items.sort((a, b) => a.key - b.key);
    for (const it of items.slice(-40)) this.logEl.append(it.node());
    this.logEl.scrollTop = this.logEl.scrollHeight;
  }

  private tickTimer(): void {
    const s = this.state;
    if (!s || s.phase !== "playing" || s.turnDeadline == null) {
      this.timerEl.textContent = "—";
      this.timerEl.classList.remove("low");
      this.ringProg.style.strokeDashoffset = String(RING_C);
      this.lastTickSecond = -1;
      return;
    }
    // Use the server clock (corrected for local skew) so a wrong wall-clock can't freeze
    // the countdown at 0:00.
    const leftMs = Math.max(0, s.turnDeadline - (Date.now() + this.clockOffset));
    const left = Math.ceil(leftMs / 1000);
    const m = Math.floor(left / 60);
    const sec = left % 60;
    this.timerEl.textContent = `${m}:${sec.toString().padStart(2, "0")}`;
    const low = left <= 10;
    this.timerEl.classList.toggle("low", low);
    // Ring drains over the host-chosen turn length (falls back to the default).
    const total = s.turnSeconds || TURN_SECONDS;
    const frac = Math.max(0, Math.min(1, leftMs / 1000 / total));
    this.ringProg.style.strokeDashoffset = String(RING_C * (1 - frac));
    this.ringProg.classList.toggle("low", low);

    // Ticking clock: one cue per second over the final 5s of YOUR OWN turn.
    const myTurn = s.currentPlayerId === s.youId;
    if (myTurn && left >= 1 && left <= 5) {
      if (left !== this.lastTickSecond) { this.lastTickSecond = left; this.cb.onTick(left); }
    } else {
      this.lastTickSecond = -1;
    }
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
