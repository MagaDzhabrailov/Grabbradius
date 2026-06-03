// Lightweight WebAudio cue synth — no asset files required, so it works out of
// the box. Every cue can also be overridden with your own audio file.

export type Cue = "select" | "move" | "capture" | "orb" | "orbSpawn" | "power" | "turn" | "error" | "win";

// ---------------------------------------------------------------------------
// Swap in your own sounds here: set a URL/path for any cue. Files placed in
// client/public/ are served at the site root (e.g. "/sfx/orb_spawn.mp3"); files
// imported from client/src/assets also work. Leave a cue undefined to use the
// built-in synth. You can also call audio.setSoundFile(cue, url) at runtime.
// ---------------------------------------------------------------------------
export const SOUND_FILES: Partial<Record<Cue, string>> = {
  // orbSpawn: "/sfx/orb_spawn.mp3",
  // capture: "/sfx/capture.wav",
};

interface Tone {
  freq: number;
  type: OscillatorType;
  dur: number;
  to?: number; // optional glide target frequency
}

const CUES: Record<Exclude<Cue, "orbSpawn">, Tone> = {
  select: { freq: 520, type: "sine", dur: 0.07 },
  move: { freq: 330, type: "triangle", dur: 0.12, to: 440 },
  capture: { freq: 180, type: "sawtooth", dur: 0.2, to: 70 },
  orb: { freq: 660, type: "sine", dur: 0.18, to: 990 },
  power: { freq: 240, type: "square", dur: 0.22, to: 520 },
  turn: { freq: 420, type: "sine", dur: 0.1 },
  error: { freq: 150, type: "square", dur: 0.16, to: 110 },
  win: { freq: 523, type: "triangle", dur: 0.5, to: 1046 },
};

export class AudioManager {
  private ctx: AudioContext | null = null;
  private files: Partial<Record<Cue, HTMLAudioElement>> = {};
  muted = false;

  constructor() {
    for (const cue of Object.keys(SOUND_FILES) as Cue[]) {
      const url = SOUND_FILES[cue];
      if (url) this.setSoundFile(cue, url);
    }
  }

  /** Override a cue with your own audio file (also see SOUND_FILES). */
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

    // Prefer a user-supplied file if one is registered for this cue.
    const file = this.files[cue];
    if (file) {
      const node = file.cloneNode() as HTMLAudioElement;
      node.volume = 0.55;
      void node.play().catch(() => {});
      return;
    }

    if (!this.ctx) return;
    if (cue === "orbSpawn") {
      this.playOrbSpawn();
      return;
    }

    const ctx = this.ctx;
    const t = CUES[cue];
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

  /** A dramatic ascending shimmer for when power orbs appear. */
  private playOrbSpawn(): void {
    const ctx = this.ctx!;
    const now = ctx.currentTime;
    const notes = [523, 659, 784, 1047, 1319]; // ascending arpeggio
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
    // bright rising sweep over the top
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
