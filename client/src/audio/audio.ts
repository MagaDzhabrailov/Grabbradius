// Procedural Web Audio SFX engine + music playback.
//
// Sound effects are SYNTHESISED live (no asset files), which is what makes them
// modular & adaptive: every power's cinematic drives a distinct, layered sound for
// each phase (seek → lock → explode, deploy → aim → fire → hit, …), and adaptive
// params (pitch rising per locked target, per-hit crackle, etc.) are computed at
// play time. See `cue()` for the full taxonomy.
//
// You can still override ANY cue with your own audio file: add an entry to
// SOUND_FILES (game cues) or POWER_SOUNDS (power casts) below and that file wins
// over the synth. The custom files shipped in /public/sfx remain on disk for that.
//
// MUSIC (lobby loop + Perfect-Piece theme) is untouched — those are real files.

// ---------------------------------------------------------------------------
// MUSIC — themes. Place files in client/public/ (referenced from root).
// ---------------------------------------------------------------------------
export let LOBBY_MUSIC_FILE  = "/music/theme.mp3";          // lobby background loop
export let INGAME_MUSIC_FILE = "/music/doyoufeelreal.mp3";                          // in-game background loop
export let PIECE_THEME_FILE  = "/music/perfect_theme.mp3";  // plays while a Perfect Piece is selected
export const BOSS_MUSIC_FILE = "/music/boss_theme.mp3";     // Boss Mode bed (Majin Buu); silent until the file is added
// End-game SUSPENSE / outro bed. REMOVED per playtest feedback — the swelling/muffled
// outro wasn't enjoyable. Left as "" so startOutro() no-ops; set a path to re-enable.
export let OUTRO_MUSIC_FILE  = "";

// ───────────────────────────────────────────────────────────────────────────
// OUTRO TUNING — tweak these two to taste:
//   • OUTRO_VOLUME      = peak loudness of the outro bed, 0..1 (lower = quieter).
//   • OUTRO_FADE_IN_MS  = how slowly it swells from silence → full. BIGGER = SLOWER.
//                         (45000 = a 45-second fade-in. Use e.g. 90000 for 90s.)
//   • OUTRO_RETIRE_MS   = how long the in-game bed takes to bow out under the outro.
// ───────────────────────────────────────────────────────────────────────────
export let OUTRO_VOLUME     = 0.12;
export let OUTRO_FADE_IN_MS = 90000;

// Default master volume (0..1). The slider INTENTIONALLY resets to this on every
// page load / restart rather than restoring a saved value — playtesters wanted a
// predictable baseline each session. Tweak this to change the per-session default.
export const DEFAULT_MASTER_VOLUME = 1;
export let OUTRO_RETIRE_MS  = 10000;

// ---------------------------------------------------------------------------
// FILE OVERRIDES (optional). The engine synthesises every sound by default.
// To use your OWN file instead: 1) drop it in client/public/sfx/  2) map the
// sound's NAME to its path here. The file then wins over the synth for that name.
//
// The name is the same string the engine plays. Every key in the SYNTH table at
// the bottom of this file is a valid name. The three groups:
//
//   • Game cues:    select, move, capture, orb, orbSpawn, turn, error, win, lose
//   • Power phases: kamikaze_explode, kamikaze_connect, sniper_fire, bomb_land,
//                   acid_pop, teleport_out, emp_discharge, lava_erupt, … (this is
//                   where a cinematic power's real sounds live — override HERE,
//                   one entry per phase, NOT via POWER_SOUNDS).
//   • Pickups:      pickup_jumpproof, pickup_climb, pickup_diagonal, pickup_grow,
//                   perfect_form
//
// A static file can't react to adaptive params (per-arc pitch, per-hit pan); it
// just plays as-is each time its phase fires. That's fine — it's the trade-off.
// ---------------------------------------------------------------------------
/** The core, non-power game cues (kept as a type for call-site safety in main.ts). */
export type Cue =
  | "select" | "move" | "capture" | "orb" | "orbSpawn"
  | "power" | "turn" | "error" | "win" | "lose";

export const SOUND_FILES: Record<string, string> = {
  // ---- Game cues (always fire regardless of power) -------------------------
  // select:               "/sfx/select.ogg",
  // move:                 "/sfx/move.ogg",
  capture:              "/sfx/capture.ogg",
  orb:                  "/sfx/orb.wav",
  orbSpawn:             "/sfx/orb_spawn.ogg",
  // turn:                 "/sfx/turn.wav",
  error:                "/sfx/error.mp3",
  // win:                  "/sfx/win.wav",
  lose:                 "/sfx/lose.mp3",

  // ---- Permanent pickup sounds (fire when a power-up plate is collected) ---
  pickup_jumpproof:     "/sfx/jump_proof.mp3",    // Jump-Proof hex shield
  pickup_climb:         "/sfx/pickup_climb.wav",        // Climb Tile booster ignition
  pickup_diagonal:      "/sfx/pickup_diagonal.ogg",     // Diagonal Move lens arpeggio
  pickup_grow:          "/sfx/grow.wav",         // Grow Quadradius swell
  perfect_form:         "/sfx/perfect_form.mp3",        // piece becomes a Perfect Piece

  // ---- Kamikaze (cinematic phases) -----------------------------------------
  // kamikaze_charge:      "/sfx/powers/kamikaze_charge.wav",   // seeking charge-up
  kamikaze_connect:     "/sfx/powers/kamikaze_connect.mp3",  // each arc locking on (adaptive pitch)
  kamikaze_explode:     "/sfx/powers/kamikaze_seppuku.mp3",  // final detonation

  // ---- Cluster Bomb (cinematic phases) -------------------------------------
  bomb_drop:            "/sfx/powers/bomb_drop.ogg",         // each bomb whistling down
  bomb_land:            "/sfx/powers/bomb_land.ogg",         // each bomb detonation

  // ---- Acidic Blast (cinematic phases) -------------------------------------
  // acid_sizzle:          "/sfx/powers/acid_sizzle.wav",       // bubbling bath texture
  // acid_pop:             "/sfx/powers/acid_pop.wav",          // final gooey pop

  // ---- Lava (cinematic phases) ---------------------------------------------
  // lava_erupt:           "/sfx/powers/lava_erupt.wav",        // magma eruption texture
  // lava_consume:         "/sfx/powers/lava_consume.wav",      // piece sinking in
  // lava_burn:            "/sfx/powers/lava_burn.wav",         // walk-in death on turn start

  // ---- Teleport (cinematic phases) -----------------------------------------
  // teleport_charge:      "/sfx/powers/teleport_charge.wav",   // warp windup warble
  teleport_out:         "/sfx/powers/teleport_inout.mp3",      // vanish sweep up
  teleport_in:          "/sfx/powers/teleport_inout.mp3",       // materialise sweep down

  // ---- Sniper Sight (cinematic phases) -------------------------------------
  // sniper_deploy:        "/sfx/powers/sniper_deploy.wav",     // scope servo deploy
  // sniper_lock:          "/sfx/powers/sniper_lock.wav",       // target lock double-beep
  // sniper_fire:          "/sfx/powers/sniper_fire.wav",       // rifle crack
  // sniper_hit:           "/sfx/powers/sniper_hit.wav",        // impact thud + ricochet

  // ---- Tectonic Shift (cinematic) ------------------------------------------
  // tectonic_rumble:      "/sfx/powers/tectonic_rumble.wav",   // seismic rumble

  // ---- Multiply (cinematic phases) -----------------------------------------
  multiply_split:       "/sfx/powers/multiply_split.mp3",    // mitosis split ping
  // multiply_land:        "/sfx/powers/multiply_land.wav",     // clone landing plop

  // ---- Refurb (cinematic) --------------------------------------------------
  // refurb_clean:         "/sfx/powers/refurb_clean.wav",      // cleanse sweep + shimmer chord

  // ---- Beneficiary (cinematic phases) --------------------------------------
  beneficiary_gather:   "/sfx/powers/beneficiary_gather.mp3", // gathering hum
  // beneficiary_charge:   "/sfx/powers/beneficiary_charge.wav", // charging throb
  // beneficiary_crash:    "/sfx/powers/beneficiary_crash.wav",  // spirit-bomb impact

  // ---- EMP Shock (cinematic phases) ----------------------------------------
  // emp_discharge:        "/sfx/powers/emp_discharge.wav",     // initial discharge zap
  // emp_hit:              "/sfx/powers/emp_hit.wav",           // per-target crackle (adaptive pan)

  // ---- Recruit (cinematic phases) ------------------------------------------
  recruit_cast:         "/sfx/powers/recruit_cast.mp3",      // cha-ching register
  recruit_convert:      "/sfx/powers/recruit_convert.mp3",   // per-piece coin convert

  // ---- Vortex (cast — non-cinematic) ----------------------------------------
  // vortex_cast:          "/sfx/powers/vortex.wav",            // air-suction collapse

  // ---- Shadow Step (cinematic phases) --------------------------------------
  // shadow_dive:          "/sfx/powers/shadow_dive.wav",       // diving into shadow
  // shadow_emerge:        "/sfx/powers/shadow_emerge.wav",     // emerging from shadow

  // ---- Double Turn (cinematic) ---------------------------------------------
  double_turn:          "/sfx/powers/double_turn.ogg",       // bright "again!" double-blip

  // ---- Pilfer / Learn (cinematic phases) -----------------------------------
  drain_start:          "/sfx/powers/drain_start.mp3",       // vacuum drain texture
  drain_absorb:         "/sfx/powers/drain_absorb.wav",      // absorb confirm sting

  // ---- Orbic Rehash (cinematic phases) -------------------------------------
  // orbic_gather:         "/sfx/powers/orbic_gather.wav",      // swirl gather
  // orbic_scatter:        "/sfx/powers/orbic_scatter.wav",     // sparkle scatter arpeggio
};

// Optional per-cue volume overrides for file-based sounds (0..1).
// If a cue is not listed here it plays at the default 0.55.
// Example: set "orb" to 0.28 to halve its volume.
export const SOUND_VOLUMES: Partial<Record<string, number>> = {
  // Pilfer / Learn drain SFX play from real files at the default 0.55 — far louder than
  // the synth cast. Brought down to ~25% of the default so it sits with the other powers.
  drain_start:      0.14,
  drain_absorb:     0.14,
  // capture:          0.55,
  // orb:              0.55,
  // orbSpawn:         0.55,
  // error:            0.55,
  // lose:             0.55,
  // pickup_jumpproof: 0.55,
  // pickup_climb:     0.55,
  // pickup_diagonal:  0.55,
  // pickup_grow:      0.55,
  // perfect_form:     0.55,
  // kamikaze_connect: 0.55,
  // kamikaze_explode: 0.55,
  // bomb_drop:        0.55,
  // bomb_land:        0.55,
  // teleport_out:     0.55,
  // teleport_in:      0.55,
  // multiply_split:   0.55,
  // beneficiary_gather: 0.55,
  // recruit_cast:     0.55,
  // recruit_convert:  0.55,
  // double_turn:      0.55,
  // drain_start:      0.55,
  // drain_absorb:     0.55,
};

// Overrides the one-shot "cast" stinger of a non-cinematic power, keyed by its
// base id. These powers have NO cinematic — their entire sound is this single
// cast stinger. Cinematic powers are voiced by their phase names above.
// Non-cinematic powers: Wall, Trench, Moat, Spire, Collapse Zone, Fault Line,
// Raise/Lower Tile, Scramble, Vortex, Switcheroo, Spyware, and any cinematic
// power that fires with no valid target.
export const POWER_SOUNDS: Partial<Record<string, string>> = {
  // wall:             "/sfx/powers/wall.wav",
  // trench:           "/sfx/powers/trench.wav",
  // moat:             "/sfx/powers/moat.wav",
  // spire:            "/sfx/powers/spire.wav",
  // collapse_zone:    "/sfx/powers/collapse.wav",
  // fault_line:       "/sfx/powers/fault_line.wav",
  // raise_lower_tile: "/sfx/powers/raise_lower.wav",
  // scramble:         "/sfx/powers/scramble.wav",
  // vortex:           "/sfx/powers/vortex.wav",
  // switcheroo:       "/sfx/powers/switcheroo.wav",
  // spyware:          "/sfx/powers/spyware.wav",
};

// Adaptive parameters passed alongside a cue so a single sound can react to
// context (which target index of how many, intensity, duration of a phase, …).
export interface CueInfo {
  i?: number;          // index within a sequence (0-based) — drives pitch/pan
  n?: number;          // total count in the sequence
  dur?: number;        // intended duration for sustained textures (seconds)
  intensity?: number;  // 0..1 generic magnitude
  delta?: number;      // +1 / -1 directional flag (raise/lower, wall/trench)
}

// ===========================================================================

function clamp01(v: number): number {
  return Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 1;
}

export class AudioManager {
  private ctx: AudioContext | null = null;
  private bus: GainNode | null = null;       // SFX master bus (pre-limiter)
  private limiter: DynamicsCompressorNode | null = null;
  private noiseBuf: AudioBuffer | null = null;
  private files: Partial<Record<string, HTMLAudioElement>> = {};

  // music
  private unlockArmed = false; // a one-time gesture listener is waiting to retry blocked autoplay
  private lobbyAudio:  HTMLAudioElement | null = null;
  private ingameAudio: HTMLAudioElement | null = null;
  private ingameFade:  ReturnType<typeof setInterval> | null = null;
  private readonly ingameVolume = 0.01; // in-game bed level (audible but under SFX)
  private ingameTarget = 0.32;          // resting level the bed returns to when un-ducked
  private themeAudio:  HTMLAudioElement | null = null;
  private themeFade:   ReturnType<typeof setInterval> | null = null;
  private readonly themeVolume = 0.4;
  // While a Perfect-Piece theme plays it OWNS the mix: the in-game bed + outro are
  // ducked to silence, then faded back in once the theme stops (see duck/unduckBeds).
  private bedsDucked = false;

  // outro / end-game suspense bed (routed through a lowpass for the "distant" duck)
  private outroAudio:   HTMLAudioElement | null = null;
  private outroSource:  MediaElementAudioSourceNode | null = null;
  private outroFilter:  BiquadFilterNode | null = null;
  private outroGain:    GainNode | null = null;
  private outroFade:    ReturnType<typeof setInterval> | null = null;
  private outroMuffled = false;
  private outroLogicalTarget = 0; // logical (pre-master) volume the outro is currently targeting
  private readonly outroVolume = OUTRO_VOLUME; // tweak OUTRO_VOLUME at the top of this file

  muted = false;
  private readonly sfxVolume = 0.5;
  // Master level (0..1). Scales both the SFX bus and music elements. Deliberately
  // NOT restored from storage — always starts at DEFAULT_MASTER_VOLUME each session.
  private master = clamp01(DEFAULT_MASTER_VOLUME);

  constructor() {
    for (const [cue, url] of Object.entries(SOUND_FILES)) if (url) this.setSoundFile(cue, url);
    for (const [id, url] of Object.entries(POWER_SOUNDS)) if (url) this.setSoundFile("power:" + id, url);
  }

  // --- music (UNCHANGED) ----------------------------------------------------

  startLobbyMusic(url?: string): void {
    if (this.lobbyAudio && !this.lobbyAudio.paused) return;
    this.stopLobbyMusic();
    const src = url ?? LOBBY_MUSIC_FILE;
    if (!src) return;
    const a = new Audio(src);
    a.loop = true;
    a.volume = clamp01(0.03 * this.master);
    this.lobbyAudio = a;
    // The bed starts on page load — before any user gesture — so the browser's autoplay
    // policy usually rejects this first play(). (Most visible over a LAN IP, which has no
    // built-up media engagement; localhost is granted autoplay far more readily.) Arm a
    // one-time gesture unlock that retries it the instant the user interacts.
    void a.play().catch(() => this.armUnlock());
  }

  /** Retry music blocked by the autoplay policy on the user's first interaction.
   *  Idempotent; self-removes once it fires. */
  private armUnlock(): void {
    if (this.unlockArmed || typeof document === "undefined") return;
    this.unlockArmed = true;
    const fire = () => {
      document.removeEventListener("pointerdown", fire, true);
      document.removeEventListener("keydown", fire, true);
      document.removeEventListener("touchstart", fire, true);
      this.unlockArmed = false;
      this.resume(); // resumes the context AND retries the desired-but-paused lobby bed
    };
    document.addEventListener("pointerdown", fire, true);
    document.addEventListener("keydown", fire, true);
    document.addEventListener("touchstart", fire, true);
  }

  stopLobbyMusic(): void {
    this.lobbyAudio?.pause();
    this.lobbyAudio = null;
  }

  fadeLobbyMusic(): void {
    const a = this.lobbyAudio;
    if (!a) return;
    this.lobbyAudio = null; // detach so startLobbyMusic can restart cleanly
    const startVol = a.volume || 0.03;
    const iv = setInterval(() => {
      const v = a.volume - startVol / 30; // ~1.5 s fade at 50 ms ticks
      if (v <= 0.001) { a.pause(); clearInterval(iv); }
      else a.volume = v;
    }, 50);
  }

  startIngameMusic(): void {
    this.stopIngameMusic();
    if (!INGAME_MUSIC_FILE) return;
    const a = new Audio(INGAME_MUSIC_FILE);
    a.loop = true;
    a.volume = 0.01;
    this.ingameAudio = a;
    void a.play().catch(() => {});
    this.ingameTarget = this.ingameVolume;
    this.tweenIngame(this.ingameVolume, 2500); // gentle fade-in to the bed level
  }

  stopIngameMusic(): void {
    if (this.ingameFade) { clearInterval(this.ingameFade); this.ingameFade = null; }
    this.ingameAudio?.pause();
    this.ingameAudio = null;
  }

  // --- jukebox (host-driven in-game track) ----------------------------------
  // The jukebox IS the in-game bed: it reuses the `ingameAudio` slot so all the
  // existing ducking (Perfect-Piece theme, end-game outro) keeps working. The host
  // picks the track; every client calls playJukeboxTrack with the same URL.

  /** Swap the in-game bed to `url` and (re)start it from the top, fading in to the
   *  bed level. The track loops until the host changes it. */
  playJukeboxTrack(url: string): void {
    if (!url) return;
    if (this.ingameFade) { clearInterval(this.ingameFade); this.ingameFade = null; }
    this.ingameAudio?.pause();
    const a = new Audio(url);
    a.loop = true;
    a.volume = 0.001;
    this.ingameAudio = a;
    this.ingameTarget = this.ingameVolume;
    void a.play().catch(() => {});
    // If a Perfect-Piece theme currently owns the mix, stay ducked; otherwise swell in.
    if (!this.bedsDucked) this.tweenIngame(this.ingameVolume, 1200);
  }

  /** Host hit pause — silence the bed without tearing it down. */
  pauseJukebox(): void {
    this.ingameAudio?.pause();
  }

  /** Host hit play — resume the current bed (no track change). */
  resumeJukebox(): void {
    const a = this.ingameAudio;
    if (!a) return;
    void a.play().catch(() => {});
    if (!this.bedsDucked) this.tweenIngame(this.ingameTarget, 600);
  }

  /** Endgame approaches: retire the in-game bed over `ms` so the outro can take over.
   *  The element stays attached + looping (just silent) so it can be brought back if the
   *  tension eases, a rematch starts, or a Perfect-Piece theme ducks then un-ducks it. */
  fadeIngameMusic(ms = 10000): void {
    this.ingameTarget = 0;
    if (!this.bedsDucked) this.tweenIngame(0, ms);
  }

  /** Tension eased / rematch / theme released: bring the in-game bed back to its level. */
  resumeIngameMusic(ms = 4000): void {
    this.ingameTarget = this.ingameVolume;
    if (!this.bedsDucked) this.tweenIngame(this.ingameVolume, ms);
  }

  /** Linear element-volume tween for the (still-attached) in-game bed.
   *  `logicalTarget` is a pre-master level; actual element volume = logicalTarget * master. */
  private tweenIngame(logicalTarget: number, ms: number): void {
    const a = this.ingameAudio;
    if (!a) return;
    if (this.ingameFade) { clearInterval(this.ingameFade); this.ingameFade = null; }
    const target = clamp01(logicalTarget * this.master);
    const step = 50;
    const delta = (target - a.volume) / Math.max(1, ms / step);
    this.ingameFade = setInterval(() => {
      const cur = this.ingameAudio;
      if (!cur) { if (this.ingameFade) { clearInterval(this.ingameFade); this.ingameFade = null; } return; }
      const scaledTarget = clamp01(logicalTarget * this.master);
      const v = cur.volume + delta;
      const done = (delta >= 0 && v >= scaledTarget) || (delta <= 0 && v <= scaledTarget);
      cur.volume = clamp01(done ? scaledTarget : v);
      if (done && this.ingameFade) { clearInterval(this.ingameFade); this.ingameFade = null; }
    }, step);
  }

  startPieceTheme(url?: string): void {
    if (this.muted) return;
    const src = url ?? PIECE_THEME_FILE;
    if (!src) return;
    if (this.themeAudio && !this.themeAudio.paused) return;
    if (this.themeFade) { clearInterval(this.themeFade); this.themeFade = null; }

    const a = this.themeAudio ?? new Audio(src);
    a.loop = true;
    a.volume = 0;
    this.themeAudio = a;
    void a.play().catch(() => {});

    this.duckBeds(); // the Perfect-Piece theme takes over — duck the other beds out

    const target = clamp01(this.themeVolume * this.master);
    this.themeFade = setInterval(() => {
      if (!this.themeAudio) { this.clearThemeFade(); return; }
      const scaledTarget = clamp01(this.themeVolume * this.master);
      const v = Math.min(scaledTarget, this.themeAudio.volume + scaledTarget / 14);
      this.themeAudio.volume = v;
      if (v >= scaledTarget) this.clearThemeFade();
    }, 50);
  }

  fadePieceTheme(): void {
    this.unduckBeds(); // hand the mix back to the in-game / outro beds
    if (!this.themeAudio) return;
    if (this.themeFade) { clearInterval(this.themeFade); this.themeFade = null; }
    const startVol = this.themeAudio.volume || this.themeVolume;
    this.themeFade = setInterval(() => {
      const a = this.themeAudio;
      if (!a) { this.clearThemeFade(); return; }
      const v = a.volume - startVol / 24;
      if (v <= 0.001) {
        a.pause();
        a.currentTime = 0;
        this.themeAudio = null;
        this.clearThemeFade();
      } else {
        a.volume = v;
      }
    }, 50);
  }

  private clearThemeFade(): void {
    if (this.themeFade) { clearInterval(this.themeFade); this.themeFade = null; }
  }

  /** Perfect-Piece theme takes the spotlight: smoothly duck the in-game bed + outro
   *  to silence (without stopping them) so nothing plays over the theme. */
  private duckBeds(): void {
    if (this.bedsDucked) return;
    this.bedsDucked = true;
    if (this.ingameAudio) this.tweenIngame(0, 900);
    if (this.outroAudio) this.rampOutro(0.0001, 900);
  }

  /** Theme stopped: fade the beds back in to where they belong (the in-game bed to
   *  its current resting target — which is 0 during the endgame outro). */
  private unduckBeds(): void {
    if (!this.bedsDucked) return;
    this.bedsDucked = false;
    if (this.ingameAudio) this.tweenIngame(this.ingameTarget, 2000);
    if (this.outroAudio) this.rampOutro(this.outroMuffled ? this.outroVolume * 0.3 : this.outroVolume, 3000);
  }

  // --- end-game suspense / outro --------------------------------------------
  // A separate music layer (independent of the SFX bus + the lobby/perfect themes).
  // It is routed through a lowpass biquad so we can roll off the highs and make it
  // sound like it's playing "behind a wall" once the match is decided.

  /** Start the end-game outro bed (idempotent — safe to call every state update).
   *  The track enters on a slow 45-second linear fade-in (0 → full) while the
   *  in-game bed is retired underneath it. Once playing, repeat calls are no-ops so
   *  the long fade is never restarted. `intensity` is accepted for call-site compat. */
  startOutro(_intensity = 0.5): void {
    const src = OUTRO_MUSIC_FILE;
    if (!src) return;
    if (this.outroAudio) return; // already swelling — let the 45s fade run its course
    this.resume();
    const ctx = this.ctx;
    const a = new Audio(src);
    a.loop = true;
    this.outroAudio = a;
    let routed = false;
    if (ctx) {
      try {
        const node = ctx.createMediaElementSource(a);
        const filt = ctx.createBiquadFilter();
        filt.type = "lowpass";
        filt.frequency.value = 20000; // wide open = present / clear
        filt.Q.value = 0.6;
        const g = ctx.createGain();
        g.gain.value = 0.0001;
        node.connect(filt).connect(g).connect(ctx.destination);
        this.outroSource = node; this.outroFilter = filt; this.outroGain = g;
        routed = true;
      } catch { /* createMediaElementSource unsupported — fall back to element volume */ }
    }
    if (!routed) a.volume = 0;
    void a.play().catch(() => {});
    // Hand the mix over: retire the in-game bed and swell the outro in very slowly.
    // Both durations are tweakable via the OUTRO_* constants at the top of this file.
    this.fadeIngameMusic(OUTRO_RETIRE_MS);
    this.rampOutro(this.outroVolume, OUTRO_FADE_IN_MS); // slow linear fade-in (0 → 100%)
  }

  /** Duck the outro to a muffled, far-off version once the match is decided. */
  muffleOutro(): void {
    if (!this.outroAudio) return;
    this.outroMuffled = true;
    if (this.outroFilter && this.ctx) {
      const now = this.ctx.currentTime;
      const f = this.outroFilter.frequency;
      f.cancelScheduledValues(now);
      f.setValueAtTime(Math.max(40, f.value), now);
      f.exponentialRampToValueAtTime(520, now + 1.4); // roll off highs → distant
    }
    this.rampOutro(this.outroVolume * 0.3, 1600);
  }

  /** Stop + tear down the outro (new match / leaving the room). */
  stopOutro(): void {
    const a = this.outroAudio;
    if (!a) return;
    this.outroAudio = null;
    this.outroMuffled = false;
    if (this.outroFade) { clearInterval(this.outroFade); this.outroFade = null; }
    const src = this.outroSource, filt = this.outroFilter, g = this.outroGain;
    this.outroSource = null; this.outroFilter = null; this.outroGain = null;
    if (g && this.ctx) {
      const now = this.ctx.currentTime;
      g.gain.cancelScheduledValues(now);
      g.gain.setValueAtTime(Math.max(0.0001, g.gain.value), now);
      g.gain.linearRampToValueAtTime(0.0001, now + 0.5);
    }
    window.setTimeout(() => {
      try { a.pause(); a.currentTime = 0; } catch { /* ignore */ }
      try { src?.disconnect(); filt?.disconnect(); g?.disconnect(); } catch { /* ignore */ }
    }, 560);
  }

  /** Ramp outro loudness toward `logicalTarget` over `ms` — Web Audio gain when routed,
   *  else a small interval on the element volume. Actual level = logicalTarget * master. */
  private rampOutro(logicalTarget: number, ms: number): void {
    this.outroLogicalTarget = logicalTarget;
    if (this.outroFade) { clearInterval(this.outroFade); this.outroFade = null; }
    const target = clamp01(logicalTarget * this.master);
    if (this.outroGain && this.ctx) {
      const now = this.ctx.currentTime;
      const g = this.outroGain.gain;
      g.cancelScheduledValues(now);
      g.setValueAtTime(Math.max(0.0001, g.value), now);
      g.exponentialRampToValueAtTime(Math.max(0.0001, target), now + ms / 1000);
      return;
    }
    const a = this.outroAudio;
    if (!a) return;
    const step = 50;
    const delta = (target - a.volume) / Math.max(1, ms / step);
    this.outroFade = setInterval(() => {
      const cur = this.outroAudio;
      if (!cur) { if (this.outroFade) { clearInterval(this.outroFade); this.outroFade = null; } return; }
      const scaledTarget = clamp01(logicalTarget * this.master);
      const v = cur.volume + delta;
      if ((delta >= 0 && v >= scaledTarget) || (delta < 0 && v <= scaledTarget)) {
        cur.volume = scaledTarget;
        if (this.outroFade) { clearInterval(this.outroFade); this.outroFade = null; }
      } else {
        cur.volume = clamp01(v);
      }
    }, step);
  }

  // --- engine lifecycle -----------------------------------------------------

  /** Override a cue with a file. Internal keys: a Cue name, or "power:<baseId>". */
  setSoundFile(key: string, url: string): void {
    const a = new Audio(url);
    a.preload = "auto";
    this.files[key] = a;
  }

  /** Must run from a user gesture so the AudioContext is allowed to start. */
  resume(): void {
    this.ensureCtx();
    if (this.ctx && this.ctx.state === "suspended") void this.ctx.resume();
    // Retry the lobby bed if autoplay blocked its initial play() (non-null + paused ⇒ it
    // is wanted but was rejected; fade/stop both null it out). Safe — resume() only runs
    // from a user gesture.
    if (this.lobbyAudio && this.lobbyAudio.paused) void this.lobbyAudio.play().catch(() => {});
  }

  toggleMute(): boolean {
    this.muted = !this.muted;
    return this.muted;
  }

  /** Current master level, 0..1. */
  volume(): number { return this.master; }

  /** Set the master level (0..1). Scales SFX bus AND all active music elements.
   *  In-session only — the level is NOT persisted (it resets to the default on
   *  every reload; see DEFAULT_MASTER_VOLUME). */
  setVolume(v: number): void {
    this.master = clamp01(v);
    if (this.bus) this.bus.gain.value = this.sfxVolume * this.master;
    if (this.lobbyAudio)  this.lobbyAudio.volume  = clamp01(0.03 * this.master);
    if (this.ingameAudio) this.ingameAudio.volume  = clamp01(this.ingameTarget * this.master);
    if (this.themeAudio)  this.themeAudio.volume   = clamp01(this.themeVolume  * this.master);
    if (this.outroGain && this.ctx) {
      const now = this.ctx.currentTime;
      this.outroGain.gain.cancelScheduledValues(now);
      this.outroGain.gain.setValueAtTime(
        clamp01(this.outroLogicalTarget * this.master), now);
    } else if (this.outroAudio) {
      this.outroAudio.volume = clamp01(this.outroLogicalTarget * this.master);
    }
  }

  private ensureCtx(): AudioContext | null {
    if (this.ctx) return this.ctx;
    try {
      const ctx = new AudioContext();
      const bus = ctx.createGain();
      bus.gain.value = this.sfxVolume * this.master;
      // Brick-wall-ish limiter so stacked phase layers never clip harshly.
      const lim = ctx.createDynamicsCompressor();
      lim.threshold.value = -8;
      lim.knee.value = 6;
      lim.ratio.value = 12;
      lim.attack.value = 0.003;
      lim.release.value = 0.12;
      bus.connect(lim).connect(ctx.destination);
      // One shared white-noise buffer (1s) reused by every noise-based voice.
      const buf = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
      const d = buf.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
      this.ctx = ctx; this.bus = bus; this.limiter = lim; this.noiseBuf = buf;
    } catch {
      this.ctx = null;
    }
    return this.ctx;
  }

  // --- public play surface --------------------------------------------------

  /** Back-compat shim — play a named game cue. */
  play(cue: Cue): void { this.cue(cue); }

  /**
   * Play any sound by name. Game cues (select/move/…), power-phase events fired
   * from the view's cinematics (kamikaze_connect, sniper_fire, …) and pickup
   * stingers all route through here. `info` carries adaptive params.
   */
  cue(name: string, info: CueInfo = {}): void {
    if (this.muted) return;
    // File override (game cue name)?
    const f = this.files[name];
    if (f) { this.playFile(f, name); return; }
    if (!this.ensureCtx()) return;
    void this.ctx!.resume?.();
    const fn = SYNTH[name];
    if (fn) fn(this, info);
    else if (name !== "") SYNTH["power"]?.(this, info); // safe fallback
  }

  /** Immediate "cast" feedback the instant a power is activated. */
  playPower(powerId: string): void {
    if (this.muted) return;
    const base = powerId.replace(/_(row|column|radial)$/, "");
    const fileKey = this.files["power:" + powerId] ? "power:" + powerId : "power:" + base;
    const file = this.files[fileKey];
    if (file) { this.playFile(file, fileKey); return; }
    if (!this.ensureCtx()) return;
    void this.ctx!.resume?.();
    const cast = POWER_CAST[base] ?? POWER_CAST[powerId] ?? "powerCast";
    SYNTH[cast]?.(this, {});
  }

  private playFile(template: HTMLAudioElement, key?: string): void {
    const node = template.cloneNode() as HTMLAudioElement;
    node.volume = key !== undefined ? (SOUND_VOLUMES[key] ?? 0.55) : 0.55;
    void node.play().catch(() => {});
  }

  // --- synthesis primitives (used by the SYNTH table below) -----------------

  private get t(): number { return this.ctx!.currentTime; }

  /** A pitched voice with an exp attack/decay envelope; optional glide f→f2. */
  tone(o: {
    f: number; f2?: number; type?: OscillatorType; at?: number; dur: number;
    gain?: number; attack?: number; hold?: number; curve?: "exp" | "lin"; detune?: number; pan?: number;
  }): void {
    const ctx = this.ctx!;
    const t0 = this.t + (o.at ?? 0);
    const osc = ctx.createOscillator();
    osc.type = o.type ?? "sine";
    if (o.detune) osc.detune.value = o.detune;
    osc.frequency.setValueAtTime(Math.max(1, o.f), t0);
    if (o.f2 !== undefined) {
      if (o.curve === "lin") osc.frequency.linearRampToValueAtTime(o.f2, t0 + o.dur);
      else osc.frequency.exponentialRampToValueAtTime(Math.max(1, o.f2), t0 + o.dur);
    }
    const g = ctx.createGain();
    const peak = o.gain ?? 0.25;
    const a = o.attack ?? 0.006;
    const hold = o.hold ?? 0;
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(peak, t0 + a);
    if (hold > 0) g.gain.setValueAtTime(peak, t0 + a + hold);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + o.dur);
    this.connect(osc, g, o.pan);
    osc.start(t0); osc.stop(t0 + o.dur + 0.03);
  }

  /** A filtered-noise voice (impacts, whooshes, sizzles, rumbles). */
  noise(o: {
    dur: number; at?: number; type?: BiquadFilterType; f?: number; f2?: number; q?: number;
    gain?: number; attack?: number; hold?: number; curve?: "exp" | "lin"; pan?: number;
  }): void {
    const ctx = this.ctx!;
    const t0 = this.t + (o.at ?? 0);
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    src.loop = true;
    const filt = ctx.createBiquadFilter();
    filt.type = o.type ?? "bandpass";
    filt.frequency.setValueAtTime(Math.max(20, o.f ?? 1200), t0);
    if (o.f2 !== undefined) {
      if (o.curve === "lin") filt.frequency.linearRampToValueAtTime(o.f2, t0 + o.dur);
      else filt.frequency.exponentialRampToValueAtTime(Math.max(20, o.f2), t0 + o.dur);
    }
    filt.Q.value = o.q ?? 1;
    const g = ctx.createGain();
    const peak = o.gain ?? 0.2;
    const a = o.attack ?? 0.004;
    const hold = o.hold ?? 0;
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(peak, t0 + a);
    if (hold > 0) g.gain.setValueAtTime(peak, t0 + a + hold);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + o.dur);
    src.connect(filt).connect(g);
    this.connect(null, g, o.pan);
    src.start(t0); src.stop(t0 + o.dur + 0.03);
  }

  /** Low body "thump" for impacts/explosions — a fast pitch-drop sine. */
  thump(o: { f?: number; f2?: number; dur?: number; gain?: number; at?: number }): void {
    this.tone({ f: o.f ?? 150, f2: o.f2 ?? 42, type: "sine", dur: o.dur ?? 0.5, gain: o.gain ?? 0.5, at: o.at, attack: 0.004 });
  }

  /** A short noise burst with a sub thump — generic explosion building block. */
  boom(o: { at?: number; size?: number; color?: number } = {}): void {
    const s = o.size ?? 1;
    const c = o.color ?? 1; // >1 brighter
    this.thump({ f: 170 * (1 / s) + 40, f2: 36, dur: 0.45 * s + 0.2, gain: 0.55, at: o.at });
    this.noise({ at: o.at, dur: 0.5 * s + 0.15, type: "lowpass", f: 1800 * c, f2: 120, q: 0.7, gain: 0.4, attack: 0.002 });
    this.noise({ at: (o.at ?? 0) + 0.01, dur: 0.18 * s, type: "highpass", f: 2600, gain: 0.18 }); // crack transient
  }

  /** Connect a voice (osc or pre-built node chain via `g`) to the bus, opt. panned. */
  private connect(src: AudioNode | null, g: GainNode, pan?: number): void {
    let tail: AudioNode = g;
    if (src) src.connect(g);
    if (pan !== undefined) {
      const p = this.ctx!.createStereoPanner();
      p.pan.value = Math.max(-1, Math.min(1, pan));
      g.connect(p); tail = p;
    }
    tail.connect(this.bus!);
  }
}

// ===========================================================================
// SOUND DESIGN — one entry per cue. `a` is the AudioManager (primitive access),
// `info` carries adaptive params. Kept declarative so each sound reads as a recipe.
// ===========================================================================

type Synth = (a: AudioManager, info: CueInfo) => void;

const SYNTH: Record<string, Synth> = {
  // ---- core game cues ----------------------------------------------------
  // Tactile tick for lobby/HUD buttons (power buttons are excluded in main.ts).
  ui: (a) => {
    a.tone({ f: 430, f2: 560, type: "sine", dur: 0.045, gain: 0.06, attack: 0.001 });
    a.noise({ dur: 0.02, type: "highpass", f: 3800, gain: 0.035 });
  },
  select: (a) => { a.tone({ f: 540, f2: 660, type: "sine", dur: 0.09, gain: 0.18, attack: 0.004 }); },
  move:   (a) => {
    a.tone({ f: 300, f2: 430, type: "triangle", dur: 0.11, gain: 0.16 });
    a.noise({ dur: 0.06, type: "highpass", f: 3000, gain: 0.05 });
  },
  capture: (a) => { // a crunchy kill
    a.thump({ f: 200, f2: 60, dur: 0.22, gain: 0.4 });
    a.noise({ dur: 0.22, type: "lowpass", f: 2200, f2: 300, q: 0.8, gain: 0.3 });
  },
  orb: (a) => { // bright collected bell
    a.tone({ f: 880, type: "sine", dur: 0.28, gain: 0.16 });
    a.tone({ f: 1320, type: "sine", dur: 0.22, gain: 0.09 });
    a.tone({ f: 1760, f2: 2400, type: "sine", dur: 0.16, gain: 0.05, at: 0.02 });
  },
  orbSpawn: (a) => { // ascending shimmer arpeggio + sweep
    const notes = [523, 659, 784, 1047, 1319];
    notes.forEach((f, i) => a.tone({ f, type: "triangle", dur: 0.42, gain: 0.1, at: i * 0.07 }));
    a.tone({ f: 900, f2: 2400, type: "sine", dur: 0.6, gain: 0.06, at: 0.02 });
  },
  orb_blink: (a, info) => { // a single orb popping out of thin air — tiny sparkle "pip"
    const i = info.i ?? 0;
    const at = i * 0.05;                       // batch spawns arpeggiate
    const f = 1500 + (i % 4) * 160;
    a.tone({ f, f2: f * 1.9, type: "sine", dur: 0.16, gain: 0.06, at, curve: "exp" });
    a.tone({ f: f * 2, type: "triangle", dur: 0.09, gain: 0.03, at: at + 0.01 });
    a.noise({ dur: 0.07, type: "highpass", f: 4200, f2: 9000, gain: 0.025, at, curve: "lin" });
  },
  turn: (a) => { // soft "you're up" perfect-fifth chime
    a.tone({ f: 440, type: "sine", dur: 0.14, gain: 0.14 });
    a.tone({ f: 660, type: "sine", dur: 0.22, gain: 0.12, at: 0.08 });
  },
  // Countdown clock: one dry "tock" per second over the final 5s of YOUR turn. info.i =
  // seconds remaining (1..5); pitch + level rise as it runs out for mounting urgency.
  tick: (a, info) => {
    const left = info.i ?? 3;
    const urgency = Math.max(0, Math.min(1, (6 - left) / 5));
    const f = 640 + urgency * 520;
    a.tone({ f, f2: f * 0.55, type: "square", dur: 0.06, gain: 0.09 + urgency * 0.06, attack: 0.001 });
    a.noise({ dur: 0.025, type: "highpass", f: 5200, gain: 0.035 });
  },
  // The buzzer at 0:00 (turn about to time out / auto-skip).
  tick_final: (a) => {
    a.tone({ f: 320, f2: 150, type: "square", dur: 0.24, gain: 0.17 });
    a.tone({ f: 150, f2: 78, type: "sawtooth", dur: 0.24, gain: 0.1 });
    a.noise({ dur: 0.12, type: "lowpass", f: 1200, gain: 0.07 });
  },
  error: (a) => {
    a.tone({ f: 180, f2: 90, type: "square", dur: 0.18, gain: 0.16 });
    a.tone({ f: 174, f2: 92, type: "sawtooth", dur: 0.18, gain: 0.08, detune: 30 });
  },
  win: (a) => { [523, 659, 784, 1047].forEach((f, i) => a.tone({ f, type: "triangle", dur: 0.5, gain: 0.16, at: i * 0.12 })); },
  lose: (a) => { [392, 330, 262, 196].forEach((f, i) => a.tone({ f, type: "sawtooth", dur: 0.5, gain: 0.12, at: i * 0.14 })); },

  // ---- Boss Mode (Majin Buu) ---------------------------------------------
  // Eye-beam: a screaming descending laser zap with a bright sizzle tail.
  boss_laser: (a) => {
    a.tone({ f: 2200, f2: 320, type: "sawtooth", dur: 0.5, gain: 0.16, attack: 0.004 });
    a.tone({ f: 1100, f2: 160, type: "square", dur: 0.5, gain: 0.07, detune: 14 });
    a.noise({ dur: 0.45, type: "bandpass", f: 3200, f2: 600, q: 4, gain: 0.12, curve: "exp" });
  },
  // Heavy footstep / body slam when Buu warps the ground.
  boss_stomp: (a) => {
    a.thump({ f: 120, f2: 38, dur: 0.42, gain: 0.55 });
    a.noise({ dur: 0.3, type: "lowpass", f: 800, f2: 120, q: 0.8, gain: 0.2, attack: 0.002 });
  },
  // Tile obliterated / lava drop — a meaty explosion with a sub tail.
  boss_destroy: (a) => {
    a.boom({ size: 1.3, color: 0.7 });
    a.tone({ f: 92, f2: 40, type: "sawtooth", dur: 0.6, gain: 0.18, attack: 0.02 });
  },
  // Buu takes a hit — a squishy, rubbery impact (he's made of goo) that boings back.
  boss_hit: (a) => {
    a.thump({ f: 260, f2: 70, dur: 0.2, gain: 0.42 });
    a.tone({ f: 620, f2: 180, type: "sine", dur: 0.22, gain: 0.16 });
    a.tone({ f: 420, f2: 940, type: "sine", dur: 0.18, gain: 0.1, at: 0.05 });
    a.noise({ dur: 0.14, type: "bandpass", f: 1400, q: 2, gain: 0.1 });
  },
  // A goofy, taunting chuckle ("hu hu hu hu").
  boss_laugh: (a) => {
    const base = 300;
    for (let i = 0; i < 4; i++) {
      const f = base + (i % 2 === 0 ? 55 : -25) + i * 8;
      a.tone({ f, f2: f * 0.72, type: "sawtooth", dur: 0.12, gain: 0.12, at: i * 0.13 });
      a.tone({ f: f * 1.5, type: "triangle", dur: 0.08, gain: 0.05, at: i * 0.13 + 0.01 });
    }
  },
  // Buu locks onto a new chase target — a short descending bark: a low-noise growl
  // punch followed by a falling tonal snarl.
  boss_roar: (a) => {
    a.noise({ dur: 0.16, type: "bandpass", f: 900, f2: 260, q: 1.6, gain: 0.22, attack: 0.002 });
    a.tone({ f: 340, f2: 90, type: "sawtooth", dur: 0.45, gain: 0.2, attack: 0.01 });
    a.tone({ f: 170, f2: 55, type: "square", dur: 0.4, gain: 0.12, at: 0.05 });
  },
  // Death cinematic — a rising drone as Buu cracks apart in the run-up to the bang.
  boss_death_charge: (a) => {
    a.tone({ f: 90, f2: 260, type: "sawtooth", dur: 1.3, gain: 0.14, attack: 0.15 });
    a.tone({ f: 45, f2: 130, type: "sine", dur: 1.3, gain: 0.2, attack: 0.2 });
    a.noise({ dur: 1.2, type: "bandpass", f: 400, f2: 2400, q: 3, gain: 0.05, curve: "lin", attack: 0.2 });
  },
  // Death cinematic — the aftermath settling into quiet as the camera eases home.
  boss_death_settle: (a) => {
    a.tone({ f: 220, f2: 90, type: "sine", dur: 0.9, gain: 0.1, attack: 0.05 });
    a.noise({ dur: 0.8, type: "lowpass", f: 500, f2: 80, q: 0.6, gain: 0.08, attack: 0.05 });
  },

  // ---- Ki Blast Barrage (boss ultimate) ----------------------------------
  // Phase 1 — gathering: a deep bass rumble under a vacuum-suction sweep pitching up
  // as debris and energy tendrils get sucked into Buu's hand.
  boss_kiblast_charge: (a) => {
    a.tone({ f: 40, f2: 70, type: "sine", dur: 0.85, gain: 0.22, attack: 0.05 });
    a.noise({ dur: 0.85, type: "bandpass", f: 200, f2: 3400, q: 5, gain: 0.16, curve: "exp", attack: 0.05 });
    a.noise({ dur: 0.7, type: "lowpass", f: 300, f2: 90, q: 0.7, gain: 0.1, attack: 0.1 });
  },
  // Phase 2 — the orb snaps into being: a bright zap, then a rapidly rising, heavy
  // electrical hum as the boiling sphere spins up.
  boss_kiblast_orb: (a) => {
    a.tone({ f: 3200, f2: 2000, type: "square", dur: 0.08, gain: 0.14, attack: 0.001 });
    a.tone({ f: 140, f2: 900, type: "sawtooth", dur: 0.7, gain: 0.16, attack: 0.08 });
    a.tone({ f: 90, f2: 620, type: "square", dur: 0.7, gain: 0.1, attack: 0.08, detune: 12 });
    a.noise({ dur: 0.65, type: "highpass", f: 1800, f2: 5200, q: 2, gain: 0.05, curve: "lin", attack: 0.1 });
  },
  // Phase 3 — the fire: the hum peaks, the caller leaves 0.1s of true silence, then
  // this is the massive ear-shattering boom that launches all 3 blasts.
  boss_kiblast_fire: (a) => {
    a.boom({ size: 1.6, color: 1.1 });
    a.tone({ f: 70, f2: 30, type: "sawtooth", dur: 0.7, gain: 0.22, attack: 0.01 });
    a.noise({ dur: 0.5, type: "highpass", f: 4200, gain: 0.14 });
  },
  // Phase 4 — impact: a sharp crackling detonation per landed blast.
  boss_kiblast_impact: (a) => {
    a.thump({ f: 200, f2: 55, dur: 0.3, gain: 0.4 });
    a.tone({ f: 1400, f2: 300, type: "sawtooth", dur: 0.22, gain: 0.14, attack: 0.002 });
    a.noise({ dur: 0.28, type: "bandpass", f: 2600, f2: 500, q: 3, gain: 0.16 });
  },

  // ---- Goblins orb --------------------------------------------------------
  // Cast stinger — a mischievous little upward chirp as they scatter loose.
  goblins_cast: (a) => {
    a.tone({ f: 260, f2: 480, type: "sawtooth", dur: 0.22, gain: 0.16 });
    a.noise({ dur: 0.18, type: "highpass", f: 1800, gain: 0.08 });
  },
  // One goblin pops into being — a quick squeaky blip.
  goblin_spawn: (a) => {
    a.tone({ f: 500, f2: 720, type: "square", dur: 0.09, gain: 0.12 });
    a.noise({ dur: 0.06, type: "highpass", f: 3200, gain: 0.05 });
  },
  // A goblin dies (wall/edge/crashed a piece) — a small thud-splat.
  goblin_death: (a) => {
    a.thump({ f: 220, f2: 60, dur: 0.22, gain: 0.28 });
    a.noise({ dur: 0.16, type: "lowpass", f: 900, f2: 200, gain: 0.16 });
  },

  // ---- Lunge (catapult) ---------------------------------------------------
  catapult_creak: (a) => { a.noise({ dur: 0.3, type: "bandpass", f: 700, f2: 420, q: 3, gain: 0.14 }); },
  catapult_launch: (a) => {
    a.thump({ f: 180, f2: 50, dur: 0.3, gain: 0.32 });
    a.noise({ dur: 0.35, type: "highpass", f: 2000, gain: 0.12 });
  },
  catapult_impact: (a) => { a.boom({ size: 0.7, color: 0.8 }); },

  // ---- Killcam (elimination cutscene) ------------------------------------
  // killcam_hit: the slow-motion impact stinger that opens the cutscene — a sub-bass
  // boom, a low brass-ish swell ("braaam") and a metallic shimmer.
  killcam_hit: (a, info) => {
    const big = (info.intensity ?? 0.7) >= 1;
    a.boom({ size: 1.8, color: 0.85 });
    a.tone({ f: 68, f2: 40, type: "sine", dur: 1.2, gain: 0.3, attack: 0.04 });           // sub
    [110, 138.6, 164.8].forEach((f) => a.tone({ f, f2: f * 0.82, type: "sawtooth", dur: big ? 1.5 : 1.0, gain: 0.06, attack: 0.08 })); // minor-ish low cluster
    a.noise({ dur: 0.6, type: "lowpass", f: 1400, f2: 110, q: 0.7, gain: 0.18, attack: 0.003 });
    a.tone({ f: 1800, f2: 600, type: "sawtooth", dur: 0.5, gain: 0.05, at: 0.02 });        // metallic ring
  },
  // killcam_final: the match-ending blow — heavier, longer, with a descending choir-ish
  // low cluster under the boom.
  killcam_final: (a) => {
    a.boom({ size: 2.3, color: 1.05 });
    a.tone({ f: 55, f2: 33, type: "sine", dur: 1.8, gain: 0.34, attack: 0.06 });           // deep sub
    [98, 123, 147, 196].forEach((f, i) => a.tone({ f, f2: f * 0.78, type: "sawtooth", dur: 1.9, gain: 0.06, attack: 0.12, at: i * 0.04 }));
    a.noise({ dur: 1.0, type: "lowpass", f: 1100, f2: 80, q: 0.6, gain: 0.2, attack: 0.004 });
    a.tone({ f: 2200, f2: 500, type: "sawtooth", dur: 0.7, gain: 0.05, at: 0.03 });
  },
  // killcam_whoosh: a short filtered sweep on each hard camera cut.
  killcam_whoosh: (a, info) => {
    const up = (info.i ?? 0) % 2 === 0;
    a.noise({ dur: 0.3, type: "bandpass", f: up ? 300 : 2800, f2: up ? 3000 : 320, q: 1.2, gain: 0.12, curve: "lin", attack: 0.02 });
    a.tone({ f: up ? 500 : 900, f2: up ? 900 : 300, type: "sine", dur: 0.22, gain: 0.05 });
  },

  // ---- Nuke: obsidian seal → incoming whistle → world-ending blast --------
  // nuke_box: heavy stone/metal panels grinding up and slamming shut.
  nuke_box: (a) => {
    a.thump({ f: 120, f2: 44, dur: 0.5, gain: 0.34 });
    a.noise({ dur: 0.55, type: "lowpass", f: 700, f2: 130, q: 0.8, gain: 0.16, attack: 0.04 });
    a.tone({ f: 70, f2: 50, type: "sawtooth", dur: 0.7, gain: 0.08, attack: 0.1 }); // ominous drone
  },
  // nuke_incoming: a descending air-raid whistle as the warhead falls.
  nuke_incoming: (a) => {
    a.tone({ f: 1700, f2: 240, type: "sine", dur: 1.15, gain: 0.1, attack: 0.06, curve: "lin" });
    a.noise({ dur: 1.15, type: "bandpass", f: 1800, f2: 300, q: 5, gain: 0.05, curve: "lin", attack: 0.1 });
  },
  // nuke_blast: the showpiece detonation — a massive boom + long rolling rumble.
  nuke_blast: (a) => {
    a.boom({ size: 2.8, color: 1.1 });
    a.tone({ f: 48, f2: 28, type: "sine", dur: 2.4, gain: 0.36, attack: 0.05 });            // deep sub
    [82, 110, 146].forEach((f) => a.tone({ f, f2: f * 0.7, type: "sawtooth", dur: 2.2, gain: 0.06, attack: 0.12 }));
    a.noise({ dur: 1.6, type: "lowpass", f: 1600, f2: 70, q: 0.6, gain: 0.24, attack: 0.004 }); // shock front
    a.noise({ at: 0.5, dur: 1.8, type: "lowpass", f: 500, f2: 60, q: 0.5, gain: 0.16, attack: 0.3 }); // rolling rumble
  },

  // ---- generic power cast (fallback) -------------------------------------
  power:     (a) => { a.tone({ f: 240, f2: 520, type: "square", dur: 0.22, gain: 0.14 }); },
  powerCast: (a) => { // tasteful default "activate" — quick energise chirp
    a.tone({ f: 320, f2: 720, type: "triangle", dur: 0.16, gain: 0.13 });
    a.noise({ dur: 0.14, type: "highpass", f: 2000, f2: 5000, gain: 0.05, curve: "lin" });
  },

  // ---- Kamikaze: charge → seek (per arc, rising) → explode ----------------
  kamikaze_charge: (a) => {
    a.tone({ f: 90, f2: 240, type: "sawtooth", dur: 0.9, gain: 0.12, attack: 0.2 });
    a.noise({ dur: 0.9, type: "bandpass", f: 400, f2: 1400, q: 6, gain: 0.06, curve: "lin" });
  },
  kamikaze_connect: (a, info) => { // each plasma arc locking on — pitch climbs with index
    const i = info.i ?? 0, n = Math.max(1, info.n ?? 1);
    const f = 620 + i * 130;
    a.tone({ f, f2: f * 1.5, type: "square", dur: 0.13, gain: 0.12, attack: 0.002 });
    a.tone({ f: f * 2, type: "sine", dur: 0.08, gain: 0.06 });
    a.noise({ dur: 0.07, type: "highpass", f: 4000, gain: 0.04, pan: (i / n) * 1.4 - 0.7 });
  },
  kamikaze_explode: (a) => {
    a.boom({ size: 1.5, color: 1.2 });
    a.tone({ f: 1200, f2: 200, type: "sawtooth", dur: 0.5, gain: 0.12 }); // metallic shrapnel ring
    a.noise({ at: 0.04, dur: 0.7, type: "lowpass", f: 900, f2: 80, q: 0.6, gain: 0.22 });
  },

  // ---- Cluster Bomb: arming cast → drop whistle → boom (×3) ---------------
  bomb_drop: (a, info) => {
    const i = info.i ?? 0;
    a.tone({ f: 1700 - i * 120, f2: 260, type: "sine", dur: 0.95, gain: 0.07, attack: 0.05, pan: (i - 1) * 0.5 });
  },
  bomb_land: (a, info) => {
    const i = info.i ?? 0;
    a.boom({ size: 1.1 + i * 0.08, color: 1, at: 0 });
  },

  // ---- Acidic Blast: cast splorch → sizzle bath → gooey pop ---------------
  acid_sizzle: (a, info) => { // sustained boiling texture for the bubble phase
    const dur = Math.min(3.2, info.dur ?? 2.4);
    a.noise({ dur, type: "bandpass", f: 1600, f2: 3200, q: 3, gain: 0.1, attack: 0.4, hold: dur * 0.4, curve: "lin" });
    a.tone({ f: 70, f2: 130, type: "sawtooth", dur, gain: 0.05, attack: 0.5, hold: dur * 0.3 });
  },
  acid_pop: (a) => {
    a.tone({ f: 520, f2: 120, type: "sine", dur: 0.3, gain: 0.2 }); // squelch down
    a.noise({ dur: 0.35, type: "lowpass", f: 2600, f2: 500, q: 1.2, gain: 0.22 });
  },

  // ---- Lava ---------------------------------------------------------------
  lava_erupt: (a, info) => {
    const dur = Math.min(2.6, info.dur ?? 2.1);
    a.noise({ dur, type: "lowpass", f: 220, f2: 90, q: 1, gain: 0.22, attack: 0.25, hold: dur * 0.4 }); // magma rumble
    a.tone({ f: 46, type: "sine", dur, gain: 0.18, attack: 0.3, hold: dur * 0.4 });
    a.noise({ dur: dur * 0.8, type: "bandpass", f: 600, f2: 1500, q: 4, gain: 0.05, curve: "lin" }); // bubbling
  },
  lava_consume: (a) => { // a piece sinking into the magma — hot hiss
    a.noise({ dur: 0.6, type: "highpass", f: 1800, f2: 600, q: 0.7, gain: 0.14 });
    a.tone({ f: 300, f2: 70, type: "sine", dur: 0.5, gain: 0.12 });
  },
  lava_burn: (a) => { // walk-in death (turn start)
    a.noise({ dur: 0.7, type: "lowpass", f: 700, f2: 120, q: 0.8, gain: 0.18 });
    a.tone({ f: 260, f2: 60, type: "sine", dur: 0.55, gain: 0.14 });
  },

  // ---- Teleport: charge warble → out (up) → in (down) --------------------
  teleport_charge: (a) => { a.tone({ f: 300, f2: 760, type: "sine", dur: 0.34, gain: 0.1, attack: 0.05 }); },
  teleport_out: (a) => {
    a.tone({ f: 400, f2: 2400, type: "sine", dur: 0.2, gain: 0.16 });
    a.noise({ dur: 0.18, type: "bandpass", f: 1000, f2: 5000, q: 2, gain: 0.08, curve: "lin" });
  },
  teleport_in: (a) => {
    a.tone({ f: 2200, f2: 360, type: "sine", dur: 0.24, gain: 0.16 });
    a.tone({ f: 660, type: "triangle", dur: 0.18, gain: 0.08, at: 0.14 }); // materialise blip
  },

  // ---- Sniper: deploy servo → lock beeps → crack → impact ----------------
  sniper_deploy: (a) => {
    a.tone({ f: 120, f2: 520, type: "sawtooth", dur: 0.5, gain: 0.08 }); // servo whir up
    a.noise({ dur: 0.5, type: "bandpass", f: 800, f2: 2000, q: 8, gain: 0.05, curve: "lin" });
  },
  sniper_lock: (a) => { [0, 0.13].forEach((dt) => a.tone({ f: 1500, type: "square", dur: 0.06, gain: 0.1, at: dt })); },
  sniper_fire: (a) => { // sharp crack
    a.noise({ dur: 0.09, type: "highpass", f: 3000, gain: 0.45, attack: 0.001 });
    a.tone({ f: 320, f2: 80, type: "square", dur: 0.12, gain: 0.22 });
  },
  sniper_hit: (a) => {
    a.thump({ f: 240, f2: 70, dur: 0.22, gain: 0.34 });
    a.tone({ f: 1800, f2: 600, type: "sine", dur: 0.18, gain: 0.06 }); // ricochet ping
  },

  // ---- Tectonic Shift: long seismic rumble + final crash oomph ----------------
  tectonic_rumble: (a) => {
    a.noise({ dur: 1.4, type: "lowpass", f: 120, f2: 60, q: 1, gain: 0.26, attack: 0.3, hold: 0.5 });
    a.tone({ f: 40, f2: 28, type: "sine", dur: 1.4, gain: 0.2, attack: 0.3, hold: 0.5 });
    a.noise({ at: 0.5, dur: 0.2, type: "bandpass", f: 500, q: 3, gain: 0.08 }); // a rock crack mid-quake
    a.thump({ f: 115, f2: 38, dur: 0.6, gain: 0.38, at: 1.25 }); // pieces landing after the shake
    a.noise({ at: 1.2, dur: 0.45, type: "lowpass", f: 360, f2: 55, q: 0.8, gain: 0.16 }); // debris settling
  },

  // ---- Multiply: mitosis split → land plop --------------------------------
  multiply_split: (a) => {
    a.tone({ f: 700, f2: 1200, type: "sine", dur: 0.16, gain: 0.12 });
    a.tone({ f: 600, f2: 360, type: "sine", dur: 0.2, gain: 0.1, at: 0.1 });
  },
  multiply_land: (a) => { a.tone({ f: 420, f2: 240, type: "triangle", dur: 0.14, gain: 0.12 }); },

  // ---- Refurb: cleansing sweep + shimmer chord ----------------------------
  refurb_clean: (a) => {
    a.noise({ dur: 0.6, type: "highpass", f: 400, f2: 6000, q: 0.7, gain: 0.12, curve: "lin" });
    [523, 784, 1047].forEach((f, i) => a.tone({ f, type: "sine", dur: 0.5, gain: 0.07, at: 0.05 + i * 0.04 }));
  },

  // ---- Beneficiary: ominous Spirit Bomb — energy pulled from the atmosphere ----
  beneficiary_gather: (a) => {
    // Deep, oppressive sub-bass thrum — raw energy slowly condensing
    a.tone({ f: 32, type: "sine", dur: 2.5, gain: 0.3, attack: 0.8, hold: 1.0 });          // sub-bass fundamental
    a.tone({ f: 48, f2: 36, type: "sine", dur: 2.5, gain: 0.14, attack: 0.9, hold: 0.8, detune: -14 }); // detuned lower layer
    a.noise({ dur: 2.5, type: "lowpass", f: 90, f2: 45, q: 2, gain: 0.2, attack: 0.6, hold: 1.0 });   // atmospheric low rumble
    a.tone({ f: 96, f2: 72, type: "sawtooth", dur: 2.0, gain: 0.07, attack: 0.7, hold: 0.5 });         // gritty harmonic presence
  },
  beneficiary_charge: (a) => {
    // Rising pressure — energy compressing toward a single crushing point
    a.tone({ f: 38, f2: 110, type: "sine", dur: 1.8, gain: 0.28, attack: 0.25, hold: 0.7 });
    a.noise({ dur: 1.6, type: "lowpass", f: 110, f2: 220, q: 1.5, gain: 0.2, attack: 0.15, hold: 0.9, curve: "lin" });
    a.tone({ f: 55, f2: 170, type: "square", dur: 0.9, gain: 0.1, attack: 0.35, hold: 0.3 }); // deep electrical pressure
  },
  beneficiary_crash: (a) => {
    // Spirit Bomb lands — massive, bone-rattling, no brightness
    a.boom({ size: 2.6, color: 0.25 });                                                          // huge dark explosion
    a.noise({ dur: 1.3, type: "lowpass", f: 150, f2: 35, q: 1, gain: 0.3, attack: 0.0, hold: 0.4 }); // deep shockwave
    a.tone({ f: 26, f2: 12, type: "sine", dur: 1.6, gain: 0.32, attack: 0.01, hold: 0.5 });     // bone-rattling sub-bass
    a.tone({ f: 75, f2: 28, type: "sawtooth", dur: 0.9, gain: 0.14 });                          // crushing mass
  },

  // ---- EMP Shock: power-outage electrical surge + hard cut -------------------
  emp_discharge: (a) => {
    // Sharp zap burst → mains-frequency buzz → power cuts dead
    a.noise({ dur: 0.05, type: "highpass", f: 7000, gain: 0.55, attack: 0.001 });           // initial crackle zap
    a.noise({ at: 0.03, dur: 0.32, type: "bandpass", f: 2200, f2: 380, q: 8, gain: 0.24 }); // arcing electrical hiss
    a.tone({ f: 120, type: "square", dur: 0.28, gain: 0.24, at: 0.04 });                    // 120 Hz mains hum
    a.tone({ f: 240, type: "square", dur: 0.26, gain: 0.15, at: 0.04 });                    // 2nd harmonic
    a.tone({ f: 360, type: "square", dur: 0.22, gain: 0.09, at: 0.04 });                    // 3rd harmonic
    a.thump({ f: 95, f2: 22, dur: 0.5, gain: 0.32, at: 0.3 });                              // power cut thud
  },
  emp_hit: (a, info) => {
    const i = info.i ?? 0, n = Math.max(1, info.n ?? 1);
    a.noise({ dur: 0.12, type: "highpass", f: 4000, gain: 0.1, pan: (i / n) * 1.6 - 0.8 });
    a.tone({ f: 900 + i * 60, f2: 1800, type: "square", dur: 0.07, gain: 0.06 });
  },

  // ---- Recruit: cash register cast → coin convert (per piece) -------------
  recruit_cast: (a) => {
    a.tone({ f: 988, type: "square", dur: 0.09, gain: 0.1 });
    a.tone({ f: 1319, type: "square", dur: 0.16, gain: 0.1, at: 0.07 }); // cha-ching
  },
  recruit_convert: (a, info) => {
    const i = info.i ?? 0;
    a.tone({ f: 784 + i * 40, type: "sine", dur: 0.12, gain: 0.1 });
    a.tone({ f: 1175 + i * 40, type: "sine", dur: 0.2, gain: 0.09, at: 0.06 });
  },

  // ---- Vortex: violent inward air suction ------------------------------------
  vortex_cast: (a) => {
    a.noise({ dur: 1.0, type: "highpass", f: 4000, f2: 160, q: 0.6, gain: 0.22, attack: 0.02, curve: "lin" }); // wind rushing inward — high to low
    a.noise({ dur: 0.8, type: "bandpass", f: 1100, f2: 80, q: 1.3, gain: 0.16, attack: 0.06, curve: "lin" }); // lower suction layer
    a.tone({ f: 300, f2: 50, type: "sawtooth", dur: 0.75, gain: 0.09 }); // turbulence pitch drop
    a.thump({ f: 95, f2: 28, dur: 0.4, gain: 0.26, at: 0.7 }); // vacuum collapse at the end
  },

  // ---- Shadow Step: dive into shadow → emerge ----------------------------
  shadow_dive: (a) => {
    a.tone({ f: 420, f2: 70, type: "sine", dur: 0.4, gain: 0.16 });
    a.noise({ dur: 0.4, type: "lowpass", f: 1400, f2: 200, q: 0.8, gain: 0.12 });
  },
  shadow_emerge: (a) => {
    a.tone({ f: 90, f2: 360, type: "sine", dur: 0.4, gain: 0.14 });
    a.noise({ dur: 0.4, type: "bandpass", f: 300, f2: 1600, q: 1.5, gain: 0.1, curve: "lin" });
  },

  // ---- Double Turn: bright "again!" double-blip --------------------------
  double_turn: (a) => { a.tone({ f: 784, type: "triangle", dur: 0.1, gain: 0.14 }); a.tone({ f: 1175, type: "triangle", dur: 0.16, gain: 0.13, at: 0.09 }); },

  // ---- Pilfer / Learn: vacuum drain → absorb confirm (was SILENT) ---------
  drain_start: (a, info) => {
    const dur = Math.min(2.2, info.dur ?? 1.7);
    a.tone({ f: 760, f2: 180, type: "sawtooth", dur, gain: 0.09, attack: 0.1, hold: dur * 0.4 });
    a.noise({ dur, type: "bandpass", f: 1800, f2: 400, q: 3, gain: 0.07, curve: "lin" });
  },
  drain_absorb: (a) => {
    a.tone({ f: 300, f2: 720, type: "sine", dur: 0.22, gain: 0.14 });
    a.tone({ f: 900, type: "sine", dur: 0.16, gain: 0.07, at: 0.05 });
  },

  // ---- Orbic Rehash: swirl gather → sparkle scatter (was SILENT) ----------
  orbic_gather: (a) => {
    a.tone({ f: 400, f2: 1100, type: "sine", dur: 0.9, gain: 0.09, attack: 0.1 });
    a.noise({ dur: 0.9, type: "bandpass", f: 1200, f2: 3000, q: 4, gain: 0.05, curve: "lin" });
  },
  orbic_scatter: (a) => { [1319, 1047, 880, 659, 523].forEach((f, i) => a.tone({ f, type: "triangle", dur: 0.3, gain: 0.08, at: i * 0.05 })); },

  // ---- Permanent power-up pickups (plate slam / booster / lens / antenna) -
  pickup_jumpproof: (a) => { // armored slam
    a.thump({ f: 200, f2: 80, dur: 0.3, gain: 0.3 });
    a.tone({ f: 300, f2: 520, type: "square", dur: 0.2, gain: 0.1, at: 0.05 });
  },
  pickup_climb: (a) => { // booster ignition whoosh
    a.noise({ dur: 0.4, type: "lowpass", f: 600, f2: 2400, q: 0.8, gain: 0.14, curve: "lin" });
    a.tone({ f: 160, f2: 420, type: "sawtooth", dur: 0.35, gain: 0.1 });
  },
  pickup_diagonal: (a) => { [660, 880, 1100, 1320].forEach((f, i) => a.tone({ f, type: "sine", dur: 0.12, gain: 0.09, at: i * 0.05 })); },
  pickup_grow: (a) => { a.tone({ f: 300, f2: 900, type: "triangle", dur: 0.45, gain: 0.13, attack: 0.02 }); },
  perfect_form: (a) => { // becoming a Perfect Piece — a rising power chord
    [262, 330, 392, 523].forEach((f, i) => a.tone({ f, type: "sawtooth", dur: 0.8, gain: 0.09, at: i * 0.06 }));
    a.tone({ f: 80, f2: 160, type: "sine", dur: 0.8, gain: 0.16, attack: 0.05 });
    a.noise({ dur: 0.7, type: "highpass", f: 1000, f2: 6000, gain: 0.07, curve: "lin" });
  },
};

// Per-power "cast" stinger fired the instant a power is activated (base id → SYNTH key).
// Cinematic powers get a light confirmation here; the detailed action lives in their phases.
const POWER_CAST: Record<string, string> = {
  // combat
  kamikaze: "kamikaze_charge",
  acidic_blast: "powerCast",
  cluster_bomb: "powerCast",
  goblins: "goblins_cast",
  sniper_sight: "sniper_deploy",
  lava: "powerCast",
  // mobility
  teleport: "teleport_charge",
  shadow_step: "powerCast",
  switcheroo: "teleport_charge",
  vortex: "vortex_cast",
  scramble: "powerCast",
  double_turn: "double_turn",
  diagonal_move: "pickup_diagonal",
  climb_tile: "pickup_climb",
  // terrain
  raise_lower_tile: "raise_lower",
  wall: "wall_cast",
  trench: "trench_cast",
  moat: "moat_cast",
  spire: "spire_cast",
  fault_line: "trench_cast",
  tectonic_shift: "tectonic_rumble",
  collapse_zone: "collapse_cast",
  // utility / network / synergy
  emp_shock: "emp_discharge",
  refurb: "refurb_clean",
  spyware: "spyware_cast",
  recruit: "recruit_cast",
  multiply: "multiply_split",
  orbic_rehash: "orbic_gather",
  grow_quadradius: "pickup_grow",
  jump_proof: "pickup_jumpproof",
  beneficiary: "beneficiary_gather",
  learn: "drain_start",
  pilfer: "drain_start",
};

// Casts for the no-cinematic terrain powers (their whole sound is the cast).
SYNTH["raise_lower"] = (a, info) => {
  const up = (info.delta ?? 1) >= 0;
  a.tone({ f: up ? 220 : 360, f2: up ? 440 : 160, type: "square", dur: 0.18, gain: 0.14 });
  a.noise({ dur: 0.12, type: "lowpass", f: 1200, gain: 0.08 });
};
SYNTH["wall_cast"] = (a) => { a.thump({ f: 240, f2: 120, dur: 0.35, gain: 0.3 }); a.noise({ dur: 0.3, type: "lowpass", f: 900, f2: 200, gain: 0.16 }); };
SYNTH["trench_cast"] = (a) => { a.tone({ f: 220, f2: 50, type: "sawtooth", dur: 0.4, gain: 0.18 }); a.noise({ dur: 0.4, type: "lowpass", f: 700, f2: 120, q: 0.8, gain: 0.16 }); };
SYNTH["moat_cast"] = (a) => { a.noise({ dur: 0.45, type: "lowpass", f: 500, f2: 160, q: 0.9, gain: 0.18 }); a.tone({ f: 140, f2: 70, type: "sine", dur: 0.35, gain: 0.14 }); };
SYNTH["spire_cast"] = (a) => { a.tone({ f: 200, f2: 1400, type: "sawtooth", dur: 0.3, gain: 0.12 }); a.noise({ dur: 0.18, type: "highpass", f: 2000, gain: 0.08 }); };
SYNTH["collapse_cast"] = (a) => { a.boom({ size: 0.8, color: 0.6 }); a.tone({ f: 300, f2: 60, type: "sawtooth", dur: 0.4, gain: 0.12 }); };
SYNTH["spyware_cast"] = (a) => { [1200, 1500, 1800].forEach((f, i) => a.tone({ f, type: "square", dur: 0.05, gain: 0.07, at: i * 0.06 })); };
