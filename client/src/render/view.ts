import * as THREE from "three";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import { GTAOPass } from "three/addons/postprocessing/GTAOPass.js";
import { TileKind, ELEV_MIN } from "@quadradius/shared";
import type { ClientGameState, ClientPiece, GameEvent } from "@quadradius/shared";
import { createShieldMaterial, applyDroidekaPreset } from "./shieldMaterial";
import { createLavaSurfaceMaterial, createHeatHazeMaterial, createAbyssMaterial, createWallShimmerMaterial, createParticleMaterial } from "./tileFx";

const TILE = 1.0; // tiles fill the whole cell so they sit flush/connected — clean grid
const SLAB = 0.7;
const ELEV_STEP = 0.25; // halved — walls/trenches stay visible from top-down angle
const PIECE_LIFT = 0.02;
// Emissive intensity for the team-coloured piece cores/rings. Kept deliberately low
// so the bloom pass renders them as a faint coloured glow, never a blinding core that
// clips to white. The bloom spreads this; it does not need a hot source to read.
const PIECE_GLOW = 0.85;

// --- piece art directions (admin-switchable) --------------------------------
// Three coherent "looks" mapping to the VISUALS.md §10 directions:
//   coin    → C) Clean Sci-Fi Minimal  — "Reactor Coin v2": tiered metal puck,
//             clearcoat + subtle fresnel, gimbal rings, pulsing lens, crisp under-glow.
//   crystal → A) Neon Holo War-Table    — "Hover Crystal": a levitating faceted gem
//             that IS the team colour; heavy fresnel + under-glow; spins + bobs.
//   totem   → B) Obsidian Temple         — "Living Totem": a carved dark monolith with a
//             glowing team-colour vein/cap; grounded, weighty, neon dialled down.
// All three share: a ground under-glow pool (top-down team ID), a team-colour fresnel
// rim, an idle hover, a heartbeat core and orbiting "carry" motes.
export type PieceStyle = "coin" | "crystal" | "totem";
interface StyleConfig {
  id: PieceStyle;
  bob: number;            // idle hover amplitude (world units)
  bobSpeed: number;
  spin: number;           // body Y-spin rad/s (0 = rings carry the motion instead)
  glowScale: number;      // team-emissive multiplier (totem dials neon down)
  usesRings: boolean;     // coin promotes the two rings into 3D gimbals
  floatY: number;         // local lift of the body/core (crystal levitates)
  underglow: number;      // base under-glow opacity
  underglowScale: number; // under-glow pool radius
  rim: number;            // fresnel rim strength (0 = none)
}
const STYLES: Record<PieceStyle, StyleConfig> = {
  coin:    { id: "coin",    bob: 0, bobSpeed: 1.7, spin: 0,    glowScale: 1.0,  usesRings: false, floatY: 0,    underglow: 0.5,  underglowScale: 1.25, rim: 0.9 },
  crystal: { id: "crystal", bob: 0, bobSpeed: 1.4, spin: 0.55, glowScale: 1.15, usesRings: false, floatY: 0.34, underglow: 0.6,  underglowScale: 1.5,  rim: 1.3 },
  totem:   { id: "totem",   bob: 0, bobSpeed: 1.0, spin: 0,    glowScale: 0.6,  usesRings: false, floatY: 0,    underglow: 0.45, underglowScale: 1.35, rim: 0.6 },
};

export interface Highlight {
  x: number;
  y: number;
  color: number;
}

export interface PickResult {
  x: number;
  y: number;
  pieceId?: string;
}

interface PieceView {
  group: THREE.Group;
  body: THREE.Mesh;     // metallic housing (visual)
  hitbox: THREE.Mesh;   // invisible flat disc — the actual raycast target (works from any angle)
  core: THREE.Mesh;
  ringIn: THREE.Mesh;
  ringOut: THREE.Mesh;
  halo: THREE.Sprite;
  glowMat: THREE.MeshStandardMaterial;
  // --- art-direction additions (all styles) ---
  cfg: StyleConfig;        // which look this piece is wearing
  underglow: THREE.Mesh;   // team-colour pool on the tile below (top-down ID)
  rim: THREE.Mesh | null;  // fresnel rim shell (team colour, any angle)
  rimMat: THREE.ShaderMaterial | null;
  motes: THREE.Group;      // orbiting satellites shown while carrying a power
  usesRings: boolean;      // whether ringIn/ringOut are part of this look
  bobApplied: number;      // hover offset currently baked into group.position.y
  ownerTurn: boolean;      // is it this piece's owner's turn (brighter under-glow)
  disposables: THREE.Material[]; // per-piece materials freed on removal / restyle
  // power-up visual cues
  outline: THREE.Group;    // Jump Proof: energy shield sphere
  shieldMat: THREE.ShaderMaterial | null; // flow-shield shader uniforms (uTime / uReveal / …)
  shieldVisible: boolean;  // target state (cueJumpProof) — drives the dissolve direction
  shieldReveal: number;    // animated uReveal: 1 = fully dissolved/hidden, 0 = fully formed
  boosters: THREE.Group;   // Climb Tile: side thrusters
  antenna: THREE.Group;    // Grow Quadradius: antenna
  eyes: THREE.Group;       // Diagonal movement: 4 lens bumps at 45° corners
  stars: THREE.Group;      // Spyware: little colored stars (one per spy)
  sparks: THREE.LineSegments; // EMP: electrical "broken" sparks
  doubleTurnLabel: THREE.Sprite; // "2×" badge — visible while bonusMoves > 0
  disabled: boolean;       // EMP state (drives the spark animation)
  perfectCell: boolean;    // all 4 permanent flags simultaneously → transform
  perfectOverlay: THREE.Mesh | null;        // embossed Cell face tile
  lightningLines: THREE.LineSegments | null; // crackling team-colored arcs
  target: THREE.Vector3;
}

const TINT_LOW = new THREE.Color("#3a5f8a");
const TINT_HIGH = new THREE.Color("#dbeeff");

/** Adaptive params handed to the audio layer alongside a phase-sound name. */
export interface SfxInfo { i?: number; n?: number; dur?: number; intensity?: number; delta?: number }
/** Phase-sound callback: a cue name plus optional adaptive params. */
export type AudioCb = (evt: string, info?: SfxInfo) => void;


export class View {
  readonly renderer: THREE.WebGLRenderer;
  /** Set by the app: plays a one-shot sound for non-cinematic moments (pickups, perfect form). */
  onCue?: AudioCb;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera;
  private composer: EffectComposer;
  private bloom: UnrealBloomPass;
  private gtaoEnabled = false; // heaviest pass — off until the quality-tier setting lands
  private gtao: GTAOPass | null = null;
  private raycaster = new THREE.Raycaster();

  private boardGroup = new THREE.Group();
  private tileMeshes: THREE.Mesh[] = [];
  private pieceMeshes = new Map<string, PieceView>();
  private orbMeshes = new Map<string, THREE.Sprite>();
  private prevFlags = new Map<string, { outline: boolean; boosters: boolean; eyes: boolean; grow: number }>();
  private obsidianPool = new Map<string, THREE.Mesh>(); // key = "x,y", obsidian piece for Scorched tiles
  // Animated tile-surface FX, all keyed "x,y" and pooled like obsidianPool. See tileFx.ts.
  private lavaPool = new Map<string, { group: THREE.Group; surfaceMat: THREE.ShaderMaterial; hazeMat: THREE.ShaderMaterial; glowMat: THREE.MeshBasicMaterial }>();
  private holePool = new Map<string, { group: THREE.Group; abyssMat: THREE.ShaderMaterial }>();
  private wallPool = new Map<string, { mesh: THREE.Mesh; mat: THREE.ShaderMaterial }>();
  private lavaCenters: { x: number; z: number; y: number }[] = []; // ember spawn anchors (rebuilt each sync)
  private holeCenters: { x: number; z: number }[] = [];            // falling-mote spawn anchors
  private embers: THREE.Points | null = null;   // shared rising-ember system over all lava tiles
  private emberVel = new Float32Array(0);
  private emberLife = new Float32Array(0);
  private holeMotes: THREE.Points | null = null; // shared particles falling into holes
  private holeMoteVel = new Float32Array(0);
  private holeMoteLife = new Float32Array(0);
  private highlightPool: THREE.Mesh[] = [];
  private selectionRing: THREE.Mesh;
  private hoverRing: THREE.Mesh;
  private sharedSelectionOutline: THREE.LineLoop; // white square shown to everyone
  private effects: { update(dt: number): boolean; dispose(): void }[] = [];
  private doubleTurnPieceId: string | null = null; // which piece last activated Double Turn
  private perfectCellTex: THREE.Texture | null = null;
  private coinMatcap: THREE.MeshMatcapMaterial | null = null;
  private tileMatcap: THREE.MeshMatcapMaterial | null = null;

  // Active piece art direction (admin-switchable, persisted). See STYLES / PieceStyle.
  private pieceStyle: PieceStyle = (() => {
    const s = (typeof localStorage !== "undefined" && localStorage.getItem("qr.pieceStyle")) as PieceStyle | null;
    return s === "coin" || s === "crystal" || s === "totem" ? s : "coin";
  })();

  // Unit-height box with bottom anchored at y=0. Scale.y drives column height.
  private tileGeo = (() => {
    // BoxGeometry's 6 face-groups let the top face and side walls take separate
    // materials (top face gets the bevel normal map, sides get the darker clay).
    const g = new THREE.BoxGeometry(TILE, 1, TILE);
    g.translate(0, 0.5, 0); // anchor bottom at y=0 so scale.y drives column height
    return g;
  })();
  private tileNormalTex = makeTileNormalTexture();
  // Just the top-face square outline — placed at local y=1 (top of unit box) so it
  // tracks the column top correctly when the parent mesh is Y-scaled.
  private topEdgeGeo = (() => {
    // Seam at the tile edge — defines the grid across the flush square tiles.
    const hh = TILE / 2;
    const yy = 1.001;
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute([-hh, yy, -hh, hh, yy, -hh, hh, yy, hh, -hh, yy, hh], 3));
    return g;
  })();
  private glowTex = makeGlowTexture();
  private starTex = makeStarTexture();
  private twoxTex = makeTwoxTexture();

  // shared piece geometry (a tiered metallic "reactor" housing + glowing lens)
  private housingGeo = new THREE.CylinderGeometry(0.44, 0.44, 0.10, 48);
  private coreGeo = new THREE.CylinderGeometry(0.24, 0.24, 0.005, 48);
  private ringInGeo = new THREE.TorusGeometry(0.105, 0.016, 6, 48);
  private ringOutGeo = new THREE.TorusGeometry(0.15, 0.011, 6, 48);

  // --- styled-body geometries (built once, shared by every piece) ---
  private coinBodyGeo = new THREE.CylinderGeometry(0.44, 0.47, 0.13, 56); // tiered puck
  private coinTierGeo = new THREE.CylinderGeometry(0.30, 0.34, 0.06, 56); // turbine top tier
  private coinLensGeo = (() => { const g = new THREE.SphereGeometry(0.22, 28, 18); g.scale(1, 0.42, 1); return g; })();
  private gimbalInGeo = new THREE.TorusGeometry(0.30, 0.018, 8, 56);
  private gimbalOutGeo = new THREE.TorusGeometry(0.39, 0.013, 8, 56);
  private crystalShellGeo = (() => { const g = new THREE.OctahedronGeometry(0.34, 0); g.scale(1, 1.7, 1); return g; })();
  private crystalCoreGeo = (() => { const g = new THREE.OctahedronGeometry(0.17, 0); g.scale(1, 1.7, 1); return g; })();
  private totemBodyGeo = (() => { const g = new THREE.CylinderGeometry(0.26, 0.40, 0.72, 6); g.translate(0, 0.36, 0); return g; })();
  private totemVeinGeo = (() => { const g = new THREE.BoxGeometry(0.08, 0.5, 0.03); g.translate(0, 0.34, 0.37); return g; })();
  private totemCapGeo = (() => { const g = new THREE.OctahedronGeometry(0.12, 0); g.scale(1, 1.5, 1); g.translate(0, 0.80, 0); return g; })();
  private underglowGeo = new THREE.PlaneGeometry(1.5, 1.5);
  // Shared 1×1 plane lying flat (facing +Y), reused by every animated tile-surface overlay.
  private fxPlaneGeo = (() => { const g = new THREE.PlaneGeometry(TILE, TILE); g.rotateX(-Math.PI / 2); return g; })();
  // Shared jump-proof shield sphere (demo radius 1.8 keeps the shader's noise/fade scales valid).
  private shieldGeo = new THREE.SphereGeometry(1.8, 64, 64);

  private w = 0;
  private h = 0;
  private state: ClientGameState | null = null;
  private clock = new THREE.Clock();
  private firstTileSync = true; // snap tile heights on the first sync, animate after

  private cameraBase = new THREE.Vector3(0, 14, 4);

  // Floating space-dust particle field (ambient depth around the board).
  private dust: THREE.Points | null = null;
  private dustVel = new Float32Array(0);
  private dustBounds = new THREE.Vector3();

  constructor(private container: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    container.appendChild(this.renderer.domElement);

    this.camera = new THREE.PerspectiveCamera(44, window.innerWidth / window.innerHeight, 0.1, 400);
    this.camera.position.set(0, 14, 4);
    this.camera.lookAt(0, 0, 0);

    this.makeEnvironment();

    // Hemisphere fill tinted with nebula tones — cool blue "sky" from above, deep
    // violet "ground" bounce from below — so shadow cores stay coloured, never black.
    // (Most of the diffuse light is image-based via scene.environment.)
    this.scene.add(new THREE.HemisphereLight(0x6a86b8, 0x1b1230, 0.85));

    // Key light — softened for the matte aesthetic: low-intensity, warm, just enough
    // to model the clay forms and lay a soft grounding shadow (the hemisphere fill does
    // most of the lighting now).
    const key = new THREE.DirectionalLight(0xfff1dd, 1.0);
    key.position.set(6, 18, 7);
    key.castShadow = true;
    key.shadow.mapSize.setScalar(2048);
    key.shadow.camera.near = 0.5;
    key.shadow.camera.far = 60;
    key.shadow.camera.left = -16;
    key.shadow.camera.right = 16;
    key.shadow.camera.top = 16;
    key.shadow.camera.bottom = -16;
    key.shadow.bias = -0.0006;
    key.shadow.normalBias = 0.02;
    key.shadow.radius = 4; // soft, slightly blurred penumbra that wraps the bevelled tiles
    this.scene.add(key);

    // Dual rim lights raking from behind: cyan on one flank, violet on the other,
    // so the glass cube edges catch coloured highlights against the dark backdrop.
    const rimCyan = new THREE.DirectionalLight(0x3fe6ff, 0.5);
    rimCyan.position.set(-12, 5, -11);
    this.scene.add(rimCyan);
    const rimViolet = new THREE.DirectionalLight(0x9d6bff, 0.4);
    rimViolet.position.set(12, 4, -12);
    this.scene.add(rimViolet);

    this.scene.add(this.boardGroup);

    this.makeParticles();

    this.selectionRing = this.makeRing(0x2a7080, 0.5, 0.05);
    (this.selectionRing.material as THREE.MeshBasicMaterial).opacity = 0.45;
    this.selectionRing.visible = false;
    this.scene.add(this.selectionRing);
    this.hoverRing = this.makeRing(0xbfe6ff, 0.44, 0.03);
    this.hoverRing.visible = false;
    this.scene.add(this.hoverRing);

    // Shared selection: a glowing white square outline around the spotlighted tile,
    // visible to ALL players (driven by state.selectedPieceId). Bloom makes it pop.
    {
      const hh = (TILE / 2) * 1.02;
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.Float32BufferAttribute(
        [-hh, 0, -hh, hh, 0, -hh, hh, 0, hh, -hh, 0, hh], 3,
      ));
      const m = new THREE.LineBasicMaterial({
        color: 0xaaaaaa, transparent: true, opacity: 0.5,
        depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending,
      });
      this.sharedSelectionOutline = new THREE.LineLoop(g, m);
      this.sharedSelectionOutline.renderOrder = 999;
      this.sharedSelectionOutline.visible = false;
      this.scene.add(this.sharedSelectionOutline);
    }

    // EffectComposer bypasses the canvas's built-in MSAA, so feed it a multisampled
    // render target to bring smooth edges back. HalfFloat preserves the linear-HDR
    // range the bloom + OutputPass pipeline relies on; samples:4 does the AA. The
    // composer resizes (and keeps the sample count on) both its targets in resize().
    const bufSize = this.renderer.getDrawingBufferSize(new THREE.Vector2());
    const renderTarget = new THREE.WebGLRenderTarget(bufSize.x, bufSize.y, {
      type: THREE.HalfFloatType,
      samples: 4,
    });
    this.composer = new EffectComposer(this.renderer, renderTarget);
    this.composer.addPass(new RenderPass(this.scene, this.camera));

    // GTAO — soft contact ambient-occlusion where tiles meet and under piece bases.
    // The single biggest "things feel solid and grounded" upgrade. Operates on the
    // HDR beauty before bloom so glow still spreads over the darkened contacts.
    // Gated behind a flag — it is the heaviest pass; left off by default until the
    // quality-tier setting lands (see VISUALS sprint 2).
    if (this.gtaoEnabled) {
      this.gtao = new GTAOPass(this.scene, this.camera, window.innerWidth, window.innerHeight);
      this.gtao.output = GTAOPass.OUTPUT.Default;
      this.gtao.updateGtaoMaterial({ radius: 0.9, distanceExponent: 1.0, thickness: 1.0, scale: 1.0, samples: 16, screenSpaceRadius: false });
      this.gtao.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 4, radiusExponent: 1, rings: 2, samples: 8 });
      this.composer.addPass(this.gtao);
    }

    // Cinematic bloom. RenderPass writes linear HDR into the composer target (tone
    // mapping is deferred to OutputPass), so the threshold operates in linear space.
    // Threshold kept high so ONLY true emitters bloom (cores, lava, orbs, additive
    // sprites) — the lit matte tiles no longer wash the whole board in glow.
    this.bloom = new UnrealBloomPass(new THREE.Vector2(window.innerWidth, window.innerHeight), 0.55, 0.7, 0.85);
    this.composer.addPass(this.bloom);

    // OutputPass applies tone mapping + sRGB → LDR.
    this.composer.addPass(new OutputPass());

    window.addEventListener("resize", () => this.resize());
    new ResizeObserver(() => this.resize()).observe(container);
    this.resize();
    this.renderer.setAnimationLoop(() => this.frame());

    // Perfect Piece texture — embossed displacement map for the Cell face tile.
    // Place perfect_cell.png in client/public/ for this to load.
    new THREE.TextureLoader().load("/perfect_cell.png", (tex) => {
      tex.colorSpace = THREE.SRGBColorSpace;
      this.perfectCellTex = tex;
      // Retroactively apply overlay to any pieces already in perfect state
      for (const [, pv] of this.pieceMeshes) {
        if (pv.perfectCell && !pv.perfectOverlay) this.applyPerfectOverlay(pv, pv.glowMat.color);
      }
    });
  }

  // --- coordinate helpers ---------------------------------------------------
  private worldX(x: number): number {
    return x - this.w / 2 + 0.5;
  }
  private worldZ(y: number): number {
    return y - this.h / 2 + 0.5;
  }
  private tileTopY(elev: number): number {
    return SLAB + elev * ELEV_STEP;
  }

  // --- environment ----------------------------------------------------------
  private makeEnvironment(): void {
    const cube = new THREE.CubeTextureLoader()
      .setPath("/skybox/")
      .load(["px.png", "nx.png", "py.png", "ny.png", "pz.png", "nz.png"]);

    this.scene.background = cube;
    this.scene.environment = cube; // drives reflections on metallic pieces

    // Rotate the skybox — tweak these angles until it looks right.
    // Y rotates left/right (spin), X tilts forward/back, Z rolls.
    this.scene.backgroundRotation.set(
      Math.PI / 3,  // X: +PI/2 tilts "up" into view — start here if it's looking down
      Math.PI,            // Y: spin left/right
      10             // Z: roll
    );


    // Adjust fog colour to match your skybox's horizon tone
    this.scene.fog = new THREE.Fog(new THREE.Color("#250b30"), 22, 64);

    // Coin piece matcap — drop matcap-coin.png into client/public/ to use.
    // Any 512×512 sphere-render PNG works; a neutral silver matcap is a good start.
    new THREE.TextureLoader().load("/matcap-coin.png", (tex) => {
      this.coinMatcap = new THREE.MeshMatcapMaterial({ matcap: tex });
    });

    // Tile matcap — drop matcap-tile.png into client/public/ to use.
    // A clay/stone sphere-render PNG (512×512) gives the board a sculpted look.
    new THREE.TextureLoader().load("/matcap-tile.png", (tex) => {
      this.tileMatcap = new THREE.MeshMatcapMaterial({ matcap: tex });
    });
  }

  private makeRing(color: number, radius: number, tube: number): THREE.Mesh {
    const m = new THREE.Mesh(
      new THREE.TorusGeometry(radius, tube, 10, 48),
      new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.95 }),
    );
    m.rotation.x = Math.PI / 2;
    return m;
  }

  // --- ambient particles ----------------------------------------------------
  /** A slow drift of glowing space dust filling the volume around the board, to
   *  give the deep-space backdrop parallax and life. Additive + soft sprite so the
   *  motes read as light, not geometry; mostly cool with a few warm embers. */
  private makeParticles(): void {
    const COUNT = 460;
    const HALF = 32, TOP = 24, BOT = -4;
    const positions = new Float32Array(COUNT * 3);
    const colors = new Float32Array(COUNT * 3);
    this.dustVel = new Float32Array(COUNT * 3);
    const cool = new THREE.Color(0x9fd4ff);
    const warm = new THREE.Color(0xffcf9a);
    const c = new THREE.Color();
    for (let i = 0; i < COUNT; i++) {
      positions[i * 3]     = (Math.random() * 2 - 1) * HALF;
      positions[i * 3 + 1] = BOT + Math.random() * (TOP - BOT);
      positions[i * 3 + 2] = (Math.random() * 2 - 1) * HALF;
      this.dustVel[i * 3]     = (Math.random() - 0.5) * 0.28;
      this.dustVel[i * 3 + 1] = 0.1 + Math.random() * 0.32; // gentle rise like embers
      this.dustVel[i * 3 + 2] = (Math.random() - 0.5) * 0.28;
      c.copy(Math.random() < 0.16 ? warm : cool).multiplyScalar(0.45 + Math.random() * 0.65);
      colors[i * 3] = c.r; colors[i * 3 + 1] = c.g; colors[i * 3 + 2] = c.b;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    geo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    const mat = new THREE.PointsMaterial({
      size: 0.28,
      map: this.glowTex,
      vertexColors: true,
      transparent: true,
      opacity: 0.7,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      sizeAttenuation: true,
    });
    this.dust = new THREE.Points(geo, mat);
    this.dust.renderOrder = -2; // additive, draw before the sorted glass tiles
    this.dustBounds.set(HALF, TOP, HALF);
    this.scene.add(this.dust);
  }

  /** Drift + wrap the dust motes inside their bounding volume. */
  private updateDust(dt: number): void {
    if (!this.dust) return;
    const pos = this.dust.geometry.attributes.position as THREE.BufferAttribute;
    const arr = pos.array as Float32Array;
    const v = this.dustVel;
    const { x: HX, y: TOP, z: HZ } = this.dustBounds;
    for (let i = 0; i < arr.length; i += 3) {
      arr[i]     += v[i] * dt;
      arr[i + 1] += v[i + 1] * dt;
      arr[i + 2] += v[i + 2] * dt;
      if (arr[i + 1] > TOP) arr[i + 1] = -TOP * 0.2;            // rise then recycle low
      if (arr[i] >  HX) arr[i] -= HX * 2; else if (arr[i] < -HX) arr[i] += HX * 2;
      if (arr[i + 2] > HZ) arr[i + 2] -= HZ * 2; else if (arr[i + 2] < -HZ) arr[i + 2] += HZ * 2;
    }
    pos.needsUpdate = true;
  }

  // --- board build ----------------------------------------------------------
  private buildBoard(state: ClientGameState): void {
    for (const m of this.tileMeshes) {
      const ud = m.userData as any;
      ud.topMat?.dispose();
      ud.sideMat?.dispose();
    }
    for (const m of this.obsidianPool.values()) { (m.material as THREE.Material).dispose(); m.geometry.dispose(); this.scene.remove(m); }
    this.obsidianPool.clear();
    this.boardGroup.clear();
    this.tileMeshes = [];
    this.w = state.width;
    this.h = state.height;

    for (let y = 0; y < state.height; y++) {
      for (let x = 0; x < state.width; x++) {
        // Top face (index 2): matcap if loaded, otherwise matte clay standard material.
        const topMat = this.tileMatcap
          ? this.tileMatcap.clone()
          : new THREE.MeshStandardMaterial({ color: 0x9fb6cf, metalness: 0.05, roughness: 0.9, envMapIntensity: 0.55 });
        // Side / bottom faces: same choice — matcap clone or darker standard clay.
        const sideMat = this.tileMatcap
          ? this.tileMatcap.clone()
          : new THREE.MeshStandardMaterial({ color: 0x5f7188, metalness: 0.05, roughness: 0.92, envMapIntensity: 0.45 });
        // Bevel + micro-surface fake: a procedural normal map gives the flat top a
        // chamfered edge that catches the rim/key light and a faint material grain, so
        // the board stops reading as flat CG.
        topMat.normalMap = this.tileNormalTex;
        topMat.normalScale.set(0.6, 0.6);
        // BoxGeometry group order: +x(0), -x(1), +y/top(2), -y/bottom(3), +z(4), -z(5)
        // — so the top face alone gets topMat, the rest get the darker sideMat.
        const mesh = new THREE.Mesh(this.tileGeo, [sideMat, sideMat, topMat, sideMat, sideMat, sideMat]);
        mesh.position.set(this.worldX(x), 0, this.worldZ(y));
        mesh.scale.y = SLAB; // initial column height for elev=0
        // cur* = animated current height/lift, target* = where syncTiles wants them.
        // The frame loop eases cur → target so state changes rise/sink instead of snap.
        mesh.userData = { x, y, topMat, sideMat, curScaleY: SLAB, curPosY: 0, targetScaleY: SLAB, targetPosY: 0 };
        mesh.receiveShadow = true;
        mesh.castShadow = true;

        // Faint seam line on the tile edge — soft grid delineation that suits the matte board.
        mesh.add(
          new THREE.LineLoop(
            this.topEdgeGeo,
            new THREE.LineBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.5, depthWrite: false }),
          ),
        );
        this.boardGroup.add(mesh);
        this.tileMeshes.push(mesh);
      }
    }

    const span = Math.max(state.width, state.height);
    // Camera must show the full board at FOV 44. With Y = span*1.35 the near edge
    // (z = +span/2) sits ~20° from the view axis, giving ~2° of padding inside the
    // 22° half-FOV for every supported board size (10×8 up to 16×16).
    this.camera.position.set(0, span * 1.35, span * 0.28);
    this.cameraBase.copy(this.camera.position);
    this.camera.lookAt(0, 0, 0);
    this.firstTileSync = true; // snap the first state, animate every change after
  }

  // --- per-state sync -------------------------------------------------------
  setState(state: ClientGameState): void {
    if (!this.state || state.width !== this.w || state.height !== this.h) this.buildBoard(state);
    this.state = state;
    this.syncTiles(state);
    this.syncPieces(state);
    this.syncOrbs(state);
  }

  private syncTiles(state: ClientGameState): void {
    const seenObsidian = new Set<string>();
    const seenLava = new Set<string>();
    const seenHole = new Set<string>();
    const seenWall = new Set<string>();
    this.lavaCenters = [];
    this.holeCenters = [];

    for (const mesh of this.tileMeshes) {
      const { x, y } = mesh.userData as { x: number; y: number };
      const tile = state.tiles[y * state.width + x];
      const { topMat, sideMat } = mesh.userData as { topMat: any; sideMat: any };
      const topStd  = topMat  instanceof THREE.MeshStandardMaterial ? topMat  as THREE.MeshStandardMaterial : null;
      const sideStd = sideMat instanceof THREE.MeshStandardMaterial ? sideMat as THREE.MeshStandardMaterial : null;

      if (tile.kind === TileKind.Hole) {
        topMat.color.set(0x05070c);
        topStd?.emissive.set(0x000000);
        if (topStd) { topStd.emissiveIntensity = 0; topStd.roughness = 0.96; topStd.metalness = 0.05; }
        sideMat.color.set(0x03050a);
        if (sideStd) sideStd.roughness = 0.98;
        // Sink the column so its top sits flush with the floor (y=0)
        mesh.scale.y = SLAB;
        mesh.position.y = -SLAB;
        this.showHoleFx(x, y);
        seenHole.add(x + "," + y);
        this.holeCenters.push({ x: this.worldX(x), z: this.worldZ(y) });
      } else if (tile.kind === TileKind.Scorched) {
        topMat.color.set(0x7a7060);   // ashy grey-brown — light enough to contrast with the obsidian rock
        topStd?.emissive.set(0x1a0800);
        if (topStd) { topStd.emissiveIntensity = 0.2; topStd.roughness = 0.94; topStd.metalness = 0.03; }
        sideMat.color.set(0x3e3830);
        if (sideStd) sideStd.roughness = 0.96;
        mesh.scale.y = SLAB + tile.elevation * ELEV_STEP;
        mesh.position.y = 0;
      } else if (tile.kind === TileKind.Lava) {
        topMat.color.set(0xff5a2a);
        topStd?.emissive.set(0xff2200);
        if (topStd) { topStd.emissiveIntensity = 1.5; topStd.roughness = 0.55; topStd.metalness = 0.0; }
        sideMat.color.set(0x2c0d03);
        if (sideStd) sideStd.roughness = 0.85;
        mesh.scale.y = SLAB + tile.elevation * ELEV_STEP;
        mesh.position.y = 0;
        this.showLavaFx(x, y);
        seenLava.add(x + "," + y);
        this.lavaCenters.push({ x: this.worldX(x), z: this.worldZ(y), y: this.tileTopY(tile.elevation) });
      } else {
        // Normal, wall (tallest) and trench (lowest) are ALL the same soft matte clay —
        // walls are simply scaled taller, trenches simply tinted a deep dark blue-grey.
        const elev = tile.elevation;
        const isTrench = elev <= ELEV_MIN;
        topStd?.emissive.set(0x000000);
        if (topStd) { topStd.emissiveIntensity = 0; topStd.roughness = 0.9; topStd.metalness = 0.05; }
        if (isTrench) {
          topMat.color.set(0x222b3d); // deep dark blue-grey clay (recessed tiles)
        } else {
          // Tint brightens with elevation (elev -1..+2) so tall tiles read as light clay.
          const t = (elev + 2) / 4;
          topMat.color.copy(TINT_LOW).lerp(TINT_HIGH, 0.3 + t * 0.6);
        }
        // Unify the look: sides are the same hue as the top, just a darker shade.
        sideMat.color.copy(topMat.color).multiplyScalar(0.6);
        if (sideStd) sideStd.roughness = 0.92;
        mesh.scale.y = SLAB + elev * ELEV_STEP;
        mesh.position.y = 0;
        // Raised walls get an energised scanline overlay so they read as "active".
        if (!isTrench && elev > 0) { this.showWallFx(x, y); seenWall.add(x + "," + y); }
      }

      // --- transition animation -------------------------------------------------
      // The branches above set the DESIRED column height + lift. Convert them to
      // targets and (after the first sync) restore the animated current pose so the
      // frame loop eases cur → target: walls rise, trenches/holes sink, lava erupts.
      {
        const ud = mesh.userData as { curScaleY: number; curPosY: number; targetScaleY: number; targetPosY: number };
        const desiredScaleY = mesh.scale.y;
        const desiredPosY = mesh.position.y;
        const changed = Math.abs(desiredScaleY - ud.targetScaleY) > 0.02 || Math.abs(desiredPosY - ud.targetPosY) > 0.02;
        ud.targetScaleY = desiredScaleY;
        ud.targetPosY = desiredPosY;
        if (this.firstTileSync) {
          ud.curScaleY = desiredScaleY;
          ud.curPosY = desiredPosY; // snap the initial board, no animation
        } else {
          mesh.scale.y = ud.curScaleY; // animate from where we are now
          mesh.position.y = ud.curPosY;
          if (changed) {
            const wx = this.worldX(x), wz = this.worldZ(y);
            const topNow = ud.curPosY + ud.curScaleY;
            if (tile.kind === TileKind.Lava)        this.spawnTilePuff(wx, wz, desiredPosY + desiredScaleY, 0xff6a2a, 2.8); // erupt
            else if (tile.kind === TileKind.Hole)   this.spawnHoleCollapse(wx, wz);                                         // cave-in: debris + dust
            else if (desiredScaleY > ud.curScaleY)  this.spawnTilePuff(wx, wz, topNow, 0x9aa6b8, 0.7);                      // wall rises
            else                                    this.spawnTilePuff(wx, wz, topNow, 0x8893a4, 0.5);                      // trench sinks
          }
        }
      }

      // Scorched tiles AND lava tiles with an obsidian piece (scorchOnExpire) both render
      // an irregular black rock sitting on the tile surface.
      const needsObsidian = tile.kind === TileKind.Scorched || (tile.kind === TileKind.Lava && tile.scorchOnExpire);
      if (needsObsidian) {
        const key = x + "," + y;
        seenObsidian.add(key);
        if (!this.obsidianPool.has(key)) {
          const mat2 = new THREE.MeshStandardMaterial({
            color: 0x100c1a, metalness: 0.55, roughness: 0.35, // glossy obsidian — reflects scene light against the ash tile
            emissive: new THREE.Color(0x06000e), emissiveIntensity: 0.65,
          });
          const m = new THREE.Mesh(this.makeObsidianGeo(), mat2);
          m.rotation.set(
            (Math.random() - 0.5) * 0.35,
            Math.random() * Math.PI * 2,
            (Math.random() - 0.5) * 0.35,
          );
          this.scene.add(m);
          this.obsidianPool.set(key, m);
        }
        const om = this.obsidianPool.get(key)!;
        om.position.set(this.worldX(x), this.tileTopY(tile.elevation) + 0.17, this.worldZ(y));
        om.visible = true;
      }
    }

    for (const [key, om] of this.obsidianPool) {
      if (!seenObsidian.has(key)) om.visible = false;
    }
    // Hide animated overlays whose tile is no longer that kind (mirrors the obsidian pool).
    for (const [key, e] of this.lavaPool) e.group.visible = seenLava.has(key);
    for (const [key, e] of this.holePool) e.group.visible = seenHole.has(key);
    for (const [key, e] of this.wallPool) e.mesh.visible = seenWall.has(key);
    this.firstTileSync = false; // subsequent syncs animate their transitions
  }

  // --- animated tile-surface FX (lava / hole / wall) — see tileFx.ts ----------

  /** Lazily build (and always show) the molten-surface + heat-haze + bounce-glow overlay
   *  for a lava tile. Pooled by "x,y"; positioned in frame() to track the tile's top. */
  private showLavaFx(x: number, y: number): void {
    const key = x + "," + y;
    let e = this.lavaPool.get(key);
    if (!e) {
      const group = new THREE.Group();
      const surfaceMat = createLavaSurfaceMaterial();
      const surface = new THREE.Mesh(this.fxPlaneGeo, surfaceMat);
      surface.position.y = 0.012;
      surface.renderOrder = 3;
      const hazeMat = createHeatHazeMaterial();
      const haze = new THREE.Mesh(this.fxPlaneGeo, hazeMat);
      haze.position.y = 0.16;
      haze.scale.setScalar(1.05);
      haze.renderOrder = 6;
      // Soft additive orange "bounce" wash that bleeds onto adjacent tiles (matcap tiles are
      // unlit, so a real PointLight wouldn't show — this decal reads regardless of material).
      // Normal blend (not additive): a warm tint reads on the LIGHT clay tiles, where
      // additive orange would just brighten them. The lava's own bloom does the glowing halo.
      const glowMat = new THREE.MeshBasicMaterial({ map: this.glowTex, color: 0xff5418, transparent: true, opacity: 0.0, depthWrite: false, blending: THREE.NormalBlending });
      const glow = new THREE.Mesh(this.fxPlaneGeo, glowMat);
      glow.position.y = 0.02;
      glow.scale.setScalar(2.7);
      glow.renderOrder = 2;
      group.add(glow, surface, haze);
      this.scene.add(group);
      e = { group, surfaceMat, hazeMat, glowMat };
      this.lavaPool.set(key, e);
    }
    e.group.position.set(this.worldX(x), 0, this.worldZ(y));
    e.group.visible = true;
  }

  /** Lazily build (and show) the void-abyss disc + crumbling rim debris for a hole tile. */
  private showHoleFx(x: number, y: number): void {
    const key = x + "," + y;
    let e = this.holePool.get(key);
    if (!e) {
      const group = new THREE.Group();
      const abyssMat = createAbyssMaterial();
      const abyss = new THREE.Mesh(this.fxPlaneGeo, abyssMat);
      abyss.position.y = -0.06;        // recessed below the rim so it reads as a pit
      abyss.scale.setScalar(0.92);
      abyss.renderOrder = 2;
      group.add(abyss);
      // Crumbled rim: a few small dark rocks around the lip.
      const rockMat = new THREE.MeshStandardMaterial({ color: 0x0a0c12, metalness: 0.2, roughness: 0.9 });
      for (let i = 0; i < 7; i++) {
        const a = (i / 7) * Math.PI * 2 + Math.random() * 0.5;
        const r = 0.42 + Math.random() * 0.05;
        const rock = new THREE.Mesh(this.makeObsidianGeo(), rockMat);
        rock.position.set(Math.cos(a) * r, 0.015, Math.sin(a) * r);
        rock.scale.setScalar(0.12 + Math.random() * 0.08);
        rock.rotation.set(Math.random(), Math.random() * Math.PI * 2, Math.random());
        group.add(rock);
      }
      this.scene.add(group);
      e = { group, abyssMat };
      this.holePool.set(key, e);
    }
    e.group.position.set(this.worldX(x), 0, this.worldZ(y));
    e.group.visible = true;
  }

  /** Lazily build (and show) the energised scanline overlay for a raised wall top. */
  private showWallFx(x: number, y: number): void {
    const key = x + "," + y;
    let e = this.wallPool.get(key);
    if (!e) {
      const mat = createWallShimmerMaterial();
      const mesh = new THREE.Mesh(this.fxPlaneGeo, mat);
      mesh.renderOrder = 2;
      this.scene.add(mesh);
      e = { mesh, mat };
      this.wallPool.set(key, e);
    }
    e.mesh.visible = true;
  }

  /** Hole creation (acid): chunks fly inward + a dark dust puff, instead of an instant swap. */
  private spawnHoleCollapse(wx: number, wz: number): void {
    this.spawnTilePuff(wx, wz, 0.05, 0x20242e, -0.4);  // settling dust
    const COUNT = 14;
    const positions = new Float32Array(COUNT * 3);
    const vel = new Float32Array(COUNT * 3);
    for (let i = 0; i < COUNT; i++) {
      const a = Math.random() * Math.PI * 2;
      const r = 0.5 + Math.random() * 0.2;
      positions[i * 3] = wx + Math.cos(a) * r;
      positions[i * 3 + 1] = 0.12 + Math.random() * 0.1;
      positions[i * 3 + 2] = wz + Math.sin(a) * r;
      // Velocity points inward + down — debris tumbling into the pit.
      vel[i * 3] = -Math.cos(a) * (0.7 + Math.random() * 0.5);
      vel[i * 3 + 1] = -0.2 - Math.random() * 0.4;
      vel[i * 3 + 2] = -Math.sin(a) * (0.7 + Math.random() * 0.5);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    const mat = new THREE.PointsMaterial({ size: 0.11, color: 0x14161e, transparent: true, opacity: 0.95, depthWrite: false, sizeAttenuation: true });
    const pts = new THREE.Points(geo, mat);
    pts.renderOrder = 5;
    this.scene.add(pts);
    const LIFE = 0.7; let life = 0;
    this.effects.push({
      update: (dt) => {
        life += dt;
        const arr = geo.attributes.position.array as Float32Array;
        for (let i = 0; i < COUNT; i++) {
          vel[i * 3 + 1] -= 3.2 * dt;
          arr[i * 3] += vel[i * 3] * dt;
          arr[i * 3 + 1] += vel[i * 3 + 1] * dt;
          arr[i * 3 + 2] += vel[i * 3 + 2] * dt;
        }
        geo.attributes.position.needsUpdate = true;
        mat.opacity = 0.95 * (1 - life / LIFE);
        return life < LIFE;
      },
      dispose: () => { this.scene.remove(pts); geo.dispose(); mat.dispose(); },
    });
  }

  /** Animated current top (y) of the tile column at (x,y) — tracks rise/sink/erupt eases. */
  private tileTopAt(x: number, y: number): number {
    const m = this.tileMeshes[y * this.w + x];
    return m ? m.position.y + m.scale.y : 0;
  }

  /** Per-frame driver for the lava / hole / wall overlays + the shared particle systems. */
  private animateTileFx(t: number, dt: number): void {
    for (const [key, e] of this.lavaPool) {
      if (!e.group.visible) continue;
      const ci = key.indexOf(","); const x = +key.slice(0, ci), y = +key.slice(ci + 1);
      e.surfaceMat.uniforms.uTime.value = t;
      e.hazeMat.uniforms.uTime.value = t;
      e.group.position.y = this.tileTopAt(x, y);
      e.glowMat.opacity = 0.30 + 0.08 * Math.sin(t * 1.3); // breathing bounce wash
    }
    for (const [, e] of this.holePool) {
      if (e.group.visible) e.abyssMat.uniforms.uTime.value = t;
    }
    for (const [key, e] of this.wallPool) {
      if (!e.mesh.visible) continue;
      const ci = key.indexOf(","); const x = +key.slice(0, ci), y = +key.slice(ci + 1);
      e.mat.uniforms.uTime.value = t;
      e.mesh.position.set(this.worldX(x), this.tileTopAt(x, y) + 0.013, this.worldZ(y));
    }
    this.updateEmbers(dt);
    this.updateHoleMotes(dt);
  }

  private static readonly EMBER_MAX = 1.7; // ember lifetime ceiling (s)

  /** Rising embers over every lava tile — one shared, recycled particle pool. */
  private updateEmbers(dt: number): void {
    if (!this.embers) {
      const N = 72;
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(N * 3), 3));
      geo.setAttribute("aLife", new THREE.BufferAttribute(new Float32Array(N), 1));
      this.emberVel = new Float32Array(N * 3);
      this.emberLife = new Float32Array(N);
      this.embers = new THREE.Points(geo, createParticleMaterial(0xff7a26, 0.5));
      this.embers.frustumCulled = false;
      this.embers.renderOrder = 6;
      this.scene.add(this.embers);
    }
    const pa = (this.embers.geometry.attributes.position as THREE.BufferAttribute);
    const la = (this.embers.geometry.attributes.aLife as THREE.BufferAttribute);
    const pos = pa.array as Float32Array, lifeN = la.array as Float32Array;
    const MAX = View.EMBER_MAX, centers = this.lavaCenters;
    let anyAlive = false;
    for (let i = 0; i < this.emberLife.length; i++) {
      if (this.emberLife[i] <= 0) {
        if (centers.length === 0) { lifeN[i] = 0; continue; }
        const c = centers[(Math.random() * centers.length) | 0];
        pos[i * 3] = c.x + (Math.random() - 0.5) * 0.7;
        pos[i * 3 + 1] = c.y + 0.05;
        pos[i * 3 + 2] = c.z + (Math.random() - 0.5) * 0.7;
        this.emberVel[i * 3] = (Math.random() - 0.5) * 0.22;
        this.emberVel[i * 3 + 1] = 0.5 + Math.random() * 0.6;
        this.emberVel[i * 3 + 2] = (Math.random() - 0.5) * 0.22;
        this.emberLife[i] = 0.6 + Math.random() * (MAX - 0.6);
      } else {
        this.emberLife[i] -= dt;
        this.emberVel[i * 3 + 1] -= 0.22 * dt;
        pos[i * 3] += this.emberVel[i * 3] * dt;
        pos[i * 3 + 1] += this.emberVel[i * 3 + 1] * dt;
        pos[i * 3 + 2] += this.emberVel[i * 3 + 2] * dt;
      }
      lifeN[i] = Math.max(0, Math.min(1, this.emberLife[i] / MAX));
      if (lifeN[i] > 0) anyAlive = true;
    }
    pa.needsUpdate = true; la.needsUpdate = true;
    this.embers.visible = anyAlive;
  }

  /** Dust motes drifting + falling into hole tiles — shared, recycled particle pool. */
  private updateHoleMotes(dt: number): void {
    if (!this.holeMotes) {
      const N = 40;
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(N * 3), 3));
      geo.setAttribute("aLife", new THREE.BufferAttribute(new Float32Array(N), 1));
      this.holeMoteVel = new Float32Array(N * 3);
      this.holeMoteLife = new Float32Array(N);
      this.holeMotes = new THREE.Points(geo, createParticleMaterial(0x6f86b0, 0.34));
      this.holeMotes.frustumCulled = false;
      this.holeMotes.renderOrder = 6;
      this.scene.add(this.holeMotes);
    }
    const pa = (this.holeMotes.geometry.attributes.position as THREE.BufferAttribute);
    const la = (this.holeMotes.geometry.attributes.aLife as THREE.BufferAttribute);
    const pos = pa.array as Float32Array, lifeN = la.array as Float32Array;
    const MAX = 1.3, centers = this.holeCenters;
    let anyAlive = false;
    for (let i = 0; i < this.holeMoteLife.length; i++) {
      if (this.holeMoteLife[i] <= 0) {
        if (centers.length === 0) { lifeN[i] = 0; continue; }
        const c = centers[(Math.random() * centers.length) | 0];
        const a = Math.random() * Math.PI * 2, r = 0.34 + Math.random() * 0.12;
        pos[i * 3] = c.x + Math.cos(a) * r;
        pos[i * 3 + 1] = 0.22 + Math.random() * 0.1;
        pos[i * 3 + 2] = c.z + Math.sin(a) * r;
        // Drift inward and fall into the pit.
        this.holeMoteVel[i * 3] = -Math.cos(a) * 0.12;
        this.holeMoteVel[i * 3 + 1] = -0.18 - Math.random() * 0.2;
        this.holeMoteVel[i * 3 + 2] = -Math.sin(a) * 0.12;
        this.holeMoteLife[i] = 0.6 + Math.random() * (MAX - 0.6);
      } else {
        this.holeMoteLife[i] -= dt;
        this.holeMoteVel[i * 3 + 1] -= 0.5 * dt;
        pos[i * 3] += this.holeMoteVel[i * 3] * dt;
        pos[i * 3 + 1] += this.holeMoteVel[i * 3 + 1] * dt;
        pos[i * 3 + 2] += this.holeMoteVel[i * 3 + 2] * dt;
      }
      lifeN[i] = Math.max(0, Math.min(1, this.holeMoteLife[i] / MAX));
      if (lifeN[i] > 0) anyAlive = true;
    }
    pa.needsUpdate = true; la.needsUpdate = true;
    this.holeMotes.visible = anyAlive;
  }

  private colorOf(state: ClientGameState, owner: string): string {
    return state.players.find((p) => p.id === owner)?.color ?? "#ffffff";
  }

  private syncPieces(state: ClientGameState): void {
    const seen = new Set<string>();
    for (const p of state.pieces) {
      seen.add(p.id);
      const color = new THREE.Color(this.colorOf(state, p.owner));
      const pv = this.pieceMeshes.get(p.id) ?? this.createPiece(p, color);
      this.updatePiece(pv, p, state, color);
    }
    for (const [id, pv] of this.pieceMeshes) {
      if (!seen.has(id)) {
        this.pieceMeshes.delete(id);
        if (pv.perfectCell) {
          // Perfect form has an extra overlay mesh — tear it down the simple way.
          this.deactivatePerfectPiece(pv);
          this.scene.remove(pv.group);
          for (const m of pv.disposables) m.dispose();
        } else {
          // Captured/removed pieces dissolve (shrink + spin + emissive flash + fade)
          // instead of vanishing — the payoff moment, synced to the capture burst.
          this.dissolvePiece(pv);
        }
      }
    }
  }

  /** Disintegrate a piece on capture: a quick scale-down + upward drift + spin with
   *  an emissive flash and a fade, then dispose. Reads as "destroyed", not "gone". */
  private dissolvePiece(pv: PieceView): void {
    const group = pv.group;
    const mats = pv.disposables;
    const startEmissive = pv.glowMat.emissiveIntensity;
    const baseY = group.position.y;
    const LIFE = 0.42; let life = 0;
    this.effects.push({
      update: (dt) => {
        life += dt; const k = Math.min(1, life / LIFE);
        group.scale.setScalar(Math.max(0.001, 1 - k));
        group.position.y = baseY + k * 0.45;
        group.rotation.y += dt * 7;
        pv.glowMat.emissiveIntensity = startEmissive + Math.sin(k * Math.PI) * 2.5;
        for (const m of mats) (m as THREE.Material & { opacity: number }).opacity = 1 - k;
        return life < LIFE;
      },
      dispose: () => {
        this.scene.remove(group);
        for (const m of pv.disposables) m.dispose();
      },
    });
  }

  private createPiece(p: ClientPiece, color: THREE.Color): PieceView {
    const group = new THREE.Group();
    const cfg = STYLES[this.pieceStyle];

    // Team-colour accent material — the emissive "energy" of the piece. Cinematics
    // (lava heat, capture flip, …) drive this material's colour/emissive, so every
    // style routes its glowing element (lens / gem core / vein) through it.
    const glowMat = new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: PIECE_GLOW * cfg.glowScale, metalness: 0.3, roughness: 0.35, transparent: true, opacity: 1 });

    // Style-specific body + accent + (optional) gimbal rings + fresnel rim shell.
    const { body, core, ringIn, ringOut, rim } = this.buildStyledBody(group, cfg, color, glowMat);
    const rimMat = rim ? (rim.material as THREE.ShaderMaterial) : null;

    // Invisible flat disc — raycast target (works from the top-down camera for any form).
    const hitbox = new THREE.Mesh(
      new THREE.CylinderGeometry(0.5, 0.5, 0.01, 16),
      new THREE.MeshBasicMaterial({ visible: false }),
    );
    hitbox.position.y = 0.055;
    group.add(hitbox);

    // Ground under-glow pool — the single best top-down "whose piece is this?" cue.
    const underglow = this.makeUnderglow(color, cfg);
    group.add(underglow);

    // Orbiting "carry" motes — shown when the piece is holding a consumable power.
    const motes = this.makeMotes(color);
    group.add(motes);

    const halo = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.glowTex, color, transparent: true, opacity: 0.20, depthWrite: false, blending: THREE.AdditiveBlending }));
    halo.scale.setScalar(0.9);
    halo.position.y = 0.06 + cfg.floatY;
    group.add(halo);

    // --- power-up cues (hidden until the flag is set) ---
    // Jump Proof: Droideka-style flow energy shield (pmndrs flow-shield shader, verbatim).
    // Geometry stays the demo's radius-1.8 sphere so every noise/fade scale matches its
    // tuning; we scale + lift the whole group to snugly enclose each piece style. The
    // shield materialises via a noise-dissolve reveal (uReveal 1 → 0) handled in frame().
    const shieldMat = createShieldMaterial();
    applyDroidekaPreset(shieldMat);
    shieldMat.uniforms.uColor.value = color.clone();
    shieldMat.uniforms.uNoiseEdgeColor.value = color.clone();
    const outline = new THREE.Group();
    {
      const shield = new THREE.Mesh(this.shieldGeo, shieldMat);
      shield.renderOrder = 5; // additive transparency draws after the opaque piece
      outline.add(shield);
      // Per-style enclosing sphere: centre on the piece's visual mass, scale to fit snugly.
      const fit = cfg.id === "crystal" ? { cy: 0.36, r: 0.58 }
                : cfg.id === "totem"   ? { cy: 0.42, r: 0.62 }
                : /* coin */             { cy: 0.16, r: 0.52 };
      outline.position.y = fit.cy;
      outline.scale.setScalar(fit.r / 1.8);
    }
    outline.visible = false;
    group.add(outline);

    // Climb Tile: futuristic jet boosters with glowing arc reactor rings.
    const boosters = new THREE.Group();
    {
      const boosterMat = new THREE.MeshStandardMaterial({ color: 0x101520, metalness: 0.94, roughness: 0.12 });
      const reactorMat = new THREE.MeshStandardMaterial({ color: 0xe8f4ff, emissive: 0xe8f4ff, emissiveIntensity: 3.2 });
      const nozzleMat = new THREE.MeshBasicMaterial({ color: 0x55ccff, transparent: true, opacity: 0.9, depthWrite: false, blending: THREE.AdditiveBlending });
      for (const sx of [-1, 1]) {
        const b = new THREE.Mesh(new THREE.CylinderGeometry(0.062, 0.072, 0.26, 14), boosterMat);
        b.position.set(sx * 0.47, 0.07, 0);
        // Arc reactor ring — glowing white band wrapping the cylinder body
        const reactor = new THREE.Mesh(new THREE.TorusGeometry(0.068, 0.012, 8, 32), reactorMat);
        reactor.rotation.x = Math.PI / 2;
        reactor.position.set(sx * 0.47, 0.09, 0);
        // Glowing nozzle exhaust cone at the bottom
        const nozzle = new THREE.Mesh(new THREE.ConeGeometry(0.046, 0.09, 12), nozzleMat);
        nozzle.position.set(sx * 0.47, -0.10, 0);
        nozzle.rotation.x = Math.PI;
        boosters.add(b, reactor, nozzle);
      }
    }
    boosters.visible = false;
    group.add(boosters);

    // Grow Quadradius: a thin antenna with a glowing tip. Built along local +Y from a
    // mount at the group origin, then the whole group is tilted 45° toward the NE so that
    // from the top-down camera it juts out to the top-right (reads as a line, not a dot).
    const antenna = new THREE.Group();
    const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.013, 0.013, 0.44, 8), new THREE.MeshStandardMaterial({ color: 0xb8c4d4, metalness: 0.9, roughness: 0.3 }));
    mast.position.y = 0.22; // base at the group origin, tip end at y≈0.44
    const tip = new THREE.Mesh(new THREE.SphereGeometry(0.055, 12, 12), new THREE.MeshStandardMaterial({ color: 0x6fff9d, emissive: 0x3bff9d, emissiveIntensity: 2.2 }));
    tip.position.y = 0.47;
    antenna.add(mast, tip);
    antenna.position.y = 0.12; // mount just above the piece body
    // Tilt 45° from vertical toward NE (+X, −Z). dir = (sin45·NE) + (cos45·up), |dir| = 1.
    antenna.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(0.5, Math.SQRT1_2, -0.5));
    antenna.visible = false;
    group.add(antenna);

    // Diagonal movement indicator: 4 small metallic lens bumps at 45° corners.
    // Hidden until the piece gains the Diagonal Move power-up (cueDiagonal).
    const eyes = new THREE.Group();
    const eyeMat = new THREE.MeshStandardMaterial({ color: 0x9ab8d0, metalness: 0.85, roughness: 0.2 });
    const eyeGeo = new THREE.SphereGeometry(0.07, 8, 6);
    for (let i = 0; i < 4; i++) {
      const a = Math.PI / 4 + i * (Math.PI / 2);
      const eye = new THREE.Mesh(eyeGeo, eyeMat);
      eye.position.set(Math.cos(a) * 0.42, 0.11, Math.sin(a) * 0.42);
      eye.scale.y = 0.55;
      eyes.add(eye);
    }
    eyes.visible = false;
    group.add(eyes);

    // Spyware: container for little colored "you've been bugged" stars.
    const stars = new THREE.Group();
    stars.position.y = 0.3;
    group.add(stars);

    // EMP: electrical spark arcs (positions randomized per-frame while disabled).
    const sparkGeo = new THREE.BufferGeometry();
    sparkGeo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(6 * 2 * 3), 3));
    const sparks = new THREE.LineSegments(
      sparkGeo,
      new THREE.LineBasicMaterial({ color: 0xaff0ff, transparent: true, opacity: 0.95, depthWrite: false, blending: THREE.AdditiveBlending }),
    );
    sparks.visible = false;
    group.add(sparks);

    // Double-turn "2×" badge — sits top-right of the piece, driven by bonusMoves state.
    const doubleTurnLabel = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.twoxTex, transparent: true, depthWrite: false }));
    doubleTurnLabel.scale.setScalar(0.38);
    doubleTurnLabel.position.set(0.3, 0.46, 0);
    doubleTurnLabel.visible = false;
    group.add(doubleTurnLabel);

    const disposables: THREE.Material[] = [
      glowMat, body.material as THREE.Material, halo.material as THREE.Material, underglow.material as THREE.Material,
    ];
    if (rimMat) disposables.push(rimMat);
    disposables.push(shieldMat);
    for (const m of motes.children) disposables.push((m as THREE.Sprite).material as THREE.Material);

    const pv: PieceView = {
      group, body, hitbox, core, ringIn, ringOut, halo, glowMat,
      cfg, underglow, rim, rimMat, motes, usesRings: cfg.usesRings, bobApplied: 0, ownerTurn: false, disposables,
      outline, shieldMat, shieldVisible: false, shieldReveal: 1, boosters, antenna, eyes, stars, sparks, doubleTurnLabel,
      disabled: false, perfectCell: false, perfectOverlay: null, lightningLines: null, target: new THREE.Vector3(),
    };
    group.position.set(this.worldX(p.x), this.pieceY(p), this.worldZ(p.y));
    pv.target.copy(group.position);
    this.scene.add(group);
    this.pieceMeshes.set(p.id, pv);
    return pv;
  }

  /** Build the body/accent meshes for one art direction and parent them to `group`.
   *  Always returns body/core/ringIn/ringOut ( rings may be hidden) so the perfect-piece
   *  transform and the cinematics that toggle them keep working across every style. */
  private buildStyledBody(
    group: THREE.Group, cfg: StyleConfig, color: THREE.Color, glowMat: THREE.MeshStandardMaterial,
  ): { body: THREE.Mesh; core: THREE.Mesh; ringIn: THREE.Mesh; ringOut: THREE.Mesh; rim: THREE.Mesh | null } {
    const anodize = (hex: number, amt: number) => new THREE.Color(hex).lerp(color, amt);
    let body: THREE.Mesh, core: THREE.Mesh, rim: THREE.Mesh | null = null;
    let ringIn: THREE.Mesh, ringOut: THREE.Mesh;

    if (cfg.id === "crystal") {
      // Hover Crystal — a levitating faceted gem that IS the team colour.
      const shellMat = new THREE.MeshStandardMaterial({
        color: color.clone().multiplyScalar(0.85), emissive: color, emissiveIntensity: 0.25,
        metalness: 0.1, roughness: 0.12, transparent: true, opacity: 0.5, envMapIntensity: 1.5,
      });
      body = new THREE.Mesh(this.crystalShellGeo, shellMat);
      body.position.y = cfg.floatY;
      core = new THREE.Mesh(this.crystalCoreGeo, glowMat);
      core.position.y = cfg.floatY;
      ringIn = new THREE.Mesh(this.ringInGeo, glowMat); ringIn.visible = false;
      ringOut = new THREE.Mesh(this.ringOutGeo, glowMat); ringOut.visible = false;
      rim = new THREE.Mesh(this.crystalShellGeo, this.makeFresnelMaterial(color, cfg.rim, 2.0));
      rim.position.y = cfg.floatY; rim.scale.setScalar(1.07);
    } else if (cfg.id === "totem") {
      // Obsidian Totem — a carved monolith with a glowing team-colour vein + cap.
      // Dark, low-env so it reads as obsidian (not sandstone) under the bright skybox;
      // a touch of team tint keeps the body itself identifiable.
      const stoneMat = new THREE.MeshStandardMaterial({
        color: anodize(0x09080f, 0.14), metalness: 0.2, roughness: 0.62, envMapIntensity: 0.3, transparent: true, opacity: 1,
      });
      body = new THREE.Mesh(this.totemBodyGeo, stoneMat);
      const vein = new THREE.Mesh(this.totemVeinGeo, glowMat); // child → inherits body visibility
      body.add(vein);
      core = new THREE.Mesh(this.totemCapGeo, glowMat); // the glowing capstone = the accent ref
      ringIn = new THREE.Mesh(this.ringInGeo, glowMat); ringIn.visible = false;
      ringOut = new THREE.Mesh(this.ringOutGeo, glowMat); ringOut.visible = false;
      rim = new THREE.Mesh(this.totemBodyGeo, this.makeFresnelMaterial(color, cfg.rim, 1.1));
    } else {
      // Reactor Coin v2 — tiered metal puck, clearcoat + anodized toward the team hue.
      const bodyMat = this.coinMatcap
        ? this.coinMatcap.clone()
        : new THREE.MeshStandardMaterial({ color: anodize(0x232a36, 0.10), metalness: 0.9, roughness: 0.34, envMapIntensity: 1.1, transparent: true, opacity: 1 });
      if (bodyMat instanceof THREE.MeshMatcapMaterial) bodyMat.color = anodize(0xcfd6e0, 0.16);
      bodyMat.transparent = true; bodyMat.opacity = 1;
      body = new THREE.Mesh(this.coinBodyGeo, bodyMat);
      const tier = new THREE.Mesh(this.coinTierGeo, bodyMat); // shares bodyMat → anodizes together
      tier.position.y = 0.085; body.add(tier);
      core = new THREE.Mesh(this.coinLensGeo, glowMat); core.position.y = 0.075;
      ringIn = new THREE.Mesh(this.gimbalInGeo, glowMat); ringIn.position.y = 0.11; ringIn.rotation.x = Math.PI / 2.4;
      ringOut = new THREE.Mesh(this.gimbalOutGeo, glowMat); ringOut.position.y = 0.11; ringOut.rotation.x = Math.PI / 1.8; ringOut.rotation.z = 0.5;
      rim = new THREE.Mesh(this.coinBodyGeo, this.makeFresnelMaterial(color, cfg.rim, 1.4));
    }

    body.castShadow = true; body.receiveShadow = true;
    if (rim) { rim.position.y = body.position.y; rim.scale.multiplyScalar(1.0); group.add(rim); }
    group.add(body, core, ringIn, ringOut);
    return { body, core, ringIn, ringOut, rim };
  }

  /** Additive fresnel "rim shell": a copy of the body silhouette that glows the team
   *  colour at grazing angles, tracing the piece's edge from any view. */
  private makeFresnelMaterial(color: THREE.Color, strength: number, power: number): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
      uniforms: { uColor: { value: color.clone() }, uPower: { value: power }, uStrength: { value: strength } },
      vertexShader: `
        varying vec3 vN; varying vec3 vV;
        void main() {
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          vN = normalize(normalMatrix * normal);
          vV = normalize(-mv.xyz);
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: `
        uniform vec3 uColor; uniform float uPower; uniform float uStrength;
        varying vec3 vN; varying vec3 vV;
        void main() {
          float f = pow(1.0 - abs(dot(normalize(vN), normalize(vV))), uPower);
          gl_FragColor = vec4(uColor * f * uStrength, f);
        }`,
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    });
  }

  /** Soft team-colour disc projected onto the tile under the piece (top-down ID). */
  private makeUnderglow(color: THREE.Color, cfg: StyleConfig): THREE.Mesh {
    const mat = new THREE.MeshBasicMaterial({
      map: this.glowTex, color, transparent: true, opacity: cfg.underglow,
      depthWrite: false, blending: THREE.AdditiveBlending,
    });
    const m = new THREE.Mesh(this.underglowGeo, mat);
    m.rotation.x = -Math.PI / 2;
    m.scale.setScalar(cfg.underglowScale);
    m.position.y = -PIECE_LIFT + 0.012; // sit just above the tile face
    m.renderOrder = 2;
    return m;
  }

  /** Three small additive satellites that orbit a loaded piece (carry indicator). */
  private makeMotes(color: THREE.Color): THREE.Group {
    const g = new THREE.Group();
    for (let i = 0; i < 3; i++) {
      const s = new THREE.Sprite(new THREE.SpriteMaterial({
        map: this.glowTex, color, transparent: true, opacity: 0.9, depthWrite: false, blending: THREE.AdditiveBlending,
      }));
      s.scale.setScalar(0.14);
      s.userData.phase = (i / 3) * Math.PI * 2;
      g.add(s);
    }
    g.position.y = 0.12;
    g.visible = false;
    return g;
  }

  // --- admin: switch the piece art direction at runtime ---------------------
  /** Current art direction id. */
  pieceStyleId(): PieceStyle { return this.pieceStyle; }

  /** Swap the piece look (admin-only). Persists and rebuilds every live piece. */
  setPieceStyle(style: PieceStyle): void {
    if (style === this.pieceStyle) return;
    this.pieceStyle = style;
    try { localStorage.setItem("qr.pieceStyle", style); } catch { /* ignore */ }
    this.rebuildPieces();
  }

  /** Tear down + recreate all piece views in the current style (used on restyle). */
  private rebuildPieces(): void {
    for (const [, pv] of this.pieceMeshes) {
      if (pv.perfectCell) this.deactivatePerfectPiece(pv);
      this.scene.remove(pv.group);
      for (const m of pv.disposables) m.dispose();
    }
    this.pieceMeshes.clear();
    this.prevFlags.clear();
    if (this.state) this.syncPieces(this.state);
  }

  private pieceY(p: ClientPiece): number {
    const elev = this.state?.tiles[p.y * (this.w || 1) + p.x]?.elevation ?? 0;
    return this.tileTopY(elev) + PIECE_LIFT;
  }

  private updatePiece(pv: PieceView, p: ClientPiece, state: ClientGameState, color: THREE.Color): void {
    const elev = state.tiles[p.y * state.width + p.x]?.elevation ?? 0;
    pv.target.set(this.worldX(p.x), this.tileTopY(elev) + PIECE_LIFT, this.worldZ(p.y));
    pv.halo.visible = false;
    const moteCount = Math.min(p.powers?.length ?? p.powersCount ?? 0, 3);
    pv.motes.visible = moteCount > 0;
    pv.motes.children.forEach((c, i) => { c.visible = i < moteCount; });
    // EMP-disabled: power OFF (no glow) + electrical sparks, but keep the team
    // color so it's clearly the same piece — just broken/stunned.
    pv.disabled = !!p.disabled;
    pv.glowMat.color.copy(color);
    pv.glowMat.emissive.copy(color);
    pv.glowMat.emissiveIntensity = p.disabled ? 0 : PIECE_GLOW * pv.cfg.glowScale;
    if (!p.disabled) pv.sparks.visible = false;

    // Art-direction follow-through: under-glow pool + fresnel rim + carry motes all
    // track the team colour; under-glow brightens on the owner's turn (see frame()).
    (pv.underglow.material as THREE.MeshBasicMaterial).color.copy(color);
    if (pv.rimMat) pv.rimMat.uniforms.uColor.value.copy(color);
    pv.ownerTurn = state.phase === "playing" && p.owner === state.currentPlayerId;
    for (const m of pv.motes.children) ((m as THREE.Sprite).material as THREE.SpriteMaterial).color.copy(color);

    // Own invisible pieces render translucent so you know they're hidden from foes.
    const invis = p.owner === state.youId && !!p.invisible;
    const bodyMat = pv.body.material as THREE.MeshStandardMaterial;
    bodyMat.opacity = invis ? 0.4 : 1;
    pv.glowMat.opacity = invis ? 0.5 : 1;

    // Perfect Piece: all four permanent flags active simultaneously.
    const isPerfect = !!p.cueJumpProof && !!p.cueClimb && !!p.cueDiagonal && (p.cueGrow ?? 0) > 0;
    if (isPerfect !== pv.perfectCell) {
      pv.perfectCell = isPerfect;
      if (isPerfect) {
        this.activatePerfectPiece(pv, color);
      } else {
        this.deactivatePerfectPiece(pv);
      }
    }
    if (isPerfect) {
      // Suppress the standard carries-power halo + motes — Cell's glow is the lightning
      pv.halo.visible = false;
      pv.motes.visible = false;
      // Keep lightning in team color each frame
      const lm = pv.lightningLines?.material as THREE.LineBasicMaterial | undefined;
      if (lm) lm.color.copy(color);
    }

    // Public power-up cues — hidden when in Perfect Piece state (Cell face replaces them).
    // The shield's actual mesh visibility is driven by the dissolve in frame(); here we
    // only set the target so it materialises in / dissolves out smoothly.
    pv.shieldVisible = !isPerfect && !!p.cueJumpProof;
    if (!isPerfect) {
      pv.boosters.visible = !!p.cueClimb;
      pv.eyes.visible = !!p.cueDiagonal;
    }
    const grow = p.cueGrow ?? 0;
    if (!isPerfect) {
      pv.antenna.visible = grow > 0;
      if (grow > 0) pv.antenna.scale.setScalar(1.2 + (grow - 1) * 0.5);
    }
    this.syncStars(pv, p.bugged ?? [], state);

    // "2×" label: visible only on the exact piece that activated Double Turn.
    pv.doubleTurnLabel.visible = (state.bonusMoves ?? 0) > 0 && p.id === this.doubleTurnPieceId;

    // Detect newly gained permanent flags → play acquisition animation.
    const pf = this.prevFlags.get(p.id) ?? { outline: false, boosters: false, eyes: false, grow: 0 };
    if (!!p.cueJumpProof && !pf.outline) this.playPickupAnim(pv, "outline");
    if (!!p.cueClimb    && !pf.boosters) this.playPickupAnim(pv, "boosters");
    if (!!p.cueDiagonal && !pf.eyes)    this.playPickupAnim(pv, "eyes");
    if (grow > pf.grow)                  this.playPickupAnim(pv, "antenna");
    this.prevFlags.set(p.id, { outline: !!p.cueJumpProof, boosters: !!p.cueClimb, eyes: !!p.cueDiagonal, grow });
  }

  /** Spyware: render a matte dark-green star per spy. Flat mesh so it casts a shadow. */
  private syncStars(pv: PieceView, bugged: string[], state: ClientGameState): void {
    while (pv.stars.children.length > bugged.length) {
      const last = pv.stars.children[pv.stars.children.length - 1] as THREE.Mesh;
      pv.stars.remove(last);
      (last.material as THREE.MeshStandardMaterial).dispose();
    }
    bugged.forEach((spyId, i) => {
      const spyColor = state.players.find((p) => p.id === spyId)?.color ?? "#1d7a1d";
      let star = pv.stars.children[i] as THREE.Mesh | undefined;
      if (!star) {
        const mat = new THREE.MeshStandardMaterial({
          map: this.starTex,
          transparent: true,
          alphaTest: 0.4,
          color: new THREE.Color(spyColor),
          roughness: 1.0,
          metalness: 0.0,
          side: THREE.DoubleSide,
          depthWrite: false,
        });
        star = new THREE.Mesh(new THREE.PlaneGeometry(0.24, 0.24), mat);
        star.rotation.x = -Math.PI / 2;
        star.castShadow = true;
        pv.stars.add(star);
      }
      star.position.set((i - (bugged.length - 1) / 2) * 0.27, 0, 0);
    });
  }

  private syncOrbs(state: ClientGameState): void {
    const seen = new Set<string>();
    for (const orb of state.orbs) {
      seen.add(orb.id);
      let s = this.orbMeshes.get(orb.id);
      if (!s) {
        s = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.glowTex, color: 0xffe49a, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
        s.scale.setScalar(0.7);
        this.scene.add(s);
        this.orbMeshes.set(orb.id, s);
      }
      const elev = state.tiles[orb.y * state.width + orb.x]?.elevation ?? 0;
      s.position.set(this.worldX(orb.x), this.tileTopY(elev) + 0.26, this.worldZ(orb.y));
    }
    for (const [id, s] of this.orbMeshes) {
      if (!seen.has(id)) {
        this.scene.remove(s);
        this.orbMeshes.delete(id);
      }
    }
  }

  // --- highlights + selection ----------------------------------------------
  setHighlights(items: Highlight[]): void {
    while (this.highlightPool.length < items.length) {
      // Opacity kept low so the additive plane reads as a soft tint on the tile
      // rather than a hot emitter the bloom pass blows out into a strong glow.
      const m = new THREE.Mesh(
        new THREE.PlaneGeometry(TILE * 0.94, TILE * 0.94),
        new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.26, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false }),
      );
      m.rotation.x = -Math.PI / 2;
      m.visible = false;
      this.scene.add(m);
      this.highlightPool.push(m);
    }
    this.highlightPool.forEach((m, i) => {
      const item = items[i];
      if (!item || !this.state) {
        m.visible = false;
        return;
      }
      const elev = this.state.tiles[item.y * this.state.width + item.x]?.elevation ?? 0;
      m.position.set(this.worldX(item.x), this.tileTopY(elev) + 0.05, this.worldZ(item.y));
      (m.material as THREE.MeshBasicMaterial).color.setHex(item.color);
      m.visible = true;
    });
  }

  setSelection(pieceId: string | null): void {
    const pv = pieceId ? this.pieceMeshes.get(pieceId) : null;
    if (pv) {
      this.selectionRing.visible = true;
      this.selectionRing.position.copy(pv.group.position);
      this.selectionRing.position.y += 0.02;
    } else {
      this.selectionRing.visible = false;
    }
  }

  /** Shared (everyone-sees) selection — a white square on the spotlighted piece's
   *  tile, driven by state.selectedPieceId. Falls back to hidden if the piece isn't
   *  visible to this client (e.g. an invisible enemy piece). */
  setSharedSelection(pieceId: string | null): void {
    const p = pieceId && this.state ? this.state.pieces.find((q) => q.id === pieceId) : null;
    if (!p || !this.state) {
      this.sharedSelectionOutline.visible = false;
      return;
    }
    const elev = this.state.tiles[p.y * this.state.width + p.x]?.elevation ?? 0;
    this.sharedSelectionOutline.position.set(this.worldX(p.x), this.tileTopY(elev) + 0.07, this.worldZ(p.y));
    this.sharedSelectionOutline.visible = true;
  }

  setHover(pick: PickResult | null): void {
    if (pick && this.state) {
      const elev = this.state.tiles[pick.y * this.state.width + pick.x]?.elevation ?? 0;
      this.hoverRing.visible = true;
      this.hoverRing.position.set(this.worldX(pick.x), this.tileTopY(elev) + 0.03, this.worldZ(pick.y));
    } else {
      this.hoverRing.visible = false;
    }
  }

  // --- picking --------------------------------------------------------------
  pick(clientX: number, clientY: number): PickResult | null {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(ndc, this.camera);
    const pieceObjs = [...this.pieceMeshes.entries()].map(([id, pv]) => {
      pv.hitbox.userData.pieceId = id;
      return pv.hitbox;
    });
    const pieceHit = this.raycaster.intersectObjects(pieceObjs, false)[0];
    if (pieceHit) {
      const id = (pieceHit.object as THREE.Mesh).userData.pieceId as string;
      const p = this.state?.pieces.find((q) => q.id === id);
      if (p) return { x: p.x, y: p.y, pieceId: id };
    }
    const tileHit = this.raycaster.intersectObjects(this.tileMeshes, false)[0];
    if (tileHit) {
      const { x, y } = tileHit.object.userData as { x: number; y: number };
      return { x, y };
    }
    return null;
  }

  // --- loop -----------------------------------------------------------------
  private frame(): void {
    const realDt = Math.min(this.clock.getDelta(), 0.05);
    const dt = realDt;
    const t = this.clock.elapsedTime;
    this.updateDust(dt);
    const idle = this.effects.length === 0; // cinematics own glowMat while running
    for (const pv of this.pieceMeshes.values()) {
      const cfg = pv.cfg;
      pv.group.position.lerp(pv.target, 1 - Math.pow(0.0015, dt));

      // Body motion: coin spins its gimbal rings; crystal slow-spins the whole gem.
      if (cfg.spin) {
        pv.body.rotation.y += dt * cfg.spin;
        pv.core.rotation.y -= dt * cfg.spin * 0.6;
        if (pv.rim) pv.rim.rotation.y = pv.body.rotation.y;
      }
      if (pv.usesRings) {
        pv.ringOut.rotation.z += dt * 0.6;
        pv.ringIn.rotation.z -= dt * 0.9;
        pv.ringIn.rotation.y += dt * 0.5;
      }

      if (idle && !pv.perfectCell && !pv.disabled) {
        pv.glowMat.emissiveIntensity = PIECE_GLOW * cfg.glowScale;
      }

      // Under-glow pool: static pool, brighter on the owner's turn.
      const ugMat = pv.underglow.material as THREE.MeshBasicMaterial;
      ugMat.opacity = cfg.underglow * (pv.ownerTurn ? 1.7 : 1.0);

      if (pv.motes.visible) {
        const R = 0.38, SPD = 1.4;
        for (const child of pv.motes.children) {
          const phase = (child.userData.phase as number) + t * SPD;
          child.position.set(Math.cos(phase) * R, 0, Math.sin(phase) * R);
        }
      }

      // Jump-proof shield dissolve: ease uReveal toward 0 (formed) / 1 (gone), demo-style.
      if (pv.shieldMat) {
        const target = pv.shieldVisible ? 0 : 1;
        pv.shieldReveal += (target - pv.shieldReveal) * (1 - Math.exp(-1.5 * dt));
        if (pv.shieldVisible && pv.shieldReveal < 0.005) pv.shieldReveal = 0;
        if (!pv.shieldVisible && pv.shieldReveal > 0.995) pv.shieldReveal = 1;
        pv.outline.visible = pv.shieldReveal < 1;
        if (pv.outline.visible) {
          pv.shieldMat.uniforms.uReveal.value = pv.shieldReveal;
          pv.shieldMat.uniforms.uTime.value = t;
        }
      }
      if (pv.disabled) this.animateSparks(pv);
      if (pv.perfectCell) this.animatePerfectLightning(pv, t);
    }
    // Ease tile columns toward their target height/lift — rise/sink/erupt transitions.
    const tileEase = 1 - Math.pow(0.004, dt);
    for (const mesh of this.tileMeshes) {
      const ud = mesh.userData as { curScaleY: number; curPosY: number; targetScaleY: number; targetPosY: number };
      if (ud.targetScaleY === undefined) continue;
      if (Math.abs(ud.curScaleY - ud.targetScaleY) > 1e-4 || Math.abs(ud.curPosY - ud.targetPosY) > 1e-4) {
        ud.curScaleY += (ud.targetScaleY - ud.curScaleY) * tileEase;
        ud.curPosY += (ud.targetPosY - ud.curPosY) * tileEase;
        mesh.scale.y = ud.curScaleY;
        mesh.position.y = ud.curPosY;
      }
    }
    this.animateTileFx(t, dt);
    for (const s of this.orbMeshes.values()) s.scale.setScalar(0.62 + Math.sin(t * 4 + s.position.x) * 0.1);
    this.selectionRing.rotation.z += dt * 1.6;
    if (this.sharedSelectionOutline.visible) {
      (this.sharedSelectionOutline.material as THREE.LineBasicMaterial).opacity = 0.7 + Math.sin(t * 5) * 0.3;
    }
    if (this.effects.length)
      this.effects = this.effects.filter((e) => { const a = e.update(dt); if (!a) e.dispose(); return a; });
    this.composer.render();
  }

  // --- capture burst ---------------------------------------------------------

  /** A short particle puff + a rising "soul wisp" in the victim's colour at a tile.
   *  Fired on every capture so even a plain take reads with a little flourish. */
  spawnCaptureBurst(x: number, y: number, colorHex: string): void {
    if (!this.state) return;
    const elev = this.state.tiles[y * this.state.width + x]?.elevation ?? 0;
    const cx = this.worldX(x), cy = this.tileTopY(elev) + 0.14, cz = this.worldZ(y);
    const color = new THREE.Color(colorHex);

    // Impact shockwave ring on the tile — the ground-level punch of the capture.
    this.spawnShockwave(x, y, colorHex);

    const COUNT = 22;
    const positions = new Float32Array(COUNT * 3);
    const vel = new Float32Array(COUNT * 3);
    for (let i = 0; i < COUNT; i++) {
      positions[i * 3] = cx; positions[i * 3 + 1] = cy; positions[i * 3 + 2] = cz;
      const ang = Math.random() * Math.PI * 2;
      const spd = 0.4 + Math.random() * 1.1;
      vel[i * 3] = Math.cos(ang) * spd;
      vel[i * 3 + 1] = 1.4 + Math.random() * 2.2;
      vel[i * 3 + 2] = Math.sin(ang) * spd;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    const mat = new THREE.PointsMaterial({ size: 0.17, map: this.glowTex, color, transparent: true, opacity: 1, depthWrite: false, blending: THREE.AdditiveBlending, sizeAttenuation: true });
    const pts = new THREE.Points(geo, mat);
    pts.renderOrder = 6;
    this.scene.add(pts);

    const wisp = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.glowTex, color, transparent: true, opacity: 0.85, depthWrite: false, blending: THREE.AdditiveBlending }));
    wisp.scale.setScalar(0.55);
    wisp.position.set(cx, cy, cz);
    this.scene.add(wisp);

    const LIFE = 0.85;
    let life = 0;
    this.effects.push({
      update: (dt) => {
        life += dt;
        const k = Math.min(1, life / LIFE);
        const arr = geo.attributes.position.array as Float32Array;
        for (let i = 0; i < COUNT; i++) {
          vel[i * 3 + 1] -= 5.0 * dt; // gravity
          arr[i * 3] += vel[i * 3] * dt;
          arr[i * 3 + 1] += vel[i * 3 + 1] * dt;
          arr[i * 3 + 2] += vel[i * 3 + 2] * dt;
        }
        geo.attributes.position.needsUpdate = true;
        mat.opacity = 1 - k;
        mat.size = 0.17 * (1 - 0.45 * k);
        wisp.position.y += 1.7 * dt;
        wisp.scale.setScalar(0.55 + k * 0.8);
        (wisp.material as THREE.SpriteMaterial).opacity = Math.max(0, 0.85 * (1 - k * 1.15));
        return life < LIFE;
      },
      dispose: () => {
        this.scene.remove(pts); geo.dispose(); mat.dispose();
        this.scene.remove(wisp); (wisp.material as THREE.SpriteMaterial).dispose();
      },
    });
  }

  /** A small puff of particles at a tile, used when a tile transitions state
   *  (wall rises / trench sinks / lava erupts / hole caves in). `rise` drives the
   *  upward velocity — positive embers/dust float up, negative debris falls in. */
  private spawnTilePuff(wx: number, wz: number, topY: number, colorHex: number, rise: number): void {
    const COUNT = 12;
    const positions = new Float32Array(COUNT * 3);
    const vel = new Float32Array(COUNT * 3);
    for (let i = 0; i < COUNT; i++) {
      positions[i * 3] = wx + (Math.random() - 0.5) * 0.7;
      positions[i * 3 + 1] = topY + 0.04;
      positions[i * 3 + 2] = wz + (Math.random() - 0.5) * 0.7;
      const ang = Math.random() * Math.PI * 2;
      const spd = 0.25 + Math.random() * 0.6;
      vel[i * 3] = Math.cos(ang) * spd;
      vel[i * 3 + 1] = rise * (0.5 + Math.random());
      vel[i * 3 + 2] = Math.sin(ang) * spd;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    const additive = rise > 0.5; // embers glow; dust/debris is opaque
    const mat = new THREE.PointsMaterial({
      size: 0.15, map: this.glowTex, color: new THREE.Color(colorHex), transparent: true,
      opacity: 0.85, depthWrite: false, blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending, sizeAttenuation: true,
    });
    const pts = new THREE.Points(geo, mat);
    pts.renderOrder = 5;
    this.scene.add(pts);
    const LIFE = 0.6; let life = 0;
    this.effects.push({
      update: (dt) => {
        life += dt; const k = Math.min(1, life / LIFE);
        const arr = geo.attributes.position.array as Float32Array;
        for (let i = 0; i < COUNT; i++) {
          vel[i * 3 + 1] -= 2.8 * dt; // gravity
          arr[i * 3] += vel[i * 3] * dt;
          arr[i * 3 + 1] += vel[i * 3 + 1] * dt;
          arr[i * 3 + 2] += vel[i * 3 + 2] * dt;
        }
        geo.attributes.position.needsUpdate = true;
        mat.opacity = 0.85 * (1 - k);
        return life < LIFE;
      },
      dispose: () => { this.scene.remove(pts); geo.dispose(); mat.dispose(); },
    });
  }

  /** An expanding flat ring on the tile top — the impact shockwave of a capture. */
  private spawnShockwave(x: number, y: number, colorHex: string): void {
    if (!this.state) return;
    const elev = this.state.tiles[y * this.state.width + x]?.elevation ?? 0;
    const cx = this.worldX(x), cy = this.tileTopY(elev) + 0.05, cz = this.worldZ(y);
    const geo = new THREE.RingGeometry(0.12, 0.2, 40);
    const mat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(colorHex), transparent: true, opacity: 0.9,
      depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
    });
    const ring = new THREE.Mesh(geo, mat);
    ring.rotation.x = -Math.PI / 2;
    ring.position.set(cx, cy, cz);
    ring.renderOrder = 5;
    this.scene.add(ring);
    const LIFE = 0.5; let life = 0;
    this.effects.push({
      update: (dt) => {
        life += dt; const k = Math.min(1, life / LIFE);
        const s = 0.4 + k * 2.8;
        ring.scale.set(s, s, s);
        mat.opacity = 0.9 * (1 - k);
        return life < LIFE;
      },
      dispose: () => { this.scene.remove(ring); geo.dispose(); mat.dispose(); },
    });
  }

  // --- Perfect Piece: Cell-face embossed tile + crackling team-color lightning --

  private activatePerfectPiece(pv: PieceView, color: THREE.Color): void {
    this.onCue?.("perfect_form");
    // Hide standard reactor housing — Cell's face tile takes over visually.
    pv.body.visible = false;
    pv.core.visible = false;
    pv.ringIn.visible = false;
    pv.ringOut.visible = false;
    if (pv.rim) pv.rim.visible = false;
    pv.motes.visible = false;
    pv.outline.visible = false;
    pv.boosters.visible = false;
    pv.eyes.visible = false;
    pv.antenna.visible = false;
    pv.halo.visible = false;

    // Embossed face mesh (needs texture — deferred if still loading)
    if (this.perfectCellTex) this.applyPerfectOverlay(pv, color);

    // Crackling lightning arcs: 8 bolts × 5 segments × 2 endpoints
    const NUM_BOLTS = 8, SEGS = 5;
    const lightGeo = new THREE.BufferGeometry();
    lightGeo.setAttribute(
      "position",
      new THREE.BufferAttribute(new Float32Array(NUM_BOLTS * SEGS * 2 * 3), 3),
    );
    const lightMat = new THREE.LineBasicMaterial({
      color: color.clone(),
      transparent: true, opacity: 0.92,
      depthWrite: false, blending: THREE.AdditiveBlending,
    });
    const lines = new THREE.LineSegments(lightGeo, lightMat);
    pv.group.add(lines);
    pv.lightningLines = lines;
  }

  /** Build a SOLID, opaque tile: a dark team-tinted panel with Cell's line-art
   *  rendered as bright glowing team-colored engraving. Solid backing is what makes
   *  the portrait readable (transparent line-art just looks like floating scribbles). */
  private makeCellColorTex(color: THREE.Color): THREE.CanvasTexture {
    const src = this.perfectCellTex!;
    const img = src.image as HTMLImageElement;
    const W = img.naturalWidth || img.width || 512;
    const H = img.naturalHeight || img.height || 512;
    const cv = document.createElement("canvas");
    cv.width = W; cv.height = H;
    const ctx = cv.getContext("2d")!;
    ctx.drawImage(img, 0, 0, W, H);

    try {
      const id = ctx.getImageData(0, 0, W, H);
      const d = id.data;
      const cr = color.r, cg = color.g, cb = color.b;
      // Panel base: very dark, faintly team-tinted slate (the "tile" behind the ink).
      const baseR = cr * 0.10 + 0.02, baseG = cg * 0.10 + 0.02, baseB = cb * 0.10 + 0.03;
      for (let i = 0; i < d.length; i += 4) {
        const lum = d[i] * 0.299 / 255 + d[i + 1] * 0.587 / 255 + d[i + 2] * 0.114 / 255;
        const ink = Math.pow(1 - lum, 0.75); // 0 = panel, 1 = solid ink line
        // Lerp dark panel → bright team color by ink amount. Fully opaque.
        d[i]     = Math.round((baseR + (cr - baseR) * ink) * 255);
        d[i + 1] = Math.round((baseG + (cg - baseG) * ink) * 255);
        d[i + 2] = Math.round((baseB + (cb - baseB) * ink) * 255);
        d[i + 3] = 255;
      }
      ctx.putImageData(id, 0, 0);
    } catch {
      // Cross-origin fallback — still shows the drawn image, just not re-colorised
    }

    const tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.anisotropy = 16;
    tex.generateMipmaps = true;
    return tex;
  }

  /** Smooth, blurred grayscale height map for the carved relief. Blurring merges
   *  fine cross-hatching into smooth tone so the emboss reads as a bas-relief
   *  instead of a field of jagged per-pixel spikes. */
  private makeCellDispTex(): THREE.CanvasTexture {
    const src = this.perfectCellTex!;
    const img = src.image as HTMLImageElement;
    const W = img.naturalWidth || img.width || 512;
    const H = img.naturalHeight || img.height || 512;
    const cv = document.createElement("canvas");
    cv.width = W; cv.height = H;
    const ctx = cv.getContext("2d")!;
    ctx.filter = `blur(${Math.max(1, Math.round(W / 180))}px)`; // soften the line work
    ctx.drawImage(img, 0, 0, W, H);
    ctx.filter = "none";

    const tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.LinearSRGBColorSpace; // height data is linear, not sRGB
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.generateMipmaps = true;
    return tex;
  }

  private applyPerfectOverlay(pv: PieceView, color: THREE.Color): void {
    if (!this.perfectCellTex || pv.perfectOverlay) return;

    const colorTex = this.makeCellColorTex(color);
    const dispTex = this.makeCellDispTex();

    // Subdivided plane — enough verts for smooth relief without crushing perf.
    const geo = new THREE.PlaneGeometry(0.9, 0.9, 160, 160);
    const mat = new THREE.MeshStandardMaterial({
      map: colorTex,            // solid dark panel + glowing team-colored engraving
      color: new THREE.Color(0xffffff),
      emissive: new THREE.Color(0xffffff),
      emissiveMap: colorTex,    // ink lines glow → picked up by the bloom pass
      emissiveIntensity: 0.9,
      roughness: 0.4,
      metalness: 0.3,
      displacementMap: dispTex, // blurred height map → smooth carved bas-relief
      displacementScale: 0.07,  // white(face)=raised, ink(lines)=engraved grooves
      displacementBias: -0.035, // center the relief around the tile surface
    });

    const mesh = new THREE.Mesh(geo, mat);
    mesh.rotation.x = -Math.PI / 2; // lay flat on top of piece
    mesh.position.y = 0.2;
    pv.group.add(mesh);
    pv.perfectOverlay = mesh;
  }

  private deactivatePerfectPiece(pv: PieceView): void {
    pv.body.visible = true;
    pv.core.visible = true;
    pv.ringIn.visible = pv.usesRings;
    pv.ringOut.visible = pv.usesRings;
    if (pv.rim) pv.rim.visible = true;

    if (pv.perfectOverlay) {
      const mat = pv.perfectOverlay.material as THREE.MeshStandardMaterial;
      (mat.map as THREE.Texture | null)?.dispose();       // processed canvas tex
      (mat.displacementMap as THREE.Texture | null)?.dispose();
      mat.dispose();
      pv.perfectOverlay.geometry.dispose();
      pv.group.remove(pv.perfectOverlay);
      pv.perfectOverlay = null;
    }
    if (pv.lightningLines) {
      (pv.lightningLines.material as THREE.LineBasicMaterial).dispose();
      pv.lightningLines.geometry.dispose();
      pv.group.remove(pv.lightningLines);
      pv.lightningLines = null;
    }
  }

  /** Procedural crackling lightning arcs regenerated every frame. */
  private animatePerfectLightning(pv: PieceView, t: number): void {
    const lines = pv.lightningLines;
    if (!lines) return;

    // Flicker: hide entirely on some frames for electric crackle feel
    if (Math.random() < 0.18) { lines.visible = false; return; }
    lines.visible = true;

    const pos = lines.geometry.attributes.position as THREE.BufferAttribute;
    const arr = pos.array as Float32Array;
    const NUM_BOLTS = 8, SEGS = 5;
    let idx = 0;

    for (let b = 0; b < NUM_BOLTS; b++) {
      // Each bolt independently decides whether to crackle this frame
      if (Math.random() < 0.3) {
        for (let s = 0; s < SEGS; s++) {
          // Write degenerate zero-length segment — invisible without changing array size
          for (let k = 0; k < 6; k++) arr[idx++] = 0;
        }
        continue;
      }

      // Orbit slowly + randomised start angle per bolt
      const baseAngle = (b / NUM_BOLTS) * Math.PI * 2 + t * 0.9 + Math.sin(t * 2.5 + b * 1.3) * 0.4;
      const sweepAngle = 0.55 + Math.random() * 0.85; // arc length of this bolt

      // Bolts arc around the tile perimeter so they frame Cell's face, not cover it
      const startR = 0.46 + Math.random() * 0.06;
      const endR = 0.6 + Math.random() * 0.2;
      const startY = 0.04 + Math.random() * 0.18;

      let prevX = Math.cos(baseAngle) * startR;
      let prevY = startY;
      let prevZ = Math.sin(baseAngle) * startR;

      for (let s = 0; s < SEGS; s++) {
        const frac = (s + 1) / SEGS;
        const r = startR + (endR - startR) * frac;
        const jitter = (1 - frac * 0.4) * 0.1;
        const a = baseAngle + sweepAngle * frac + (Math.random() - 0.5) * 0.35;
        const nx = Math.cos(a) * r + (Math.random() - 0.5) * jitter;
        const ny = startY + (Math.random() - 0.5) * 0.22 * frac;
        const nz = Math.sin(a) * r + (Math.random() - 0.5) * jitter;

        arr[idx++] = prevX; arr[idx++] = prevY; arr[idx++] = prevZ;
        arr[idx++] = nx;    arr[idx++] = ny;    arr[idx++] = nz;

        prevX = nx; prevY = ny; prevZ = nz;
      }
    }

    pos.needsUpdate = true;
  }

  /** Random flickering electric arcs around a powered-down (EMP'd) piece. */
  private animateSparks(pv: PieceView): void {
    const show = Math.random() > 0.4;
    pv.sparks.visible = show;
    if (!show) return;
    const pos = pv.sparks.geometry.attributes.position as THREE.BufferAttribute;
    const arr = pos.array as Float32Array;
    for (let i = 0; i < arr.length; i += 6) {
      const a = Math.random() * Math.PI * 2;
      const r = 0.28 + Math.random() * 0.16;
      const y0 = 0.12 + Math.random() * 0.1;
      arr[i] = Math.cos(a) * r * 0.45;
      arr[i + 1] = y0;
      arr[i + 2] = Math.sin(a) * r * 0.45;
      arr[i + 3] = Math.cos(a) * r;
      arr[i + 4] = y0 + 0.06 + Math.random() * 0.16;
      arr[i + 5] = Math.sin(a) * r;
    }
    pos.needsUpdate = true;
  }

  private resize(): void {
    const w = this.container.clientWidth || window.innerWidth || 1;
    const h = this.container.clientHeight || window.innerHeight || 1;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
    this.composer.setSize(w, h);
    this.bloom.setSize(w, h);
    this.gtao?.setSize(w, h);
  }

  // === Power animation effects ===============================================

  /** Call BEFORE view.setState(newState). Returns true if a cinematic was
   *  started — caller must wait for onComplete before calling setState. */
  triggerPowerEffect(
    events: GameEvent[],
    prevState: ClientGameState | null,
    onComplete: () => void,
    onAudio: AudioCb,
  ): boolean {
    if (!prevState || this.effects.length > 0) return false;
    const pa = events.find((e) => e.type === "powerActivated");

    // Turn-start lava kills (no powerActivated — piece walked onto existing lava).
    if (!pa) {
      const lavaCaps: { id: string; x: number; y: number }[] = [];
      for (const ev of events)
        if (ev.type === "captured" && ev.cause === "lava") lavaCaps.push({ id: ev.pieceId, x: ev.x, y: ev.y });
      if (lavaCaps.length > 0) { this.startLavaDeathEffect(lavaCaps, onComplete, onAudio); return true; }
      return false;
    }
    if (pa.type !== "powerActivated") return false;

    const baseId = (pa.power as string).replace(/_(row|column|radial)$/, "");

    if (baseId === "lava") {
      const lavaEv = events.find((e) => e.type === "tilesChanged");
      if (!lavaEv || lavaEv.type !== "tilesChanged") return false;
      const lavaTiles = lavaEv.tiles;
      const lavaCaps: { id: string; x: number; y: number }[] = [];
      for (const ev of events)
        if (ev.type === "captured" && ev.cause === "lava") lavaCaps.push({ id: ev.pieceId, x: ev.x, y: ev.y });
      this.startLavaEffect(lavaTiles, lavaCaps, onComplete, onAudio);
      return true;
    }

    if (baseId === "cluster_bomb") {
      const tc = events.find((e) => e.type === "tilesChanged");
      if (!tc || tc.type !== "tilesChanged" || !tc.tiles.length) return false;
      const bombMap = new Map<string, string>();
      for (const ev of events)
        if (ev.type === "captured" && ev.cause === "bomb") bombMap.set(ev.x + "," + ev.y, ev.pieceId);
      this.startClusterBombEffect(tc.tiles.slice(0, 3), bombMap, onComplete, onAudio);
      return true;
    }

    if (baseId === "kamikaze") {
      const caps: { id: string; x: number; y: number }[] = [];
      for (const ev of events)
        if (ev.type === "captured" && ev.cause === "destroy") caps.push({ id: ev.pieceId, x: ev.x, y: ev.y });
      if (!caps.length) return false;
      const src = caps.find((c) => c.id === pa.pieceId) ?? caps[0];
      this.startKamikazeEffect(src, caps.filter((c) => c.id !== pa.pieceId), caps, onComplete, onAudio);
      return true;
    }

    if (baseId === "acidic_blast") {
      const caps: { id: string; x: number; y: number }[] = [];
      for (const ev of events)
        if (ev.type === "captured" && ev.cause === "acid") caps.push({ id: ev.pieceId, x: ev.x, y: ev.y });
      if (!caps.length) return false;
      this.startAcidEffect(caps, onComplete, onAudio);
      return true;
    }

    if (baseId === "teleport") {
      const mv = events.find((e) => e.type === "moved" && e.pieceId === pa.pieceId);
      if (!mv || mv.type !== "moved") return false;
      const src = prevState.pieces.find((p) => p.id === pa.pieceId);
      if (!src) return false;
      this.startTeleportEffect(pa.pieceId, { x: src.x, y: src.y }, { x: mv.toX, y: mv.toY }, onComplete, onAudio);
      return true;
    }

    if (baseId === "sniper_sight") {
      const cap = events.find((e) => e.type === "captured" && e.cause === "destroy");
      if (!cap || cap.type !== "captured") return false;
      const src = prevState.pieces.find((p) => p.id === pa.pieceId);
      if (!src) return false;
      this.startSniperEffect(pa.pieceId, { x: src.x, y: src.y }, { id: cap.pieceId, x: cap.x, y: cap.y }, onComplete, onAudio);
      return true;
    }

    if (baseId === "tectonic_shift") {
      const tc = events.find((e) => e.type === "tilesChanged");
      if (!tc) return false;
      this.startTectonicEffect(onComplete, onAudio);
      return true;
    }

    if (baseId === "refurb") {
      const tc = events.find((e) => e.type === "tilesChanged");
      if (!tc || tc.type !== "tilesChanged" || !tc.tiles.length) return false;
      const obsidianTiles: { x: number; y: number }[] = [];
      const acidTiles: { x: number; y: number }[] = [];
      for (const t of tc.tiles) {
        const prev = prevState.tiles[t.y * prevState.width + t.x];
        if (!prev) continue;
        if (prev.kind === TileKind.Scorched || (prev.kind === TileKind.Lava && prev.scorchOnExpire))
          obsidianTiles.push(t);
        else if (prev.kind === TileKind.Hole)
          acidTiles.push(t);
      }
      if (!obsidianTiles.length && !acidTiles.length) return false; // only elevation — no major animation
      this.startRefurbEffect(obsidianTiles, acidTiles, onComplete, onAudio);
      return true;
    }

    if (baseId === "multiply") {
      const sp = events.find((e) => e.type === "pieceSpawned");
      if (!sp || sp.type !== "pieceSpawned") return false;
      const src = prevState.pieces.find((p) => p.id === pa.pieceId);
      if (!src) return false;
      this.startMultiplyEffect(pa.pieceId, { x: src.x, y: src.y }, { x: sp.x, y: sp.y }, onComplete, onAudio);
      return true;
    }

    if (baseId === "pilfer" || baseId === "learn") {
      const caster = prevState.pieces.find((p) => p.id === pa.pieceId);
      if (!caster) return false;
      const orientMatch = (pa.power as string).match(/_(row|column|radial)$/);
      const orient = orientMatch ? (orientMatch[1] as "row" | "column" | "radial") : null;
      if (!orient) return false;
      const area = this.affectedTileKeys(prevState, caster, orient);
      const isLearn = baseId === "learn";
      const sources = prevState.pieces.filter(
        (p) =>
          area.has(p.x + "," + p.y) &&
          (isLearn ? p.owner === pa.player : p.owner !== pa.player) &&
          ((p.powers?.length ?? 0) > 0 || p.carriesPower),
      );
      if (!sources.length) return false;
      this.startPilferLearnEffect(caster, sources, onComplete, onAudio);
      return true;
    }

    if (baseId === "beneficiary") {
      const caster = prevState.pieces.find((p) => p.id === pa.pieceId);
      if (!caster) return false;
      const allies = prevState.pieces.filter((p) => p.owner === pa.player && p.id !== pa.pieceId);
      if (!allies.length) return false;
      this.startBeneficiaryEffect(caster, allies, onComplete, onAudio);
      return true;
    }

    if (baseId === "emp_shock") {
      const caster = prevState.pieces.find((p) => p.id === pa.pieceId);
      if (!caster) return false;
      const orientMatch = (pa.power as string).match(/_(row|column|radial)$/);
      const orient = orientMatch ? (orientMatch[1] as "row" | "column" | "radial") : "radial";
      const area = this.affectedTileKeys(prevState, caster, orient);
      const shocked = prevState.pieces.filter(
        (p) => p.owner !== pa.player && area.has(p.x + "," + p.y) && !p.disabled,
      );
      this.startEmpShockEffect(caster, shocked, orient, onComplete, onAudio);
      return true;
    }

    if (baseId === "orbic_rehash") {
      if (!prevState.orbs.length) return false;
      this.startOrbicRehashEffect(prevState, onComplete, onAudio);
      return true;
    }

    if (baseId === "double_turn") {
      this.startDoubleTurnEffect(pa.pieceId, onComplete, onAudio);
      return true;
    }

    if (baseId === "shadow_step") {
      const casterMv = events.find((e) => e.type === "moved" && e.pieceId === pa.pieceId);
      const targetMv = events.find((e) => e.type === "moved" && e.pieceId !== pa.pieceId);
      if (!casterMv || casterMv.type !== "moved" || !targetMv || targetMv.type !== "moved") return false;
      this.startShadowStepEffect(
        pa.pieceId, targetMv.pieceId,
        { x: casterMv.fromX, y: casterMv.fromY },
        { x: targetMv.fromX, y: targetMv.fromY },
        onComplete, onAudio,
      );
      return true;
    }

    if (baseId === "recruit") {
      const caster = prevState.pieces.find((p) => p.id === pa.pieceId);
      if (!caster) return false;
      const orientMatch = (pa.power as string).match(/_(row|column|radial)$/);
      const orient = orientMatch ? (orientMatch[1] as "row" | "column" | "radial") : "radial";
      const area = this.affectedTileKeys(prevState, caster, orient);
      const recruited = prevState.pieces.filter((p) => p.owner !== pa.player && area.has(p.x + "," + p.y));
      if (!recruited.length) return false;
      const ownerColor = new THREE.Color(prevState.players.find((pl) => pl.id === pa.player)?.color ?? "#ffffff");
      this.startRecruitEffect(caster, recruited, ownerColor, onComplete, onAudio);
      return true;
    }

    return false;
  }

  // --- Cluster Bomb: 3 bombs fall from the sky one by one -------------------

  private startClusterBombEffect(
    tiles: { x: number; y: number }[],
    bombMap: Map<string, string>,
    onComplete: () => void,
    onAudio: AudioCb,
  ): void {
    const FALL_DUR = 1.15;
    const INTERVAL = 0.95;
    const EXPLODE_DUR = 0.9;
    let remaining = tiles.length;
    if (!remaining) { onComplete(); return; }

    tiles.forEach((tile, i) => {
      const delay = i * INTERVAL;
      const wx = this.worldX(tile.x);
      const wz = this.worldZ(tile.y);
      const landY = this.tileTopY(this.state?.tiles[tile.y * this.w + tile.x]?.elevation ?? 0) + 0.05;
      const killedId = bombMap.get(tile.x + "," + tile.y);
      const tileMesh = this.tileMeshes.find((m) => { const ud = m.userData as { x: number; y: number }; return ud.x === tile.x && ud.y === tile.y; }) ?? null;
      const tileOrigScaleY = tileMesh?.scale.y ?? SLAB;
      const tileFinalScaleY = Math.max(SLAB * 0.3, tileOrigScaleY - ELEV_STEP);

      const bombMat = new THREE.MeshStandardMaterial({
        color: 0x1a1a2a, metalness: 0.95, roughness: 0.15,
        emissive: new THREE.Color(0xff4400), emissiveIntensity: 0.8,
      });
      // "Fat Man" silhouette: bulbous teardrop body + 4 tail fins
      const bodyGeo = new THREE.LatheGeometry([
        new THREE.Vector2(0.01, 0.30), new THREE.Vector2(0.11, 0.24),
        new THREE.Vector2(0.20, 0.13), new THREE.Vector2(0.24, 0.01),
        new THREE.Vector2(0.22, -0.10), new THREE.Vector2(0.16, -0.20),
        new THREE.Vector2(0.08, -0.28), new THREE.Vector2(0.02, -0.34),
      ], 20);
      const bomb = new THREE.Group();
      bomb.add(new THREE.Mesh(bodyGeo, bombMat));
      // Nose-down orientation (Y+ is nose, so flip 180°)
      bomb.rotation.x = Math.PI;
      const finMat = new THREE.MeshStandardMaterial({ color: 0x1a1a2a, metalness: 0.9, roughness: 0.2 });
      for (let k = 0; k < 4; k++) {
        const finGeo = new THREE.BoxGeometry(0.05, 0.14, 0.05);
        finGeo.translate(0, 0.28, 0); // position fins at tail end (local +Y after flip = world -Y = back)
        const fin = new THREE.Mesh(finGeo, finMat);
        const a = k * Math.PI / 2;
        fin.position.set(Math.cos(a) * 0.17, 0, Math.sin(a) * 0.17);
        bomb.add(fin);
      }
      bomb.visible = false;
      bomb.position.set(wx, 9, wz);
      this.scene.add(bomb);

      const trailMat = new THREE.SpriteMaterial({
        map: this.glowTex, color: new THREE.Color(0xff7700),
        transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending,
      });
      const trail = new THREE.Sprite(trailMat);
      trail.scale.setScalar(0.1);
      trail.position.set(wx, 9.25, wz);
      this.scene.add(trail);

      const ringMat = new THREE.MeshBasicMaterial({
        color: 0xff6600, transparent: true, opacity: 0.9,
        depthWrite: false, blending: THREE.AdditiveBlending,
      });
      const ring = new THREE.Mesh(new THREE.TorusGeometry(0.3, 0.12, 8, 40), ringMat);
      ring.rotation.x = Math.PI / 2;
      ring.position.set(wx, landY, wz);
      ring.visible = false;
      this.scene.add(ring);

      const flashMat = new THREE.SpriteMaterial({
        map: this.glowTex, color: new THREE.Color(0xffdd44),
        transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending,
      });
      const flash = new THREE.Sprite(flashMat);
      flash.scale.setScalar(0.1);
      flash.position.set(wx, landY + 0.3, wz);
      this.scene.add(flash);

      const scene = this.scene;
      const pieceMeshes = this.pieceMeshes;
      let phase: "wait" | "fall" | "explode" = "wait";
      let t = 0;

      this.effects.push({
        update(dt) {
          t += dt;
          if (phase === "wait") {
            if (t >= delay) { phase = "fall"; t = 0; bomb.visible = true; onAudio("bomb_drop", { i }); }
            return true;
          }
          if (phase === "fall") {
            const p = Math.min(t / FALL_DUR, 1);
            const ep = p * p; // gravity ease-in
            bomb.position.y = 9 + (landY - 9) * ep;
            bomb.rotation.z = Math.sin(t * 7) * 0.06; // slight wobble during fall
            trail.position.set(wx, bomb.position.y + 0.3, wz);
            trailMat.opacity = 0.15 + p * 0.75;
            trail.scale.setScalar(0.15 + p * 0.9);
            bombMat.emissiveIntensity = 0.5 + p * 2.5;
            if (p >= 1) {
              phase = "explode"; t = 0;
              bomb.visible = false; trail.scale.setScalar(0);
              ring.visible = true;
              if (killedId) { const pv = pieceMeshes.get(killedId); if (pv) pv.group.visible = false; }
              onAudio("bomb_land", { i });
            }
            return true;
          }
          // explode phase
          const p = Math.min(t / EXPLODE_DUR, 1);
          ring.scale.setScalar(1 + p * 8);
          ringMat.opacity = 0.85 * (1 - p);
          const fp = p < 0.25 ? p / 0.25 : Math.max(0, 1 - (p - 0.25) / 0.75);
          flash.scale.setScalar(fp * 4.5);
          flashMat.opacity = fp * 0.95;
          // Lower this tile's column independently on impact
          if (tileMesh) tileMesh.scale.y = tileOrigScaleY + (tileFinalScaleY - tileOrigScaleY) * Math.min(p * 2, 1);
          if (p >= 1) { remaining--; if (remaining <= 0) setTimeout(onComplete, 150); return false; }
          return true;
        },
        dispose() {
          bomb.traverse((c) => { if ((c as THREE.Mesh).isMesh) { (c as THREE.Mesh).geometry.dispose(); } });
          scene.remove(bomb);
          (ring.material as THREE.Material).dispose(); ring.geometry.dispose(); scene.remove(ring);
          [trail, flash].forEach((s) => { (s.material as THREE.Material).dispose(); scene.remove(s); });
        },
      });
    });
  }

  // --- Kamikaze: plasma lines seek each piece, then simultaneous explosion --

  private startKamikazeEffect(
    src: { id: string; x: number; y: number },
    targets: { id: string; x: number; y: number }[],
    all: { id: string; x: number; y: number }[],
    onComplete: () => void,
    onAudio: AudioCb,
  ): void {
    const CONNECT_DUR = 0.35;  // time to grow each plasma arc
    const HOLD_DUR    = 1.1;   // hold all connected, building charge
    const EXPLODE_DUR = 0.9;
    const PTS = 8; // control points per lightning arc (more = more jag)

    const toWorld = (p: { x: number; y: number }): THREE.Vector3 => {
      const elev = this.state?.tiles[p.y * this.w + p.x]?.elevation ?? 0;
      return new THREE.Vector3(this.worldX(p.x), this.tileTopY(elev) + 0.2, this.worldZ(p.y));
    };
    const srcPos = toWorld(src);

    // Each arc: PTS-point buffer for jagged plasma lightning
    const lines: THREE.Line[] = [];
    const lineMats: THREE.LineBasicMaterial[] = [];
    const lineBufs: Float32Array[] = [];
    const lineTgts: THREE.Vector3[] = [];
    const lineConnected: boolean[] = []; // whether this arc has fully reached its target

    for (const tgt of targets) {
      lineTgts.push(toWorld(tgt));
      const buf = new Float32Array(PTS * 3);
      // initialise all points at source
      for (let k = 0; k < PTS; k++) { buf[k*3]=srcPos.x; buf[k*3+1]=srcPos.y; buf[k*3+2]=srcPos.z; }
      const attr = new THREE.BufferAttribute(buf, 3);
      attr.setUsage(THREE.DynamicDrawUsage);
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", attr);
      const mat = new THREE.LineBasicMaterial({
        color: 0x88ffcc, transparent: true, opacity: 0,
        depthWrite: false, blending: THREE.AdditiveBlending,
      });
      const line = new THREE.Line(geo, mat);
      this.scene.add(line);
      lines.push(line); lineMats.push(mat); lineBufs.push(buf); lineConnected.push(false);
    }

    // Charging sphere at source
    const chargeMat = new THREE.MeshBasicMaterial({
      color: 0x66ffcc, transparent: true, opacity: 0.4,
      depthWrite: false, blending: THREE.AdditiveBlending,
    });
    const charge = new THREE.Mesh(new THREE.SphereGeometry(0.28, 14, 12), chargeMat);
    charge.position.copy(srcPos);
    this.scene.add(charge);

    // Explosion sprites
    const explosions: THREE.Sprite[] = [];
    const explodeMats: THREE.SpriteMaterial[] = [];
    for (const p of all) {
      const mat = new THREE.SpriteMaterial({
        map: this.glowTex, color: new THREE.Color(0x66ffcc),
        transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending,
      });
      const sp = new THREE.Sprite(mat);
      sp.scale.setScalar(0.1); sp.position.copy(toWorld(p));
      this.scene.add(sp); explosions.push(sp); explodeMats.push(mat);
    }

    const scene = this.scene;
    const pieceMeshes = this.pieceMeshes;
    const totalConnectT = targets.length * CONNECT_DUR;
    let phase: "connect" | "hold" | "explode" = "connect";
    let t = 0;
    onAudio("kamikaze_charge");

    this.effects.push({
      update(dt) {
        t += dt;

        if (phase === "connect") {
          for (let i = 0; i < lines.length; i++) {
            const p = Math.max(0, Math.min(1, (t - i * CONNECT_DUR) / CONNECT_DUR));
            const tgt = lineTgts[i];
            const buf = lineBufs[i];
            // First point always at source; last point grows toward target
            buf[0] = srcPos.x; buf[1] = srcPos.y; buf[2] = srcPos.z;
            for (let k = 1; k < PTS - 1; k++) {
              const frac = k / (PTS - 1);
              if (frac > p) {
                // beyond current growth front — keep at source
                buf[k*3]   = srcPos.x + (tgt.x - srcPos.x) * p;
                buf[k*3+1] = srcPos.y + (tgt.y - srcPos.y) * p;
                buf[k*3+2] = srcPos.z + (tgt.z - srcPos.z) * p;
              } else {
                const jitter = 0.12 * p;
                buf[k*3]   = srcPos.x + (tgt.x - srcPos.x) * frac + (Math.random()-0.5)*jitter*2;
                buf[k*3+1] = srcPos.y + (tgt.y - srcPos.y) * frac + (Math.random()-0.5)*jitter;
                buf[k*3+2] = srcPos.z + (tgt.z - srcPos.z) * frac + (Math.random()-0.5)*jitter*2;
              }
            }
            buf[(PTS-1)*3]   = srcPos.x + (tgt.x - srcPos.x) * p;
            buf[(PTS-1)*3+1] = srcPos.y + (tgt.y - srcPos.y) * p;
            buf[(PTS-1)*3+2] = srcPos.z + (tgt.z - srcPos.z) * p;
            (lines[i].geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
            lineMats[i].opacity = 0.3 + p * 0.7;
            // Fire "connection" sound once when this arc fully reaches its target
            if (p >= 1 && !lineConnected[i]) {
              lineConnected[i] = true;
              onAudio("kamikaze_connect", { i, n: lines.length });
            }
          }
          const cp = Math.min(t / Math.max(totalConnectT, 0.01), 1);
          charge.scale.setScalar(1 + Math.sin(t * 18) * 0.22 + cp * 0.6);
          chargeMat.opacity = 0.3 + cp * 0.5;
          if (t >= totalConnectT || !targets.length) { phase = "hold"; t = 0; }
          return true;
        }

        if (phase === "hold") {
          // Arcs stay alive, jittering randomly — alive plasma lightning feel
          for (let i = 0; i < lines.length; i++) {
            const tgt = lineTgts[i]; const buf = lineBufs[i];
            buf[0]=srcPos.x; buf[1]=srcPos.y; buf[2]=srcPos.z;
            const jitter = 0.1 + Math.sin(t * 12) * 0.05;
            for (let k = 1; k < PTS-1; k++) {
              const frac = k / (PTS-1);
              buf[k*3]   = srcPos.x + (tgt.x-srcPos.x)*frac + (Math.random()-0.5)*jitter*2;
              buf[k*3+1] = srcPos.y + (tgt.y-srcPos.y)*frac + (Math.random()-0.5)*jitter;
              buf[k*3+2] = srcPos.z + (tgt.z-srcPos.z)*frac + (Math.random()-0.5)*jitter*2;
            }
            buf[(PTS-1)*3]=tgt.x; buf[(PTS-1)*3+1]=tgt.y; buf[(PTS-1)*3+2]=tgt.z;
            (lines[i].geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
            lineMats[i].opacity = 0.5 + Math.sin(t * 22 + i) * 0.45;
          }
          const pulse = 0.6 + Math.sin(t * 14) * 0.4;
          chargeMat.opacity = pulse * 0.9;
          charge.scale.setScalar(1.4 + Math.sin(t * 20) * 0.3);
          if (t >= HOLD_DUR) {
            phase = "explode"; t = 0;
            for (const p of all) { const pv = pieceMeshes.get(p.id); if (pv) pv.group.visible = false; }
            for (const l of lines) l.visible = false;
            charge.visible = false;
            onAudio("kamikaze_explode");
          }
          return true;
        }

        // explode
        const p = Math.min(t / EXPLODE_DUR, 1);
        for (let i = 0; i < explosions.length; i++) {
          const fp = p < 0.3 ? p/0.3 : Math.max(0, 1-(p-0.3)/0.7);
          explosions[i].scale.setScalar(fp * (2.8 + (i % 3) * 0.9));
          explodeMats[i].opacity = fp * 0.95;
        }
        if (p >= 1) { setTimeout(onComplete, 120); return false; }
        return true;
      },
      dispose() {
        lines.forEach((l) => { l.geometry.dispose(); scene.remove(l); });
        lineMats.forEach((m) => m.dispose());
        charge.geometry.dispose(); chargeMat.dispose(); scene.remove(charge);
        explosions.forEach((s) => scene.remove(s));
        explodeMats.forEach((m) => m.dispose());
      },
    });
  }

  // --- Acidic Blast: pieces bubble like being microwaved, then pop -----------

  private startAcidEffect(
    pieces: { id: string; x: number; y: number }[],
    onComplete: () => void,
    onAudio: AudioCb,
  ): void {
    const BUBBLE_DUR = 2.8;
    const POP_DUR    = 0.8;

    const toWorld = (p: { x: number; y: number }): THREE.Vector3 => {
      const elev = this.state?.tiles[p.y * this.w + p.x]?.elevation ?? 0;
      return new THREE.Vector3(this.worldX(p.x), this.tileTopY(elev) + 0.2, this.worldZ(p.y));
    };

    const scene       = this.scene;
    const pieceMeshes = this.pieceMeshes;
    const glowTex     = this.glowTex;

    // Capture each piece's group so we can shake it
    const pvs     = pieces.map((p) => pieceMeshes.get(p.id) ?? null);
    const basePos = pvs.map((pv, i) => pv ? pv.group.position.clone() : toWorld(pieces[i]));

    // 3 orbiting bubbles per piece — each with independent speed / size
    type BubbleDatum = { mesh: THREE.Mesh; mat: THREE.MeshStandardMaterial; pidx: number; ang: number; r: number; spd: number; bph: number };
    const bubbles: BubbleDatum[] = [];
    for (let pi = 0; pi < pieces.length; pi++) {
      for (let bi = 0; bi < 3; bi++) {
        const sz  = 0.10 + bi * 0.09;
        const mat = new THREE.MeshStandardMaterial({
          color: new THREE.Color(0x33ff66), emissive: new THREE.Color(0x11bb33),
          emissiveIntensity: 1.0, transparent: true, opacity: 0, depthWrite: false,
        });
        const mesh = new THREE.Mesh(new THREE.SphereGeometry(sz, 8, 6), mat);
        mesh.position.copy(basePos[pi]);
        scene.add(mesh);
        bubbles.push({ mesh, mat, pidx: pi, ang: (bi / 3) * Math.PI * 2 + pi * 1.05, r: 0.13 + bi * 0.09, spd: 2.8 + bi * 1.1, bph: bi * 0.9 + pi * 1.4 });
      }
    }

    const pops: THREE.Sprite[] = [], popMats: THREE.SpriteMaterial[] = [];
    for (let i = 0; i < pieces.length; i++) {
      const pMat = new THREE.SpriteMaterial({
        map: glowTex, color: new THREE.Color(0x77ff44),
        transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending,
      });
      const pop = new THREE.Sprite(pMat);
      pop.scale.setScalar(0.1); pop.position.copy(basePos[i]); // exact piece centre, not tile origin
      scene.add(pop); pops.push(pop); popMats.push(pMat);
    }

    let phase: "bubble" | "pop" = "bubble";
    let t = 0;
    onAudio("acid_sizzle", { dur: BUBBLE_DUR });

    this.effects.push({
      update(dt) {
        t += dt;

        if (phase === "bubble") {
          const p      = Math.min(t / BUBBLE_DUR, 1);
          const intens = p * p * (3 - 2 * p); // smoothstep — ramps hard at end

          // Violent microwave shake on each piece
          for (let i = 0; i < pvs.length; i++) {
            const pv = pvs[i]; if (!pv) continue;
            const freq = 18 + intens * 60;
            const amp  = 0.007 + intens * 0.095;
            pv.group.position.set(
              basePos[i].x + Math.sin(t * freq        + i * 1.73) * amp,
              basePos[i].y + Math.abs(Math.sin(t * freq * 0.88 + i * 2.41)) * amp * 0.5,
              basePos[i].z + Math.sin(t * freq * 1.29  + i * 3.07) * amp,
            );
            pv.target.copy(basePos[i]); // keep lerp from fighting the shake
            // Piece glows green as acid dissolves it
            pv.glowMat.emissive.setRGB(0.04 + intens * 0.40, 0.5 + intens * 0.5, 0.04);
            pv.glowMat.emissiveIntensity = 0.5 + intens * 5.0;
          }

          // Orbiting bubbles — faster + bigger + wilder as intensity peaks
          for (const bd of bubbles) {
            const pivot = pvs[bd.pidx] ? pvs[bd.pidx]!.group.position : basePos[bd.pidx];
            const spd2  = bd.spd * (1 + intens * 2.5);
            const angle = bd.ang + t * spd2;
            const r2    = bd.r   * (0.5 + intens * 0.75);
            const bob   = Math.abs(Math.sin(t * spd2 * 0.5 + bd.bph)) * 0.22 * intens;
            bd.mesh.position.set(pivot.x + Math.cos(angle) * r2, pivot.y + 0.07 + bob, pivot.z + Math.sin(angle) * r2);

            // Surface-tension wobble — gets more chaotic at high intensity
            const wf = spd2 * 1.2;
            const wx = 1 + Math.sin(t * wf        + bd.bph) * (0.06 + intens * 0.26);
            const wz = 1 + Math.sin(t * wf * 1.45 + bd.bph + 1.1) * (0.06 + intens * 0.21);
            bd.mesh.scale.set(wx, 1 + intens * 0.18, wz);

            bd.mat.opacity           = Math.min(0.80, t / 0.35) * (0.38 + intens * 0.57);
            bd.mat.emissiveIntensity = 1.0 + intens * 6.5;
            // Color shifts from deep green → hot acid-yellow at peak
            bd.mat.emissive.setRGB(0.04 + intens * 0.62, 0.65 + intens * 0.35, 0.04 * (1 - intens));
          }

          if (p >= 1) {
            phase = "pop"; t = 0;
            for (const pv of pvs) { if (pv) pv.group.visible = false; }
            onAudio("acid_pop");
          }
          return true;
        }

        // Pop — big acidic dissolution burst
        const p = Math.min(t / POP_DUR, 1);
        for (const bd of bubbles) {
          bd.mesh.scale.setScalar(1 + p * 5.5);
          bd.mat.opacity = Math.max(0, 0.62 * (1 - p * 1.35));
        }
        for (let i = 0; i < pieces.length; i++) {
          const fp = p < 0.28 ? p / 0.28 : Math.max(0, 1 - (p - 0.28) / 0.72);
          pops[i].scale.setScalar(fp * 5.2);
          popMats[i].opacity = fp * 0.92;
        }
        if (p >= 1) { setTimeout(onComplete, 100); return false; }
        return true;
      },
      dispose() {
        for (let i = 0; i < pvs.length; i++) {
          const pv = pvs[i]; if (!pv) continue;
          pv.group.visible = true;
          pv.group.position.copy(basePos[i]);
          pv.target.copy(basePos[i]);
          pv.glowMat.emissive.setHex(0x000000);
          pv.glowMat.emissiveIntensity = 0;
        }
        bubbles.forEach((bd) => { bd.mesh.geometry.dispose(); scene.remove(bd.mesh); bd.mat.dispose(); });
        pops.forEach((s) => scene.remove(s));
        popMats.forEach((m) => m.dispose());
      },
    });
  }

  // --- Obsidian rock geometry (unique per piece) ----------------------------

  /** Creates a randomised irregular low-poly rock for scorched/obsidian tiles. */
  private makeObsidianGeo(): THREE.BufferGeometry {
    const geo = new THREE.IcosahedronGeometry(0.28, 1); // 42 verts, 80 faces
    const pos = geo.attributes.position as THREE.BufferAttribute;
    const arr = pos.array as Float32Array;
    for (let i = 0; i < pos.count; i++) {
      const scale = 0.68 + Math.random() * 0.58; // wild vertex-level displacement
      arr[i * 3]     *= scale;
      arr[i * 3 + 1] *= scale * 0.55; // flatten Y — sits like a rock on the ground
      arr[i * 3 + 2] *= scale;
    }
    pos.needsUpdate = true;
    geo.computeVertexNormals();
    return geo;
  }

  // --- Lava: tiles shake, pieces heat to red then obsidianify ----------------

  private startLavaEffect(
    lavaTiles: { x: number; y: number }[],
    lavaCaps: { id: string; x: number; y: number }[],
    onComplete: () => void,
    onAudio: AudioCb,
  ): void {
    // Phase 0 (SHAKE_DUR): tiles tremble — lava is breaking through.
    // Phase 1 (CONSUME_DUR): tiles animate from their current color → lava orange;
    //   affected pieces shrink and sink into the rising lava (no orange pieces).
    const SHAKE_DUR   = 0.8;
    const CONSUME_DUR = 1.35;

    const pieceMeshes = this.pieceMeshes;
    const scene       = this.scene;

    // Tile meshes to shake
    const shakeMeshes = lavaTiles
      .map((lt) => this.tileMeshes.find((m) => { const ud = m.userData as { x: number; y: number }; return ud.x === lt.x && ud.y === lt.y; }))
      .filter((m): m is THREE.Mesh => !!m);
    const origPos = shakeMeshes.map((m) => m.position.clone());

    // Capture current tile material state so we can lerp smoothly to lava colors
    type TM = { topMat: any; sideMat: any };
    const tmData         = shakeMeshes.map((m) => m.userData as TM);
    const origTopCol     = tmData.map((d) => d.topMat.color.clone());
    const origEmissive   = tmData.map((d) => (d.topMat as THREE.MeshStandardMaterial).emissive?.clone() ?? new THREE.Color(0));
    const origEmissInt   = tmData.map((d) => (d.topMat as THREE.MeshStandardMaterial).emissiveIntensity ?? 0);
    const origRoughness  = tmData.map((d) => (d.topMat as THREE.MeshStandardMaterial).roughness ?? 0.9);
    const origOpacity    = tmData.map((d) => d.topMat.opacity ?? 1);
    const origSideCol    = tmData.map((d) => d.sideMat.color.clone());
    const lavaTopCol     = new THREE.Color(0xff5a2a);
    const lavaEmissive   = new THREE.Color(0xff2200);
    const lavaSideCol    = new THREE.Color(0x3d1205);

    // Cap pieces: record start positions so we can sink them
    const capPVs      = lavaCaps.map((c) => pieceMeshes.get(c.id) ?? null);
    const capInitPos  = capPVs.map((pv, i) => {
      if (pv) return pv.group.position.clone();
      const elev = this.state?.tiles[lavaCaps[i].y * this.w + lavaCaps[i].x]?.elevation ?? 0;
      return new THREE.Vector3(this.worldX(lavaCaps[i].x), this.tileTopY(elev) + PIECE_LIFT, this.worldZ(lavaCaps[i].y));
    });

    // Flash sprites — one per dying piece (fires as they are consumed)
    const capFlashes: THREE.Sprite[] = [], capFlashMats: THREE.SpriteMaterial[] = [];
    for (const c of lavaCaps) {
      const elev = this.state?.tiles[c.y * this.w + c.x]?.elevation ?? 0;
      const fm = new THREE.SpriteMaterial({ map: this.glowTex, color: new THREE.Color(0xff6600), transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending });
      const fs = new THREE.Sprite(fm);
      fs.scale.setScalar(0.1);
      fs.position.set(this.worldX(c.x), this.tileTopY(elev) + 0.3, this.worldZ(c.y));
      scene.add(fs); capFlashes.push(fs); capFlashMats.push(fm);
    }

    let t = 0;
    let phase = 0;
    onAudio("lava_erupt", { dur: SHAKE_DUR + CONSUME_DUR });

    this.effects.push({
      update(dt) {
        t += dt;

        // === Phase 0: tile shake ===
        if (phase === 0) {
          const sp = Math.min(t / SHAKE_DUR, 1);
          const amp = sp * 0.055;
          for (let i = 0; i < shakeMeshes.length; i++) {
            const o = origPos[i];
            shakeMeshes[i].position.set(
              o.x + (Math.random() - 0.5) * amp * 2,
              o.y + (Math.random() - 0.5) * amp * 0.4,
              o.z + (Math.random() - 0.5) * amp * 2,
            );
          }
          if (sp >= 1) {
            phase = 1;
            for (let i = 0; i < shakeMeshes.length; i++) shakeMeshes[i].position.copy(origPos[i]);
            if (lavaCaps.length) onAudio("lava_consume");
          }
          return true;
        }

        // === Phase 1: tiles turn lava orange; pieces sink ===
        const cp     = Math.min((t - SHAKE_DUR) / CONSUME_DUR, 1);
        const cpEase = cp * cp * (3 - 2 * cp); // smoothstep

        // Animate tile colors toward lava
        for (let i = 0; i < shakeMeshes.length; i++) {
          tmData[i].topMat.color.lerpColors(origTopCol[i], lavaTopCol, cpEase);
          const topStd = tmData[i].topMat instanceof THREE.MeshStandardMaterial ? tmData[i].topMat as THREE.MeshStandardMaterial : null;
          if (topStd) {
            topStd.emissive.lerpColors(origEmissive[i], lavaEmissive, cpEase);
            topStd.emissiveIntensity = origEmissInt[i]  + (1.3   - origEmissInt[i])  * cpEase;
            topStd.roughness         = origRoughness[i] + (0.5   - origRoughness[i]) * cpEase;
            topStd.opacity           = origOpacity[i]   + (0.92  - origOpacity[i])   * cpEase;
          }
          tmData[i].sideMat.color.lerpColors(origSideCol[i], lavaSideCol, cpEase);
        }

        // Pieces sink into the rising lava (no orange — the TILE is what turns orange)
        for (let i = 0; i < lavaCaps.length; i++) {
          const pv = capPVs[i]; if (!pv) continue;
          const sinkP  = Math.min(cpEase * 1.7, 1);
          const scale  = Math.max(0, 1 - sinkP * 1.05);
          const sinkY  = capInitPos[i].y - sinkP * 0.42;
          pv.group.scale.setScalar(scale);
          pv.group.position.set(capInitPos[i].x, sinkY, capInitPos[i].z);
          pv.target.set(capInitPos[i].x, sinkY, capInitPos[i].z);
          if (scale <= 0.01) pv.group.visible = false;
          // Flash as piece is fully consumed
          const fp = cp < 0.35 ? cp / 0.35 : Math.max(0, 1 - (cp - 0.35) / 0.65);
          capFlashMats[i].opacity      = fp * 0.85;
          capFlashes[i].scale.setScalar(0.1 + fp * 3.0);
        }

        if (cp >= 1 || (lavaCaps.length === 0 && t >= SHAKE_DUR + 0.25)) {
          setTimeout(onComplete, 120);
          return false;
        }
        return true;
      },
      dispose() {
        for (let i = 0; i < shakeMeshes.length; i++) shakeMeshes[i].position.copy(origPos[i]);
        capFlashes.forEach((s) => scene.remove(s));
        capFlashMats.forEach((m) => m.dispose());
        for (let i = 0; i < capPVs.length; i++) {
          const pv = capPVs[i]; if (!pv) continue;
          pv.group.scale.setScalar(1);
          pv.group.visible = true;
          pv.group.position.copy(capInitPos[i]);
          pv.target.copy(capInitPos[i]);
        }
      },
    });
  }

  // --- Permanent power-up acquisition animations (heavy / mechanical) --------

  private playPickupAnim(pv: PieceView, kind: "outline" | "boosters" | "eyes" | "antenna"): void {
    this.onCue?.(
      kind === "outline" ? "pickup_jumpproof" :
      kind === "boosters" ? "pickup_climb" :
      kind === "eyes" ? "pickup_diagonal" : "pickup_grow",
    );
    if (kind === "outline") {
      // Jump-proof shield reveal (noise-dissolve, uReveal 1 → 0) is driven in frame() by
      // pv.shieldVisible; the only thing to do on pickup is the SFX cue fired above.

    } else if (kind === "boosters") {
      // Boosters drop in from above with a heavy slam + impact dust ring.
      pv.boosters.position.y = 0.5;
      pv.boosters.scale.setScalar(0);
      const dustMat = new THREE.MeshBasicMaterial({ color: 0x8ab4d4, transparent: true, opacity: 0.7, depthWrite: false, blending: THREE.AdditiveBlending });
      const dust = new THREE.Mesh(new THREE.TorusGeometry(0.38, 0.04, 6, 36), dustMat);
      dust.rotation.x = Math.PI / 2;
      dust.position.y = 0.02;
      dust.scale.setScalar(0.4);
      pv.group.add(dust);
      const DROP = 1.1;
      let t = 0;
      this.effects.push({
        update(dt) {
          t += dt;
          const p = Math.min(t / DROP, 1);
          // Cubic ease-in — slow at first, slams down
          const ep = p * p * p;
          pv.boosters.position.y = 0.5 * (1 - ep);
          pv.boosters.scale.setScalar(0.2 + ep * 0.9);
          // Impact ring expands on landing
          if (p > 0.85) {
            const ip = (p - 0.85) / 0.15;
            dust.scale.setScalar(0.4 + ip * 1.8);
            dustMat.opacity = 0.7 * (1 - ip);
          }
          if (p >= 1) {
            pv.boosters.position.y = 0;
            pv.boosters.scale.setScalar(1);
            pv.group.remove(dust); dust.geometry.dispose(); dustMat.dispose();
            return false;
          }
          return true;
        },
        dispose() {
          pv.boosters.position.y = 0; pv.boosters.scale.setScalar(1);
          if (dust.parent) { dust.parent.remove(dust); }
          dust.geometry.dispose(); dustMat.dispose();
        },
      });

    } else if (kind === "eyes") {
      // Eyes pop in one by one (200 ms apart) with a heavy bounce.
      pv.eyes.children.forEach((e) => (e as THREE.Mesh).scale.setScalar(0));
      const count = pv.eyes.children.length;
      const DELAY2 = 0.2; const EYE_DUR = 0.35;
      let t = 0;
      this.effects.push({
        update(dt) {
          t += dt;
          for (let i = 0; i < count; i++) {
            const p = Math.max(0, Math.min(1, (t - i * DELAY2) / EYE_DUR));
            const s = p < 0.5 ? (p / 0.5) * 1.5 : 1.5 - ((p - 0.5) / 0.5) * 0.5;
            (pv.eyes.children[i] as THREE.Mesh).scale.setScalar(Math.max(0, s));
          }
          if (t >= count * DELAY2 + EYE_DUR + 0.1) {
            pv.eyes.children.forEach((e) => (e as THREE.Mesh).scale.setScalar(1));
            return false;
          }
          return true;
        },
        dispose() { pv.eyes.children.forEach((e) => (e as THREE.Mesh).scale.setScalar(1)); },
      });

    } else {
      // Antenna shoots up fast then settles with a spring bounce, impact dust ring at top.
      const ts = pv.antenna.scale.x;
      pv.antenna.scale.set(ts, 0, ts);
      const SHOOT = 1.0;
      let t = 0;
      this.effects.push({
        update(dt) {
          t += dt;
          const p = Math.min(t / SHOOT, 1);
          // Fast shoot with overshoot spring
          const ep = p < 0.6 ? (p / 0.6) * 1.25 : 1.25 - ((p - 0.6) / 0.4) * 0.25;
          pv.antenna.scale.set(ts, Math.max(0, ep) * ts, ts);
          if (p >= 1) { pv.antenna.scale.setScalar(ts); return false; }
          return true;
        },
        dispose() { pv.antenna.scale.setScalar(ts); },
      });
    }
  }

  // --- Teleport: shake → flash out → reappear at destination ----------------

  private startTeleportEffect(
    pieceId: string,
    from: { x: number; y: number },
    to: { x: number; y: number },
    onComplete: () => void,
    onAudio: AudioCb,
  ): void {
    const pv = this.pieceMeshes.get(pieceId);
    if (!pv) { onComplete(); return; }

    const toElev = this.state?.tiles[to.y * this.w + to.x]?.elevation ?? 0;
    const toWX = this.worldX(to.x);
    const toWY = this.tileTopY(toElev) + PIECE_LIFT;
    const toWZ = this.worldZ(to.y);

    const srcPos = pv.group.position.clone();
    pv.target.copy(srcPos); // freeze lerp at source

    const flashMat = new THREE.SpriteMaterial({
      map: this.glowTex, color: new THREE.Color(0xffffff),
      transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending,
    });
    const flash = new THREE.Sprite(flashMat);
    flash.scale.setScalar(0);
    flash.position.copy(srcPos);
    this.scene.add(flash);

    const scene = this.scene;
    const SHAKE_DUR = 0.35, FLASH_DUR = 0.18, HOLD_DUR = 1.7, ARRIVE_DUR = 0.45;
    let phase: "shake" | "flash_out" | "hold" | "flash_in" | "arrive" = "shake";
    let t = 0;
    onAudio("teleport_charge");

    this.effects.push({
      update(dt) {
        t += dt;
        if (phase === "shake") {
          const p = Math.min(t / SHAKE_DUR, 1);
          const amp = p * 0.065;
          pv.group.position.set(
            srcPos.x + (Math.random() - 0.5) * amp * 2,
            srcPos.y + (Math.random() - 0.5) * amp,
            srcPos.z + (Math.random() - 0.5) * amp * 2,
          );
          if (p >= 1) {
            pv.group.position.copy(srcPos);
            phase = "flash_out"; t = 0;
            onAudio("teleport_out");
          }
          return true;
        }
        if (phase === "flash_out") {
          const p = Math.min(t / FLASH_DUR, 1);
          const fp = p < 0.35 ? p / 0.35 : 1 - (p - 0.35) / 0.65;
          flash.position.copy(pv.group.position);
          flash.scale.setScalar(fp * 3.5);
          flashMat.opacity = fp;
          if (p >= 1) {
            phase = "hold"; t = 0;
            pv.group.visible = false;
            flash.scale.setScalar(0);
          }
          return true;
        }
        if (phase === "hold") {
          if (t >= HOLD_DUR) {
            phase = "flash_in"; t = 0;
            pv.group.position.set(toWX, toWY, toWZ);
            pv.target.set(toWX, toWY, toWZ);
            pv.group.visible = true;
            flash.position.set(toWX, toWY + 0.2, toWZ);
            onAudio("teleport_in");
          }
          return true;
        }
        if (phase === "flash_in") {
          const p = Math.min(t / FLASH_DUR, 1);
          const fp = p < 0.35 ? p / 0.35 : 1 - (p - 0.35) / 0.65;
          flash.scale.setScalar(fp * 3.5);
          flashMat.opacity = fp;
          if (p >= 1) { flash.scale.setScalar(0); phase = "arrive"; t = 0; }
          return true;
        }
        // arrive: bounce-in scale
        const p = Math.min(t / ARRIVE_DUR, 1);
        const s = 1 + Math.sin(p * Math.PI * 3) * 0.09 * (1 - p);
        pv.group.scale.setScalar(s);
        if (p >= 1) { pv.group.scale.setScalar(1); setTimeout(onComplete, 50); return false; }
        return true;
      },
      dispose() {
        scene.remove(flash); flashMat.dispose();
        pv.group.scale.setScalar(1);
        pv.group.visible = true;
      },
    });
  }

  // --- Sniper Sight: scope emerges, spins, aims, fires projectile ------------

  private startSniperEffect(
    shooterId: string,
    from: { x: number; y: number },
    target: { id: string; x: number; y: number },
    onComplete: () => void,
    onAudio: AudioCb,
  ): void {
    const fromElev = this.state?.tiles[from.y * this.w + from.x]?.elevation ?? 0;
    const tgtElev  = this.state?.tiles[target.y * this.w + target.x]?.elevation ?? 0;
    const fWX = this.worldX(from.x),   fWY = this.tileTopY(fromElev) + 0.3,  fWZ = this.worldZ(from.y);
    const tWX = this.worldX(target.x), tWY = this.tileTopY(tgtElev)  + 0.15, tWZ = this.worldZ(target.y);

    const scene = this.scene;
    const pieceMeshes = this.pieceMeshes;

    const metalMat = new THREE.MeshStandardMaterial({ color: 0x445566, metalness: 0.95, roughness: 0.15 });
    const body = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.048, 0.46, 8), metalMat);
    body.position.y = 0.23;
    const scopeBody = new THREE.Mesh(new THREE.CylinderGeometry(0.052, 0.052, 0.26, 12), metalMat);
    scopeBody.rotation.z = Math.PI / 2;
    scopeBody.position.y = 0.39;
    const muzzleGeo = new THREE.ConeGeometry(0.032, 0.09, 8);
    const muzzleMat = new THREE.MeshBasicMaterial({ color: 0xff8800, blending: THREE.AdditiveBlending, transparent: true, opacity: 0, depthWrite: false });
    const muzzle = new THREE.Mesh(muzzleGeo, muzzleMat);
    muzzle.position.y = 0.5;

    const sniperGroup = new THREE.Group();
    sniperGroup.add(body, scopeBody, muzzle);
    sniperGroup.position.set(fWX, fWY - 0.4, fWZ);
    sniperGroup.scale.setScalar(0);
    scene.add(sniperGroup);

    // Red aim-line
    const aimBuf = new Float32Array([fWX, fWY, fWZ, fWX, fWY, fWZ]);
    const aimAttr = new THREE.BufferAttribute(aimBuf, 3);
    aimAttr.setUsage(THREE.DynamicDrawUsage);
    const aimGeo = new THREE.BufferGeometry();
    aimGeo.setAttribute("position", aimAttr);
    const aimMat = new THREE.LineBasicMaterial({ color: 0xff2200, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending });
    const aimLine = new THREE.Line(aimGeo, aimMat);
    scene.add(aimLine);

    // Projectile + impact
    const projMat = new THREE.SpriteMaterial({ map: this.glowTex, color: new THREE.Color(0xffcc44), transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending });
    const proj = new THREE.Sprite(projMat);
    proj.scale.setScalar(0.4);
    proj.position.set(fWX, fWY, fWZ);
    scene.add(proj);

    const impactMat = new THREE.SpriteMaterial({ map: this.glowTex, color: new THREE.Color(0xff5500), transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending });
    const impactSprite = new THREE.Sprite(impactMat);
    impactSprite.scale.setScalar(0.1);
    impactSprite.position.set(tWX, tWY, tWZ);
    scene.add(impactSprite);

    const aimAngle = Math.atan2(tWX - fWX, tWZ - fWZ);
    const EMERGE = 0.45, SPIN = 0.7, AIM = 0.35, FIRE = 0.22, IMPACT = 0.55;
    let phase: "emerge" | "spin" | "aim" | "fire" | "impact" = "emerge";
    let t = 0;
    onAudio("sniper_deploy");

    this.effects.push({
      update(dt) {
        t += dt;
        if (phase === "emerge") {
          const p = Math.min(t / EMERGE, 1);
          const ep = 1 - Math.pow(1 - p, 2);
          sniperGroup.scale.setScalar(ep);
          sniperGroup.position.y = fWY - 0.4 + 0.4 * ep;
          if (p >= 1) { phase = "spin"; t = 0; }
          return true;
        }
        if (phase === "spin") {
          const p = Math.min(t / SPIN, 1);
          // Two full rotations ease-out, landing on aimAngle
          sniperGroup.rotation.y = aimAngle + Math.PI * 4 * (1 - (1 - p) * (1 - p));
          // Aim line appears in last 30%
          const lp = Math.max(0, (p - 0.7) / 0.3);
          aimBuf[3] = fWX + (tWX - fWX) * lp;
          aimBuf[4] = fWY + (tWY - fWY) * lp;
          aimBuf[5] = fWZ + (tWZ - fWZ) * lp;
          aimAttr.needsUpdate = true;
          aimMat.opacity = lp * 0.75;
          if (p >= 1) { sniperGroup.rotation.y = aimAngle; phase = "aim"; t = 0; onAudio("sniper_lock"); }
          return true;
        }
        if (phase === "aim") {
          aimMat.opacity = 0.4 + Math.sin(t * 28) * 0.35;
          muzzleMat.opacity = Math.min(t / AIM, 1) * 0.7;
          muzzle.scale.setScalar(1 + Math.min(t / AIM, 1) * 0.6);
          if (t >= AIM) { phase = "fire"; t = 0; aimMat.opacity = 0; projMat.opacity = 1; onAudio("sniper_fire"); }
          return true;
        }
        if (phase === "fire") {
          const p = Math.min(t / FIRE, 1);
          proj.position.set(fWX + (tWX - fWX) * p, fWY + (tWY - fWY) * p, fWZ + (tWZ - fWZ) * p);
          muzzleMat.opacity = Math.max(0, 0.7 - p * 2);
          if (p >= 1) {
            projMat.opacity = 0;
            const pv = pieceMeshes.get(target.id);
            if (pv) pv.group.visible = false;
            phase = "impact"; t = 0;
            sniperGroup.scale.setScalar(0);
            onAudio("sniper_hit");
          }
          return true;
        }
        // impact
        const p = Math.min(t / IMPACT, 1);
        const fp = p < 0.25 ? p / 0.25 : Math.max(0, 1 - (p - 0.25) / 0.75);
        impactSprite.scale.setScalar(fp * 3.2);
        impactMat.opacity = fp * 0.9;
        if (p >= 1) { setTimeout(onComplete, 80); return false; }
        return true;
      },
      dispose() {
        [body, scopeBody, muzzle].forEach((m) => m.geometry.dispose());
        metalMat.dispose(); muzzleMat.dispose();
        scene.remove(sniperGroup);
        aimGeo.dispose(); aimMat.dispose(); scene.remove(aimLine);
        projMat.dispose(); scene.remove(proj);
        impactMat.dispose(); scene.remove(impactSprite);
      },
    });
  }

  // --- Tectonic Shift: earthquake board shake --------------------------------

  private startTectonicEffect(onComplete: () => void, onAudio: (evt: string) => void): void {
    const SHAKE_DUR = 1.3;
    const origPos = this.boardGroup.position.clone();
    const boardGroup = this.boardGroup;
    let t = 0;
    onAudio("tectonic_rumble");
    this.effects.push({
      update(dt) {
        t += dt;
        const p = Math.min(t / SHAKE_DUR, 1);
        const amp = Math.sin(p * Math.PI) * 0.1; // ramp up then down
        boardGroup.position.set(
          origPos.x + (Math.random() - 0.5) * amp * 2,
          origPos.y + (Math.random() - 0.5) * amp * 0.5,
          origPos.z + (Math.random() - 0.5) * amp * 2,
        );
        if (p >= 1) { boardGroup.position.copy(origPos); setTimeout(onComplete, 100); return false; }
        return true;
      },
      dispose() { boardGroup.position.copy(origPos); },
    });
  }

  // --- Multiply: mitosis — piece pinches then a clone arcs to the new tile --

  private startMultiplyEffect(
    pieceId: string,
    from: { x: number; y: number },
    spawnTile: { x: number; y: number },
    onComplete: () => void,
    onAudio: AudioCb,
  ): void {
    const pv = this.pieceMeshes.get(pieceId);
    if (!pv) { onComplete(); return; }

    const fromElev  = this.state?.tiles[from.y * this.w + from.x]?.elevation ?? 0;
    const spawnElev = this.state?.tiles[spawnTile.y * this.w + spawnTile.x]?.elevation ?? 0;
    const fWX = this.worldX(from.x),       fWY = this.tileTopY(fromElev) + PIECE_LIFT,  fWZ = this.worldZ(from.y);
    const sWX = this.worldX(spawnTile.x),  sWY = this.tileTopY(spawnElev) + PIECE_LIFT, sWZ = this.worldZ(spawnTile.y);

    // Clone the piece group for the "child" half that travels to the spawn tile.
    const clone = pv.group.clone(true);
    clone.position.set(fWX, fWY, fWZ);
    this.scene.add(clone);

    const scene = this.scene;
    const PINCH = 0.28, MOVE = 0.45, SETTLE = 0.25;
    let phase: "pinch" | "move" | "settle" = "pinch";
    let t = 0;

    this.effects.push({
      update(dt) {
        t += dt;
        if (phase === "pinch") {
          const p = Math.min(t / PINCH, 1);
          // Squeeze laterally, stretch vertically
          const px = 1 - p * 0.38;
          const py = 1 + p * 0.22;
          pv.group.scale.set(px, py, px);
          clone.scale.copy(pv.group.scale);
          if (p >= 1) {
            phase = "move"; t = 0;
            pv.group.scale.set(1, 1, 1); // parent snaps back
            onAudio("multiply_split");
          }
          return true;
        }
        if (phase === "move") {
          const p = Math.min(t / MOVE, 1);
          const ep = 1 - Math.pow(1 - p, 2);
          const arcY = Math.sin(p * Math.PI) * 0.5; // arc up then down
          clone.position.set(fWX + (sWX - fWX) * ep, fWY + (sWY - fWY) * ep + arcY, fWZ + (sWZ - fWZ) * ep);
          const s = p < 0.6 ? 0.55 + p / 0.6 * 0.55 : 1.1 - (p - 0.6) / 0.4 * 0.1;
          clone.scale.setScalar(Math.max(0.1, s));
          if (p >= 1) { phase = "settle"; t = 0; onAudio("multiply_land"); }
          return true;
        }
        // settle: clone does a small bounce at landing
        const p = Math.min(t / SETTLE, 1);
        clone.scale.setScalar(1 + Math.sin(p * Math.PI * 2.5) * 0.07 * (1 - p));
        if (p >= 1) { setTimeout(onComplete, 50); return false; }
        return true;
      },
      dispose() {
        scene.remove(clone);
        pv.group.scale.set(1, 1, 1);
      },
    });
  }

  // --- Lava walk-in death (turn-start kills, no powerActivated event) --------

  private startLavaDeathEffect(
    caps: { id: string; x: number; y: number }[],
    onComplete: () => void,
    onAudio: AudioCb,
  ): void {
    // Shorter version of the lava effect — lava is already established,
    // just show the piece heating up and obsidianifying.
    const HEAT = 0.65;
    const OBSID = 0.5;
    const pieceMeshes = this.pieceMeshes;
    const scene = this.scene;

    const flashes: THREE.Sprite[] = [];
    const flashMats: THREE.SpriteMaterial[] = [];
    for (const c of caps) {
      const elev = this.state?.tiles[c.y * this.w + c.x]?.elevation ?? 0;
      const fm = new THREE.SpriteMaterial({ map: this.glowTex, color: new THREE.Color(0xff5500), transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending });
      const fs = new THREE.Sprite(fm);
      fs.scale.setScalar(0.1);
      fs.position.set(this.worldX(c.x), this.tileTopY(elev) + 0.4, this.worldZ(c.y));
      scene.add(fs); flashes.push(fs); flashMats.push(fm);
    }

    let t = 0; let phase = 0;
    onAudio("lava_burn");

    this.effects.push({
      update(dt) {
        t += dt;
        if (phase === 0) {
          const hp = Math.min(t / HEAT, 1);
          for (const c of caps) {
            const pv = pieceMeshes.get(c.id);
            if (!pv) continue;
            const heat = new THREE.Color(0xff8800).lerp(new THREE.Color(0xff1100), hp);
            pv.glowMat.color.copy(heat); pv.glowMat.emissive.copy(heat);
            pv.glowMat.emissiveIntensity = 1.5 + hp * 4;
            pv.group.scale.setScalar(1 + Math.sin(t * 28) * 0.035);
          }
          if (hp >= 1) { phase = 1; t = 0; }
          return true;
        }
        const op = Math.min(t / OBSID, 1);
        for (let i = 0; i < caps.length; i++) {
          const pv = pieceMeshes.get(caps[i].id);
          if (!pv) continue;
          const bl = new THREE.Color(0xff1100).lerp(new THREE.Color(0x060402), op);
          pv.glowMat.color.copy(bl); pv.glowMat.emissive.copy(bl);
          pv.glowMat.emissiveIntensity = Math.max(0, 2.5 - op * 3.5);
          pv.group.scale.setScalar(Math.max(0, 1 - op * 0.9));
          const fp = op < 0.45 ? op / 0.45 : Math.max(0, 1 - (op - 0.45) / 0.55);
          flashMats[i].opacity = fp * 0.9; flashes[i].scale.setScalar(fp * 3);
          if (op >= 1) pv.group.visible = false;
        }
        if (op >= 1) { setTimeout(onComplete, 120); return false; }
        return true;
      },
      dispose() {
        flashes.forEach((s) => scene.remove(s));
        flashMats.forEach((m) => m.dispose());
        for (const pv of pieceMeshes.values()) { pv.group.scale.setScalar(1); pv.group.visible = true; }
      },
    });
  }

  // --- Refurb: obsidian evaporates, acid bubbles up, then tiles clear --------

  private startRefurbEffect(
    obsidianTiles: { x: number; y: number }[],
    acidTiles: { x: number; y: number }[],
    onComplete: () => void,
    onAudio: AudioCb,
  ): void {
    const DUR = 0.75;
    const scene = this.scene;
    const obsidianPool = this.obsidianPool;
    const glowTex = this.glowTex;

    // Obsidian: shrink + green smoke sprite rising upward
    const smokeSprites: THREE.Sprite[] = [];
    const smokeMats: THREE.SpriteMaterial[] = [];
    for (const t of obsidianTiles) {
      const elev = this.state?.tiles[t.y * this.w + t.x]?.elevation ?? 0;
      const sm = new THREE.SpriteMaterial({ map: glowTex, color: new THREE.Color(0x44cc88), transparent: true, opacity: 0.8, depthWrite: false, blending: THREE.AdditiveBlending });
      const ss = new THREE.Sprite(sm);
      ss.scale.setScalar(0.6);
      ss.position.set(this.worldX(t.x), this.tileTopY(elev) + 0.3, this.worldZ(t.y));
      scene.add(ss); smokeSprites.push(ss); smokeMats.push(sm);
    }

    // Acid: small bubble sprites that pop
    const bubbleSprites: THREE.Sprite[] = [];
    const bubbleMats: THREE.SpriteMaterial[] = [];
    for (const t of acidTiles) {
      for (let k = 0; k < 4; k++) {
        const bm = new THREE.SpriteMaterial({ map: glowTex, color: new THREE.Color(0x44ff88), transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending });
        const bs = new THREE.Sprite(bm);
        bs.scale.setScalar(0.05);
        const ox = (Math.random() - 0.5) * 0.6;
        const oz = (Math.random() - 0.5) * 0.6;
        bs.position.set(this.worldX(t.x) + ox, this.tileTopY(0) + 0.1 + Math.random() * 0.3, this.worldZ(t.y) + oz);
        bs.userData = { delay: k * 0.12 + Math.random() * 0.1 };
        scene.add(bs); bubbleSprites.push(bs); bubbleMats.push(bm);
      }
    }

    onAudio("refurb_clean");
    let t = 0;

    this.effects.push({
      update(dt) {
        t += dt;
        const p = Math.min(t / DUR, 1);

        // Obsidian evaporation: mesh shrinks, smoke rises
        for (let i = 0; i < obsidianTiles.length; i++) {
          const key = obsidianTiles[i].x + "," + obsidianTiles[i].y;
          const om = obsidianPool.get(key);
          if (om) { om.scale.setScalar(Math.max(0, 1 - p * 1.3)); }
          // Smoke rises and fades
          smokeSprites[i].position.y += dt * 0.5;
          smokeSprites[i].scale.setScalar(0.6 + p * 1.5);
          smokeMats[i].opacity = 0.8 * (1 - p);
        }

        // Acid bubbles: each pops with a delay
        for (let i = 0; i < bubbleSprites.length; i++) {
          const delay = bubbleSprites[i].userData.delay as number;
          const bp = Math.max(0, Math.min(1, (t - delay) / 0.28));
          const fp = bp < 0.5 ? bp / 0.5 : Math.max(0, 1 - (bp - 0.5) / 0.5);
          bubbleSprites[i].scale.setScalar(fp * 0.45);
          bubbleMats[i].opacity = fp * 0.85;
        }

        if (p >= 1) { setTimeout(onComplete, 100); return false; }
        return true;
      },
      dispose() {
        smokeSprites.forEach((s) => scene.remove(s));
        smokeMats.forEach((m) => m.dispose());
        bubbleSprites.forEach((s) => scene.remove(s));
        bubbleMats.forEach((m) => m.dispose());
        // Reset obsidian scales (setState will rebuild them or remove them)
        for (const om of obsidianPool.values()) om.scale.setScalar(1);
      },
    });
  }

  // --- Pilfer / Learn: squash-stretched energy orbs sucked from pieces to caster ---

  private startPilferLearnEffect(
    caster: ClientPiece,
    sources: ClientPiece[],
    onComplete: () => void,
    onAudio: AudioCb,
  ): void {
    const FLY_DUR = 1.8; // slow "suck-out" extraction feel
    const scene = this.scene;

    const casterElev = this.state?.tiles[caster.y * this.w + caster.x]?.elevation ?? 0;
    const cWX = this.worldX(caster.x);
    const cWY = this.tileTopY(casterElev) + 0.3;
    const cWZ = this.worldZ(caster.y);

    const orbs: THREE.Mesh[] = [];
    const orbGeos: THREE.SphereGeometry[] = [];
    const orbMats: THREE.MeshStandardMaterial[] = [];
    const orbSrc: { wx: number; wy: number; wz: number }[] = [];
    const yUp = new THREE.Vector3(0, 1, 0);

    for (const p of sources) {
      const elev = this.state?.tiles[p.y * this.w + p.x]?.elevation ?? 0;
      const geo = new THREE.SphereGeometry(0.12, 8, 6);
      const mat = new THREE.MeshStandardMaterial({
        color: 0xffe49a, emissive: new THREE.Color(0xffcc44), emissiveIntensity: 2.2,
        transparent: true, opacity: 0.9, depthWrite: false, roughness: 0.4, metalness: 0,
      });
      const mesh = new THREE.Mesh(geo, mat);
      const wx = this.worldX(p.x), wy = this.tileTopY(elev) + 0.3, wz = this.worldZ(p.y);
      mesh.position.set(wx, wy, wz);
      scene.add(mesh);
      orbs.push(mesh); orbGeos.push(geo); orbMats.push(mat); orbSrc.push({ wx, wy, wz });
    }

    if (!orbs.length) { onComplete(); return; }

    const dirVec = new THREE.Vector3();
    let t = 0;
    let absorbed = false;
    onAudio("drain_start", { dur: FLY_DUR });
    this.effects.push({
      update(dt) {
        t += dt;
        const p = Math.min(t / FLY_DUR, 1);
        if (!absorbed && p >= 0.9) { absorbed = true; onAudio("drain_absorb"); }
        // Strong ease-in: slow pull at start, accelerating rush to caster
        const ep = p * p * p;
        for (let i = 0; i < orbs.length; i++) {
          const s = orbSrc[i];
          const arcY = Math.sin(p * Math.PI) * 0.9;
          const nx = s.wx + (cWX - s.wx) * ep;
          const ny = s.wy + (cWY - s.wy) * ep + arcY;
          const nz = s.wz + (cWZ - s.wz) * ep;
          orbs[i].position.set(nx, ny, nz);
          orbMats[i].opacity = p < 0.88 ? 0.9 : 0.9 * (1 - (p - 0.88) / 0.12);

          // Squash-stretch: elongate along the velocity direction
          dirVec.set(cWX - nx, cWY - ny, cWZ - nz);
          const dist = dirVec.length();
          if (dist > 1e-4) {
            dirVec.divideScalar(dist);
            orbs[i].quaternion.setFromUnitVectors(yUp, dirVec);
          }
          const stretch = 1 + p * 3.5;
          const squash = 1 / Math.sqrt(stretch);
          orbs[i].scale.set(squash * 0.12, stretch * 0.12, squash * 0.12);
        }
        if (p >= 1) { setTimeout(onComplete, 80); return false; }
        return true;
      },
      dispose() {
        orbs.forEach((m) => scene.remove(m));
        orbGeos.forEach((g) => g.dispose());
        orbMats.forEach((m) => m.dispose());
      },
    });
  }

  // --- Beneficiary: spirit-bomb — orbs fly to board center, merge, crash onto caster ---

  private startBeneficiaryEffect(
    caster: ClientPiece,
    allies: ClientPiece[],
    onComplete: () => void,
    onAudio: AudioCb,
  ): void {
    const RISE_DUR = 2.2;  // allies slowly spiral energy upward
    const HOLD_DUR = 1.8;  // spirit bomb charges, pulses, builds menace
    const CRASH_DUR = 1.6; // sun crashes with gravitational weight
    const scene = this.scene;
    const glowTex = this.glowTex;

    const casterElev = this.state?.tiles[caster.y * this.w + caster.x]?.elevation ?? 0;
    const casterWX = this.worldX(caster.x), casterWZ = this.worldZ(caster.y);
    const casterY = this.tileTopY(casterElev) + 0.3;

    const pivotX = 0, pivotZ = 0, pivotY = 6.5;

    // Ally energy orbs — larger, brighter sprites
    const orbs: THREE.Sprite[] = [];
    const orbMats: THREE.SpriteMaterial[] = [];
    const orbSrc: { wx: number; wy: number; wz: number }[] = [];

    for (const p of allies) {
      const elev = this.state?.tiles[p.y * this.w + p.x]?.elevation ?? 0;
      const mat = new THREE.SpriteMaterial({
        map: glowTex, color: new THREE.Color(0x88ddff),
        transparent: true, opacity: 0.95, depthWrite: false, blending: THREE.AdditiveBlending,
      });
      const sp = new THREE.Sprite(mat);
      const wx = this.worldX(p.x), wy = this.tileTopY(elev) + 0.3, wz = this.worldZ(p.y);
      sp.scale.setScalar(0.9); sp.position.set(wx, wy, wz);
      scene.add(sp); orbs.push(sp); orbMats.push(mat); orbSrc.push({ wx, wy, wz });
    }

    // Solid glowing sun mesh — the spirit bomb
    const sunGeo = new THREE.SphereGeometry(0.5, 24, 16);
    const sunMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(0xffee55),
      emissive: new THREE.Color(0xffaa00),
      emissiveIntensity: 3.0,
      roughness: 0.25,
      metalness: 0.1,
      transparent: true,
      opacity: 0,
    });
    const sunMesh = new THREE.Mesh(sunGeo, sunMat);
    sunMesh.position.set(pivotX, pivotY, pivotZ);
    scene.add(sunMesh);

    // Outer corona glow aura
    const coronaMat = new THREE.SpriteMaterial({
      map: glowTex, color: new THREE.Color(0xff9900),
      transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending,
    });
    const corona = new THREE.Sprite(coronaMat);
    corona.scale.setScalar(0.1); corona.position.set(pivotX, pivotY, pivotZ);
    scene.add(corona);

    // Impact flash on landing
    const flashMat = new THREE.SpriteMaterial({
      map: glowTex, color: new THREE.Color(0xffffff),
      transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending,
    });
    const flash = new THREE.Sprite(flashMat);
    flash.scale.setScalar(0.1); flash.position.set(casterWX, casterY, casterWZ);
    scene.add(flash);

    let t = 0; let phase: "rise" | "hold" | "crash" = "rise";
    onAudio("beneficiary_gather");

    this.effects.push({
      update(dt) {
        t += dt;

        if (phase === "rise") {
          const p = Math.min(t / RISE_DUR, 1);
          const ep = 1 - Math.pow(1 - p, 3); // strong ease-out pull to center
          for (let i = 0; i < orbs.length; i++) {
            const s = orbSrc[i];
            // Slight outward spiral before converging (adds drama)
            const spiral = Math.sin(p * Math.PI) * 0.5;
            const angle = (i / Math.max(orbs.length, 1)) * Math.PI * 2 + p * 2;
            orbs[i].position.set(
              s.wx + (pivotX - s.wx) * ep + Math.cos(angle) * spiral * (1 - ep),
              s.wy + (pivotY - s.wy) * ep,
              s.wz + (pivotZ - s.wz) * ep + Math.sin(angle) * spiral * (1 - ep),
            );
            orbMats[i].opacity = Math.max(0, 1 - p * 1.1);
            orbs[i].scale.setScalar(0.9 + p * 0.7); // swell as they travel
          }
          // Sun solidifies as energy arrives
          sunMat.opacity = p * 0.92;
          sunMesh.scale.setScalar(0.15 + p * 1.3);
          sunMat.emissiveIntensity = 1.5 + p * 4.0;
          coronaMat.opacity = p * 0.65;
          corona.scale.setScalar(0.5 + p * 4.5);
          if (p >= 1) { phase = "hold"; t = 0; onAudio("beneficiary_charge"); }
          return true;
        }

        if (phase === "hold") {
          const p = Math.min(t / HOLD_DUR, 1);
          // Three slow pulses — like a heartbeat building power
          const pulse = Math.sin(p * Math.PI * 6) * 0.5;
          sunMesh.scale.setScalar(1.45 + pulse * 0.35);
          sunMat.emissiveIntensity = 5.5 + pulse * 3.5;
          coronaMat.opacity = 0.7 + pulse * 0.28;
          corona.scale.setScalar(4.8 + pulse * 2.0);
          // Gentle bob at the apex
          sunMesh.position.set(pivotX, pivotY + Math.sin(p * Math.PI * 3) * 0.12, pivotZ);
          corona.position.copy(sunMesh.position);
          if (p >= 1) { phase = "crash"; t = 0; onAudio("beneficiary_crash"); }
          return true;
        }

        // Crash: sun falls with gravity, grows as it builds momentum
        const p = Math.min(t / CRASH_DUR, 1);
        const ep = p * p * p; // cubic ease-in — feels heavy
        sunMesh.position.set(
          pivotX + (casterWX - pivotX) * ep,
          pivotY + (casterY - pivotY) * ep,
          pivotZ + (casterWZ - pivotZ) * ep,
        );
        corona.position.copy(sunMesh.position);

        // Grows as it falls, collapses on impact
        const grow = p < 0.8 ? 1.45 + p * 1.1 : Math.max(0.1, 2.33 - (p - 0.8) / 0.2 * 2.2);
        sunMesh.scale.setScalar(grow);
        corona.scale.setScalar(grow * 3.2);
        sunMat.emissiveIntensity = 5.0 + p * 5.0;
        sunMat.opacity = p < 0.88 ? 0.92 : 0.92 * (1 - (p - 0.88) / 0.12);
        coronaMat.opacity = p < 0.8 ? 0.7 : 0.7 * (1 - (p - 0.8) / 0.2);

        // Shockwave flash on impact
        if (p > 0.85) {
          const fp = (p - 0.85) / 0.15;
          flashMat.opacity = Math.max(0, 1.0 - fp);
          flash.scale.setScalar(fp * 6.5);
        }

        if (p >= 1) { setTimeout(onComplete, 130); return false; }
        return true;
      },
      dispose() {
        orbs.forEach((s) => scene.remove(s)); orbMats.forEach((m) => m.dispose());
        sunGeo.dispose(); sunMat.dispose(); scene.remove(sunMesh);
        coronaMat.dispose(); scene.remove(corona);
        flashMat.dispose(); scene.remove(flash);
      },
    });
  }

  // --- EMP Shock: radial ring or directional wavefronts ------------------------

  private startEmpShockEffect(
    caster: ClientPiece,
    shocked: ClientPiece[],
    orient: "row" | "column" | "radial",
    onComplete: () => void,
    onAudio: AudioCb,
  ): void {
    // A single flat glow strip covers the entire row or column (visible from
    // the top-down camera), replacing the old two-blade approach that caused
    // z-fighting and didn't span the full board. Shocked pieces flash in
    // sequence based on their distance from the caster.
    const FLASH = 0.12, HOLD = 0.72, FADE = 0.45;
    const scene       = this.scene;
    const glowTex     = this.glowTex;
    const pieceMeshes = this.pieceMeshes;
    const boardW      = this.w, boardH = this.h;

    const casterElev = this.state?.tiles[caster.y * this.w + caster.x]?.elevation ?? 0;
    const cx = this.worldX(caster.x), cz = this.worldZ(caster.y);
    const cy = this.tileTopY(casterElev);

    // ---- shocked-piece flash sprites (timed by distance) --------------------
    const flashes: THREE.Sprite[] = [], flashMats: THREE.SpriteMaterial[] = [];
    const hitTimes: number[] = [];
    let maxDist = 0.5;
    for (const sp of shocked) {
      let d = 0;
      if      (orient === "row")    d = Math.abs(this.worldX(sp.x) - cx);
      else if (orient === "column") d = Math.abs(this.worldZ(sp.y) - cz);
      else { const dx = this.worldX(sp.x) - cx, dz = this.worldZ(sp.y) - cz; d = Math.sqrt(dx * dx + dz * dz); }
      if (d > maxDist) maxDist = d;
    }
    for (const sp of shocked) {
      const selev = this.state?.tiles[sp.y * this.w + sp.x]?.elevation ?? 0;
      const fm = new THREE.SpriteMaterial({ map: glowTex, color: new THREE.Color(0x44ccff), transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending });
      const fs = new THREE.Sprite(fm);
      fs.scale.setScalar(0.1);
      fs.position.set(this.worldX(sp.x), this.tileTopY(selev) + 0.35, this.worldZ(sp.y));
      scene.add(fs); flashes.push(fs); flashMats.push(fm);
      let d = 0;
      if      (orient === "row")    d = Math.abs(this.worldX(sp.x) - cx);
      else if (orient === "column") d = Math.abs(this.worldZ(sp.y) - cz);
      else { const dx = this.worldX(sp.x) - cx, dz = this.worldZ(sp.y) - cz; d = Math.sqrt(dx * dx + dz * dz); }
      hitTimes.push(FLASH + (d / maxDist) * HOLD * 0.55);
    }

    // ---- main beam geometry -------------------------------------------------
    const geos: THREE.BufferGeometry[] = [];
    const waveMeshes: THREE.Mesh[] = [];
    const waveMats: THREE.MeshBasicMaterial[] = [];

    if (orient === "radial") {
      const geo = new THREE.TorusGeometry(0.3, 0.1, 8, 48);
      const mat = new THREE.MeshBasicMaterial({ color: 0x44ccff, transparent: true, opacity: 0.9, depthWrite: false, blending: THREE.AdditiveBlending });
      const ring = new THREE.Mesh(geo, mat);
      ring.rotation.x = Math.PI / 2;
      ring.position.set(cx, cy + 0.4, cz);
      scene.add(ring); waveMeshes.push(ring); waveMats.push(mat); geos.push(geo);
    } else if (orient === "row") {
      // Flat strip lying on the ground, spanning the full row width.
      // PlaneGeometry(W, H) + rotation.x=-PI/2 → W along world-X, H along world-Z.
      const geo = new THREE.PlaneGeometry(boardW + 0.6, 0.88);
      const mat = new THREE.MeshBasicMaterial({ color: 0x22aaee, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide });
      const strip = new THREE.Mesh(geo, mat);
      strip.rotation.x = -Math.PI / 2;
      strip.position.set(0, cy + 0.18, cz); // board-centered X, caster's row Z
      scene.add(strip); waveMeshes.push(strip); waveMats.push(mat); geos.push(geo);
    } else {
      // Column: flat strip, spanning the full column depth (world-Z direction).
      const geo = new THREE.PlaneGeometry(0.88, boardH + 0.6);
      const mat = new THREE.MeshBasicMaterial({ color: 0x22aaee, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide });
      const strip = new THREE.Mesh(geo, mat);
      strip.rotation.x = -Math.PI / 2;
      strip.position.set(cx, cy + 0.18, 0); // caster's column X, board-centered Z
      scene.add(strip); waveMeshes.push(strip); waveMats.push(mat); geos.push(geo);
    }

    const hitFired = shocked.map(() => false);
    onAudio("emp_discharge");
    let t = 0;

    this.effects.push({
      update(dt) {
        t += dt;

        if (orient === "radial") {
          const rp = Math.min(t / (FLASH + HOLD), 1);
          const ep = 1 - Math.pow(1 - rp, 2);
          const maxExt = Math.sqrt(boardW * boardW + boardH * boardH) * 0.6;
          waveMeshes[0].scale.setScalar(1 + ep * maxExt * 2);
          waveMats[0].opacity = 0.9 * (1 - rp);
        } else if (t < FLASH) {
          // Quick flash-in
          waveMats[0].opacity = (t / FLASH) * 1.05;
        } else if (t < FLASH + HOLD) {
          // Electric crackle — two sine waves of different frequencies
          const hp      = (t - FLASH) / HOLD;
          const flicker = 0.60 + Math.sin(t * 47) * 0.27 + Math.sin(t * 73 + 1.2) * 0.13;
          waveMats[0].opacity = flicker * (1 - hp * 0.55);
        } else {
          // Fade out
          const fp = (t - FLASH - HOLD) / FADE;
          waveMats[0].opacity = Math.max(0, 0.38 * (1 - fp));
        }

        for (let i = 0; i < shocked.length; i++) {
          if (!hitFired[i] && t >= hitTimes[i]) {
            hitFired[i] = true;
            flashMats[i].opacity = 0.95; flashes[i].scale.setScalar(0.95);
            const pv = pieceMeshes.get(shocked[i].id);
            if (pv) pv.sparks.visible = true;
            onAudio("emp_hit", { i, n: shocked.length });
          }
          if (hitFired[i]) {
            const lp = Math.max(0, 1 - (t - hitTimes[i]) / (FADE + 0.1));
            flashMats[i].opacity = lp * 0.95;
            flashes[i].scale.setScalar(lp * 0.95 + 0.05);
          }
        }

        if (t >= FLASH + HOLD + FADE) { setTimeout(onComplete, 60); return false; }
        return true;
      },
      dispose() {
        geos.forEach((g) => g.dispose());
        waveMeshes.forEach((m) => scene.remove(m));
        waveMats.forEach((m) => m.dispose());
        flashes.forEach((s) => scene.remove(s));
        flashMats.forEach((m) => m.dispose());
      },
    });
  }

  // --- Orbic Rehash: orbs lift → converge → scatter ---------------------------

  private startOrbicRehashEffect(
    prevState: ClientGameState,
    onComplete: () => void,
    onAudio: AudioCb,
  ): void {
    const LIFT_DUR = 0.4, CONVERGE_DUR = 0.5, SCATTER_DUR = 0.5;
    const scene = this.scene;
    const glowTex = this.glowTex;
    const orbMeshes = this.orbMeshes;

    const pivotY = 3.5;

    const srcOrbs = prevState.orbs.map((orb) => {
      const elev = prevState.tiles[orb.y * prevState.width + orb.x]?.elevation ?? 0;
      return { wx: this.worldX(orb.x), wy: this.tileTopY(elev) + 0.26, wz: this.worldZ(orb.y) };
    });

    const sprites: THREE.Sprite[] = [], spriteMats: THREE.SpriteMaterial[] = [];
    for (const src of srcOrbs) {
      const mat = new THREE.SpriteMaterial({
        map: glowTex, color: new THREE.Color(0xffe49a),
        transparent: true, opacity: 0.9, depthWrite: false, blending: THREE.AdditiveBlending,
      });
      const sp = new THREE.Sprite(mat);
      sp.scale.setScalar(0.7); sp.position.set(src.wx, src.wy, src.wz);
      scene.add(sp); sprites.push(sp); spriteMats.push(mat);
    }
    for (const [, s] of orbMeshes) s.visible = false;

    let t = 0;
    let phase: "lift" | "converge" | "scatter" = "lift";
    const scatterAngles = srcOrbs.map((_, i) => (i / Math.max(srcOrbs.length, 1)) * Math.PI * 2 + Math.random() * 0.5);
    onAudio("orbic_gather");

    this.effects.push({
      update(dt) {
        t += dt;
        if (phase === "lift") {
          const p = Math.min(t / LIFT_DUR, 1);
          for (let i = 0; i < sprites.length; i++) {
            sprites[i].position.y = srcOrbs[i].wy + p * 1.1;
            sprites[i].scale.setScalar(0.7 + p * 0.2);
          }
          if (p >= 1) { phase = "converge"; t = 0; }
          return true;
        }
        if (phase === "converge") {
          const p = Math.min(t / CONVERGE_DUR, 1);
          const ep = 1 - Math.pow(1 - p, 2);
          for (let i = 0; i < sprites.length; i++) {
            const s = srcOrbs[i];
            const liftedY = s.wy + 1.1;
            const angle = Math.atan2(s.wz, s.wx) + p * Math.PI * 2.5;
            const radius = Math.sqrt(s.wx * s.wx + s.wz * s.wz) * (1 - ep) * 0.8;
            sprites[i].position.set(Math.cos(angle) * radius, liftedY + (pivotY - liftedY) * ep, Math.sin(angle) * radius);
            spriteMats[i].opacity = 0.9; sprites[i].scale.setScalar(0.9 - p * 0.5);
          }
          if (p >= 1) { phase = "scatter"; t = 0; onAudio("orbic_scatter"); }
          return true;
        }
        const p = Math.min(t / SCATTER_DUR, 1);
        for (let i = 0; i < sprites.length; i++) {
          const angle = scatterAngles[i];
          const r = p * 4;
          sprites[i].position.set(Math.cos(angle) * r, pivotY + p * 0.5, Math.sin(angle) * r);
          spriteMats[i].opacity = Math.max(0, 0.9 - p * 1.1);
          sprites[i].scale.setScalar(Math.max(0.05, 0.4 - p * 0.4));
        }
        if (p >= 1) {
          for (const [, s] of orbMeshes) s.visible = true;
          setTimeout(onComplete, 50); return false;
        }
        return true;
      },
      dispose() {
        sprites.forEach((s) => scene.remove(s)); spriteMats.forEach((m) => m.dispose());
        for (const [, s] of orbMeshes) s.visible = true;
      },
    });
  }

  // --- Double Turn: quick ring pulse around the caster piece ------------------

  private startDoubleTurnEffect(pieceId: string, onComplete: () => void, onAudio: (evt: string) => void): void {
    this.doubleTurnPieceId = pieceId; // scope the "2×" badge to this specific piece
    const pv = this.pieceMeshes.get(pieceId);
    if (!pv) { onComplete(); return; }
    const scene = this.scene;
    const PULSE = 0.5;

    const ringMat = new THREE.MeshBasicMaterial({
      color: 0xffee44, transparent: true, opacity: 0.9,
      depthWrite: false, blending: THREE.AdditiveBlending,
    });
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.45, 0.06, 8, 40), ringMat);
    ring.rotation.x = Math.PI / 2;
    ring.position.copy(pv.group.position); ring.position.y += 0.12;
    scene.add(ring);

    const flashMat = new THREE.SpriteMaterial({
      map: this.glowTex, color: new THREE.Color(0xffee44),
      transparent: true, opacity: 0.7, depthWrite: false, blending: THREE.AdditiveBlending,
    });
    const flash = new THREE.Sprite(flashMat);
    flash.scale.setScalar(0.1);
    flash.position.copy(ring.position); flash.position.y += 0.2;
    scene.add(flash);

    onAudio("double_turn");
    let t = 0;

    this.effects.push({
      update(dt) {
        t += dt;
        const p = Math.min(t / PULSE, 1);
        ring.scale.setScalar(1 + p * 2.5); ringMat.opacity = 0.9 * (1 - p);
        ring.position.copy(pv.group.position); ring.position.y += 0.12;
        flash.position.copy(ring.position); flash.position.y += 0.2;
        const fp = p < 0.4 ? p / 0.4 : Math.max(0, 1 - (p - 0.4) / 0.6);
        flash.scale.setScalar(fp * 1.5); flashMat.opacity = fp * 0.8;
        if (p >= 1) { setTimeout(onComplete, 30); return false; }
        return true;
      },
      dispose() {
        ring.geometry.dispose(); ringMat.dispose(); scene.remove(ring);
        flashMat.dispose(); scene.remove(flash);
      },
    });
  }

  // --- Recruit: cash bricks fly to targets; targets float-flip-land and convert

  private startRecruitEffect(
    caster: ClientPiece,
    recruited: ClientPiece[],
    newOwnerColor: THREE.Color,
    onComplete: () => void,
    onAudio: AudioCb,
  ): void {
    const FLY_DUR = 1.55, LIFT_DUR = 0.38, FLIP_DUR = 0.65, LAND_DUR = 0.32;
    const scene = this.scene;
    const pieceMeshes = this.pieceMeshes;

    const casterElev = this.state?.tiles[caster.y * this.w + caster.x]?.elevation ?? 0;
    const cx = this.worldX(caster.x), cy = this.tileTopY(casterElev) + 0.3, cz = this.worldZ(caster.y);

    // Shared green cash-brick material
    const cashMat = new THREE.MeshStandardMaterial({ color: 0x22bb44, metalness: 0.15, roughness: 0.55 });
    const cashGeos: THREE.BoxGeometry[] = [];
    const cashMeshes: THREE.Mesh[] = [];
    const cashDst: { wx: number; wy: number; wz: number }[] = [];
    const cashStart: number[] = [];

    for (let i = 0; i < recruited.length; i++) {
      const rp = recruited[i];
      const elev = this.state?.tiles[rp.y * this.w + rp.x]?.elevation ?? 0;
      const geo = new THREE.BoxGeometry(0.22, 0.09, 0.14);
      const mesh = new THREE.Mesh(geo, cashMat);
      mesh.position.set(cx, cy, cz);
      scene.add(mesh);
      cashMeshes.push(mesh); cashGeos.push(geo);
      cashDst.push({ wx: this.worldX(rp.x), wy: this.tileTopY(elev) + 0.28, wz: this.worldZ(rp.y) });
      cashStart.push((i / Math.max(recruited.length, 1)) * 0.35);
    }

    const origColors: THREE.Color[] = recruited.map((rp) => {
      const pv = pieceMeshes.get(rp.id);
      return pv ? pv.glowMat.color.clone() : new THREE.Color(0xffffff);
    });
    // Capture each target's base Y at flip-start time (null until cash lands)
    const pieceBaseY: (number | null)[] = recruited.map(() => null);
    const flyDone = recruited.map(() => false);
    const flipDone = recruited.map(() => false);

    let t = 0;
    onAudio("recruit_cast");

    this.effects.push({
      update(dt) {
        t += dt;
        let allDone = true;

        for (let i = 0; i < cashMeshes.length; i++) {
          const st = cashStart[i];
          if (t < st) { allDone = false; continue; }
          const lt = t - st;
          const pv = pieceMeshes.get(recruited[i].id);

          if (!flyDone[i]) {
            const fp = Math.min(lt / FLY_DUR, 1);
            const ep = fp < 0.5 ? 2 * fp * fp : 1 - Math.pow(-2 * fp + 2, 2) / 2;
            const d = cashDst[i];
            const arcY = Math.sin(fp * Math.PI) * 0.85;
            cashMeshes[i].position.set(
              cx + (d.wx - cx) * ep,
              cy + (d.wy - cy) * ep + arcY,
              cz + (d.wz - cz) * ep,
            );
            // Tumble during flight
            cashMeshes[i].rotation.z = fp * Math.PI * 4;
            cashMeshes[i].rotation.y = fp * Math.PI * 2;
            if (fp >= 1) {
              flyDone[i] = true;
              cashMeshes[i].visible = false;
              pieceBaseY[i] = pv ? pv.group.position.y : (d.wy - 0.28 + PIECE_LIFT);
              onAudio("recruit_convert", { i });
            } else {
              allDone = false;
            }
            continue;
          }

          if (flipDone[i]) continue;

          const pt = lt - FLY_DUR;
          const baseY = pieceBaseY[i]!;
          const LIFT_END = LIFT_DUR;
          const FLIP_END = LIFT_DUR + FLIP_DUR;
          const LAND_END = LIFT_DUR + FLIP_DUR + LAND_DUR;

          if (pt < LIFT_END) {
            const lp = pt / LIFT_DUR;
            const ep = 1 - Math.pow(1 - lp, 2);
            if (pv) { pv.group.position.y = baseY + ep * 1.8; pv.target.y = pv.group.position.y; }
            allDone = false;
          } else if (pt < FLIP_END) {
            const fp = (pt - LIFT_DUR) / FLIP_DUR;
            if (pv) {
              pv.group.position.y = baseY + 1.8; pv.target.y = pv.group.position.y;
              pv.group.rotation.x = fp * Math.PI * 2; // full 360 coin-flip, underside exposed at halfway
              if (fp > 0.4) {
                const blend = Math.min((fp - 0.4) / 0.45, 1);
                pv.glowMat.color.lerpColors(origColors[i], newOwnerColor, blend);
                pv.glowMat.emissive.copy(pv.glowMat.color);
              }
            }
            allDone = false;
          } else if (pt < LAND_END) {
            const lp = (pt - LIFT_DUR - FLIP_DUR) / LAND_DUR;
            const ep = lp * lp * (3 - 2 * lp); // smooth-step ease
            if (pv) {
              pv.group.rotation.x = 0;
              pv.group.position.y = baseY + 1.8 * (1 - ep);
              pv.target.y = pv.group.position.y;
            }
            allDone = false;
          } else {
            if (pv) {
              pv.group.rotation.x = 0;
              pv.group.position.y = baseY; pv.target.y = baseY;
            }
            flipDone[i] = true;
          }
        }

        if (allDone) { setTimeout(onComplete, 80); return false; }
        return true;
      },
      dispose() {
        cashGeos.forEach((g) => g.dispose()); cashMat.dispose();
        cashMeshes.forEach((m) => scene.remove(m));
        for (const pv of pieceMeshes.values()) { pv.group.rotation.x = 0; pv.target.y = pv.group.position.y; }
      },
    });
  }

  // --- Shadow Step: pieces dive underground, swap, emerge with shadow smoke ----

  private startShadowStepEffect(
    casterId: string,
    targetId: string,
    casterFrom: { x: number; y: number },
    targetFrom: { x: number; y: number },
    onComplete: () => void,
    onAudio: AudioCb,
  ): void {
    const DIVE_DUR = 0.45, DRAG_DUR = 0.3, EMERGE_DUR = 0.6;
    const scene = this.scene;
    const glowTex = this.glowTex;
    const pieceMeshes = this.pieceMeshes;

    const casterPv = pieceMeshes.get(casterId);
    const targetPv = pieceMeshes.get(targetId);
    if (!casterPv || !targetPv) { onComplete(); return; }

    // Original world positions
    const cWX = this.worldX(casterFrom.x), cWZ = this.worldZ(casterFrom.y);
    const tWX = this.worldX(targetFrom.x), tWZ = this.worldZ(targetFrom.y);
    // After swap: caster emerges where target was, target emerges where caster was
    const cNewWX = tWX, cNewWZ = tWZ;
    const tNewWX = cWX, tNewWZ = cWZ;

    const cSurfY = this.tileTopY(this.state?.tiles[casterFrom.y * this.w + casterFrom.x]?.elevation ?? 0);
    const tSurfY = this.tileTopY(this.state?.tiles[targetFrom.y * this.w + targetFrom.x]?.elevation ?? 0);
    const cNewSurfY = this.tileTopY(this.state?.tiles[targetFrom.y * this.w + targetFrom.x]?.elevation ?? 0);
    const tNewSurfY = this.tileTopY(this.state?.tiles[casterFrom.y * this.w + casterFrom.x]?.elevation ?? 0);
    const underY = -0.65;

    // Purple ground shadows — flat glow blobs that follow the pieces
    const makeShadow = (wx: number, wy: number, wz: number) => {
      const mat = new THREE.SpriteMaterial({
        map: glowTex, color: new THREE.Color(0x6622aa),
        transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending,
      });
      const sp = new THREE.Sprite(mat);
      sp.scale.setScalar(1.4); sp.position.set(wx, wy + 0.06, wz);
      scene.add(sp);
      return { sp, mat };
    };
    const cShadow = makeShadow(cWX, cSurfY, cWZ);
    const tShadow = makeShadow(tWX, tSurfY, tWZ);

    // Black smoke puffs — pre-created with staggered start times for each phase
    interface SmokePuff { sp: THREE.Sprite; mat: THREE.SpriteMaterial; startT: number; dur: number; vx: number; vy: number; vz: number; ox: number; oy: number; oz: number; }
    const smoke: SmokePuff[] = [];

    const addSmokeBurst = (wx: number, wy: number, wz: number, startT: number, count: number) => {
      for (let k = 0; k < count; k++) {
        const mat = new THREE.SpriteMaterial({
          map: glowTex, color: new THREE.Color(0x080808),
          transparent: true, opacity: 0,
          depthWrite: false, blending: THREE.NormalBlending,
        });
        const sp = new THREE.Sprite(mat);
        const ox = wx + (Math.random() - 0.5) * 0.45;
        const oy = wy + Math.random() * 0.25;
        const oz = wz + (Math.random() - 0.5) * 0.45;
        sp.scale.setScalar(0.35 + Math.random() * 0.35);
        sp.position.set(ox, oy, oz);
        scene.add(sp);
        smoke.push({
          sp, mat,
          startT: startT + k * 0.045,
          dur: 0.65 + Math.random() * 0.5,
          vx: (Math.random() - 0.5) * 0.35,
          vy: 0.45 + Math.random() * 0.65,
          vz: (Math.random() - 0.5) * 0.35,
          ox, oy, oz,
        });
      }
    };

    // Dive smoke at caster's original tile
    addSmokeBurst(cWX, cSurfY, cWZ, 0.1, 8);
    // Drag smoke at target's tile
    addSmokeBurst(tWX, tSurfY, tWZ, DIVE_DUR + 0.05, 8);
    // Emergence smoke at both new tiles
    addSmokeBurst(cNewWX, cNewSurfY, cNewWZ, DIVE_DUR + DRAG_DUR, 11);
    addSmokeBurst(tNewWX, tNewSurfY, tNewWZ, DIVE_DUR + DRAG_DUR, 11);

    // Lock pieces to their start positions immediately to prevent lerp drift
    const cBaseY = casterPv.group.position.y;
    const tBaseY = targetPv.group.position.y;
    casterPv.group.position.set(cWX, cBaseY, cWZ); casterPv.target.set(cWX, cBaseY, cWZ);
    targetPv.group.position.set(tWX, tBaseY, tWZ); targetPv.target.set(tWX, tBaseY, tWZ);

    let swapped = false;
    let phase: "dive" | "drag" | "emerge" = "dive";
    onAudio("shadow_dive");
    let t = 0;

    this.effects.push({
      update(dt) {
        t += dt;

        // Smoke puff animation (runs every frame regardless of phase)
        for (const puff of smoke) {
          if (t < puff.startT) continue;
          const pt = t - puff.startT;
          if (pt > puff.dur) { puff.sp.visible = false; continue; }
          const p = pt / puff.dur;
          puff.sp.visible = true;
          puff.sp.position.set(puff.ox + puff.vx * pt, puff.oy + puff.vy * pt, puff.oz + puff.vz * pt);
          puff.sp.scale.setScalar((0.35 + p * 0.7) * (1 + Math.random() * 0.05));
          puff.mat.opacity = p < 0.25 ? (p / 0.25) * 0.55 : 0.55 * (1 - (p - 0.25) / 0.75);
        }

        if (phase === "dive") {
          const p = Math.min(t / DIVE_DUR, 1);
          const ep = p * p;
          casterPv.group.position.y = cBaseY + (underY - cBaseY) * ep;
          casterPv.target.y = casterPv.group.position.y;
          cShadow.mat.opacity = p * 0.85;
          if (p >= 1) { casterPv.group.visible = false; phase = "drag"; }

        } else if (phase === "drag") {
          const et = t - DIVE_DUR;
          const p = Math.min(et / DRAG_DUR, 1);
          const ep = p * p;
          targetPv.group.position.y = tBaseY + (underY - tBaseY) * ep;
          targetPv.target.y = targetPv.group.position.y;
          tShadow.mat.opacity = p * 0.85;
          if (p >= 1) {
            targetPv.group.visible = false;
            if (!swapped) {
              swapped = true;
              casterPv.group.position.set(cNewWX, underY, cNewWZ);
              casterPv.target.set(cNewWX, underY, cNewWZ);
              targetPv.group.position.set(tNewWX, underY, tNewWZ);
              targetPv.target.set(tNewWX, underY, tNewWZ);
              cShadow.sp.position.set(cNewWX, cNewSurfY + 0.06, cNewWZ);
              tShadow.sp.position.set(tNewWX, tNewSurfY + 0.06, tNewWZ);
            }
            phase = "emerge";
            onAudio("shadow_emerge");
          }

        } else {
          const et = t - DIVE_DUR - DRAG_DUR;
          const p = Math.min(et / EMERGE_DUR, 1);
          const ep = 1 - Math.pow(1 - p, 2);
          const cFinalY = cNewSurfY + PIECE_LIFT;
          const tFinalY = tNewSurfY + PIECE_LIFT;

          casterPv.group.visible = true; targetPv.group.visible = true;
          casterPv.group.position.y = underY + (cFinalY - underY) * ep;
          casterPv.target.y = casterPv.group.position.y;
          targetPv.group.position.y = underY + (tFinalY - underY) * ep;
          targetPv.target.y = targetPv.group.position.y;
          cShadow.mat.opacity = 0.85 * (1 - p);
          tShadow.mat.opacity = 0.85 * (1 - p);

          if (p >= 1) {
            casterPv.group.position.set(cNewWX, cFinalY, cNewWZ);
            casterPv.target.set(cNewWX, cFinalY, cNewWZ);
            targetPv.group.position.set(tNewWX, tFinalY, tNewWZ);
            targetPv.target.set(tNewWX, tFinalY, tNewWZ);
            setTimeout(onComplete, 60); return false;
          }
        }
        return true;
      },
      dispose() {
        casterPv.group.visible = true; targetPv.group.visible = true;
        scene.remove(cShadow.sp); cShadow.mat.dispose();
        scene.remove(tShadow.sp); tShadow.mat.dispose();
        smoke.forEach((puff) => { scene.remove(puff.sp); puff.mat.dispose(); });
      },
    });
  }

  // --- RCR area helper (mirrors server-side rcrTiles without the shared dep) --

  private affectedTileKeys(
    state: ClientGameState,
    caster: ClientPiece,
    orientation: "row" | "column" | "radial",
  ): Set<string> {
    // Mirrors shared/src/powers/aoe.ts rcrTiles exactly so animations cover the
    // same tiles the server actually affected.
    //   row:    all columns, caster's row ± grow rows on each side
    //   column: all rows,    caster's column ± grow columns on each side
    //   radial: Chebyshev radius 1 + grow (3×3 at grow=0, 5×5 at grow=1, …)
    const grow = caster.flags?.growLevel ?? 0;
    const set = new Set<string>();
    for (let ty = 0; ty < state.height; ty++) {
      for (let tx = 0; tx < state.width; tx++) {
        if      (orientation === "row"    && Math.abs(ty - caster.y) <= grow) set.add(tx + "," + ty);
        else if (orientation === "column" && Math.abs(tx - caster.x) <= grow) set.add(tx + "," + ty);
        else if (orientation === "radial" && Math.max(Math.abs(tx - caster.x), Math.abs(ty - caster.y)) <= 1 + grow)
          set.add(tx + "," + ty);
      }
    }
    return set;
  }
}

// Procedural tile normal map: a chamfered border (so flat tile tops gain a beveled
// edge that catches the rim/key light) plus low-amplitude surface grain (so the
// material isn't uniformly smooth). Built as a height field → tangent-space normals.
function makeTileNormalTexture(): THREE.Texture {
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
function makeGlowTexture(): THREE.Texture {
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
function makeTwoxTexture(): THREE.Texture {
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
function makeStarTexture(): THREE.Texture {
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
function makeSpaceCloudTexture(): THREE.Texture {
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
