// Elimination and win detection (GDD §5).

import { countPieces } from "../board";
import { TEAM_NAMES } from "../constants";
import { GamePhase } from "../types";
import type { GameState } from "../types";
import type { GameEvent } from "../protocol";
import { playerName, pushLog } from "../util";

/** Keep turnOrder as the alive players in seat order. */
export function rebuildTurnOrder(state: GameState): void {
  state.turnOrder = state.players
    .filter((p) => p.alive)
    .sort((a, b) => a.seat - b.seat)
    .map((p) => p.id);
}

/** Marks any player with no remaining pieces as eliminated. */
export function updateElimination(state: GameState, events: GameEvent[]): void {
  for (const player of state.players) {
    if (player.alive && countPieces(state, player.id) === 0) {
      player.alive = false;
      events.push({ type: "playerEliminated", player: player.id });
      pushLog(state, "system", `${player.name} was eliminated`);
    }
  }
  rebuildTurnOrder(state);
}

/** Ends the game if one (or zero) sides remain. In teams mode a "side" is a team
 *  (a team survives while any member has pieces). Returns true if ended. */
export function checkWin(state: GameState, events: GameEvent[]): boolean {
  if (state.sandbox) return false; // sandbox/dev rooms never end — keep tinkering after a wipe
  const alive = state.players.filter((p) => p.alive);
  const isTeams = state.players.some((p) => p.team != null);

  if (isTeams) {
    const aliveTeams = new Set(alive.map((p) => p.team));
    if (aliveTeams.size > 1) return false;
    state.phase = GamePhase.Ended;
    state.winningTeam = aliveTeams.size === 1 ? ([...aliveTeams][0] as number) : null;
    state.winner = null;
    state.turnDeadline = null;
    events.push({ type: "gameOver", winner: null, winningTeam: state.winningTeam });
    const tn = state.winningTeam != null ? (TEAM_NAMES[state.winningTeam] ?? `Team ${state.winningTeam + 1}`) : null;
    pushLog(state, "system", tn ? `${tn} wins!` : "Game over");
    return true;
  }

  if (alive.length <= 1) {
    state.phase = GamePhase.Ended;
    state.winner = alive[0]?.id ?? null;
    state.turnDeadline = null;
    events.push({ type: "gameOver", winner: state.winner });
    pushLog(state, "system", state.winner ? `${playerName(state, state.winner)} wins!` : "Game over");
    return true;
  }
  return false;
}
