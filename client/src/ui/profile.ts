// Player profile — a right-docked, tabbed slide-in drawer (the persistent
// identity surface). Tabs: Overview (progression + lifetime stats + piece
// colour), Friends (add by code + live presence roster), Awards (achievements
// + equippable titles). A compact profile chip (top-right) opens it.
//
// Design notes (ui-ux-pro-max): drawer for secondary nav, slide-in from the
// right with a scrim, clear active-tab state, hierarchy by size not colour,
// tabular figures for data, colour-is-never-the-only-signal (online dots carry
// text, recent-form pips carry letters), SVG icons for chrome.

import {
  ACHIEVEMENTS, PROFILE_COLORS, ZERO_STATS,
  achievementById, getProgression, isColorUnlocked,
} from "@quadradius/shared";
import type { FriendInfo, ProfileStats, PublicProfile } from "@quadradius/shared";
import { avatar, clear, h } from "./dom";

export interface ProfileCallbacks {
  onRename: (name: string) => void;
  onColor: (hex: string) => void;
  onTitle: (id: string | null) => void;
  onAddFriend: (code: string) => void;
  onRemoveFriend: (id: string) => void;
  onListFriends: () => void;
}

type Tab = "overview" | "friends" | "awards";

const svg = (paths: string) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
const ICON = {
  user: svg('<circle cx="12" cy="8" r="4"/><path d="M4.5 20c0-4 3.5-6 7.5-6s7.5 2 7.5 6"/>'),
  users: svg('<circle cx="9" cy="8" r="3.2"/><path d="M3 19c0-3.3 3-5 6-5s6 1.7 6 5"/><path d="M16 5.2a3.2 3.2 0 0 1 0 6.1"/><path d="M21 19c0-2.6-1.6-4.2-3.8-4.8"/>'),
  award: svg('<circle cx="12" cy="9" r="5"/><path d="M8.5 13 7.5 21l4.5-2.3L16.5 21l-1-8"/>'),
  copy: svg('<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/>'),
  close: svg('<path d="M6 6l12 12M18 6L6 18"/>'),
  relic: svg('<path d="M12 3 4 9l8 12 8-12-8-6Z"/><path d="M4 9h16M9.2 9 12 21M14.8 9 12 21M8 6l4 3 4-3"/>'),
};

const RING_R = 30;
const RING_C = 2 * Math.PI * RING_R;

export class ProfileCard {
  readonly root: HTMLElement;            // the drawer
  private cb: ProfileCallbacks;
  private profile: PublicProfile | null = null;
  private friends: FriendInfo[] = [];
  private open_ = false;
  private tab: Tab = "overview";
  private built = false;

  // dynamic handles
  private avatarSlot!: HTMLElement;
  private nameInput!: HTMLInputElement;
  private titleRow!: HTMLElement;
  private xpFill!: HTMLElement;
  private xpLabel!: HTMLElement;
  private xpRank!: HTMLElement;
  private tabBtns: Record<Tab, HTMLElement> = {} as Record<Tab, HTMLElement>;
  private panels: Record<Tab, HTMLElement> = {} as Record<Tab, HTMLElement>;
  // overview
  private ringProg!: SVGCircleElement;
  private ringPct!: HTMLElement;
  private wlEl!: HTMLElement;
  private relicEl!: HTMLElement;
  private relicNum!: HTMLElement;
  private relicSub!: HTMLElement;
  private recentEl!: HTMLElement;
  private statGrid!: HTMLElement;
  private swatchGrid!: HTMLElement;
  // friends
  private friendInput!: HTMLInputElement;
  private codeEl!: HTMLElement;
  private friendList!: HTMLElement;
  // awards
  private achGrid!: HTMLElement;

  constructor(parent: HTMLElement, cb: ProfileCallbacks) {
    this.cb = cb;
    this.root = h("div", { class: "drawer-scrim", style: "display:none" });
    this.root.addEventListener("click", (e) => { if (e.target === this.root) this.close(); });
    document.addEventListener("keydown", (e) => { if (this.open_ && (e as KeyboardEvent).key === "Escape") this.close(); });
    parent.append(this.root);
  }

  get isOpen(): boolean { return this.open_; }

  setProfile(profile: PublicProfile | null): void {
    this.profile = profile;
    if (this.open_) this.patch();
  }

  setFriends(friends: FriendInfo[]): void {
    this.friends = friends;
    if (this.open_ && this.tab === "friends") this.renderFriends();
  }

  open(tab?: Tab): void {
    if (!this.built) this.build();
    this.open_ = true;
    this.root.style.display = "";
    requestAnimationFrame(() => this.root.classList.add("show"));
    if (tab) this.tab = tab;
    this.selectTab(this.tab);
    this.patch();
  }

  close(): void {
    this.open_ = false;
    this.root.classList.remove("show");
    setTimeout(() => { if (!this.open_) this.root.style.display = "none"; }, 240);
  }

  toggle(): void { this.open_ ? this.close() : this.open(); }

  // --- structure (built once) --------------------------------------------
  private build(): void {
    this.built = true;

    this.avatarSlot = h("div", { class: "pc-avatar" });
    this.nameInput = h("input", { class: "pc-name", maxlength: "16", placeholder: "Your name", "aria-label": "Profile name" }) as HTMLInputElement;
    this.nameInput.addEventListener("keydown", (e) => { if ((e as KeyboardEvent).key === "Enter") this.nameInput.blur(); });
    this.nameInput.addEventListener("blur", () => {
      const v = this.nameInput.value.trim();
      if (v && v !== this.profile?.name) this.cb.onRename(v);
    });
    this.titleRow = h("div", { class: "pc-titlerow" });
    const close = h("button", { class: "pc-close", title: "Close", "aria-label": "Close profile", html: ICON.close, onclick: () => this.close() });

    const head = h("div", { class: "pc-head" }, [
      this.avatarSlot,
      h("div", { class: "pc-id" }, [this.nameInput, this.titleRow]),
      close,
    ]);

    // Level / XP bar
    this.xpRank = h("span", { class: "pc-rank" });
    this.xpLabel = h("span", { class: "pc-xp-num" });
    this.xpFill = h("span", { class: "pc-xp-fill" });
    const xpbar = h("div", { class: "pc-xp" }, [
      h("div", { class: "pc-xp-top" }, [this.xpRank, this.xpLabel]),
      h("div", { class: "pc-xp-track" }, [this.xpFill]),
    ]);

    // Tabs
    const mkTab = (id: Tab, label: string, icon: string) => {
      const b = h("button", { class: "pc-tab", role: "tab", onclick: () => this.selectTab(id) }, [
        h("span", { class: "pc-tab-ico", html: icon }),
        h("span", {}, [label]),
      ]);
      this.tabBtns[id] = b;
      return b;
    };
    const tabbar = h("div", { class: "pc-tabs", role: "tablist" }, [
      mkTab("overview", "Overview", ICON.user),
      mkTab("friends", "Friends", ICON.users),
      mkTab("awards", "Awards", ICON.award),
    ]);

    this.panels.overview = this.buildOverview();
    this.panels.friends = this.buildFriends();
    this.panels.awards = this.buildAwards();
    const body = h("div", { class: "pc-body" }, [this.panels.overview, this.panels.friends, this.panels.awards]);

    const card = h("div", { class: "pc-drawer panel" }, [head, xpbar, tabbar, body]);
    this.root.append(card);
    this.buildSwatches();
  }

  private buildOverview(): HTMLElement {
    // Featured: win-rate ring + W/L
    const NS = "http://www.w3.org/2000/svg";
    const ringSvg = document.createElementNS(NS, "svg");
    ringSvg.setAttribute("viewBox", "0 0 80 80");
    ringSvg.setAttribute("class", "pc-ring");
    const track = document.createElementNS(NS, "circle");
    track.setAttribute("class", "pc-ring-track");
    track.setAttribute("cx", "40"); track.setAttribute("cy", "40"); track.setAttribute("r", String(RING_R));
    const prog = document.createElementNS(NS, "circle");
    prog.setAttribute("class", "pc-ring-prog");
    prog.setAttribute("cx", "40"); prog.setAttribute("cy", "40"); prog.setAttribute("r", String(RING_R));
    prog.setAttribute("stroke-dasharray", String(RING_C));
    prog.setAttribute("stroke-dashoffset", String(RING_C));
    ringSvg.append(track, prog);
    this.ringProg = prog;
    this.ringPct = h("div", { class: "pc-ring-pct" });
    this.wlEl = h("div", { class: "pc-wl" });

    const featured = h("div", { class: "pc-featured" }, [
      h("div", { class: "pc-ringwrap" }, [ringSvg, h("div", { class: "pc-ring-label" }, [this.ringPct, h("span", { class: "pc-ring-cap" }, ["win rate"])])]),
      h("div", { class: "pc-featured-side" }, [
        h("div", { class: "pc-section-title" }, ["Record"]),
        this.wlEl,
      ]),
    ]);

    // MVP Relic — charges with each win, shows the live win streak (hero element).
    this.relicNum = h("div", { class: "pc-relic-num" });
    this.relicSub = h("div", { class: "pc-relic-sub" });
    this.relicEl = h("div", { class: "pc-relic" }, [
      h("div", { class: "pc-relic-emblem", html: ICON.relic }),
      h("div", { class: "pc-relic-body" }, [
        h("div", { class: "pc-relic-title" }, ["MVP Relic"]),
        this.relicNum,
        this.relicSub,
      ]),
    ]);

    // Recent form strip.
    this.recentEl = h("div", { class: "pc-recent" });
    const recentCard = h("div", { class: "pc-streakcard" }, [
      h("div", { class: "pc-recent-wrap" }, [h("span", { class: "pc-recent-lbl" }, ["Recent form"]), this.recentEl]),
    ]);

    this.statGrid = h("div", { class: "pc-stats" });
    this.swatchGrid = h("div", { class: "pc-swatches" });

    return h("div", { class: "pc-panel" }, [
      this.relicEl,
      featured,
      recentCard,
      h("div", { class: "pc-section-title" }, ["Lifetime"]),
      this.statGrid,
      h("div", { class: "pc-section-title" }, ["Piece colour"]),
      this.swatchGrid,
    ]);
  }

  private buildFriends(): HTMLElement {
    this.friendInput = h("input", { class: "field", placeholder: "Friend code", maxlength: "16", "aria-label": "Friend code" }) as HTMLInputElement;
    const submit = () => {
      const v = this.friendInput.value.trim();
      if (v) { this.cb.onAddFriend(v); this.friendInput.value = ""; }
    };
    this.friendInput.addEventListener("keydown", (e) => { if ((e as KeyboardEvent).key === "Enter") submit(); });
    const addBtn = h("button", { class: "btn primary small", onclick: submit }, ["Add"]);

    this.codeEl = h("code", { class: "pc-code-val" });
    const copyBtn = h("button", { class: "pc-copy", title: "Copy your code", html: ICON.copy, onclick: () => this.copyCode(copyBtn) });
    const codeRow = h("div", { class: "pc-coderow" }, [
      h("span", { class: "pc-code-lbl" }, ["Your code"]),
      this.codeEl,
      copyBtn,
    ]);

    this.friendList = h("div", { class: "pc-friends" });

    return h("div", { class: "pc-panel" }, [
      codeRow,
      h("div", { class: "pc-addrow" }, [this.friendInput, addBtn]),
      h("p", { class: "pc-hint" }, ["Share your code so friends can add you. Friending is instant."]),
      this.friendList,
    ]);
  }

  private buildAwards(): HTMLElement {
    this.achGrid = h("div", { class: "pc-achs" });
    return h("div", { class: "pc-panel" }, [
      h("p", { class: "pc-hint" }, ["Earn achievements through play, then equip one as your title."]),
      this.achGrid,
    ]);
  }

  private buildSwatches(): void {
    clear(this.swatchGrid);
    for (const c of PROFILE_COLORS) {
      const sw = h("button", {
        class: "pc-swatch", style: `--sw:${c.hex}`, "data-hex": c.hex, title: c.name,
        onclick: () => this.pickColor(c.hex),
      }, [h("span", { class: "pc-lock" }, ["🔒"])]);
      this.swatchGrid.append(sw);
    }
  }

  // --- interaction --------------------------------------------------------
  private selectTab(tab: Tab): void {
    this.tab = tab;
    for (const id of ["overview", "friends", "awards"] as Tab[]) {
      this.tabBtns[id]?.classList.toggle("active", id === tab);
      if (this.panels[id]) this.panels[id].style.display = id === tab ? "" : "none";
    }
    if (tab === "friends") { this.cb.onListFriends(); this.renderFriends(); }
    if (tab === "awards") this.renderAwards();
  }

  private pickColor(hex: string): void {
    const stats = this.profile?.stats ?? ZERO_STATS;
    if (!isColorUnlocked(hex, stats)) return;
    if (this.profile?.color === hex) return;
    this.cb.onColor(hex);
  }

  private copyCode(btn: HTMLElement): void {
    const code = this.profile?.id ?? "";
    if (!code) return;
    void navigator.clipboard?.writeText(code).then(() => {
      btn.classList.add("done");
      setTimeout(() => btn.classList.remove("done"), 1200);
    });
  }

  // --- patch --------------------------------------------------------------
  private patch(): void {
    const p = this.profile;
    const stats = p?.stats ?? ZERO_STATS;
    const name = p?.name ?? "Player";
    const color = p?.color ?? "#ffb43c";

    clear(this.avatarSlot);
    this.avatarSlot.append(avatar(name, color, 54));
    if (document.activeElement !== this.nameInput) this.nameInput.value = name;

    // title + rank chips under the name
    clear(this.titleRow);
    const prog = getProgression(stats);
    if (p?.alphaTester) this.titleRow.append(h("span", { class: "alpha-badge", title: "Alpha Tester — thanks for playtesting before launch" }, ["α Alpha Tester"]));
    this.titleRow.append(h("span", { class: "pc-lvchip" }, [`Lv ${prog.level} · ${prog.rank}`]));
    const eq = achievementById(p?.title ?? null);
    if (eq) this.titleRow.append(h("span", { class: "pc-titlechip" }, [`${eq.icon} ${eq.name}`]));

    // xp bar
    this.xpRank.textContent = `Lv ${prog.level} · ${prog.rank}`;
    this.xpLabel.textContent = prog.span > 0 ? `${prog.intoLevel} / ${prog.span} XP` : "MAX";
    this.xpFill.style.width = `${Math.round(prog.progress * 100)}%`;

    this.patchOverview(stats);
    if (this.tab === "awards") this.renderAwards();
    if (this.tab === "friends") { this.codeEl.textContent = p?.id ?? "—"; this.renderFriends(); }
    else this.codeEl.textContent = p?.id ?? "—";
  }

  private patchOverview(s: ProfileStats): void {
    const rate = s.games > 0 ? s.wins / s.games : 0;
    this.ringProg.style.strokeDashoffset = String(RING_C * (1 - rate));
    this.ringPct.textContent = `${Math.round(rate * 100)}%`;
    clear(this.wlEl);
    this.wlEl.append(
      h("span", { class: "pc-wl-w" }, [String(s.wins), h("small", {}, ["W"])]),
      h("span", { class: "pc-wl-l" }, [String(s.losses), h("small", {}, ["L"])]),
    );

    // MVP Relic charges with the current win streak (loss streaks leave it dormant).
    const ws = Math.max(0, s.currentStreak);
    this.relicEl.classList.toggle("charged", ws > 0);
    clear(this.relicNum);
    this.relicNum.append(document.createTextNode(String(ws)), h("small", {}, ["win streak"]));
    this.relicSub.textContent = ws > 0
      ? `Best ×${s.bestStreak} · charges with every win`
      : `Best ×${s.bestStreak} · win a match to charge it`;
    clear(this.recentEl);
    const recent = s.recent.slice(-10);
    if (!recent) this.recentEl.append(h("span", { class: "pc-recent-empty" }, ["—"]));
    for (const ch of recent) {
      const cls = ch === "W" ? "win" : ch === "L" ? "loss" : "draw";
      this.recentEl.append(h("span", { class: `pc-pip ${cls}` }, [ch]));
    }

    const kd = s.piecesLost > 0 ? (s.piecesDestroyed / s.piecesLost) : s.piecesDestroyed;
    const rows: [string, string][] = [
      ["Games", String(s.games)],
      ["Destroyed", String(s.piecesDestroyed)],
      ["Lost", String(s.piecesLost)],
      ["K/D", kd.toFixed(2)],
      ["Orbs", String(s.orbs)],
      ["Powers", String(s.powers)],
      ["Playtime", fmtPlaytime(s.playtimeMs)],
    ];
    clear(this.statGrid);
    for (const [label, value] of rows) {
      this.statGrid.append(h("div", { class: "pc-stat" }, [
        h("span", { class: "pc-stat-val" }, [value]),
        h("span", { class: "pc-stat-lbl" }, [label]),
      ]));
    }

    for (const sw of this.swatchGrid.querySelectorAll<HTMLElement>(".pc-swatch")) {
      const hex = sw.dataset.hex ?? "";
      const def = PROFILE_COLORS.find((c) => c.hex === hex);
      const unlocked = isColorUnlocked(hex, s);
      sw.classList.toggle("locked", !unlocked);
      sw.classList.toggle("active", (this.profile?.color ?? null) === hex);
      sw.title = unlocked ? (def?.name ?? hex) : `${def?.name ?? hex} — ${def?.unlock ?? "locked"}`;
    }
  }

  private renderFriends(): void {
    clear(this.friendList);
    if (!this.friends.length) {
      this.friendList.append(h("div", { class: "pc-empty" }, [
        h("div", { class: "pc-empty-ico", html: ICON.users }),
        h("div", {}, ["No friends yet"]),
        h("small", {}, ["Add someone with their code above."]),
      ]));
      return;
    }
    const sorted = [...this.friends].sort((a, b) => Number(b.online) - Number(a.online) || a.name.localeCompare(b.name));
    for (const f of sorted) {
      const row = h("div", { class: "pc-friend" + (f.online ? " on" : "") }, [
        h("div", { class: "pc-friend-av" }, [avatar(f.name, f.color ?? "#888", 32)]),
        h("div", { class: "pc-friend-id" }, [
          h("span", { class: "pc-friend-name" }, [f.name, ...(f.alphaTester ? [h("span", { class: "alpha-badge mini", title: "Alpha Tester" }, ["α"])] : [])]),
          h("span", { class: "pc-friend-meta" }, [
            h("span", { class: "pc-dot" }),
            f.online ? "Online" : "Offline",
            h("span", { class: "pc-friend-stat" }, [`· ${f.wins}W / ${f.games}G`]),
          ]),
        ]),
        h("button", { class: "pc-unfriend", title: `Remove ${f.name}`, html: ICON.close, onclick: () => this.cb.onRemoveFriend(f.id) }),
      ]);
      this.friendList.append(row);
    }
  }

  private renderAwards(): void {
    const stats = this.profile?.stats ?? ZERO_STATS;
    const equipped = this.profile?.title ?? null;
    clear(this.achGrid);
    for (const a of ACHIEVEMENTS) {
      const got = a.req(stats);
      const isEq = got && equipped === a.id;
      const card = h("div", { class: "pc-ach" + (got ? " got" : "") + (isEq ? " equipped" : "") }, [
        h("span", { class: "pc-ach-icon" }, [got ? a.icon : "🔒"]),
        h("div", { class: "pc-ach-body" }, [
          h("span", { class: "pc-ach-name" }, [a.name]),
          h("span", { class: "pc-ach-desc" }, [a.desc]),
        ]),
      ]);
      if (got) {
        const btn = h("button", { class: "pc-equip" + (isEq ? " on" : ""), onclick: () => this.cb.onTitle(isEq ? null : a.id) },
          [isEq ? "Equipped" : "Equip"]);
        card.append(btn);
      }
      this.achGrid.append(card);
    }
  }

}

function fmtPlaytime(ms: number): string {
  const min = Math.floor(ms / 60000);
  if (min < 1) return "—";
  const h = Math.floor(min / 60);
  const m = min % 60;
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}
