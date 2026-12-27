import * as THREE from "three";

// Procedural canvas textures used by the renderer. These are pure factories with no
// dependency on View state — kept out of view.ts to keep that file focused on scene
// orchestration. See view.ts field initializers for where each is consumed.

// --- small shared helpers ----------------------------------------------------

/** Deterministic per-pixel hash noise (same recipe the old normal bake used). */
function rand(x: number, y: number): number {
  const n = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
  return n - Math.floor(n);
}

function smoothstep(t: number): number {
  const k = Math.max(0, Math.min(1, t));
  return k * k * (3 - 2 * k);
}

/** Convert a height field into a tangent-space normal map texture. */
function heightToNormalTexture(H: Float32Array, s: number, strength: number): THREE.Texture {
  const c = document.createElement("canvas");
  c.width = c.height = s;
  const ctx = c.getContext("2d")!;
  const out = ctx.createImageData(s, s);
  const at = (x: number, y: number) =>
    H[Math.max(0, Math.min(s - 1, y)) * s + Math.max(0, Math.min(s - 1, x))];
  for (let y = 0; y < s; y++) {
    for (let x = 0; x < s; x++) {
      const dx = (at(x + 1, y) - at(x - 1, y)) * strength;
      const dy = (at(x, y + 1) - at(x, y - 1)) * strength;
      const len = Math.hypot(dx, dy, 1);
      const i = (y * s + x) * 4;
      out.data[i] = ((-dx / len) * 0.5 + 0.5) * 255;
      out.data[i + 1] = ((-dy / len) * 0.5 + 0.5) * 255;
      out.data[i + 2] = (1 / len) * 0.5 * 255 + 127.5;
      out.data[i + 3] = 255;
    }
  }
  ctx.putImageData(out, 0, 0);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.NoColorSpace; // normal data is linear, not colour
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.anisotropy = 8;
  return tex;
}

/** Write a grayscale Float32 field (0..1) into a linear-space texture (roughness maps). */
function grayscaleTexture(V: Float32Array, s: number): THREE.Texture {
  const c = document.createElement("canvas");
  c.width = c.height = s;
  const ctx = c.getContext("2d")!;
  const out = ctx.createImageData(s, s);
  for (let i = 0; i < s * s; i++) {
    const v = Math.max(0, Math.min(1, V[i])) * 255;
    out.data[i * 4] = v; out.data[i * 4 + 1] = v; out.data[i * 4 + 2] = v;
    out.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(out, 0, 0);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.NoColorSpace; // data map, not colour
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.anisotropy = 8;
  return tex;
}

/** Full PBR map set: albedo (near-white, tinted by material.color), normal, roughness. */
export interface PBRTextureSet {
  map: THREE.Texture;
  normalMap: THREE.Texture;
  roughnessMap: THREE.Texture;
}

// --- tile TOP faces ------------------------------------------------------------
// One coherent set baked from a single shared feature pass, so the same groove that
// dents the normal map also darkens the albedo and roughens the surface:
//   • chamfered bevel border  — the beveled edge that catches the rim/key light
//     (kept from the original normal bake, now with a POLISHED, slightly brighter
//     chamfer face so tile edges pick up a physical light-catch highlight);
//   • hairline inset groove   — a machined square inscribed inside the face;
//   • blocky + fine grain     — the ceramic micro-surface;
//   • brushed streaks         — subtle directional roughness variation so the matte
//     interior sheens anisotropically instead of reading as uniform plastic.
// Albedo is near-white: each tile's material.color carries the actual tint, so all
// tiles share these three textures.
export function makeTileTopTextures(): PBRTextureSet {
  const s = 256;
  const border = s * 0.11;      // bevel width (matches the original bake)
  const inset = s * 0.165;      // inscribed groove distance from the edge
  const grooveW = s * 0.006;    // groove half-width

  const H = new Float32Array(s * s);      // height (drives the normal)
  const A = new Float32Array(s * s);      // albedo luminance
  const R = new Float32Array(s * s);      // roughness
  for (let y = 0; y < s; y++) {
    for (let x = 0; x < s; x++) {
      const d = Math.min(x, y, s - 1 - x, s - 1 - y);
      const b = smoothstep(d / border);                     // 0 edge → 1 interior
      const chamfer = 4 * b * (1 - b);                      // 1 on the sloped chamfer face
      const dRing = Math.abs(d - inset);
      const groove = Math.exp(-(dRing * dRing) / (2 * grooveW * grooveW));
      const blocky = rand(x >> 2, y >> 2) - 0.5;            // ±0.5 coarse grain
      const fine = rand(x, y) - 0.5;                        // ±0.5 per-pixel speckle
      // Brushed streaks: long horizontal bands, softly jittered so they don't tile.
      const streak = Math.sin(y * 0.55 + (rand(0, y >> 3) - 0.5) * 4 + Math.sin(x * 0.021) * 2.4) * 0.5;
      const mottle = rand(x >> 5, y >> 5) - 0.5;            // large-scale tonal drift

      const i = y * s + x;
      H[i] = b - groove * 0.4 + blocky * 0.05 + fine * 0.012;
      // Lighter worn chamfer + faintly darker groove + grain, over a near-white base.
      A[i] = 0.92 * (1 + chamfer * 0.07 - groove * 0.12 + blocky * 0.06 + fine * 0.045 + mottle * 0.05);
      // Polished chamfer (shiny edge highlight), rough groove, streaky matte interior.
      R[i] = 0.88 - chamfer * 0.34 + groove * 0.1 + streak * 0.1 + fine * 0.05;
    }
  }

  // Albedo canvas (sRGB).
  const c = document.createElement("canvas");
  c.width = c.height = s;
  const ctx = c.getContext("2d")!;
  const img = ctx.createImageData(s, s);
  for (let i = 0; i < s * s; i++) {
    const v = Math.max(0, Math.min(1, A[i])) * 255;
    img.data[i * 4] = v; img.data[i * 4 + 1] = v; img.data[i * 4 + 2] = v;
    img.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  const map = new THREE.CanvasTexture(c);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = map.wrapT = THREE.ClampToEdgeWrapping;
  map.anisotropy = 8;

  return { map, normalMap: heightToNormalTexture(H, s, 2.4), roughnessMap: grayscaleTexture(R, s) };
}

// --- tile SIDE faces -----------------------------------------------------------
// Vertical strata + fine grain. Kept deliberately even-toned (no vertical gradient,
// no edge darkening — baked side-AO seams were tried and rejected); the interest
// comes from brushed roughness striations that catch the rim lights. Features vary
// along X only, so a Y-scaled wall column stretches them invisibly.
export function makeTileSideTextures(): PBRTextureSet {
  const s = 128;
  const H = new Float32Array(s * s);
  const A = new Float32Array(s * s);
  const R = new Float32Array(s * s);
  for (let y = 0; y < s; y++) {
    for (let x = 0; x < s; x++) {
      const strata = rand(x >> 3, 0) - 0.5;                 // wide vertical panels
      const stria = Math.sin(x * 1.9 + strata * 5) * 0.5;   // fine vertical brushing
      const fine = rand(x, y) - 0.5;
      const i = y * s + x;
      H[i] = strata * 0.35 + stria * 0.06;
      A[i] = 0.92 * (1 + strata * 0.07 + fine * 0.035);
      R[i] = 0.9 + strata * 0.08 + stria * 0.07 + fine * 0.04;
    }
  }
  const c = document.createElement("canvas");
  c.width = c.height = s;
  const ctx = c.getContext("2d")!;
  const img = ctx.createImageData(s, s);
  for (let i = 0; i < s * s; i++) {
    const v = Math.max(0, Math.min(1, A[i])) * 255;
    img.data[i * 4] = v; img.data[i * 4 + 1] = v; img.data[i * 4 + 2] = v;
    img.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  const map = new THREE.CanvasTexture(c);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = map.wrapT = THREE.ClampToEdgeWrapping;
  map.anisotropy = 8;

  return { map, normalMap: heightToNormalTexture(H, s, 1.3), roughnessMap: grayscaleTexture(R, s) };
}

// --- coin piece: radial machining rings ----------------------------------------
// A roughness map of concentric machining rings around the cap centre, so the coin's
// clearcoat metal reads as lathe-turned (radial brushed) instead of uniformly smooth.
// Cylinder cap UVs are polar around (0.5, 0.5), which this bake matches.
export function makeCoinBrushTexture(): THREE.Texture {
  const s = 128;
  const R = new Float32Array(s * s);
  for (let y = 0; y < s; y++) {
    for (let x = 0; x < s; x++) {
      const dx = x / s - 0.5, dy = y / s - 0.5;
      const r = Math.hypot(dx, dy) * 2;                     // 0 centre → 1 rim
      const ring = rand(Math.floor(r * 46), 0) - 0.5;       // per-ring machining variance
      const fine = rand(x, y) - 0.5;
      // Slightly smoother centre boss, ringed body; values multiply material.roughness.
      R[y * s + x] = 0.78 + ring * 0.34 + fine * 0.08 - Math.max(0, 0.25 - r) * 0.5;
    }
  }
  return grayscaleTexture(R, s);
}

// Soft round white glow sprite texture (used by orbs + carries-power halo).
export function makeGlowTexture(): THREE.Texture {
  const s = 128;
  const c = document.createElement("canvas");
  c.width = c.height = s;
  const ctx = c.getContext("2d")!;
  const g = ctx.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
  g.addColorStop(0, "rgba(255,255,255,1)");
  g.addColorStop(0.25, "rgba(255,255,255,0.85)");
  g.addColorStop(0.55, "rgba(255,255,255,0.25)");
  g.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, s, s);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

// "2×" badge texture for the Double Turn power-up indicator.
export function makeTwoxTexture(): THREE.Texture {
  const s = 64;
  const c = document.createElement("canvas");
  c.width = c.height = s;
  const ctx = c.getContext("2d")!;
  ctx.font = "bold 34px sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.shadowColor = "rgba(255,220,0,0.95)";
  ctx.shadowBlur = 7;
  ctx.fillStyle = "#ffffff";
  ctx.fillText("2×", s / 2, s / 2);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

// A small 5-pointed star (white, tinted per spy at runtime) for the Spyware cue.
export function makeStarTexture(): THREE.Texture {
  const s = 64;
  const c = document.createElement("canvas");
  c.width = c.height = s;
  const ctx = c.getContext("2d")!;
  ctx.translate(s / 2, s / 2);
  ctx.beginPath();
  const spikes = 5;
  const outer = s * 0.46;
  const inner = s * 0.2;
  for (let i = 0; i < spikes * 2; i++) {
    const r = i % 2 === 0 ? outer : inner;
    const a = (i / (spikes * 2)) * Math.PI * 2 - Math.PI / 2;
    const x = Math.cos(a) * r;
    const y = Math.sin(a) * r;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
  ctx.fillStyle = "#ffffff";
  ctx.fill();
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

// Procedural equirectangular space + clouds backdrop (kept dim so the glowing
// pieces stay the brightest things). Also used as the env map for chrome reflections.
export function makeSpaceCloudTexture(): THREE.Texture {
  const cw = 1024;
  const ch = 512;
  const canvas = document.createElement("canvas");
  canvas.width = cw;
  canvas.height = ch;
  const ctx = canvas.getContext("2d")!;

  // Deep-space vertical gradient: near-black zenith → cool blue horizon.
  const grad = ctx.createLinearGradient(0, 0, 0, ch);
  grad.addColorStop(0, "#01020a");
  grad.addColorStop(0.4, "#070f24");
  grad.addColorStop(0.62, "#102544");
  grad.addColorStop(0.82, "#234360");
  grad.addColorStop(1, "#3a607f");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, cw, ch);

  // Coloured nebula clouds, screen-blended ("lighter") so they add glow without
  // washing out the dark base. Gives the glass refraction and chrome reflections
  // real colour variation to play with — violet, cyan-blue, a touch of magenta.
  ctx.globalCompositeOperation = "lighter";
  const nebula: { c: string; n: number }[] = [
    { c: "120,90,210", n: 11 }, // violet
    { c: "40,150,210", n: 11 }, // cyan-blue
    { c: "200,70,150", n: 6 },  // magenta
  ];
  for (const { c, n } of nebula) {
    for (let i = 0; i < n; i++) {
      const x = Math.random() * cw;
      const y = ch * 0.22 + Math.random() * ch * 0.72;
      const r = 70 + Math.random() * 200;
      const g = ctx.createRadialGradient(x, y, 0, x, y, r);
      g.addColorStop(0, `rgba(${c},${0.05 + Math.random() * 0.1})`);
      g.addColorStop(1, `rgba(${c},0)`);
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.globalCompositeOperation = "source-over";

  // Star field — most faint, a rare few bright hot stars the bloom will catch.
  for (let i = 0; i < 900; i++) {
    const x = Math.random() * cw;
    const y = Math.random() * ch * 0.72;
    const bright = Math.random();
    const r = bright > 0.97 ? 1.3 + Math.random() * 1.1 : Math.random() * 0.9;
    ctx.globalAlpha = 0.2 + bright * 0.7;
    ctx.fillStyle = bright > 0.93 ? "#dbeeff" : "#ffffff";
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;

  // Soft low-horizon haze for atmospheric depth.
  for (let i = 0; i < 40; i++) {
    const x = Math.random() * cw;
    const y = ch * 0.64 + Math.random() * ch * 0.36;
    const r = 50 + Math.random() * 150;
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, "rgba(170,200,235,0.22)");
    g.addColorStop(1, "rgba(170,200,235,0)");
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.mapping = THREE.EquirectangularReflectionMapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}
