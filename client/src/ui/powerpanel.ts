import { POWER_DEFS, POWER_LIST, PowerId } from "@quadradius/shared";
import type { ClientGameState } from "@quadradius/shared";
import { clear, h } from "./dom";
import { attachPanelChrome } from "./panelchrome";
import { buildPowerControls, type PowerActions } from "./powercontrols";

export type { PowerActions };

export class PowerPanel {
  private root: HTMLElement;
  private tabsEl: HTMLElement;
  private bodyEl: HTMLElement;
  private tab: "my" | "pool" = "my";
  private tip: HTMLElement;

  constructor(parent: HTMLElement, private actions: PowerActions) {
    this.tip = h("div", { class: "power-tip" });
    document.body.append(this.tip);

    this.tabsEl = h("div", { class: "tabs" }, [
      h("button", { class: "tab active", onclick: () => this.setTab("my") }, ["My Powers"]),
      h("button", { class: "tab", onclick: () => this.setTab("pool") }, ["Power Pool"]),
    ]);
    this.bodyEl = h("div", { class: "panel-body" });
    const head = h("div", { class: "panel-head" }, [h("span", { class: "ph-title" }, ["POWERS"])]);
    this.root = h("div", { class: "panel hud-right", style: "display:none" }, [head, this.tabsEl, this.bodyEl]);
    head.append(attachPanelChrome(this.root, head, "qr.hud.right"));
    parent.append(this.root);
  }

  /** Render a consumable's charge count as a row of pips (with overflow). */
  private pips(n: number): HTMLElement {
    const wrap = h("div", { class: "pips", title: `${n} charge${n === 1 ? "" : "s"}` });
    for (let i = 0; i < Math.min(n, 5); i++) wrap.append(h("span", { class: "pip" }));
    if (n > 5) wrap.append(h("span", { class: "pipmore" }, [`+${n - 5}`]));
    return wrap;
  }

  show(): void {
    this.root.style.display = "";
  }

  hide(): void {
    this.root.style.display = "none";
  }

  private setTab(t: "my" | "pool"): void {
    this.tab = t;
    [...this.tabsEl.children].forEach((c, i) => c.classList.toggle("active", (t === "my") === (i === 0)));
    if (this.lastState) this.update(this.lastState, this.lastSelected);
  }

  private lastState: ClientGameState | null = null;
  private lastSelected: string | null = null;
  private pendingActivation = false;

  update(state: ClientGameState, selectedPieceId: string | null): void {
    this.pendingActivation = false; // server confirmed — unlock buttons
    this.lastState = state;
    this.lastSelected = selectedPieceId;
    clear(this.bodyEl);
    if (this.tab === "pool") return this.renderPool();
    this.renderMy(state, selectedPieceId);
  }

  private activate(action: () => void): void {
    if (this.pendingActivation) return;
    this.pendingActivation = true;
    action();
  }

  /** Re-enable activation after a REJECTED intent. A rejected power (e.g. no targets in
   *  range) makes the server send an `error` with NO state broadcast, so `update()` never
   *  runs to clear the lock — without this the next activation is silently swallowed. */
  unlock(): void {
    this.pendingActivation = false;
  }

  private renderMy(state: ClientGameState, selectedPieceId: string | null): void {
    const piece = selectedPieceId ? state.pieces.find((p) => p.id === selectedPieceId) : null;
    // In a sandbox you can drive any piece, so show whichever is selected.
    if (!piece || (!state.sandbox && piece.owner !== state.youId) || !piece.flags) {
      this.bodyEl.append(h("p", { class: "hint" }, ["Select one of your pieces to see its powers."]));
      return;
    }

    // Spyware warning — an enemy has bugged this piece and can read its inventory.
    // A loud pulsing red asterisk so it's unmissable next to the power section.
    if (piece.bugged && piece.bugged.length > 0) {
      const names = piece.bugged
        .map((id) => state.players.find((pl) => pl.id === id)?.name ?? "Enemy")
        .join(", ");
      this.bodyEl.append(
        h("div", { class: "spyware-warn", title: `Inventory exposed to: ${names}` }, [
          h("span", { class: "spyware-ast" }, ["*"]),
          h("span", { class: "spyware-label" }, ["Spyware — inventory exposed"]),
        ]),
      );
    }

    // Passive buffs (from flags so duplicates don't double up).
    const passives: string[] = [];
    if (piece.flags.diagonal) passives.push("Diagonal");
    if (piece.flags.jumpProof) passives.push("Jump Proof");
    if (piece.flags.climb) passives.push("Climb");
    if (piece.flags.growLevel > 0) passives.push(`Grow ×${piece.flags.growLevel}`);
    if (passives.length) {
      this.bodyEl.append(
        h("div", { class: "badges" }, passives.map((t) => h("span", { class: "badge" }, [t]))),
      );
    }

    // Consumable inventory, grouped with counts.
    const counts = new Map<PowerId, number>();
    for (const inst of piece.powers ?? []) {
      const def = POWER_DEFS[inst.id];
      if (def.trigger === "consumable") counts.set(inst.id, (counts.get(inst.id) ?? 0) + 1);
    }

    if (counts.size === 0 && passives.length === 0) {
      this.bodyEl.append(h("p", { class: "hint" }, ["This piece has no powers yet. Collect orbs!"]));
    }

    const disabled = !this.actions.isMyTurn() || piece.disabled;
    if (piece.disabled) this.bodyEl.append(h("p", { class: "hint warn" }, ["This piece is EMP-disabled this turn."]));

    for (const [id, count] of counts) {
      const def = POWER_DEFS[id];
      const row = h("div", { class: "power rar-" + def.rarity }, [
        h("div", { class: "phead" }, [
          h("span", { class: "ptitle" }, [def.name]),
          this.pips(count),
          this.makeQ(def.description),
        ]),
      ]);
      row.append(buildPowerControls(piece.id, id, def, this.actions, disabled, (fn) => this.activate(fn)));
      this.bodyEl.append(row);
    }
  }

  private makeQ(desc: string): HTMLElement {
    const el = h("span", { class: "q" }, ["?"]);
    el.addEventListener("mouseenter", () => {
      this.tip.textContent = desc;
      this.tip.style.display = "block";
      const r = el.getBoundingClientRect();
      // Right-align with the button; bottom of tooltip sits 8 px above the button
      this.tip.style.right = (window.innerWidth - r.right) + "px";
      this.tip.style.left = "auto";
      this.tip.style.bottom = (window.innerHeight - r.top + 8) + "px";
      this.tip.style.top = "auto";
    });
    el.addEventListener("mouseleave", () => { this.tip.style.display = "none"; });
    return el;
  }

  private renderPool(): void {
    const byCat = new Map<string, typeof POWER_LIST>();
    for (const d of POWER_LIST) {
      if (!byCat.has(d.category)) byCat.set(d.category, []);
      byCat.get(d.category)!.push(d);
    }
    for (const [cat, defs] of byCat) {
      this.bodyEl.append(h("div", { class: "cathead" }, [cat]));
      for (const d of defs) {
        this.bodyEl.append(
          h("div", { class: "pooldef rar-" + d.rarity + (d.implemented ? "" : " soon") }, [
            h("div", { class: "phead" }, [
              h("span", { class: "ptitle" }, [d.name]),
              h("span", { class: "meta" }, [d.trigger]),
              d.implemented ? document.createTextNode("") : h("span", { class: "tag wait" }, ["soon"]),
            ]),
            h("div", { class: "pdesc" }, [d.description]),
          ]),
        );
      }
    }
  }
}
