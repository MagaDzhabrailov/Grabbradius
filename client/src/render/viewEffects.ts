import * as THREE from "three";
import { TileKind, BOSS_FOOTPRINT } from "@quadradius/shared";
import type { ClientGameState, ClientPiece, GameEvent } from "@quadradius/shared";
import { createOrbBodyMesh, ORB_BODY_RADIUS } from "./orb";
import { BossToken } from "./boss";
import { View, TILE, SLAB, ELEV_STEP, PIECE_LIFT, GOBLIN_RADIUS, GOBLIN_HEIGHT } from "./view";
import type { AudioCb, PieceView } from "./view";

// Power-animation effects for View, split out of view.ts to keep that file focused
// on scene/board/piece orchestration. These are attached to View.prototype (declaration
// merged below) so they behave exactly like methods defined in the class body — every
// `this` is the live View instance. main.ts imports this module for its side effect so
// the prototype is augmented before any View is constructed.

declare module "./view" {
  interface View {
  triggerPowerEffect(
      events: GameEvent[],
      prevState: ClientGameState | null,
      onComplete: () => void,
      onAudio: AudioCb,
    ): boolean;
  startClusterBombEffect(
      tiles: { x: number; y: number }[],
      bombMap: Map<string, string>,
      onComplete: () => void,
      onAudio: AudioCb,
    ): void;
  startKamikazeEffect(
      src: { id: string; x: number; y: number },
      targets: { id: string; x: number; y: number }[],
      all: { id: string; x: number; y: number }[],
      onComplete: () => void,
      onAudio: AudioCb,
    ): void;
  startAcidEffect(
      pieces: { id: string; x: number; y: number }[],
      onComplete: () => void,
      onAudio: AudioCb,
    ): void;
  makeObsidianGeo(): THREE.BufferGeometry;
  makeBurntPiece(): THREE.Object3D;
  setHuskEmber(mat: THREE.MeshStandardMaterial, h: number): void;
  startScorchCooldown(
      mesh: THREE.Mesh,
      topStd: THREE.MeshStandardMaterial | null,
      sideStd: THREE.MeshStandardMaterial | null,
      key: string,
    ): void;
  startLavaEffect(
      lavaTiles: { x: number; y: number }[],
      lavaCaps: { id: string; x: number; y: number }[],
      onComplete: () => void,
      onAudio: AudioCb,
    ): void;
  playPickupAnim(pv: PieceView, kind: "outline" | "boosters" | "eyes" | "antenna"): void;
  startTeleportEffect(
      pieceId: string,
      from: { x: number; y: number },
      to: { x: number; y: number },
      onComplete: () => void,
      onAudio: AudioCb,
    ): void;
  startLungeEffect(
      pieceId: string,
      from: { x: number; y: number },
      to: { x: number; y: number },
      killed: { id: string; x: number; y: number } | null,
      onComplete: () => void,
      onAudio: AudioCb,
    ): void;
  startGoblinsEffect(
      paths: {
        id: string;
        start: { x: number; y: number };
        steps: { x: number; y: number }[];
        cause: "wall" | "edge" | "impact";
        killedId?: string;
      }[],
      onComplete: () => void,
      onAudio: AudioCb,
    ): void;
  startSniperEffect(
      shooterId: string,
      from: { x: number; y: number },
      target: { id: string; x: number; y: number },
      onComplete: () => void,
      onAudio: AudioCb,
      lethal?: boolean,
    ): void;
  startTectonicEffect(onComplete: () => void, onAudio: (evt: string) => void): void;
  startMultiplyEffect(
      pieceId: string,
      from: { x: number; y: number },
      spawnTile: { x: number; y: number },
      onComplete: () => void,
      onAudio: AudioCb,
    ): void;
  startLavaDeathEffect(
      caps: { id: string; x: number; y: number }[],
      onComplete: () => void,
      onAudio: AudioCb,
    ): void;
  startRefurbEffect(
      obsidianTiles: { x: number; y: number }[],
      acidTiles: { x: number; y: number }[],
      onComplete: () => void,
      onAudio: AudioCb,
    ): void;
  startPilferLearnEffect(
      caster: ClientPiece,
      sources: ClientPiece[],
      onComplete: () => void,
      onAudio: AudioCb,
    ): void;
  startBeneficiaryEffect(
      caster: ClientPiece,
      allies: ClientPiece[],
      onComplete: () => void,
      onAudio: AudioCb,
    ): void;
  startEmpShockEffect(
      caster: ClientPiece,
      shocked: ClientPiece[],
      orient: "row" | "column" | "radial",
      onComplete: () => void,
      onAudio: AudioCb,
    ): void;
  startOrbicRehashEffect(
      prevState: ClientGameState,
      dests: { x: number; y: number }[],
      onComplete: () => void,
      onAudio: AudioCb,
    ): void;
  startDoubleTurnEffect(pieceId: string, onComplete: () => void, onAudio: (evt: string) => void): void;
  startRecruitEffect(
      caster: ClientPiece,
      recruited: ClientPiece[],
      newOwnerColor: THREE.Color,
      onComplete: () => void,
      onAudio: AudioCb,
    ): void;
  startShadowStepEffect(
      casterId: string,
      targetId: string,
      casterFrom: { x: number; y: number },
      targetFrom: { x: number; y: number },
      onComplete: () => void,
      onAudio: AudioCb,
    ): void;
  affectedTileKeys(
      state: ClientGameState,
      caster: ClientPiece,
      orientation: "row" | "column" | "radial",
    ): Set<string>;
  clientAllied(state: ClientGameState, a: string, b: string): boolean;
  pieceCarriesPower(p: ClientPiece): boolean;
  bossRoar(cx: number, cy: number): void;
  bossKiBlastBarrage(
      cx: number,
      cy: number,
      targets: { x: number; y: number }[],
      onAudio: AudioCb,
    ): void;
  }
}

// Ki Blast Barrage — the boiling core/edge orb shader. View-space fresnel (not
// world-space) so it's stable regardless of camera position; vertex displacement is a
// cheap sum-of-sines "boil" along the normal rather than a real noise texture, since
// the orb only lives on-screen for ~1s.
const kiOrbVertex = /* glsl */ `
  uniform float uTime;
  uniform float uBoil;
  varying vec3 vNormalV;
  varying vec3 vViewPos;
  varying vec3 vPos;
  void main() {
    vec3 pos = position;
    float n = sin(pos.x * 9.0 + uTime * 14.0) * sin(pos.y * 7.0 - uTime * 11.0) * sin(pos.z * 8.0 + uTime * 9.0);
    pos += normalize(position) * n * uBoil;
    vPos = pos;
    vec4 mv = modelViewMatrix * vec4(pos, 1.0);
    vViewPos = mv.xyz;
    vNormalV = normalize(normalMatrix * normal);
    gl_Position = projectionMatrix * mv;
  }
`;
const kiOrbFragment = /* glsl */ `
  uniform vec3 uCore;
  uniform vec3 uEdge;
  uniform float uTime;
  varying vec3 vNormalV;
  varying vec3 vViewPos;
  varying vec3 vPos;
  void main() {
    vec3 viewDir = normalize(-vViewPos);
    float fres = pow(1.0 - max(dot(normalize(vNormalV), viewDir), 0.0), 2.2);
    float crackle = sin(vPos.x * 20.0 + uTime * 30.0) * sin(vPos.y * 17.0 - uTime * 22.0) * sin(vPos.z * 15.0 + uTime * 18.0);
    vec3 col = mix(uCore, uEdge, clamp(fres * 1.15 + crackle * 0.18, 0.0, 1.0));
    gl_FragColor = vec4(col, 1.0);
  }
`;

  // === Power animation effects ===============================================

  /** Call BEFORE view.setState(newState). Returns true if a cinematic was
   *  started — caller must wait for onComplete before calling setState. */
View.prototype.triggerPowerEffect = function (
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

    if (baseId === "lunge") {
      const mv = events.find((e) => e.type === "moved" && e.pieceId === pa.pieceId);
      if (!mv || mv.type !== "moved") return false;
      const src = prevState.pieces.find((p) => p.id === pa.pieceId);
      if (!src) return false;
      const cap = events.find((e) => e.type === "captured" && e.pieceId !== pa.pieceId);
      const killed = cap && cap.type === "captured" ? { id: cap.pieceId, x: cap.x, y: cap.y } : null;
      this.startLungeEffect(pa.pieceId, { x: src.x, y: src.y }, { x: mv.toX, y: mv.toY }, killed, onComplete, onAudio);
      return true;
    }

    if (baseId === "goblins") {
      const spawns = events.filter((e): e is Extract<GameEvent, { type: "goblinSpawned" }> => e.type === "goblinSpawned");
      if (!spawns.length) return false;
      const paths = spawns.map((sp) => {
        const steps = events
          .filter((e): e is Extract<GameEvent, { type: "goblinMoved" }> => e.type === "goblinMoved" && e.goblinId === sp.goblinId)
          .map((e) => ({ x: e.toX, y: e.toY }));
        const died = events.find((e): e is Extract<GameEvent, { type: "goblinDied" }> => e.type === "goblinDied" && e.goblinId === sp.goblinId);
        const cause = died ? died.cause : "wall";
        let killedId: string | undefined;
        if (died && cause === "impact") {
          const cap = events.find((e): e is Extract<GameEvent, { type: "captured" }> => e.type === "captured" && e.cause === "destroy" && e.x === died.x && e.y === died.y);
          if (cap) killedId = cap.pieceId;
        }
        return { id: sp.goblinId, start: { x: sp.x, y: sp.y }, steps, cause, killedId };
      });
      this.startGoblinsEffect(paths, onComplete, onAudio);
      return true;
    }

    if (baseId === "sniper_sight") {
      const src = prevState.pieces.find((p) => p.id === pa.pieceId);
      if (!src) return false;
      const cap = events.find((e) => e.type === "captured" && e.cause === "destroy");
      if (cap && cap.type === "captured") {
        this.startSniperEffect(pa.pieceId, { x: src.x, y: src.y }, { id: cap.pieceId, x: cap.x, y: cap.y }, onComplete, onAudio, true);
        return true;
      }
      // Jump Proof survives the shot — its shield shatters instead of the piece dying.
      const strip = events.find((e) => e.type === "upgradeStripped" && e.upgrade === "jumpProof");
      if (!strip || strip.type !== "upgradeStripped") return false;
      this.startSniperEffect(pa.pieceId, { x: src.x, y: src.y }, { id: strip.pieceId, x: strip.x, y: strip.y }, onComplete, onAudio, false);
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
};

  // --- Cluster Bomb: 3 bombs fall from the sky one by one -------------------

View.prototype.startClusterBombEffect = function (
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
};

  // --- Kamikaze: plasma lines seek each piece, then simultaneous explosion --

View.prototype.startKamikazeEffect = function (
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
};

  // --- Acidic Blast: pieces bubble like being microwaved, then pop -----------

View.prototype.startAcidEffect = function (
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
};

  // --- Obsidian rock geometry (unique per piece) ----------------------------

  /** Creates a randomised irregular low-poly rock for scorched/obsidian tiles. */
View.prototype.makeObsidianGeo = function (): THREE.BufferGeometry {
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
};

  // --- Burnt husks: charred replicas of the piece that died here -------------

  /** A blackened, slightly slumped replica of the current piece style — the husk left
   *  after a piece burns in lava. Its single charred material (returned via
   *  userData.emberMat) carries an emissive ember the cool-down fades molten → black. */
View.prototype.makeBurntPiece = function (): THREE.Object3D {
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
};

  /** Drive a husk's ember by hotness `h` (0 = dead-black char, 1 = molten orange). */
View.prototype.setHuskEmber = function (mat: THREE.MeshStandardMaterial, h: number): void {
    const k = Math.max(0, Math.min(1, h));
    mat.emissive.setRGB(1.0 * k, 0.26 * k, 0.03 * k);
    mat.emissiveIntensity = 1.7 * k;
    mat.color.setRGB(0.04 + 0.16 * k, 0.04 + 0.04 * k, 0.045); // warms slightly while hot
};

  /** Lava expired on this tile: instead of snapping to ash, glow hot and cool over ~3s —
   *  the tile material lerps lava → scorched while the husk's ember dies out. */
View.prototype.startScorchCooldown = function (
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
};

  // --- Lava: tiles shake, pieces heat to red then obsidianify ----------------

View.prototype.startLavaEffect = function (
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
};

  // --- Permanent power-up acquisition animations (heavy / mechanical) --------

View.prototype.playPickupAnim = function (pv: PieceView, kind: "outline" | "boosters" | "eyes" | "antenna"): void {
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
};

  // --- Teleport: shake → flash out → reappear at destination ----------------

View.prototype.startTeleportEffect = function (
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
};

  // --- Lunge: a rickety wooden catapult hurls the piece 3 tiles ---------------

View.prototype.startLungeEffect = function (
    pieceId: string,
    from: { x: number; y: number },
    to: { x: number; y: number },
    killed: { id: string; x: number; y: number } | null,
    onComplete: () => void,
    onAudio: AudioCb,
  ): void {
    const pv = this.pieceMeshes.get(pieceId);
    if (!pv) { onComplete(); return; }

    const fromElev = this.state?.tiles[from.y * this.w + from.x]?.elevation ?? 0;
    const toElev = this.state?.tiles[to.y * this.w + to.x]?.elevation ?? 0;
    const fWX = this.worldX(from.x), fWY = this.tileTopY(fromElev) + PIECE_LIFT, fWZ = this.worldZ(from.y);
    const tWX = this.worldX(to.x), tWY = this.tileTopY(toElev) + PIECE_LIFT, tWZ = this.worldZ(to.y);
    const heading = Math.atan2(tWX - fWX, tWZ - fWZ);

    // A rough wooden catapult planted on the launch tile, facing the target — four
    // splayed legs, a base, and a throwing arm with a basket that whips forward.
    const woodMat = new THREE.MeshStandardMaterial({ color: 0x5a3a20, roughness: 0.85, metalness: 0.05 });
    const ropeMat = new THREE.MeshStandardMaterial({ color: 0x2a2018, roughness: 0.9 });
    const catapult = new THREE.Group();
    const legGeo = new THREE.BoxGeometry(0.05, 0.34, 0.05);
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      const leg = new THREE.Mesh(legGeo, woodMat);
      leg.position.set(sx * 0.16, 0.17, sz * 0.1 - 0.12);
      leg.rotation.x = sz * 0.12;
      catapult.add(leg);
    }
    const base = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.06, 0.28), woodMat);
    base.position.set(0, 0.34, -0.12);
    catapult.add(base);
    const armPivot = new THREE.Group();
    armPivot.position.set(0, 0.4, -0.12);
    const arm = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.05, 0.62), woodMat);
    arm.position.set(0, 0, 0.19); // offset so the group's origin is the pivot end
    armPivot.add(arm);
    const basket = new THREE.Mesh(new THREE.SphereGeometry(0.09, 8, 6, 0, Math.PI * 2, 0, Math.PI / 2), ropeMat);
    basket.position.set(0, 0.03, 0.48);
    armPivot.add(basket);
    catapult.add(armPivot);
    catapult.position.set(fWX, 0, fWZ);
    catapult.rotation.y = heading;
    this.scene.add(catapult);

    const srcPos = pv.group.position.clone();
    pv.target.copy(srcPos); // freeze the normal lerp — this effect drives position directly

    const scene = this.scene;
    const pieceMeshes = this.pieceMeshes;
    const cinematicKilled = this.cinematicKilled;
    const spawnBurst = (x: number, y: number, color: string) => this.spawnCaptureBurst(x, y, color);
    const WINDUP = 0.32, LAUNCH = 0.42, SETTLE = 0.35;
    let phase: "windup" | "launch" | "settle" = "windup";
    let t = 0;
    armPivot.rotation.x = -0.9; // cocked back at rest
    onAudio("catapult_creak");

    this.effects.push({
      update(dt) {
        t += dt;
        if (phase === "windup") {
          const p = Math.min(t / WINDUP, 1);
          armPivot.rotation.x = -0.9 - p * 0.35;
          if (p >= 1) { phase = "launch"; t = 0; onAudio("catapult_launch"); }
          return true;
        }
        if (phase === "launch") {
          const p = Math.min(t / LAUNCH, 1);
          armPivot.rotation.x = -1.25 + p * 2.0; // whip forward and release
          if (p > 0.15) {
            const ap = (p - 0.15) / 0.85;
            const arcY = Math.sin(ap * Math.PI) * 0.9; // parabolic hop over anything in the way
            pv.group.position.set(fWX + (tWX - fWX) * ap, Math.max(fWY, tWY) + arcY, fWZ + (tWZ - fWZ) * ap);
            pv.group.rotation.x += dt * 14; // tumble mid-air
          }
          if (p >= 1) {
            phase = "settle"; t = 0;
            pv.group.position.set(tWX, tWY, tWZ);
            pv.group.rotation.x = 0;
            onAudio("catapult_impact");
            if (killed) {
              const tv = pieceMeshes.get(killed.id);
              if (tv) tv.group.visible = false;
              pv.group.visible = false;
              cinematicKilled.add(killed.id);
              cinematicKilled.add(pieceId);
              spawnBurst(to.x, to.y, "#ffb020");
            }
          }
          return true;
        }
        // settle: bounce-in scale (skipped when the impact killed both pieces)
        if (killed) { if (t >= 0.12) { setTimeout(onComplete, 40); return false; } return true; }
        const p = Math.min(t / SETTLE, 1);
        const s = 1 + Math.sin(p * Math.PI * 3) * 0.1 * (1 - p);
        pv.group.scale.setScalar(s);
        if (p >= 1) { pv.group.scale.setScalar(1); setTimeout(onComplete, 40); return false; }
        return true;
      },
      dispose() {
        catapult.traverse((c) => { const m = c as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
        woodMat.dispose(); ropeMat.dispose();
        scene.remove(catapult);
        pv.group.rotation.x = 0;
        pv.group.scale.setScalar(1);
        if (!killed) { pv.group.visible = true; pv.group.position.set(tWX, tWY, tWZ); pv.target.set(tWX, tWY, tWZ); }
      },
    });
};

  // --- Goblins: green Buu-minions wander tile-to-tile until they die ---------

View.prototype.startGoblinsEffect = function (
    paths: {
      id: string;
      start: { x: number; y: number };
      steps: { x: number; y: number }[];
      cause: "wall" | "edge" | "impact";
      killedId?: string;
    }[],
    onComplete: () => void,
    onAudio: AudioCb,
  ): void {
    if (!paths.length) { onComplete(); return; }
    const STEP_DUR = 0.16; // one tile per wander-step
    const DIE_DUR = 0.3;
    const BODY_COLOR = 0x2f7d34, TOP_COLOR = 0x74e07f, GLOW_COLOR = 0x36ff5a;

    const scene = this.scene;
    const pieceMeshes = this.pieceMeshes;
    const cinematicKilled = this.cinematicKilled;
    const spawnBurst = (x: number, y: number, color: string) => this.spawnCaptureBurst(x, y, color);
    const elevAt = (x: number, y: number) => this.state?.tiles[y * this.w + x]?.elevation ?? 0;
    const toWorld = (x: number, y: number): THREE.Vector3 =>
      new THREE.Vector3(this.worldX(x), this.tileTopY(elevAt(x, y)), this.worldZ(y));

    let remaining = paths.length;

    for (const path of paths) {
      // Kept upright the whole time — no tumble/roll — so the face art on top stays
      // readable from the top-down camera; it just glides + yaws toward each new tile.
      const tok = new BossToken(scene, { radius: GOBLIN_RADIUS, height: GOBLIN_HEIGHT, bodyColor: BODY_COLOR, topColor: TOP_COLOR, glowColor: GLOW_COLOR });
      const startPos = toWorld(path.start.x, path.start.y);
      tok.setPosition(startPos.x, startPos.y, startPos.z);
      onAudio("goblin_spawn");

      let stepIdx = 0;
      let stepT = 0;
      let dieT = 0;
      let elapsed = 0;
      let phase: "rolling" | "dying" | "done" = path.steps.length ? "rolling" : "dying";
      let diedFired = false;

      // Glide + yaw the token to face the next tile it's stepping onto.
      const advanceStep = () => {
        const cur = stepIdx === 0 ? path.start : path.steps[stepIdx - 1];
        const next = path.steps[stepIdx];
        const w = toWorld(next.x, next.y);
        const from = toWorld(cur.x, cur.y);
        tok.setPosition(w.x, w.y, w.z);
        tok.face(Math.atan2(w.x - from.x, w.z - from.z));
      };
      if (phase === "rolling") advanceStep();

      this.effects.push({
        update(dt: number): boolean {
          elapsed += dt;
          tok.update(dt, elapsed);
          if (phase === "rolling") {
            stepT += dt;
            if (stepT >= STEP_DUR) {
              stepT = 0;
              stepIdx++;
              if (stepIdx >= path.steps.length) phase = "dying";
              else advanceStep();
            }
            return true;
          }
          if (phase === "dying") {
            if (!diedFired) {
              diedFired = true;
              onAudio("goblin_death");
              const last = path.steps.length ? path.steps[path.steps.length - 1] : path.start;
              if (path.cause === "impact" && path.killedId) {
                const tv = pieceMeshes.get(path.killedId);
                if (tv) tv.group.visible = false;
                cinematicKilled.add(path.killedId);
                spawnBurst(last.x, last.y, "#ffb020");
              } else {
                spawnBurst(last.x, last.y, "#36ff5a");
              }
              tok.hit(); // squash + flash as a little "pop"
            }
            dieT += dt;
            if (dieT >= DIE_DUR) {
              phase = "done";
              remaining--;
              if (remaining <= 0) setTimeout(onComplete, 60);
              return false;
            }
            return true;
          }
          return false;
        },
        dispose() {
          tok.dispose();
        },
      });
    }
};

  // --- Sniper Sight: scope emerges, spins, aims, fires projectile ------------

View.prototype.startSniperEffect = function (
    shooterId: string,
    from: { x: number; y: number },
    target: { id: string; x: number; y: number },
    onComplete: () => void,
    onAudio: AudioCb,
    lethal = true,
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
            if (lethal) {
              const pv = pieceMeshes.get(target.id);
              if (pv) pv.group.visible = false;
            }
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
};

  // --- Tectonic Shift: earthquake board shake --------------------------------

View.prototype.startTectonicEffect = function (onComplete: () => void, onAudio: (evt: string) => void): void {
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
};

  // --- Multiply: mitosis — piece pinches then a clone arcs to the new tile --

View.prototype.startMultiplyEffect = function (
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
};

  // --- Lava walk-in death (turn-start kills, no powerActivated event) --------

View.prototype.startLavaDeathEffect = function (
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
};

  // --- Refurb: obsidian evaporates, acid bubbles up, then tiles clear --------

View.prototype.startRefurbEffect = function (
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
};

  // --- Pilfer / Learn: squash-stretched energy orbs sucked from pieces to caster ---

View.prototype.startPilferLearnEffect = function (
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
};

  // --- Beneficiary: spirit-bomb — orbs fly to board center, merge, crash onto caster ---

View.prototype.startBeneficiaryEffect = function (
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
};

  // --- EMP Shock: radial ring or directional wavefronts ------------------------

View.prototype.startEmpShockEffect = function (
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
};

  // --- Orbic Rehash: gather old orbs → implode → fling new orbs to their tiles --

View.prototype.startOrbicRehashEffect = function (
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
};

  // --- Double Turn: quick ring pulse around the caster piece ------------------

View.prototype.startDoubleTurnEffect = function (pieceId: string, onComplete: () => void, onAudio: (evt: string) => void): void {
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
};

  // --- Recruit: cash bricks fly to targets; targets float-flip-land and convert

View.prototype.startRecruitEffect = function (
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
};

  // --- Shadow Step: pieces dive underground, swap, emerge with shadow smoke ----

View.prototype.startShadowStepEffect = function (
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
};

  // --- RCR area helper (mirrors server-side rcrTiles without the shared dep) --

View.prototype.affectedTileKeys = function (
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
};

  /** Client-side allegiance check (mirrors shared areAllies): same owner, or — in teams
   *  mode — the same squad. Used so pilfer/learn/beneficiary cinematics pick the same
   *  pieces the server resolver did. */
View.prototype.clientAllied = function (state: ClientGameState, a: string, b: string): boolean {
    if (a === b) return true;
    const ta = state.players.find((p) => p.id === a)?.team ?? null;
    const tb = state.players.find((p) => p.id === b)?.team ?? null;
    return ta !== null && ta === tb;
};

  /** Does this piece carry anything pilfer/learn could take? Consumables (own inventory or
   *  the public carry-orb count) OR a visible permanent upgrade — the latter is the only
   *  signal observers get for an enemy carrying permanents (so the animation still plays). */
View.prototype.pieceCarriesPower = function (p: ClientPiece): boolean {
    return (p.powers?.length ?? 0) > 0 || !!p.carriesPower ||
      !!p.cueJumpProof || !!p.cueClimb || !!p.cueDiagonal || (p.cueGrow ?? 0) > 0;
};

  /** Buu just (re)picked a chase target: a punch-in reaction distinct from a routine
   *  step — anticipation squash/overshoot on the token + a shockwave ring at his
   *  footprint centre. Cheap and camera-independent, unlike the killcam/nuke cinematics. */
View.prototype.bossRoar = function (cx: number, cy: number): void {
    if (!this.boss) return;
    this.boss.roar();
    const off = (BOSS_FOOTPRINT - 1) / 2;
    this.spawnShockwave(Math.round(cx + off), Math.round(cy + off), "#ffb020");
};

  /** Buu's ultimate: gathers a boiling magenta orb of ki in his hand and fires 3
   *  blasts at random tiles. Four beats: (1) dust + hundreds of pink tendrils get
   *  sucked into his hand, (2) the orb snaps into being and boils, (3) it compresses,
   *  rings snap outward, a beat of silence, then it fires — camera shake + heavy
   *  bloom, (4) the blasts arc in with trailing light and blow up on impact — a
   *  second shake + particle burst per hit. A self-contained "local" cinematic (does
   *  NOT take over the camera like startBossDeathCinematic/startNukeCinematic) — it
   *  only nudges the camera via cameraShake() and bloom.strength, both restored when
   *  it ends. `cx,cy` is the impact centroid (Buu turns to face it); `targets` are
   *  the (up to 3) impact tiles. */
View.prototype.bossKiBlastBarrage = function (
    cx: number,
    cy: number,
    targets: { x: number; y: number }[],
    onAudio: AudioCb,
  ): void {
    if (!this.boss || !this.state || !targets.length) return;
    const boss = this.boss;
    const state = this.state;
    const bState = state.boss;
    if (bState) {
      const off = (BOSS_FOOTPRINT - 1) / 2;
      const dx = this.worldX(cx) - this.worldX(bState.cx + off);
      const dz = this.worldZ(cy) - this.worldZ(bState.cy + off);
      boss.face(Math.atan2(dx, dz));
    }

    const origin = boss.muzzle(new THREE.Vector3());
    origin.y += 0.4; // "in his hand", above the cap
    const groundY = this.tileTopY(0); // Buu's own footprint tiles never warp (see syncBoss)

    // --- timeline (seconds) ---
    const CHARGE = 0.85, ORB = 0.75, COMPRESS = 0.22, SILENCE = 0.1, FLIGHT = 0.42, AFTERMATH = 0.9;
    const tOrb = CHARGE;
    const tCompress = tOrb + ORB;
    const tFire = tCompress + COMPRESS + SILENCE;
    const tImpact = tFire + FLIGHT;
    const tEnd = tImpact + AFTERMATH;

    onAudio("boss_kiblast_charge");

    // --- Phase 1a: dust kicked up off the ground around him -------------------
    const DUST_N = 46;
    const dustPos = new Float32Array(DUST_N * 3);
    const dustVel = new Float32Array(DUST_N * 3);
    for (let i = 0; i < DUST_N; i++) {
      const ang = Math.random() * Math.PI * 2;
      const r = 0.6 + Math.random() * 2.1;
      dustPos[i * 3] = origin.x + Math.cos(ang) * r;
      dustPos[i * 3 + 1] = groundY + Math.random() * 0.15;
      dustPos[i * 3 + 2] = origin.z + Math.sin(ang) * r;
      dustVel[i * 3] = (Math.random() - 0.5) * 0.4;
      dustVel[i * 3 + 1] = 0.5 + Math.random() * 0.7;
      dustVel[i * 3 + 2] = (Math.random() - 0.5) * 0.4;
    }
    const dustGeo = new THREE.BufferGeometry();
    dustGeo.setAttribute("position", new THREE.BufferAttribute(dustPos, 3));
    const dustMat = new THREE.PointsMaterial({ size: 0.14, map: this.glowTex, color: new THREE.Color(0x8a7568), transparent: true, opacity: 0.55, depthWrite: false, sizeAttenuation: true });
    const dustPts = new THREE.Points(dustGeo, dustMat);
    dustPts.renderOrder = 6;
    this.scene.add(dustPts);
    let dustLife = 0;
    this.effects.push({
      update: (dt) => {
        dustLife += dt;
        const arr = dustGeo.attributes.position.array as Float32Array;
        for (let i = 0; i < DUST_N; i++) {
          arr[i * 3] += dustVel[i * 3] * dt;
          arr[i * 3 + 1] += dustVel[i * 3 + 1] * dt;
          arr[i * 3 + 2] += dustVel[i * 3 + 2] * dt;
        }
        dustGeo.attributes.position.needsUpdate = true;
        dustMat.opacity = 0.55 * Math.max(0, 1 - dustLife / CHARGE);
        return dustLife < CHARGE;
      },
      dispose: () => { this.scene.remove(dustPts); dustGeo.dispose(); dustMat.dispose(); },
    });

    // --- Phase 1b: hundreds of pink energy tendrils sucked into his hand ------
    const TEN_N = 220;
    const tenStart = new Float32Array(TEN_N * 3);
    const tenPos = new Float32Array(TEN_N * 3);
    const tenDelay = new Float32Array(TEN_N);
    const tenAngle = new Float32Array(TEN_N);
    for (let i = 0; i < TEN_N; i++) {
      const ang = Math.random() * Math.PI * 2;
      const r = 1.4 + Math.random() * 3.2;
      const h = Math.random() * 2.0;
      const x = origin.x + Math.cos(ang) * r;
      const y = groundY + h;
      const z = origin.z + Math.sin(ang) * r;
      tenStart[i * 3] = x; tenStart[i * 3 + 1] = y; tenStart[i * 3 + 2] = z;
      tenPos[i * 3] = x; tenPos[i * 3 + 1] = y; tenPos[i * 3 + 2] = z;
      tenDelay[i] = Math.random() * 0.35;
      tenAngle[i] = ang;
    }
    const tenGeo = new THREE.BufferGeometry();
    tenGeo.setAttribute("position", new THREE.BufferAttribute(tenPos, 3));
    const tenMat = new THREE.PointsMaterial({ size: 0.09, map: this.glowTex, color: new THREE.Color(0xff5fe0), transparent: true, opacity: 0.9, depthWrite: false, blending: THREE.AdditiveBlending, sizeAttenuation: true });
    const tenPts = new THREE.Points(tenGeo, tenMat);
    tenPts.renderOrder = 7;
    this.scene.add(tenPts);
    let tenLife = 0;
    this.effects.push({
      update: (dt) => {
        tenLife += dt;
        const arr = tenGeo.attributes.position.array as Float32Array;
        for (let i = 0; i < TEN_N; i++) {
          const k = Math.max(0, Math.min(1, (tenLife - tenDelay[i]) / (CHARGE - tenDelay[i])));
          const ek = k * k; // ease-in — the pull accelerates as it nears his hand
          const swirl = (1 - ek) * 0.5; // spirals in rather than flying straight
          const ang = tenAngle[i] + ek * 5.0;
          const bx = THREE.MathUtils.lerp(tenStart[i * 3], origin.x, ek);
          const by = THREE.MathUtils.lerp(tenStart[i * 3 + 1], origin.y, ek);
          const bz = THREE.MathUtils.lerp(tenStart[i * 3 + 2], origin.z, ek);
          arr[i * 3] = bx + Math.cos(ang) * swirl;
          arr[i * 3 + 1] = by;
          arr[i * 3 + 2] = bz + Math.sin(ang) * swirl;
        }
        tenGeo.attributes.position.needsUpdate = true;
        tenMat.opacity = 0.9 * Math.min(1, tenLife / 0.15);
        return tenLife < CHARGE;
      },
      dispose: () => { this.scene.remove(tenPts); tenGeo.dispose(); tenMat.dispose(); },
    });

    // --- Phase 2: the boiling orb (built lazily at tOrb) + its arena light-wash ---
    let orbMesh: THREE.Mesh | null = null;
    let orbMat: THREE.ShaderMaterial | null = null;
    let washSprite: THREE.Sprite | null = null;
    let washMat: THREE.SpriteMaterial | null = null;
    const disposeOrb = () => {
      if (orbMesh && orbMat) { this.scene.remove(orbMesh); orbMesh.geometry.dispose(); orbMat.dispose(); orbMesh = null; orbMat = null; }
      if (washSprite && washMat) { this.scene.remove(washSprite); washMat.dispose(); washSprite = null; washMat = null; }
    };

    // Rings that snap outward at the compression beat (phase 3a).
    const spawnEnergyRing = (delay: number, sizeMul: number) => {
      const ringGeo = new THREE.RingGeometry(0.05, 0.16, 40);
      const ringMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0xff3bd0), transparent: true, opacity: 0.9, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending });
      const ring = new THREE.Mesh(ringGeo, ringMat);
      ring.position.copy(origin);
      ring.lookAt(this.camera.position);
      ring.visible = false;
      this.scene.add(ring);
      let life = -delay;
      const LIFE = 0.4;
      this.effects.push({
        update: (dt) => {
          life += dt;
          if (life < 0) return true;
          ring.visible = true;
          const k = Math.min(1, life / LIFE);
          const s = (0.3 + k * 2.6) * sizeMul;
          ring.scale.set(s, s, s);
          ringMat.opacity = 0.9 * (1 - k);
          return life < LIFE;
        },
        dispose: () => { this.scene.remove(ring); ringGeo.dispose(); ringMat.dispose(); },
      });
    };

    // --- Phase 3b: fire — 3 blasts with glowing comet trails, launched together ---
    interface Projectile { mesh: THREE.Mesh; mat: THREE.MeshBasicMaterial; trail: THREE.Mesh; trailMat: THREE.MeshBasicMaterial; from: THREE.Vector3; to: THREE.Vector3; dir: THREE.Vector3 }
    let projectiles: Projectile[] = [];
    const disposeProjectiles = () => {
      for (const p of projectiles) {
        this.scene.remove(p.mesh); p.mesh.geometry.dispose(); p.mat.dispose();
        this.scene.remove(p.trail); p.trail.geometry.dispose(); p.trailMat.dispose();
      }
      projectiles = [];
    };
    const fireProjectiles = () => {
      for (const tgt of targets) {
        const elev = state.tiles[tgt.y * state.width + tgt.x]?.elevation ?? 0;
        const to = new THREE.Vector3(this.worldX(tgt.x), this.tileTopY(elev) + 0.15, this.worldZ(tgt.y));
        const from = origin.clone();
        const dir = to.clone().sub(from).normalize();

        const headMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0xffe0fa), transparent: true, opacity: 1, blending: THREE.AdditiveBlending, depthWrite: false });
        const head = new THREE.Mesh(new THREE.SphereGeometry(0.13, 12, 10), headMat);
        head.position.copy(from);
        head.renderOrder = 9;
        this.scene.add(head);

        // Comet tail: a cylinder whose local +Y (base at the head) points back along
        // -dir, stretched by scale.y — same "translate then orient+scale" trick as
        // spawnBossBeam.
        const trailGeo = new THREE.CylinderGeometry(0.03, 0.1, 1, 8, 1, true);
        trailGeo.translate(0, -0.5, 0);
        const trailMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0xff3bd0), transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
        const trail = new THREE.Mesh(trailGeo, trailMat);
        trail.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
        trail.renderOrder = 8;
        this.scene.add(trail);

        projectiles.push({ mesh: head, mat: headMat, trail, trailMat, from, to, dir });
      }
    };

    // --- master driver: phase transitions, bloom punch, camera shakes ---------
    let elapsed = 0;
    let orbSpawned = false, compressed = false, fired = false, impacted = false;
    const bloomBase = this.bloom.strength;
    const bloomCurve = (el: number): number => {
      if (el < tOrb) return 0.16 * (el / tOrb);
      if (el < tCompress) return 0.16 + 0.5 * ((el - tOrb) / ORB);
      if (el < tFire) return 0.66 + 0.3 * Math.min(1, (el - tCompress) / (COMPRESS + SILENCE));
      if (el < tImpact) return Math.max(0, 0.96 * (1 - (el - tFire) / FLIGHT));
      return Math.max(0, 0.35 * (1 - (el - tImpact) / 0.5));
    };

    this.effects.push({
      update: (dt) => {
        elapsed += dt;

        // Phase 2: form + boil the orb.
        if (!orbSpawned && elapsed >= tOrb) {
          orbSpawned = true;
          orbMat = new THREE.ShaderMaterial({
            uniforms: {
              uTime: { value: 0 }, uBoil: { value: 0.02 },
              uCore: { value: new THREE.Color(0xffffff) }, uEdge: { value: new THREE.Color(0xff2fd0) },
            },
            vertexShader: kiOrbVertex, fragmentShader: kiOrbFragment,
          });
          orbMesh = new THREE.Mesh(new THREE.IcosahedronGeometry(0.4, 3), orbMat);
          orbMesh.position.copy(origin);
          orbMesh.scale.setScalar(0.01);
          orbMesh.renderOrder = 9;
          this.scene.add(orbMesh);

          washMat = new THREE.SpriteMaterial({ map: this.glowTex, color: new THREE.Color(0xff3bd0), transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending });
          washSprite = new THREE.Sprite(washMat);
          washSprite.position.copy(origin);
          washSprite.scale.setScalar(0.1);
          this.scene.add(washSprite);
          onAudio("boss_kiblast_orb");
        }
        if (orbMesh && orbMat && elapsed >= tOrb && elapsed < tFire) {
          orbMat.uniforms.uTime.value = elapsed;
          orbMat.uniforms.uBoil.value = 0.02 + Math.min(1, (elapsed - tOrb) / ORB) * 0.09;
          if (elapsed < tCompress) {
            const k = Math.min(1, (elapsed - tOrb) / 0.18); // snaps in fast, then just sits
            orbMesh.scale.setScalar(THREE.MathUtils.lerp(0.01, 0.62, k * k));
          } else {
            // Phase 3a: compress inward — denser, heavier — then snap the rings out once.
            const ck = Math.min(1, (elapsed - tCompress) / COMPRESS);
            orbMesh.scale.setScalar(THREE.MathUtils.lerp(0.62, 0.4, ck));
            if (!compressed && ck >= 1) {
              compressed = true;
              spawnEnergyRing(0, 1);
              spawnEnergyRing(0.06, 0.7);
            }
          }
          if (washSprite && washMat) {
            const washK = Math.min(1, (elapsed - tOrb) / 0.3);
            washMat.opacity = 0.5 * washK;
            washSprite.scale.setScalar(4.5 + Math.sin(elapsed * 9) * 0.2);
          }
        }

        // Phase 3b: fire — silence has already elapsed by the time we get here.
        if (!fired && elapsed >= tFire) {
          fired = true;
          disposeOrb();
          const flashMat = new THREE.SpriteMaterial({ map: this.glowTex, color: 0xffffff, transparent: true, opacity: 1, depthWrite: false, blending: THREE.AdditiveBlending });
          const flash = new THREE.Sprite(flashMat);
          flash.position.copy(origin);
          flash.scale.setScalar(1.6);
          this.scene.add(flash);
          let flashLife = 0;
          this.effects.push({
            update: (fdt) => {
              flashLife += fdt;
              const k = flashLife / 0.18;
              flashMat.opacity = Math.max(0, 1 - k);
              flash.scale.setScalar(1.6 + k * 1.4);
              return flashLife < 0.18;
            },
            dispose: () => { this.scene.remove(flash); flashMat.dispose(); },
          });
          fireProjectiles();
          onAudio("boss_kiblast_fire");
          this.cameraShake(0.14, 0.4);
        }
        if (fired && !impacted) {
          const pk = Math.min(1, (elapsed - tFire) / FLIGHT);
          const arc = Math.sin(pk * Math.PI) * 0.9; // slight rise-then-fall lob
          for (const p of projectiles) {
            const pos = p.from.clone().lerp(p.to, pk);
            pos.y += arc;
            p.mesh.position.copy(pos);
            p.trail.position.copy(pos);
            const trailLen = Math.min(1.4, 0.3 + pk * 3.2);
            p.trail.scale.set(1, trailLen, 1);
            p.trailMat.opacity = 0.85 * Math.min(1, pk * 4);
          }
          if (elapsed >= tImpact) {
            impacted = true;
            disposeProjectiles();
            for (const tgt of targets) {
              const elev = state.tiles[tgt.y * state.width + tgt.x]?.elevation ?? 0;
              this.spawnShockwave(tgt.x, tgt.y, "#ff3bd0");
              this.spawnBossBlast(this.worldX(tgt.x), this.tileTopY(elev) + 0.25, this.worldZ(tgt.y), 0.85);
            }
            onAudio("boss_kiblast_impact");
            this.cameraShake(0.1, 0.32);
          }
        }

        this.bloom.strength = bloomBase + bloomCurve(elapsed);

        if (elapsed >= tEnd) {
          this.bloom.strength = bloomBase;
          disposeOrb();
          return false;
        }
        return true;
      },
      dispose: () => {
        this.bloom.strength = bloomBase;
        disposeOrb();
        disposeProjectiles();
      },
    });
};
