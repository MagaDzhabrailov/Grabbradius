import { WebSocket } from "ws";
import { countPieces, territoryControl, POWER_DEFS, TEAM_COLORS } from "@quadradius/shared";
import type { PowerInstance } from "@quadradius/shared";
import type {
  ClientGameState,
  ClientPiece,
  ClientPlayer,
  GameState,
  MatchSummary,
  ServerMessage,
} from "@quadradius/shared";

/** Per-recipient extras the Room layers on top of the pure redacted game view. */
export interface StateExtras {
  summary?: MatchSummary | null;
  rematchReady?: string[];
  hostId?: string;
}

export function send(ws: WebSocket | null, msg: ServerMessage): void {
  if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
}

/**
 * Builds the redacted view of the game for one recipient — this is where the
 * bluff layer is enforced. Own pieces include full inventories + flags; enemy
 * pieces expose only whether they carry *something*.
 */
export function buildClientState(game: GameState, recipientId: string, extras: StateExtras = {}): ClientGameState {
  const territory = territoryControl(game);

  const flicker = game.round % 3 === 0; // invisible pieces blink into view every 3rd round
  // Carry "motes" represent the consumable inventory only. Permanent power-ups become
  // flags (and get their own piece cues — shield / boosters / lens / antenna), so they
  // must NOT inflate the mote count even though they linger in `p.powers`.
  const consumableCount = (powers: PowerInstance[]): number =>
    powers.reduce((n, pw) => n + (POWER_DEFS[pw.id]?.trigger === "consumable" ? 1 : 0), 0);
  const pieces: ClientPiece[] = [];
  for (const p of Object.values(game.pieces)) {
    // Permanent power-up cues are public (everyone sees a piece is buffed). The
    // hidden consumable inventory stays redacted (only the carriesPower flag).
    const base = {
      id: p.id,
      owner: p.owner,
      x: p.x,
      y: p.y,
      disabled: p.flags.disabledForTurns > 0,
      cueJumpProof: p.flags.jumpProof,
      cueClimb: p.flags.climb,
      cueGrow: p.flags.growLevel,
      cueDiagonal: p.flags.diagonal,
      bugged: p.flags.bugged,
    };
    const motes = consumableCount(p.powers); // visible carry-orb count (consumables only)
    if (p.owner === recipientId) {
      pieces.push({ ...base, invisible: p.flags.invisible, powers: p.powers, flags: p.flags, powersCount: motes });
      continue;
    }
    // Invisible enemy pieces are hidden unless they're flickering or you've bugged them.
    const bugged = p.flags.bugged.includes(recipientId);
    if (p.flags.invisible && !flicker && !bugged) continue;
    if (bugged) {
      pieces.push({ ...base, powers: p.powers, flags: p.flags, powersCount: motes }); // Spyware reveal
    } else {
      pieces.push({ ...base, carriesPower: motes > 0, powersCount: motes });
    }
  }

  const players: ClientPlayer[] = game.players.map((pl) => ({
    id: pl.id,
    name: pl.name,
    color: pl.color,
    team: pl.team,
    teamColor: pl.team != null ? (TEAM_COLORS[pl.team] ?? null) : null,
    seat: pl.seat,
    alive: pl.alive,
    connected: pl.connected,
    pieceCount: countPieces(game, pl.id),
    orbControl: territory[pl.id] ?? 0,
  }));

  return {
    phase: game.phase,
    width: game.width,
    height: game.height,
    tiles: game.tiles,
    pieces,
    orbs: Object.values(game.orbs),
    players,
    currentPlayerId: game.currentPlayerId,
    round: game.round,
    bonusMoves: game.bonusMoves,
    selectedPieceId: game.selectedPieceId,
    turnDeadline: game.turnDeadline,
    winner: game.winner,
    winningTeam: game.winningTeam,
    youId: recipientId,
    hostId: extras.hostId ?? "",
    log: game.log,
    summary: extras.summary ?? null,
    rematchReady: extras.rematchReady ?? [],
  };
}

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ"; // no I/O for readability

export function randomCode(len = 4): string {
  let out = "";
  for (let i = 0; i < len; i++) out += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
  return out;
}

export function randomToken(): string {
  return globalThis.crypto.randomUUID();
}

export function shortId(): string {
  return globalThis.crypto.randomUUID().slice(0, 8);
}

export function cleanName(name: unknown): string {
  const s = (name ?? "").toString().trim().slice(0, 16);
  return s || "Player";
}
