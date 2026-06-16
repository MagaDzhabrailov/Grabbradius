// Power-orb visual — a translucent, jelly/glass marble infused with magical energy.
//
// Replaces the old single additive "glowing dot" sprite. Each orb is a small THREE.Group:
//   • body    — an icosphere with a custom glass/jelly ShaderMaterial:
//                 deep amethyst base, a magenta inner glow from the lower-left, a sharp
//                 cyan-white glint upper-right, a glassy fresnel rim, and a low-frequency
//                 vertex wobble so it reads as gelatinous rather than rigid.
//   • aura    — an additive sprite behind the body: the soft purple "I emit light" halo.
//   • shadow  — a flat dark-violet radial on the tile; scales/darkens as the orb bobs.
//   • motes   — 3–4 tiny white sprites that twinkle and drift around the orb.
//
// Lifecycle anims: playSpawn() pops it out of thin air (elastic overshoot + flash);
// playCollect() shrinks + fades it when a piece scoops it up. Idle bob, shadow scaling
// and the morph all run from update(t).
//
// Gradients (glow / glint) are placed in OBJECT space (normalize(position).xy) which, for
// the game's fixed angled-top-down camera, maps stably to screen X/Y — so "lower-left" and
// "upper-right" stay put regardless of bob/scale. createOrbBodyMesh() exposes just the
// shader sphere so the rehash / pilfer cinematics can fling the same jelly around.

import * as THREE from "three";

const BODY_R = 0.20;          // body radius in world units
const REST_Y = 0.34;          // body centre height above the group origin (tile top)
const SHADOW_Y = 0.025;       // shadow sits just above the tile face
const BOB_AMP = 0.07;         // ≈ the "5–8px" idle bob
const BOB_SPEED = (Math.PI * 2) / 2.7; // ~2.7s loop
const BASE_MORPH = 0.018;     // idle gelatin wobble amplitude

// Quality gate (mirrors the GTAO flag in view.ts): when on, resting orbs use a real
// MeshPhysical glass body that refracts the board/skybox behind them. Heavier, so it's
// opt-in. Flying cinematic blobs always stay on the cheap shader body.
let useGlass = false;
export function setOrbRefraction(on: boolean): void { useGlass = on; }
export function orbRefractionEnabled(): boolean { return useGlass; }

// ── Shaders ───────────────────────────────────────────────────────────────────

const orbVertex = /* glsl */ `
  uniform float uTime;
  uniform float uSeed;
  uniform float uMorph;     // wobble amplitude (0 = rigid)
  varying vec3  vNormalV;   // view-space normal
  varying vec3  vViewDir;   // surface → camera
  varying vec2  vGrad;      // object-space unit dir (screen-stable gradient coord)
  varying float vUp;        // object-space .y for the vertical base gradient

  void main() {
    vec3 n = normalize(position);
    vGrad = n.xy;
    vUp   = n.y;

    // Gelatinous idle: sum of low-frequency sines pushing along the normal.
    float w = sin(position.y * 7.0 + uTime * 1.8 + uSeed)        * 0.5
            + sin(position.x * 6.0 - uTime * 1.4 + uSeed * 1.7)  * 0.3
            + sin(position.z * 8.0 + uTime * 1.1 + uSeed * 0.5)  * 0.2;
    vec3 displaced = position + n * w * uMorph;

    vNormalV = normalize(normalMatrix * normal);
    vec4 viewPos = modelViewMatrix * vec4(displaced, 1.0);
    vViewDir = normalize(-viewPos.xyz);
    gl_Position = projectionMatrix * viewPos;
  }
`;

const orbFragment = /* glsl */ `
  uniform vec3  uBase;      // amethyst
  uniform vec3  uBaseDark;  // deeper amethyst (lower hemisphere)
  uniform vec3  uGlow;      // magenta inner glow
  uniform vec3  uSpec;      // cyan glint
  uniform vec3  uRim;       // glassy fresnel edge
  uniform float uOpacity;   // master alpha (fade in/out)
  uniform float uBoost;     // brightness flash (spawn)

  varying vec3  vNormalV;
  varying vec3  vViewDir;
  varying vec2  vGrad;
  varying float vUp;

  void main() {
    float fres = pow(1.0 - max(dot(normalize(vNormalV), normalize(vViewDir)), 0.0), 2.4);

    // Base body: a touch lighter toward the top.
    vec3 col = mix(uBaseDark, uBase, smoothstep(-0.85, 0.85, vUp));

    // Inner magenta glow blooming from the lower-left.
    float gd   = distance(vGrad, vec2(-0.5, -0.5));
    float glow = smoothstep(1.25, 0.05, gd);
    col = mix(col, uGlow, glow * 0.7);

    // Sharp cyan-white specular glint, upper-right, with a hotter white core.
    float sd   = distance(vGrad, vec2(0.52, 0.55));
    float spec = smoothstep(0.34, 0.0, sd);
    float hot  = smoothstep(0.11, 0.0, sd);
    col += uSpec * spec * 1.4;
    col += vec3(1.0) * hot * 1.3;

    // Glassy fresnel rim — lighter, refractive edge.
    col += uRim * fres * 1.25;

    col *= uBoost;

    // Glass alpha: see-through body, brighter at the rim and where light catches.
    float alpha = clamp(0.52 + fres * 0.5 + spec * 0.6 + hot + glow * 0.22, 0.0, 1.0);
    gl_FragColor = vec4(col, alpha * uOpacity);
  }
`;

function orbUniforms(): Record<string, THREE.IUniform> {
  return {
    uTime: { value: 0 },
    uSeed: { value: Math.random() * 10 },
    uMorph: { value: 0.018 },
    uBase: { value: new THREE.Color(0x7b2cbf) },
    uBaseDark: { value: new THREE.Color(0x4a1280) },
    uGlow: { value: new THREE.Color(0xf72585) },
    uSpec: { value: new THREE.Color(0x90e6ff) },
    uRim: { value: new THREE.Color(0xc79bff) },
    uOpacity: { value: 1 },
    uBoost: { value: 1 },
  };
}

/** A fresh jelly-glass ShaderMaterial (own uniforms, so each orb wobbles independently). */
export function createOrbBodyMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: orbUniforms(),
    vertexShader: orbVertex,
    fragmentShader: orbFragment,
    transparent: true,
    depthWrite: false,
    side: THREE.FrontSide,
  });
}

// Real-glass body: MeshPhysicalMaterial with transmission so it refracts the board +
// skybox behind it (uses the renderer's built-in transmission buffer; works inside the
// EffectComposer). The signature amethyst/magenta/cyan look is injected via onBeforeCompile
// so the glass still reads as "our" orb. After first compile the uniform set is stashed on
// material.userData.orbUniforms for per-frame ticking.
function createOrbGlassMaterial(): THREE.MeshPhysicalMaterial {
  const mat = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color(0x7a52b0),
    metalness: 0, roughness: 0.06,
    transmission: 1.0, ior: 1.45, thickness: 0.42,
    attenuationColor: new THREE.Color(0x8a3ad0), attenuationDistance: 1.6,
    emissive: new THREE.Color(0x000000), emissiveIntensity: 1,
    transparent: true, depthWrite: false, side: THREE.FrontSide,
    envMapIntensity: 1.0,
  });
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = { value: 0 };
    shader.uniforms.uSeed = { value: Math.random() * 10 };
    shader.uniforms.uMorph = { value: BASE_MORPH };
    shader.uniforms.uBoost = { value: 1 };
    shader.uniforms.uGlow = { value: new THREE.Color(0xf72585) };
    shader.uniforms.uSpec = { value: new THREE.Color(0x90e6ff) };
    shader.uniforms.uRim = { value: new THREE.Color(0xc79bff) };
    mat.userData.orbUniforms = shader.uniforms;

    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", /* glsl */ `#include <common>
        uniform float uTime; uniform float uSeed; uniform float uMorph;
        varying vec2 vOrbGrad; varying float vOrbUp;`)
      .replace("#include <begin_vertex>", /* glsl */ `#include <begin_vertex>
        {
          vec3 oN = normalize(position);
          vOrbGrad = oN.xy; vOrbUp = oN.y;
          float w = sin(position.y * 7.0 + uTime * 1.8 + uSeed)       * 0.5
                  + sin(position.x * 6.0 - uTime * 1.4 + uSeed * 1.7) * 0.3
                  + sin(position.z * 8.0 + uTime * 1.1 + uSeed * 0.5) * 0.2;
          transformed += oN * w * uMorph;
        }`);

    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", /* glsl */ `#include <common>
        uniform float uBoost; uniform vec3 uGlow; uniform vec3 uSpec; uniform vec3 uRim;
        varying vec2 vOrbGrad; varying float vOrbUp;`)
      .replace("#include <emissivemap_fragment>", /* glsl */ `#include <emissivemap_fragment>
        {
          float gd = distance(vOrbGrad, vec2(-0.5, -0.5));
          float glow = smoothstep(1.25, 0.05, gd);
          float sd = distance(vOrbGrad, vec2(0.52, 0.55));
          float spec = smoothstep(0.34, 0.0, sd);
          float hot = smoothstep(0.11, 0.0, sd);
          float fres = pow(1.0 - max(dot(normalize(normal), normalize(vViewPosition)), 0.0), 2.4);
          // Keep the inner glow concentrated low-left so the upper body stays clear glass.
          vec3 add = uGlow * glow * 0.5 + uSpec * spec * 1.3 + vec3(1.0) * hot * 1.2 + uRim * fres * 0.8;
          totalEmissiveRadiance += add * uBoost;
        }`);
  };
  return mat;
}

// ── Shared resources ────────────────────────────────────────────────────────

let _geo: THREE.IcosahedronGeometry | null = null;
function orbGeometry(): THREE.IcosahedronGeometry {
  if (!_geo) _geo = new THREE.IcosahedronGeometry(BODY_R, 4); // smooth + enough verts to morph
  return _geo;
}

let _glowTex: THREE.Texture | null = null;
function glowTexture(): THREE.Texture {
  if (_glowTex) return _glowTex;
  _glowTex = radialTexture([
    [0.0, "rgba(255,255,255,1)"],
    [0.25, "rgba(255,255,255,0.85)"],
    [0.55, "rgba(255,255,255,0.25)"],
    [1.0, "rgba(255,255,255,0)"],
  ]);
  return _glowTex;
}

let _shadowTex: THREE.Texture | null = null;
function shadowTexture(): THREE.Texture {
  if (_shadowTex) return _shadowTex;
  _shadowTex = radialTexture([
    [0.0, "rgba(28,4,44,0.9)"],
    [0.55, "rgba(24,2,40,0.5)"],
    [1.0, "rgba(20,0,36,0)"],
  ]);
  return _shadowTex;
}

function radialTexture(stops: [number, string][]): THREE.Texture {
  const s = 128;
  const c = document.createElement("canvas");
  c.width = c.height = s;
  const ctx = c.getContext("2d")!;
  const g = ctx.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
  for (const [o, col] of stops) g.addColorStop(o, col);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, s, s);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

// ── Body mesh helper (used by orbs + the rehash / pilfer cinematics) ───────────

/** Just the cheap shader sphere — caller owns placement, scaling and disposal.
 *  Used by the cinematics (rehash / pilfer / pickup); always the light shader body. */
export function createOrbBodyMesh(): { mesh: THREE.Mesh; material: THREE.ShaderMaterial } {
  const material = createOrbBodyMaterial();
  const mesh = new THREE.Mesh(orbGeometry(), material);
  return { mesh, material };
}

export const ORB_BODY_RADIUS = BODY_R;

// Uniform-agnostic body wrapper so a resting orb can be either the shader body or the
// glass (MeshPhysical) body without the caller caring which.
interface OrbBody {
  mesh: THREE.Mesh;
  setTime(t: number): void;
  setBoost(v: number): void;
  setOpacity(v: number): void;
  setMorph(v: number): void;
  dispose(): void;
}

function makeBody(): OrbBody {
  if (useGlass) {
    const material = createOrbGlassMaterial();
    const mesh = new THREE.Mesh(orbGeometry(), material);
    const u = () => material.userData.orbUniforms as Record<string, THREE.IUniform> | undefined;
    return {
      mesh,
      setTime: (t) => { const uu = u(); if (uu) uu.uTime.value = t; },
      setBoost: (v) => { const uu = u(); if (uu) uu.uBoost.value = v; },
      setOpacity: (v) => { material.opacity = v; },
      setMorph: (v) => { const uu = u(); if (uu) uu.uMorph.value = v; },
      dispose: () => material.dispose(),
    };
  }
  const material = createOrbBodyMaterial();
  const mesh = new THREE.Mesh(orbGeometry(), material);
  const uni = material.uniforms;
  return {
    mesh,
    setTime: (t) => { uni.uTime.value = t; },
    setBoost: (v) => { uni.uBoost.value = v; },
    setOpacity: (v) => { uni.uOpacity.value = v; },
    setMorph: (v) => { uni.uMorph.value = v; },
    dispose: () => material.dispose(),
  };
}

// ── Full orb visual ─────────────────────────────────────────────────────────

export interface OrbVisual {
  /** Add to the scene; position it at the tile (group origin = tile top). */
  group: THREE.Group;
  setVisible(v: boolean): void;
  /** Idle bob, morph, shadow scaling, particle twinkle + lifecycle anims. */
  update(t: number, dt: number): void;
  /** Pop out of thin air above the tile. */
  playSpawn(): void;
  /** Shrink + fade (piece scooped it up), then call onDone. */
  playCollect(onDone: () => void): void;
  /** Telegraph that a selected piece can reach this orb this turn (brighter + wobblier). */
  setReachable(v: boolean): void;
  dispose(): void;
}

interface Mote {
  sprite: THREE.Sprite;
  mat: THREE.SpriteMaterial;
  baseX: number;
  baseZ: number;
  baseY: number;
  twPhase: number;
  twSpeed: number;
  drPhase: number;
}

export function createOrbVisual(): OrbVisual {
  const group = new THREE.Group();

  // Body (cheap shader or real glass, depending on the quality flag)
  const bodyObj = makeBody();
  const body = bodyObj.mesh;
  body.position.y = REST_Y;
  body.renderOrder = 2;
  group.add(body);

  // Aura — soft purple "emitting light" halo behind the body.
  const auraMat = new THREE.SpriteMaterial({
    map: glowTexture(), color: new THREE.Color(0x9b4dff),
    transparent: true, opacity: 0.5, depthWrite: false, blending: THREE.AdditiveBlending,
  });
  const aura = new THREE.Sprite(auraMat);
  aura.scale.setScalar(BODY_R * 5.0);
  aura.position.y = REST_Y;
  aura.renderOrder = 1;
  group.add(aura);

  // Ground shadow
  const shadowMat = new THREE.MeshBasicMaterial({
    map: shadowTexture(), transparent: true, opacity: 0.42,
    depthWrite: false, blending: THREE.NormalBlending,
  });
  const shadow = new THREE.Mesh(new THREE.PlaneGeometry(BODY_R * 3.4, BODY_R * 3.4), shadowMat);
  shadow.rotation.x = -Math.PI / 2;
  shadow.position.y = SHADOW_Y;
  shadow.renderOrder = 0;
  group.add(shadow);

  // Twinkling motes
  const motes: Mote[] = [];
  for (let i = 0; i < 4; i++) {
    const mat = new THREE.SpriteMaterial({
      map: glowTexture(), color: 0xffffff,
      transparent: true, opacity: 0.5, depthWrite: false, blending: THREE.AdditiveBlending,
    });
    const sprite = new THREE.Sprite(mat);
    sprite.scale.setScalar(0.055 + Math.random() * 0.03);
    sprite.renderOrder = 3;
    const ang = Math.random() * Math.PI * 2;
    const rad = BODY_R * (1.3 + Math.random() * 0.9);
    const baseX = Math.cos(ang) * rad;
    const baseZ = Math.sin(ang) * rad;
    const baseY = REST_Y + (Math.random() - 0.4) * 0.3;
    sprite.position.set(baseX, baseY, baseZ);
    group.add(sprite);
    motes.push({
      sprite, mat, baseX, baseZ, baseY,
      twPhase: Math.random() * Math.PI * 2,
      twSpeed: 1.3 + Math.random() * 1.4,
      drPhase: Math.random() * Math.PI * 2,
    });
  }

  const seed = Math.random() * 10;

  // Lifecycle state. spawnT/collectT are -1 when inactive, else elapsed seconds.
  const SPAWN_DUR = 0.55;
  const COLLECT_DUR = 0.26;
  let spawnT = -1;
  let collectT = -1;
  let collectDone: (() => void) | null = null;
  let reachTarget = 0; // 1 when a selected piece can grab this orb
  let reach = 0;       // eased toward reachTarget

  // Elastic overshoot ease for the spawn pop.
  const elasticOut = (p: number): number => {
    if (p <= 0) return 0;
    if (p >= 1) return 1;
    const c = (2 * Math.PI) / 0.62;
    return Math.pow(2, -10 * p) * Math.sin((p - 0.16) * c) + 1;
  };

  function setBodyScale(s: number): void {
    body.scale.setScalar(s);
    aura.scale.setScalar(BODY_R * 5.0 * s);
  }

  return {
    group,

    setVisible(v: boolean): void {
      group.visible = v;
    },

    playSpawn(): void {
      spawnT = 0;
      collectT = -1;
      bodyObj.setOpacity(1);
    },

    playCollect(onDone: () => void): void {
      collectT = 0;
      collectDone = onDone;
    },

    setReachable(v: boolean): void {
      reachTarget = v ? 1 : 0;
    },

    update(t: number, _dt: number): void {
      bodyObj.setTime(t);
      reach += (reachTarget - reach) * (1 - Math.exp(-8 * _dt)); // smooth in/out

      // ── Spawn pop ──
      let scale = 1;
      let opacity = 1;
      let boost = 1;
      let dropY = 0; // settle in from slightly above
      if (spawnT >= 0) {
        spawnT += _dt;
        const p = Math.min(spawnT / SPAWN_DUR, 1);
        scale = elasticOut(p);
        boost = 1 + (1 - p) * (1 - p) * 2.5;          // bright flash on emergence
        dropY = (1 - elasticOut(Math.min(p * 1.1, 1))) * 0.25;
        opacity = Math.min(p * 2.2, 1);
        if (p >= 1) spawnT = -1;
      }

      // ── Collect (overrides spawn) ──
      if (collectT >= 0) {
        collectT += _dt;
        const p = Math.min(collectT / COLLECT_DUR, 1);
        scale = (1 - p) * 0.9 + 0.1;
        scale *= 1 + p * 0.6;                          // a little swell as it's sucked away
        opacity = 1 - p;
        boost = 1 + p * 1.5;
        if (p >= 1) { collectT = -1; const cb = collectDone; collectDone = null; cb?.(); return; }
      }

      // Reactive telegraph: brighter, wobblier, faster bob when grabbable.
      bodyObj.setOpacity(opacity);
      bodyObj.setBoost(boost + reach * 0.9);
      bodyObj.setMorph(BASE_MORPH * (1 + reach * 1.6));

      // ── Idle bob + shadow coupling ──
      const bob = Math.sin((t + seed) * BOB_SPEED * (1 + reach * 0.4)) * BOB_AMP * (1 + reach * 0.35);
      const bobN = bob / (BOB_AMP * (1 + reach * 0.35)); // -1 (down) .. +1 (up)
      const bodyY = REST_Y + bob + dropY;
      body.position.y = bodyY;
      aura.position.y = bodyY;
      auraMat.opacity = (0.42 + (boost - 1) * 0.25 + reach * 0.35) * opacity;

      setBodyScale(scale);

      // Shadow: smaller + fainter when the orb floats up, larger + darker when it dips.
      const shScale = (1 - bobN * 0.2) * (0.4 + scale * 0.6);
      shadow.scale.setScalar(shScale);
      shadowMat.opacity = 0.42 * (1 - bobN * 0.3) * opacity;

      // ── Motes: independent twinkle + slow vertical drift ──
      for (const m of motes) {
        const tw = 0.5 + 0.5 * Math.sin(t * m.twSpeed + m.twPhase); // 0..1
        m.mat.opacity = (0.2 + tw * 0.6) * opacity;
        m.sprite.position.set(
          m.baseX,
          m.baseY + bob + Math.sin(t * 0.8 + m.drPhase) * 0.05,
          m.baseZ,
        );
      }
    },

    dispose(): void {
      bodyObj.dispose();
      auraMat.dispose();
      shadowMat.dispose();
      (shadow.geometry as THREE.BufferGeometry).dispose();
      for (const m of motes) m.mat.dispose();
      // shared geometry + textures are pooled; not disposed here.
    },
  };
}
