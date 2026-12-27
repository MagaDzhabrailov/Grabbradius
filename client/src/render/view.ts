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
import { makeTileTopTextures, makeTileSideTextures, makeCoinBrushTexture, makeGlowTexture, makeTwoxTexture, makeStarTexture } from "./renderTextures";

export const TILE = 1.0; // tiles fill the whole cell so they sit flush/connected — clean grid
export const SLAB = 0.7;
// Boss token (Majin Buu): a thick cylinder spanning the boss footprint.
const BOSS_RADIUS = (BOSS_FOOTPRINT * TILE) / 2 * 0.94;
const BOSS_HEIGHT = 0.95;
// Goblin tokens (Goblins orb): the same 2.5D Buu-styled cylinder, recolored green and
// shrunk to a single tile. Exported — viewEffects.ts builds these itself as a one-shot
// cinematic (the whole roll resolves in a single activation, nothing persists in state).
export const GOBLIN_RADIUS = TILE * 0.26;
export const GOBLIN_HEIGHT = 0.4;
export const ELEV_STEP = 0.25; // halved — walls/trenches stay visible from top-down angle
export const PIECE_LIFT = 0.02;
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

export interface PieceView {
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
  scene = new THREE.Scene();
  // Not private: viewEffects.ts (bossKiBlastBarrage) reads/writes camera + bloom via `this`.
  camera: THREE.PerspectiveCamera;
  private composer: EffectComposer;
  bloom: UnrealBloomPass;
  private gradePass: ShaderPass; // final display-space colour grade (teal-orange split-tone)
  // GTAO contact ambient-occlusion — the "things feel solid and grounded" pass. Enabled by
  // default, persisted (qr.ao), with an FPS governor in frame() that auto-disables it for
  // the session if the machine can't hold the line (see updateQualityGovernor).
  private gtao: GTAOPass;
  private aoEnabled = (() => {
    try { return localStorage.getItem("qr.ao") !== "0"; } catch { return true; }
  })();
  private aoAutoOff = false; // governor tripped this session (don't re-enable silently)
  private aoBadT = 0;        // seconds spent under the governor's fps floor
  private fpsEma = 60;       // smoothed frame rate estimate
  // Rim lights stored so frame() can drift them almost-imperceptibly (highlights crawl).
  private rimCyan: THREE.DirectionalLight;
  private rimViolet: THREE.DirectionalLight;
  // Dynamic gameplay lights — a CONSTANT pool (light count never changes, so three.js
  // never recompiles every material mid-match): three warm flickering lights parked over
  // lava clusters + one pink presence light under the boss. Now that the board is real
  // PBR (not unlit matcap), these genuinely light the tiles and pieces around them.
  // Intensities ease to 0 when unused; anchors are re-picked in syncTiles.
  private lavaLights: THREE.PointLight[] = [];
  private lavaLightAnchors: { x: number; z: number; y: number }[] = [];
  private bossLight: THREE.PointLight;
  // Real-glass orbs (MeshPhysical transmission) — premium but heavier; persisted toggle.
  private orbRefractionEnabled = (() => {
    try { return localStorage.getItem("qr.orbRefraction") !== "0"; } catch { return true; }
  })();
  private raycaster = new THREE.Raycaster();

  boardGroup = new THREE.Group();
  tileMeshes: THREE.Mesh[] = [];
  pieceMeshes = new Map<string, PieceView>();
  orbMeshes = new Map<string, OrbVisual>();
  private orbFading = new Set<OrbVisual>(); // collect-fade animations still playing out
  orbsSuppressSpawn = false;        // rehash handles its own landing pop
  // New-ability attachments (reconciled from state, animated in updateAttachments):
  private turretViews = new Map<string, { group: THREE.Group; head: THREE.Object3D; color: THREE.Color }>();
  private droneViews = new Map<string, { group: THREE.Group; phase: number }>();        // Immunity Counter-UAV by piece id
  private specialOrbMarkers = new Map<string, { group: THREE.Group; ring: THREE.Mesh }>(); // nuke/gambit overlays by orb id
  private attachT = 0; // local clock for attachment idle motion
  private prevFlags = new Map<string, { outline: boolean; boosters: boolean; eyes: boolean; grow: number }>();
  // Pieces a cinematic has ALREADY destroyed on-screen (lava sink, acid dissolve, …). When
  // the post-cinematic state drops them, syncPieces removes them instantly instead of
  // replaying the generic capture dissolve (which made the piece pop back for ~½s).
  cinematicKilled = new Set<string>();
  // key = "x,y": the charred husk of the piece that burned here (Scorched / lava-bound
  // tiles). A shaped replica of the current piece style, not a generic rock. Its ember
  // MeshStandardMaterial is stashed in obj.userData.emberMat so the cool-down can drive it.
  obsidianPool = new Map<string, THREE.Object3D>();
  scorchCooling = new Set<string>(); // tiles mid lava→ash cool-down (effect owns their material)
  // Animated tile-surface FX, all keyed "x,y" and pooled like obsidianPool. See tileFx.ts.
  // `active` = the tile is CURRENTLY this kind (set by syncTiles). Visibility is
  // `boardVisible && active`, so showing the board never resurrects a stale overlay
  // (e.g. expired lava / a raised-out-of-trench tile) — that was bugs 1/2/3.
  lavaPool = new Map<string, { group: THREE.Group; surfaceMat: THREE.ShaderMaterial; hazeMat: THREE.ShaderMaterial; glowMat: THREE.MeshBasicMaterial; form: number; active: boolean }>();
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
  effects: { update(dt: number): boolean; dispose(): void }[] = [];
  doubleTurnPieceId: string | null = null; // which piece last activated Double Turn
  private perfectCellTex: THREE.Texture | null = null;

  // Active piece art direction (admin-switchable, persisted). See STYLES / PieceStyle.
  pieceStyle: PieceStyle = (() => {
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
  // Procedural PBR texture sets shared by every tile (per-tile material.color tints the
  // near-white albedo). One coherent bake: bevel + groove + grain drive albedo, normal
  // AND roughness together, so the chamfered edges physically catch the light.
  private tileTopTex = makeTileTopTextures();
  private tileSideTex = makeTileSideTextures();
  // Radial machining-ring roughness for the coin piece (lathe-turned metal look).
  private coinBrushTex = makeCoinBrushTexture();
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
  glowTex = makeGlowTexture();
  boss: BossToken | null = null; // Boss Mode: the central Majin Buu token; not private — viewEffects.ts reaches it via `this`
  private starTex = makeStarTexture();
  private twoxTex = makeTwoxTexture();

  // shared piece geometry (a tiered metallic "reactor" housing + glowing lens)
  private housingGeo = new THREE.CylinderGeometry(0.44, 0.44, 0.10, 48);
  private coreGeo = new THREE.CylinderGeometry(0.24, 0.24, 0.005, 48);
  private ringInGeo = new THREE.TorusGeometry(0.105, 0.016, 6, 48);
  private ringOutGeo = new THREE.TorusGeometry(0.15, 0.011, 6, 48);

  // --- styled-body geometries (built once, shared by every piece) ---
  coinBodyGeo = new THREE.CylinderGeometry(0.44, 0.47, 0.13, 56); // tiered puck
  coinTierGeo = new THREE.CylinderGeometry(0.30, 0.34, 0.06, 56); // turbine top tier
  private coinLensGeo = (() => { const g = new THREE.SphereGeometry(0.22, 28, 18); g.scale(1, 0.42, 1); return g; })();
  private gimbalInGeo = new THREE.TorusGeometry(0.30, 0.018, 8, 56);
  private gimbalOutGeo = new THREE.TorusGeometry(0.39, 0.013, 8, 56);
  crystalShellGeo = (() => { const g = new THREE.OctahedronGeometry(0.34, 0); g.scale(1, 1.7, 1); return g; })();
  private crystalCoreGeo = (() => { const g = new THREE.OctahedronGeometry(0.17, 0); g.scale(1, 1.7, 1); return g; })();
  totemBodyGeo = (() => { const g = new THREE.CylinderGeometry(0.26, 0.40, 0.72, 6); g.translate(0, 0.36, 0); return g; })();
  private totemVeinGeo = (() => { const g = new THREE.BoxGeometry(0.08, 0.5, 0.03); g.translate(0, 0.34, 0.37); return g; })();
  totemCapGeo = (() => { const g = new THREE.OctahedronGeometry(0.12, 0); g.scale(1, 1.5, 1); g.translate(0, 0.80, 0); return g; })();
  private underglowGeo = new THREE.PlaneGeometry(1.5, 1.5);
  // Shared 1×1 plane lying flat (facing +Y), reused by every animated tile-surface overlay.
  private fxPlaneGeo = (() => { const g = new THREE.PlaneGeometry(TILE, TILE); g.rotateX(-Math.PI / 2); return g; })();
  // Shared upright 1×1 plane (faces +Z, base at y=0) for wall SIDE-face overlays. Scaling
  // its mesh on Y grows it up the wall column; rotating about Y aims it at each face.
  private fxSidePlaneGeo = (() => { const g = new THREE.PlaneGeometry(TILE, 1); g.translate(0, 0.5, 0); return g; })();
  // Shared jump-proof shield sphere (demo radius 1.8 keeps the shader's noise/fade scales valid).
  private shieldGeo = new THREE.SphereGeometry(1.8, 64, 64);

  w = 0;
  h = 0;
  state: ClientGameState | null = null;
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

  // --- boss death cutscene (Majin Buu's demise) ------------------------------
  // Mirrors the killcam/nuke: OWNS the camera + bloom + tone-map exposure for its
  // ~5s duration and restores all three. bossDeathCleanup also disposes the
  // (still-alive) BossToken if a leave/kick/fresh-board interrupts it mid-flight —
  // syncBoss no longer auto-disposes on state.boss === undefined so this cutscene
  // can still animate the token before finally hiding/disposing it itself.
  private bossDeathActive = false;
  private bossDeathCleanup: (() => void) | null = null;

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

    // Dynamic light pool (see field docs). Created up-front at intensity 0 so the scene's
    // light count is constant from frame one — no mid-match shader recompiles.
    for (let i = 0; i < 3; i++) {
      const l = new THREE.PointLight(0xff5a1e, 0, 4.6, 2);
      this.scene.add(l);
      this.lavaLights.push(l);
    }
    this.bossLight = new THREE.PointLight(0xff3bd0, 0, 7, 2);
    this.scene.add(this.bossLight);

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
    // On by default (persisted, admin Ctrl+Alt+G); the FPS governor in frame()
    // auto-disables it for the session on machines that can't hold ~45fps.
    this.gtao = new GTAOPass(this.scene, this.camera, window.innerWidth, window.innerHeight);
    this.gtao.output = GTAOPass.OUTPUT.Default;
    this.gtao.blendIntensity = 0.7; // grounding, not grime — keep the occlusion gentle
    this.gtao.updateGtaoMaterial({ radius: 0.9, distanceExponent: 1.0, thickness: 1.0, scale: 1.0, samples: 16, screenSpaceRadius: false });
    this.gtao.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 4, radiusExponent: 1, rings: 2, samples: 8 });
    this.gtao.enabled = this.aoEnabled;
    // GTAO rebuilds a normal/depth G-buffer by re-rendering the scene, and the stock
    // pass only excludes Points/Lines from that pre-pass. This board is LAYERED with
    // transparent overlay meshes (wall-shimmer quads, heat haze, under-glow pools,
    // shields, fresnel shells, sprites) which would land in the G-buffer as solid
    // occluders — floating dark rectangles in the AO. Replace the visibility hook so
    // anything overlay-style (no depth write / additive / see-through) sits the AO
    // pre-pass out, while solid geometry (tiles, pieces, boss, props) keeps real
    // contact occlusion. restoreVisibility() un-hides via the same cache, unchanged.
    {
      const overlayish = (m: THREE.Material): boolean =>
        m.transparent && (m.depthWrite === false || m.opacity < 0.99 || m.blending !== THREE.NormalBlending);
      const gtaoHooks = this.gtao as unknown as {
        overrideVisibility: () => void;
        _visibilityCache: Map<THREE.Object3D, boolean>;
      };
      gtaoHooks.overrideVisibility = () => {
        const cache = gtaoHooks._visibilityCache;
        this.scene.traverse((object) => {
          cache.set(object, object.visible);
          const o = object as THREE.Mesh & { isPoints?: boolean; isLine?: boolean; isSprite?: boolean };
          if (o.isPoints || o.isLine || o.isSprite) object.visible = false;
          else if (o.isMesh) {
            const mats = Array.isArray(o.material) ? o.material : [o.material];
            if (mats.every(overlayish)) object.visible = false;
          }
        });
      };
    }
    this.composer.addPass(this.gtao);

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
  worldX(x: number): number {
    return x - this.w / 2 + 0.5;
  }
  worldZ(y: number): number {
    return y - this.h / 2 + 0.5;
  }
  tileTopY(elev: number): number {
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
        // Top face (index 2): full PBR ceramic — near-white shared albedo tinted by
        // material.color, chamfer-bevel normal map, and a roughness map whose polished
        // chamfer ring makes every tile edge catch the key/rim lights (edge highlight).
        const topMat = new THREE.MeshStandardMaterial({
          color: 0x9fb6cf, metalness: 0.06, roughness: 0.9, envMapIntensity: 0.6,
          map: this.tileTopTex.map, normalMap: this.tileTopTex.normalMap, roughnessMap: this.tileTopTex.roughnessMap,
        });
        topMat.normalScale.set(0.85, 0.85);
        // Side / bottom faces: darker clay with vertical strata + brushed striations
        // that catch the coloured rim lights raking across the wall columns.
        const sideMat = new THREE.MeshStandardMaterial({
          color: 0x5f7188, metalness: 0.06, roughness: 0.92, envMapIntensity: 0.5,
          map: this.tileSideTex.map, normalMap: this.tileSideTex.normalMap, roughnessMap: this.tileSideTex.roughnessMap,
        });
        sideMat.normalScale.set(0.7, 0.7);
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
      // state.boss only ever goes undefined via damageBoss's killing blow, which always
      // pairs with a bossDefeated event — startBossDeathCinematic owns disposing the
      // token once its "big bang" beat fires, so don't yank it out from under the cutscene.
      return;
    }
    if (!this.boss) this.boss = new BossToken(this.scene, { radius: BOSS_RADIUS, height: BOSS_HEIGHT });
    // The footprint centre never warps its own elevation, so it rests on tileTopY(0).
    // (b.cx/cy is the footprint's min-corner tile; BOSS_FOOTPRINT is even so the true
    // centre sits half a tile in — the token eases toward it, see BossToken.setPosition.)
    const off = (BOSS_FOOTPRINT - 1) / 2;
    this.boss.setPosition(this.worldX(b.cx + off), this.tileTopY(0), this.worldZ(b.cy + off));
  }

  /** Buu stepped his footprint toward his chase target: turn to face them. The token's
   *  position itself glides toward the new footprint centre via syncBoss (called just
   *  before this from applyViewUpdate) — see BossToken's position easing. */
  bossMove(cx: number, cy: number, facingX: number, facingY: number): void {
    if (!this.boss) return;
    const off = (BOSS_FOOTPRINT - 1) / 2;
    const dx = this.worldX(facingX) - this.worldX(cx + off);
    const dz = this.worldZ(facingY) - this.worldZ(cy + off);
    this.boss.face(Math.atan2(dx, dz));
  }

  /** Buu's footstep sank the terrain under it: a dark downward puff of debris on each
   *  newly-lowered tile, distinct from the pink/orange tile-warp beam. The elevation
   *  drop itself is already animated by syncTiles — this just sells the impact. */
  bossStomp(tiles: { x: number; y: number }[]): void {
    if (!this.state) return;
    for (const c of tiles) {
      const elev = this.state.tiles[c.y * this.state.width + c.x]?.elevation ?? 0;
      this.spawnTilePuff(this.worldX(c.x), this.worldZ(c.y), this.tileTopY(elev) + 0.05, 0x5a4a3a, -0.6);
    }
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
    this.pickLavaLightAnchors(); // re-park the dynamic lava lights on the new clusters
    this.firstTileSync = false; // subsequent syncs animate their transitions
  }

  /** Spread the (≤3) pooled lava lights across the current lava field: first anchor on
   *  any lava tile, each next one on the tile farthest from all anchors so far — cheap
   *  max-coverage so three lights read as "the lava glows" even on scattered fields. */
  private pickLavaLightAnchors(): void {
    const centers = this.lavaCenters;
    this.lavaLightAnchors = [];
    if (centers.length === 0) return;
    const chosen: { x: number; z: number; y: number }[] = [centers[0]];
    while (chosen.length < Math.min(3, centers.length)) {
      let best = centers[0], bestD = -1;
      for (const c of centers) {
        let d = Infinity;
        for (const a of chosen) d = Math.min(d, (c.x - a.x) ** 2 + (c.z - a.z) ** 2);
        if (d > bestD) { bestD = d; best = c; }
      }
      if (bestD <= 0.01) break; // every remaining tile already sits on an anchor
      chosen.push(best);
    }
    this.lavaLightAnchors = chosen;
  }

  /** Drive the pooled gameplay lights: warm flicker over lava anchors, pink presence
   *  glow under the boss. Unused lights ease to 0 instead of leaving the scene, so the
   *  light COUNT stays constant and materials never recompile mid-match. */
  private updateDynamicLights(t: number, dt: number): void {
    const ease = 1 - Math.exp(-6 * dt);
    for (let i = 0; i < this.lavaLights.length; i++) {
      const light = this.lavaLights[i];
      const anchor = this.boardVisible ? this.lavaLightAnchors[i] : undefined;
      if (anchor) {
        light.position.set(anchor.x, anchor.y + 0.55, anchor.z);
        // Molten flicker: two incommensurate sines so it never loops visibly.
        const flick = 0.75 + 0.17 * Math.sin(t * 7.3 + i * 5.1) + 0.08 * Math.sin(t * 13.7 + i * 2.3);
        light.intensity += (2.4 * flick - light.intensity) * ease;
      } else {
        light.intensity += (0 - light.intensity) * ease;
      }
    }
    if (this.boss && this.boardVisible) {
      const p = this.boss.group.position;
      this.bossLight.position.set(p.x, p.y + 1.35, p.z);
      const pulse = 0.85 + 0.15 * Math.sin(t * 1.6);
      this.bossLight.intensity += (2.6 * pulse - this.bossLight.intensity) * ease;
    } else {
      this.bossLight.intensity += (0 - this.bossLight.intensity) * ease;
    }
  }

  // --- animated tile-surface FX (lava / hole / wall) — see tileFx.ts ----------

  /** Lazily build (and always show) the molten-surface + heat-haze + bounce-glow overlay
   *  for a lava tile. Pooled by "x,y"; positioned in frame() to track the tile's top. */
  showLavaFx(x: number, y: number): void {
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
  tileTopAt(x: number, y: number): number {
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
      // Hover Crystal — a levitating faceted gem that IS the team colour. Physical
      // clearcoat gives the facets a hard glassy skin; a touch of iridescence plays
      // soap-film colour across them as the gem spins under the rim lights.
      const shellMat = new THREE.MeshPhysicalMaterial({
        color: color.clone().multiplyScalar(0.85), emissive: color, emissiveIntensity: 0.32,
        metalness: 0.05, roughness: 0.1, transparent: true, opacity: 0.5, envMapIntensity: 1.25,
        clearcoat: 0.8, clearcoatRoughness: 0.12,
        // Kept subtle: stronger thin-film + env wash the team colour out to milk white
        // under the (very bright) skybox — the gem must stay unmistakably team-coloured.
        iridescence: 0.35, iridescenceIOR: 1.5, iridescenceThicknessRange: [120, 480],
        // Don't write depth: the glowing core octahedron sits INSIDE this shell, and a
        // depth-writing translucent shell can win the transparent sort and occlude it
        // entirely (dark heart). With no depth write the core reads through the glass.
        depthWrite: false,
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
      // a thin rough clearcoat gives the stone volcanic-glass sheen without brightening
      // the body; a touch of team tint keeps it identifiable.
      const stoneMat = new THREE.MeshPhysicalMaterial({
        color: anodize(0x09080f, 0.14), metalness: 0.15, roughness: 0.55, envMapIntensity: 0.35,
        clearcoat: 0.4, clearcoatRoughness: 0.35, transparent: true, opacity: 1,
      });
      body = new THREE.Mesh(this.totemBodyGeo, stoneMat);
      const vein = new THREE.Mesh(this.totemVeinGeo, glowMat); // child → inherits body visibility
      body.add(vein);
      core = new THREE.Mesh(this.totemCapGeo, glowMat); // the glowing capstone = the accent ref
      ringIn = new THREE.Mesh(this.ringInGeo, idMat); ringIn.visible = false;
      ringOut = new THREE.Mesh(this.ringOutGeo, idMat); ringOut.visible = false;
      rim = new THREE.Mesh(this.totemBodyGeo, this.makeFresnelMaterial(color, cfg.rim, 1.1));
    } else {
      // Reactor Coin v2 — tiered metal puck, anodized toward the team hue. Real
      // clearcoat over lathe-turned metal: the machining-ring roughness map breaks the
      // env reflections into radial brushed streaks, and the lacquer layer catches the
      // key light as a tight second highlight.
      const bodyMat = new THREE.MeshPhysicalMaterial({
        color: anodize(0x2b3442, 0.10), metalness: 0.88, roughness: 0.5,
        roughnessMap: this.coinBrushTex, envMapIntensity: 1.15,
        clearcoat: 0.65, clearcoatRoughness: 0.22, transparent: true, opacity: 1,
      });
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

  /** Current contact-AO (GTAO) state — false if turned off OR tripped by the governor. */
  ambientOcclusionId(): boolean { return this.gtao.enabled; }

  /** Toggle the GTAO contact-shadow pass. Persists; also resets the FPS governor so an
   *  explicit "on" gets a fresh chance on this machine. */
  setAmbientOcclusion(on: boolean): void {
    this.aoEnabled = on;
    try { localStorage.setItem("qr.ao", on ? "1" : "0"); } catch { /* ignore */ }
    this.gtao.enabled = on;
    this.aoAutoOff = false;
    this.aoBadT = 0;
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

  /** Exact click point on the board surface, in fractional tile space (no snapping
   *  to a tile's centre/index) — used for the board-ping marker so it lands under
   *  the cursor precisely. Returns null if the click doesn't hit the board. */
  pickExactPoint(clientX: number, clientY: number): { x: number; y: number } | null {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(ndc, this.camera);
    const tileHit = this.raycaster.intersectObjects(this.tileMeshes, false)[0];
    if (!tileHit) return null;
    return { x: tileHit.point.x + this.w / 2 - 0.5, y: tileHit.point.z + this.h / 2 - 0.5 };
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
    if (this.effects.length) {
      // A plain `.filter()` snapshots its iteration range before running — an effect
      // that spawns another effect mid-update (e.g. the Ki Blast impact's spawnShockwave
      // /spawnBossBlast calls) pushes onto `this.effects` while we're mid-filter, and
      // that push is silently dropped when we reassign `this.effects` to the filtered
      // result, orphaning it (never updated again, dispose() never called — a frozen,
      // permanently-visible leftover). Loop by live length instead so pushes made during
      // this same pass are picked up and still get their update()/dispose() lifecycle.
      const survivors: typeof this.effects = [];
      for (let i = 0; i < this.effects.length; i++) {
        const e = this.effects[i];
        if (e.update(dt)) survivors.push(e); else e.dispose();
      }
      this.effects = survivors;
    }
    this.boss?.update(dt, t); // Majin Buu: idle look-around, facing ease, squash/flash
    // Almost-imperceptible rim-light drift so highlights crawl and the scene never freezes.
    this.rimCyan.position.x = -12 + Math.sin(t * 0.07) * 2.5;
    this.rimViolet.position.x = 12 + Math.cos(t * 0.05) * 2.5;
    this.updateDynamicLights(t, dt);
    this.updateQualityGovernor(realDt, dt, t);
    this.composer.render();
  }

  /** FPS governor for the GTAO pass: if the smoothed frame rate sits under ~45fps for
   *  3 continuous seconds (outside cutscenes, which legitimately spike frame cost),
   *  drop the pass for the rest of the session. The first seconds after load are
   *  ignored — shader compilation makes them meaningless. */
  private updateQualityGovernor(realDt: number, dt: number, t: number): void {
    this.fpsEma += (1 / Math.max(realDt, 1e-4) - this.fpsEma) * Math.min(1, dt * 2);
    if (!this.gtao.enabled || t < 6 || this.killcamActive || this.nukeActive || this.bossDeathActive) {
      this.aoBadT = 0;
      return;
    }
    if (this.fpsEma < 45) {
      this.aoBadT += dt;
      if (this.aoBadT > 3) {
        this.gtao.enabled = false;
        this.aoAutoOff = true;
        console.info("[view] ambient occlusion auto-disabled — frame rate below 45fps");
      }
    } else {
      this.aoBadT = 0;
    }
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
      const off = (BOSS_FOOTPRINT - 1) / 2;
      const dx = this.worldX(targetX) - this.worldX(b.cx + off);
      const dz = this.worldZ(targetY) - this.worldZ(b.cy + off);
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

  /** EMP Shock caught Buu's footprint: the same squash reaction as a hit, but a cyan
   *  shockwave (not red) so it reads as "disabled" rather than "damaged". */
  bossStunned(): void {
    if (!this.boss || !this.state) return;
    const b = this.state.boss;
    if (!b) return;
    const off = (BOSS_FOOTPRINT - 1) / 2;
    this.boss.hit();
    this.spawnShockwave(Math.round(b.cx + off), Math.round(b.cy + off), "#6fd6ff");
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

  /** A big pink particle blast centred on Buu — used at the "big bang" beat of his
   *  death cinematic. `scale` widens the burst (bigger radius/count) for the death
   *  moment vs. a routine effect. Also reused by viewEffects.ts (Ki Blast Barrage
   *  impacts), so not private. */
  spawnBossBlast(cx: number, cy: number, cz: number, scale = 1): void {
    const COUNT = Math.round(70 * scale);
    const positions = new Float32Array(COUNT * 3);
    const vel = new Float32Array(COUNT * 3);
    for (let i = 0; i < COUNT; i++) {
      positions[i * 3] = cx; positions[i * 3 + 1] = cy; positions[i * 3 + 2] = cz;
      const ang = Math.random() * Math.PI * 2;
      const up = Math.random() * Math.PI * 0.6;
      const spd = (2 + Math.random() * 4) * scale;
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

  bossDeathRunning(): boolean { return this.bossDeathActive; }

  /** Hard-stop any in-flight boss death cutscene (used on leave/kick): restores camera
   *  + bloom + exposure, tears down the overlay, and disposes the boss token if it's
   *  still alive (syncBoss no longer disposes it once state.boss goes undefined — this
   *  cutscene owns that). Safe to call when nothing is running. */
  cancelBossDeathCinematic(): void { if (this.bossDeathCleanup) { this.bossDeathCleanup(); this.bossDeathCleanup = null; } }

  /** Buu's death cutscene (~5s): flinch → push-in → glow-crack build-up → the big bang
   *  (particle burst, token disposed) → aftermath hold → ease back to the resting camera.
   *  Mirrors startKillcam/startNukeCinematic — OWNS the camera + bloom + tone-map exposure
   *  for its duration and restores all three. Calls onComplete once the camera has settled
   *  back (the App then shows the results screen / win fanfare). Safe to call even if the
   *  token is somehow already gone (fires onComplete immediately). */
  startBossDeathCinematic(x: number, y: number, onComplete: () => void, onAudio: AudioCb): void {
    // Cancel any in-flight boss-death cutscene so a freak double-fire can't double-drive
    // the camera or leak its overlay/token.
    if (this.bossDeathCleanup) { this.bossDeathCleanup(); this.bossDeathCleanup = null; }

    const state = this.state;
    const boss = this.boss;
    if (!state || !boss) { onComplete(); return; }

    const elev = state.tiles[Math.round(y) * state.width + Math.round(x)]?.elevation ?? 0;
    const D = new THREE.Vector3(this.worldX(x), this.tileTopY(elev) + 0.5, this.worldZ(y));

    // Framing basis: `dir` points from board centre out to Buu (mirrors the killcam/nuke
    // convention); `side` is the horizontal perpendicular we drift across.
    const UP = new THREE.Vector3(0, 1, 0);
    const dir = new THREE.Vector3(D.x, 0, D.z);
    if (dir.lengthSq() < 0.4) dir.set(0, 0, 1); else dir.normalize();
    const side = new THREE.Vector3(-dir.z, 0, dir.x);
    const savedPos = this.camera.position.clone();
    const at = (a: number, b: number, c: number) =>
      D.clone().addScaledVector(dir, a).addScaledVector(side, b).addScaledVector(UP, c);

    interface Shot { from: THREE.Vector3; to: THREE.Vector3; lookFrom: THREE.Vector3; lookTo: THREE.Vector3; dur: number; shake: number }
    // Beat breakdown (~5.0s total): FLINCH telegraph, PUSH toward Buu, GLOW crack-up hold,
    // BANG the big blast, HOLD on the aftermath, RETURN to the resting camera.
    const FLINCH = 0.3, PUSH = 0.9, GLOW = 1.3, BANG = 0.3, HOLD = 1.7, RETURN = 0.5;
    const closeIn = at(1.9, 0.3, 1.5), holdPos = at(1.4, -0.25, 1.15), bangPos = at(0.95, 0.0, 0.85), wide = at(3.4, 1.1, 2.8);
    const shots: Shot[] = [
      { from: savedPos, to: savedPos, lookFrom: D.clone().addScaledVector(UP, 0.3), lookTo: D.clone().addScaledVector(UP, 0.3), dur: FLINCH, shake: 0 },
      { from: savedPos, to: closeIn, lookFrom: D.clone().addScaledVector(UP, 0.3), lookTo: D.clone().addScaledVector(UP, 0.6), dur: PUSH, shake: 0 },
      { from: closeIn, to: holdPos, lookFrom: D.clone().addScaledVector(UP, 0.6), lookTo: D.clone().addScaledVector(UP, 0.75), dur: GLOW, shake: 0.008 },
      { from: holdPos, to: bangPos, lookFrom: D.clone().addScaledVector(UP, 0.75), lookTo: D.clone().addScaledVector(UP, 0.7), dur: BANG, shake: 0.06 },
      { from: bangPos, to: wide, lookFrom: D.clone().addScaledVector(UP, 0.7), lookTo: D.clone().addScaledVector(UP, 0.4), dur: HOLD, shake: 0.02 },
      { from: wide, to: savedPos, lookFrom: D.clone().addScaledVector(UP, 0.4), lookTo: new THREE.Vector3(0, 0, 0), dur: RETURN, shake: 0 },
    ];
    const tGlow = FLINCH + PUSH;             // 1.2s — glow crack-up begins
    const tBang = tGlow + GLOW;              // 2.5s — the big bang
    const tHold = tBang + BANG;              // 2.8s — aftermath begins
    const tReturn = tHold + HOLD;            // 4.5s — camera eases home

    // --- DOM overlay: letterbox bars (reuses the killcam/nuke styling) ---
    const overlay = document.createElement("div");
    overlay.className = "killcam bossdeathcam";
    overlay.style.setProperty("--kc", "#ff3bd0");
    const title = document.createElement("div"); title.className = "kc-title";
    const kicker = document.createElement("div"); kicker.className = "kc-kicker"; kicker.textContent = "FINAL BLOW";
    const who = document.createElement("div"); who.className = "kc-name"; who.textContent = "MAJIN BUU";
    const by = document.createElement("div"); by.className = "kc-by"; by.textContent = "defeated";
    title.append(kicker, who, by);
    const barTop = document.createElement("div"); barTop.className = "kc-bar kc-top";
    const barBottom = document.createElement("div"); barBottom.className = "kc-bar kc-bottom";
    overlay.append(barTop, barBottom, title);
    document.body.append(overlay);
    requestAnimationFrame(() => overlay.classList.add("kc-on"));
    const titleTimer = window.setTimeout(() => overlay.classList.add("kc-show-title"), Math.round(tBang * 1000));

    // --- camera + bloom + exposure takeover ---
    this.bossDeathActive = true;
    const bloomBase = this.bloom.strength;
    const expBase = this.renderer.toneMappingExposure;
    const EXP_FLOOR = 0.42;
    onAudio("boss_hit"); // 0.0s — the flinch
    boss.hit(); // exaggerated squash/red-flash reaction, reused from the normal hit feedback

    let elapsed = 0, lastShot = -1, chargeAudioDone = false, bangDone = false, settleAudioDone = false;
    const tmpLook = new THREE.Vector3();
    // teardown = restore camera/bloom/exposure + dispose the (still-alive) token + remove
    // the overlay (idempotent, no onComplete). finish = teardown + fire onComplete exactly
    // once. cancelBossDeathCinematic() runs teardown alone so a mid-cutscene leave doesn't
    // surface the results screen.
    let torn = false, finished = false;
    const teardown = () => {
      if (torn) return; torn = true;
      window.clearTimeout(titleTimer);
      this.camera.position.copy(savedPos);
      this.camera.lookAt(0, 0, 0);
      this.bloom.strength = bloomBase;
      this.renderer.toneMappingExposure = expBase;
      this.bossDeathActive = false;
      if (this.boss === boss) { boss.dispose(); this.boss = null; }
      overlay.classList.remove("kc-on", "kc-show-title");
      window.setTimeout(() => overlay.remove(), 460);
      if (this.bossDeathCleanup === teardown) this.bossDeathCleanup = null;
    };
    const finish = () => { if (finished) return; finished = true; teardown(); onComplete(); };
    this.bossDeathCleanup = teardown;

    this.effects.push({
      update: (dt) => {
        if (!this.bossDeathActive) return false; // externally cancelled (teardown ran)
        elapsed += dt;

        // Glow crack-up: pulse the token's colour/emissive toward white-hot as the bang nears.
        if (elapsed >= tGlow && elapsed < tBang) {
          if (!chargeAudioDone) { chargeAudioDone = true; onAudio("boss_death_charge"); }
          const k = (elapsed - tGlow) / GLOW;
          const pulse = 0.06 * Math.sin(elapsed * 14);
          boss.setDeathGlow(Math.min(1, k * k + pulse));
        } else if (elapsed >= tBang && !bangDone) {
          bangDone = true;
          boss.setDeathGlow(1);
          this.spawnShockwave(x, y, "#ff3bd0");
          this.spawnBossBlast(D.x, D.y, D.z, 1.8);
          onAudio("boss_destroy");
          // The showpiece hides/disposes the token right at the instant of the blast so
          // it doesn't linger through the aftermath.
          if (this.boss === boss) { boss.setVisible(false); boss.dispose(); this.boss = null; }
        } else if (elapsed >= tReturn - 0.05 && !settleAudioDone) {
          settleAudioDone = true;
          onAudio("boss_death_settle");
        }

        // camera: walk the shot list (smoothstep within each shot)
        let acc = 0, idx = 0;
        for (; idx < shots.length; idx++) { if (elapsed < acc + shots[idx].dur) break; acc += shots[idx].dur; }
        if (idx >= shots.length) { finish(); return false; }
        const sh = shots[idx];
        const local = (elapsed - acc) / sh.dur;
        const e = local * local * (3 - 2 * local);
        this.camera.position.lerpVectors(sh.from, sh.to, e);
        if (sh.shake > 0) {
          const decay = idx === 4 ? Math.max(0, 1 - local * 1.4) : 1; // shake settles across the aftermath hold
          const amp = sh.shake * decay;
          const tt = elapsed * 40;
          this.camera.position.x += Math.sin(tt) * amp;
          this.camera.position.y += Math.sin(tt * 1.7 + 1.3) * amp;
        }
        tmpLook.lerpVectors(sh.lookFrom, sh.lookTo, e);
        this.camera.lookAt(tmpLook);
        if (idx !== lastShot) { lastShot = idx; if (idx === 1) onAudio("killcam_whoosh", { i: 0 }); }

        // bloom punches at the bang then eases off; exposure crushes across the push-in/
        // glow build then eases back to normal over the RETURN shot.
        if (elapsed >= tBang) {
          const fade = Math.max(0, 1 - (elapsed - tBang) / HOLD);
          this.bloom.strength = bloomBase + 0.55 * fade * fade;
        }
        // exposure: snap-darken at the flinch, then ease back to normal across the RETURN
        // shot so we hand the resting camera a fully-lit board.
        const ret = idx === shots.length - 1 ? e : 0; // smoothstep of the RETURN shot
        this.renderer.toneMappingExposure = expBase * (EXP_FLOOR + (1 - EXP_FLOOR) * ret);
        return true;
      },
      // normal completion calls finish() itself; dispose is a teardown safety net (an
      // external cancel must NOT re-fire onComplete).
      dispose: () => teardown(),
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

  /** Player communication ping: a sharp downward-pointing marker (cone over a
   *  cylinder shaft) that snaps in instantly at the exact clicked world position
   *  — no tile-snapping — punches down onto the board, then flashes a quick
   *  impact ring and cuts out. Purely cosmetic; driven by the networked
   *  boardPing message. `x`/`y` are fractional board coordinates. */
  spawnPing(x: number, y: number, colorHex: string): void {
    if (!this.state) return;
    const tx = Math.min(this.state.width - 1, Math.max(0, Math.floor(x)));
    const ty = Math.min(this.state.height - 1, Math.max(0, Math.floor(y)));
    const elev = this.state.tiles[ty * this.state.width + tx]?.elevation ?? 0;
    const cx = this.worldX(x), groundY = this.tileTopY(elev) + 0.03, cz = this.worldZ(y);
    const color = new THREE.Color(colorHex);

    const group = new THREE.Group();
    group.position.set(cx, groundY, cz);
    group.renderOrder = 9;

    // Downward-pointing arrow: cone tip + short shaft, unlit + additive so it
    // reads instantly against any lighting/background.
    const mat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 1, depthWrite: false, blending: THREE.AdditiveBlending });
    const tip = new THREE.Mesh(new THREE.ConeGeometry(0.14, 0.32, 12), mat);
    tip.rotation.x = Math.PI; // point downward
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.045, 0.5, 10), mat);
    const DROP_H = 1.4; // height the marker drops from
    tip.position.y = 0.16;
    shaft.position.y = 0.16 + 0.16 + 0.25;
    group.add(tip, shaft);
    group.position.y = groundY + DROP_H;
    this.scene.add(group);

    // Impact flash ring, hidden until touchdown.
    const ringGeo = new THREE.RingGeometry(0.1, 0.22, 32);
    const ringMat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending });
    const ring = new THREE.Mesh(ringGeo, ringMat);
    ring.rotation.x = -Math.PI / 2;
    ring.position.set(cx, groundY, cz);
    ring.renderOrder = 8;
    this.scene.add(ring);

    const DROP_TIME = 0.09; // near-instant, decisive strike
    const HOLD_TIME = 0.35; // sits planted so it's clearly visible
    const FADE_TIME = 0.22;
    const LIFE = DROP_TIME + HOLD_TIME + FADE_TIME;
    let life = 0;
    let landed = false;
    this.effects.push({
      update: (dt) => {
        life += dt;
        if (life <= DROP_TIME) {
          const t = 1 - Math.pow(1 - life / DROP_TIME, 3); // ease-out drop
          group.position.y = groundY + DROP_H * (1 - t);
        } else {
          group.position.y = groundY;
          if (!landed) {
            landed = true;
            ringMat.opacity = 0.9;
            ring.scale.setScalar(1);
          }
        }
        if (life > DROP_TIME) {
          const rt = Math.min(1, (life - DROP_TIME) / (HOLD_TIME + FADE_TIME));
          ring.scale.setScalar(1 + rt * 2.6);
          ringMat.opacity = 0.9 * (1 - rt);
        }
        if (life > DROP_TIME + HOLD_TIME) {
          const ft = Math.min(1, (life - DROP_TIME - HOLD_TIME) / FADE_TIME);
          mat.opacity = 1 - ft;
        }
        return life < LIFE;
      },
      dispose: () => {
        this.scene.remove(group); tip.geometry.dispose(); shaft.geometry.dispose(); mat.dispose();
        this.scene.remove(ring); ringGeo.dispose(); ringMat.dispose();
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
    group.traverse((c) => { if ((c as THREE.Mesh).isMesh) c.castShadow = true; });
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
    body.scale.y = 0.62; body.castShadow = true; g.add(body);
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

  /** A short, decaying camera shake (skipped while a killcam owns the camera). Not
   *  private: viewEffects.ts (bossKiBlastBarrage) calls it via `this`. */
  cameraShake(intensity: number, duration: number): void {
    if (this.killcamRunning() || this.nukeActive || this.bossDeathActive) return; // a cutscene owns the camera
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
  startNukeCinematic(savedX: number, savedY: number, onComplete: () => void, onAudio: AudioCb, onDetonate?: () => void): void {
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
    // ~3x the original pacing — the box seals shut over a slow 3s, the warhead takes
    // another 3s to scream down, then the mushroom cloud gets a long, suspenseful bloom.
    const SEAL = 3.0, FALL = 3.0, BLOOM = 8.1, RETURN = 2.85;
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
          // Sync the real (post-wipe) board state exactly at the moment of detonation —
          // NOT before — so pieces dissolve and scorched-tile obsidian husks appear right
          // as the flash goes off, instead of the whole board turning to obsidian while
          // the box is still sealing / the warhead is still falling.
          onDetonate?.();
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
          const rk = Math.min(1, d2 / 3.3);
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
        const shake = detonated ? 0.42 * Math.max(0, 1 - (elapsed - tDet) / 4.8) : 0;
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

  /** An expanding flat ring on the tile top — the impact shockwave of a capture. Not
   *  private — viewEffects.ts effect methods call it via `this`. */
  spawnShockwave(x: number, y: number, colorHex: string): void {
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
    this.gtao.setSize(w, h);
  }
}
