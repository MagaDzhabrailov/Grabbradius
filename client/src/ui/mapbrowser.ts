// Modal map browser: a filterable gallery of map cards with data-driven board
// thumbnails. Opened from the lobby's "change map" tile. Lets the host pick a
// player count (segmented control) and a map (category-filtered grid), then
// confirms the selection back to the lobby. Scales to many maps via category
// tabs + count filtering; reuses the results-overlay / card-grid / tabs styling.

import { GAME_MAPS, MAP_BY_ID, PLAYER_COUNTS } from "@quadradius/shared";
import type { GameMap, MapCategory } from "@quadradius/shared";
import { clear, h } from "./dom";
import { mapThumbSvg } from "./mapthumb";

type CatFilter = "all" | MapCategory;
type ConfirmFn = (mapId: string, count: number) => void;

const CATS: { id: CatFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "standard", label: "Standard" },
  { id: "special", label: "Special" },
  { id: "boss", label: "Boss" },
];

/** "5P" / "2–6P" / "2/4/6P" depending on the supported set. */
function countRangeLabel(m: GameMap): string {
  const cs = m.supportedCounts;
  if (cs.length === 1) return `${cs[0]}P`;
  const min = Math.min(...cs);
  const max = Math.max(...cs);
  return cs.length === max - min + 1 ? `${min}–${max}P` : `${cs.join("/")}P`;
}

export class MapBrowser {
  readonly root: HTMLElement;
  private catRow: HTMLElement;
  private countRow: HTMLElement;
  private grid: HTMLElement;
  private onConfirm: ConfirmFn = () => {};
  private cat: CatFilter = "all";
  private count = PLAYER_COUNTS[0];
  private mapId = "standard";

  constructor(parent: HTMLElement) {
    this.catRow = h("div", { class: "mb-tabs tabs" });
    this.countRow = h("div", { class: "segmented" });
    this.grid = h("div", { class: "mb-grid" });
    const useBtn = h("button", { class: "btn primary mb-use", onclick: () => this.confirm() }, ["Use this map"]);

    const card = h("div", { class: "mb-card panel" }, [
      h("div", { class: "mb-head" }, [
        h("div", {}, [
          h("div", { class: "mb-eyebrow" }, ["New game"]),
          h("h2", { class: "mb-title" }, ["Choose a map"]),
        ]),
        h("button", { class: "mb-close", title: "Close (Esc)", onclick: () => this.close() }, ["✕"]),
      ]),
      h("div", { class: "mb-controls" }, [
        h("div", { class: "mb-ctl" }, [h("span", { class: "mb-ctl-lbl" }, ["Players"]), this.countRow]),
        h("div", { class: "mb-ctl" }, [h("span", { class: "mb-ctl-lbl" }, ["Category"]), this.catRow]),
      ]),
      this.grid,
      h("div", { class: "mb-foot" }, [
        h("p", { class: "hint mb-hint" }, ["Maps that need a different player count are dimmed."]),
        useBtn,
      ]),
    ]);

    // Scrim click (outside the card) closes; the card stops propagation implicitly
    // because its own clicks have other targets.
    this.root = h("div", {
      class: "mapbrowser",
      onclick: (e: MouseEvent) => { if (e.target === this.root) this.close(); },
    }, [card]);
    this.root.style.display = "none";
    parent.append(this.root);

    document.addEventListener("keydown", (e: KeyboardEvent) => {
      if (e.key === "Escape" && this.isOpen()) this.close();
    });

    for (const c of CATS) {
      this.catRow.append(h("button", { class: "tab", onclick: () => { this.cat = c.id; this.render(); } }, [c.label]));
    }
  }

  private isOpen(): boolean {
    return this.root.style.display !== "none";
  }

  open(mapId: string, count: number, onConfirm: ConfirmFn): void {
    this.mapId = MAP_BY_ID[mapId] ? mapId : "standard";
    this.count = PLAYER_COUNTS.includes(count) ? count : PLAYER_COUNTS[0];
    this.onConfirm = onConfirm;
    this.root.style.display = "";
    this.root.classList.add("show");
    this.render();
  }

  close(): void {
    this.root.style.display = "none";
    this.root.classList.remove("show");
  }

  private confirm(): void {
    this.onConfirm(this.mapId, this.count);
    this.close();
  }

  private pickCount(n: number): void {
    this.count = n;
    // Keep the selection valid: if the current map can't host n, fall back to Standard.
    const m = MAP_BY_ID[this.mapId];
    if (!m || m.comingSoon || !m.supportedCounts.includes(n)) this.mapId = "standard";
    this.render();
  }

  private render(): void {
    // Player-count segmented control.
    clear(this.countRow);
    for (const n of PLAYER_COUNTS) {
      this.countRow.append(
        h("button", { class: "seg" + (n === this.count ? " active" : ""), onclick: () => this.pickCount(n) }, [String(n)]),
      );
    }

    // Category tabs active state.
    [...this.catRow.children].forEach((el, i) => el.classList.toggle("active", CATS[i].id === this.cat));

    // Card grid.
    clear(this.grid);
    const maps = GAME_MAPS.filter((m) => this.cat === "all" || m.category === this.cat);
    if (!maps.length) {
      this.grid.append(h("p", { class: "hint" }, ["No maps in this category yet."]));
      return;
    }
    for (const m of maps) this.grid.append(this.card(m));
  }

  private card(m: GameMap): HTMLElement {
    const supports = m.supportedCounts.includes(this.count);
    const locked = !!m.comingSoon;
    const selectable = supports && !locked;
    const selected = selectable && this.mapId === m.id;
    const previewCount = supports ? this.count : m.supportedCounts[0];

    const chips = locked
      ? [h("span", { class: "specchip alt" }, [countRangeLabel(m)])]
      : (() => {
          const b = m.board(previewCount);
          return [
            h("span", { class: "specchip" }, [`${b.width}×${b.height}`]),
            h("span", { class: "specchip" }, [`${b.piecesPerPlayer} pcs`]),
            h("span", { class: "specchip alt" }, [countRangeLabel(m)]),
          ];
        })();

    const status = locked
      ? h("span", { class: "mc-status soon" }, ["Coming soon"])
      : !supports
        ? h("span", { class: "mc-status need" }, [`Needs ${countRangeLabel(m)}`])
        : document.createTextNode("");

    const cls = "map-card"
      + (selected ? " selected" : "")
      + (locked ? " locked" : "")
      + (!supports && !locked ? " unsupported" : "");

    const attrs: Record<string, unknown> = { class: cls };
    if (selectable) attrs.onclick = () => { this.mapId = m.id; this.render(); };

    return h("div", attrs, [
      h("div", { class: "map-thumb", html: mapThumbSvg(m, previewCount) }),
      h("div", { class: "mc-body" }, [
        h("div", { class: "mc-name" }, [m.name]),
        h("p", { class: "mc-blurb" }, [m.blurb]),
        h("div", { class: "mc-chips" }, chips),
        status,
      ]),
      selected ? h("div", { class: "mc-check" }, ["✓"]) : document.createTextNode(""),
    ]);
  }
}
