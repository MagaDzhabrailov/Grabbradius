import * as THREE from "three";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import { ShaderPass } from "three/addons/postprocessing/ShaderPass.js";
import { GTAOPass } from "three/addons/postprocessing/GTAOPass.js";
import { TileKind, ELEV_MIN, BOSS_FOOTPRINT } from "@quadradius/shared";
import type { ClientGameState, ClientPiece, GameEvent } from "@quadradius/shared";
import { createShieldMaterial, applyDroidekaPreset } from "./shieldMaterial";
import { createLavaSurfaceMaterial, createHeatHazeMaterial, createAbyssMaterial, createWallShimmerMaterial, createTrenchPoolMaterial, createParticleMaterial } from "./tileFx";
import { createOrbVisual, createOrbBodyMesh, setOrbRefraction, ORB_BODY_RADIUS, type OrbVisual } from "./orb";
import { BossToken } from "./boss";

const TILE = 1.0; // tiles fill the whole cell so they sit flush/connected — clean grid
const SLAB = 0.7;
// Boss token (Majin Buu): a thick cylinder spanning the 3×3 footprint.
const BOSS_RADIUS = (BOSS_FOOTPRINT * TILE) / 2 * 0.94;
const BOSS_HEIGHT = 0.95;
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
  idMat: THREE.MeshStandardMaterial; // per-player colour driving the body rings (ringIn/ringOut)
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

/** Everything the renderer needs to stage an elimination killcam. Built by the App
 *  (which has the pre-update state + player colours) and handed to View.startKillcam. */
export interface KillcamPlan {
  x: number;            // primary death tile — the enemy's LAST piece
  y: number;
  color: string;        // eliminated player's colour (drives the spectacle + titles)
  killerColor: string;  // attacker's colour (accent)
  victimName: string;
  killerName: string;
  finalBlow: boolean;   // this elimination ended the match
  debris: { x: number; y: number; color: string }[]; // other pieces lost in the same blow
}


export class View {
  readonly renderer: THREE.WebGLRenderer;
  /** Set by the app: plays a one-shot sound for non-cinematic moments (pickups, perfect form). */
  onCue?: AudioCb;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera;
  private composer: EffectComposer;
  private bloom: UnrealBloomPass;
  private gradePass: ShaderPass; // final display-space colour grade (teal-orange split-tone)
  private gtaoEnabled = false; // heaviest pass — off until the quality-tier setting lands
  private gtao: GTAOPass | null = null;
  // Rim lights stored so frame() can drift them almost-imperceptibly (highlights crawl).
  private rimCyan: THREE.DirectionalLight;
  private rimViolet: THREE.DirectionalLight;
  // Real-glass orbs (MeshPhysical transmission) — premium but heavier; persisted toggle.
  private orbRefractionEnabled = (() => {
    try { return localStorage.getItem("qr.orbRefraction") !== "0"; } catch { return true; }
  })();
  private raycaster = new THREE.Raycaster();

  private boardGroup = new THREE.Group();
  private tileMeshes: THREE.Mesh[] = [];
  private pieceMeshes = new Map<string, PieceView>();
  private orbMeshes = new Map<string, OrbVisual>();
  private orbFading = new Set<OrbVisual>(); // collect-fade animations still playing out
  private orbsSuppressSpawn = false;        // rehash handles its own landing pop
  // New-ability attachments (reconciled from state, animated in updateAttachments):
  private turretViews = new Map<string, { group: THREE.Group; head: THREE.Object3D; color: THREE.Color }>();
  private droneViews = new Map<string, { group: THREE.Group; phase: number }>();        // Immunity Counter-UAV by piece id
  private specialOrbMarkers = new Map<string, { group: THREE.Group; ring: THREE.Mesh }>(); // nuke/gambit overlays by orb id
  private attachT = 0; // local clock for attachment idle motion
  private prevFlags = new Map<string, { outline: boolean; boosters: boolean; eyes: boolean; grow: number }>();
  // Pieces a cinematic has ALREADY destroyed on-screen (lava sink, acid dissolve, …). When
  // the post-cinematic state drops them, syncPieces removes them instantly instead of
  // replaying the generic capture dissolve (which made the piece pop back for ~½s).
  private cinematicKilled = new Set<string>();
  // key = "x,y": the charred husk of the piece that burned here (Scorched / lava-bound
  // tiles). A shaped replica of the current piece style, not a generic rock. Its ember
  // MeshStandardMaterial is stashed in obj.userData.emberMat so the cool-down can drive it.
  private obsidianPool = new Map<string, THREE.Object3D>();
  private scorchCooling = new Set<string>(); // tiles mid lava→ash cool-down (effect owns their material)
  // Animated tile-surface FX, all keyed "x,y" and pooled like obsidianPool. See tileFx.ts.
  // `active` = the tile is CURRENTLY this kind (set by syncTiles). Visibility is
  // `boardVisible && active`, so showing the board never resurrects a stale overlay
  // (e.g. expired lava / a raised-out-of-trench tile) — that was bugs 1/2/3.
  private lavaPool = new Map<string, { group: THREE.Group; surfaceMat: THREE.ShaderMaterial; hazeMat: THREE.ShaderMaterial; glowMat: THREE.MeshBasicMaterial; form: number; active: boolean }>();
  private holePool = new Map<string, { group: THREE.Group; abyssMat: THREE.ShaderMaterial; active: boolean }>();
  private wallPool = new Map<string, { group: THREE.Group; sides: THREE.Mesh[]; mat: THREE.ShaderMaterial; active: boolean }>();
  private trenchPool = new Map<string, { mesh: THREE.Mesh; mat: THREE.ShaderMaterial; active: boolean }>(); // coolant pool on the deepest tiles
  private boardVisible = false; // are match objects currently shown? (gates FX overlay visibility)
  private lavaCenters: { x: number; z: number; y: number }[] = []; // ember spawn anchors (rebuilt each sync)
  private holeCenters: { x: number; z: number }[] = [];            // falling-mote spawn anchors
  private ashCenters:  { x: number; z: number; y: number }[] = []; // ash-wisp spawn anchors (scorched tiles)
  private embers: THREE.Points | null = null;   // shared rising-ember system over all lava tiles
  private emberVel = new Float32Array(0);
  private emberLife = new Float32Array(0);
  private holeMotes: THREE.Points | null = null; // shared particles falling into holes
  private holeMoteVel = new Float32Array(0);
  private holeMoteLife = new Float32Array(0);
  private ashMotes: THREE.Points | null = null;  // shared gently-rising ash wisps over scorched tiles
  private ashMoteVel = new Float32Array(0);
  private ashMoteLife = new Float32Array(0);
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
  private boss: BossToken | null = null; // Boss Mode: the central Majin Buu token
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
  // Shared upright 1×1 plane (faces +Z, base at y=0) for wall SIDE-face overlays. Scaling
  // its mesh on Y grows it up the wall column; rotating about Y aims it at each face.
  private fxSidePlaneGeo = (() => { const g = new THREE.PlaneGeometry(TILE, 1); g.translate(0, 0.5, 0); return g; })();
  // Shared jump-proof shield sphere (demo radius 1.8 keeps the shader's noise/fade scales valid).
  private shieldGeo = new THREE.SphereGeometry(1.8, 64, 64);

  private w = 0;
  private h = 0;
  private state: ClientGameState | null = null;
  private clock = new THREE.Clock();
  private firstTileSync = true; // snap tile heights on the first sync, animate after

  private cameraBase = new THREE.Vector3(0, 14, 4);

  // --- killcam (elimination cutscene) ---------------------------------------
  // While a killcam runs it OWNS the camera + bloom; frame() lets the killcam effect
  // drive them and restores both on cleanup. killcamCleanup tears down the DOM overlay
  // + spectacle if a fresh state interrupts an in-flight cutscene.
  private killcamActive = false;
  private killcamCleanup: (() => void) | null = null;

  // --- nuke detonation cutscene ---------------------------------------------
  // Mirrors the killcam: while it runs it OWNS the camera + bloom + tone-map exposure
  // and restores all three on cleanup. nukeCleanup tears down the set-piece if a fresh
  // state (or a leave/rematch) interrupts the in-flight cutscene.
  private nukeActive = false;
  private nukeCleanup: (() => void) | null = null;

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
    setOrbRefraction(this.orbRefractionEnabled); // orbs read this flag when created

    // Hemisphere fill tinted with nebula tones — cool blue "sky" from above, deep
    // violet "ground" bounce from below — so shadow cores stay coloured, never black.
    // Dialed down (0.85 → 0.55) so the key actually models the forms: a clear lit side
    // and a shadowed side instead of the old flat, evenly-lit look.
    this.scene.add(new THREE.HemisphereLight(0x6a86b8, 0x1b1230, 0.55));

    // Key light — pushed up (1.0 → 1.4) to win the key/fill ratio against the softened
    // hemisphere, so forms have real lit/shadow contrast and lay a confident shadow.
    const key = new THREE.DirectionalLight(0xfff1dd, 1.4);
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
    // Stored as fields so frame() can drift them — highlights crawl, scene never freezes.
    this.rimCyan = new THREE.DirectionalLight(0x3fe6ff, 0.5);
    this.rimCyan.position.set(-12, 5, -11);
    this.scene.add(this.rimCyan);
    this.rimViolet = new THREE.DirectionalLight(0x9d6bff, 0.4);
    this.rimViolet.position.set(12, 4, -12);
    this.scene.add(this.rimViolet);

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

    // Cinematic colour grade — runs LAST, in display space (after tone-map + sRGB), so
    // it behaves like a film LUT. A gentle teal-orange split-tone: cool the shadows, warm
    // the highlights, nudge saturation. This is the "directed palette" pass — deliberately
    // subtle (no grain/CA, those read as buzz). Tune lift/gain/sat to taste.
    const ColorGradeShader = {
      uniforms: {
        tDiffuse: { value: null },
        lift: { value: new THREE.Vector3(0.0, 0.010, 0.026) }, // cool tint pushed into shadows
        gain: { value: new THREE.Vector3(1.05, 1.0, 0.95) },   // warm highlights, cooled blue
        sat: { value: 1.1 },
      },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform sampler2D tDiffuse;
        uniform vec3 lift;
        uniform vec3 gain;
        uniform float sat;
        varying vec2 vUv;
        void main() {
          vec3 c = texture2D(tDiffuse, vUv).rgb;
          c = c * gain + lift * (1.0 - c);              // warm highs, cool shadows
          float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
          c = mix(vec3(l), c, sat);                     // gentle saturation lift
          gl_FragColor = vec4(clamp(c, 0.0, 1.0), 1.0);
        }
      `,
    };
    this.gradePass = new ShaderPass(ColorGradeShader);
    this.composer.addPass(this.gradePass);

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
    this.boss?.dispose(); this.boss = null; // a fresh board recreates the boss in syncBoss
    for (const m of this.tileMeshes) {
      const ud = m.userData as any;
      ud.topMat?.dispose();
      ud.sideMat?.dispose();
    }
    for (const o of this.obsidianPool.values()) {
      o.traverse((c) => { const m = c as THREE.Mesh; (m.material as THREE.Material | undefined)?.dispose?.(); });
      this.scene.remove(o);
    }
    this.obsidianPool.clear();
    this.scorchCooling.clear();
    // Tear down every animated tile-surface overlay from the previous board. Without this
    // a fresh (often smaller) board inherits the old board's lava/trench/hole/wall FX as
    // floating artifacts beyond its extent (bug 7). Dispose materials, keep shared geo.
    const teardownFx = (obj: THREE.Object3D) => {
      obj.traverse((c) => {
        const mat = (c as THREE.Mesh).material;
        if (Array.isArray(mat)) mat.forEach((m) => m?.dispose?.());
        else (mat as THREE.Material | undefined)?.dispose?.();
      });
      this.scene.remove(obj);
    };
    for (const e of this.lavaPool.values()) teardownFx(e.group);
    for (const e of this.holePool.values()) teardownFx(e.group);
    for (const e of this.wallPool.values()) teardownFx(e.group);
    for (const e of this.trenchPool.values()) teardownFx(e.mesh);
    this.lavaPool.clear();
    this.holePool.clear();
    this.wallPool.clear();
    this.trenchPool.clear();
    this.lavaCenters = [];
    this.holeCenters = [];
    this.ashCenters = [];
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
    this.syncTurrets(state);
    this.syncImmuneDrones(state);
    this.syncBoss(state);
    this.setBoardVisible(true);
  }

  /** Create / move / tear down the Majin Buu token from boss state. */
  private syncBoss(state: ClientGameState): void {
    const b = state.boss;
    if (!b) {
      if (this.boss) { this.boss.dispose(); this.boss = null; }
      return;
    }
    if (!this.boss) this.boss = new BossToken(this.scene, { radius: BOSS_RADIUS, height: BOSS_HEIGHT });
    // The footprint centre never warps its own elevation, so it rests on tileTopY(0).
    this.boss.setPosition(this.worldX(b.cx), this.tileTopY(0), this.worldZ(b.cy));
  }

  /** Show/hide everything that belongs to a match (board, pieces, orbs, tile FX,
   *  selection rings) while leaving the skybox (scene.background) and ambient
   *  lighting/dust untouched — used to return to a clean home screen. */
  setBoardVisible(visible: boolean): void {
    this.boardVisible = visible;
    this.boardGroup.visible = visible;
    for (const pv of this.pieceMeshes.values()) pv.group.visible = visible;
    for (const ov of this.orbMeshes.values()) ov.setVisible(visible);
    // FX overlays only show when their tile is STILL that kind (active) — never force
    // a stale overlay back on just because the board became visible.
    for (const o of this.obsidianPool.values()) o.visible = visible && (o.userData.active !== false);
    for (const f of this.lavaPool.values()) f.group.visible = visible && f.active;
    for (const f of this.holePool.values()) f.group.visible = visible && f.active;
    for (const f of this.wallPool.values()) f.group.visible = visible && f.active;
    for (const f of this.trenchPool.values()) f.mesh.visible = visible && f.active;
    this.selectionRing.visible = visible && this.selectionRing.visible;
    this.hoverRing.visible = visible && this.hoverRing.visible;
    this.sharedSelectionOutline.visible = visible && this.sharedSelectionOutline.visible;
    for (const m of this.highlightPool) m.visible = visible && m.visible;
    if (this.embers) this.embers.visible = visible;
    if (this.holeMotes) this.holeMotes.visible = visible;
    if (this.ashMotes) this.ashMotes.visible = visible;
    // New-ability attachments live directly in the scene (not boardGroup) — toggle them too.
    for (const v of this.turretViews.values()) v.group.visible = visible;
    for (const d of this.droneViews.values()) d.group.visible = visible;
    for (const m of this.specialOrbMarkers.values()) m.group.visible = visible;
    this.boss?.setVisible(visible);
  }

  private syncTiles(state: ClientGameState): void {
    const seenObsidian = new Set<string>();
    const seenLava = new Set<string>();
    const seenHole = new Set<string>();
    const seenWall = new Set<string>();
    const seenTrench = new Set<string>();
    this.lavaCenters = [];
    this.holeCenters = [];
    this.ashCenters  = [];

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
        const key = x + "," + y;
        const justCooled = !this.firstTileSync && (mesh.userData as { lastKind?: TileKind }).lastKind === TileKind.Lava;
        if (justCooled && !this.scorchCooling.has(key)) {
          // Lava just expired here — don't snap to ash; glow hot and cool over ~3s.
          this.startScorchCooldown(mesh, topStd, sideStd, key);
        } else if (!this.scorchCooling.has(key)) {
          // Steady-state scorched ash (or initial board snap).
          topMat.color.set(0x7a7060);   // ashy grey-brown — light enough to contrast with the husk
          topStd?.emissive.set(0x1a0800);
          if (topStd) { topStd.emissiveIntensity = 0.2; topStd.roughness = 0.94; topStd.metalness = 0.03; }
          sideMat.color.set(0x3e3830);
          if (sideStd) sideStd.roughness = 0.96;
        }
        mesh.scale.y = SLAB + tile.elevation * ELEV_STEP;
        mesh.position.y = 0;
        this.ashCenters.push({ x: this.worldX(x), z: this.worldZ(y), y: this.tileTopY(tile.elevation) });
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
          topMat.color.set(0x0a0f18); // dark floor beneath the animated coolant pool
          this.showTrenchFx(x, y); seenTrench.add(x + "," + y);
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
        // All non-trench tiles get the energised scanline overlay (always visible on sides).
        if (!isTrench) { this.showWallFx(x, y); seenWall.add(x + "," + y); }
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

      // Scorched tiles AND lava tiles bound to scorch both render the charred husk of
      // the piece that burned here — a blackened replica of the current piece style.
      const needsObsidian = tile.kind === TileKind.Scorched || (tile.kind === TileKind.Lava && tile.scorchOnExpire);
      if (needsObsidian) {
        const key = x + "," + y;
        seenObsidian.add(key);
        if (!this.obsidianPool.has(key)) {
          const husk = this.makeBurntPiece();
          husk.rotation.y = Math.random() * Math.PI * 2; // vary facing so they don't all line up
          this.scene.add(husk);
          this.obsidianPool.set(key, husk);
        }
        const om = this.obsidianPool.get(key)!;
        om.position.set(this.worldX(x), this.tileTopY(tile.elevation) + PIECE_LIFT, this.worldZ(y));
        om.visible = true;
        // While the tile is still molten the husk glows hot; the cool-down (above) drives
        // it back to dead-black once scorched. Don't fight an in-progress cool-down.
        if (!this.scorchCooling.has(key)) {
          const ember = om.userData.emberMat as THREE.MeshStandardMaterial | undefined;
          if (ember) this.setHuskEmber(ember, tile.kind === TileKind.Lava ? 1 : 0);
        }
      }

      // Remember this tile's kind so the NEXT sync can detect a lava→scorched cool-down.
      (mesh.userData as { lastKind?: TileKind }).lastKind = tile.kind;
    }

    for (const [key, om] of this.obsidianPool) {
      const on = seenObsidian.has(key);
      om.userData.active = on;
      if (!on) om.visible = false;
    }
    // Track active state + visibility (gated on boardVisible) for animated overlays so a
    // tile that's no longer that kind goes dark — and STAYS dark when the board re-shows.
    for (const [key, e] of this.lavaPool) {
      const on = seenLava.has(key);
      e.active = on;
      e.group.visible = this.boardVisible && on;
      if (!on) { e.form = 0; e.surfaceMat.uniforms.uForm.value = 0; } // re-form on next eruption
    }
    for (const [key, e] of this.holePool) { e.active = seenHole.has(key); e.group.visible = this.boardVisible && e.active; }
    for (const [key, e] of this.wallPool) { e.active = seenWall.has(key); e.group.visible = this.boardVisible && e.active; }
    for (const [key, e] of this.trenchPool) { e.active = seenTrench.has(key); e.mesh.visible = this.boardVisible && e.active; }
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
      e = { group, surfaceMat, hazeMat, glowMat, form: 0, active: true };
      this.lavaPool.set(key, e);
    }
    e.active = true;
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
      e = { group, abyssMat, active: true };
      this.holePool.set(key, e);
    }
    e.active = true;
    e.group.position.set(this.worldX(x), 0, this.worldZ(y));
    e.group.visible = true;
  }

  /** Lazily build (and show) the energised scanline overlay for a raised wall's SIDE
   *  faces (the top stays clean). Four upright quads — one per face — share one material;
   *  their height is matched to the animated column each frame in animateTileFx(). */
  private showWallFx(x: number, y: number): void {
    const key = x + "," + y;
    let e = this.wallPool.get(key);
    if (!e) {
      const mat = createWallShimmerMaterial();
      const group = new THREE.Group();
      const out = 0.503; // sit a hair outside the clay face so it doesn't z-fight
      // [rotationY, offsetX, offsetZ] for the four outward-facing sides.
      const faces: [number, number, number][] = [
        [0, 0, out],            // +Z (south)
        [Math.PI, 0, -out],     // -Z (north)
        [Math.PI / 2, out, 0],  // +X (east)
        [-Math.PI / 2, -out, 0],// -X (west)
      ];
      const sides: THREE.Mesh[] = [];
      for (const [ry, ox, oz] of faces) {
        const m = new THREE.Mesh(this.fxSidePlaneGeo, mat);
        m.rotation.y = ry;
        m.position.set(ox, 0, oz);
        m.renderOrder = 2;
        group.add(m);
        sides.push(m);
      }
      this.scene.add(group);
      e = { group, sides, mat, active: true };
      this.wallPool.set(key, e);
    }
    e.active = true;
    e.group.visible = true;
  }

  /** Lazily build (and show) the animated coolant-pool surface for a deepest-level
   *  (trench) tile. Pooled by "x,y"; positioned in frame() to track the tile's top. */
  private showTrenchFx(x: number, y: number): void {
    const key = x + "," + y;
    let e = this.trenchPool.get(key);
    if (!e) {
      const mat = createTrenchPoolMaterial();
      const mesh = new THREE.Mesh(this.fxPlaneGeo, mat);
      mesh.renderOrder = 1;
      this.scene.add(mesh);
      e = { mesh, mat, active: true };
      this.trenchPool.set(key, e);
    }
    e.active = true;
    e.mesh.position.set(this.worldX(x), 0, this.worldZ(y));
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
      // Seamless heat-up: the molten look grows out of a dark crust (uForm 0→1) so the
      // hand-off from the heating tile into the live shader has no hard pop.
      e.form += (1 - e.form) * (1 - Math.exp(-2.2 * dt));
      e.surfaceMat.uniforms.uForm.value = e.form;
      e.group.position.y = this.tileTopAt(x, y);
      e.glowMat.opacity = (0.30 + 0.08 * Math.sin(t * 1.3)) * e.form; // breathing bounce wash, eased in
    }
    for (const [, e] of this.holePool) {
      if (e.group.visible) e.abyssMat.uniforms.uTime.value = t;
    }
    for (const [key, e] of this.trenchPool) {
      if (!e.mesh.visible) continue;
      const ci = key.indexOf(","); const x = +key.slice(0, ci), y = +key.slice(ci + 1);
      e.mat.uniforms.uTime.value = t;
      e.mesh.position.y = this.tileTopAt(x, y) + 0.012; // sit just above the recessed floor
    }
    for (const [key, e] of this.wallPool) {
      if (!e.group.visible) continue;
      const ci = key.indexOf(","); const x = +key.slice(0, ci), y = +key.slice(ci + 1);
      e.mat.uniforms.uTime.value = t;
      // Anchor at the floor; stretch each side quad up to the (animated) column top so
      // the scanline runs the full visible height of the wall's vertical faces.
      const h = Math.max(0.01, this.tileTopAt(x, y));
      e.group.position.set(this.worldX(x), 0, this.worldZ(y));
      for (const s of e.sides) s.scale.y = h;
    }
    this.updateEmbers(dt);
    this.updateHoleMotes(dt);
    this.updateAshMotes(dt);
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
      const N = 100; // swarm of dust falling into the void (shared across all holes)
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(N * 3), 3));
      geo.setAttribute("aLife", new THREE.BufferAttribute(new Float32Array(N), 1));
      this.holeMoteVel = new Float32Array(N * 3);
      this.holeMoteLife = new Float32Array(N);
      this.holeMotes = new THREE.Points(geo, createParticleMaterial(0x7e96c4, 0.4));
      this.holeMotes.frustumCulled = false;
      this.holeMotes.renderOrder = 6;
      this.scene.add(this.holeMotes);
    }
    const pa = (this.holeMotes.geometry.attributes.position as THREE.BufferAttribute);
    const la = (this.holeMotes.geometry.attributes.aLife as THREE.BufferAttribute);
    const pos = pa.array as Float32Array, lifeN = la.array as Float32Array;
    // Drift VERY slowly down into the pit (~10% of the old speed), so they hang in the
    // air and sink lazily; longer lifetimes let them traverse at the gentler pace.
    const MAX = 5.0, centers = this.holeCenters;
    let anyAlive = false;
    for (let i = 0; i < this.holeMoteLife.length; i++) {
      if (this.holeMoteLife[i] <= 0) {
        if (centers.length === 0) { lifeN[i] = 0; continue; }
        const c = centers[(Math.random() * centers.length) | 0];
        const a = Math.random() * Math.PI * 2, r = 0.34 + Math.random() * 0.12;
        pos[i * 3] = c.x + Math.cos(a) * r;
        pos[i * 3 + 1] = 0.22 + Math.random() * 0.1;
        pos[i * 3 + 2] = c.z + Math.sin(a) * r;
        // Gentle inward drift + slow sink.
        this.holeMoteVel[i * 3] = -Math.cos(a) * 0.018;
        this.holeMoteVel[i * 3 + 1] = -0.025 - Math.random() * 0.025;
        this.holeMoteVel[i * 3 + 2] = -Math.sin(a) * 0.018;
        this.holeMoteLife[i] = 2.0 + Math.random() * (MAX - 2.0);
      } else {
        this.holeMoteLife[i] -= dt;
        this.holeMoteVel[i * 3 + 1] -= 0.06 * dt; // very light gravity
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

  /** Gentle ash wisps drifting upward from every steady-state scorched tile — shared recycled pool. */
  private updateAshMotes(dt: number): void {
    if (!this.ashMotes) {
      const N = 48;
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(N * 3), 3));
      geo.setAttribute("aLife", new THREE.BufferAttribute(new Float32Array(N), 1));
      this.ashMoteVel = new Float32Array(N * 3);
      this.ashMoteLife = new Float32Array(N);
      // Warm grey ash — NormalBlending so they don't blow out against the dark board.
      this.ashMotes = new THREE.Points(geo, createParticleMaterial(0x8a8070, 0.28));
      this.ashMotes.frustumCulled = false;
      this.ashMotes.renderOrder = 5;
      this.scene.add(this.ashMotes);
    }
    const pa = this.ashMotes.geometry.attributes.position as THREE.BufferAttribute;
    const la = this.ashMotes.geometry.attributes.aLife as THREE.BufferAttribute;
    const pos = pa.array as Float32Array, lifeN = la.array as Float32Array;
    const MAX = 5.5, centers = this.ashCenters;
    let anyAlive = false;
    for (let i = 0; i < this.ashMoteLife.length; i++) {
      if (this.ashMoteLife[i] <= 0) {
        if (centers.length === 0) { lifeN[i] = 0; continue; }
        const c = centers[(Math.random() * centers.length) | 0];
        pos[i * 3]     = c.x + (Math.random() - 0.5) * 0.7;
        pos[i * 3 + 1] = c.y + 0.05 + Math.random() * 0.1;
        pos[i * 3 + 2] = c.z + (Math.random() - 0.5) * 0.7;
        this.ashMoteVel[i * 3]     = (Math.random() - 0.5) * 0.06;  // slow lateral drift
        this.ashMoteVel[i * 3 + 1] = 0.08 + Math.random() * 0.10;   // very gentle rise
        this.ashMoteVel[i * 3 + 2] = (Math.random() - 0.5) * 0.06;
        this.ashMoteLife[i] = 2.5 + Math.random() * (MAX - 2.5);
      } else {
        this.ashMoteLife[i] -= dt;
        pos[i * 3]     += this.ashMoteVel[i * 3]     * dt;
        pos[i * 3 + 1] += this.ashMoteVel[i * 3 + 1] * dt;
        pos[i * 3 + 2] += this.ashMoteVel[i * 3 + 2] * dt;
      }
      lifeN[i] = Math.max(0, Math.min(1, this.ashMoteLife[i] / MAX));
      if (lifeN[i] > 0) anyAlive = true;
    }
    pa.needsUpdate = true; la.needsUpdate = true;
    this.ashMotes.visible = anyAlive;
  }

  /** Per-player colour — drives the under-glow pool / ID ring so teammates stay
   *  distinguishable even when their bodies share a team colour. */
  private colorOf(state: ClientGameState, owner: string): string {
    return state.players.find((p) => p.id === owner)?.color ?? "#ffffff";
  }

  /** Piece-body colour: the team colour in teams mode, else the player's colour. */
  private bodyColorOf(state: ClientGameState, owner: string): string {
    const pl = state.players.find((p) => p.id === owner);
    return pl?.teamColor ?? pl?.color ?? "#ffffff";
  }

  private syncPieces(state: ClientGameState): void {
    const seen = new Set<string>();
    for (const p of state.pieces) {
      seen.add(p.id);
      const bodyColor = new THREE.Color(this.bodyColorOf(state, p.owner));
      const idColor = new THREE.Color(this.colorOf(state, p.owner));
      const pv = this.pieceMeshes.get(p.id) ?? this.createPiece(p, bodyColor);
      this.updatePiece(pv, p, state, bodyColor, idColor);
    }
    for (const [id, pv] of this.pieceMeshes) {
      if (!seen.has(id)) {
        this.pieceMeshes.delete(id);
        if (pv.perfectCell) {
          // Perfect form has an extra overlay mesh — tear it down the simple way.
          this.deactivatePerfectPiece(pv);
          this.scene.remove(pv.group);
          for (const m of pv.disposables) m.dispose();
        } else if (this.cinematicKilled.has(id)) {
          // Already destroyed by a cinematic (lava/acid) — remove instantly, no re-dissolve.
          this.scene.remove(pv.group);
          for (const m of pv.disposables) m.dispose();
        } else {
          // Captured/removed pieces dissolve (shrink + spin + emissive flash + fade)
          // instead of vanishing — the payoff moment, synced to the capture burst.
          this.dissolvePiece(pv);
        }
        this.cinematicKilled.delete(id);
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

    // Per-player ring material — a SEPARATE copy of the original ring material
    // (same params as glowMat) so the rings look exactly as before, but can be tinted
    // to the player's own colour (set in updatePiece) independently of the team body.
    const idMat = new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: PIECE_GLOW * cfg.glowScale, metalness: 0.3, roughness: 0.35, transparent: true, opacity: 1 });

    // Style-specific body + accent + player-colour rings + fresnel rim shell.
    const { body, core, ringIn, ringOut, rim } = this.buildStyledBody(group, cfg, color, glowMat, idMat);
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

    // Climb Tile: a pair of canted hover-thruster pods (see buildBoosters).
    const boosters = this.buildBoosters();
    boosters.visible = false;
    group.add(boosters);

    // Grow Quadradius: a telescoping radar mast with a sweeping dish (see buildGrowAntenna).
    const antenna = this.buildGrowAntenna();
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

    // EMP: two jagged electric bolts spiralling the body, refreshed per "zap" (animateSparks).
    const SPARK_SEG = 16; // 2 bolts × 8 chained segments
    const sparkGeo = new THREE.BufferGeometry();
    sparkGeo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(SPARK_SEG * 2 * 3), 3));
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
      glowMat, body.material as THREE.Material, halo.material as THREE.Material,
      underglow.material as THREE.Material, idMat,
    ];
    if (rimMat) disposables.push(rimMat);
    disposables.push(shieldMat);
    for (const m of motes.children) disposables.push((m as THREE.Sprite).material as THREE.Material);

    const pv: PieceView = {
      group, body, hitbox, core, ringIn, ringOut, halo, glowMat,
      cfg, underglow, idMat, rim, rimMat, motes, usesRings: cfg.usesRings, bobApplied: 0, ownerTurn: false, disposables,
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
    group: THREE.Group, cfg: StyleConfig, color: THREE.Color, glowMat: THREE.MeshStandardMaterial, idMat: THREE.MeshStandardMaterial,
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
      ringIn = new THREE.Mesh(this.ringInGeo, idMat); ringIn.visible = false;
      ringOut = new THREE.Mesh(this.ringOutGeo, idMat); ringOut.visible = false;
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
      ringIn = new THREE.Mesh(this.ringInGeo, idMat); ringIn.visible = false;
      ringOut = new THREE.Mesh(this.ringOutGeo, idMat); ringOut.visible = false;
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
      // Original gimbal rings — only change vs. before: they wear the PLAYER colour
      // (idMat) instead of the team glowMat, so the colour is changeable per player.
      ringIn = new THREE.Mesh(this.gimbalInGeo, idMat); ringIn.position.y = 0.11; ringIn.rotation.x = Math.PI / 2.4;
      ringOut = new THREE.Mesh(this.gimbalOutGeo, idMat); ringOut.position.y = 0.11; ringOut.rotation.x = Math.PI / 1.8; ringOut.rotation.z = 0.5;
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

  /** Climb-Tile cue: a pair of canted hover-thruster pods that flank the piece. Each pod
   *  is a tapered nozzle with a glowing intake ring, a hot exhaust plume and a mounting
   *  strut — reads as a deliberate jet rig, not two bare cylinders. The deploy + idle
   *  animations (see playPickupAnim / frame) drive the parts stashed in userData. */
  private buildBoosters(): THREE.Group {
    const boosters = new THREE.Group();
    const CYAN = 0x6fdcff;
    const shellMat = new THREE.MeshStandardMaterial({ color: 0x121826, metalness: 0.92, roughness: 0.18 });
    const trimMat = new THREE.MeshStandardMaterial({ color: 0xcfeeff, emissive: CYAN, emissiveIntensity: 2.6, metalness: 0.6, roughness: 0.3 });
    const exhausts: THREE.Mesh[] = [];
    const intakes: THREE.Mesh[] = [];
    const pods: THREE.Group[] = [];
    for (const sx of [-1, 1]) {
      const pod = new THREE.Group();
      // Tapered nozzle body — wide intake at top, narrow throat at the bottom.
      const body = new THREE.Mesh(new THREE.CylinderGeometry(0.085, 0.05, 0.30, 20), shellMat);
      body.castShadow = true;
      // Glowing intake ring crowning the pod.
      const intake = new THREE.Mesh(new THREE.TorusGeometry(0.083, 0.016, 10, 28), trimMat);
      intake.rotation.x = Math.PI / 2;
      intake.position.y = 0.15;
      intakes.push(intake);
      // A vertical emissive vent line down the outer face for a finished, paneled look.
      const vent = new THREE.Mesh(new THREE.BoxGeometry(0.014, 0.2, 0.03), trimMat);
      vent.position.set(sx * 0.075, 0.0, 0.0);
      // Layered exhaust plume — additive cones spearing down out of the throat.
      const plumeMat = new THREE.MeshBasicMaterial({ color: CYAN, transparent: true, opacity: 0.85, depthWrite: false, blending: THREE.AdditiveBlending });
      const plume = new THREE.Mesh(new THREE.ConeGeometry(0.055, 0.22, 16), plumeMat);
      plume.rotation.x = Math.PI; // point down
      plume.position.y = -0.24;
      exhausts.push(plume);
      const innerMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.8, depthWrite: false, blending: THREE.AdditiveBlending });
      const inner = new THREE.Mesh(new THREE.ConeGeometry(0.026, 0.13, 12), innerMat);
      inner.rotation.x = Math.PI;
      inner.position.y = -0.19;
      // Strut anchoring the pod inward toward the piece body.
      const strut = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.028, 0.028), shellMat);
      strut.position.set(-sx * 0.085, 0.05, 0);
      pod.add(body, intake, vent, plume, inner, strut);
      pod.position.set(sx * 0.5, 0.08, 0.06);
      pod.rotation.z = sx * 0.18; // cant the pods outward like real thrusters
      boosters.add(pod);
      pods.push(pod);
    }
    boosters.userData = { exhausts, intakes, pods };
    return boosters;
  }

  /** Grow-Quadradius cue: a telescoping radar mast topped by a sweeping dish. The mast is
   *  3 nested segments (so the deploy can extend them); the head pivot holds a tilted
   *  parabolic dish + glowing feed that sweeps continuously (radar). The whole rig is
   *  tilted 45° NE so it reads as a structure (not a dot) from the top-down camera. Parts
   *  used by the deploy + idle sweep are stashed in userData. */
  private buildGrowAntenna(): THREE.Group {
    const antenna = new THREE.Group();
    const GREEN = 0x3bff9d;
    const metal = new THREE.MeshStandardMaterial({ color: 0xaebccc, metalness: 0.9, roughness: 0.26 });
    const glowMat = new THREE.MeshStandardMaterial({ color: 0x9effc6, emissive: GREEN, emissiveIntensity: 2.6, metalness: 0.4, roughness: 0.3 });
    const base = new THREE.Mesh(new THREE.CylinderGeometry(0.038, 0.056, 0.056, 14), metal);
    base.position.y = 0.028;
    // Telescoping mast — 3 nested segments. Mid-size between old large and previous small.
    const seg1 = new THREE.Mesh(new THREE.CylinderGeometry(0.023, 0.028, 0.16, 10), metal); seg1.position.y = 0.12;
    const seg2 = new THREE.Mesh(new THREE.CylinderGeometry(0.017, 0.021, 0.145, 10), metal); seg2.position.y = 0.25;
    const seg3 = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.016, 0.13, 10), metal); seg3.position.y = 0.37;
    const segs = [seg1, seg2, seg3];
    // Radar head: a pivot (spins) carrying a tilted parabolic dish. The dish + its glowing
    // RIM live in one sub-group, both built in the cone's local frame (axis = +Y, open mouth
    // at y = -h/2), so the rim wraps the mouth exactly — no clipping, correct angle. The
    // sub-group is then tilted to aim the dish outward; spinning the head sweeps it.
    const head = new THREE.Group();
    head.position.y = 0.46;
    const RAD = 0.09, H = 0.075;
    const dishGroup = new THREE.Group();
    const dish = new THREE.Mesh(new THREE.ConeGeometry(RAD, H, 20, 1, true), metal);
    (dish.material as THREE.MeshStandardMaterial).side = THREE.DoubleSide;
    const rim = new THREE.Mesh(new THREE.TorusGeometry(RAD, 0.010, 8, 28), glowMat);
    rim.rotation.x = Math.PI / 2;   // torus lies in the XZ plane = the cone's mouth plane
    rim.position.y = -H / 2;        // sit exactly on the mouth circle
    const feed = new THREE.Mesh(new THREE.SphereGeometry(0.022, 10, 10), glowMat);
    feed.position.y = H / 2 - 0.005; // at the focus near the apex
    dishGroup.add(dish, rim, feed);
    dishGroup.rotation.z = -Math.PI * 0.34; // tilt the dish to aim out + up (scanning)
    dishGroup.position.set(0.05, 0.04, 0);
    const strut = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, 0.11, 8), metal);
    strut.rotation.z = Math.PI / 2; strut.position.set(0.04, 0.02, 0);
    head.add(dishGroup, strut);
    antenna.add(base, seg1, seg2, seg3, head);
    // Halfway between piece centre and rim (~0.44 radius), so it juts out but doesn't overhang.
    antenna.position.set(0.14, 0.05, -0.14);
    // Tilt 45° from vertical toward NE (+X, −Z) so it juts to the top-right top-down.
    antenna.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(0.5, Math.SQRT1_2, -0.5));
    antenna.userData = { head, segs };
    return antenna;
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

  /** Current glass-orb quality state. */
  orbRefractionId(): boolean { return this.orbRefractionEnabled; }

  /** Toggle real-glass (refractive) orbs. Persists and rebuilds every live orb. */
  setOrbRefraction(on: boolean): void {
    if (on === this.orbRefractionEnabled) return;
    this.orbRefractionEnabled = on;
    try { localStorage.setItem("qr.orbRefraction", on ? "1" : "0"); } catch { /* ignore */ }
    setOrbRefraction(on);
    // Rebuild live orbs so the new material applies immediately.
    for (const [, ov] of this.orbMeshes) { this.scene.remove(ov.group); ov.dispose(); }
    this.orbMeshes.clear();
    this.orbsSuppressSpawn = true; // no pop on a settings swap
    if (this.state) this.syncOrbs(this.state);
    this.orbsSuppressSpawn = false;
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

  private updatePiece(pv: PieceView, p: ClientPiece, state: ClientGameState, color: THREE.Color, idColor: THREE.Color = color): void {
    const elev = state.tiles[p.y * state.width + p.x]?.elevation ?? 0;
    pv.target.set(this.worldX(p.x), this.tileTopY(elev) + PIECE_LIFT, this.worldZ(p.y));
    pv.halo.visible = false;
    // Carry motes = consumable inventory only (server already excludes permanent
    // power-ups from powersCount; those show via shield / boosters / lens / antenna).
    const moteCount = Math.min(p.powersCount ?? 0, 3);
    pv.motes.visible = moteCount > 0;
    pv.motes.children.forEach((c, i) => { c.visible = i < moteCount; });
    // EMP-disabled: power OFF (no glow) + electrical sparks, but keep the team
    // color so it's clearly the same piece — just broken/stunned.
    pv.disabled = !!p.disabled;
    pv.glowMat.color.copy(color);
    pv.glowMat.emissive.copy(color);
    pv.glowMat.emissiveIntensity = p.disabled ? 0 : PIECE_GLOW * pv.cfg.glowScale;
    if (!p.disabled) pv.sparks.visible = false;

    // Under-glow pool + fresnel rim + carry motes track the body/team colour
    // (brightens on the owner's turn). The rings around the core carry the PLAYER
    // colour (idColor) so teammates are distinguishable; in FFA idColor === colour.
    (pv.underglow.material as THREE.MeshBasicMaterial).color.copy(color);
    pv.idMat.color.copy(idColor);
    pv.idMat.emissive.copy(idColor);
    if (pv.rimMat) pv.rimMat.uniforms.uColor.value.copy(color);
    pv.ownerTurn = state.phase === "playing" && p.owner === state.currentPlayerId;
    for (const m of pv.motes.children) ((m as THREE.Sprite).material as THREE.SpriteMaterial).color.copy(color);

    // Gambit ultra-rare skins (override the base body tint; intensity still pulses in frame):
    //  • King Crimson → a distinct pink/red (Diavolo) skin.
    //  • Dragonball Fusion → a glowing golden champion.
    if (p.cueKingCrimson) {
      const kc = new THREE.Color("#ff2d78");
      pv.glowMat.color.copy(kc); pv.glowMat.emissive.copy(kc);
      if (pv.rimMat) pv.rimMat.uniforms.uColor.value.copy(kc);
    } else if (p.cueFused) {
      const gold = new THREE.Color("#ffd766");
      pv.glowMat.color.lerp(gold, 0.55); pv.glowMat.emissive.lerp(gold, 0.55);
      if (pv.rimMat) pv.rimMat.uniforms.uColor.value.lerp(gold, 0.55);
      pv.halo.visible = true;
    }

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
      if (grow > 0) pv.antenna.scale.setScalar(1.5 * (0.85 + (grow - 1) * 0.35));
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
    let blinkIdx = 0;
    for (const orb of state.orbs) {
      seen.add(orb.id);
      let s = this.orbMeshes.get(orb.id);
      if (!s) {
        s = createOrbVisual();
        this.scene.add(s.group);
        this.orbMeshes.set(orb.id, s);
        if (!this.orbsSuppressSpawn) {
          s.playSpawn(); // pop out of thin air above the tile
          this.onCue?.("orb_blink", { i: blinkIdx++ }); // tiny per-orb sparkle, staggered
        }
      }
      const elev = state.tiles[orb.y * state.width + orb.x]?.elevation ?? 0;
      s.group.position.set(this.worldX(orb.x), this.tileTopY(elev), this.worldZ(orb.y));
      this.syncSpecialOrbMarker(orb.id, orb.kind, this.worldX(orb.x), this.tileTopY(elev), this.worldZ(orb.y));
    }
    for (const [mid] of this.specialOrbMarkers) if (!seen.has(mid)) this.syncSpecialOrbMarker(mid, undefined, 0, 0, 0);
    for (const [id, s] of this.orbMeshes) {
      if (!seen.has(id)) {
        this.orbMeshes.delete(id);
        // Collected/removed: play a quick suck-away fade, then dispose. If it was
        // already hidden (e.g. mid-rehash), just drop it.
        if (s.group.visible) {
          this.orbFading.add(s);
          s.playCollect(() => {
            this.orbFading.delete(s);
            this.scene.remove(s.group);
            s.dispose();
          });
        } else {
          this.scene.remove(s.group);
          s.dispose();
        }
      }
    }
  }

  /** Suck collected orbs into the piece that grabbed them (mini-pilfer). MUST be called
   *  BEFORE setState: the static orb is removed here so syncOrbs won't also fade it. */
  consumeOrbPickups(events: GameEvent[]): void {
    if (!this.state) return;
    for (const ev of events) {
      if (ev.type !== "orbCollected") continue;
      const orb = this.state.orbs.find((o) => o.x === ev.x && o.y === ev.y);
      if (orb) {
        const ov = this.orbMeshes.get(orb.id);
        if (ov) { this.orbMeshes.delete(orb.id); this.scene.remove(ov.group); ov.dispose(); }
      }
      this.startOrbPickupEffect(ev.x, ev.y);
    }
  }

  /** The collected jelly lifts, then dives + stretches into the piece, with an absorb flash. */
  private startOrbPickupEffect(x: number, y: number): void {
    const scene = this.scene;
    const elev = this.state?.tiles[y * this.w + x]?.elevation ?? 0;
    const wx = this.worldX(x), wz = this.worldZ(y);
    const restY = this.tileTopY(elev) + 0.34;  // matches the resting orb body height
    const pieceY = this.tileTopY(elev) + 0.22;  // sink into the piece body
    const hopY = restY + 0.18;

    const { mesh, material } = createOrbBodyMesh();
    mesh.position.set(wx, restY, wz);
    scene.add(mesh);

    const flashMat = new THREE.SpriteMaterial({
      map: this.glowTex, color: new THREE.Color(0xe45bff),
      transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending,
    });
    const flash = new THREE.Sprite(flashMat);
    flash.position.set(wx, pieceY + 0.05, wz);
    flash.scale.setScalar(0.4);
    scene.add(flash);

    const DUR = 0.5;
    let t = 0;
    this.effects.push({
      update(dt) {
        t += dt;
        const p = Math.min(t / DUR, 1);
        material.uniforms.uTime.value += dt;
        let yPos: number, scale: number, stretch: number;
        if (p < 0.3) {
          const a = p / 0.3;                       // anticipation hop
          yPos = restY + a * (hopY - restY);
          scale = 1 + a * 0.2;
          stretch = 1;
        } else {
          const d = (p - 0.3) / 0.7;
          const e = d * d;                         // accelerate down into the piece
          yPos = hopY + (pieceY - hopY) * e;
          scale = 1.2 * (1 - d);
          stretch = 1 + d * 2.5;                   // squash-stretch along the dive
        }
        const sq = 1 / Math.sqrt(stretch);
        mesh.position.y = yPos;
        mesh.scale.set(sq * scale, stretch * scale, sq * scale);
        material.uniforms.uOpacity.value = p < 0.7 ? 1 : Math.max(0, 1 - (p - 0.7) / 0.3);
        // absorb flash blooms as it sinks in
        flashMat.opacity = p > 0.55 ? Math.sin(Math.min((p - 0.55) / 0.45, 1) * Math.PI) * 0.8 : 0;
        flash.scale.setScalar(0.4 + (p > 0.55 ? (p - 0.55) / 0.45 : 0) * 0.5);
        return p < 1;
      },
      dispose() {
        scene.remove(mesh); material.dispose();
        scene.remove(flash); flashMat.dispose();
      },
    });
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

    // Reactive telegraph: any orb sitting on a highlighted (reachable) tile lights up.
    const hot = new Set(items.map((it) => it.x + "," + it.y));
    if (this.state) {
      for (const orb of this.state.orbs) {
        this.orbMeshes.get(orb.id)?.setReachable(hot.has(orb.x + "," + orb.y));
      }
    }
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
   *  in this client's view (e.g. it was just captured). */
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
    const tile = pick && this.state ? this.state.tiles[pick.y * this.state.width + pick.x] : null;
    // No hover highlight over the void — there's nothing to land on there.
    if (pick && this.state && tile && tile.kind !== TileKind.Hole) {
      const elev = tile.elevation ?? 0;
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

      // Climb thrusters: spin the intake rings and flicker the exhaust plumes while idle.
      if (pv.boosters.visible) {
        const ud = pv.boosters.userData as { exhausts?: THREE.Mesh[]; intakes?: THREE.Mesh[] };
        ud.intakes?.forEach((r, i) => { r.rotation.z = t * (3 + i * 0.6); });
        ud.exhausts?.forEach((p, i) => {
          const f = 0.85 + Math.sin(t * 22 + i * 2.1) * 0.18;
          (p.material as THREE.MeshBasicMaterial).opacity = 0.6 * f;
          p.scale.set(1, f, 1);
        });
      }

      // Grow radar: sweep the dish head VERY slowly while idle (~10% of the old speed).
      if (pv.antenna.visible) {
        const head = (pv.antenna.userData as { head?: THREE.Object3D }).head;
        if (head) head.rotation.y = t * 0.16;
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
      if (pv.disabled) this.animateSparks(pv, t);
      if (pv.perfectCell) this.animatePerfectLightning(pv, t);
    }
    this.updateAttachments(t, dt); // turrets spin, immune drones orbit, special-orb markers bob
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
    for (const s of this.orbMeshes.values()) s.update(t, dt);
    for (const s of this.orbFading) s.update(t, dt); // collect-fade outlives the map entry
    this.selectionRing.rotation.z += dt * 1.6;
    if (this.sharedSelectionOutline.visible) {
      (this.sharedSelectionOutline.material as THREE.LineBasicMaterial).opacity = 0.7 + Math.sin(t * 5) * 0.3;
    }
    if (this.effects.length)
      this.effects = this.effects.filter((e) => { const a = e.update(dt); if (!a) e.dispose(); return a; });
    this.boss?.update(dt, t); // Majin Buu: idle look-around, facing ease, squash/flash
    // Almost-imperceptible rim-light drift so highlights crawl and the scene never freezes.
    this.rimCyan.position.x = -12 + Math.sin(t * 0.07) * 2.5;
    this.rimViolet.position.x = 12 + Math.cos(t * 0.05) * 2.5;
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

  // --- Boss Mode (Majin Buu) -------------------------------------------------

  /** Buu warps terrain: rotate to face the targeted cluster, then fire a pink/orange
   *  beam from the token to it and punch each affected tile with a shockwave. */
  bossAct(action: "tiles" | "lava", targetX: number, targetY: number, tiles: { x: number; y: number }[]): void {
    if (!this.boss || !this.state) return;
    const b = this.state.boss;
    if (b) {
      const dx = this.worldX(targetX) - this.worldX(b.cx);
      const dz = this.worldZ(targetY) - this.worldZ(b.cy);
      this.boss.face(Math.atan2(dx, dz));
    }
    const color = action === "lava" ? "#ff6a2b" : "#ff3bd0";
    this.spawnBossBeam(targetX, targetY, color);
    for (const c of tiles) this.spawnShockwave(c.x, c.y, color);
  }

  /** Buu takes a hit at (x,y): squash/stretch + red flash on the token, impact on the tile. */
  bossHit(x: number, y: number): void {
    this.boss?.hit();
    this.spawnShockwave(x, y, "#ff2233");
  }

  /** A glowing additive beam from the boss cap to a target tile, fading over ~0.5s. */
  private spawnBossBeam(toX: number, toY: number, colorHex: string): void {
    if (!this.boss || !this.state) return;
    const from = this.boss.muzzle(new THREE.Vector3());
    const elev = this.state.tiles[toY * this.state.width + toX]?.elevation ?? 0;
    const to = new THREE.Vector3(this.worldX(toX), this.tileTopY(elev) + 0.12, this.worldZ(toY));
    const dir = to.clone().sub(from);
    const len = Math.max(0.01, dir.length());

    const geo = new THREE.CylinderGeometry(0.05, 0.18, len, 10, 1, true);
    geo.translate(0, len / 2, 0); // base at the muzzle
    const mat = new THREE.MeshBasicMaterial({ color: new THREE.Color(colorHex), transparent: true, opacity: 0.95, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
    const beam = new THREE.Mesh(geo, mat);
    beam.position.copy(from);
    beam.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
    beam.renderOrder = 8;
    this.scene.add(beam);

    const LIFE = 0.5;
    let life = 0;
    this.effects.push({
      update: (dt) => {
        life += dt;
        const k = Math.min(1, life / LIFE);
        mat.opacity = 0.95 * (1 - k);
        const w = 1 + Math.sin(k * Math.PI) * 0.6; // brief swell then thin out
        beam.scale.set(w, 1, w);
        return life < LIFE;
      },
      dispose: () => { this.scene.remove(beam); geo.dispose(); mat.dispose(); },
    });
  }

  /** Buu is felled: a big pink blast at his centre. The token is already removed from
   *  state (syncBoss disposed it), so this draws purely from the event coordinates. */
  bossDefeated(x: number, y: number): void {
    if (!this.state) return;
    const elev = this.state.tiles[y * this.state.width + x]?.elevation ?? 0;
    const cx = this.worldX(x), cy = this.tileTopY(elev) + 0.5, cz = this.worldZ(y);
    this.spawnShockwave(x, y, "#ff3bd0");

    const COUNT = 70;
    const positions = new Float32Array(COUNT * 3);
    const vel = new Float32Array(COUNT * 3);
    for (let i = 0; i < COUNT; i++) {
      positions[i * 3] = cx; positions[i * 3 + 1] = cy; positions[i * 3 + 2] = cz;
      const ang = Math.random() * Math.PI * 2;
      const up = Math.random() * Math.PI * 0.6;
      const spd = 2 + Math.random() * 4;
      vel[i * 3] = Math.cos(ang) * Math.cos(up) * spd;
      vel[i * 3 + 1] = Math.sin(up) * spd + 1.6;
      vel[i * 3 + 2] = Math.sin(ang) * Math.cos(up) * spd;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    const mat = new THREE.PointsMaterial({ size: 0.3, map: this.glowTex, color: new THREE.Color("#ff7fe0"), transparent: true, opacity: 1, depthWrite: false, blending: THREE.AdditiveBlending, sizeAttenuation: true });
    const pts = new THREE.Points(geo, mat);
    pts.renderOrder = 7;
    this.scene.add(pts);

    const LIFE = 1.1;
    let life = 0;
    this.effects.push({
      update: (dt) => {
        life += dt;
        const k = Math.min(1, life / LIFE);
        const arr = geo.attributes.position.array as Float32Array;
        for (let i = 0; i < COUNT; i++) {
          vel[i * 3 + 1] -= 4.0 * dt;
          arr[i * 3] += vel[i * 3] * dt;
          arr[i * 3 + 1] += vel[i * 3 + 1] * dt;
          arr[i * 3 + 2] += vel[i * 3 + 2] * dt;
        }
        geo.attributes.position.needsUpdate = true;
        mat.opacity = 1 - k;
        mat.size = 0.3 * (1 - 0.5 * k);
        return life < LIFE;
      },
      dispose: () => { this.scene.remove(pts); geo.dispose(); mat.dispose(); },
    });
  }

  /** Jump-Proof shield shatters (Sniper Sight balance): an icy crack-ring plus a
   *  burst of glassy shards at the piece. The shield sphere itself dissolves on the
   *  next state reconcile (cueJumpProof flips off → pv.shieldVisible false), so this
   *  is the punchy "it broke, but the piece lives" accent on top. */
  spawnShieldShatter(x: number, y: number): void {
    if (!this.state) return;
    const elev = this.state.tiles[y * this.state.width + x]?.elevation ?? 0;
    const cx = this.worldX(x), cy = this.tileTopY(elev) + 0.55, cz = this.worldZ(y);
    const tint = new THREE.Color("#bdefff"); // icy shield blue-white

    // Expanding crack-ring around the broken shield shell.
    const ringGeo = new THREE.RingGeometry(0.5, 0.66, 48);
    const ringMat = new THREE.MeshBasicMaterial({ color: tint, transparent: true, opacity: 0.95, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending });
    const ring = new THREE.Mesh(ringGeo, ringMat);
    ring.position.set(cx, cy, cz);
    ring.lookAt(this.camera.position);
    ring.renderOrder = 7;
    this.scene.add(ring);

    // Glass shards flung out spherically, then pulled down by gravity.
    const COUNT = 28;
    const positions = new Float32Array(COUNT * 3);
    const vel = new Float32Array(COUNT * 3);
    for (let i = 0; i < COUNT; i++) {
      positions[i * 3] = cx; positions[i * 3 + 1] = cy; positions[i * 3 + 2] = cz;
      const ang = Math.random() * Math.PI * 2;
      const pitch = (Math.random() - 0.25) * Math.PI; // bias slightly upward
      const spd = 1.7 + Math.random() * 2.6;
      vel[i * 3] = Math.cos(ang) * Math.cos(pitch) * spd;
      vel[i * 3 + 1] = Math.sin(pitch) * spd + 0.7;
      vel[i * 3 + 2] = Math.sin(ang) * Math.cos(pitch) * spd;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    const mat = new THREE.PointsMaterial({ size: 0.13, map: this.glowTex, color: tint, transparent: true, opacity: 1, depthWrite: false, blending: THREE.AdditiveBlending, sizeAttenuation: true });
    const pts = new THREE.Points(geo, mat);
    pts.renderOrder = 7;
    this.scene.add(pts);

    const LIFE = 0.72; let life = 0;
    this.effects.push({
      update: (dt) => {
        life += dt; const k = Math.min(1, life / LIFE);
        const arr = geo.attributes.position.array as Float32Array;
        for (let i = 0; i < COUNT; i++) {
          vel[i * 3 + 1] -= 6.2 * dt; // gravity
          arr[i * 3] += vel[i * 3] * dt;
          arr[i * 3 + 1] += vel[i * 3 + 1] * dt;
          arr[i * 3 + 2] += vel[i * 3 + 2] * dt;
        }
        geo.attributes.position.needsUpdate = true;
        mat.opacity = 1 - k;
        ring.scale.setScalar(1 + k * 2.8);
        ringMat.opacity = 0.95 * (1 - k);
        return life < LIFE;
      },
      dispose: () => {
        this.scene.remove(pts); geo.dispose(); mat.dispose();
        this.scene.remove(ring); ringGeo.dispose(); ringMat.dispose();
      },
    });
  }

  /** Player communication ping: a faint radar-style beacon in the pinging player's
   *  colour — a soft sprite bloom plus three staggered ground rings that expand and
   *  fade. Purely cosmetic; driven by the networked boardPing message. */
  spawnPing(x: number, y: number, colorHex: string): void {
    if (!this.state) return;
    const elev = this.state.tiles[y * this.state.width + x]?.elevation ?? 0;
    const cx = this.worldX(x), cy = this.tileTopY(elev) + 0.06, cz = this.worldZ(y);
    const color = new THREE.Color(colorHex);

    // Soft beacon that blooms up off the tile, then fades.
    const beacon = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.glowTex, color, transparent: true, opacity: 0, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending }));
    beacon.position.set(cx, cy + 0.28, cz);
    beacon.renderOrder = 9;
    this.scene.add(beacon);

    // Concentric ground rings (radar ping) staggered in time.
    const rings: { mesh: THREE.Mesh; mat: THREE.MeshBasicMaterial; geo: THREE.RingGeometry; delay: number }[] = [];
    for (let i = 0; i < 3; i++) {
      const geo = new THREE.RingGeometry(0.16, 0.30, 44);
      const mat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.rotation.x = -Math.PI / 2;
      mesh.position.set(cx, cy, cz);
      mesh.renderOrder = 8;
      this.scene.add(mesh);
      rings.push({ mesh, mat, geo, delay: i * 0.24 });
    }

    const LIFE = 1.7; let life = 0;
    this.effects.push({
      update: (dt) => {
        life += dt; const k = Math.min(1, life / LIFE);
        const bk = Math.min(1, life / 0.2); // 0.2s bloom-in
        (beacon.material as THREE.SpriteMaterial).opacity = 0.7 * bk * (1 - k);
        beacon.scale.setScalar(0.45 + 0.45 * bk + k * 0.35);
        for (const r of rings) {
          if (life <= r.delay) continue;
          const t = Math.min(1, (life - r.delay) / (LIFE - r.delay));
          r.mesh.scale.setScalar(0.6 + t * 3.4);
          r.mat.opacity = 0.5 * (1 - t);
        }
        return life < LIFE;
      },
      dispose: () => {
        this.scene.remove(beacon); (beacon.material as THREE.SpriteMaterial).dispose();
        for (const r of rings) { this.scene.remove(r.mesh); r.geo.dispose(); r.mat.dispose(); }
      },
    });
  }

  // ===========================================================================
  //  New-ability visuals (Phase 3/4): turrets, special orbs, immune drones,
  //  and the Nuke / King Crimson / Fusion cinematics.
  // ===========================================================================

  private disposeGroup(o: THREE.Object3D): void {
    o.traverse((c) => {
      const m = c as THREE.Mesh;
      if (m.geometry) m.geometry.dispose();
      const mat = m.material as THREE.Material | THREE.Material[] | undefined;
      if (Array.isArray(mat)) mat.forEach((x) => x.dispose());
      else if (mat && (mat as THREE.Material).dispose) (mat as THREE.Material).dispose();
    });
  }

  private symbolCache = new Map<string, THREE.Texture>();
  private symbolTexture(char: string, color: THREE.Color): THREE.Texture {
    const key = char + color.getHexString();
    const cached = this.symbolCache.get(key);
    if (cached) return cached;
    const c = document.createElement("canvas"); c.width = c.height = 128;
    const ctx = c.getContext("2d")!;
    ctx.font = "bold 88px sans-serif"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
    ctx.shadowColor = "#" + color.getHexString(); ctx.shadowBlur = 22;
    ctx.fillStyle = "#ffffff";
    ctx.fillText(char, 64, 72);
    const tex = new THREE.CanvasTexture(c); tex.needsUpdate = true;
    this.symbolCache.set(key, tex);
    return tex;
  }

  // --- turrets ---------------------------------------------------------------
  private makeTurret(color: THREE.Color): { group: THREE.Group; head: THREE.Object3D; color: THREE.Color } {
    const group = new THREE.Group();
    const dark = new THREE.MeshStandardMaterial({ color: 0x171a21, metalness: 0.82, roughness: 0.34 });
    const accent = new THREE.MeshStandardMaterial({ color: color.clone(), emissive: color.clone(), emissiveIntensity: 1.4, metalness: 0.5, roughness: 0.3 });
    const base = new THREE.Mesh(new THREE.CylinderGeometry(0.34, 0.44, 0.18, 8), dark);
    base.position.y = 0.09; group.add(base);
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.3, 0.035, 8, 24), accent);
    ring.rotation.x = Math.PI / 2; ring.position.y = 0.2; group.add(ring);
    const head = new THREE.Group(); head.position.y = 0.34;
    head.add(new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.26, 0.4), dark));
    const eye = new THREE.Mesh(new THREE.SphereGeometry(0.085, 16, 16), accent);
    eye.position.set(0, 0.03, 0.2); head.add(eye);
    for (const dx of [-0.09, 0.09]) {
      const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.034, 0.034, 0.36, 10), dark);
      barrel.rotation.x = Math.PI / 2; barrel.position.set(dx, -0.02, 0.33); head.add(barrel);
    }
    group.add(head);
    group.renderOrder = 3;
    return { group, head, color: color.clone() };
  }

  private syncTurrets(state: ClientGameState): void {
    const seen = new Set<string>();
    for (const tr of state.turrets) {
      seen.add(tr.id);
      let v = this.turretViews.get(tr.id);
      if (!v) {
        const color = new THREE.Color(state.players.find((p) => p.id === tr.owner)?.color ?? "#ff5a4d");
        v = this.makeTurret(color);
        this.scene.add(v.group);
        this.turretViews.set(tr.id, v);
        const grp = v.group; grp.scale.setScalar(0.01); // deploy pop-in
        this.effects.push({ update: (dt) => { const s = Math.min(1, grp.scale.x + dt * 4.5); grp.scale.setScalar(s); return s < 1; }, dispose: () => {} });
      }
      const elev = state.tiles[tr.y * state.width + tr.x]?.elevation ?? 0;
      v.group.position.set(this.worldX(tr.x), this.tileTopY(elev), this.worldZ(tr.y));
      v.group.visible = this.boardVisible;
    }
    for (const [id, v] of this.turretViews) {
      if (!seen.has(id)) {
        this.turretViews.delete(id);
        this.scene.remove(v.group);
        this.disposeGroup(v.group);
      }
    }
  }

  /** Turret spray: twin tracer beams from the turret to the target + an impact flash. */
  spawnTurretSpray(fromX: number, fromY: number, x: number, y: number): void {
    if (!this.state) return;
    const fe = this.state.tiles[fromY * this.state.width + fromX]?.elevation ?? 0;
    const te = this.state.tiles[y * this.state.width + x]?.elevation ?? 0;
    const a = new THREE.Vector3(this.worldX(fromX), this.tileTopY(fe) + 0.34, this.worldZ(fromY));
    const b = new THREE.Vector3(this.worldX(x), this.tileTopY(te) + 0.3, this.worldZ(y));
    const col = new THREE.Color("#ffd24a");
    const beams: THREE.Line[] = [];
    for (const off of [-0.06, 0.06]) {
      const geo = new THREE.BufferGeometry().setFromPoints([a.clone().setX(a.x + off), b.clone()]);
      const mat = new THREE.LineBasicMaterial({ color: col, transparent: true, opacity: 1, blending: THREE.AdditiveBlending, depthWrite: false });
      const line = new THREE.Line(geo, mat); line.renderOrder = 8; this.scene.add(line); beams.push(line);
    }
    const flash = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.glowTex, color: col, transparent: true, opacity: 1, depthWrite: false, blending: THREE.AdditiveBlending }));
    flash.position.copy(b); flash.scale.setScalar(0.6); flash.renderOrder = 9; this.scene.add(flash);
    const LIFE = 0.32; let life = 0;
    this.effects.push({
      update: (dt) => {
        life += dt; const k = Math.min(1, life / LIFE);
        for (const l of beams) (l.material as THREE.LineBasicMaterial).opacity = 1 - k;
        (flash.material as THREE.SpriteMaterial).opacity = 1 - k;
        flash.scale.setScalar(0.6 + k * 0.7);
        return life < LIFE;
      },
      dispose: () => {
        for (const l of beams) { this.scene.remove(l); l.geometry.dispose(); (l.material as THREE.Material).dispose(); }
        this.scene.remove(flash); (flash.material as THREE.SpriteMaterial).dispose();
      },
    });
    this.spawnCaptureBurst(x, y, "#ffce6b");
  }

  // --- special orbs (nuke / gambit markers) ----------------------------------
  private makeSpecialOrbMarker(kind: "nuke" | "gambit"): { group: THREE.Group; ring: THREE.Mesh } {
    const group = new THREE.Group();
    const col = kind === "nuke" ? new THREE.Color("#5cff66") : new THREE.Color("#ff3b48");
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.34, 0.46, 36), new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.85, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending }));
    ring.rotation.x = -Math.PI / 2; ring.position.y = 0.03; group.add(ring);
    const halo = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.glowTex, color: col, transparent: true, opacity: 0.55, depthWrite: false, blending: THREE.AdditiveBlending }));
    halo.scale.setScalar(1.3); halo.position.y = 0.45; group.add(halo);
    const sym = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.symbolTexture(kind === "nuke" ? "☢" : "◆", col), transparent: true, depthWrite: false, depthTest: false }));
    sym.scale.setScalar(0.5); sym.position.y = 0.95; sym.renderOrder = 11; group.add(sym);
    return { group, ring };
  }

  /** Attach/refresh a nuke/gambit marker on its orb; called from syncOrbs. */
  private syncSpecialOrbMarker(orbId: string, kind: "nuke" | "gambit" | undefined, wx: number, topY: number, wz: number): void {
    const have = this.specialOrbMarkers.get(orbId);
    if (!kind) { if (have) { this.scene.remove(have.group); this.disposeGroup(have.group); this.specialOrbMarkers.delete(orbId); } return; }
    let m = have;
    if (!m) { m = this.makeSpecialOrbMarker(kind); this.scene.add(m.group); this.specialOrbMarkers.set(orbId, m); }
    m.group.position.set(wx, topY, wz);
    m.group.visible = this.boardVisible;
  }

  // --- immunity drones -------------------------------------------------------
  private makeDrone(): THREE.Group {
    const g = new THREE.Group();
    const body = new THREE.Mesh(new THREE.SphereGeometry(0.12, 16, 12), new THREE.MeshStandardMaterial({ color: 0x20242c, metalness: 0.7, roughness: 0.4 }));
    body.scale.y = 0.62; g.add(body);
    const eye = new THREE.Mesh(new THREE.SphereGeometry(0.05, 12, 12), new THREE.MeshBasicMaterial({ color: 0x6fe3ff }));
    eye.position.set(0, 0, 0.1); g.add(eye);
    for (let i = 0; i < 4; i++) {
      const ang = i * Math.PI / 2;
      const arm = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.015, 0.03), new THREE.MeshStandardMaterial({ color: 0x33373f }));
      arm.position.set(Math.cos(ang) * 0.12, 0.02, Math.sin(ang) * 0.12); arm.rotation.y = -ang; g.add(arm);
      const rotor = new THREE.Mesh(new THREE.CircleGeometry(0.06, 12), new THREE.MeshBasicMaterial({ color: 0x6fe3ff, transparent: true, opacity: 0.22, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending }));
      rotor.rotation.x = -Math.PI / 2; rotor.position.set(Math.cos(ang) * 0.22, 0.04, Math.sin(ang) * 0.22); g.add(rotor);
    }
    g.scale.setScalar(0.9);
    return g;
  }

  private syncImmuneDrones(state: ClientGameState): void {
    const immune = new Set<string>();
    for (const p of state.pieces) if (p.cueImmune) immune.add(p.id);
    for (const id of immune) {
      if (!this.droneViews.has(id)) {
        const g = this.makeDrone(); this.scene.add(g);
        this.droneViews.set(id, { group: g, phase: Math.random() * Math.PI * 2 });
      }
    }
    for (const [id, d] of this.droneViews) {
      if (!immune.has(id)) { this.scene.remove(d.group); this.disposeGroup(d.group); this.droneViews.delete(id); }
    }
  }

  /** Drone sacrifices itself intercepting an attack (burst at the piece). */
  spawnDroneIntercept(x: number, y: number): void { this.dronePop(x, y, "#6fe3ff", true); }
  /** Drone runs out of power and breaks off (gentler puff). */
  spawnDronePowerDown(x: number, y: number): void { this.dronePop(x, y, "#8aa0b4", false); }

  private dronePop(x: number, y: number, colorHex: string, sharp: boolean): void {
    if (!this.state) return;
    const elev = this.state.tiles[y * this.state.width + x]?.elevation ?? 0;
    const cx = this.worldX(x), cy = this.tileTopY(elev) + 0.85, cz = this.worldZ(y);
    const col = new THREE.Color(colorHex);
    const N = sharp ? 18 : 10;
    const pos = new Float32Array(N * 3), vel = new Float32Array(N * 3);
    for (let i = 0; i < N; i++) {
      pos[i * 3] = cx; pos[i * 3 + 1] = cy; pos[i * 3 + 2] = cz;
      const a = Math.random() * Math.PI * 2, sp = sharp ? 1.2 + Math.random() * 1.8 : 0.3 + Math.random() * 0.6;
      vel[i * 3] = Math.cos(a) * sp; vel[i * 3 + 1] = sharp ? (Math.random() - 0.3) * 2 : -0.4 - Math.random(); vel[i * 3 + 2] = Math.sin(a) * sp;
    }
    const geo = new THREE.BufferGeometry(); geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    const mat = new THREE.PointsMaterial({ size: 0.12, map: this.glowTex, color: col, transparent: true, opacity: 1, depthWrite: false, blending: THREE.AdditiveBlending });
    const pts = new THREE.Points(geo, mat); pts.renderOrder = 9; this.scene.add(pts);
    const LIFE = sharp ? 0.5 : 0.75; let life = 0;
    this.effects.push({
      update: (dt) => {
        life += dt; const k = Math.min(1, life / LIFE); const arr = geo.attributes.position.array as Float32Array;
        for (let i = 0; i < N; i++) { vel[i * 3 + 1] -= 4 * dt; arr[i * 3] += vel[i * 3] * dt; arr[i * 3 + 1] += vel[i * 3 + 1] * dt; arr[i * 3 + 2] += vel[i * 3 + 2] * dt; }
        geo.attributes.position.needsUpdate = true; mat.opacity = 1 - k; return life < LIFE;
      },
      dispose: () => { this.scene.remove(pts); geo.dispose(); mat.dispose(); },
    });
  }

  private updateAttachments(t: number, dt: number): void {
    this.attachT += dt;
    for (const v of this.turretViews.values()) v.head.rotation.y = Math.sin(t * 0.6) * 0.7;
    for (const [pid, d] of this.droneViews) {
      const pv = this.pieceMeshes.get(pid);
      if (!pv) continue;
      const ang = t * 2.2 + d.phase;
      d.group.position.set(pv.group.position.x + Math.cos(ang) * 0.6, pv.group.position.y + 0.85 + Math.sin(t * 3) * 0.05, pv.group.position.z + Math.sin(ang) * 0.6);
      d.group.rotation.y = -ang + Math.PI / 2;
      d.group.visible = this.boardVisible;
    }
    for (const m of this.specialOrbMarkers.values()) m.ring.rotation.z = t * 1.2;
  }

  /** A short, decaying camera shake (skipped while a killcam owns the camera). */
  private cameraShake(intensity: number, duration: number): void {
    if (this.killcamRunning() || this.nukeActive) return; // a cutscene owns the camera
    const base = this.camera.position.clone();
    let life = 0;
    this.effects.push({
      update: (dt) => {
        life += dt; const k = Math.max(0, 1 - life / duration); const amp = intensity * k * k;
        this.camera.position.set(base.x + (Math.random() - 0.5) * amp, base.y + (Math.random() - 0.5) * amp, base.z + (Math.random() - 0.5) * amp);
        if (life >= duration) { this.camera.position.copy(base); return false; }
        return true;
      },
      dispose: () => { this.camera.position.copy(base); },
    });
  }

  // --- King Crimson (Time Skip) ----------------------------------------------
  /** A glitch flash + a rewind streak from where the attacker tried to go back to its
   *  origin — the attack is "erased" and time skips. */
  startKingCrimsonGlitch(x: number, y: number, fromX: number, fromY: number): void {
    if (!this.state) return;
    // DOM RGB-split glitch overlay.
    const g = document.createElement("div"); g.className = "kc-glitch"; document.body.append(g);
    requestAnimationFrame(() => g.classList.add("on"));
    setTimeout(() => { g.classList.remove("on"); setTimeout(() => g.remove(), 320); }, 360);
    this.cameraShake(0.05, 0.4);

    // Pink/red distortion ripple over the King Crimson piece.
    const elev = this.state.tiles[y * this.state.width + x]?.elevation ?? 0;
    const cx = this.worldX(x), cy = this.tileTopY(elev) + 0.4, cz = this.worldZ(y);
    const col = new THREE.Color("#ff2d78");
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.3, 0.06, 10, 32), new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.95, blending: THREE.AdditiveBlending, depthWrite: false }));
    ring.position.set(cx, cy, cz); ring.rotation.x = -Math.PI / 2; ring.renderOrder = 9; this.scene.add(ring);
    // Rewind streak from the attacker's intended tile back to its origin.
    const te = this.state.tiles[fromY * this.state.width + fromX]?.elevation ?? 0;
    const trailMat = new THREE.LineBasicMaterial({ color: col, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false });
    const trail = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(cx, cy, cz), new THREE.Vector3(this.worldX(fromX), this.tileTopY(te) + 0.3, this.worldZ(fromY))]), trailMat);
    trail.renderOrder = 9; this.scene.add(trail);
    const LIFE = 0.6; let life = 0;
    this.effects.push({
      update: (dt) => {
        life += dt; const k = Math.min(1, life / LIFE);
        ring.scale.setScalar(1 + k * 2.5); (ring.material as THREE.MeshBasicMaterial).opacity = 0.95 * (1 - k);
        trailMat.opacity = 0.9 * (1 - k);
        return life < LIFE;
      },
      dispose: () => { this.scene.remove(ring); ring.geometry.dispose(); (ring.material as THREE.Material).dispose(); this.scene.remove(trail); trail.geometry.dispose(); trailMat.dispose(); },
    });
  }

  // --- Dragonball Fusion -----------------------------------------------------
  /** Fusion dance: a converging streak from the partner's tile, a blinding white flash,
   *  and an expanding golden aura ring around the new champion. */
  startFusionDance(x: number, y: number, fromX: number, fromY: number): void {
    if (!this.state) return;
    const elev = this.state.tiles[y * this.state.width + x]?.elevation ?? 0;
    const cx = this.worldX(x), cy = this.tileTopY(elev) + 0.4, cz = this.worldZ(y);
    const gold = new THREE.Color("#ffe08a");

    // Converging energy streak from the partner.
    const fe = this.state.tiles[fromY * this.state.width + fromX]?.elevation ?? 0;
    const wisp = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.glowTex, color: gold, transparent: true, opacity: 0.95, depthWrite: false, blending: THREE.AdditiveBlending }));
    const start = new THREE.Vector3(this.worldX(fromX), this.tileTopY(fe) + 0.4, this.worldZ(fromY));
    const end = new THREE.Vector3(cx, cy, cz);
    wisp.position.copy(start); wisp.scale.setScalar(0.6); wisp.renderOrder = 9; this.scene.add(wisp);

    // Blinding flash + expanding aura ring (added at converge).
    const flash = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.glowTex, color: 0xffffff, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending }));
    flash.position.copy(end); flash.scale.setScalar(0.1); flash.renderOrder = 10; this.scene.add(flash);
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.3, 0.5, 40), new THREE.MeshBasicMaterial({ color: gold, transparent: true, opacity: 0, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending }));
    ring.position.copy(end); ring.position.y = this.tileTopY(elev) + 0.05; ring.rotation.x = -Math.PI / 2; ring.renderOrder = 8; this.scene.add(ring);

    const CONV = 0.5, BLOOM = 0.9; const TOTAL = CONV + BLOOM; let life = 0;
    this.cameraShake(0.04, TOTAL);
    this.effects.push({
      update: (dt) => {
        life += dt;
        if (life < CONV) {
          const k = life / CONV; wisp.position.lerpVectors(start, end, k); wisp.scale.setScalar(0.6 + k * 0.5);
          (wisp.material as THREE.SpriteMaterial).opacity = 0.95;
        } else {
          const k = Math.min(1, (life - CONV) / BLOOM);
          (wisp.material as THREE.SpriteMaterial).opacity = 0;
          (flash.material as THREE.SpriteMaterial).opacity = Math.sin(Math.min(1, k * 1.4) * Math.PI) * 1.0;
          flash.scale.setScalar(0.1 + k * 3.2);
          (ring.material as THREE.MeshBasicMaterial).opacity = (1 - k) * 0.9; ring.scale.setScalar(1 + k * 3.5);
        }
        return life < TOTAL;
      },
      dispose: () => {
        this.scene.remove(wisp); (wisp.material as THREE.SpriteMaterial).dispose();
        this.scene.remove(flash); (flash.material as THREE.SpriteMaterial).dispose();
        this.scene.remove(ring); ring.geometry.dispose(); (ring.material as THREE.Material).dispose();
      },
    });
  }

  // --- Nuke ------------------------------------------------------------------
  /** The showpiece, staged as a full camera-driven cutscene (mirrors the killcam): an
   *  obsidian box rises and seals the shielded piece, a warhead screams down out of the
   *  sky, then a blinding flash + screen-shaking mushroom cloud erupts over the board and
   *  a shockwave scours every tile. OWNS the camera + bloom + tone-map exposure for its
   *  duration and restores all three. Calls onComplete once the camera has settled back
   *  (the App then shows the results screen / win fanfare). */
  startNukeCinematic(savedX: number, savedY: number, onComplete: () => void, onAudio: AudioCb): void {
    // Cancel any in-flight nuke so a freak double-detonation can't double-drive the camera.
    if (this.nukeCleanup) { this.nukeCleanup(); this.nukeCleanup = null; }
    const state = this.state;
    if (!state) { onComplete(); return; }

    const selev = state.tiles[savedY * state.width + savedX]?.elevation ?? 0;
    const sx = this.worldX(savedX), sz = this.worldZ(savedY), sy = this.tileTopY(selev);
    // Blast origin: the centre of the board.
    const cxw = this.worldX((state.width - 1) / 2), czw = this.worldZ((state.height - 1) / 2);
    const cyw = sy; // ground reference at board level

    // 1) Obsidian box: six dark panels that rise and seal around the shielded piece.
    const box = new THREE.Group();
    const obs = new THREE.MeshStandardMaterial({ color: 0x05060a, metalness: 0.7, roughness: 0.25, emissive: 0x0a0e1a, emissiveIntensity: 0.5 });
    const S = 0.92, H = 1.25;
    const panels: { mesh: THREE.Mesh; to: THREE.Vector3 }[] = [];
    const faces: [THREE.Vector3, THREE.Euler, [number, number]][] = [
      [new THREE.Vector3(0, H / 2, S / 2), new THREE.Euler(0, 0, 0), [S, H]],
      [new THREE.Vector3(0, H / 2, -S / 2), new THREE.Euler(0, Math.PI, 0), [S, H]],
      [new THREE.Vector3(S / 2, H / 2, 0), new THREE.Euler(0, Math.PI / 2, 0), [S, H]],
      [new THREE.Vector3(-S / 2, H / 2, 0), new THREE.Euler(0, -Math.PI / 2, 0), [S, H]],
      [new THREE.Vector3(0, H, 0), new THREE.Euler(-Math.PI / 2, 0, 0), [S, S]],
    ];
    for (const [to, rot, [w, h]] of faces) {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), obs);
      m.rotation.copy(rot); m.position.copy(to).multiplyScalar(0.0); m.position.y = -H; // start sunk
      box.add(m); panels.push({ mesh: m, to: to.clone() });
    }
    box.position.set(sx, sy, sz); box.renderOrder = 4; this.scene.add(box);

    // 2) Warhead that screams down out of the sky to the board centre.
    const warhead = new THREE.Mesh(new THREE.CapsuleGeometry(0.16, 0.5, 6, 12), new THREE.MeshStandardMaterial({ color: 0x2a2f38, metalness: 0.6, roughness: 0.4 }));
    const skyY = cyw + 18;
    warhead.position.set(cxw, skyY, czw); warhead.renderOrder = 6; warhead.visible = false; this.scene.add(warhead);
    // A faint contrail sprite trailing the falling warhead.
    const trail = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.glowTex, color: 0xbfd0e0, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending }));
    trail.renderOrder = 6; this.scene.add(trail);

    // 3) Detonation flash + mushroom cloud (stem + billowing cap) + ground shockwave ring.
    const flash = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.glowTex, color: 0xfff2c0, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending }));
    flash.position.set(cxw, cyw + 0.6, czw); flash.scale.setScalar(0.1); flash.renderOrder = 11; this.scene.add(flash);

    const cloud = new THREE.Group(); cloud.position.set(cxw, cyw, czw); this.scene.add(cloud);
    const smokeCol = new THREE.Color("#9fb0a2");
    const puffs: THREE.Sprite[] = [];
    for (let i = 0; i < 34; i++) {
      const cap = i < 22;
      const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.glowTex, color: smokeCol, transparent: true, opacity: 0, depthWrite: false }));
      sp.userData = { ring: cap, ang: Math.random() * Math.PI * 2, r: cap ? 1.8 + Math.random() * 1.6 : 0.2 + Math.random() * 0.35, yoff: cap ? Math.random() * 0.5 : Math.random() };
      cloud.add(sp); puffs.push(sp);
    }
    // Expanding ground shockwave ring that scours out across the whole board.
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.4, 0.7, 64), new THREE.MeshBasicMaterial({ color: 0xffd089, transparent: true, opacity: 0, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending }));
    ring.rotation.x = -Math.PI / 2; ring.position.set(cxw, cyw + 0.05, czw); ring.renderOrder = 8; this.scene.add(ring);

    // --- camera shot list (drives camera each frame; restores at the end) ---
    const UP = new THREE.Vector3(0, 1, 0);
    const Cw = new THREE.Vector3(cxw, cyw, czw);   // blast centre
    const Sw = new THREE.Vector3(sx, sy, sz);      // shielded piece
    const savedPos = this.camera.position.clone();
    // View axis = horizontal direction from board centre out to the resting camera, so the
    // RETURN shot eases back along a natural line. `side` is the horizontal perpendicular.
    const dir = new THREE.Vector3(savedPos.x - cxw, 0, savedPos.z - czw);
    if (dir.lengthSq() < 0.4) dir.set(0, 0, 1); else dir.normalize();
    const side = new THREE.Vector3(-dir.z, 0, dir.x);
    const rel = (base: THREE.Vector3, f: number, s: number, u: number) =>
      base.clone().addScaledVector(dir, f).addScaledVector(side, s).addScaledVector(UP, u);

    interface Shot { from: THREE.Vector3; to: THREE.Vector3; lookFrom: THREE.Vector3; lookTo: THREE.Vector3; dur: number }
    const SEAL = 1.25, FALL = 1.15, BLOOM = 2.7, RETURN = 0.95;
    const shots: Shot[] = [
      { // 1 — push in low on the shielded piece as the obsidian box rises and seals
        from: rel(Sw, 3.0, 0.8, 1.9), to: rel(Sw, 2.0, 0.5, 1.4),
        lookFrom: Sw.clone().addScaledVector(UP, 0.35), lookTo: Sw.clone().addScaledVector(UP, 0.55), dur: SEAL },
      { // 2 — crane up to a high wide shot looking down at centre as the warhead falls
        from: rel(Cw, 5.5, 0.2, 6.8), to: rel(Cw, 5.0, 0.0, 6.2),
        lookFrom: Cw.clone().addScaledVector(UP, 1.5), lookTo: Cw.clone().addScaledVector(UP, 0.3), dur: FALL },
      { // 3 — slow drift around the blast, tilting UP to watch the mushroom cloud climb
        from: rel(Cw, 8.0, -2.4, 3.0), to: rel(Cw, 9.2, 2.6, 4.2),
        lookFrom: Cw.clone().addScaledVector(UP, 1.0), lookTo: Cw.clone().addScaledVector(UP, 3.8), dur: BLOOM },
      { // 4 — smooth return to the resting camera (no cut)
        from: rel(Cw, 9.2, 2.6, 4.2), to: savedPos,
        lookFrom: Cw.clone().addScaledVector(UP, 3.0), lookTo: new THREE.Vector3(0, 0, 0), dur: RETURN },
    ];
    const tDet = SEAL + FALL; // detonation moment (start of shot 3)

    // --- DOM overlay: letterbox bars + warning banner (reuses the killcam styling) ---
    const overlay = document.createElement("div");
    overlay.className = "killcam nukecam";
    overlay.style.setProperty("--kc", "#ffce54");
    const dflash = document.createElement("div"); dflash.className = "kc-flash";
    const barTop = document.createElement("div"); barTop.className = "kc-bar kc-top";
    const barBottom = document.createElement("div"); barBottom.className = "kc-bar kc-bottom";
    const title = document.createElement("div"); title.className = "kc-title";
    const kicker = document.createElement("div"); kicker.className = "kc-kicker"; kicker.textContent = "☢ DETONATION ☢";
    const who = document.createElement("div"); who.className = "kc-name"; who.textContent = "NUKE";
    const by = document.createElement("div"); by.className = "kc-by"; by.textContent = "total annihilation";
    title.append(kicker, who, by);
    overlay.append(dflash, barTop, barBottom, title);
    document.body.append(overlay);
    requestAnimationFrame(() => overlay.classList.add("kc-on"));
    // Reveal the warning banner the instant the warhead detonates.
    const titleTimer = window.setTimeout(() => overlay.classList.add("kc-show-title"), Math.round((SEAL + FALL) * 1000));

    // --- camera + bloom + exposure takeover ---
    this.nukeActive = true;
    const bloomBase = this.bloom.strength;
    const expBase = this.renderer.toneMappingExposure;
    onAudio("nuke_box");

    let elapsed = 0, lastShot = -1, detonated = false, sealAudioDone = false;
    const tmpLook = new THREE.Vector3();
    const from0 = new THREE.Vector3(cxw, skyY, czw), to0 = new THREE.Vector3(cxw, cyw + 0.55, czw);

    // teardown = restore camera/bloom/exposure + remove props/overlay (idempotent, no
    // onComplete). finish = teardown + fire onComplete exactly once. cancelNuke() runs
    // teardown alone so a mid-cutscene leave doesn't surface the results screen.
    let torn = false, finished = false;
    const teardown = () => {
      if (torn) return; torn = true;
      window.clearTimeout(titleTimer);
      this.camera.position.copy(savedPos);
      this.camera.lookAt(0, 0, 0);
      this.bloom.strength = bloomBase;
      this.renderer.toneMappingExposure = expBase;
      this.nukeActive = false;
      this.scene.remove(box); this.disposeGroup(box);
      this.scene.remove(warhead); warhead.geometry.dispose(); (warhead.material as THREE.Material).dispose();
      this.scene.remove(trail); (trail.material as THREE.SpriteMaterial).dispose();
      this.scene.remove(flash); (flash.material as THREE.SpriteMaterial).dispose();
      this.scene.remove(cloud); for (const sp of puffs) (sp.material as THREE.SpriteMaterial).dispose();
      this.scene.remove(ring); ring.geometry.dispose(); (ring.material as THREE.Material).dispose();
      overlay.classList.remove("kc-on");
      window.setTimeout(() => overlay.remove(), 460);
      if (this.nukeCleanup === teardown) this.nukeCleanup = null;
    };
    const finish = () => { if (finished) return; finished = true; teardown(); onComplete(); };
    this.nukeCleanup = teardown;

    this.effects.push({
      update: (dt) => {
        if (!this.nukeActive) return false; // externally cancelled (teardown ran)
        elapsed += dt;

        // box panels rise/seal over the SEAL phase (smoothstep)
        const bkRaw = Math.min(1, elapsed / SEAL);
        const bk = bkRaw * bkRaw * (3 - 2 * bkRaw);
        for (const p of panels) p.mesh.position.lerpVectors(new THREE.Vector3(p.to.x, -H, p.to.z), p.to, bk);

        // warhead screams down through the FALL phase, then detonates
        if (elapsed >= SEAL && elapsed < tDet) {
          if (!sealAudioDone) { sealAudioDone = true; onAudio("nuke_incoming"); }
          warhead.visible = true;
          const k = (elapsed - SEAL) / FALL; const ke = k * k; // accelerate
          warhead.position.lerpVectors(from0, to0, ke); warhead.rotation.x += dt * 8;
          trail.position.copy(warhead.position).addScaledVector(UP, 0.9);
          trail.scale.set(0.5, 1.6 + (1 - k) * 2.0, 0.5);
          (trail.material as THREE.SpriteMaterial).opacity = 0.5 * Math.min(1, k * 2);
        } else if (elapsed >= tDet && !detonated) {
          detonated = true; warhead.visible = false; (trail.material as THREE.SpriteMaterial).opacity = 0;
          onAudio("nuke_blast", { intensity: 1 });
        }

        // detonation flash + mushroom cloud + shockwave ring over the BLOOM phase
        if (elapsed >= tDet) {
          const d2 = elapsed - tDet;
          const fk = Math.min(1, d2 / 0.45);
          (flash.material as THREE.SpriteMaterial).opacity = Math.sin(fk * Math.PI) * 1.0;
          flash.scale.setScalar(0.1 + fk * 11);

          const gk = Math.min(1, d2 / BLOOM);
          for (const sp of puffs) {
            const ud = sp.userData as { ring: boolean; ang: number; r: number; yoff: number };
            (sp.material as THREE.SpriteMaterial).opacity = Math.sin(Math.min(1, gk * 1.25) * Math.PI) * 0.92;
            if (ud.ring) { // billowing cap, climbing as it grows
              const rr = ud.r * gk;
              sp.position.set(Math.cos(ud.ang) * rr, 4.8 * gk + ud.yoff + Math.sin(ud.ang * 2) * 0.4, Math.sin(ud.ang) * rr);
              sp.scale.setScalar(1.6 + gk * 2.0);
            } else { // rising stem
              sp.position.set(Math.cos(ud.ang) * 0.45, (0.5 + ud.yoff * 4.4) * gk, Math.sin(ud.ang) * 0.45);
              sp.scale.setScalar(1.0 + gk * 0.9);
            }
          }
          // ground shockwave: a bright ring scouring outward, fading as it widens
          const rk = Math.min(1, d2 / 1.1);
          const rs = 0.5 + rk * Math.max(state.width, state.height) * 0.9;
          ring.scale.set(rs, rs, rs);
          (ring.material as THREE.MeshBasicMaterial).opacity = 0.85 * (1 - rk);
        }

        // camera: walk the shot list (smoothstep within each shot) + post-blast shake
        let acc = 0, idx = 0;
        for (; idx < shots.length; idx++) { if (elapsed < acc + shots[idx].dur) break; acc += shots[idx].dur; }
        if (idx >= shots.length) { finish(); return false; }
        const sh = shots[idx];
        const local = (elapsed - acc) / sh.dur;
        const e = local * local * (3 - 2 * local);
        this.camera.position.lerpVectors(sh.from, sh.to, e);
        // screen shake: a hard kick at detonation that decays across the bloom
        const shake = detonated ? 0.42 * Math.max(0, 1 - (elapsed - tDet) / 1.6) : 0;
        if (shake > 0) {
          const tt = elapsed * 46;
          this.camera.position.x += Math.sin(tt) * shake;
          this.camera.position.y += Math.sin(tt * 1.7 + 1.3) * shake;
          this.camera.position.z += Math.cos(tt * 1.3) * shake * 0.6;
        }
        tmpLook.lerpVectors(sh.lookFrom, sh.lookTo, e);
        this.camera.lookAt(tmpLook);
        if (idx !== lastShot) { lastShot = idx; if (idx === 1) onAudio("killcam_whoosh", { i: 0 }); }

        // bloom punches at the flash then eases off; exposure spikes white at detonation
        // and eases back to base across the RETURN shot so we hand off a fully-lit board.
        if (detonated) {
          const fade = Math.max(0, 1 - (elapsed - tDet) / BLOOM);
          this.bloom.strength = bloomBase + 0.5 * fade * fade;
          const spike = Math.max(0, 1 - (elapsed - tDet) / 0.5); // bright white flash kick, 1→0
          const ret = idx === shots.length - 1 ? e : 0;          // smoothstep of the return shot
          // Mood: smoke sits slightly crushed (0.78×), easing back to full (1.0×) on the
          // return shot; the flash adds a bright white spike on top at the detonation.
          const mood = 0.78 + 0.22 * ret;
          this.renderer.toneMappingExposure = expBase * (mood + 1.8 * spike * spike);
        }
        return true;
      },
      // normal completion calls finish() itself; dispose is a teardown safety net (an
      // external cancel must NOT re-fire onComplete).
      dispose: () => teardown(),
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

  // --- Killcam: cinematic elimination cutscene ------------------------------

  /** True while a killcam owns the camera — the App suppresses input/highlights then. */
  killcamRunning(): boolean { return this.killcamActive; }

  /** Hard-stop any in-flight killcam (used on leave/kick): restores camera + bloom and
   *  tears down the overlay. Safe to call when nothing is running. */
  cancelKillcam(): void { if (this.killcamCleanup) { this.killcamCleanup(); this.killcamCleanup = null; } }

  nukeRunning(): boolean { return this.nukeActive; }

  /** Hard-stop any in-flight nuke cutscene (used on leave/kick/rematch): restores camera
   *  + bloom + exposure and tears down the set-piece. Safe to call when nothing runs. */
  cancelNuke(): void { if (this.nukeCleanup) { this.nukeCleanup(); this.nukeCleanup = null; } }

  /** Stage a multi-shot cutscene when an enemy's LAST piece is destroyed: a side-above
   *  hero push-in → top-down orbit → extreme close-up that fills the screen, then a smooth
   *  return to the resting camera. Adds a colour-keyed death set-piece, letterbox bars
   *  and a victim banner. OWNS the camera + bloom + tone-map exposure for its duration and
   *  restores all three. Calls onComplete once the camera has settled back (the App then
   *  shows the results screen / win-lose fanfare). */
  startKillcam(plan: KillcamPlan, onComplete: () => void, onAudio: AudioCb): void {
    // Cancel any in-flight killcam so a rapid second elimination can't double-drive the
    // camera or leak its overlay.
    if (this.killcamCleanup) { this.killcamCleanup(); this.killcamCleanup = null; }

    const state = this.state;
    if (!state) { onComplete(); return; }

    const victim = new THREE.Color(plan.color);
    const elev = state.tiles[plan.y * state.width + plan.x]?.elevation ?? 0;
    const D = new THREE.Vector3(this.worldX(plan.x), this.tileTopY(elev), this.worldZ(plan.y));

    // Framing basis: `dir` points from board centre out to the death tile (the hero shot
    // comes from "outside" looking in); `side` is the horizontal perpendicular we truck
    // across for the close-up.
    const dir = new THREE.Vector3(D.x, 0, D.z);
    if (dir.lengthSq() < 0.4) dir.set(0, 0, 1); else dir.normalize();
    const side = new THREE.Vector3(-dir.z, 0, dir.x);
    const UP = new THREE.Vector3(0, 1, 0);
    const at = (a: number, b: number, c: number) =>
      D.clone().addScaledVector(dir, a).addScaledVector(side, b).addScaledVector(UP, c);
    const a0 = Math.atan2(dir.z, dir.x);
    const orbit = (ang: number, r: number, h: number) =>
      D.clone().add(new THREE.Vector3(Math.cos(ang) * r, h, Math.sin(ang) * r));

    interface Shot { from: THREE.Vector3; to: THREE.Vector3; lookFrom: THREE.Vector3; lookTo: THREE.Vector3; dur: number; shake: number }
    const savedPos = this.camera.position.clone();
    const hold = plan.finalBlow ? 0.55 : 0.0; // linger a beat on the match-ending blow
    // All shots look DOWN at the tile (a ~30-40° "side-above" pitch) so the board fills
    // the frame rather than the (very bright) skybox horizon.
    const shots: Shot[] = [
      { // 1 — side-above hero push-in toward the rising pillar
        from: at(3.4, 0.4, 2.4), to: at(1.9, 0.2, 1.7),
        lookFrom: D.clone().addScaledVector(UP, 0.25), lookTo: D.clone().addScaledVector(UP, 0.2),
        dur: 1.05, shake: 0.012 },
      { // 2 — high orbit looking straight down as the spectacle blooms
        from: orbit(a0 + 0.4, 2.2, 4.0), to: orbit(a0 + 1.15, 2.0, 3.6),
        lookFrom: D.clone().addScaledVector(UP, 0.1), lookTo: D.clone().addScaledVector(UP, 0.2),
        dur: 1.0, shake: 0.006 },
      { // 3 — EXTREME close-up: truck across at a slight high angle so the tile fills the frame
        from: at(0.4, 1.35, 1.15), to: at(0.4, -1.35, 1.05),
        lookFrom: D.clone().addScaledVector(UP, 0.18), lookTo: D.clone().addScaledVector(UP, 0.12),
        dur: 1.0 + hold, shake: 0.02 },
      { // 4 — smooth return to the resting camera (no cut)
        from: at(0.4, -1.35, 1.05), to: savedPos,
        lookFrom: D.clone().addScaledVector(UP, 0.12), lookTo: new THREE.Vector3(0, 0, 0),
        dur: 0.85, shake: 0 },
    ];
    const total = shots.reduce((s, sh) => s + sh.dur, 0);

    // --- DOM overlay: letterbox bars + victim banner + impact flash ---
    const overlay = document.createElement("div");
    overlay.className = "killcam";
    overlay.style.setProperty("--kc", plan.color);
    const flash = document.createElement("div"); flash.className = "kc-flash";
    const barTop = document.createElement("div"); barTop.className = "kc-bar kc-top";
    const barBottom = document.createElement("div"); barBottom.className = "kc-bar kc-bottom";
    const title = document.createElement("div"); title.className = "kc-title";
    const kicker = document.createElement("div"); kicker.className = "kc-kicker";
    kicker.textContent = plan.finalBlow ? "FINAL BLOW" : "ELIMINATED";
    const who = document.createElement("div"); who.className = "kc-name"; who.textContent = plan.victimName;
    const by = document.createElement("div"); by.className = "kc-by";
    by.textContent = `${plan.finalBlow ? "victory" : "taken down"} — ${plan.killerName}`;
    title.append(kicker, who, by);
    overlay.append(flash, barTop, barBottom, title);
    document.body.append(overlay);
    requestAnimationFrame(() => {
      overlay.classList.add("kc-on");        // bars slide in
      flash.classList.add("kc-fire");         // impact flash pops...
      requestAnimationFrame(() => flash.classList.remove("kc-fire")); // ...then fades
    });
    const titleTimer = window.setTimeout(() => overlay.classList.add("kc-show-title"), Math.round(shots[0].dur * 1000));

    // --- death set-piece in the victim's colour ---
    this.spawnKillcamSpectacle(D, victim, plan.finalBlow);
    for (const d of plan.debris) {
      const e2 = state.tiles[d.y * state.width + d.x]?.elevation ?? 0;
      this.spawnShockwave(d.x, d.y, d.color);
      this.spawnTilePuff(this.worldX(d.x), this.worldZ(d.y), this.tileTopY(e2) + 0.05, new THREE.Color(d.color).getHex(), 1.6);
    }

    // --- camera + bloom + exposure takeover ---
    // Two levers, tuned together:
    //  • exposure crush (EXP_FLOOR) → darkens the whole frame to a moody, near-resting
    //    brightness so the close/low angles read cinematic, not pale.
    //  • bloom stays near BASE — a big boost spreads the bright board reflections into a
    //    white wash; the additive spectacle is bright enough to bloom hard on its own, so
    //    against the crushed-down board it pops white-hot exactly where we want it.
    this.killcamActive = true;
    const bloomBase = this.bloom.strength;
    const expBase = this.renderer.toneMappingExposure;
    const EXP_FLOOR = 0.5;
    onAudio(plan.finalBlow ? "killcam_final" : "killcam_hit", { intensity: plan.finalBlow ? 1 : 0.7 });

    let elapsed = 0;
    let lastShot = -1;
    const tmpLook = new THREE.Vector3();
    // teardown = restore camera/bloom + remove overlay (idempotent, no onComplete);
    // finish = teardown + fire onComplete exactly once. cancelKillcam() runs teardown
    // alone so a mid-cutscene leave doesn't surface the results screen.
    let torn = false, finished = false;
    const teardown = () => {
      if (torn) return; torn = true;
      window.clearTimeout(titleTimer);
      this.camera.position.copy(savedPos);
      this.camera.lookAt(0, 0, 0);
      this.bloom.strength = bloomBase;
      this.renderer.toneMappingExposure = expBase;
      this.killcamActive = false;
      overlay.classList.remove("kc-on", "kc-show-title");
      window.setTimeout(() => overlay.remove(), 460); // let the bars slide back out
      if (this.killcamCleanup === teardown) this.killcamCleanup = null;
    };
    const finish = () => { if (finished) return; finished = true; teardown(); onComplete(); };
    this.killcamCleanup = teardown;

    this.effects.push({
      update: (dt) => {
        if (!this.killcamActive) return false; // externally cancelled (teardown ran)
        elapsed += dt;
        let acc = 0, idx = 0;
        for (; idx < shots.length; idx++) { if (elapsed < acc + shots[idx].dur) break; acc += shots[idx].dur; }
        if (idx >= shots.length) { finish(); return false; }
        const sh = shots[idx];
        const local = (elapsed - acc) / sh.dur;
        const e = local * local * (3 - 2 * local); // smoothstep drift
        this.camera.position.lerpVectors(sh.from, sh.to, e);
        if (sh.shake > 0) {
          const tt = elapsed * 38;
          this.camera.position.x += Math.sin(tt) * sh.shake;
          this.camera.position.y += Math.sin(tt * 1.7 + 1.3) * sh.shake;
        }
        tmpLook.lerpVectors(sh.lookFrom, sh.lookTo, e);
        this.camera.lookAt(tmpLook);
        if (idx !== lastShot) { lastShot = idx; if (idx > 0 && idx < shots.length - 1) onAudio("killcam_whoosh", { i: idx }); }
        // bloom envelope: a small restrained punch at impact, easing back across the cutscene.
        const g = 1 - Math.min(1, elapsed / total);
        this.bloom.strength = bloomBase + (plan.finalBlow ? 0.25 : 0.15) * g * g;
        // exposure: snap-darken at the kill, then ease back to normal across the RETURN
        // shot so we hand the resting camera a fully-lit board.
        const ret = idx === shots.length - 1 ? e : 0; // smoothstep of the return shot
        this.renderer.toneMappingExposure = expBase * (EXP_FLOOR + (1 - EXP_FLOOR) * ret);
        return true;
      },
      // normal completion calls finish() itself; dispose is just a teardown safety net
      // (an external cancel must NOT re-fire onComplete).
      dispose: () => teardown(),
    });
  }

  /** A vertical light pillar + flash sphere + halo ring + ember burst at a death tile,
   *  all in the victim's colour. Pushed to this.effects (self-expiring + self-cleaning). */
  private spawnKillcamSpectacle(D: THREE.Vector3, color: THREE.Color, big: boolean): void {
    const H = big ? 6.5 : 4.8;
    const pillarGeo = new THREE.CylinderGeometry(0.10, 0.5, H, 28, 1, true);
    pillarGeo.translate(0, H / 2, 0);
    const pillarMat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide });
    const pillar = new THREE.Mesh(pillarGeo, pillarMat);
    pillar.position.copy(D); pillar.renderOrder = 7;
    this.scene.add(pillar);

    const flashGeo = new THREE.SphereGeometry(0.5, 24, 16);
    const flashMat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.95, depthWrite: false, blending: THREE.AdditiveBlending });
    const flash = new THREE.Mesh(flashGeo, flashMat);
    flash.position.copy(D); flash.position.y += 0.25; flash.renderOrder = 7;
    this.scene.add(flash);

    const haloGeo = new THREE.RingGeometry(0.2, 0.34, 48);
    const haloMat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.9, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide });
    const halo = new THREE.Mesh(haloGeo, haloMat);
    halo.rotation.x = -Math.PI / 2; halo.position.copy(D); halo.position.y += 0.06; halo.renderOrder = 6;
    this.scene.add(halo);

    const COUNT = big ? 60 : 38;
    const pos = new Float32Array(COUNT * 3);
    const vel = new Float32Array(COUNT * 3);
    for (let i = 0; i < COUNT; i++) {
      pos[i * 3] = D.x; pos[i * 3 + 1] = D.y + 0.2; pos[i * 3 + 2] = D.z;
      const ang = Math.random() * Math.PI * 2;
      const spd = 0.4 + Math.random() * 1.6;
      vel[i * 3] = Math.cos(ang) * spd;
      vel[i * 3 + 1] = 2.6 + Math.random() * 4.2;
      vel[i * 3 + 2] = Math.sin(ang) * spd;
    }
    const pGeo = new THREE.BufferGeometry();
    pGeo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    const pMat = new THREE.PointsMaterial({ size: 0.2, map: this.glowTex, color, transparent: true, opacity: 1, depthWrite: false, blending: THREE.AdditiveBlending, sizeAttenuation: true });
    const pts = new THREE.Points(pGeo, pMat); pts.renderOrder = 7;
    this.scene.add(pts);

    const LIFE = big ? 3.2 : 2.6; let life = 0;
    this.effects.push({
      update: (dt) => {
        life += dt; const k = Math.min(1, life / LIFE);
        const grow = Math.min(1, life / 0.18);
        pillarMat.opacity = (1 - k) * 0.85 * grow;
        pillar.scale.set(1 + k * 0.2, 0.4 + grow * 0.6 + k * 0.5, 1 + k * 0.2);
        pillar.rotation.y += dt * 0.8;
        const fk = Math.min(1, life / 0.4);
        flash.scale.setScalar(1 + fk * 5); flashMat.opacity = 0.95 * (1 - fk);
        const hk = Math.min(1, life / 0.7);
        const hs = 0.5 + hk * (big ? 9 : 6); halo.scale.set(hs, hs, hs); haloMat.opacity = 0.9 * (1 - hk);
        const arr = pGeo.attributes.position.array as Float32Array;
        for (let i = 0; i < COUNT; i++) {
          vel[i * 3 + 1] -= 4.2 * dt;
          arr[i * 3] += vel[i * 3] * dt; arr[i * 3 + 1] += vel[i * 3 + 1] * dt; arr[i * 3 + 2] += vel[i * 3 + 2] * dt;
        }
        pGeo.attributes.position.needsUpdate = true;
        pMat.opacity = 1 - k; pMat.size = 0.2 * (1 - 0.5 * k);
        return life < LIFE;
      },
      dispose: () => {
        this.scene.remove(pillar); pillarGeo.dispose(); pillarMat.dispose();
        this.scene.remove(flash); flashGeo.dispose(); flashMat.dispose();
        this.scene.remove(halo); haloGeo.dispose(); haloMat.dispose();
        this.scene.remove(pts); pGeo.dispose(); pMat.dispose();
      },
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
  /** EMP-disabled idle: two jagged electric bolts spiral down the piece, regenerated each
   *  "zap" (so the shape is stable within a zap, not per-frame chaos) with a sharp flash →
   *  decay envelope, plus a fast micro-flicker. Reads as a coherent powered-down arc. */
  private animateSparks(pv: PieceView, t: number): void {
    const pos = pv.sparks.geometry.attributes.position as THREE.BufferAttribute;
    const arr = pos.array as Float32Array;
    const SEG = 8;          // segments per bolt
    const BOLTS = 2;
    const ZAP_HZ = 1.7;
    const zap = Math.floor(t * ZAP_HZ);
    const within = t * ZAP_HZ - zap;                 // 0..1 across this zap
    // hash: stable per (zap, index), changes each zap → bolt re-forms on every discharge.
    const hash = (n: number) => { const s = Math.sin(n * 127.1 + zap * 311.7) * 43758.5453; return s - Math.floor(s); };
    let w = 0;
    for (let b = 0; b < BOLTS; b++) {
      let px = (hash(b * 3) - 0.5) * 0.1, py = 0.46, pz = (hash(b * 3 + 1) - 0.5) * 0.1;
      const baseA = hash(b * 5) * Math.PI * 2 + b * Math.PI;
      for (let s = 0; s < SEG; s++) {
        const fy = 0.46 - ((s + 1) / SEG) * 0.5;       // spiral from the top down past the base
        const ang = baseA + (s + 1) * 1.15 + (hash(b * 17 + s) - 0.5) * 1.6;
        const rad = 0.30 + hash(b * 31 + s) * 0.13;
        const nx = Math.cos(ang) * rad, nz = Math.sin(ang) * rad;
        arr[w++] = px; arr[w++] = py; arr[w++] = pz;
        arr[w++] = nx; arr[w++] = fy; arr[w++] = nz;
        px = nx; py = fy; pz = nz;
      }
    }
    pos.needsUpdate = true;
    // Sharp flash at each zap onset, decaying, with a fast crackle flicker between.
    const env = Math.max(0.12, 1 - within * 1.3);
    const flicker = 0.7 + 0.3 * Math.sin(t * 55);
    const mat = pv.sparks.material as THREE.LineBasicMaterial;
    mat.opacity = env * flicker;
    pv.sparks.visible = true;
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
      // A piece is a valid source if it carries ANYTHING worth taking — consumables (own
      // inventory or the public carry-orb count) OR a visible permanent upgrade. Without
      // the permanent-cue check, observers (who can't see enemy inventories) miss pieces
      // that carry only permanents and the animation silently no-ops for them (bug 5).
      const sources = prevState.pieces.filter(
        (p) =>
          area.has(p.x + "," + p.y) &&
          p.id !== pa.pieceId &&
          (isLearn ? this.clientAllied(prevState, p.owner, pa.player) : !this.clientAllied(prevState, p.owner, pa.player)) &&
          this.pieceCarriesPower(p),
      );
      if (!sources.length) return false;
      this.startPilferLearnEffect(caster, sources, onComplete, onAudio);
      return true;
    }

    if (baseId === "beneficiary") {
      const caster = prevState.pieces.find((p) => p.id === pa.pieceId);
      if (!caster) return false;
      // Consolidates the whole squad — own pieces AND teammates in teams mode.
      const allies = prevState.pieces.filter((p) => p.id !== pa.pieceId && this.clientAllied(prevState, p.owner, pa.player));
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
      const spawnEv = events.find((e) => e.type === "orbsSpawned");
      const dests = spawnEv && spawnEv.type === "orbsSpawned" ? spawnEv.positions : [];
      if (!prevState.orbs.length && !dests.length) return false;
      this.startOrbicRehashEffect(prevState, dests, onComplete, onAudio);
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
    const cinematicKilled = this.cinematicKilled; // local ref (effect callbacks rebind `this`)
    const tileMeshesRef = this.tileMeshes;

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

    // === Acid crater overlays — irregular void holes burnt into the tile surface ===
    const CRATER_VS = `varying vec2 vUv; void main(){vUv=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);}`;
    const CRATER_FS = `
      varying vec2 vUv;
      uniform float uForm;
      uniform float uSeed;
      float hash(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
      float noise(vec2 p){
        vec2 i=floor(p);vec2 f=fract(p);
        f=f*f*(3.0-2.0*f);
        return mix(mix(hash(i),hash(i+vec2(1,0)),f.x),mix(hash(i+vec2(0,1)),hash(i+vec2(1,1)),f.x),f.y);
      }
      void main(){
        vec2 uv=vUv*2.0-1.0;
        float dist=length(uv);
        if(dist>1.06)discard;
        float angle=atan(uv.y,uv.x);
        float n1=noise(vec2(cos(angle)*2.9+uSeed,     sin(angle)*2.9+uSeed*0.8));
        float n2=noise(vec2(cos(angle*2.3)*5.2+uSeed*0.6, sin(angle*2.1)*5.2));
        float n3=noise(vec2(cos(angle*4.2)*8.6+uSeed*1.4, sin(angle*3.9)*8.6));
        float n4=noise(vec2(cos(angle*7.1)*13.0,          sin(angle*6.8)*13.0+uSeed*2.1));
        float edgeMod=0.50+0.23*n1+0.14*n2+0.09*n3+0.04*n4;
        float craterR=uForm*edgeMod*0.93;
        float edge=smoothstep(craterR+0.05,craterR-0.028,dist);
        if(edge<0.004)discard;
        float tC=clamp(dist/max(craterR,0.001),0.0,1.0);
        vec3 col=mix(vec3(0.0),vec3(0.06,0.013,0.001),pow(tC,2.8));
        float ring=smoothstep(craterR*0.70,craterR*0.83,dist)*smoothstep(craterR+0.012,craterR-0.018,dist);
        col+=vec3(0.22,0.07,0.01)*ring*(1.0-uForm*0.4);
        gl_FragColor=vec4(col,edge*0.97);
      }
    `;
    type AcidTM = { topMat: THREE.MeshStandardMaterial };
    const acidTileData  = pieces.map((pc) => {
      const m = tileMeshesRef.find((tm) => { const ud = tm.userData as { x: number; y: number }; return ud.x === pc.x && ud.y === pc.y; });
      return m ? m.userData as AcidTM : null;
    });
    const origTileColors = acidTileData.map((d) => d?.topMat?.color?.clone() ?? null);
    const CHARRED_COL = new THREE.Color(0x080402);
    const craterMeshes: THREE.Mesh[] = [];
    const craterMats: THREE.ShaderMaterial[] = [];
    for (let i = 0; i < pieces.length; i++) {
      const pos = toWorld(pieces[i]); // y = tileTopY(elev) + 0.2
      const geo = new THREE.PlaneGeometry(1.0, 1.0);
      const mat = new THREE.ShaderMaterial({
        uniforms: { uForm: { value: 0.0 }, uSeed: { value: Math.random() * 13.0 } },
        vertexShader: CRATER_VS, fragmentShader: CRATER_FS,
        transparent: true, depthWrite: false, side: THREE.DoubleSide,
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.rotation.x = -Math.PI / 2;
      mesh.position.set(pos.x, pos.y - 0.2 + 0.016, pos.z);
      mesh.renderOrder = 5;
      scene.add(mesh);
      craterMeshes.push(mesh); craterMats.push(mat);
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
            for (const pc of pieces) cinematicKilled.add(pc.id); // suppress the re-dissolve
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
        // Crater eats into the tile surface; top face chars dark as the hole grows
        for (const mat of craterMats) mat.uniforms.uForm.value = Math.min(1.0, p / 0.42);
        for (let i = 0; i < acidTileData.length; i++) {
          const d = acidTileData[i]; if (!d?.topMat || !origTileColors[i]) continue;
          d.topMat.color.lerpColors(origTileColors[i]!, CHARRED_COL, Math.min(1.0, p * 2.4));
        }
        if (p >= 1) { setTimeout(onComplete, 40); return false; }
        return true;
      },
      dispose() {
        for (let i = 0; i < pvs.length; i++) {
          const pv = pvs[i]; if (!pv) continue;
          // These pieces are dead (the void replaces them) — leave them HIDDEN so they
          // don't flash back before syncPieces removes them. Reset glow only as a safety.
          pv.group.visible = cinematicKilled.has(pieces[i].id) ? false : true;
          pv.group.position.copy(basePos[i]);
          pv.target.copy(basePos[i]);
          pv.glowMat.emissive.setHex(0x000000);
          pv.glowMat.emissiveIntensity = 0;
        }
        bubbles.forEach((bd) => { bd.mesh.geometry.dispose(); scene.remove(bd.mesh); bd.mat.dispose(); });
        pops.forEach((s) => scene.remove(s));
        popMats.forEach((m) => m.dispose());
        craterMeshes.forEach((m) => { scene.remove(m); m.geometry.dispose(); });
        craterMats.forEach((m) => m.dispose());
        for (let i = 0; i < acidTileData.length; i++) {
          const d = acidTileData[i];
          if (d?.topMat && origTileColors[i]) d.topMat.color.copy(origTileColors[i]!);
        }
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

  // --- Burnt husks: charred replicas of the piece that died here -------------

  /** A blackened, slightly slumped replica of the current piece style — the husk left
   *  after a piece burns in lava. Its single charred material (returned via
   *  userData.emberMat) carries an emissive ember the cool-down fades molten → black. */
  private makeBurntPiece(): THREE.Object3D {
    const g = new THREE.Group();
    // Glossy black obsidian: low-ish roughness + envMap sheen so it catches the skybox
    // as sharp highlights (reads as volcanic glass, not a flat black disc). The ember
    // (emissive) is driven molten→black by the cool-down.
    const charMat = new THREE.MeshStandardMaterial({
      color: 0x0b0a11, metalness: 0.55, roughness: 0.24,
      emissive: new THREE.Color(0x000000), emissiveIntensity: 0, envMapIntensity: 1.35,
    });
    if (this.pieceStyle === "crystal") {
      const shell = new THREE.Mesh(this.crystalShellGeo, charMat);
      shell.scale.set(0.92, 0.74, 0.92); // slumped — the gem cracked + collapsed
      shell.position.y = 0.42;           // rest the fallen crystal on the tile
      g.add(shell);
    } else if (this.pieceStyle === "totem") {
      const body = new THREE.Mesh(this.totemBodyGeo, charMat);
      body.scale.set(1.0, 0.84, 1.0);    // sagged monolith
      const cap = new THREE.Mesh(this.totemCapGeo, charMat);
      cap.scale.setScalar(0.9);
      g.add(body, cap);
    } else {
      const body = new THREE.Mesh(this.coinBodyGeo, charMat);
      const tier = new THREE.Mesh(this.coinTierGeo, charMat);
      tier.position.y = 0.085;
      body.add(tier);
      g.add(body);
    }
    // Craggy obsidian shards jutting up from the husk — breaks the flat silhouette so it
    // has real depth from the top-down camera (no more "black circle").
    const shards = 5 + ((Math.random() * 3) | 0);
    for (let i = 0; i < shards; i++) {
      const shard = new THREE.Mesh(this.makeObsidianGeo(), charMat);
      const a = (i / shards) * Math.PI * 2 + Math.random() * 0.8;
      const r = 0.05 + Math.random() * 0.18;
      shard.position.set(Math.cos(a) * r, 0.12 + Math.random() * 0.18, Math.sin(a) * r);
      shard.scale.set(0.32 + Math.random() * 0.5, 0.5 + Math.random() * 0.8, 0.32 + Math.random() * 0.5);
      shard.rotation.set(Math.random() * 1.2, Math.random() * Math.PI * 2, Math.random() * 1.2);
      g.add(shard);
    }
    // A little random lean + squash so the husks read as melted, not minted.
    g.rotation.x = (Math.random() - 0.5) * 0.22;
    g.rotation.z = (Math.random() - 0.5) * 0.22;
    g.scale.set(0.92, 0.82, 0.92);
    g.traverse((c) => { (c as THREE.Mesh).castShadow = true; });
    g.userData.emberMat = charMat;
    return g;
  }

  /** Drive a husk's ember by hotness `h` (0 = dead-black char, 1 = molten orange). */
  private setHuskEmber(mat: THREE.MeshStandardMaterial, h: number): void {
    const k = Math.max(0, Math.min(1, h));
    mat.emissive.setRGB(1.0 * k, 0.26 * k, 0.03 * k);
    mat.emissiveIntensity = 1.7 * k;
    mat.color.setRGB(0.04 + 0.16 * k, 0.04 + 0.04 * k, 0.045); // warms slightly while hot
  }

  /** Lava expired on this tile: instead of snapping to ash, glow hot and cool over ~3s —
   *  the tile material lerps lava → scorched while the husk's ember dies out. */
  private startScorchCooldown(
    mesh: THREE.Mesh,
    topStd: THREE.MeshStandardMaterial | null,
    sideStd: THREE.MeshStandardMaterial | null,
    key: string,
  ): void {
    this.scorchCooling.add(key);
    const ud = mesh.userData as { topMat: { color: THREE.Color }; sideMat: { color: THREE.Color } };
    const top = ud.topMat, side = ud.sideMat;
    const fromTop = new THREE.Color(0xff5a2a), toTop = new THREE.Color(0x7a7060);
    const fromEmis = new THREE.Color(0xff2200), toEmis = new THREE.Color(0x1a0800);
    const fromSide = new THREE.Color(0x2c0d03), toSide = new THREE.Color(0x3e3830);
    // Snap to the molten start so the cool-down begins from full heat.
    top.color.copy(fromTop);
    if (topStd) { topStd.emissive.copy(fromEmis); topStd.emissiveIntensity = 1.5; topStd.roughness = 0.55; topStd.metalness = 0.0; }
    side.color.copy(fromSide);
    if (sideStd) sideStd.roughness = 0.85;
    const ember = this.obsidianPool.get(key)?.userData.emberMat as THREE.MeshStandardMaterial | undefined;
    if (ember) this.setHuskEmber(ember, 1);
    // Rising smoke wisps so the cooling reads as a soft, pretty exhale of heat.
    const ci = key.indexOf(","); const tx = +key.slice(0, ci), ty = +key.slice(ci + 1);
    const wx = this.worldX(tx), wz = this.worldZ(ty), wy = this.tileTopAt(tx, ty);
    const smoke: THREE.Sprite[] = [], smokeMat: THREE.SpriteMaterial[] = [], smokeVX: number[] = [], smokeVZ: number[] = [], smokeSeed: number[] = [];
    for (let i = 0; i < 5; i++) {
      const m = new THREE.SpriteMaterial({ map: this.glowTex, color: new THREE.Color(0x4a4640), transparent: true, opacity: 0, depthWrite: false, blending: THREE.NormalBlending });
      const s = new THREE.Sprite(m);
      s.position.set(wx + (Math.random() - 0.5) * 0.5, wy + 0.1 + Math.random() * 0.1, wz + (Math.random() - 0.5) * 0.5);
      s.scale.setScalar(0.3);
      this.scene.add(s);
      smoke.push(s); smokeMat.push(m); smokeVX.push((Math.random() - 0.5) * 0.12); smokeVZ.push((Math.random() - 0.5) * 0.12); smokeSeed.push(Math.random() * 6.28);
    }
    // Charred scorch decal — a dark ring that expands outward from the tile center
    // as the lava dies, then fades. Sells the "surface just burned" moment.
    const scorchDecalGeo = new THREE.PlaneGeometry(TILE * 1.35, TILE * 1.35);
    scorchDecalGeo.rotateX(-Math.PI / 2);
    const scorchDecalMat = new THREE.MeshBasicMaterial({
      color: 0x0d0b09, transparent: true, opacity: 0, depthWrite: false,
      blending: THREE.NormalBlending,
    });
    const scorchDecal = new THREE.Mesh(scorchDecalGeo, scorchDecalMat);
    scorchDecal.position.set(wx, wy + 0.015, wz);
    scorchDecal.scale.setScalar(0);
    scorchDecal.renderOrder = 2;
    this.scene.add(scorchDecal);

    const DUR = 3.0; let t = 0;
    this.effects.push({
      update: (dt) => {
        t += dt;
        const p = Math.min(t / DUR, 1);
        const e = p * p * (3 - 2 * p); // smoothstep
        top.color.lerpColors(fromTop, toTop, e);
        if (topStd) {
          topStd.emissive.lerpColors(fromEmis, toEmis, e);
          topStd.emissiveIntensity = 1.5 + (0.2 - 1.5) * e;
          topStd.roughness = 0.55 + (0.94 - 0.55) * e;
          topStd.metalness = 0.0 + (0.03 - 0.0) * e;
        }
        side.color.lerpColors(fromSide, toSide, e);
        if (ember) this.setHuskEmber(ember, 1 - e);
        // Smoke rises, drifts and swells while fading — densest early (hottest), gone by the end.
        for (let i = 0; i < smoke.length; i++) {
          const s = smoke[i];
          s.position.x += (smokeVX[i] + Math.sin(t * 1.5 + smokeSeed[i]) * 0.05) * dt;
          s.position.z += (smokeVZ[i] + Math.cos(t * 1.3 + smokeSeed[i]) * 0.05) * dt;
          s.position.y += (0.35 + i * 0.04) * dt;
          s.scale.setScalar(0.3 + p * 0.9);
          smokeMat[i].opacity = Math.sin(Math.min(1, p * 1.1) * Math.PI) * 0.32;
        }
        // Decal: expand in the first 25% then fade the rest.
        scorchDecal.scale.setScalar(Math.min(1, p / 0.25));
        scorchDecalMat.opacity = p < 0.25 ? p / 0.25 * 0.55 : Math.max(0, 0.55 * (1 - (p - 0.25) / 0.75));
        return p < 1;
      },
      dispose: () => {
        this.scorchCooling.delete(key);
        top.color.copy(toTop);
        if (topStd) { topStd.emissive.copy(toEmis); topStd.emissiveIntensity = 0.2; topStd.roughness = 0.94; topStd.metalness = 0.03; }
        side.color.copy(toSide);
        if (sideStd) sideStd.roughness = 0.96;
        if (ember) this.setHuskEmber(ember, 0);
        smoke.forEach((s) => this.scene.remove(s));
        smokeMat.forEach((m) => m.dispose());
        this.scene.remove(scorchDecal);
        scorchDecalGeo.dispose(); scorchDecalMat.dispose();
      },
    });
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

    const showLavaFxFn = this.showLavaFx.bind(this);
    const lavaPoolRef  = this.lavaPool;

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
    // Capture body materials + their colours so the piece heats orange then chars to black.
    const ORANGE_COL = new THREE.Color(0xff5500);
    const BLACK = new THREE.Color(0x07060a);
    const capBodyMat  = capPVs.map((pv) => pv ? (pv.body.material as THREE.MeshStandardMaterial) : null);
    const capBodyOrig = capBodyMat.map((m) => m && m.color ? m.color.clone() : null);
    // The lava already destroys these on-screen — suppress the post-state capture dissolve.
    for (const c of lavaCaps) this.cinematicKilled.add(c.id);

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
            // Start lava FX shader (caustics + heat haze) now so it ramps up with the animation.
            for (const lt of lavaTiles) {
              showLavaFxFn(lt.x, lt.y);
              const fe = lavaPoolRef.get(lt.x + "," + lt.y);
              if (fe) fe.form = 0;
            }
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

        // Pieces sink into the rising lava, CHARRING black as they burn off (the team
        // glow flares molten then dies; the body darkens to obsidian as it goes under).
        for (let i = 0; i < lavaCaps.length; i++) {
          const pv = capPVs[i]; if (!pv) continue;
          const sinkP  = Math.min(cpEase * 1.7, 1);
          const scale  = Math.max(0, 1 - sinkP * 1.05);
          const sinkY  = capInitPos[i].y - sinkP * 0.42;
          pv.group.scale.setScalar(scale);
          pv.group.position.set(capInitPos[i].x, sinkY, capInitPos[i].z);
          pv.target.set(capInitPos[i].x, sinkY, capInitPos[i].z);
          // Burn-off: body heats original → orange (first 35%) then chars orange → black.
          const bm = capBodyMat[i], bo = capBodyOrig[i];
          if (bm && bo) {
            const orangeP = Math.min(1, sinkP / 0.35);
            const blackP  = Math.max(0, (sinkP - 0.35) / 0.65);
            if (blackP > 0) bm.color.lerpColors(ORANGE_COL, BLACK, Math.min(1, blackP * 1.3));
            else            bm.color.lerpColors(bo, ORANGE_COL, orangeP);
          }
          const flare = Math.sin(Math.min(1, sinkP * 1.3) * Math.PI);
          pv.glowMat.emissive.setRGB(1.0, 0.35 * (1 - sinkP), 0.04 * (1 - sinkP));
          pv.glowMat.emissiveIntensity = Math.max(0, 0.85 + flare * 2.8) * (1 - sinkP * 0.9);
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
          // Leave the consumed pieces HIDDEN (they're dead — syncPieces removes them); don't
          // pop them back to full size for a frame before the void/scorch takes over.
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
      // Deploy: the pods unfold OUTWARD from beside the piece and ignite — a smooth,
      // confident extension (ease-out), staggered L→R, with a cyan thrust ring pulsing
      // across the tile on ignition. No slam-from-above.
      const ud = pv.boosters.userData as { pods?: THREE.Group[]; exhausts?: THREE.Mesh[] };
      const pods = ud.pods ?? [];
      const rest = pods.map((p) => ({ x: p.position.x, y: p.position.y, rz: p.rotation.z }));
      // Tucked start: pulled toward centre, slightly low, un-canted, small + exhaust dark.
      pods.forEach((p, i) => {
        p.position.set(rest[i].x * 0.25, rest[i].y - 0.05, p.position.z);
        p.rotation.z = 0;
        p.scale.setScalar(0.35);
      });
      ud.exhausts?.forEach((e) => ((e.material as THREE.MeshBasicMaterial).opacity = 0));
      const ringMat = new THREE.MeshBasicMaterial({ color: 0x6fdcff, transparent: true, opacity: 0.85, depthWrite: false, blending: THREE.AdditiveBlending });
      const ring = new THREE.Mesh(new THREE.TorusGeometry(0.3, 0.03, 8, 40), ringMat);
      ring.rotation.x = Math.PI / 2;
      ring.position.y = -PIECE_LIFT + 0.02;
      ring.scale.setScalar(0.3);
      pv.group.add(ring);
      const restore = () => {
        pods.forEach((p, i) => { p.position.x = rest[i].x; p.position.y = rest[i].y; p.rotation.z = rest[i].rz; p.scale.setScalar(1); });
      };
      const DUR = 0.95;
      let t = 0;
      this.effects.push({
        update(dt) {
          t += dt;
          const p = Math.min(t / DUR, 1);
          const e = 1 - Math.pow(1 - p, 3); // ease-out cubic
          pods.forEach((pod, i) => {
            const lead = i * 0.12; // stagger the second pod slightly behind the first
            const sp = Math.max(0, Math.min(1, (p - lead) / (1 - lead)));
            const se = 1 - Math.pow(1 - sp, 3);
            pod.position.x = rest[i].x * (0.25 + 0.75 * se);
            pod.position.y = (rest[i].y - 0.05) + 0.05 * se;
            pod.rotation.z = rest[i].rz * se;
            pod.scale.setScalar(0.35 + 0.65 * se + Math.sin(sp * Math.PI) * 0.08); // springy settle
            const ex = ud.exhausts?.[i];
            if (ex) (ex.material as THREE.MeshBasicMaterial).opacity = Math.max(0, (sp - 0.5) / 0.5) * 0.7; // ignite on the way out
          });
          ring.scale.setScalar(0.3 + e * 1.8);
          ringMat.opacity = 0.85 * (1 - e);
          if (p >= 1) {
            restore();
            pv.group.remove(ring); ring.geometry.dispose(); ringMat.dispose();
            return false;
          }
          return true;
        },
        dispose() {
          restore();
          if (ring.parent) ring.parent.remove(ring);
          ring.geometry.dispose(); ringMat.dispose();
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
      // Radar deploy: the telescoping mast extends segment-by-segment, the dish head
      // unfolds, then a green radar "ping" ring expands across the tile.
      const ud = pv.antenna.userData as { head?: THREE.Object3D; segs?: THREE.Mesh[] };
      const segs = ud.segs ?? [];
      const head = ud.head;
      const segRest = segs.map((s) => s.position.y);
      const headRest = head ? head.position.y : 0;
      // Collapsed start: segments telescoped down into the base, head hidden.
      segs.forEach((s) => { s.position.y = 0.04; s.scale.y = 0.15; });
      if (head) { head.position.y = 0.1; head.scale.setScalar(0); }
      const ringMat = new THREE.MeshBasicMaterial({ color: 0x6fffb0, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending });
      const ring = new THREE.Mesh(new THREE.TorusGeometry(0.3, 0.03, 8, 40), ringMat);
      ring.rotation.x = Math.PI / 2; ring.position.y = -PIECE_LIFT + 0.02; ring.scale.setScalar(0.2);
      pv.group.add(ring);
      const restore = () => {
        segs.forEach((s, i) => { s.position.y = segRest[i]; s.scale.y = 1; });
        if (head) { head.position.y = headRest; head.scale.setScalar(1); }
      };
      const DUR = 1.1; let t = 0;
      this.effects.push({
        update(dt) {
          t += dt;
          const p = Math.min(t / DUR, 1);
          // Segments extend in sequence (telescope) over the first 65%.
          segs.forEach((s, i) => {
            const lead = i * 0.16;
            const sp = Math.max(0, Math.min(1, (p / 0.65 - lead) / (1 - lead)));
            const se = 1 - Math.pow(1 - sp, 3);
            s.position.y = 0.04 + (segRest[i] - 0.04) * se;
            s.scale.y = 0.15 + 0.85 * se;
          });
          // Head unfolds + lifts during the back half.
          if (head) {
            const hp = Math.max(0, Math.min(1, (p - 0.55) / 0.35));
            const he = 1 - Math.pow(1 - hp, 3);
            head.position.y = 0.1 + (headRest - 0.1) * he;
            head.scale.setScalar(he);
          }
          // Radar ping expands once near the end.
          const rp = Math.max(0, (p - 0.7) / 0.3);
          ring.scale.setScalar(0.2 + rp * 2.0);
          ringMat.opacity = 0.85 * (1 - rp);
          if (p >= 1) { restore(); pv.group.remove(ring); ring.geometry.dispose(); ringMat.dispose(); return false; }
          return true;
        },
        dispose() { restore(); if (ring.parent) ring.parent.remove(ring); ring.geometry.dispose(); ringMat.dispose(); },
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

    // --- a proper rifle, barrel pointing local +Z (muzzle at the far end) ----
    const dark   = new THREE.MeshStandardMaterial({ color: 0x2a2f3a, metalness: 0.85, roughness: 0.3 });
    const accent = new THREE.MeshStandardMaterial({ color: 0x9fe8ff, emissive: 0x2aa0ff, emissiveIntensity: 2.2, metalness: 0.5, roughness: 0.3 });
    const geos: THREE.BufferGeometry[] = [];
    const part = (geo: THREE.BufferGeometry, mat: THREE.Material, x: number, y: number, z: number, rotX = 0): THREE.Mesh => {
      geos.push(geo); const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); if (rotX) m.rotation.x = rotX; return m;
    };
    const rifle = new THREE.Group();
    const receiver = part(new THREE.BoxGeometry(0.07, 0.07, 0.22), dark, 0, 0, 0);
    const barrel   = part(new THREE.CylinderGeometry(0.022, 0.022, 0.34, 12), dark, 0, 0, 0.27, Math.PI / 2);
    const brake    = part(new THREE.CylinderGeometry(0.034, 0.03, 0.05, 12), dark, 0, 0, 0.46, Math.PI / 2);
    const stock    = part(new THREE.BoxGeometry(0.05, 0.07, 0.16), dark, 0, -0.005, -0.17);
    const scopeT   = part(new THREE.CylinderGeometry(0.026, 0.026, 0.15, 12), dark, 0, 0.07, 0.0, Math.PI / 2);
    const lens     = part(new THREE.CylinderGeometry(0.028, 0.028, 0.012, 12), accent, 0, 0.07, 0.085, Math.PI / 2);
    const railGlow = part(new THREE.BoxGeometry(0.014, 0.012, 0.18), accent, 0, 0.042, 0.0);
    const mag      = part(new THREE.BoxGeometry(0.03, 0.11, 0.055), dark, 0, -0.075, -0.04);
    rifle.add(receiver, barrel, brake, stock, scopeT, lens, railGlow, mag);
    const muzzleMat = new THREE.MeshBasicMaterial({ color: 0xffd07a, blending: THREE.AdditiveBlending, transparent: true, opacity: 0, depthWrite: false });
    const muzzleFlashGeo = new THREE.ConeGeometry(0.05, 0.14, 10); geos.push(muzzleFlashGeo);
    const muzzle = new THREE.Mesh(muzzleFlashGeo, muzzleMat);
    muzzle.rotation.x = -Math.PI / 2; // flare pointing +Z
    muzzle.position.set(0, 0, 0.55);
    rifle.add(muzzle);

    // Orbit pivot centred on the shooter; rifle rides at radius R, barrel facing outward.
    const R = 0.66;
    rifle.position.set(0, 0, R);
    const pivot = new THREE.Group();
    pivot.add(rifle);
    pivot.position.set(fWX, fWY, fWZ);
    pivot.scale.setScalar(0);
    scene.add(pivot);

    // One reusable beam line (scan sweep during orbit → lock laser → tracer).
    const beamBuf = new Float32Array(6);
    const beamAttr = new THREE.BufferAttribute(beamBuf, 3); beamAttr.setUsage(THREE.DynamicDrawUsage);
    const beamGeo = new THREE.BufferGeometry(); beamGeo.setAttribute("position", beamAttr);
    const beamMat = new THREE.LineBasicMaterial({ color: 0xff2a2a, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending });
    const beam = new THREE.Line(beamGeo, beamMat);
    scene.add(beam);

    const impactMat = new THREE.SpriteMaterial({ map: this.glowTex, color: new THREE.Color(0xff5500), transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending });
    const impactSprite = new THREE.Sprite(impactMat);
    impactSprite.scale.setScalar(0.1);
    impactSprite.position.set(tWX, tWY, tWZ);
    scene.add(impactSprite);

    const aimAngle = Math.atan2(tWX - fWX, tWZ - fWZ);
    const TURNS = 2; // full revolutions around the piece before locking on
    const muzzleWorld = new THREE.Vector3();
    const setBeam = (toX: number, toY: number, toZ: number) => {
      muzzle.getWorldPosition(muzzleWorld);
      beamBuf[0] = muzzleWorld.x; beamBuf[1] = muzzleWorld.y; beamBuf[2] = muzzleWorld.z;
      beamBuf[3] = toX; beamBuf[4] = toY; beamBuf[5] = toZ; beamAttr.needsUpdate = true;
    };
    const EMERGE = 0.4, ORBIT = 1.15, AIM = 0.34, FIRE = 0.2, IMPACT = 0.55;
    let phase: "emerge" | "orbit" | "aim" | "fire" | "impact" = "emerge";
    let t = 0;
    const proj = new THREE.Vector3();
    onAudio("sniper_deploy");

    this.effects.push({
      update(dt) {
        t += dt;
        if (phase === "emerge") {
          const p = Math.min(t / EMERGE, 1);
          const ep = 1 - Math.pow(1 - p, 2);
          pivot.scale.setScalar(ep);
          pivot.rotation.y = aimAngle + TURNS * Math.PI * 2; // start fully wound
          if (p >= 1) { phase = "orbit"; t = 0; }
          return true;
        }
        if (phase === "orbit") {
          const p = Math.min(t / ORBIT, 1);
          const eo = 1 - Math.pow(1 - p, 3); // ease-out: fast scan, settles onto the target
          pivot.rotation.y = aimAngle + (1 - eo) * TURNS * Math.PI * 2;
          // A short scanning beam fires outward from the muzzle as it sweeps.
          pivot.updateMatrixWorld(true);
          const ang = pivot.rotation.y;
          setBeam(fWX + Math.sin(ang) * 2.4, fWY, fWZ + Math.cos(ang) * 2.4);
          beamMat.color.setHex(0x33ddff);
          beamMat.opacity = 0.18 + 0.12 * Math.sin(t * 30);
          if (p >= 1) { pivot.rotation.y = aimAngle; phase = "aim"; t = 0; onAudio("sniper_lock"); }
          return true;
        }
        if (phase === "aim") {
          pivot.updateMatrixWorld(true);
          beamMat.color.setHex(0xff2a2a);
          setBeam(tWX, tWY, tWZ);
          beamMat.opacity = 0.45 + Math.sin(t * 30) * 0.35;
          muzzleMat.opacity = Math.min(t / AIM, 1) * 0.5;
          if (t >= AIM) { phase = "fire"; t = 0; beamMat.opacity = 0; muzzleMat.opacity = 1; onAudio("sniper_fire"); }
          return true;
        }
        if (phase === "fire") {
          const p = Math.min(t / FIRE, 1);
          pivot.updateMatrixWorld(true);
          muzzle.getWorldPosition(muzzleWorld);
          proj.set(muzzleWorld.x + (tWX - muzzleWorld.x) * p, muzzleWorld.y + (tWY - muzzleWorld.y) * p, muzzleWorld.z + (tWZ - muzzleWorld.z) * p);
          // Hot tracer from muzzle → projectile head.
          beamMat.color.setHex(0xffcc55);
          beamBuf[0] = muzzleWorld.x; beamBuf[1] = muzzleWorld.y; beamBuf[2] = muzzleWorld.z;
          beamBuf[3] = proj.x; beamBuf[4] = proj.y; beamBuf[5] = proj.z; beamAttr.needsUpdate = true;
          beamMat.opacity = 0.95;
          muzzleMat.opacity = Math.max(0, 1 - p * 2.5);
          if (p >= 1) {
            beamMat.opacity = 0;
            const pv = pieceMeshes.get(target.id);
            if (pv) pv.group.visible = false;
            phase = "impact"; t = 0;
            pivot.scale.setScalar(0);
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
        geos.forEach((g) => g.dispose());
        dark.dispose(); accent.dispose(); muzzleMat.dispose();
        scene.remove(pivot);
        beamGeo.dispose(); beamMat.dispose(); scene.remove(beam);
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

    const ORANGE_D = new THREE.Color(0xff5500);
    const BLACK_D  = new THREE.Color(0x07060a);
    const capBodyMats = caps.map((c) => {
      const pv = pieceMeshes.get(c.id);
      return pv ? (pv.body.material as THREE.MeshStandardMaterial) : null;
    });
    const capBodyOrigs = capBodyMats.map((m) => m?.color.clone() ?? null);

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
          for (let i = 0; i < caps.length; i++) {
            const pv = pieceMeshes.get(caps[i].id);
            if (!pv) continue;
            const heat = new THREE.Color(0xff8800).lerp(new THREE.Color(0xff1100), hp);
            pv.glowMat.color.copy(heat); pv.glowMat.emissive.copy(heat);
            pv.glowMat.emissiveIntensity = 1.5 + hp * 4;
            pv.group.scale.setScalar(1 + Math.sin(t * 28) * 0.035);
            const bm = capBodyMats[i], bo = capBodyOrigs[i];
            if (bm && bo) bm.color.lerpColors(bo, ORANGE_D, hp);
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
          const bm = capBodyMats[i];
          if (bm) bm.color.lerpColors(ORANGE_D, BLACK_D, op);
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
    const orbMats: THREE.ShaderMaterial[] = [];
    const orbSrc: { wx: number; wy: number; wz: number }[] = [];
    const yUp = new THREE.Vector3(0, 1, 0);
    const BASE = 0.62; // jelly-blob size relative to a full orb body

    for (const p of sources) {
      const elev = this.state?.tiles[p.y * this.w + p.x]?.elevation ?? 0;
      const { mesh, material } = createOrbBodyMesh();
      const wx = this.worldX(p.x), wy = this.tileTopY(elev) + 0.3, wz = this.worldZ(p.y);
      mesh.position.set(wx, wy, wz);
      mesh.scale.setScalar(BASE);
      scene.add(mesh);
      orbs.push(mesh); orbMats.push(material); orbSrc.push({ wx, wy, wz });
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
          orbMats[i].uniforms.uTime.value += dt; // keep the jelly wobbling as it's drawn out
          const arcY = Math.sin(p * Math.PI) * 0.9;
          const nx = s.wx + (cWX - s.wx) * ep;
          const ny = s.wy + (cWY - s.wy) * ep + arcY;
          const nz = s.wz + (cWZ - s.wz) * ep;
          orbs[i].position.set(nx, ny, nz);
          orbMats[i].uniforms.uOpacity.value = p < 0.88 ? 1 : (1 - (p - 0.88) / 0.12);

          // Squash-stretch: elongate along the velocity direction (sucked-out goo)
          dirVec.set(cWX - nx, cWY - ny, cWZ - nz);
          const dist = dirVec.length();
          if (dist > 1e-4) {
            dirVec.divideScalar(dist);
            orbs[i].quaternion.setFromUnitVectors(yUp, dirVec);
          }
          const stretch = 1 + p * 3.5;
          const squash = 1 / Math.sqrt(stretch);
          orbs[i].scale.set(squash * BASE, stretch * BASE, squash * BASE);
        }
        if (p >= 1) { setTimeout(onComplete, 80); return false; }
        return true;
      },
      dispose() {
        orbs.forEach((m) => scene.remove(m));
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
    // Signature: a charge-up at the caster bursts into JAGGED LIGHTNING BOLTS that arc out
    // to each shocked piece (crackling, re-jittered per frame), timed by distance. The
    // orientation adds its own read: radial = concentric shock rings; row/column = a bright
    // core beam along the axis. Each struck piece flashes white-blue and starts sparking.
    const scene       = this.scene;
    const glowTex     = this.glowTex;
    const pieceMeshes = this.pieceMeshes;
    const boardW      = this.w, boardH = this.h;
    const CYAN = 0x6fd6ff;
    // For radial, rings should only expand to the edge of the AOE, not the full board.
    // TILE = 1.0, chebyshev radius = 1 + growLevel.
    const radialAoeExt = orient === "radial" ? (1 + (caster.flags?.growLevel ?? 0) + 0.65) : 0;

    const casterElev = this.state?.tiles[caster.y * this.w + caster.x]?.elevation ?? 0;
    const cx = this.worldX(caster.x), cz = this.worldZ(caster.y);
    const cy = this.tileTopY(casterElev) + 0.22;
    const center = new THREE.Vector3(cx, cy, cz);

    const geos: THREE.BufferGeometry[] = [];
    const mats: THREE.Material[] = [];
    const track = <T extends THREE.Object3D>(o: T): T => { scene.add(o); return o; };

    const CHARGE = 0.16, SPREAD = 0.5, BOLT_LIFE = 0.42;

    // ---- jagged lightning bolt per shocked piece ----------------------------
    const SEG = 7;
    type Bolt = { line: THREE.Line; buf: Float32Array; attr: THREE.BufferAttribute; mat: THREE.LineBasicMaterial; from: THREE.Vector3; to: THREE.Vector3; ax1: THREE.Vector3; ax2: THREE.Vector3; hit: number; fired: boolean; pieceId: string };
    const bolts: Bolt[] = [];
    let maxDist = 0.5;
    const targets = shocked.map((sp) => {
      const selev = this.state?.tiles[sp.y * this.w + sp.x]?.elevation ?? 0;
      const to = new THREE.Vector3(this.worldX(sp.x), this.tileTopY(selev) + 0.2, this.worldZ(sp.y));
      maxDist = Math.max(maxDist, center.distanceTo(to));
      return { sp, to };
    });
    const flashes: THREE.Sprite[] = [], flashMats: THREE.SpriteMaterial[] = [];
    for (const { sp, to } of targets) {
      const dir = to.clone().sub(center).normalize();
      const up = Math.abs(dir.y) > 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
      const ax1 = new THREE.Vector3().crossVectors(dir, up).normalize();
      const ax2 = new THREE.Vector3().crossVectors(dir, ax1).normalize();
      const buf = new Float32Array((SEG + 1) * 3);
      const attr = new THREE.BufferAttribute(buf, 3); attr.setUsage(THREE.DynamicDrawUsage);
      const geo = new THREE.BufferGeometry(); geo.setAttribute("position", attr); geos.push(geo);
      const mat = new THREE.LineBasicMaterial({ color: CYAN, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending }); mats.push(mat);
      const line = track(new THREE.Line(geo, mat));
      const d = center.distanceTo(to);
      bolts.push({ line, buf, attr, mat, from: center.clone(), to, ax1, ax2, hit: CHARGE + (d / maxDist) * SPREAD, fired: false, pieceId: sp.id });
      // impact flash sprite at the struck piece
      const fm = new THREE.SpriteMaterial({ map: glowTex, color: new THREE.Color(0xbfeaff), transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending });
      const fs = track(new THREE.Sprite(fm)); fs.scale.setScalar(0.1); fs.position.copy(to);
      flashes.push(fs); flashMats.push(fm);
    }
    const jitterBolt = (b: Bolt, amp: number) => {
      for (let i = 0; i <= SEG; i++) {
        const f = i / SEG;
        const p = b.from.clone().lerp(b.to, f);
        if (i > 0 && i < SEG) {
          const env = Math.sin(f * Math.PI) * amp; // pinned at both ends
          p.addScaledVector(b.ax1, (Math.random() - 0.5) * 2 * env);
          p.addScaledVector(b.ax2, (Math.random() - 0.5) * 2 * env);
        }
        b.buf[i * 3] = p.x; b.buf[i * 3 + 1] = p.y; b.buf[i * 3 + 2] = p.z;
      }
      b.attr.needsUpdate = true;
    };

    // ---- caster discharge core ----------------------------------------------
    const coreMat = new THREE.SpriteMaterial({ map: glowTex, color: new THREE.Color(0xcdeeff), transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending });
    const core = track(new THREE.Sprite(coreMat)); core.position.copy(center); core.scale.setScalar(0.1); mats.push(coreMat);

    // ---- orientation-specific layer -----------------------------------------
    const rings: THREE.Mesh[] = [];
    const ringMats: THREE.MeshBasicMaterial[] = [];
    let coreBeam: THREE.Line | null = null;
    let coreBeamMat: THREE.LineBasicMaterial | null = null;
    let radialDisc: THREE.Mesh | null = null;
    let radialDiscMat: THREE.MeshBasicMaterial | null = null;
    if (orient === "radial") {
      const discGeo = new THREE.CircleGeometry(0.5, 48); geos.push(discGeo);
      radialDiscMat = new THREE.MeshBasicMaterial({ color: CYAN, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide }); mats.push(radialDiscMat);
      radialDisc = track(new THREE.Mesh(discGeo, radialDiscMat));
      (radialDisc as THREE.Mesh).rotation.x = -Math.PI / 2;
      (radialDisc as THREE.Mesh).position.set(cx, cy - 0.06, cz);
      for (let k = 0; k < 3; k++) {
        const geo = new THREE.TorusGeometry(0.3, 0.022, 8, 64); geos.push(geo);
        const mat = new THREE.MeshBasicMaterial({ color: CYAN, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending }); mats.push(mat);
        const ring = track(new THREE.Mesh(geo, mat)); ring.rotation.x = Math.PI / 2; ring.position.set(cx, cy - 0.05, cz);
        rings.push(ring); ringMats.push(mat);
      }
    } else {
      // Bright core beam line along the full row / column through the caster.
      const a = new THREE.Vector3(), b = new THREE.Vector3();
      if (orient === "row") { a.set(this.worldX(0) - 0.5, cy, cz); b.set(this.worldX(boardW - 1) + 0.5, cy, cz); }
      else                  { a.set(cx, cy, this.worldZ(0) - 0.5); b.set(cx, cy, this.worldZ(boardH - 1) + 0.5); }
      const geo = new THREE.BufferGeometry(); geo.setAttribute("position", new THREE.BufferAttribute(new Float32Array([a.x, a.y, a.z, b.x, b.y, b.z]), 3)); geos.push(geo);
      coreBeamMat = new THREE.LineBasicMaterial({ color: CYAN, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending }); mats.push(coreBeamMat);
      coreBeam = track(new THREE.Line(geo, coreBeamMat));
    }

    const END = CHARGE + SPREAD + BOLT_LIFE + 0.15;
    onAudio("emp_discharge");
    let t = 0;

    this.effects.push({
      update(dt) {
        t += dt;
        // Caster core: charges up, then a bright burst that decays.
        if (t < CHARGE) { coreMat.opacity = (t / CHARGE) * 0.9; core.scale.setScalar(0.15 + (t / CHARGE) * 0.5); }
        else { const d = (t - CHARGE) / (END - CHARGE); coreMat.opacity = Math.max(0, 0.9 * (1 - d * 1.4)); core.scale.setScalar(0.65 + d * 0.6); }

        // Orientation layer.
        if (orient === "radial") {
          if (radialDisc && radialDiscMat) {
            const dp = Math.min(Math.max(0, (t - CHARGE) / (SPREAD + 0.2)), 1);
            // disc radius at ep=1: scale * 0.5 geo radius = radialAoeExt world units
            (radialDisc as THREE.Mesh).scale.setScalar(1 + dp * radialAoeExt * 2);
            radialDiscMat.opacity = dp > 0 ? 0.28 * (1 - dp * dp) : 0;
          }
          rings.forEach((ring, k) => {
            const rp = Math.min(Math.max(0, (t - CHARGE - k * 0.10) / (SPREAD + 0.2)), 1);
            const ep = 1 - Math.pow(1 - rp, 2);
            // ring radius at ep=1: scale * 0.3 geo radius = radialAoeExt world units
            ring.scale.setScalar(1 + ep * (radialAoeExt / 0.3));
            ringMats[k].opacity = rp > 0 ? 1.0 * (1 - rp * rp) : 0;
          });
        } else if (coreBeamMat) {
          if (t < CHARGE) coreBeamMat.opacity = (t / CHARGE) * 0.9;
          else { const d = (t - CHARGE) / (END - CHARGE); coreBeamMat.opacity = Math.max(0, (0.55 + Math.sin(t * 50) * 0.25) * (1 - d)); }
        }

        // Lightning bolts crackle out, timed by distance.
        for (let i = 0; i < bolts.length; i++) {
          const b = bolts[i];
          if (t < b.hit) continue;
          if (!b.fired) {
            b.fired = true;
            flashMats[i].opacity = 0.95; flashes[i].scale.setScalar(0.9);
            const pv = pieceMeshes.get(b.pieceId); if (pv) pv.sparks.visible = true;
            onAudio("emp_hit", { i, n: bolts.length });
          }
          const age = (t - b.hit) / BOLT_LIFE;
          if (age <= 1) {
            jitterBolt(b, 0.16 * (1 - age * 0.5));
            b.mat.opacity = (0.55 + Math.random() * 0.45) * (1 - age);
          } else {
            b.mat.opacity = 0;
          }
          const lp = Math.max(0, 1 - (t - b.hit) / (BOLT_LIFE + 0.1));
          flashMats[i].opacity = lp * 0.95;
          flashes[i].scale.setScalar(lp * 1.1 + 0.05);
        }

        if (t >= END) { setTimeout(onComplete, 60); return false; }
        return true;
      },
      dispose() {
        geos.forEach((g) => g.dispose());
        mats.forEach((m) => m.dispose());
        bolts.forEach((b) => scene.remove(b.line));
        flashes.forEach((s) => scene.remove(s));
        scene.remove(core);
        rings.forEach((r) => scene.remove(r));
        if (coreBeam) scene.remove(coreBeam);
        if (radialDisc) scene.remove(radialDisc);
      },
    });
  }

  // --- Orbic Rehash: gather old orbs → implode → fling new orbs to their tiles --

  private startOrbicRehashEffect(
    prevState: ClientGameState,
    dests: { x: number; y: number }[],
    onComplete: () => void,
    onAudio: AudioCb,
  ): void {
    const GATHER_DUR = 0.7, FLASH_DUR = 0.12, BURST_DUR = 0.8;
    const scene = this.scene;
    const view = this;
    const pivot = new THREE.Vector3(0, 3.0, 0); // above board centre

    // Existing orbs — gathered (imploded) into the pivot. Hide the real ones meanwhile.
    const srcOrbs = prevState.orbs.map((orb) => {
      const elev = prevState.tiles[orb.y * prevState.width + orb.x]?.elevation ?? 0;
      const m = createOrbBodyMesh();
      m.mesh.position.set(this.worldX(orb.x), this.tileTopY(elev) + ORB_BODY_RADIUS + 0.1, this.worldZ(orb.y));
      scene.add(m.mesh);
      return { mesh: m.mesh, mat: m.material, sx: m.mesh.position.x, sy: m.mesh.position.y, sz: m.mesh.position.z };
    });
    for (const o of this.orbMeshes.values()) o.setVisible(false);

    // New orbs — flung from the pivot, each lobbed to its real landing tile.
    const burst = dests.map((d) => {
      const elev = prevState.tiles[d.y * prevState.width + d.x]?.elevation ?? 0;
      const m = createOrbBodyMesh();
      m.mesh.visible = false;
      scene.add(m.mesh);
      // Random sideways bulge so they appear flung in random directions before landing.
      const perpAng = Math.random() * Math.PI * 2;
      return {
        mesh: m.mesh, mat: m.material,
        dx: this.worldX(d.x), dy: this.tileTopY(elev) + 0.34, dz: this.worldZ(d.y),
        delay: Math.random() * 0.18,
        arc: 1.0 + Math.random() * 1.4,
        bulge: 0.8 + Math.random() * 1.2,
        bx: Math.cos(perpAng), bz: Math.sin(perpAng),
      };
    });

    // Pivot flash sprite.
    const flashMat = new THREE.SpriteMaterial({
      map: this.glowTex, color: new THREE.Color(0xe45bff),
      transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending,
    });
    const flash = new THREE.Sprite(flashMat);
    flash.position.copy(pivot); flash.scale.setScalar(0.5);
    scene.add(flash);

    let t = 0;
    let phase: "gather" | "flash" | "burst" = srcOrbs.length ? "gather" : "flash";
    let finished = false;
    onAudio("orbic_gather");

    this.effects.push({
      update(dt) {
        t += dt;
        for (const s of srcOrbs) s.mat.uniforms.uTime.value += dt;
        for (const b of burst) b.mat.uniforms.uTime.value += dt;

        if (phase === "gather") {
          const p = Math.min(t / GATHER_DUR, 1);
          const ep = p * p; // accelerate inward
          for (const s of srcOrbs) {
            // Spiral inward + up to the pivot, shrinking as they go.
            const ang = Math.atan2(s.sz, s.sx) + p * Math.PI * 3;
            const rad = Math.hypot(s.sx, s.sz) * (1 - ep);
            s.mesh.position.set(
              pivot.x + Math.cos(ang) * rad,
              s.sy + (pivot.y - s.sy) * ep,
              pivot.z + Math.sin(ang) * rad,
            );
            s.mesh.scale.setScalar(Math.max(0.05, 1 - p * 0.85));
          }
          flashMat.opacity = p * 0.5;
          flash.scale.setScalar(0.5 + p * 1.2);
          if (p >= 1) { phase = "flash"; t = 0; onAudio("orbic_scatter"); }
          return true;
        }

        if (phase === "flash") {
          const p = Math.min(t / FLASH_DUR, 1);
          for (const s of srcOrbs) s.mesh.visible = false;
          flashMat.opacity = (1 - p) * 1.0;
          flash.scale.setScalar(1.7 + p * 1.0);
          if (p >= 1) { phase = "burst"; t = 0; for (const b of burst) b.mesh.visible = true; }
          return true;
        }

        // burst: each new orb is lobbed from the pivot to its tile, popping on landing.
        let allDown = true;
        for (const b of burst) {
          const local = Math.min(Math.max((t - b.delay) / BURST_DUR, 0), 1);
          if (local < 1) allDown = false;
          if (local <= 0) { b.mesh.position.copy(pivot); continue; }
          const e = 1 - Math.pow(1 - local, 2); // ease-out toward the tile
          const x = pivot.x + (b.dx - pivot.x) * e + b.bx * b.bulge * Math.sin(local * Math.PI);
          const z = pivot.z + (b.dz - pivot.z) * e + b.bz * b.bulge * Math.sin(local * Math.PI);
          const y = pivot.y + (b.dy - pivot.y) * e + b.arc * Math.sin(local * Math.PI);
          b.mesh.position.set(x, y, z);
          // Squash-stretch in flight, then a small landing overshoot pop.
          const pop = local > 0.8 ? 1 + Math.sin((local - 0.8) / 0.2 * Math.PI) * 0.25 : 1;
          b.mesh.scale.setScalar(pop);
        }
        flashMat.opacity *= 0.85;

        if (allDown && !finished) {
          finished = true;
          // Hand off to the real orbs: suppress their spawn-pop so the landed
          // projectiles swap seamlessly into the synced orbs.
          view.orbsSuppressSpawn = true;
          onComplete();
          view.orbsSuppressSpawn = false;
          return false;
        }
        return true;
      },
      dispose() {
        for (const s of srcOrbs) { scene.remove(s.mesh); s.mat.dispose(); }
        for (const b of burst) { scene.remove(b.mesh); b.mat.dispose(); }
        scene.remove(flash); flashMat.dispose();
        for (const o of view.orbMeshes.values()) o.setVisible(true); // safety on interrupt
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

  /** Client-side allegiance check (mirrors shared areAllies): same owner, or — in teams
   *  mode — the same squad. Used so pilfer/learn/beneficiary cinematics pick the same
   *  pieces the server resolver did. */
  private clientAllied(state: ClientGameState, a: string, b: string): boolean {
    if (a === b) return true;
    const ta = state.players.find((p) => p.id === a)?.team ?? null;
    const tb = state.players.find((p) => p.id === b)?.team ?? null;
    return ta !== null && ta === tb;
  }

  /** Does this piece carry anything pilfer/learn could take? Consumables (own inventory or
   *  the public carry-orb count) OR a visible permanent upgrade — the latter is the only
   *  signal observers get for an enemy carrying permanents (so the animation still plays). */
  private pieceCarriesPower(p: ClientPiece): boolean {
    return (p.powers?.length ?? 0) > 0 || !!p.carriesPower ||
      !!p.cueJumpProof || !!p.cueClimb || !!p.cueDiagonal || (p.cueGrow ?? 0) > 0;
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
