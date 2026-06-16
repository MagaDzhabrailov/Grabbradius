// Data-driven SVG board thumbnail for the map browser / summary tile. Renders a
// tiny board with the player home zones drawn from the map's actual layout, so
// every map (including future special/boss maps) previews itself with zero art.

import { LAYOUTS, PLAYER_COLORS } from "@quadradius/shared";
import type { GameMap, MapBoard, Region } from "@quadradius/shared";

interface CellRect { x: number; y: number; w: number; h: number; }

/** Home zones in board-cell coordinates: explicit blocks when present, else a
 *  light strip along each seat's generic edge region. */
function homeRectsCells(board: MapBoard, count: number): CellRect[] {
  const cols = board.width;
  const rows = board.height;
  if (board.blocks) {
    return board.blocks.slice(0, count).map((b) => ({ x: b.x0, y: b.y0, w: b.x1 - b.x0 + 1, h: b.y1 - b.y0 + 1 }));
  }
  const layout: Region[] | undefined = LAYOUTS[count];
  if (!layout) return [];
  const stripX = Math.max(1, Math.round(cols * 0.16));
  const stripY = Math.max(1, Math.round(rows * 0.16));
  return layout.slice(0, count).map((r) => {
    if (r.edge === "bottom" || r.edge === "top") {
      return {
        x: Math.floor(r.from * cols),
        y: r.edge === "bottom" ? rows - stripY : 0,
        w: Math.max(1, Math.ceil((r.to - r.from) * cols)),
        h: stripY,
      };
    }
    return {
      x: r.edge === "left" ? 0 : cols - stripX,
      y: Math.floor(r.from * rows),
      w: stripX,
      h: Math.max(1, Math.ceil((r.to - r.from) * rows)),
    };
  });
}

/** Returns an SVG string (inject via the h() `html` attribute). */
export function mapThumbSvg(map: GameMap, count: number): string {
  const c = map.supportedCounts.includes(count) ? count : map.supportedCounts[0];
  const board = map.board(c);
  const cols = board.width;
  const rows = board.height;

  const VB_W = 120;
  const VB_H = 84;
  const pad = 9;
  const aspect = cols / rows;
  let bw = VB_W - pad * 2;
  let bh = bw / aspect;
  if (bh > VB_H - pad * 2) { bh = VB_H - pad * 2; bw = bh * aspect; }
  const ox = (VB_W - bw) / 2;
  const oy = (VB_H - bh) / 2;
  const cw = bw / cols;
  const ch = bh / rows;
  const f = (n: number) => n.toFixed(1);

  // Coarse grid (≤ ~8 divisions per axis so node count stays low for any board).
  const stepX = Math.max(1, Math.round(cols / 8));
  const stepY = Math.max(1, Math.round(rows / 8));
  let grid = "";
  for (let x = stepX; x < cols; x += stepX) {
    grid += `<line x1="${f(ox + x * cw)}" y1="${f(oy)}" x2="${f(ox + x * cw)}" y2="${f(oy + bh)}"/>`;
  }
  for (let y = stepY; y < rows; y += stepY) {
    grid += `<line x1="${f(ox)}" y1="${f(oy + y * ch)}" x2="${f(ox + bw)}" y2="${f(oy + y * ch)}"/>`;
  }

  const rects = homeRectsCells(board, c)
    .map((r, i) => {
      const color = PLAYER_COLORS[i % PLAYER_COLORS.length];
      return `<rect x="${f(ox + r.x * cw)}" y="${f(oy + r.y * ch)}" width="${f(r.w * cw)}" height="${f(r.h * ch)}" rx="1.5" fill="${color}" fill-opacity="0.9"/>`;
    })
    .join("");

  // Boss maps mark the contested center.
  const boss = map.category === "boss"
    ? `<circle cx="${f(ox + bw / 2)}" cy="${f(oy + bh / 2)}" r="${f(Math.min(bw, bh) * 0.13)}" fill="#ff5a4d" fill-opacity="0.92"/>`
    : "";

  return (
    `<svg viewBox="0 0 ${VB_W} ${VB_H}" xmlns="http://www.w3.org/2000/svg" preserveAspectRatio="xMidYMid meet">`
    + `<rect x="${f(ox)}" y="${f(oy)}" width="${f(bw)}" height="${f(bh)}" rx="3" fill="rgb(8 6 3 / 0.66)" stroke="rgb(255 190 110 / 0.28)" stroke-width="1"/>`
    + `<g stroke="rgb(255 190 110 / 0.12)" stroke-width="0.6">${grid}</g>`
    + rects
    + boss
    + `</svg>`
  );
}
