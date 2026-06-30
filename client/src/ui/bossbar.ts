// Boss Mode HUD: a prominent top-centre health bar for Majin Buu. A pink foreground
// fill snaps to the current HP; a red "damage trail" behind it drains slowly toward
// the new value so each hit reads as a chunk of health bleeding away. Segment dividers
// mark the discrete HP. Driven from state via update(); purely presentational.

import type { ClientGameState } from "@quadradius/shared";
import { h } from "./dom";

export class BossBar {
  private root: HTMLElement;
  private nameEl: HTMLElement;
  private fillEl: HTMLElement;
  private trailEl: HTMLElement;
  private pipsEl: HTMLElement;
  private maxHp = 0;
  private hp = 0;
  private trailHp = 0;
  private trailTimer: number | null = null;
  private shown = false;

  constructor(parent: HTMLElement) {
    this.trailEl = h("div", { class: "bossbar-trail" });
    this.fillEl = h("div", { class: "bossbar-fill" });
    this.pipsEl = h("div", { class: "bossbar-pips" });
    this.nameEl = h("div", { class: "bossbar-name" });
    const track = h("div", { class: "bossbar-track" }, [this.trailEl, this.fillEl, this.pipsEl]);
    this.root = h("div", { class: "bossbar", style: "display:none" }, [this.nameEl, track]);
    parent.append(this.root);
  }

  /** Reconcile from game state — shown only while a boss is alive and the match is live. */
  update(state: ClientGameState): void {
    const b = state.boss;
    if (!b || state.phase !== "playing") { this.hide(); return; }
    if (!this.shown || this.maxHp !== b.maxHp) {
      this.maxHp = b.maxHp;
      this.buildPips(b.maxHp);
      this.hp = b.hp;
      this.trailHp = b.hp;
      this.applyWidths();
      this.shown = true;
      this.root.style.display = "";
    }
    this.nameEl.textContent = b.name;
    this.setHp(b.hp);
  }

  private setHp(hp: number): void {
    hp = Math.max(0, Math.min(this.maxHp, hp));
    if (hp === this.hp) return;
    this.hp = hp;
    this.fillEl.style.width = this.pct(hp) + "%";
    this.startTrail();
  }

  /** Animate the red trail down toward the current HP (slow bleed behind the fill). */
  private startTrail(): void {
    if (this.trailTimer != null) return;
    this.trailTimer = window.setInterval(() => {
      if (this.trailHp <= this.hp) {
        this.trailHp = this.hp;
        this.trailEl.style.width = this.pct(this.trailHp) + "%";
        this.stopTrail();
        return;
      }
      this.trailHp = Math.max(this.hp, this.trailHp - this.maxHp * 0.025); // ~0.8s per HP lost
      this.trailEl.style.width = this.pct(this.trailHp) + "%";
    }, 30);
  }

  private stopTrail(): void {
    if (this.trailTimer != null) { clearInterval(this.trailTimer); this.trailTimer = null; }
  }

  private applyWidths(): void {
    this.fillEl.style.width = this.pct(this.hp) + "%";
    this.trailEl.style.width = this.pct(this.trailHp) + "%";
  }

  private pct(hp: number): number {
    return this.maxHp ? (hp / this.maxHp) * 100 : 0;
  }

  private buildPips(n: number): void {
    this.pipsEl.replaceChildren(...Array.from({ length: n }, () => h("span")));
  }

  hide(): void {
    if (!this.shown) return;
    this.shown = false;
    this.root.style.display = "none";
    this.hp = 0;
    this.maxHp = 0;
    this.trailHp = 0;
    this.stopTrail();
  }
}
