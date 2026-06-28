// End-of-match results + rematch overlay. Shows per-player stats, awards
// ("title cards"), and a rematch vote that unlocks after a short cooldown.

import type { ClientGameState, MatchSummary } from "@quadradius/shared";
import { TEAM_NAMES } from "@quadradius/shared";
import { avatar, clear, h } from "./dom";

export interface ResultsCallbacks {
  onRematch: (vote: boolean) => void;
  onLeave: () => void;
}

const COOLDOWN_MS = 5000;
const FLAVORS = ["Strategist", "Wildcard", "Underdog", "Contender", "Challenger", "Opportunist", "Tactful"];

export class ResultsUI {
  readonly root: HTMLElement;
  private cb: ResultsCallbacks;
  private lastState: ClientGameState | null = null;
  private cooldownUntil = 0;
  private titles = new Map<string, string>();
  private tallyEl!: HTMLElement;
  private rematchBtn!: HTMLButtonElement;
  private voteRowEl!: HTMLElement;
  private cdTimer = 0;

  constructor(parent: HTMLElement, cb: ResultsCallbacks) {
    this.cb = cb;
    this.root = h("div", { class: "results", style: "display:none" });
    parent.append(this.root);
  }

  /** Driven from main on every "ended"-phase state. */
  update(state: ClientGameState): void {
    const fresh = this.root.style.display === "none";
    this.lastState = state;
    if (fresh) {
      this.cooldownUntil = Date.now() + COOLDOWN_MS;
      this.computeTitles(state);
      this.renderStatic(state);
      this.root.style.display = "";
      this.root.classList.add("show");
      window.clearInterval(this.cdTimer);
      this.cdTimer = window.setInterval(() => this.refresh(), 250);
    }
    this.refresh();
  }

  hide(): void {
    this.root.style.display = "none";
    this.root.classList.remove("show");
    window.clearInterval(this.cdTimer);
  }

  // --- awards -------------------------------------------------------------
  private computeTitles(state: ClientGameState): void {
    this.titles.clear();
    const sum = state.summary;
    if (!sum) return;
    const stats = sum.stats;
    const leaderOf = (k: "captures" | "orbs" | "powers" | "lost"): string | null => {
      let id: string | null = null, best = 0;
      for (const s of stats) if (s[k] > best) { best = s[k]; id = s.id; }
      return id;
    };
    const aggressor = leaderOf("captures");
    const magnate = leaderOf("orbs");
    const tactician = leaderOf("powers");
    const martyr = leaderOf("lost");
    let flavor = 0;
    for (const s of stats) {
      let t: string;
      if (s.id === sum.mvpId) t = "MVP";
      else if (s.id === aggressor) t = "Aggressor";
      else if (s.id === magnate) t = "Orb Magnate";
      else if (s.id === tactician) t = "Tactician";
      else if (s.id === martyr) t = "Martyr";
      else if (s.survived && s.captures === 0) t = "Pacifist";
      else t = FLAVORS[(flavor++ + Math.floor(Math.random() * FLAVORS.length)) % FLAVORS.length];
      this.titles.set(s.id, t);
    }
  }

  // --- static layout ------------------------------------------------------
  private renderStatic(state: ClientGameState): void {
    clear(this.root);
    const sum = state.summary;
    let youWon: boolean;
    let headline: string;
    if (state.winningTeam != null) {
      // Teams mode: win/lose by squad.
      const myTeam = state.players.find((p) => p.id === state.youId)?.team ?? null;
      youWon = myTeam === state.winningTeam;
      headline = youWon ? "Victory" : `${TEAM_NAMES[state.winningTeam] ?? "Enemy team"} wins`;
    } else if (state.winner) {
      const winner = state.players.find((p) => p.id === state.winner);
      youWon = state.winner === state.youId;
      headline = youWon ? "Victory" : `${winner?.name ?? "—"} wins`;
    } else {
      youWon = false;
      headline = "Draw";
    }

    const card = h("div", { class: "results-card" + (youWon ? " win" : "") });

    card.append(h("div", { class: "res-header" }, [
      h("div", { class: "res-eyebrow" }, ["Match complete"]),
      h("h2", { class: "res-title" }, [headline]),
      h("div", { class: "res-sub" }, [sum ? `${sum.rounds} rounds · ${fmtDuration(sum.durationMs)}` : ""]),
    ]));

    if (sum) card.append(this.statGrid(state, sum));

    this.tallyEl = h("div", { class: "rematch-tally" }, ["Rematch?"]);
    this.voteRowEl = h("div", { class: "vote-row" });
    this.rematchBtn = h("button", { class: "btn primary rematch-btn", disabled: "disabled" }, ["Rematch"]) as HTMLButtonElement;
    this.rematchBtn.addEventListener("click", () => {
      const ready = this.lastState?.rematchReady ?? [];
      const mine = ready.includes(state.youId);
      this.cb.onRematch(!mine);
    });

    const leaveBtn = h("button", { class: "btn leave-btn", onclick: () => {
      if (confirm("Leave and return to the home screen?")) this.cb.onLeave();
    } }, ["← Home"]);

    card.append(h("div", { class: "res-foot" }, [
      this.voteRowEl,
      this.tallyEl,
      h("div", { class: "res-actions" }, [this.rematchBtn, leaveBtn]),
      h("p", { class: "res-hint" }, ["matsumoto rangiku is the best"]),
    ]));

    this.root.append(card);
  }

  private statGrid(state: ClientGameState, sum: MatchSummary): HTMLElement {
    const grid = h("div", { class: "res-grid" });
    const score = (id: string): number => {
      const s = sum.stats.find((x) => x.id === id);
      return s ? s.captures * 3 + s.orbs * 2 + s.powers + (s.survived ? 5 : 0) : 0;
    };
    const ordered = [...state.players].sort((a, b) => {
      if (a.id === sum.mvpId) return -1;
      if (b.id === sum.mvpId) return 1;
      return score(b.id) - score(a.id);
    });
    for (const p of ordered) {
      const s = sum.stats.find((x) => x.id === p.id) ?? { captures: 0, orbs: 0, powers: 0, lost: 0, survived: false, id: p.id };
      const isMvp = p.id === sum.mvpId;
      grid.append(h("div", { class: "res-player" + (isMvp ? " mvp" : "") + (s.survived ? "" : " out"), "data-pid": p.id }, [
        h("div", { class: "rp-top" }, [
          avatar(p.name, p.color, 34),
          h("div", { class: "rp-id" }, [
            h("div", { class: "rp-name" }, [p.name + (p.id === state.youId ? " (you)" : "")]),
            h("div", { class: "rp-title", style: `--pc:${p.color}` }, [this.titles.get(p.id) ?? "Contender"]),
          ]),
          h("span", { class: "rp-vote", title: "Ready to rematch" }, ["✓"]),
        ]),
        h("div", { class: "rp-stats" }, [
          stat("Captures", s.captures),
          stat("Orbs", s.orbs),
          stat("Powers", s.powers),
          stat("Lost", s.lost),
        ]),
      ]));
    }
    return grid;
  }

  // --- dynamic refresh ----------------------------------------------------
  private refresh(): void {
    const s = this.lastState;
    if (!s) return;
    const ready = s.rematchReady ?? [];
    const connected = s.players.filter((p) => p.connected);
    const total = Math.max(1, connected.length);
    this.tallyEl.textContent = `${ready.length}/${total} want a rematch`;

    // Mark voted players in the grid.
    for (const el of this.root.querySelectorAll<HTMLElement>(".res-player")) {
      el.classList.toggle("voted", ready.includes(el.dataset.pid ?? ""));
    }

    const remaining = Math.ceil((this.cooldownUntil - Date.now()) / 1000);
    const mine = ready.includes(s.youId);
    if (remaining > 0) {
      this.rematchBtn.disabled = true;
      this.rematchBtn.textContent = `Rematch in ${remaining}…`;
      this.rematchBtn.classList.remove("voted");
    } else {
      this.rematchBtn.disabled = false;
      this.rematchBtn.textContent = mine ? "Cancel rematch" : "Rematch";
      this.rematchBtn.classList.toggle("voted", mine);
    }
  }
}

function stat(label: string, value: number): HTMLElement {
  return h("div", { class: "rp-stat" }, [
    h("span", { class: "rp-val" }, [String(value)]),
    h("span", { class: "rp-lbl" }, [label]),
  ]);
}

function fmtDuration(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${s.toString().padStart(2, "0")}`;
}
