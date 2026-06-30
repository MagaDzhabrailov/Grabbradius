// Shared builder for a consumable power's action buttons. Used by BOTH the side
// power panel and the bottom loadout drawer so their controls stay in lockstep.

import type { Orientation, PowerId } from "@quadradius/shared";
import { h } from "./dom";

export interface PowerActions {
  isMyTurn: () => boolean;
  activateOrientation: (pieceId: string, power: PowerId, orientation: Orientation, delta?: 1 | -1) => void;
  activateNone: (pieceId: string, power: PowerId) => void;
  activateDelta: (pieceId: string, power: PowerId, delta: 1 | -1) => void;
  beginTilePower: (pieceId: string, power: PowerId, delta?: 1 | -1) => void;
  beginPiecePower: (pieceId: string, power: PowerId) => void;
  beginGambit: (pieceId: string) => void;
  previewOrientation: (pieceId: string, power: PowerId, orientation: Orientation) => void;
  clearPreview: () => void;
}

const OLABEL: Record<Orientation, string> = { row: "Row", column: "Col", radial: "Rad" };

/** The subset of a POWER_DEFS entry this builder needs (kept loose on purpose). */
interface PowerDefLike {
  target?: string;
  signed?: boolean;
  orientations?: Orientation[];
  bakedOrientation?: Orientation;
}

/** Build the `.pctrls` action row for one consumable. `activate` wraps each action
 *  so the caller can debounce (lock its buttons until the server confirms). */
export function buildPowerControls(
  pieceId: string,
  power: PowerId,
  def: PowerDefLike,
  actions: PowerActions,
  disabled: boolean,
  activate: (fn: () => void) => void,
): HTMLElement {
  const controls = h("div", { class: "pctrls" });

  // Gambit is special: it opens a reward menu first, then asks for the sacrifice.
  if ((power as string) === "gambit") {
    controls.append(h("button", {
      class: "btn small",
      disabled: disabled ? "disabled" : null,
      onclick: () => !disabled && activate(() => actions.beginGambit(pieceId)),
    }, ["Choose…"]));
    return controls;
  }

  const orientBtn = (o: Orientation, label: string, delta?: 1 | -1) =>
    h("button", {
      class: "btn small",
      disabled: disabled ? "disabled" : null,
      onmouseenter: () => !disabled && actions.previewOrientation(pieceId, power, o),
      onmouseleave: () => actions.clearPreview(),
      onclick: () => !disabled && activate(() => actions.activateOrientation(pieceId, power, o, delta)),
    }, [label]);

  const tileBtn = (label: string, delta?: 1 | -1) =>
    h("button", {
      class: "btn small",
      disabled: disabled ? "disabled" : null,
      onclick: () => !disabled && activate(() => actions.beginTilePower(pieceId, power, delta)),
    }, [label]);

  if (def.target === "rcr") {
    const orientations = def.orientations ?? ["row", "column", "radial"];
    if (def.signed) {
      for (const sign of [1, -1] as const)
        for (const o of orientations)
          controls.append(orientBtn(o, `${sign === 1 ? "Wall" : "Trench"} ${OLABEL[o]}`, sign));
    } else {
      for (const o of orientations) controls.append(orientBtn(o, OLABEL[o]));
    }
  } else if (def.target === "tile") {
    if (def.signed) controls.append(tileBtn("Raise", 1), tileBtn("Lower", -1));
    else controls.append(tileBtn("Use"));
  } else if (def.target === "piece") {
    controls.append(h("button", {
      class: "btn small",
      disabled: disabled ? "disabled" : null,
      onclick: () => !disabled && activate(() => actions.beginPiecePower(pieceId, power)),
    }, ["Pick target"]));
  } else if (def.signed) {
    for (const [label, delta] of [["Raise", 1], ["Lower", -1]] as const)
      controls.append(h("button", {
        class: "btn small",
        disabled: disabled ? "disabled" : null,
        onclick: () => !disabled && activate(() => actions.activateDelta(pieceId, power, delta)),
      }, [label]));
  } else {
    // target === "none" — split powers carry a baked orientation; preview on hover.
    const o = def.bakedOrientation;
    controls.append(h("button", {
      class: "btn small",
      disabled: disabled ? "disabled" : null,
      onmouseenter: () => { if (!disabled && o) actions.previewOrientation(pieceId, power, o); },
      onmouseleave: () => { if (o) actions.clearPreview(); },
      onclick: () => !disabled && activate(() => actions.activateNone(pieceId, power)),
    }, ["Use"]));
  }

  return controls;
}
