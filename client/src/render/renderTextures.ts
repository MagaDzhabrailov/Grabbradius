import * as THREE from "three";

// Procedural canvas textures used by the renderer. These are pure factories with no
// dependency on View state — kept out of view.ts to keep that file focused on scene
// orchestration. See view.ts field initializers for where each is consumed.

// Procedural tile normal map: a chamfered border (so flat tile tops gain a beveled
// edge that catches the rim/key light) plus low-amplitude surface grain (so the
// material isn't uniformly smooth). Built as a height field → tangent-space normals.
export function makeTileNormalTexture(): THREE.Texture {
  const s = 256;
  const c = document.createElement("canvas");
  c.width = c.height = s;
  const ctx = c.getContext("2d")!;
  const out = ctx.createImageData(s, s);

  const border = s * 0.11; // bevel width
  const rand = (x: number, y: number) => {
    const n = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
    return n - Math.floor(n);
  };
  // Height field: 0 at the very edge, ramps (smoothstep) up to 1 inside the bevel,
  // plus a faint blocky noise across the interior.
  const H = new Float32Array(s * s);
  for (let y = 0; y < s; y++) {
    for (let x = 0; x < s; x++) {
      const d = Math.min(x, y, s - 1 - x, s - 1 - y);
      let b = Math.min(1, d / border);
      b = b * b * (3 - 2 * b); // smoothstep
      const noise = (rand((x >> 2), (y >> 2)) - 0.5) * 0.05;
      H[y * s + x] = b + noise;
    }
  }
  const at = (x: number, y: number) =>
    H[Math.max(0, Math.min(s - 1, y)) * s + Math.max(0, Math.min(s - 1, x))];
  const strength = 2.2;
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
  return tex;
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
