// Persistent player profiles, backed by Node's built-in SQLite (node:sqlite —
// no npm dependency, no native build). Single file at data/profiles.db.
//
// Identity is a guest token: each profile owns a secret the client stores in
// localStorage and presents on reconnect. Lifetime stats are written ONLY from
// the server's trusted match-result path (see Room.recordIfEnded), so a client
// can never inflate its own win count.

import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
import { isColorUnlocked, unlockedAchievements } from "@quadradius/shared";
import type { ProfileStats, PublicProfile } from "@quadradius/shared";

/** Increments applied to a profile's lifetime stats when a match it played ends. */
export interface MatchDelta {
  won: boolean;
  lostGame: boolean; // someone else won (so it's a loss, not a draw)
  captures: number;
  lost: number;
  orbs: number;
  powers: number;
  durationMs: number;
}

/** A friend roster entry (online status is layered on by the Hub). */
export interface FriendRow {
  id: string;
  name: string;
  color: string | null;
  games: number;
  wins: number;
  alphaTester: boolean;
}

/** Row shape returned by SELECT * FROM profiles (snake_case columns). */
interface ProfileRow {
  id: string;
  secret: string;
  name: string;
  color: string | null;
  title: string | null;
  created_at: number;
  last_seen: number;
  games: number;
  wins: number;
  losses: number;
  pieces_destroyed: number;
  pieces_lost: number;
  orbs: number;
  powers: number;
  playtime_ms: number;
  current_streak: number;
  best_streak: number;
  recent: string;
  alpha_tester: number;
}

function newId(): string {
  return globalThis.crypto.randomUUID().slice(0, 12);
}
function newSecret(): string {
  return globalThis.crypto.randomUUID().replace(/-/g, "");
}
function cleanName(name: unknown): string {
  const s = (name ?? "").toString().trim().slice(0, 16);
  return s || "Player";
}

export class ProfileStore {
  private db: DatabaseSync;

  constructor(dbPath: string) {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    this.db = new DatabaseSync(dbPath);
    this.db.exec("PRAGMA journal_mode = WAL");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS profiles (
        id               TEXT PRIMARY KEY,
        secret           TEXT NOT NULL,
        name             TEXT NOT NULL,
        color            TEXT,
        title            TEXT,
        created_at       INTEGER NOT NULL,
        last_seen        INTEGER NOT NULL,
        games            INTEGER NOT NULL DEFAULT 0,
        wins             INTEGER NOT NULL DEFAULT 0,
        losses           INTEGER NOT NULL DEFAULT 0,
        pieces_destroyed INTEGER NOT NULL DEFAULT 0,
        pieces_lost      INTEGER NOT NULL DEFAULT 0,
        orbs             INTEGER NOT NULL DEFAULT 0,
        powers           INTEGER NOT NULL DEFAULT 0,
        playtime_ms      INTEGER NOT NULL DEFAULT 0,
        current_streak   INTEGER NOT NULL DEFAULT 0,
        best_streak      INTEGER NOT NULL DEFAULT 0,
        recent           TEXT NOT NULL DEFAULT '',
        alpha_tester     INTEGER NOT NULL DEFAULT 0
      )
    `);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS friends (
        profile_id TEXT NOT NULL,
        friend_id  TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (profile_id, friend_id)
      )
    `);
    this.migrate();
  }

  /** Add any columns missing from an older profiles table (defensive — fresh
   *  installs already have them from the CREATE above). */
  private migrate(): void {
    const have = new Set(
      (this.db.prepare("PRAGMA table_info(profiles)").all() as unknown as { name: string }[]).map((c) => c.name),
    );
    const add: [string, string][] = [
      ["title", "ALTER TABLE profiles ADD COLUMN title TEXT"],
      ["current_streak", "ALTER TABLE profiles ADD COLUMN current_streak INTEGER NOT NULL DEFAULT 0"],
      ["best_streak", "ALTER TABLE profiles ADD COLUMN best_streak INTEGER NOT NULL DEFAULT 0"],
      ["recent", "ALTER TABLE profiles ADD COLUMN recent TEXT NOT NULL DEFAULT ''"],
      ["alpha_tester", "ALTER TABLE profiles ADD COLUMN alpha_tester INTEGER NOT NULL DEFAULT 0"],
    ];
    for (const [col, sql] of add) if (!have.has(col)) this.db.exec(sql);

    // One-time Alpha Tester backfill: the FIRST time the alpha_tester column is
    // introduced on an existing DB, flag every profile already saved as an alpha
    // tester. New profiles (column default 0) created after launch won't get it, so
    // this is a permanent reward for the pre-launch crowd. Runs once because after
    // the ALTER the column exists on the next boot and this branch is skipped.
    if (!have.has("alpha_tester")) {
      this.db.exec("UPDATE profiles SET alpha_tester = 1");
    }
  }

  // --- identity -----------------------------------------------------------
  createProfile(name: string): { profile: PublicProfile; secret: string } {
    const id = newId();
    const secret = newSecret();
    const now = Date.now();
    this.db
      .prepare("INSERT INTO profiles (id, secret, name, color, created_at, last_seen) VALUES (?, ?, ?, NULL, ?, ?)")
      .run(id, secret, cleanName(name), now, now);
    return { profile: this.getPublic(id)!, secret };
  }

  /** Verify {id, secret} and touch last_seen. Null if it doesn't match. */
  authProfile(id: string, secret: string): PublicProfile | null {
    const row = this.row(id);
    if (!row || row.secret !== secret) return null;
    this.db.prepare("UPDATE profiles SET last_seen = ? WHERE id = ?").run(Date.now(), id);
    return this.toPublic({ ...row, last_seen: Date.now() });
  }

  getPublic(id: string): PublicProfile | null {
    const row = this.row(id);
    return row ? this.toPublic(row) : null;
  }

  /** Rename and/or recolour. Colour is validated against the catalog + the
   *  profile's own stats (rare colours must be unlocked); invalid picks are
   *  silently ignored rather than rejected. Returns the updated public view. */
  updateProfile(id: string, patch: { name?: string; color?: string; title?: string | null }): PublicProfile | null {
    const row = this.row(id);
    if (!row) return null;
    const stats = statsOf(row);
    let name = row.name;
    let color = row.color;
    let title = row.title;
    if (patch.name !== undefined) name = cleanName(patch.name);
    if (patch.color !== undefined && isColorUnlocked(patch.color, stats)) color = patch.color;
    if (patch.title !== undefined) {
      // null clears the flair; otherwise it must be an achievement they've earned.
      title = patch.title === null ? null : (unlockedAchievements(stats).includes(patch.title) ? patch.title : title);
    }
    this.db.prepare("UPDATE profiles SET name = ?, color = ?, title = ?, last_seen = ? WHERE id = ?").run(name, color, title, Date.now(), id);
    return this.getPublic(id);
  }

  // --- stats --------------------------------------------------------------
  recordMatch(id: string, d: MatchDelta): void {
    const row = this.row(id);
    if (!row) return;
    // Streak: extend a same-sign run, flip on the opposite result, reset on a draw.
    let streak = row.current_streak;
    if (d.won) streak = streak >= 0 ? streak + 1 : 1;
    else if (d.lostGame) streak = streak <= 0 ? streak - 1 : -1;
    else streak = 0; // draw
    const best = Math.max(row.best_streak, streak);
    const recent = (row.recent + (d.won ? "W" : d.lostGame ? "L" : "D")).slice(-12);
    this.db
      .prepare(
        `UPDATE profiles SET
           games            = games + 1,
           wins             = wins + ?,
           losses           = losses + ?,
           pieces_destroyed = pieces_destroyed + ?,
           pieces_lost      = pieces_lost + ?,
           orbs             = orbs + ?,
           powers           = powers + ?,
           playtime_ms      = playtime_ms + ?,
           current_streak   = ?,
           best_streak      = ?,
           recent           = ?,
           last_seen        = ?
         WHERE id = ?`,
      )
      .run(
        d.won ? 1 : 0,
        d.lostGame ? 1 : 0,
        d.captures,
        d.lost,
        d.orbs,
        d.powers,
        Math.max(0, Math.round(d.durationMs)),
        streak,
        best,
        recent,
        Date.now(),
        id,
      );
  }

  // --- friends ------------------------------------------------------------
  /** Befriend by code (= the friend's profile id). Bidirectional + immediate
   *  (no request/accept flow). Returns the new friend's public view, or an error. */
  addFriend(selfId: string, code: string): { friend?: PublicProfile; error?: string } {
    const friendId = (code ?? "").trim();
    if (!friendId) return { error: "Enter a friend code" };
    if (friendId === selfId) return { error: "That's your own code" };
    const friend = this.getPublic(friendId);
    if (!friend) return { error: "No profile with that code" };
    const now = Date.now();
    const ins = this.db.prepare("INSERT OR IGNORE INTO friends (profile_id, friend_id, created_at) VALUES (?, ?, ?)");
    ins.run(selfId, friendId, now);
    ins.run(friendId, selfId, now);
    return { friend };
  }

  removeFriend(selfId: string, friendId: string): void {
    const del = this.db.prepare("DELETE FROM friends WHERE profile_id = ? AND friend_id = ?");
    del.run(selfId, friendId);
    del.run(friendId, selfId);
  }

  friendIds(selfId: string): string[] {
    return (this.db.prepare("SELECT friend_id FROM friends WHERE profile_id = ?").all(selfId) as unknown as { friend_id: string }[])
      .map((r) => r.friend_id);
  }

  /** Friend roster with light stats (online status is added by the caller). */
  friendInfos(selfId: string): FriendRow[] {
    const rows = this.db
      .prepare(
        `SELECT p.id, p.name, p.color, p.games, p.wins, p.alpha_tester
           FROM friends f JOIN profiles p ON p.id = f.friend_id
          WHERE f.profile_id = ?
          ORDER BY p.name COLLATE NOCASE`,
      )
      .all(selfId) as unknown as (Omit<FriendRow, "alphaTester"> & { alpha_tester: number })[];
    return rows.map((r) => ({
      id: r.id, name: r.name, color: r.color, games: r.games, wins: r.wins,
      alphaTester: r.alpha_tester === 1,
    }));
  }

  close(): void {
    this.db.close();
  }

  // --- internals ----------------------------------------------------------
  private row(id: string): ProfileRow | null {
    if (!id) return null;
    return (this.db.prepare("SELECT * FROM profiles WHERE id = ?").get(id) as ProfileRow | undefined) ?? null;
  }

  private toPublic(row: ProfileRow): PublicProfile {
    return {
      id: row.id,
      name: row.name,
      color: row.color,
      title: row.title,
      createdAt: row.created_at,
      alphaTester: row.alpha_tester === 1,
      stats: statsOf(row),
    };
  }
}

function statsOf(row: ProfileRow): ProfileStats {
  return {
    games: row.games,
    wins: row.wins,
    losses: row.losses,
    piecesDestroyed: row.pieces_destroyed,
    piecesLost: row.pieces_lost,
    orbs: row.orbs,
    powers: row.powers,
    playtimeMs: row.playtime_ms,
    currentStreak: row.current_streak,
    bestStreak: row.best_streak,
    recent: row.recent ?? "",
  };
}
