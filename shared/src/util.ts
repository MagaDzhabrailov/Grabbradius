import { ELEV_MAX, ELEV_MIN, LOG_LIMIT } from "./constants";
import type { GameState, LogKind } from "./types";

export function clampElevation(e: number): number {
  return e < ELEV_MIN ? ELEV_MIN : e > ELEV_MAX ? ELEV_MAX : e;
}

export function pushLog(state: GameState, kind: LogKind, text: string, player?: string): void {
  state.log.push({ id: state.nextLogId++, kind, text, player });
  if (state.log.length > LOG_LIMIT) state.log.splice(0, state.log.length - LOG_LIMIT);
}

export function playerName(state: GameState, id: string): string {
  return state.players.find((p) => p.id === id)?.name ?? "Player";
}
