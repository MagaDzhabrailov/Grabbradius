// Sandbox / dev overlay — only shown in a sandbox room (state.sandbox). Gives live
// board-editing tools so you can iterate without the lobby dance: spawn pieces for
// any player, give powers, wipe/reset the board, and (via god-mode on the server)
// drive every piece yourself. Toggle its visibility with the backtick (`) key.

import { POWER_LIST } from "@quadradius/shared";
import type { ClientGameState } from "@quadradius/shared";
import { clear, h } from "./dom";

export interface SandboxCallbacks {
  giveAllPowers: () => void;            // give every power to all of YOUR pieces
  givePower: (powerId: string) => void; // give one power to the selected piece
  clearPieces: (owner?: string) => void;
  resetBoard: () => void;
  leave: () => void;
  getSelected: () => string | null;     // currently selected piece id (for "give → selected")
}

/** The active board tool: place pieces for an owner, delete pieces, or nothing
 *  (normal god-mode select/move). Read by the click handler in main. */
export type SandboxTool = { type: "spawn"; owner: string } | { type: "delete" } | null;

export class SandboxPanel {
  readonly root: HTMLElement;
  private cb: SandboxCallbacks;
  private state: ClientGameState | null = null;
  private spawnOwner: string | null = null;
  private deleteMode = false;

  private body!: HTMLElement;
  private ownersRow!: HTMLElement;
  private hintEl!: HTMLElement;
  private delBtn!: HTMLButtonElement;
  private giveBtn!: HTMLButtonElement;
  private powerSel!: HTMLSelectElement;

  constructor(parent: HTMLElement, cb: SandboxCallbacks) {
    this.cb = cb;
    this.root = h("div", { class: "sandbox-panel panel", style: "display:none" });

    const head = h("div", { class: "sbx-head", onclick: () => this.toggleCollapse() }, [
      h("span", {}, ["🧪 Sandbox"]),
      h("span", { class: "sbx-collapse", title: "Collapse (`)" }, ["▾"]),
    ]);

    this.ownersRow = h("div", { class: "sbx-owners" });
    this.hintEl = h("div", { class: "sbx-hint" }, ["Tip: click any piece to control it."]);

    this.delBtn = h("button", { class: "btn small", onclick: () => this.toggleDelete() }, ["Delete"]) as HTMLButtonElement;
    const clearBtn = h("button", { class: "btn small", onclick: () => this.cb.clearPieces() }, ["Clear all"]);
    const resetBtn = h("button", { class: "btn small", onclick: () => this.cb.resetBoard() }, ["Reset"]);

    const allBtn = h("button", { class: "btn primary small", onclick: () => this.cb.giveAllPowers() }, ["Give me all powers"]);

    this.powerSel = h("select", { class: "field sbx-power" }) as HTMLSelectElement;
    for (const def of [...POWER_LIST].filter((d) => d.implemented).sort((a, b) => a.name.localeCompare(b.name))) {
      this.powerSel.append(h("option", { value: def.id }, [def.name]));
    }
    this.giveBtn = h("button", {
      class: "btn small",
      onclick: () => this.cb.givePower(this.powerSel.value),
    }, ["Give → selected"]) as HTMLButtonElement;

    const exitBtn = h("button", { class: "btn small sbx-exit", onclick: () => this.cb.leave() }, ["Exit sandbox"]);

    this.body = h("div", { class: "sbx-body" }, [
      this.hintEl,
      h("div", { class: "sbx-sec" }, ["Spawn piece — pick an owner, then click a tile"]),
      this.ownersRow,
      h("div", { class: "sbx-row" }, [this.delBtn, clearBtn, resetBtn]),
      h("div", { class: "sbx-sec" }, ["Powers"]),
      allBtn,
      h("div", { class: "sbx-row" }, [this.powerSel, this.giveBtn]),
      exitBtn,
    ]);

    this.root.append(head, this.body);
    parent.append(this.root);
  }

  /** Current board tool for the click handler in main. */
  tool(): SandboxTool {
    if (this.spawnOwner) return { type: "spawn", owner: this.spawnOwner };
    if (this.deleteMode) return { type: "delete" };
    return null;
  }

  show(state: ClientGameState): void {
    this.root.style.display = "";
    this.update(state);
  }

  hide(): void {
    this.root.style.display = "none";
    this.spawnOwner = null;
    this.deleteMode = false;
  }

  toggleCollapse(): void {
    this.body.style.display = this.body.style.display === "none" ? "" : "none";
  }

  update(state: ClientGameState): void {
    this.state = state;
    // Owner swatches — one per seated player (re-render is cheap; ≤6 players).
    clear(this.ownersRow);
    for (const p of state.players) {
      const mine = p.id === state.youId;
      const sw = h("button", {
        class: "sbx-swatch" + (this.spawnOwner === p.id ? " on" : ""),
        style: `--c:${p.color}`,
        title: `Spawn for ${p.name}${mine ? " (you)" : ""}`,
        onclick: () => this.pickSpawnOwner(p.id),
      }, [mine ? "you" : p.name.slice(0, 6)]);
      this.ownersRow.append(sw);
    }
    this.giveBtn.disabled = !this.cb.getSelected();
    this.refreshHint();
  }

  private pickSpawnOwner(id: string): void {
    this.spawnOwner = this.spawnOwner === id ? null : id;
    this.deleteMode = false;
    if (this.state) this.update(this.state);
  }

  private toggleDelete(): void {
    this.deleteMode = !this.deleteMode;
    this.spawnOwner = null;
    this.delBtn.classList.toggle("on", this.deleteMode);
    if (this.state) this.update(this.state);
  }

  /** Called by main when a right-click / escape cancels the active tool. */
  clearTool(): void {
    this.spawnOwner = null;
    this.deleteMode = false;
    this.delBtn.classList.remove("on");
    if (this.state) this.update(this.state);
  }

  private refreshHint(): void {
    const owner = this.spawnOwner ? this.state?.players.find((p) => p.id === this.spawnOwner) : null;
    if (owner) this.hintEl.textContent = `Click a tile to spawn a ${owner.name} piece (right-click to stop).`;
    else if (this.deleteMode) this.hintEl.textContent = "Click a piece to delete it (right-click to stop).";
    else this.hintEl.textContent = "Tip: click any piece to control it — move it or use its powers.";
  }
}
