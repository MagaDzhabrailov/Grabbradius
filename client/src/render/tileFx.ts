import * as THREE from "three";

// Animated tile-surface effects, kept out of view.ts to stay readable:
//   • Lava   — flowing molten shader (scrolling simplex flow + pulsing glowing cracks +
//              slow emissive "breathing"), drawn as an opaque plane over the lava tile top.
//   • Heat   — a faint translucent shimmer plane just above the lava (stylised rising heat).
//   • Hole   — a void abyss disc: near-black rim with a faint, slowly-pulsing inner glow.
//   • Wall   — an energised scanline overlay that scrolls across raised wall tops.
// All four share one compact 3D simplex noise. Output is linear HDR (the EffectComposer's
// OutputPass tone-maps once), so values >1 bloom through UnrealBloom exactly like the
// existing emissive lava material.

const SNOISE = /* glsl */ `
  vec3 mod289v3(vec3 x){ return x - floor(x*(1./289.))*289.; }
  vec4 mod289v4(vec4 x){ return x - floor(x*(1./289.))*289.; }
  vec4 permute(vec4 x){ return mod289v4(((x*34.)+1.)*x); }
  vec4 taylorInvSqrt(vec4 r){ return 1.79284291400159 - 0.85373472095314*r; }
  float snoise(vec3 v){
    const vec2 C = vec2(1./6., 1./3.);
    const vec4 D = vec4(0., 0.5, 1., 2.);
    vec3 i  = floor(v + dot(v, C.yyy));
    vec3 x0 = v - i + dot(i, C.xxx);
    vec3 g  = step(x0.yzx, x0.xyz);
    vec3 l  = 1. - g;
    vec3 i1 = min(g.xyz, l.zxy);
    vec3 i2 = max(g.xyz, l.zxy);
    vec3 x1 = x0 - i1 + C.xxx;
    vec3 x2 = x0 - i2 + C.yyy;
    vec3 x3 = x0 - D.yyy;
    i = mod289v3(i);
    vec4 p = permute(permute(permute(
      i.z+vec4(0.,i1.z,i2.z,1.))
     +i.y+vec4(0.,i1.y,i2.y,1.))
     +i.x+vec4(0.,i1.x,i2.x,1.));
    float n_ = 0.142857142857;
    vec3  ns = n_*D.wyz - D.xzx;
    vec4 j   = p - 49.*floor(p*ns.z*ns.z);
    vec4 x_  = floor(j*ns.z);
    vec4 y_  = floor(j - 7.*x_);
    vec4 x   = x_*ns.x + ns.yyyy;
    vec4 y   = y_*ns.x + ns.yyyy;
    vec4 h   = 1. - abs(x) - abs(y);
    vec4 b0  = vec4(x.xy, y.xy);
    vec4 b1  = vec4(x.zw, y.zw);
    vec4 s0  = floor(b0)*2.+1.;
    vec4 s1  = floor(b1)*2.+1.;
    vec4 sh  = -step(h, vec4(0.));
    vec4 a0  = b0.xzyw + s0.xzyw*sh.xxyy;
    vec4 a1  = b1.xzyw + s1.xzyw*sh.zzww;
    vec3 p0  = vec3(a0.xy, h.x);
    vec3 p1  = vec3(a0.zw, h.y);
    vec3 p2  = vec3(a1.xy, h.z);
    vec3 p3  = vec3(a1.zw, h.w);
    vec4 norm = taylorInvSqrt(vec4(dot(p0,p0),dot(p1,p1),dot(p2,p2),dot(p3,p3)));
    p0*=norm.x; p1*=norm.y; p2*=norm.z; p3*=norm.w;
    vec4 m = max(0.6-vec4(dot(x0,x0),dot(x1,x1),dot(x2,x2),dot(x3,x3)),0.);
    m = m*m;
    return 42.*dot(m*m, vec4(dot(p0,x0),dot(p1,x1),dot(p2,x2),dot(p3,x3)));
  }
`;

const UV_VERT = /* glsl */ `
  varying vec2 vUv;
  void main(){
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

// ── Lava molten surface ───────────────────────────────────────────────────────
// Opaque plane over the tile top. Two scrolling noise octaves drive a crust→orange→
// white-hot gradient; ridged noise carves pulsing cracks; the whole thing breathes.
const LAVA_FRAG = /* glsl */ `
  uniform float uTime;
  varying vec2 vUv;
  ${SNOISE}
  void main(){
    float t = uTime * 0.55;
    // Flowing molten base — two octaves drifting in different directions.
    float n1 = snoise(vec3(vUv * 3.0,            t * 0.35));
    float n2 = snoise(vec3(vUv * 6.4 - 11.0,    -t * 0.55));
    float heat = clamp((n1 * 0.6 + n2 * 0.4) * 0.5 + 0.5, 0.0, 1.0);

    vec3 crust = vec3(0.22, 0.02, 0.0);
    vec3 mid   = vec3(1.05, 0.30, 0.03);
    vec3 hot   = vec3(1.70, 0.95, 0.40);
    vec3 col = mix(crust, mid, smoothstep(0.18, 0.58, heat));
    col = mix(col, hot, smoothstep(0.62, 0.96, heat));

    // Glowing cracks — ridged noise, advected by the flow, pulsing over time.
    float ridge = 1.0 - abs(snoise(vec3(vUv * 4.2 + heat * 0.4, t * 0.25)));
    ridge = pow(clamp(ridge, 0.0, 1.0), 6.0);
    float pulse = 0.55 + 0.45 * sin(t * 3.1 + heat * 7.0);
    col += hot * ridge * pulse * 1.6;

    // Slow whole-surface "breathing".
    col *= 0.82 + 0.18 * sin(uTime * 1.3);

    // Melt the square plane into the tile edges so the grid seam doesn't cut it hard.
    vec2 e = smoothstep(0.0, 0.14, vUv) * smoothstep(0.0, 0.14, 1.0 - vUv);
    col *= mix(0.55, 1.0, e.x * e.y);

    gl_FragColor = vec4(col, 1.0);
  }
`;

// ── Heat shimmer ──────────────────────────────────────────────────────────────
// A faint additive plane a hair above the lava. Wavy noise modulates a translucent
// warm veil — stylised "boiling air" (not true refraction, which would need a scene
// buffer mid-composite). Kept subtle so it reads as shimmer, not fog.
const HAZE_FRAG = /* glsl */ `
  uniform float uTime;
  varying vec2 vUv;
  ${SNOISE}
  void main(){
    float t = uTime * 0.9;
    float w = snoise(vec3(vUv * 5.0, t)) * 0.5 + 0.5;
    w *= snoise(vec3(vUv * 9.0 + 5.0, t * 1.3)) * 0.5 + 0.5;
    vec2 e = smoothstep(0.0, 0.25, vUv) * smoothstep(0.0, 0.25, 1.0 - vUv);
    float a = w * e.x * e.y * 0.22;
    gl_FragColor = vec4(vec3(1.0, 0.45, 0.15) * a * 1.4, a);
  }
`;

// ── Hole abyss disc ───────────────────────────────────────────────────────────
// A near-black disc with a faint inner glow that slowly pulses — reads as a bottomless
// pit rather than a flat dark tile. Radial: black rim → dim ember glow at the centre.
const ABYSS_FRAG = /* glsl */ `
  uniform float uTime;
  uniform vec3  uGlow;
  varying vec2 vUv;
  ${SNOISE}
  void main(){
    vec2 p = vUv * 2.0 - 1.0;
    float r = length(p);
    if (r > 1.0) discard;                          // circular cut-out
    // Depth darkening toward the rim, faint churning glow toward the centre.
    float churn = snoise(vec3(p * 2.5, uTime * 0.25)) * 0.5 + 0.5;
    float core  = smoothstep(0.85, 0.0, r);        // 0 at rim → 1 at centre
    float pulse = 0.6 + 0.4 * sin(uTime * 0.9);
    vec3 col = uGlow * core * core * (0.35 + churn * 0.5) * pulse;
    // Crumbled rim catches a thin highlight so the lip reads.
    col += vec3(0.05, 0.045, 0.06) * smoothstep(0.78, 1.0, r);
    float alpha = mix(0.96, 1.0, core);            // solid void
    gl_FragColor = vec4(col, alpha);
  }
`;

// ── Wall shimmer scanline ─────────────────────────────────────────────────────
// Additive overlay on raised wall tops: a cool energised line scrolls across, with a
// faint static micro-grid, so walls feel active/powered rather than inert clay.
const WALL_FRAG = /* glsl */ `
  uniform float uTime;
  uniform vec3  uColor;
  varying vec2 vUv;
  void main(){
    // A bright band sweeping along V, wrapping; plus a couple of fainter trailing lines.
    float sweep = fract(vUv.y - uTime * 0.22);
    float line = smoothstep(0.0, 0.05, sweep) * (1.0 - smoothstep(0.05, 0.13, sweep));
    // A fainter trailing line for a "scanned" feel.
    float sweep2 = fract(vUv.y - uTime * 0.22 + 0.5);
    line += 0.4 * smoothstep(0.0, 0.04, sweep2) * (1.0 - smoothstep(0.04, 0.09, sweep2));
    float micro = 0.06 * (0.5 + 0.5 * sin(vUv.x * 38.0)) * (0.5 + 0.5 * sin(vUv.y * 38.0));
    vec2 e = smoothstep(0.0, 0.1, vUv) * smoothstep(0.0, 0.1, 1.0 - vUv);
    float a = (line * 0.9 + micro) * e.x * e.y;
    gl_FragColor = vec4(uColor * a * 2.2, a);
  }
`;

export function createLavaSurfaceMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { uTime: { value: 0 } },
    vertexShader: UV_VERT,
    fragmentShader: LAVA_FRAG,
    depthWrite: true,
  });
}

export function createHeatHazeMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { uTime: { value: 0 } },
    vertexShader: UV_VERT,
    fragmentShader: HAZE_FRAG,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
}

export function createAbyssMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { uTime: { value: 0 }, uGlow: { value: new THREE.Color(0xff4326) } },
    vertexShader: UV_VERT,
    fragmentShader: ABYSS_FRAG,
    transparent: true,
    depthWrite: false,
  });
}

/** Soft round additive Points material that fades + shrinks by a per-vertex `aLife`
 *  attribute (1 = fresh → 0 = dead). Shared by rising embers and falling hole motes. */
export function createParticleMaterial(color: number, size: number): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { uColor: { value: new THREE.Color(color) }, uSize: { value: size } },
    vertexShader: /* glsl */ `
      attribute float aLife;
      uniform float uSize;
      varying float vLife;
      void main(){
        vLife = aLife;
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        gl_PointSize = uSize * (0.35 + aLife * 0.65) * (260.0 / max(-mv.z, 0.001));
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      varying float vLife;
      void main(){
        float d = length(gl_PointCoord - 0.5);
        float a = smoothstep(0.5, 0.0, d) * clamp(vLife, 0.0, 1.0);
        gl_FragColor = vec4(uColor * a * 1.4, a);
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
}

export function createWallShimmerMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { uTime: { value: 0 }, uColor: { value: new THREE.Color(0x8fd8ff) } },
    vertexShader: UV_VERT,
    fragmentShader: WALL_FRAG,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
}
