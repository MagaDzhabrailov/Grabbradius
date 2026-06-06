// Shared panel "chrome": makes a fixed HUD panel draggable by a handle and
// collapsible via a returned toggle button. Position + collapsed state persist
// per-panel in localStorage so the player's layout survives reloads.

import { h } from "./dom";

interface ChromeState { x?: number; y?: number; collapsed?: boolean }

export function attachPanelChrome(panel: HTMLElement, handle: HTMLElement, key: string): HTMLElement {
  const load = (): ChromeState => {
    try { return JSON.parse(localStorage.getItem(key) || "{}"); } catch { return {}; }
  };
  const save = () => { try { localStorage.setItem(key, JSON.stringify(st)); } catch { /* ignore */ } };
  const st = load();

  const clampIntoView = () => {
    if (st.x == null || st.y == null) return;
    const w = panel.offsetWidth || 280;
    const hgt = panel.offsetHeight || 120;
    st.x = Math.max(6, Math.min(window.innerWidth - w - 6, st.x));
    st.y = Math.max(6, Math.min(window.innerHeight - hgt - 6, st.y));
  };
  const applyPos = () => {
    if (st.x == null || st.y == null) return;
    panel.style.left = st.x + "px";
    panel.style.top = st.y + "px";
    panel.style.right = "auto";
    panel.style.bottom = "auto";
  };
  const applyCollapsed = () => panel.classList.toggle("collapsed", !!st.collapsed);

  applyPos();
  applyCollapsed();
  handle.classList.add("draghandle");

  // --- drag ---
  let dragging = false, sx = 0, sy = 0, ox = 0, oy = 0;
  handle.addEventListener("pointerdown", (e) => {
    const ev = e as PointerEvent;
    if ((ev.target as HTMLElement).closest("button, input, select, a")) return; // don't hijack controls
    dragging = true;
    const r = panel.getBoundingClientRect();
    ox = r.left; oy = r.top; sx = ev.clientX; sy = ev.clientY;
    handle.setPointerCapture(ev.pointerId);
    panel.classList.add("dragging");
  });
  handle.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    const ev = e as PointerEvent;
    const w = panel.offsetWidth, hgt = panel.offsetHeight;
    st.x = Math.max(6, Math.min(window.innerWidth - w - 6, ox + (ev.clientX - sx)));
    st.y = Math.max(6, Math.min(window.innerHeight - hgt - 6, oy + (ev.clientY - sy)));
    applyPos();
  });
  const end = () => { if (dragging) { dragging = false; panel.classList.remove("dragging"); save(); } };
  handle.addEventListener("pointerup", end);
  handle.addEventListener("pointercancel", end);
  window.addEventListener("resize", () => { clampIntoView(); applyPos(); });

  // --- collapse toggle (caller places it in the header) ---
  const btn = h("button", { class: "icon chev", title: "Collapse / expand" }, [st.collapsed ? "▸" : "▾"]);
  btn.addEventListener("click", () => {
    st.collapsed = !st.collapsed;
    applyCollapsed();
    btn.textContent = st.collapsed ? "▸" : "▾";
    save();
  });
  return btn;
}
