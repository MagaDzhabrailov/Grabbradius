# Grabbradius — Piece Design & Team-Color Brainstorm

How to take the piece from "flat coin with a colored center" to something with real
presence, and how to make **team color read instantly** (especially from the top-down
camera). Grounded in the current renderer: `housingGeo` (a 0.44r × 0.10h metal puck),
a flat `glowMat` core disc (0.24r), two thin rotating torus rings (`ringIn`/`ringOut`),
a carry-`halo` sprite, `PIECE_GLOW = 0.85`. Power-ups already bolt on cues (dome cage,
boosters, antenna, eyes, stars, EMP sparks, perfect-cell face + lightning).

Legend: 🟢 cheap / 🟡 medium / 🔴 heavy · ⭐ = biggest jump per hour.

> **✅ SHIPPED — three switchable art directions.** The "recommended first pass" below
> is live, built as a `PieceStyle` system in `client/src/render/view.ts` with an
> admin-only switch (Ctrl+Alt+P cycles, or `__qr.setPieceStyle('coin'|'crystal'|'totem')`;
> persisted to `localStorage["qr.pieceStyle"]`, default `coin`):
> - **`coin`** → *Reactor Coin v2* (direction C): tiered anodized metal puck, 3D gimbal
>   rings, pulsing lens core, fresnel rim.
> - **`crystal`** → *Hover Crystal* (direction A): levitating faceted gem that IS the
>   team colour, bright core, heavy fresnel, spins + bobs.
> - **`totem`** → *Obsidian Totem* (direction B): carved dark monolith with a glowing
>   team-colour vein + capstone, grounded, neon dialled down.
>
> All three share the universal wins: a **ground under-glow pool** (top-down team ID,
> brighter on the owner's turn), a **team-colour fresnel rim**, an **idle hover bob**, a
> **heartbeat core**, and **orbiting carry motes**. Per-style knobs live in the `STYLES`
> config. The existing power-up cues, EMP/disabled state, and the Perfect-Piece transform
> all layer on top of every style unchanged.

---

## 0. The honest take — why the piece reads as "a chip"
- **Team color is a tiny dot.** The colored area is the small center disc; the big metal
  body is neutral, so from above you're hunting for a speck of color.
- **It sits flat on the tile** (`PIECE_LIFT = 0.02`) — looks *placed*, not *alive*.
- **No rim/fresnel**, so the silhouette doesn't pop off the dark board.
- **No ground under-glow**, which is the single best top-down "whose is this?" cue.
- **Thin rings** — nice motion, but they're a whisper, not a statement.
- **No evolution** — a fully-loaded piece looks almost like a fresh one (until Perfect).

The two highest-leverage fixes are **(a) bathe the tile under the piece in its team color**
and **(b) wrap the whole silhouette in a team-color fresnel rim.** Those two alone make
team ID instant and the piece pop. Everything else is style on top.

---

## 1. The shortlist (most "cooler" per hour)
1. ⭐🟢 **Ground under-glow pool.** Project a soft team-color disc of light onto the tile
   beneath each piece. This is THE top-down readability win — you see colored pools, not
   dots. (A faded additive plane / decal under the piece; brighter when it's their turn.)
2. ⭐🟢 **Team-color fresnel rim** on the whole body (shader injection) — a glowing edge in
   the team hue that traces the silhouette from every angle. Instantly "energized," and it
   carries the color across the *whole* piece, not just the center.
3. ⭐🟢 **Hover + bob.** Lift the piece ~0.1 off the tile with a gentle idle bob and a faint
   anti-grav shadow/under-glow. "Floating" reads as premium with almost no work.
4. ⭐🟢 **Anodize the body toward the team hue.** Tint the metal a few % toward the team
   color (team-tinted matcap or a color multiply) so the body itself carries identity.
5. ⭐🟢 **Make the rings matter.** Thicker, brighter, team-colored, counter-rotating — or
   promote them to real 3D **gimbals** orbiting a core. Motion + color in one.
6. ⭐🟡 **Pulsing energy core** instead of a flat disc — a radial gradient (hot center →
   team color → dark edge) that breathes like a heartbeat, with a hot specular pip.

Do 1–4 and the same coin already looks 3× better; 5–6 give it life.

---

## 2. Team-color expression — many ways (the core ask)
The problem is *color area* and *angle coverage*. Options, roughly strongest → subtlest:
- 🟢 **Under-glow pool on the tile** (see #1) — best top-down cue, period.
- 🟢 **Fresnel/rim emissive** in team color — wraps the silhouette, reads from any angle.
- 🟢 **Anodized body tint** — the metal itself leans team-hue (anodized aluminum look).
- 🟢 **Team-colored rings/gimbals** — the orbiting hardware glows team color.
- 🟡 **Vertical light pylon** — a faint team-color light column rising from the piece;
  a bright dot from above, a beam from the side. Keep it low so it doesn't clutter.
- 🟡 **Floating team crest** — a small rotating emblem/glyph in team color hovering above
  the piece. Doubles as colorblind-safe identity (each team a distinct shape).
- 🟢 **Two-tone inlay** — dark neutral body + ONE bold team-color "power conduit" stripe or
  vein that wraps the form (racing-stripe energy). High style, reads from the side.
- 🟡 **Iridescent thin-film** — the surface hue shifts toward team color at grazing angles.
- 🟢 **Gradient core** — replace the flat disc with a radial gradient + hot center pip, so
  even the "dot" is rich, not a sticker.
- 🟡 **Team-color motion trail** when moving + a colored wake.
- 🟡 **Turn spotlight** — on a player's turn, their pieces' under-glow + rim flare up
  brighter (you already broadcast the active piece; extend it to all of that player's
  pieces subtly). Makes "whose turn" *and* "whose pieces" obvious at once.

**Many-player worry (5–6 teams):** 6 saturated hues get muddy. Mitigate by pairing color
with a **secondary cue** — a per-team **shape/glyph** on the crest or face, a distinct
**rim pattern** (solid vs dashed vs double), or value separation (some teams brighter).
This is also your colorblind story (you already have a high-contrast toggle to build on).

## 3. Piece form / silhouette — packaged "looks"
Pick a direction (these map to the §10 art directions in VISUALS.md):
- 🟡 **"Reactor Coin v2"** *(evolve current; lowest risk → fits any direction).* Keep the
  puck but tier it (stacked turbine discs), bevel the rim, add the fresnel + under-glow +
  pulsing core + 3D gimbal rings. Same identity, way more presence.
- 🟡 **"Hover Crystal"** *(Neon Holo / Clean Sci-Fi).* A levitating faceted gem in the team
  color — refractive, glowing core, slow spin, under-glow. The whole piece IS the color, so
  team ID is trivial and it looks premium. Great with bloom.
- 🔴 **"Holo Sentinel"** *(Neon Holo War-Table — your current lean).* A metal plinth base
  with a **holographic emblem/figure projected above it** (scanlines, flicker, team-color
  hologram). Maximum sci-fi; the holo is the color and the personality.
- 🟡 **"Gyro Orb."** A plasma orb in team color suspended inside spinning metal gimbals —
  literally promote your two rings into real 3D rotating rings around a glowing core.
- 🔴 **"Living Totem / Relic"** *(Obsidian Temple).* A small carved monolith/shard with a
  glowing team-color **vein** running through it. Casts a great shadow, reads as elevation,
  feels ancient/weighty. Dial the neon down for this one.
- 🟡 **"Spinning Top / Kinetic"** — always gently spinning with team-color light trails;
  motion makes it feel alive and the trails paint the color into the air.
- 🔴 **Figurine / mech / champion** — an actual little character. Most personality, worst
  top-down readability, highest art cost. Save for cosmetics/skins later.

A nice through-line: let pieces have a touch of **vertical presence** (a low dome / stepped
profile / hover gap) so they cast real shadows and read as *objects*, not decals — this
also shows off the elevation/terrain you built.

## 4. Materials & shaders
- 🟢 **Fresnel emissive rim** via `onBeforeCompile` injection on the body material (team
  color) — the workhorse for "pops off the dark board + carries the hue."
- 🟢 **Clearcoat / anisotropy** on the metal (brushed-milled highlight) or a nicer/team-
  tinted **matcap** (you already use matcaps — cheapest way to tint the whole body).
- 🟡 **Animated energy core shader** — flowing plasma / hex grid / scanlines / a slow swirl
  in team color, instead of a static emissive disc. This is where "cool" lives.
- 🟡 **Thin-film iridescence** (three's `iridescence` on MeshPhysicalMaterial) for a premium
  oil-slick shimmer that shifts toward the team hue.
- 🟢 **Emissive bloom budget** — keep `PIECE_GLOW` low (you do) so the core *blooms as color*
  rather than clipping to white; let the rim + under-glow do the spreading.
- 🟡 **Dissolve/disintegration shader** for capture (also in VISUALS.md) — noise clip with a
  hot team-color edge, so a piece dies in its own color. Ties to the soul-wisp already in.

## 5. Motion & animation (a piece should never be fully still)
- 🟢 **Idle:** hover bob + slow ring/gimbal spin (you already spin rings) + a faint core
  heartbeat pulse.
- 🟢 **Carrying power:** orbiting **satellite motes** in team color, faster ring spin,
  brighter halo — so "this one's loaded" is obvious (right now it's a faint halo only).
- 🟡 **Selection:** lift higher + spin-up + brighter glow + a ground ripple ring. Make the
  selected piece unmistakably the star.
- 🟡 **Move:** bank/tilt into the travel direction, a short motion trail/afterimage, a
  little landing dust + squash. Arc the hop instead of a flat lerp.
- 🟡 **Spawn:** assemble from rings / materialize with a flash + scale-up.
- 🟡 **Capture:** dissolve or shatter in team color + a shockwave ring on the tile.
- 🟢 **Turn pulse:** all of the active player's pieces breathe their under-glow once at
  turn start — a living "it's their move" beat.

## 6. Power / role / evolution expression
You already do this well at the extremes (power-up cues + the Perfect-Cell transform). Make
the **whole progression** legible so a piece visibly *grows in power*:
- 🟢 **Charged state** — a piece holding consumables gets a hotter core + the orbiting motes,
  a clear step up from a plain piece (don't rely on the small halo alone).
- 🟡 **Tiered frame** — each permanent buff could add a ring/segment to the gimbal so a
  decked-out piece is visibly armored, building toward the Perfect transform as a climax.
- 🟢 **Disabled (EMP)** — you kill the glow + add sparks (good). Push it: the under-glow goes
  grey, the piece sags slightly, rim flickers — clearly "stunned," still clearly their color.
- 🟡 **Carries-vs-not for enemies** stays a single neutral "has something" cue (respect the
  bluff layer) — but make even *that* a cooler ambient shimmer than the flat halo.

## 7. Readability checklist (don't lose the game in the glam)
- **Top-down team ID** must survive at a glance → under-glow pool + rim are non-negotiable.
- **Selected / active** must out-read everything else → biggest lift + brightest glow.
- **Colorblind / 6-player** → pair hue with shape (crest/glyph) and value separation; extend
  the existing high-contrast mode to thicken rims + show team glyphs.
- **Don't over-bloom** — if every piece is a fireball, none of them are. Color > brightness.
- **Silhouette first** — the piece should be recognizable as a black shape; detail second.

## 8. How it maps to the art directions (VISUALS.md §10)
- **A) Neon Holo War-Table** → Holo Sentinel or Hover Crystal; heavy fresnel + under-glow +
  animated energy core; team color is *light*.
- **B) Obsidian Temple** → Living Totem/Relic with a glowing vein; team color is a *material*
  (glowing inlay in stone); dial neon down, lean on shadow + warmth.
- **C) Clean Sci-Fi Minimal** → Reactor Coin v2 with clearcoat + subtle fresnel + crisp
  under-glow; restraint, let motion + microinteractions carry it.

## 9. Tech notes
- **Fresnel/anodize without new materials:** `material.onBeforeCompile` to inject a fresnel
  term into the emissive, and a color multiply toward the team hue — keeps your matcap/PBR.
- **Under-glow:** a per-piece additive plane (or a soft decal/`DecalGeometry`) on the tile
  top, colored by team, opacity driven by carry/turn state. Cheap; reads great.
- **Gimbals:** reuse your `ringIn`/`ringOut` torus meshes, give them real 3D tilt + axis
  spin in `frame()`; you already animate their rotation.
- **Team-tinted matcap:** tint a single grayscale matcap per team at load (canvas multiply)
  — one texture, six tints, near-zero cost.
- **Keep it instanced/pooled** — you already pool piece views; new bits (under-glow, motes)
  should ride the existing `PieceView` so add/remove stays clean.

---

### Recommended first pass (keeps identity, huge glow-up)
1. **Ground under-glow pool** (team color, brighter on their turn).
2. **Team-color fresnel rim** on the body.
3. **Hover + idle bob** (lift off the tile).
4. **Anodize the body** toward the team hue (tinted matcap).
5. **Promote the rings** to brighter team-colored gimbals + a **pulsing gradient core**.
6. **Carrying-power motes** (orbiting satellites) so loaded pieces are obvious.

That's "Reactor Coin v2" — same DNA, reads instantly by team, and finally looks alive.
Then pick a form (Hover Crystal / Holo Sentinel / Totem) if you want to go bolder.
