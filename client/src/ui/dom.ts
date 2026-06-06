// Tiny DOM builder used by the UI modules.
type Attrs = Record<string, unknown>;

export function h(tag: string, attrs: Attrs = {}, children: (Node | string)[] = []): HTMLElement {
  const e = document.createElement(tag);
  for (const k in attrs) {
    const v = attrs[k];
    if (v == null || v === false) continue;
    if (k === "class") e.className = String(v);
    else if (k === "html") e.innerHTML = String(v);
    else if (k.startsWith("on") && typeof v === "function") e.addEventListener(k.slice(2).toLowerCase(), v as EventListener);
    else e.setAttribute(k, String(v));
  }
  for (const c of children) e.append(c);
  return e;
}

export function clear(node: HTMLElement): void {
  while (node.firstChild) node.removeChild(node.firstChild);
}

/** A circular player emblem: the name's initial over a tint of the player color.
 *  Shared by the lobby, HUD roster, and results screen. */
export function avatar(name: string, color: string, size = 30): HTMLElement {
  const initial = (name.trim()[0] ?? "?").toUpperCase();
  return h(
    "span",
    { class: "avatar", style: `--pc:${color};width:${size}px;height:${size}px;font-size:${Math.round(size * 0.44)}px` },
    [initial],
  );
}
