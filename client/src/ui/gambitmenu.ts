// Gambit choice menu — the popup shown after activating a Gambit orb. The player
// picks ONE reward: a permanent upgrade (4) or an ultra-rare (King Crimson /
// Dragonball Fusion). Picking resolves a callback; the caller then asks the player
// to click the piece to sacrifice (or, for Fusion, to fuse with).

import { GAMBIT_CHOICES, POWER_DEFS } from "@quadradius/shared";
import { clear, h } from "./dom";

const ULTRA = new Set(["king_crimson", "fusion"]);

export class GambitMenu {
  private root: HTMLElement;
  private onPick: ((choice: string) => void) | null = null;

  constructor(parent: HTMLElement) {
    this.root = h("div", { class: "gambit-scrim", style: "display:none" });
    this.root.addEventListener("click", (e) => { if (e.target === this.root) this.cancel(); });
    document.addEventListener("keydown", (e) => { if (this.isOpen && (e as KeyboardEvent).key === "Escape") this.cancel(); });
    parent.append(this.root);
  }

  get isOpen(): boolean { return this.root.style.display !== "none"; }

  /** Open the menu. `onPick(choice)` fires with a GAMBIT_CHOICES id; closing without a
   *  pick simply never calls back (the activation is abandoned). */
  open(onPick: (choice: string) => void): void {
    this.onPick = onPick;
    clear(this.root);

    const grid = h("div", { class: "gambit-grid" });
    for (const id of GAMBIT_CHOICES) {
      const def = POWER_DEFS[id];
      const ultra = ULTRA.has(id);
      const card = h("button", {
        class: "gambit-opt" + (ultra ? " ultra" : ""),
        onclick: () => this.pick(id),
      }, [
        h("div", { class: "gambit-opt-top" }, [
          h("span", { class: "gambit-opt-name" }, [def?.name ?? id]),
          ultra ? h("span", { class: "gambit-opt-tag" }, ["ULTRA-RARE"]) : "",
        ]),
        h("p", { class: "gambit-opt-desc" }, [def?.description ?? ""]),
      ]);
      grid.append(card);
    }

    const card = h("div", { class: "gambit-card panel" }, [
      h("div", { class: "gambit-head" }, [
        h("h2", {}, ["Gambit"]),
        h("p", {}, ["Sacrifice one of your pieces. Choose your reward:"]),
      ]),
      grid,
      h("button", { class: "btn small gambit-cancel", onclick: () => this.cancel() }, ["Cancel"]),
    ]);
    this.root.append(card);
    this.root.style.display = "";
    requestAnimationFrame(() => this.root.classList.add("show"));
  }

  private pick(choice: string): void {
    const cb = this.onPick;
    this.close();
    cb?.(choice);
  }

  private cancel(): void { this.close(); }

  close(): void {
    this.onPick = null;
    this.root.classList.remove("show");
    setTimeout(() => { if (!this.root.classList.contains("show")) this.root.style.display = "none"; }, 200);
  }
}
