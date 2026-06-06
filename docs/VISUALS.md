# Grabbradius — Visual Polish Plan (7/10 → 10/10)

Audit of the board + renderer with concrete upgrades, ranked by impact. Grounded in
the current `client/src/render/view.ts` (UnrealBloom 0.62/0.85/0.5, ACES tone mapping,
matcap tiles + coins, box tiles with a seam line, hemisphere + key + 2 rim lights,
emissive lava + obsidian rocks, 460 dust motes, soft PCF shadows).

Legend: 🟢 cheap / 🟡 medium / 🔴 heavy · ⭐ = biggest jump per hour.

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
1. ⭐🟡 **Contact AO (GTAO/SSAO).** Soft dark contact shadows where tiles meet and under
   piece bases. Single biggest "things feel solid and grounded" upgrade. `GTAOPass`.
2. ⭐🟡 **Animate every tile state change.** Walls *rise* with grind+dust, trenches *sink*,
   lava *erupts*, holes *crumble inward*. Never snap. (You already have the audio cues.)
3. ⭐🟡 **Capture = dissolve, not disappear.** Noise-based disintegration with a glowing
   edge, synced to the soul-wisp you already spawn. The payoff the game is missing.
4. ⭐🟢 **Bevel the tile edges + a faint emissive top-rim.** A 1–2 px chamfer catches the
   rim lights; a low-intensity edge line reads as a sci-fi war-table and feeds the bloom.
5. ⭐🟡 **Switch to selective bloom + merged post FX.** Move to pmndrs `postprocessing`:
   only true emitters bloom (cores, lava, orbs), plus vignette + tiny chromatic aberration
   + film grain in ONE pass. Instantly more "filmic," and faster than chaining passes.
6. ⭐🟢 **RectAreaLights on the metal pieces.** Soft rectangular highlights streak across
   the coins — metal finally looks like metal. Cheap, gorgeous.
7. ⭐🟡 **Ground the board.** A subtle reflective floor (or a dark pedestal) beneath the
   board doubles the perceived richness and stops it floating in a void.

---

## 2. Post-processing & rendering pipeline
- 🟡 **Migrate to pmndrs `postprocessing`** (separate npm pkg) instead of three's addon
  `EffectComposer`. Merges Bloom + Vignette + Chromatic Aberration + Noise + LUT + DoF
  into a single fragment pass (much cheaper), and gives proper **SelectiveBloom**.
- 🟢 **AgX tone mapping** instead of ACES (three r171 has `AgXToneMapping`). Holds neon
  saturation without the milky desaturated highlights ACES gives. A/B them.
- 🟡 **Color-grade LUT** (`LUT3DEffect`) for one consistent cinematic palette
  (teal-orange or cool sci-fi). This is the secret sauce behind "why do AAA games look
  graded and mine doesn't."
- 🟢 **Vignette** (subtle) — darkens the corners so the eye lands on the board center.
- 🟢 **Chromatic aberration** (tiny, edges only) + **film grain** (very low) — adds the
  filmic texture that kills the "clean render" sterility.
- 🟡 **Selective/threshold bloom tuning** — right now global bloom blooms bright *surfaces*
  too. Restrict it to emissive emitters so glow means "this is energized," not "this is lit."
- 🟡 **Depth of field (Bokeh)** — gentle; far board edge softly blurred, focus on center /
  selected piece. Cinematic depth. Easy to overdo — keep the focus range wide.
- 🟢 **SMAA** (in addition to or instead of the MSAA RT) for crisp edges on the thin grid
  lines and piece rings.
- 🔴 **SSR (screen-space reflections)** — pieces reflected on glossy tiles/obsidian. High
  end, expensive; gate behind the "High" quality tier.
- 🟢 **Anamorphic streaks / lens dirt** on the brightest emitters — horizontal flare on the
  neon cores reads very "cinematic sci-fi." Subtle.

## 3. Tiles — the board surface
- ⭐🟢 **Bevel/chamfer the top edge.** Replace the plain `BoxGeometry` with a slightly
  chamfered top (or fake it with a normal map). Hard edges are the #1 "cheap" tell.
- 🟡 **Real material detail on tile tops:** a subtle **normal map** (micro surface),
  **roughness variation** (so it's not uniformly matte under the key light), and a faint
  baked **AO/edge-darkening**. Even procedural noise in roughness sells it as a material.
- 🟢 **Faint emissive top-rim line** per tile (low intensity, cool tone) so the grid reads
  and the bloom gives it a whisper of glow — the "holo war-table" look, dialed way back
  from the old neon grid.
- 🟡 **Elevation gets a visual language, not just height+tint:** walls = brighter/energized
  top with a faint rim; trenches = darker recessed with a soft inner shadow; normal =
  neutral. Currently it's only a height + blue-tint lerp.
- 🟡 **The box SIDES** (you called these out): right now just darker clay. Options —
  vertical **panel-line greebles** (normal map), an **emissive seam** where side meets top,
  a **vertical AO gradient** (darker toward the base), or a slightly **metallic** side so it
  catches the cyan/violet rim lights. Pick one; even the AO gradient alone helps a lot.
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
- ⭐🟢 **RectAreaLights** for soft, broad specular streaks on the metallic pieces (needs
  `RectAreaLightUniformsLib.init()`). Makes the coins look milled, not plastic.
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
- 🟢 **Fresnel rim on pieces** (shader injection) in team color — a glowing edge that pops
  the piece off the dark board. Big readability + style win.
- 🟢 **Clearcoat / anisotropy** on the metal (brushed-metal highlight) or a nicer matcap.
- ⭐🟡 **Capture = dissolve/shatter** (noise dissolve with a hot glowing edge), synced to
  the soul-wisp + a **shockwave ring** on the tile. The money moment.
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
- ⭐🟡 **A floor.** A subtle **reflective plane** beneath the board (planar reflection, or
  just a dark glossy plane sampling the env map) — instantly doubles richness and grounds
  the board. Or a **pedestal/platform** the board sits on.
- 🟡 **A play-space frame** — a faint holographic grid or energy dome extending out from the
  board edges, so it's a *war-table in a room*, not geometry in a void.
- 🟢 **Tune the fog** so the board *emerges from darkness* at the edges (focal hierarchy).
- 🟢 **Background parallax** — keep the dust; add slow distant nebula layers / drifting
  motes at different depths for real parallax when the camera breathes.
- 🟢 **God rays / volumetric shafts** from the key light through the dust — premium ambience.

## 9. Camera
- 🟢 **Idle camera breathing** — a tiny, slow orbit/parallax so the board is never dead
  static. (Pairs with the `cameraBase` you already have for shake.)
- 🟡 **Slightly lower hero angle** for big moments to show the board's 3D depth (it's quite
  top-down now, which flattens the elevation you worked to build).
- 🟡 **DoF tied to the selected piece** — rack focus to whatever's selected.
- 🔴 **Killcam** (already in IDEAS) — keyframed camera + slow-mo on the final capture.

## 10. The real 7→10 lever: pick ONE art direction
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

## 11. Tech notes & safety net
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

### Suggested first sprint (max oomph, ~controlled scope)
1. Selective bloom + AgX + vignette/CA/grain via pmndrs `postprocessing`.
2. GTAO contact shadows.
3. Beveled tiles + faint emissive edge + side AO gradient.
4. Animate tile state transitions (rise/sink/erupt/collapse).
5. Capture dissolve + shockwave (ties into the soul-wisp already in).
6. RectAreaLights + fresnel rim on pieces.
7. A subtle reflective floor.

That bundle alone is the 7→9 jump; the art-direction commitment (§10) + killcam/DoF take
it to 10.
