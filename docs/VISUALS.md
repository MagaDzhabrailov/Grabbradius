# Grabbradius — Visual Polish Plan (7/10 → 10/10)

Audit of the board + renderer with concrete upgrades, ranked by impact. Grounded in
the current `client/src/render/view.ts` (UnrealBloom 0.62/0.85/0.5, ACES tone mapping,
matcap tiles + coins, box tiles with a seam line, hemisphere + key + 2 rim lights,
emissive lava + obsidian rocks, 460 dust motes, soft PCF shadows).

Legend: 🟢 cheap / 🟡 medium / 🔴 heavy · ⭐ = biggest jump per hour.

> **✅ SHIPPED — Sprint 1 (the 7→9 bundle).** Implemented in `client/src/render/view.ts`
> with three.js's own postprocessing addons (equivalent result to the pmndrs `postprocessing`
> route, no new dependency):
> - **AgX tone mapping** (replaces ACES) + exposure 1.15 — holds neon colour in the highlights.
> - **Selective-by-luminance bloom**: UnrealBloom threshold raised `0.5 → 0.95` (strength 0.5,
>   radius 0.7) so only true emitters bloom — fixes the "whole board glows" wash-out.
> - **Filmic grade pass**: subtle **vignette** + a whisper of **chromatic aberration** + low
>   **film grain**, merged after OutputPass.
> - **GTAO contact shadows** — wired in but **gated behind `gtaoEnabled` (off by default)**; it's
>   the heaviest pass and waits on the Sprint-2 quality-tier setting.
> - **Beveled tiles** via a procedural **normal map** (chamfered edge + micro-surface grain), a
>   faint **cool emissive top-rim seam**, and a baked **vertical AO gradient** on the box sides.
> - **Animated tile transitions**: walls rise / trenches sink / lava erupts / holes cave in via a
>   target-eased height lerp, each with a flavoured dust/ember/debris puff.
> - **Capture = dissolve + shockwave**: pieces shrink/spin/flash/fade instead of vanishing, plus
>   an expanding ground ring, synced to the existing soul-wisp burst.
> - **RectAreaLights** (warm + cool panels) streak the metal pieces; **fresnel rim** already shipped.
> - **Reflective "black-glass" floor** beneath the board (env-mapped) to ground it.
>
> Verified: `tsc` + `vite build` clean, shaders compile with zero runtime errors, and a framebuffer
> pixel-readback confirms the bloom no longer washes the board.
>
> **⚠️ PARTIALLY ROLLED BACK after user review.** The user kept only the **beveled tiles** and the
> **animations** (tile transitions + capture dissolve/shockwave) and the **bloom-threshold fix**, and
> reverted the rest of the look: **AgX → back to ACES**; **vignette + chromatic aberration + film
> grain removed** (the grain read as a "buzz/noise on the board"); **reflective floor removed** (it
> covered the skybox → looked like a "black background" — the skybox was always meant to stay);
> **RectAreaLights removed**; **tile-side AO gradient + cool emissive seam reverted** (they changed the
> wall shading for the worse). So the strikethroughs below marked "shipped" for those items reflect
> *what was built*, not what's currently live. PBR tile materials are a planned user follow-up.

---

## 0. The honest take — why it's a 7 right now
- **Flat tile tops + hard 90° edges.** No surface detail and no bevel = reads "CG/gamey."
- **State changes pop.** Walls/trenches/holes/lava swap instantly instead of animating in.
- **Captures just vanish.** No payoff on the most satisfying moment in the game.
- **Even, soft lighting.** Pretty, but lacks the contrast/drama that makes forms read.
- **Global bloom** catches *everything* bright, so it can wash out instead of accent.
- **The board floats** in space with no ground/reflection — it lacks staging.
- **No unifying art direction** — matte clay + neon + nebula is three vibes at once.

Fix those seven and you're most of the way to a 10. Details below.

---

## 1. The "oomph" shortlist (do these first)
1. ⭐🟡 ~~**Contact AO (GTAO/SSAO).** Soft dark contact shadows where tiles meet and under
   piece bases. Single biggest "things feel solid and grounded" upgrade. `GTAOPass`.~~
   **✅ shipped (gated off — heaviest pass; enable per quality tier in Sprint 2).**
2. ⭐🟡 ~~**Animate every tile state change.** Walls *rise* with grind+dust, trenches *sink*,
   lava *erupts*, holes *crumble inward*. Never snap.~~ **✅ shipped** (target-eased height
   lerp + per-kind dust/ember/debris puffs).
3. ⭐🟡 ~~**Capture = dissolve, not disappear.**~~ **✅ shipped** — shrink/spin/emissive-flash/fade
   + a ground **shockwave ring**, synced to the soul-wisp. (Stylized dissolve, not a noise-clip
   shader yet — see Sprint 2 for the true noise dissolve.)
4. ⭐🟢 ~~**Bevel the tile edges + a faint emissive top-rim.**~~ **✅ shipped** — bevel faked with a
   procedural normal map (no geometry surgery, survives the per-tile Y-scale) + cool emissive seam.
5. ⭐🟡 ~~**Switch to selective bloom + merged post FX.**~~ **✅ shipped** via three.js addons
   (AgX + threshold-selective bloom + vignette + CA + grain). pmndrs `postprocessing` (true
   per-object SelectiveBloom) is still an option if luminance-thresholding proves too blunt.
6. ⭐🟢 ~~**RectAreaLights on the metal pieces.**~~ **✅ shipped** (warm + cool panels). Note: only
   physically-lit materials catch them; matcap bodies don't — the streak reads on the floor + accents.
7. ⭐🟡 ~~**Ground the board.**~~ **✅ shipped** — env-mapped reflective black-glass floor.
   (A real planar `Reflector` is the High-tier upgrade — Sprint 2.)

---

## 2. Post-processing & rendering pipeline
- 🟡 **Migrate to pmndrs `postprocessing`** (separate npm pkg) instead of three's addon
  `EffectComposer`. Merges Bloom + Vignette + Chromatic Aberration + Noise + LUT + DoF
  into a single fragment pass (much cheaper), and gives proper **SelectiveBloom**.
- 🟢 ~~**AgX tone mapping** instead of ACES (three r171 has `AgXToneMapping`).~~ **✅ shipped.**
- 🟡 **Color-grade LUT** (`LUTPass` / `LUT3DEffect`) for one consistent cinematic palette
  (teal-orange or cool sci-fi). This is the secret sauce behind "why do AAA games look
  graded and mine doesn't." **← Sprint 2.**
- 🟢 ~~**Vignette** (subtle) — darkens the corners so the eye lands on the board center.~~ **✅ shipped.**
- 🟢 ~~**Chromatic aberration** (tiny, edges only) + **film grain** (very low).~~ **✅ shipped.**
- 🟡 ~~**Selective/threshold bloom tuning** — restrict bloom to emissive emitters.~~ **✅ shipped**
  (threshold raised to 0.95 so only emitters bloom; true per-object SelectiveBloom still available
  via pmndrs if needed).
- 🟡 **Depth of field (Bokeh)** — gentle; far board edge softly blurred, focus on center /
  selected piece. Cinematic depth. Easy to overdo — keep the focus range wide.
- 🟢 **SMAA** (in addition to or instead of the MSAA RT) for crisp edges on the thin grid
  lines and piece rings.
- 🔴 **SSR (screen-space reflections)** — pieces reflected on glossy tiles/obsidian. High
  end, expensive; gate behind the "High" quality tier.
- 🟢 **Anamorphic streaks / lens dirt** on the brightest emitters — horizontal flare on the
  neon cores reads very "cinematic sci-fi." Subtle.

## 3. Tiles — the board surface
- ⭐🟢 ~~**Bevel/chamfer the top edge.**~~ **✅ shipped** (faked with a procedural normal map —
  survives the per-tile Y-scale that real chamfered geometry would distort).
- 🟡 **Real material detail on tile tops:** ~~a subtle **normal map** (micro surface)~~ **✅**,
  **roughness variation** (so it's not uniformly matte under the key light) **← Sprint 2**, and
  ~~a faint baked **AO/edge-darkening**~~ **✅** (vertex-colour AO gradient).
- 🟢 ~~**Faint emissive top-rim line** per tile (low intensity, cool tone).~~ **✅ shipped.**
- 🟡 **Elevation gets a visual language, not just height+tint:** walls = brighter/energized
  top with a faint rim; trenches = darker recessed with a soft inner shadow; normal =
  neutral. Currently it's only a height + blue-tint lerp. **← Sprint 2** (partial: heights now
  *animate* in, but the per-state material language is still mostly tint).
- 🟡 **The box SIDES:** ~~a **vertical AO gradient** (darker toward the base)~~ **✅ shipped**;
  panel-line greebles / metallic sides that catch the rim lights are still open **← Sprint 2**.
- 🟢 **Very subtle top-face pattern** (hex / circuit / brushed) baked at low contrast so the
  board isn't a flat color field. Keep it whisper-quiet.
- 🟡 **Custom tile `ShaderMaterial`** (or `onBeforeCompile` injection) to combine all of the
  above — elevation gradient + animated seam + edge AO + noise — with full control.

## 4. Destroyed / animated tiles (lava, scorched, holes)
- ⭐🟡 **Lava:** animated flowing shader (scrolling/curl-noise molten surface, glowing
  cracks that pulse), **heat-haze distortion** above it (refraction plane or distortion FX),
  **rising ember particles**, a slow emissive "breathing," and **orange bounce light** onto
  adjacent tiles/pieces. Right now it's a static emissive orange — this alone is a big win.
- 🟡 **Scorched:** keep the obsidian rock, add **drifting ash/smoke wisps**, and make a
  freshly-scorched tile **glow then cool** over a couple seconds (embers fade). A spreading
  scorch **decal** when it's created.
- 🟡 **Holes:** make them read as a **void** — near-black with a faint inner abyss glow,
  a few particles **falling in**, crumbling edges. When created (acid), **collapse inward**
  with debris + a dust puff instead of an instant swap.
- ⭐🟡 **Animate the transitions themselves:** wall **rises** (stone grind + base dust),
  trench **sinks**, lava **erupts** up through the tile, hole **caves in**. This is the
  single most underused source of "oomph" you have — the events already fire, the tiles
  just need to *move* into their new state over ~0.3–0.6s.
- 🟢 **Wall shimmer** — a faint energized scanline on raised walls so they feel active.

## 5. Lighting
- ⭐🟢 ~~**RectAreaLights** for soft, broad specular streaks on the metallic pieces.~~ **✅ shipped**
  (warm + cool panels). Caveat: matcap bodies ignore them — to truly "mill" the coins, give the
  body a `MeshPhysicalMaterial` with clearcoat instead of a matcap **← Sprint 2**.
- 🟡 **More key/fill contrast** — warm key vs cool fill is good; push the ratio so forms
  have a lit side and a shadowed side. Even lighting = flat-looking.
- 🟡 **Gameplay-driven dynamic lights:** lava casts orange light, perfect-piece lightning
  flickers light, captures/explosions flash a brief point light. Drama from the sim. Use
  non-shadow point lights so it stays cheap.
- 🟢 **Slow light drift** — almost imperceptibly animate the rim lights so highlights crawl
  and the scene never looks frozen.
- 🟢 **Up-light / board glow** — a faint light from the board surface as if it emits, to
  separate pieces from the dark backdrop (rim/fresnel on pieces does the same — combine).
- 🟢 **Tune shadow softness/bias** — slightly tighter, darker contact end (AO covers the
  rest). A cheap **blob shadow** under each piece guarantees grounding even if shadows are
  off on low quality.

## 6. Pieces — materials & animation
- 🟢 ~~**Fresnel rim on pieces** in team color.~~ **✅ shipped** (`makeFresnelMaterial`).
- 🟢 **Clearcoat / anisotropy** on the metal (brushed-metal highlight) or a nicer matcap. **← Sprint 2.**
- ⭐🟡 ~~**Capture = dissolve/shatter** synced to the soul-wisp + a **shockwave ring** on the tile.~~
  **✅ shipped** (stylized dissolve + shockwave; upgrade to a true **noise-clip** dissolve with a
  hot edge in Sprint 2).
- 🟢 **Spawn animation** — scale-up + glow flash + ring pulse instead of popping in.
- 🟢 **Move juice** — a slight hop arc + squash/stretch + landing dust + a short motion
  trail/afterimage. Anticipation/overshoot easing instead of a linear lerp.
- 🟢 **Idle life** — gentle hover bob + the rings you already spin; charged pieces pulse.
- 🟡 **Selection upgrade** — a beam of light from above + a ground ripple + the piece lifts
  slightly, instead of just the ring.

## 7. Orbs (collectibles)
- 🟡 **3D refractive gem** instead of a flat glow sprite — rotating crystal, color-coded by
  rarity, with a **light beacon** shooting up so you spot them across the board.
- 🟢 **Orbiting sparkle particles** + a soft **ground glow decal** under each orb.
- 🟢 **Collection animation** — the orb streaks into the collecting piece with a trail +
  a small absorb flash (you have the `orbCollected` event; make it *visual*).

## 8. Staging / environment / grounding
- ⭐🟡 ~~**A floor.** A subtle **reflective plane** beneath the board (dark glossy plane sampling
  the env map).~~ **✅ shipped** (env-mapped black-glass plane). Upgrade to a real planar
  `Reflector` (true mirror) on the High tier **← Sprint 2**.
- 🟡 **A play-space frame** — a faint holographic grid or energy dome extending out from the
  board edges, so it's a *war-table in a room*, not geometry in a void.
- 🟢 **Tune the fog** so the board *emerges from darkness* at the edges (focal hierarchy).
- 🟢 **Background parallax** — keep the dust; add slow distant nebula layers / drifting
  motes at different depths for real parallax when the camera breathes.
- 🟢 **God rays / volumetric shafts** from the key light through the dust — premium ambience.

## 9. The real 7→10 lever: pick ONE art direction
The biggest jump isn't any single effect — it's **committing to one north star** and making
every choice serve it. Three coherent directions, pick one:

- **A) Neon Holographic War-Table.** Dark room, a glowing holo-grid board, emissive seams,
  strong bloom/anamorphic, team-color fresnel everywhere. Tron-meets-chess. *(Closest to
  today — lean all the way in: brighter emissive accents, reflective floor, kill the matte.)*
- **B) Ancient Arena / Obsidian Temple.** Warm torchlit stone, volumetric dust, dramatic
  shadows, lava as a real hazard, pieces as carved relics. Cozy, weighty, tactile. *(Plays
  to your matcap/clay + obsidian + lava strengths; dial DOWN the neon.)*
- **C) Clean Sci-Fi Minimal.** Bright, soft-shadowed, matte-with-clearcoat, restrained
  palette, motion + microinteractions do the talking. Apple-keynote calm. *(Easiest to keep
  looking expensive on weak hardware.)*

Whichever you pick: **limit the palette** (let team colors be the only saturated hues,
everything else neutral), and **build a focal hierarchy** (brightest = board center →
active piece; edges fall to darkness). That discipline is what separates a 7 from a 10.

## 10. Tech notes & safety net
- **Library:** `npm i postprocessing` (pmndrs) for SelectiveBloom + merged EffectPass
  (Vignette/CA/Noise/LUT/DoF/SSAO/SMAA/GodRays). Migrating from the addon `EffectComposer`
  is straightforward; it has its own MSAA/multisampling so you can drop the manual RT.
- **Quality tiers.** Add a Low/Med/High setting (wire into your Settings popover): High =
  SSAO + SSR + DoF + dynamic lights + shadows; Med = SSAO + shadows; Low = bloom + blob
  shadows only. Detect via a quick FPS probe or let the user pick. Protects weak phones.
- **Cheap alternatives** when an effect is too heavy: baked **vertex-color AO** instead of
  SSAO; **matcaps** instead of full PBR; **blob shadows** instead of shadow maps; a static
  **gradient backdrop** instead of god rays. You already use matcaps — that instinct is right.
- **Measure.** Keep an FPS counter while tuning; bloom + SSAO + DoF + SSR stack fast. Target
  60 on a mid laptop, 30+ on phones, and let the quality tier scale the rest.

---

### Suggested first sprint (max oomph, ~controlled scope) — ✅ DONE
1. ~~Selective bloom + AgX + vignette/CA/grain~~ ✅ (three.js addons, not pmndrs).
2. ~~GTAO contact shadows~~ ✅ (implemented, gated off behind `gtaoEnabled`).
3. ~~Beveled tiles + faint emissive edge + side AO gradient~~ ✅.
4. ~~Animate tile state transitions (rise/sink/erupt/collapse)~~ ✅.
5. ~~Capture dissolve + shockwave~~ ✅ (stylized dissolve; noise-clip dissolve deferred).
6. ~~RectAreaLights + fresnel rim on pieces~~ ✅.
7. ~~A subtle reflective floor~~ ✅.

That bundle was the 7→9 jump.

---

## 11. Sprint 2 — the 9→10 push

Now that the pipeline + grounding are in, Sprint 2 is about **committing to one look** and
making the two highest-traffic moments (lava, moving/capturing a piece) cinematic.

1. ⭐🟡 **Quality-tier setting (Low / Med / High)** wired into the HUD Settings popover, persisted
   to localStorage. Med/High flips on the already-built **GTAO** (`gtaoEnabled`); High adds DoF +
   planar-reflector floor + dynamic lights. Low = bloom + grade only. This unlocks GTAO safely on
   capable machines and protects weak ones. *(Do this first — it gates everything heavy below.)*
2. ⭐🟡 **Lava glow-up (§4).** Flowing curl-noise molten shader + pulsing cracks, **heat-haze**
   refraction above it, **rising embers**, and an **orange bounce PointLight** onto adjacent tiles/
   pieces. Biggest single "this tile is dangerous" win; lava is currently a static emissive orange.
3. ⭐🟡 **Pick ONE art direction (§9) and limit the palette.** Recommend **A) Neon Holo War-Table**
   (closest to today — lean in: brighter emissive seams, the planar-reflector floor, kill remaining
   matte) or **B) Obsidian Temple** (warm, dial neon down). Then make team colours the *only*
   saturated hues; everything else neutral. This is the real 7→10 lever.
4. ⭐🟡 **Color-grade LUT (`LUTPass`).** One cohesive cinematic palette to match the chosen direction
   — the "why does AAA look graded" secret sauce.
5. 🟡 **Move juice (§6).** Hop **arc** + squash/stretch + landing dust + a short motion trail, with
   anticipation/overshoot easing instead of the linear lerp. Selection: light beam from above +
   ground ripple + a slight lift.
6. 🟡 **Orbs (§7).** Promote the flat glow sprite to a rotating **refractive gem** with a vertical
   **light beacon** + ground-glow decal, and a **collection streak** into the collecting piece
   (the `orbCollected` event is already there).
7. 🟢 **Material upgrades** unlocked by the tiers: piece body → `MeshPhysicalMaterial` clearcoat so
   the RectAreaLights actually mill the metal; tile **roughness variation**; true **noise-clip**
   capture dissolve with a hot team-colour edge.

Stretch / High-tier only: god-rays through the dust (§8), DoF killcam on captures, SSR (§2).
