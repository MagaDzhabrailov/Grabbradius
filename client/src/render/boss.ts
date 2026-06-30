// Majin Buu — a lightweight 2.5D "token" boss: a thick pink/purple cylinder whose
// top cap shows Buu's face. Self-contained presentation: async face loading, an idle
// "look-around" texture swap, quaternion-eased facing, and an on-hit squash/stretch +
// red flash. The View owns scene placement, beams and audio; this owns the token.

import * as THREE from "three";

const FACE_URLS = ["/buu_forward.png", "/buu_left.png", "/buu_right.png"];

const BODY_COLOR = 0x6a1f55;   // dark magenta body (sides)
const BOTTOM_COLOR = 0x3a1030; // darker underside
const TOP_COLOR = 0xff8fe0;    // bright pink cap behind the face texture
const GLOW_COLOR = 0xff3bd0;   // emissive pink (bloom catches the silhouette)
const FLASH_COLOR = new THREE.Color(0xff2233); // on-hit red

export interface BossTokenOpts {
  radius: number;
  height: number;
}

function randRange(min: number, max: number): number {
  return min + Math.random() * (max - min);
}

/** Elastic settle: 0 → fully squashed, 1 → rest, overshooting on the way. */
function easeOutElastic(k: number): number {
  if (k <= 0) return 0;
  if (k >= 1) return 1;
  const c4 = (2 * Math.PI) / 3;
  return Math.pow(2, -10 * k) * Math.sin((k * 10 - 0.75) * c4) + 1;
}

export class BossToken {
  readonly group = new THREE.Group();
  private mesh: THREE.Mesh;
  private sideMat: THREE.MeshStandardMaterial;
  private topMat: THREE.MeshStandardMaterial;
  private bottomMat: THREE.MeshStandardMaterial;
  private readonly height: number;

  private faceTextures: (THREE.Texture | null)[] = [null, null, null];
  private faceIndex = 0;
  private swapTimer = randRange(2, 5);

  private targetRotY = 0;
  private hitTime = -1;   // seconds into the squash/stretch reaction (-1 = idle)
  private flashTime = -1; // seconds into the red flash (-1 = idle)
  private baseY = 0;
  private bobPhase = Math.random() * Math.PI * 2;

  private baseSideColor = new THREE.Color(BODY_COLOR);
  private baseTopColor = new THREE.Color(TOP_COLOR);
  private baseGlow = new THREE.Color(GLOW_COLOR);

  constructor(scene: THREE.Scene, opts: BossTokenOpts) {
    this.height = opts.height;
    // Pivot at the base (translate up by height/2) so a vertical squash compresses
    // the token DOWN onto the board rather than around its middle.
    const geo = new THREE.CylinderGeometry(opts.radius, opts.radius * 1.04, opts.height, 56, 1);
    geo.translate(0, opts.height / 2, 0);

    // Multi-material: [side, top cap, bottom cap]. The cap carries the face texture.
    this.sideMat = new THREE.MeshStandardMaterial({ color: BODY_COLOR, roughness: 0.5, metalness: 0.12, emissive: GLOW_COLOR, emissiveIntensity: 0.2 });
    this.topMat = new THREE.MeshStandardMaterial({ color: TOP_COLOR, roughness: 0.55, metalness: 0.04, emissive: GLOW_COLOR, emissiveIntensity: 0.12 });
    this.bottomMat = new THREE.MeshStandardMaterial({ color: BOTTOM_COLOR, roughness: 0.7, metalness: 0.1 });
    this.mesh = new THREE.Mesh(geo, [this.sideMat, this.topMat, this.bottomMat]);
    this.group.add(this.mesh);
    scene.add(this.group);

    this.loadFaces();
  }

  /** Async-load the three face PNGs; the cap shows a solid pink until they arrive. */
  private loadFaces(): void {
    const loader = new THREE.TextureLoader();
    FACE_URLS.forEach((url, i) => {
      loader.load(url, (tex) => {
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.anisotropy = 8;
        this.faceTextures[i] = tex;
        if (i === this.faceIndex && !this.topMat.map) {
          this.topMat.map = tex;
          this.topMat.needsUpdate = true;
        }
      });
    });
  }

  /** Place the token; `y` is the resting base height (tile top). */
  setPosition(x: number, y: number, z: number): void {
    this.baseY = y;
    this.group.position.set(x, y, z);
  }

  setVisible(v: boolean): void {
    this.group.visible = v;
  }

  /** Turn to face a world-space heading (radians around Y); eased in update(). */
  face(angleY: number): void {
    this.targetRotY = angleY;
  }

  /** Trigger the double-feedback hit reaction (squash/stretch + red flash). */
  hit(): void {
    this.hitTime = 0;
    this.flashTime = 0;
  }

  /** World-space position of the cap centre (the beam muzzle), into `out`. */
  muzzle(out: THREE.Vector3): THREE.Vector3 {
    return out.set(this.group.position.x, this.baseY + this.height * this.group.scale.y, this.group.position.z);
  }

  update(dt: number, t: number): void {
    // Idle "look around": randomly swap the face texture every 2–5s.
    this.swapTimer -= dt;
    if (this.swapTimer <= 0) {
      this.swapTimer = randRange(2, 5);
      const avail = this.faceTextures.map((tx, i) => (tx ? i : -1)).filter((i) => i >= 0);
      if (avail.length) {
        this.faceIndex = avail[Math.floor(Math.random() * avail.length)];
        const tex = this.faceTextures[this.faceIndex];
        if (tex && this.topMat.map !== tex) { this.topMat.map = tex; this.topMat.needsUpdate = true; }
      }
    }

    // Ease rotation toward the faced heading (shortest way around).
    let d = this.targetRotY - this.mesh.rotation.y;
    while (d > Math.PI) d -= Math.PI * 2;
    while (d < -Math.PI) d += Math.PI * 2;
    this.mesh.rotation.y += d * (1 - Math.exp(-6 * dt));

    // Squash & stretch reaction (elastic settle over ~0.36s).
    let sx = 1, sy = 1;
    if (this.hitTime >= 0) {
      const D = 0.36;
      this.hitTime += dt;
      const k = Math.min(1, this.hitTime / D);
      const e = easeOutElastic(k);
      sy = THREE.MathUtils.lerp(0.6, 1, e);
      sx = THREE.MathUtils.lerp(1.18, 1, e);
      if (k >= 1) this.hitTime = -1;
    }
    this.group.scale.set(sx, sy, sx);

    // Red color flash over ~0.2s.
    if (this.flashTime >= 0) {
      const FD = 0.2;
      this.flashTime += dt;
      const amt = 1 - Math.min(1, this.flashTime / FD); // 1 → red, 0 → normal
      this.sideMat.color.copy(this.baseSideColor).lerp(FLASH_COLOR, amt);
      this.topMat.color.copy(this.baseTopColor).lerp(FLASH_COLOR, amt);
      this.sideMat.emissive.copy(this.baseGlow).lerp(FLASH_COLOR, amt);
      this.topMat.emissive.copy(this.baseGlow).lerp(FLASH_COLOR, amt);
      this.sideMat.emissiveIntensity = 0.2 + amt * 1.4;
      this.topMat.emissiveIntensity = 0.12 + amt * 1.4;
      if (this.flashTime >= FD) {
        this.flashTime = -1;
        this.sideMat.color.copy(this.baseSideColor);
        this.topMat.color.copy(this.baseTopColor);
        this.sideMat.emissive.copy(this.baseGlow);
        this.topMat.emissive.copy(this.baseGlow);
        this.sideMat.emissiveIntensity = 0.2;
        this.topMat.emissiveIntensity = 0.12;
      }
    }

    // Subtle idle breathing bob (folded with the squash so it never lifts off-ground).
    const bob = Math.sin(t * 1.3 + this.bobPhase) * 0.04 * sy;
    this.group.position.y = this.baseY + bob;
  }

  dispose(): void {
    this.group.parent?.remove(this.group);
    this.mesh.geometry.dispose();
    this.sideMat.dispose();
    this.topMat.dispose();
    this.bottomMat.dispose();
    for (const tex of this.faceTextures) tex?.dispose();
  }
}
