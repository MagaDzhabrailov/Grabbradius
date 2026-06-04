// Lightweight WebAudio cue synth — no asset files required, so it works out of
// the box. Set file paths below to override any cue with your own audio files.

// ---------------------------------------------------------------------------
// MUSIC
// Place files in client/public/ and reference them from the root, e.g.
//   client/public/music/lobby.mp3  →  "/music/lobby.mp3"
// ---------------------------------------------------------------------------
export let LOBBY_MUSIC_FILE  = "/music/theme.mp3"; // lobby background loop
export let INGAME_MUSIC_FILE = "";                  // in-game background loop
export let PIECE_THEME_FILE  = "/music/perfect_theme.mp3"; // placeholder: plays while a Perfect Piece is selected

// ---------------------------------------------------------------------------
// SOUND EFFECTS
// Each key maps to a cue name. Set a path to override the built-in synth tone.
// Leave a key commented out (or set to "") to use the synth fallback.
// ---------------------------------------------------------------------------
export type Cue =
  | "select"    // piece selected
  | "move"      // piece moved
  | "capture"   // piece captured / killed
  | "orb"       // orb collected
  | "orbSpawn"  // orbs appear on the board
  | "power"     // generic power activation (fallback)
  | "turn"      // your turn starts
  | "error"     // illegal action / server error
  | "win"       // game won
  | "raiseTile" // Raise / Lower Tile (raise)
  | "lowerTile" // Raise / Lower Tile (lower)
  | "wall"      // Wall power
  | "trench";   // Trench power

export const SOUND_FILES: Partial<Record<Cue, string>> = {
  // select:    "/sfx/select.mp3",
  // move:      "/sfx/move.mp3",
  // capture:   "/sfx/capture.mp3",
  // orb:       "/sfx/orb.mp3",
  // orbSpawn:  "/sfx/orb_spawn.mp3",
  // power:     "/sfx/power.mp3",
  // turn:      "/sfx/turn.mp3",
  // error:     "/sfx/error.mp3",
  // win:       "/sfx/win.mp3",
  // raiseTile: "/sfx/raise.mp3",
  // lowerTile: "/sfx/lower.mp3",
  // wall:      "/sfx/wall.mp3",
  // trench:    "/sfx/trench.mp3",
};

// ---------------------------------------------------------------------------
// POWER-SPECIFIC SOUNDS
// Keys are power IDs (see shared/src/powers/types.ts).
// Both exact IDs ("lava_row") and base IDs ("lava") are supported —
// a base ID matches all orientations ("lava" → lava_row, lava_column, etc.).
// Falls back to the "power" cue if not set.
// ---------------------------------------------------------------------------
export const POWER_SOUNDS: Partial<Record<string, string>> = {
  // "teleport":        "/sfx/powers/teleport.mp3",
  // "lava":            "/sfx/powers/lava.mp3",        // matches lava_row + lava_column
  // "emp_shock":       "/sfx/powers/emp.mp3",
  // "acidic_blast":    "/sfx/powers/acid.mp3",
  // "kamikaze":        "/sfx/powers/kamikaze.mp3",
  // "climb_tile":      "/sfx/powers/climb.mp3",
  // "diagonal_move":   "/sfx/powers/diagonal.mp3",
  // "jump_proof":      "/sfx/powers/jump_proof.mp3",
  // "grow_quadradius": "/sfx/powers/grow.mp3",
  // "refurb":          "/sfx/powers/refurb.mp3",
  // "fault_line":      "/sfx/powers/fault_line.mp3",
  // "scramble":        "/sfx/powers/scramble.mp3",
  // "spire":           "/sfx/powers/spire.mp3",
  // "moat":            "/sfx/powers/moat.mp3",
  // "tectonic_shift":  "/sfx/powers/tectonic.mp3",
  // "collapse_zone":   "/sfx/powers/collapse.mp3",
  // "sniper_sight":    "/sfx/powers/sniper.mp3",
  // "cluster_bomb":    "/sfx/powers/bomb.mp3",
  // "shadow_step":     "/sfx/powers/shadow.mp3",
  // "switcheroo":      "/sfx/powers/switcheroo.mp3",
  // "vortex":          "/sfx/powers/vortex.mp3",
  // "multiply":        "/sfx/powers/multiply.mp3",
  // "spyware":         "/sfx/powers/spyware.mp3",
  // "recruit":         "/sfx/powers/recruit.mp3",
  // "learn":           "/sfx/powers/learn.mp3",
  // "pilfer":          "/sfx/powers/pilfer.mp3",
  // "beneficiary":     "/sfx/powers/beneficiary.mp3",
  // "double_turn":     "/sfx/powers/double_turn.mp3",
  // "orbic_rehash":    "/sfx/powers/rehash.mp3",
};

// ---------------------------------------------------------------------------

interface Tone {
  freq: number;
  type: OscillatorType;
  dur: number;
  to?: number;
}

const CUES: Record<Cue, Tone> = {
  select:    { freq: 520,  type: "sine",     dur: 0.07 },
  move:      { freq: 330,  type: "triangle", dur: 0.12, to: 440 },
  capture:   { freq: 180,  type: "sawtooth", dur: 0.2,  to: 70 },
  orb:       { freq: 660,  type: "sine",     dur: 0.18, to: 990 },
  orbSpawn:  { freq: 523,  type: "triangle", dur: 0.5  }, // handled separately
  power:     { freq: 240,  type: "square",   dur: 0.22, to: 520 },
  turn:      { freq: 420,  type: "sine",     dur: 0.1  },
  error:     { freq: 150,  type: "square",   dur: 0.16, to: 110 },
  win:       { freq: 523,  type: "triangle", dur: 0.5,  to: 1046 },
  raiseTile: { freq: 300,  type: "sine",     dur: 0.14, to: 520 },
  lowerTile: { freq: 400,  type: "sine",     dur: 0.14, to: 220 },
  wall:      { freq: 120,  type: "sawtooth", dur: 0.22, to: 80 },
  trench:    { freq: 200,  type: "sawtooth", dur: 0.2,  to: 60 },
};

export class AudioManager {
  private ctx: AudioContext | null = null;
  private files: Partial<Record<Cue, HTMLAudioElement>> = {};
  private lobbyAudio:  HTMLAudioElement | null = null;
  private ingameAudio: HTMLAudioElement | null = null;
  private themeAudio:  HTMLAudioElement | null = null;
  private themeFade:   ReturnType<typeof setInterval> | null = null;
  private readonly themeVolume = 0.4;
  muted = false;

  constructor() {
    for (const [cue, url] of Object.entries(SOUND_FILES) as [Cue, string][]) {
      if (url) this.setSoundFile(cue, url);
    }
  }

  // --- music ----------------------------------------------------------------

  startLobbyMusic(url?: string): void {
    if (this.lobbyAudio && !this.lobbyAudio.paused) return;
    this.stopLobbyMusic();
    const src = url ?? LOBBY_MUSIC_FILE;
    if (!src) return;
    const a = new Audio(src);
    a.loop = true;
    a.volume = 0.05;
    this.lobbyAudio = a;
    void a.play().catch(() => {});
  }

  stopLobbyMusic(): void {
    this.lobbyAudio?.pause();
    this.lobbyAudio = null;
  }

  startIngameMusic(): void {
    this.stopIngameMusic();
    if (!INGAME_MUSIC_FILE) return;
    const a = new Audio(INGAME_MUSIC_FILE);
    a.loop = true;
    a.volume = 0.3;
    this.ingameAudio = a;
    void a.play().catch(() => {});
  }

  stopIngameMusic(): void {
    this.ingameAudio?.pause();
    this.ingameAudio = null;
  }

  // --- piece theme (plays while a piece is selected) ------------------------

  /** Start the selected-piece theme, fading in from silence. No-op if already playing. */
  startPieceTheme(url?: string): void {
    if (this.muted) return;
    const src = url ?? PIECE_THEME_FILE;
    if (!src) return;
    if (this.themeAudio && !this.themeAudio.paused) return; // already going
    if (this.themeFade) { clearInterval(this.themeFade); this.themeFade = null; }

    const a = this.themeAudio ?? new Audio(src);
    a.loop = true;
    a.volume = 0;
    this.themeAudio = a;
    void a.play().catch(() => {}); // opponent's autoplay may be blocked until they interact

    // Fade in to target volume over ~0.7s.
    const target = this.themeVolume;
    this.themeFade = setInterval(() => {
      if (!this.themeAudio) { this.clearThemeFade(); return; }
      const v = Math.min(target, this.themeAudio.volume + target / 14);
      this.themeAudio.volume = v;
      if (v >= target) this.clearThemeFade();
    }, 50);
  }

  /** Fade the piece theme out over ~1.2s, then stop it. */
  fadePieceTheme(): void {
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

  // --- sfx ------------------------------------------------------------------

  /** Override any cue with your own audio file (also see SOUND_FILES). */
  setSoundFile(cue: Cue, url: string): void {
    const a = new Audio(url);
    a.preload = "auto";
    this.files[cue] = a;
  }

  /** Must be called from a user gesture (browsers block audio otherwise). */
  resume(): void {
    if (!this.ctx) this.ctx = new AudioContext();
    if (this.ctx.state === "suspended") void this.ctx.resume();
  }

  toggleMute(): boolean {
    this.muted = !this.muted;
    return this.muted;
  }

  play(cue: Cue): void {
    if (this.muted) return;
    const file = this.files[cue];
    if (file) {
      const node = file.cloneNode() as HTMLAudioElement;
      node.volume = 0.55;
      void node.play().catch(() => {});
      return;
    }
    if (!this.ctx) return;
    if (cue === "orbSpawn") { this.playOrbSpawn(); return; }
    this.playSynth(CUES[cue]);
  }

  /** Play a power sound by its ID, falling back to the generic "power" cue. */
  playPower(powerId: string): void {
    if (this.muted) return;
    // Check exact match first, then base ID (strip _row / _column / _radial).
    const base = powerId.replace(/_(row|column|radial)$/, "");
    const url = POWER_SOUNDS[powerId] ?? POWER_SOUNDS[base];
    if (url) {
      const a = new Audio(url);
      a.volume = 0.55;
      void a.play().catch(() => {});
      return;
    }
    // Specific synth tones for terrain powers.
    if (base === "wall")              { this.play("wall");      return; }
    if (base === "trench")            { this.play("trench");    return; }
    if (base === "raise_lower_tile")  { this.play("raiseTile"); return; }
    this.play("power");
  }

  // --- internals ------------------------------------------------------------

  private playSynth(t: Tone): void {
    const ctx = this.ctx!;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = t.type;
    osc.frequency.setValueAtTime(t.freq, now);
    if (t.to) osc.frequency.exponentialRampToValueAtTime(t.to, now + t.dur);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(0.18, now + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + t.dur);
    osc.connect(gain).connect(ctx.destination);
    osc.start(now);
    osc.stop(now + t.dur + 0.02);
  }

  private playOrbSpawn(): void {
    const ctx = this.ctx!;
    const now = ctx.currentTime;
    const notes = [523, 659, 784, 1047, 1319];
    notes.forEach((f, i) => {
      const t0 = now + i * 0.07;
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = "triangle";
      osc.frequency.setValueAtTime(f, t0);
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(0.16, t0 + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.4);
      osc.connect(g).connect(ctx.destination);
      osc.start(t0);
      osc.stop(t0 + 0.45);
    });
    const sweep = ctx.createOscillator();
    const sg = ctx.createGain();
    sweep.type = "sine";
    sweep.frequency.setValueAtTime(900, now);
    sweep.frequency.exponentialRampToValueAtTime(2400, now + 0.55);
    sg.gain.setValueAtTime(0.0001, now);
    sg.gain.exponentialRampToValueAtTime(0.09, now + 0.05);
    sg.gain.exponentialRampToValueAtTime(0.0001, now + 0.65);
    sweep.connect(sg).connect(ctx.destination);
    sweep.start(now);
    sweep.stop(now + 0.7);
  }
}
