import { h, clear } from "./dom";
import type { JukeboxTrack } from "../jukebox/tracks";

export interface JukeboxCallbacks {
  onPrev: () => void;
  onNext: () => void;
  onToggle: () => void;
}

/** Bottom-right in-game music widget:
 *  • a persistent ♪ dock — hover it to see what's playing (+ host transport controls);
 *  • a "Now Playing" card that slides up for a few seconds whenever the track changes. */
export class Jukebox {
  private root: HTMLElement;
  private fab: HTMLElement;
  private panel: HTMLElement;
  private controls: HTMLElement;
  private playBtn: HTMLButtonElement;
  private panelCover: HTMLElement;
  private panelTitle: HTMLElement;
  private panelIndex: HTMLElement;
  // The slide-up "Now Playing" card.
  private card: HTMLElement;
  private cardCover: HTMLElement;
  private cardTitle: HTMLElement;
  private cardTimer = 0;

  private isHost = false;
  private playing = false;

  constructor(parent: HTMLElement, cb: JukeboxCallbacks) {
    this.playBtn = h("button", {
      class: "jb-btn jb-play", title: "Play / pause",
      onclick: () => cb.onToggle(),
    }, ["▶"]) as HTMLButtonElement;
    const prevBtn = h("button", { class: "jb-btn", title: "Previous track", onclick: () => cb.onPrev() }, ["⏮"]);
    const nextBtn = h("button", { class: "jb-btn", title: "Next track", onclick: () => cb.onNext() }, ["⏭"]);
    this.controls = h("div", { class: "jb-controls" }, [prevBtn, this.playBtn, nextBtn]);

    this.panelCover = h("div", { class: "jb-cover" });
    this.panelTitle = h("div", { class: "jb-title" }, ["—"]);
    this.panelIndex = h("div", { class: "jb-index" }, [""]);
    this.panel = h("div", { class: "jukebox-panel" }, [
      this.panelCover,
      h("div", { class: "jb-meta" }, [
        h("div", { class: "jb-kicker" }, ["In-game music"]),
        this.panelTitle,
        this.panelIndex,
      ]),
      this.controls,
    ]);

    this.fab = h("button", { class: "jukebox-fab", title: "Music", "aria-label": "Music" }, ["♪"]);

    this.cardCover = h("div", { class: "jb-cover" });
    this.cardTitle = h("div", { class: "jb-title" }, ["—"]);
    this.card = h("div", { class: "jukebox-card" }, [
      this.cardCover,
      h("div", { class: "jb-meta" }, [
        h("div", { class: "jb-kicker" }, ["♪ Now playing"]),
        this.cardTitle,
      ]),
    ]);

    this.root = h("div", { class: "jukebox", style: "display:none" }, [this.card, this.panel, this.fab]);
    // Tapping the fab also toggles the panel open on touch (no hover there).
    this.fab.addEventListener("click", () => this.root.classList.toggle("open"));
    parent.append(this.root);

    this.applyHost();
  }

  show(): void { this.root.style.display = ""; }
  hide(): void {
    this.root.style.display = "none";
    this.root.classList.remove("open", "announce");
    window.clearTimeout(this.cardTimer);
  }

  setHost(isHost: boolean): void {
    if (this.isHost === isHost) return;
    this.isHost = isHost;
    this.applyHost();
  }

  private applyHost(): void {
    // Non-hosts can still SEE what's playing; only the host gets transport controls.
    this.controls.style.display = this.isHost ? "" : "none";
    this.root.classList.toggle("is-host", this.isHost);
  }

  /** Reflect the current track + play state in the dock (and the card contents). */
  update(track: JukeboxTrack | null, index: number, total: number, playing: boolean): void {
    this.playing = playing;
    this.playBtn.textContent = playing ? "⏸" : "▶";
    this.fab.classList.toggle("playing", playing);
    const title = track?.title ?? "—";
    this.panelTitle.textContent = title;
    this.panelIndex.textContent = total > 0 ? `Track ${index + 1} of ${total}` : "";
    this.setCover(this.panelCover, track);
  }

  /** Slide the "Now Playing" card up for a few seconds (called on track change). */
  announce(track: JukeboxTrack | null): void {
    if (!track) return;
    this.cardTitle.textContent = track.title;
    this.setCover(this.cardCover, track);
    this.root.classList.add("announce");
    window.clearTimeout(this.cardTimer);
    this.cardTimer = window.setTimeout(() => this.root.classList.remove("announce"), 5200);
  }

  private setCover(el: HTMLElement, track: JukeboxTrack | null): void {
    clear(el);
    if (track?.cover) {
      el.classList.remove("placeholder");
      el.style.backgroundImage = `url("${track.cover}")`;
    } else {
      el.style.backgroundImage = "";
      el.classList.add("placeholder");
      el.append(h("span", { class: "jb-note" }, ["♪"]));
    }
  }
}
