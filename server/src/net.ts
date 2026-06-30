import { WebSocket } from "ws";
import { areAllies, territoryControl, POWER_DEFS, TEAM_COLORS } from "@quadradius/shared";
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
  // Whole-game aggregates that are identical for every recipient. The Room computes
  // them ONCE per broadcast (see computeSharedState) instead of paying for them in
  // each per-player buildClientState call.
  territory?: Record<string, number>;
  pieceCounts?: Record<string, number>;
}

export function send(ws: WebSocket | null, msg: ServerMessage): void {
  if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
}

/** Per-player piece counts in a single O(pieces) pass (vs. one O(pieces) scan per
 *  player). */
function pieceCountsOf(game: GameState): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const pl of game.players) counts[pl.id] = 0;
  for (const id in game.pieces) {
    const owner = game.pieces[id].owner;
    counts[owner] = (counts[owner] ?? 0) + 1;
  }
  return counts;
}

/** Recipient-independent aggregates for one broadcast. territoryControl is the
 *  pricey one (O(tiles × pieces)); computing it once and sharing it across every
 *  member is the win. */
export function computeSharedState(game: GameState): { territory: Record<string, number>; pieceCounts: Record<string, number> } {
  return { territory: territoryControl(game), pieceCounts: pieceCountsOf(game) };
}

/**
 * Builds the redacted view of the game for one recipient — this is where the
 * bluff layer is enforced. Own pieces include full inventories + flags; enemy
 * pieces expose only whether they carry *something*.
 */
export function buildClientState(game: GameState, recipientId: string, extras: StateExtras = {}): ClientGameState {
  // Use the shared aggregates the Room precomputed; fall back to computing them here
  // so direct callers (e.g. tests) still work standalone.
  const territory = extras.territory ?? territoryControl(game);
  const pieceCounts = extras.pieceCounts ?? pieceCountsOf(game);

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
      cueImmune: p.flags.immuneForTurns > 0,
      cueKingCrimson: p.flags.kingCrimson,
      cueFused: p.flags.doubleTurnPerm,
      cueLives: p.flags.lives,
      bugged: p.flags.bugged,
    };
    const motes = consumableCount(p.powers); // visible carry-orb count (consumables only)
    // Own pieces, ALLIED teammates (teams mode), and EVERY piece in a sandbox room (god
    // mode) reveal their full inventory + flags — so you can read your squad's powers and
    // (in a sandbox) drive any piece.
    if (areAllies(game, p.owner, recipientId) || game.sandbox) {
      pieces.push({ ...base, powers: p.powers, flags: p.flags, powersCount: motes });
      continue;
    }
    // A bugged enemy (Spyware) reveals its full inventory to the bugger.
    const bugged = p.flags.bugged.includes(recipientId);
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
    pieceCount: pieceCounts[pl.id] ?? 0,
    orbControl: territory[pl.id] ?? 0,
  }));

  return {
    phase: game.phase,
    width: game.width,
    height: game.height,
    tiles: game.tiles,
    pieces,
    orbs: Object.values(game.orbs),
    turrets: Object.values(game.turrets),
    boss: game.boss, // Boss Mode: nothing hidden — copied verbatim for the client
    players,
    currentPlayerId: game.currentPlayerId,
    round: game.round,
    bonusMoves: game.bonusMoves,
    selectedPieceId: game.selectedPieceId,
    turnDeadline: game.turnDeadline,
    turnSeconds: game.turnSeconds,
    serverTime: Date.now(),
    winner: game.winner,
    winningTeam: game.winningTeam,
    youId: recipientId,
    hostId: extras.hostId ?? "",
    sandbox: game.sandbox,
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
