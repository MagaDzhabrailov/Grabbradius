import { POWER_DEFS, POWER_LIST, PowerId } from "@quadradius/shared";
import type { ClientGameState, ClientPiece, Orientation } from "@quadradius/shared";
import { clear, h } from "./dom";
import { attachPanelChrome } from "./panelchrome";

const CAT_ICON: Record<string, string> = {
  Mobility: "🏃", Terrain: "⛰️", Combat: "⚔️", Defense: "🛡️",
  Utility: "🔧", Synergy: "✨", Network: "📡",
};
const iconFor = (cat: string): string => CAT_ICON[cat] ?? "◆";

export interface PowerActions {
  isMyTurn: () => boolean;
  activateOrientation: (pieceId: string, power: PowerId, orientation: Orientation, delta?: 1 | -1) => void;
  activateNone: (pieceId: string, power: PowerId) => void;
  activateDelta: (pieceId: string, power: PowerId, delta: 1 | -1) => void;
  beginTilePower: (pieceId: string, power: PowerId, delta?: 1 | -1) => void;
  beginPiecePower: (pieceId: string, power: PowerId) => void;
  previewOrientation: (pieceId: string, power: PowerId, orientation: Orientation) => void;
  clearPreview: () => void;
}

const OLABEL: Record<Orientation, string> = { row: "Row", column: "Col", radial: "Rad" };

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

  private renderMy(state: ClientGameState, selectedPieceId: string | null): void {
    const piece = selectedPieceId ? state.pieces.find((p) => p.id === selectedPieceId) : null;
    if (!piece || piece.owner !== state.youId || !piece.flags) {
      this.bodyEl.append(h("p", { class: "hint" }, ["Select one of your pieces to see its powers."]));
      return;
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
          h("span", { class: "picon", title: def.category }, [iconFor(def.category)]),
          h("span", { class: "ptitle" }, [def.name]),
          this.pips(count),
          this.makeQ(def.description),
        ]),
      ]);
      const controls = h("div", { class: "pctrls" });

      if (def.target === "rcr") {
        const orientations = def.orientations ?? ["row", "column", "radial"];
        if (def.signed) {
          for (const sign of [1, -1] as const) {
            for (const o of orientations) {
              controls.append(this.orientBtn(piece.id, id, o, disabled, `${sign === 1 ? "Wall" : "Trench"} ${OLABEL[o]}`, sign));
            }
          }
        } else {
          for (const o of orientations) {
            controls.append(this.orientBtn(piece.id, id, o, disabled, OLABEL[o]));
          }
        }
      } else if (def.target === "tile") {
        if (def.signed) {
          controls.append(this.tileBtn(piece.id, id, "Raise", disabled, 1));
          controls.append(this.tileBtn(piece.id, id, "Lower", disabled, -1));
        } else {
          controls.append(this.tileBtn(piece.id, id, "Use", disabled));
        }
      } else if (def.target === "piece") {
        controls.append(
          h("button", {
            class: "btn small",
            disabled: disabled ? "disabled" : null,
            onclick: () => !disabled && this.activate(() => this.actions.beginPiecePower(piece.id, id)),
          }, ["Pick target"]),
        );
      } else if (def.signed) {
        // Signed instant-cast with no target (e.g. Raise/Lower own tile).
        for (const [label, delta] of [["Raise", 1], ["Lower", -1]] as const) {
          controls.append(h("button", {
            class: "btn small",
            disabled: disabled ? "disabled" : null,
            onclick: () => !disabled && this.activate(() => this.actions.activateDelta(piece.id, id, delta)),
          }, [label]));
        }
      } else {
        // target === "none". Split powers carry a baked orientation; preview it on hover.
        const o = def.bakedOrientation;
        controls.append(
          h("button", {
            class: "btn small",
            disabled: disabled ? "disabled" : null,
            onmouseenter: () => { if (!disabled && o) this.actions.previewOrientation(piece.id, id, o); },
            onmouseleave: () => { if (o) this.actions.clearPreview(); },
            onclick: () => !disabled && this.activate(() => this.actions.activateNone(piece.id, id)),
          }, ["Use"]),
        );
      }
      row.append(controls);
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

  private orientBtn(pieceId: string, power: PowerId, o: Orientation, disabled: boolean, label: string, delta?: 1 | -1): HTMLElement {
    return h("button", {
      class: "btn small",
      disabled: disabled ? "disabled" : null,
      onmouseenter: () => !disabled && this.actions.previewOrientation(pieceId, power, o),
      onmouseleave: () => this.actions.clearPreview(),
      onclick: () => !disabled && this.activate(() => this.actions.activateOrientation(pieceId, power, o, delta)),
    }, [label]);
  }

  private tileBtn(pieceId: string, power: PowerId, label: string, disabled: boolean, delta?: 1 | -1): HTMLElement {
    return h("button", {
      class: "btn small",
      disabled: disabled ? "disabled" : null,
      onclick: () => !disabled && this.activate(() => this.actions.beginTilePower(pieceId, power, delta)),
    }, [label]);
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
              h("span", { class: "picon", title: d.category }, [iconFor(d.category)]),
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
