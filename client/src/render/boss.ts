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
  /** Recolor the token (e.g. for the Goblins orb's shrunken green minions) — the face
   *  art stays Buu's, only the body/cap/glow shift. Defaults to Majin Buu's pink/purple. */
  bodyColor?: number;
  topColor?: number;
  bottomColor?: number;
  glowColor?: number;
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
  // Idle "look around": every ~4s, glance left then right then settle (usually back to
  // forward, occasionally onto a random face instead). glanceQueue holds the remaining
  // {faceIndex, hold} steps of the current glance; glanceTimer paces the next cycle.
  private glanceTimer = randRange(3.2, 4.4);
  private glanceQueue: { index: number; hold: number }[] = [];
  private glanceStepTime = 0;

  private targetRotY = 0;
  private hitTime = -1;   // seconds into the squash/stretch reaction (-1 = idle)
  private flashTime = -1; // seconds into the red flash (-1 = idle)
  private roarTime = -1;  // seconds into the inhale-then-punch reaction (-1 = idle)
  private baseY = 0;
  private bobPhase = Math.random() * Math.PI * 2;
  private positioned = false;
  private targetPos = new THREE.Vector3();

  private baseSideColor: THREE.Color;
  private baseTopColor: THREE.Color;
  private baseGlow: THREE.Color;

  constructor(scene: THREE.Scene, opts: BossTokenOpts) {
    this.height = opts.height;
    const bodyColor = opts.bodyColor ?? BODY_COLOR;
    const topColor = opts.topColor ?? TOP_COLOR;
    const bottomColor = opts.bottomColor ?? BOTTOM_COLOR;
    const glowColor = opts.glowColor ?? GLOW_COLOR;
    this.baseSideColor = new THREE.Color(bodyColor);
    this.baseTopColor = new THREE.Color(topColor);
    this.baseGlow = new THREE.Color(glowColor);

    // Pivot at the base (translate up by height/2) so a vertical squash compresses
    // the token DOWN onto the board rather than around its middle.
    const geo = new THREE.CylinderGeometry(opts.radius, opts.radius * 1.04, opts.height, 56, 1);
    geo.translate(0, opts.height / 2, 0);

    // Multi-material: [side, top cap, bottom cap]. The cap carries the face texture.
    this.sideMat = new THREE.MeshStandardMaterial({ color: bodyColor, roughness: 0.5, metalness: 0.12, emissive: glowColor, emissiveIntensity: 0.2 });
    this.topMat = new THREE.MeshStandardMaterial({ color: topColor, roughness: 0.55, metalness: 0.04, emissive: glowColor, emissiveIntensity: 0.12 });
    this.bottomMat = new THREE.MeshStandardMaterial({ color: bottomColor, roughness: 0.7, metalness: 0.1 });
    this.mesh = new THREE.Mesh(geo, [this.sideMat, this.topMat, this.bottomMat]);
    this.mesh.castShadow = true; // the boss is the biggest thing on the board — ground it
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

  /** Place (or re-target) the token; `y` is the resting base height (tile top). The
   *  first call snaps instantly (spawn); later calls glide toward the new spot over a
   *  few frames in update() — used for Buu's per-round chase step. */
  setPosition(x: number, y: number, z: number): void {
    this.baseY = y;
    this.targetPos.set(x, y, z);
    if (!this.positioned) {
      this.positioned = true;
      this.group.position.set(x, y, z);
    }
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

  /** Trigger the "fresh chase target" reaction: an inhale squash then a punch-out
   *  overshoot, no red flash — distinct from hit()'s damage feedback. */
  roar(): void {
    this.roarTime = 0;
  }

  /** Death-cinematic glow pulse: lerps colour/emissive from base toward white-hot as
   *  `k` (0→1) climbs, driven externally frame-by-frame by startBossDeathCinematic in
   *  the run-up to the "big bang" beat. Extends the same base→flash lerp infrastructure
   *  hit()'s flash uses, just toward white instead of red and driven by the caller. */
  setDeathGlow(k: number): void {
    const amt = THREE.MathUtils.clamp(k, 0, 1);
    const white = new THREE.Color(0xffffff);
    this.sideMat.color.copy(this.baseSideColor).lerp(white, amt);
    this.topMat.color.copy(this.baseTopColor).lerp(white, amt);
    this.sideMat.emissive.copy(this.baseGlow).lerp(white, amt);
    this.topMat.emissive.copy(this.baseGlow).lerp(white, amt);
    this.sideMat.emissiveIntensity = 0.2 + amt * 2.2;
    this.topMat.emissiveIntensity = 0.12 + amt * 2.2;
  }

  /** World-space position of the cap centre (the beam muzzle), into `out`. */
  muzzle(out: THREE.Vector3): THREE.Vector3 {
    return out.set(this.group.position.x, this.baseY + this.height * this.group.scale.y, this.group.position.z);
  }

  private setFace(index: number): void {
    this.faceIndex = index;
    const tex = this.faceTextures[index];
    if (tex && this.topMat.map !== tex) { this.topMat.map = tex; this.topMat.needsUpdate = true; }
  }

  /** Idle "look around": about every 4s, a quick left→right glance (0.12s a side),
   *  then settle back on forward — or, occasionally, hold a fully random face instead
   *  until the next cycle. Only runs once all three face textures are loaded. */
  private updateIdleGaze(dt: number): void {
    if (this.glanceQueue.length) {
      this.glanceStepTime += dt;
      const step = this.glanceQueue[0];
      if (this.faceIndex !== step.index) this.setFace(step.index);
      if (this.glanceStepTime >= step.hold) {
        this.glanceStepTime = 0;
        this.glanceQueue.shift();
      }
      return;
    }

    this.glanceTimer -= dt;
    if (this.glanceTimer > 0) return;
    this.glanceTimer = randRange(3.2, 4.4);

    const avail = this.faceTextures.map((tx, i) => (tx ? i : -1)).filter((i) => i >= 0);
    if (avail.length < 2) return; // need at least forward + one side loaded

    const left = avail.includes(1) ? 1 : avail[0];
    const right = avail.includes(2) ? 2 : avail[0];
    const forward = avail.includes(0) ? 0 : avail[0];
    // Snappy left/right glance, then settle — usually forward, sometimes a random hold
    // (the hold itself is brief; the face just stays put until the next cycle fires).
    const restIndex = Math.random() < 0.3 ? avail[Math.floor(Math.random() * avail.length)] : forward;
    const restHold = 0.15;
    this.glanceQueue = [
      { index: left, hold: 0.12 },
      { index: right, hold: 0.12 },
      { index: restIndex, hold: restHold },
    ];
    this.glanceStepTime = 0;
  }

  update(dt: number, t: number): void {
    // Glide toward the current target tile (Buu's per-round chase step); Y is handled
    // separately below (breathing bob folded on top of baseY).
    const followSpeed = 1 - Math.exp(-4 * dt);
    this.group.position.x += (this.targetPos.x - this.group.position.x) * followSpeed;
    this.group.position.z += (this.targetPos.z - this.group.position.z) * followSpeed;

    this.updateIdleGaze(dt);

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

    // Roar reaction (inhale squash → punch overshoot → settle, ~0.5s total). Overrides
    // the hit scale if both happen to be active — they don't normally overlap.
    if (this.roarTime >= 0) {
      this.roarTime += dt;
      const SQUASH = 0.15, PUNCH = 0.2;
      if (this.roarTime < SQUASH) {
        const k = this.roarTime / SQUASH;
        sy = THREE.MathUtils.lerp(1, 0.82, k);
        sx = THREE.MathUtils.lerp(1, 1.1, k);
      } else if (this.roarTime < SQUASH + PUNCH) {
        const e = easeOutElastic((this.roarTime - SQUASH) / PUNCH);
        sy = THREE.MathUtils.lerp(0.82, 1.15, e);
        sx = THREE.MathUtils.lerp(1.1, 0.9, e);
      } else {
        const k = Math.min(1, (this.roarTime - SQUASH - PUNCH) / 0.15);
        sy = THREE.MathUtils.lerp(1.15, 1, k);
        sx = THREE.MathUtils.lerp(0.9, 1, k);
        if (k >= 1) this.roarTime = -1;
      }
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
