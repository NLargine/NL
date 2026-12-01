import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { getTerrainHeight, MAP_SIZE } from '../sim/terrain.ts';
import { HEATMAP_RES, type TheaterSimulation } from '../sim/simulation.ts';
import type { CommandMode, Structure } from '../sim/types.ts';

export type CameraPreset = 'tactical' | 'lowOrbit' | 'overview';

export interface OverlayFlags {
  heatmap: boolean;
  intentVectors: boolean;
  sectors: boolean;
}

const MAX_TROOPERS = 220;
const MAX_SKIRMISHERS = 160;
const MAX_MECHS = 80;
const MAX_PROJECTILES = 500;
const MAX_PARTICLES = 700;

interface StructureVisual {
  group: THREE.Group;
  turretHead?: THREE.Object3D;
  core?: THREE.Object3D;
  bodyMat: THREE.MeshStandardMaterial;
  glowMat: THREE.MeshStandardMaterial;
}

interface SectorVisual {
  group: THREE.Group;
  ringMat: THREE.MeshBasicMaterial;
  fillMat: THREE.MeshBasicMaterial;
  pillarMat: THREE.MeshBasicMaterial;
}

export class TheaterRenderer {
  private container: HTMLElement;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private renderer: THREE.WebGLRenderer;
  private composer: EffectComposer;
  private bloomPass: UnrealBloomPass;
  private controls: OrbitControls;

  private terrainMesh!: THREE.Mesh;
  private heatmapMesh!: THREE.Mesh;
  private heatmapData!: Uint8Array;
  private heatmapTex!: THREE.DataTexture;

  private trooperMesh!: THREE.InstancedMesh;
  private skirmisherMesh!: THREE.InstancedMesh;
  private mechMesh!: THREE.InstancedMesh;
  private projectileMesh!: THREE.InstancedMesh;
  private particleMesh!: THREE.InstancedMesh;

  private structureVisuals = new Map<number, StructureVisual>();
  private sectorVisuals = new Map<string, SectorVisual>();
  private sectorGroup = new THREE.Group();
  private intentGroup = new THREE.Group();
  private orbitalGroup = new THREE.Group();
  private shockwaveGroup = new THREE.Group();

  private reticleGroup: THREE.Group;
  private reticleRing: THREE.Mesh;
  private reticleInner: THREE.Mesh;
  private reticleMat: THREE.MeshBasicMaterial;
  private rallyMarker: THREE.Mesh;

  private raycaster = new THREE.Raycaster();
  private pointerNdc = new THREE.Vector2(-99, -99);
  private hoverPoint: THREE.Vector3 | null = null;

  private dummy = new THREE.Object3D();
  private tmpColor = new THREE.Color();
  private shakeIntensity = 0;

  public overlays: OverlayFlags = {
    heatmap: true,
    intentVectors: true,
    sectors: true,
  };

  public activeCommand: CommandMode = 'orbitalStrike';
  private onGroundClick: (x: number, z: number) => void;
  private pointerDownPos = { x: 0, y: 0 };

  constructor(container: HTMLElement, onGroundClick: (x: number, z: number) => void) {
    this.container = container;
    this.onGroundClick = onGroundClick;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x060a0f);
    this.scene.fog = new THREE.FogExp2(0x060a0f, 0.0058);

    const width = container.clientWidth || window.innerWidth;
    const height = container.clientHeight || window.innerHeight;

    this.camera = new THREE.PerspectiveCamera(46, width / height, 0.5, 420);
    this.camera.position.set(-48, 56, 66);

    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.setSize(width, height);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.12;
    container.appendChild(this.renderer.domElement);

    // Post-processing with subtle tactical bloom
    this.composer = new EffectComposer(this.renderer);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloomPass = new UnrealBloomPass(new THREE.Vector2(width, height), 0.58, 0.42, 0.62);
    this.composer.addPass(this.bloomPass);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.065;
    this.controls.maxPolarAngle = Math.PI * 0.44;
    this.controls.minPolarAngle = 0.22;
    this.controls.minDistance = 24;
    this.controls.maxDistance = 148;
    this.controls.target.set(0, 1.5, 0);

    this.setupLights();
    this.buildTerrain();
    this.buildHeatmapOverlay();
    this.buildInstancedMeshes();

    this.scene.add(this.sectorGroup);
    this.scene.add(this.intentGroup);
    this.scene.add(this.orbitalGroup);
    this.scene.add(this.shockwaveGroup);

    // Reticle for player commands
    this.reticleGroup = new THREE.Group();
    this.reticleMat = new THREE.MeshBasicMaterial({
      color: 0xf97316,
      transparent: true,
      opacity: 0.85,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.reticleRing = new THREE.Mesh(new THREE.RingGeometry(0.92, 1.0, 48), this.reticleMat);
    this.reticleRing.rotation.x = -Math.PI / 2;
    this.reticleInner = new THREE.Mesh(
      new THREE.RingGeometry(0.22, 0.28, 24),
      new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.65,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
    );
    this.reticleInner.rotation.x = -Math.PI / 2;
    this.reticleGroup.add(this.reticleRing, this.reticleInner);
    this.reticleGroup.visible = false;
    this.scene.add(this.reticleGroup);

    // Active rally beacon
    this.rallyMarker = new THREE.Mesh(
      new THREE.CylinderGeometry(0.18, 0.18, 12, 10),
      new THREE.MeshBasicMaterial({ color: 0x2dd4bf, transparent: true, opacity: 0.6 })
    );
    this.rallyMarker.visible = false;
    this.scene.add(this.rallyMarker);

    this.bindEvents();
  }

  private setupLights(): void {
    const hemi = new THREE.HemisphereLight(0x88b4d8, 0x0b121b, 0.85);
    this.scene.add(hemi);

    const dir = new THREE.DirectionalLight(0xdbeafe, 1.35);
    dir.position.set(45, 78, 38);
    this.scene.add(dir);

    const tealRim = new THREE.DirectionalLight(0x2dd4bf, 0.65);
    tealRim.position.set(-60, 26, 55);
    this.scene.add(tealRim);

    const orangeRim = new THREE.DirectionalLight(0xf97316, 0.55);
    orangeRim.position.set(60, 28, -55);
    this.scene.add(orangeRim);
  }

  private buildTerrain(): void {
    const segs = 96;
    const geo = new THREE.PlaneGeometry(MAP_SIZE, MAP_SIZE, segs, segs);
    geo.rotateX(-Math.PI / 2);

    const pos = geo.attributes.position;
    const colors = new Float32Array(pos.count * 3);
    const lowCol = new THREE.Color(0x0b1118);
    const midCol = new THREE.Color(0x131c26);
    const highCol = new THREE.Color(0x1f2d3d);
    const c = new THREE.Color();

    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const z = pos.getZ(i);
      const h = getTerrainHeight(x, z);
      pos.setY(i, h);

      const t = Math.max(0, Math.min(1, (h + 1.5) / 8.5));
      if (t < 0.5) {
        c.copy(lowCol).lerp(midCol, t * 2);
      } else {
        c.copy(midCol).lerp(highCol, (t - 0.5) * 2);
      }

      // Subtle topographic contour highlight lines
      const contour = Math.abs((h * 1.15) - Math.round(h * 1.15));
      if (contour < 0.045) {
        c.lerp(new THREE.Color(0x2d4a5e), 0.35);
      }

      colors[i * 3] = c.r;
      colors[i * 3 + 1] = c.g;
      colors[i * 3 + 2] = c.b;
    }

    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geo.computeVertexNormals();

    const mat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.88,
      metalness: 0.18,
      flatShading: true,
    });
    this.terrainMesh = new THREE.Mesh(geo, mat);
    this.scene.add(this.terrainMesh);

    // Subtle tactical grid wireframe lifted slightly above terrain
    const gridMat = new THREE.MeshBasicMaterial({
      color: 0x1e3a4c,
      wireframe: true,
      transparent: true,
      opacity: 0.14,
      depthWrite: false,
    });
    const gridGeo = geo.clone();
    gridGeo.translate(0, 0.06, 0);
    const gridMesh = new THREE.Mesh(gridGeo, gridMat);
    this.scene.add(gridMesh);

    // Outer theater border frame
    const borderGeo = new THREE.EdgesGeometry(new THREE.BoxGeometry(MAP_SIZE, 0.4, MAP_SIZE));
    const borderMat = new THREE.LineBasicMaterial({ color: 0x2dd4bf, transparent: true, opacity: 0.25 });
    const border = new THREE.LineSegments(borderGeo, borderMat);
    border.position.y = 4.2;
    this.scene.add(border);
  }

  private buildHeatmapOverlay(): void {
    this.heatmapData = new Uint8Array(HEATMAP_RES * HEATMAP_RES * 4);
    this.heatmapTex = new THREE.DataTexture(this.heatmapData, HEATMAP_RES, HEATMAP_RES, THREE.RGBAFormat);
    this.heatmapTex.magFilter = THREE.LinearFilter;
    this.heatmapTex.minFilter = THREE.LinearFilter;
    this.heatmapTex.needsUpdate = true;

    const geo = new THREE.PlaneGeometry(MAP_SIZE, MAP_SIZE, 48, 48);
    geo.rotateX(-Math.PI / 2);
    const pos = geo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const z = pos.getZ(i);
      pos.setY(i, getTerrainHeight(x, z) + 0.18);
    }
    const mat = new THREE.MeshBasicMaterial({
      map: this.heatmapTex,
      transparent: true,
      opacity: 0.65,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.heatmapMesh = new THREE.Mesh(geo, mat);
    this.scene.add(this.heatmapMesh);
  }

  private buildInstancedMeshes(): void {
    // Trooper: sleek faceted diamond-prism unit
    const trooperGeo = new THREE.OctahedronGeometry(0.55, 0);
    trooperGeo.scale(0.85, 1.35, 1.15);
    const trooperMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.35,
      metalness: 0.55,
      emissive: 0x111827,
      emissiveIntensity: 0.4,
    });
    this.trooperMesh = new THREE.InstancedMesh(trooperGeo, trooperMat, MAX_TROOPERS);
    this.trooperMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.scene.add(this.trooperMesh);

    // Skirmisher: forward-pointing fast chevron wedge
    const skirmGeo = new THREE.ConeGeometry(0.52, 1.45, 4);
    skirmGeo.rotateX(Math.PI / 2);
    const skirmMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.3,
      metalness: 0.65,
    });
    this.skirmisherMesh = new THREE.InstancedMesh(skirmGeo, skirmMat, MAX_SKIRMISHERS);
    this.skirmisherMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.scene.add(this.skirmisherMesh);

    // Mech: heavy armored chassis
    const mechGeo = new THREE.BoxGeometry(1.15, 1.55, 1.15);
    const mechMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.32,
      metalness: 0.72,
    });
    this.mechMesh = new THREE.InstancedMesh(mechGeo, mechMat, MAX_MECHS);
    this.mechMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.scene.add(this.mechMesh);

    // Projectiles: elongated glowing tracer bolts
    const projGeo = new THREE.BoxGeometry(0.16, 0.16, 1.55);
    const projMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    this.projectileMesh = new THREE.InstancedMesh(projGeo, projMat, MAX_PROJECTILES);
    this.projectileMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.scene.add(this.projectileMesh);

    // Particles: glowing sparks
    const partGeo = new THREE.OctahedronGeometry(0.35, 0);
    const partMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    this.particleMesh = new THREE.InstancedMesh(partGeo, partMat, MAX_PARTICLES);
    this.particleMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.scene.add(this.particleMesh);
  }

  private bindEvents(): void {
    const el = this.renderer.domElement;

    el.addEventListener('pointermove', (e) => {
      const rect = el.getBoundingClientRect();
      this.pointerNdc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      this.pointerNdc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      this.updateHover();
    });

    el.addEventListener('pointerleave', () => {
      this.hoverPoint = null;
      this.reticleGroup.visible = false;
    });

    el.addEventListener('pointerdown', (e) => {
      if (e.button === 0) {
        this.pointerDownPos = { x: e.clientX, y: e.clientY };
      }
    });

    el.addEventListener('pointerup', (e) => {
      if (e.button !== 0) return;
      const dist = Math.hypot(e.clientX - this.pointerDownPos.x, e.clientY - this.pointerDownPos.y);
      if (dist < 6 && this.hoverPoint) {
        this.onGroundClick(this.hoverPoint.x, this.hoverPoint.z);
      }
    });

    window.addEventListener('resize', this.handleResize);
  }

  private updateHover(): void {
    this.raycaster.setFromCamera(this.pointerNdc, this.camera);
    const hits = this.raycaster.intersectObject(this.terrainMesh, false);
    if (hits.length > 0) {
      this.hoverPoint = hits[0].point;
      this.reticleGroup.visible = true;
      this.reticleGroup.position.set(this.hoverPoint.x, this.hoverPoint.y + 0.35, this.hoverPoint.z);
      const radiusMap: Record<CommandMode, number> = {
        rally: 5.5,
        dropPod: 6.5,
        orbitalStrike: 13.5,
        empBarrage: 16.0,
      };
      const colorMap: Record<CommandMode, number> = {
        rally: 0x2dd4bf,
        dropPod: 0x2dd4bf,
        orbitalStrike: 0xf97316,
        empBarrage: 0x38bdf8,
      };
      const r = radiusMap[this.activeCommand];
      this.reticleRing.scale.set(r, r, 1);
      this.reticleMat.color.setHex(colorMap[this.activeCommand]);
    } else {
      this.hoverPoint = null;
      this.reticleGroup.visible = false;
    }
  }

  public handleResize = (): void => {
    const width = this.container.clientWidth || window.innerWidth;
    const height = this.container.clientHeight || window.innerHeight;
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height);
    this.composer.setSize(width, height);
    this.bloomPass.setSize(width, height);
  };

  public addCameraShake(amount: number): void {
    this.shakeIntensity = Math.min(2.0, this.shakeIntensity + amount);
  }

  public setCameraPreset(preset: CameraPreset): void {
    if (preset === 'tactical') {
      this.camera.position.set(-48, 56, 66);
      this.controls.target.set(0, 1.5, 0);
    } else if (preset === 'lowOrbit') {
      this.camera.position.set(-34, 24, 38);
      this.controls.target.set(4, 2, -4);
    } else if (preset === 'overview') {
      this.camera.position.set(0, 108, 22);
      this.controls.target.set(0, 0, 0);
    }
    this.controls.update();
  }

  private createStructureVisual(s: Structure): StructureVisual {
    const group = new THREE.Group();
    const factionHex = s.faction === 'vanguard' ? 0x2dd4bf : 0xf97316;
    const bodyMat = new THREE.MeshStandardMaterial({
      color: s.faction === 'vanguard' ? 0x16313a : 0x3a1e16,
      roughness: 0.45,
      metalness: 0.65,
    });
    const glowMat = new THREE.MeshStandardMaterial({
      color: factionHex,
      emissive: factionHex,
      emissiveIntensity: 1.4,
      roughness: 0.2,
    });

    let turretHead: THREE.Object3D | undefined;
    let core: THREE.Object3D | undefined;

    if (s.kind === 'hq') {
      const base = new THREE.Mesh(new THREE.CylinderGeometry(3.8, 4.8, 2.2, 6), bodyMat);
      base.position.y = 1.1;
      const tower = new THREE.Mesh(new THREE.CylinderGeometry(2.1, 3.0, 3.2, 6), bodyMat);
      tower.position.y = 3.2;
      core = new THREE.Mesh(new THREE.OctahedronGeometry(1.35, 0), glowMat);
      core.position.y = 6.2;
      const ring = new THREE.Mesh(new THREE.TorusGeometry(4.2, 0.16, 8, 24), glowMat);
      ring.rotation.x = Math.PI / 2;
      ring.position.y = 0.4;
      group.add(base, tower, core, ring);
    } else if (s.kind === 'barracks') {
      const hull = new THREE.Mesh(new THREE.BoxGeometry(4.4, 2.0, 3.6), bodyMat);
      hull.position.y = 1.0;
      const pad = new THREE.Mesh(new THREE.BoxGeometry(3.2, 0.25, 2.4), glowMat);
      pad.position.y = 2.08;
      group.add(hull, pad);
    } else if (s.kind === 'extractor') {
      const base = new THREE.Mesh(new THREE.CylinderGeometry(1.9, 2.3, 1.4, 8), bodyMat);
      base.position.y = 0.7;
      core = new THREE.Mesh(new THREE.TorusGeometry(1.45, 0.2, 8, 18), glowMat);
      core.rotation.x = Math.PI / 2;
      core.position.y = 1.85;
      const spire = new THREE.Mesh(new THREE.ConeGeometry(0.65, 2.8, 6), bodyMat);
      spire.position.y = 2.6;
      group.add(base, core, spire);
    } else {
      // Turret
      const base = new THREE.Mesh(new THREE.CylinderGeometry(1.3, 1.75, 1.5, 6), bodyMat);
      base.position.y = 0.75;
      turretHead = new THREE.Group();
      turretHead.position.y = 1.9;
      const pod = new THREE.Mesh(new THREE.BoxGeometry(1.3, 0.9, 1.5), bodyMat);
      const barrelL = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.14, 2.1, 6), glowMat);
      barrelL.rotation.x = Math.PI / 2;
      barrelL.position.set(-0.35, 0.05, 1.2);
      const barrelR = barrelL.clone();
      barrelR.position.x = 0.35;
      turretHead.add(pod, barrelL, barrelR);
      group.add(base, turretHead);
    }

    group.position.set(s.x, s.y, s.z);
    this.scene.add(group);
    return { group, turretHead, core, bodyMat, glowMat };
  }

  public sync(sim: TheaterSimulation, time: number): void {
    // Camera shake
    if (this.shakeIntensity > 0.01) {
      const sx = (Math.random() - 0.5) * this.shakeIntensity;
      const sy = (Math.random() - 0.5) * this.shakeIntensity * 0.6;
      this.camera.position.x += sx;
      this.camera.position.y += sy;
      this.shakeIntensity *= 0.88;
    }

    this.controls.update();

    // Animate reticle
    if (this.reticleGroup.visible) {
      this.reticleInner.rotation.z = time * 1.8;
    }

    // Rally marker
    if (sim.playerRallyPoint) {
      this.rallyMarker.visible = true;
      const ry = getTerrainHeight(sim.playerRallyPoint.x, sim.playerRallyPoint.z);
      this.rallyMarker.position.set(sim.playerRallyPoint.x, ry + 6, sim.playerRallyPoint.z);
    } else {
      this.rallyMarker.visible = false;
    }

    this.syncSectors(sim);
    this.syncStructures(sim, time);
    this.syncUnits(sim);
    this.syncProjectiles(sim);
    this.syncParticles(sim);
    this.syncHeatmap(sim);
    this.syncIntentVectors(sim);
    this.syncOrbitalsAndShockwaves(sim);

    this.composer.render();
  }

  private syncSectors(sim: TheaterSimulation): void {
    this.sectorGroup.visible = this.overlays.sectors;
    for (const sec of sim.sectors) {
      let vis = this.sectorVisuals.get(sec.id);
      if (!vis) {
        const group = new THREE.Group();
        const y = getTerrainHeight(sec.x, sec.z) + 0.3;
        group.position.set(sec.x, y, sec.z);

        const ringMat = new THREE.MeshBasicMaterial({
          color: 0x64748b,
          transparent: true,
          opacity: 0.72,
          side: THREE.DoubleSide,
          depthWrite: false,
        });
        const ring = new THREE.Mesh(new THREE.RingGeometry(sec.radius - 0.45, sec.radius, 42), ringMat);
        ring.rotation.x = -Math.PI / 2;

        const fillMat = new THREE.MeshBasicMaterial({
          color: 0x64748b,
          transparent: true,
          opacity: 0.08,
          side: THREE.DoubleSide,
          depthWrite: false,
        });
        const fill = new THREE.Mesh(new THREE.CircleGeometry(sec.radius - 0.5, 36), fillMat);
        fill.rotation.x = -Math.PI / 2;

        const pillarMat = new THREE.MeshBasicMaterial({
          color: 0x64748b,
          transparent: true,
          opacity: 0.45,
        });
        const pillar = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.35, 6.5, 8), pillarMat);
        pillar.position.y = 3.25;

        group.add(ring, fill, pillar);
        this.sectorGroup.add(group);
        vis = { group, ringMat, fillMat, pillarMat };
        this.sectorVisuals.set(sec.id, vis);
      }

      const hex =
        sec.owner === 'vanguard' ? 0x2dd4bf : sec.owner === 'dominion' ? 0xf97316 : 0x94a3b8;
      vis.ringMat.color.setHex(hex);
      vis.fillMat.color.setHex(hex);
      vis.pillarMat.color.setHex(hex);
    }
  }

  private syncStructures(sim: TheaterSimulation, time: number): void {
    const aliveIds = new Set<number>();
    for (const s of sim.structures) {
      aliveIds.add(s.id);
      let vis = this.structureVisuals.get(s.id);
      if (!vis) {
        vis = this.createStructureVisual(s);
        this.structureVisuals.set(s.id, vis);
      }
      const scaleY = 0.25 + s.buildProgress * 0.75;
      vis.group.scale.set(1, scaleY, 1);
      if (vis.turretHead) {
        vis.turretHead.rotation.y = s.turretYaw;
      }
      if (vis.core) {
        vis.core.rotation.y = time * 1.6;
        vis.core.position.y = (s.kind === 'hq' ? 6.1 : 1.85) + Math.sin(time * 2.5 + s.id) * 0.2;
      }
      if (s.stunTimer > 0) {
        vis.glowMat.emissive.setHex(0x38bdf8);
        vis.glowMat.emissiveIntensity = 0.4 + Math.sin(time * 24) * 0.4;
      } else if (s.hitFlash > 0.1) {
        vis.glowMat.emissive.setHex(0xffffff);
        vis.glowMat.emissiveIntensity = 2.6;
      } else {
        vis.glowMat.emissive.setHex(s.faction === 'vanguard' ? 0x2dd4bf : 0xf97316);
        vis.glowMat.emissiveIntensity = 1.35;
      }
    }

    for (const [id, vis] of this.structureVisuals.entries()) {
      if (!aliveIds.has(id)) {
        this.scene.remove(vis.group);
        this.structureVisuals.delete(id);
      }
    }
  }

  private syncUnits(sim: TheaterSimulation): void {
    let tIdx = 0;
    let sIdx = 0;
    let mIdx = 0;

    for (const u of sim.units) {
      this.dummy.position.set(u.x, u.y + 0.65 * u.scale, u.z);
      this.dummy.rotation.set(0, u.facing, 0);
      this.dummy.scale.setScalar(u.scale);
      this.dummy.updateMatrix();

      if (u.hitFlash > 0.2) {
        this.tmpColor.setHex(0xffffff);
      } else if (u.stunTimer > 0) {
        this.tmpColor.setHex(0x38bdf8);
      } else if (u.faction === 'vanguard') {
        this.tmpColor.setHex(u.kind === 'mech' ? 0x5eead4 : 0x2dd4bf);
      } else {
        this.tmpColor.setHex(u.kind === 'mech' ? 0xfb923c : u.role === 'reserve' ? 0xe879f9 : 0xf97316);
      }

      if (u.kind === 'trooper' && tIdx < MAX_TROOPERS) {
        this.trooperMesh.setMatrixAt(tIdx, this.dummy.matrix);
        this.trooperMesh.setColorAt(tIdx, this.tmpColor);
        tIdx++;
      } else if (u.kind === 'skirmisher' && sIdx < MAX_SKIRMISHERS) {
        this.skirmisherMesh.setMatrixAt(sIdx, this.dummy.matrix);
        this.skirmisherMesh.setColorAt(sIdx, this.tmpColor);
        sIdx++;
      } else if (u.kind === 'mech' && mIdx < MAX_MECHS) {
        this.mechMesh.setMatrixAt(mIdx, this.dummy.matrix);
        this.mechMesh.setColorAt(mIdx, this.tmpColor);
        mIdx++;
      }
    }

    this.trooperMesh.count = tIdx;
    this.skirmisherMesh.count = sIdx;
    this.mechMesh.count = mIdx;

    this.trooperMesh.instanceMatrix.needsUpdate = true;
    if (this.trooperMesh.instanceColor) this.trooperMesh.instanceColor.needsUpdate = true;
    this.skirmisherMesh.instanceMatrix.needsUpdate = true;
    if (this.skirmisherMesh.instanceColor) this.skirmisherMesh.instanceColor.needsUpdate = true;
    this.mechMesh.instanceMatrix.needsUpdate = true;
    if (this.mechMesh.instanceColor) this.mechMesh.instanceColor.needsUpdate = true;
  }

  private syncProjectiles(sim: TheaterSimulation): void {
    let idx = 0;
    for (const p of sim.projectiles) {
      if (idx >= MAX_PROJECTILES) break;
      this.dummy.position.set(p.x, p.y, p.z);
      const yaw = Math.atan2(p.vx, p.vz);
      this.dummy.rotation.set(0, yaw, 0);
      this.dummy.scale.set(p.heavy ? 1.8 : 1, p.heavy ? 1.8 : 1, p.heavy ? 1.6 : 1);
      this.dummy.updateMatrix();
      this.projectileMesh.setMatrixAt(idx, this.dummy.matrix);
      this.tmpColor.setHex(p.faction === 'vanguard' ? 0x5eead4 : 0xfdba74);
      this.projectileMesh.setColorAt(idx, this.tmpColor);
      idx++;
    }
    this.projectileMesh.count = idx;
    this.projectileMesh.instanceMatrix.needsUpdate = true;
    if (this.projectileMesh.instanceColor) this.projectileMesh.instanceColor.needsUpdate = true;
  }

  private syncParticles(sim: TheaterSimulation): void {
    let idx = 0;
    for (const p of sim.particles) {
      if (idx >= MAX_PARTICLES) break;
      const fade = 1 - p.life / p.maxLife;
      this.dummy.position.set(p.x, p.y, p.z);
      this.dummy.rotation.set(p.life * 6, p.life * 4, 0);
      this.dummy.scale.setScalar(p.size * fade);
      this.dummy.updateMatrix();
      this.particleMesh.setMatrixAt(idx, this.dummy.matrix);
      this.tmpColor.setHex(p.color);
      this.particleMesh.setColorAt(idx, this.tmpColor);
      idx++;
    }
    this.particleMesh.count = idx;
    this.particleMesh.instanceMatrix.needsUpdate = true;
    if (this.particleMesh.instanceColor) this.particleMesh.instanceColor.needsUpdate = true;
  }

  private syncHeatmap(sim: TheaterSimulation): void {
    this.heatmapMesh.visible = this.overlays.heatmap;
    if (!this.overlays.heatmap) return;

    for (let i = 0; i < HEATMAP_RES * HEATMAP_RES; i++) {
      const v = sim.heatmap[i];
      const mag = Math.min(1, Math.abs(v) / 6.5);
      const base = i * 4;
      if (mag < 0.05) {
        this.heatmapData[base] = 0;
        this.heatmapData[base + 1] = 0;
        this.heatmapData[base + 2] = 0;
        this.heatmapData[base + 3] = 0;
      } else if (v > 0) {
        // Teal Vanguard presence
        this.heatmapData[base] = 35;
        this.heatmapData[base + 1] = 212;
        this.heatmapData[base + 2] = 191;
        this.heatmapData[base + 3] = Math.floor(mag * 145);
      } else {
        // Orange Dominion presence
        this.heatmapData[base] = 249;
        this.heatmapData[base + 1] = 115;
        this.heatmapData[base + 2] = 22;
        this.heatmapData[base + 3] = Math.floor(mag * 155);
      }
    }
    this.heatmapTex.needsUpdate = true;
  }

  private syncIntentVectors(sim: TheaterSimulation): void {
    this.clearGroup(this.intentGroup);
    this.intentGroup.visible = this.overlays.intentVectors;
    if (!this.overlays.intentVectors) return;

    for (const vec of sim.dominionAI.intentVectors) {
      const startY = getTerrainHeight(vec.fromX, vec.fromZ) + 2.5;
      const endY = getTerrainHeight(vec.toX, vec.toZ) + 2.0;
      const midX = (vec.fromX + vec.toX) * 0.5;
      const midZ = (vec.fromZ + vec.toZ) * 0.5;
      const arcHeight = Math.max(startY, endY) + 9 + Math.min(8, vec.strength * 0.25);

      const curve = new THREE.QuadraticBezierCurve3(
        new THREE.Vector3(vec.fromX, startY, vec.fromZ),
        new THREE.Vector3(midX, arcHeight, midZ),
        new THREE.Vector3(vec.toX, endY, vec.toZ)
      );

      const points = curve.getPoints(24);
      const geo = new THREE.BufferGeometry().setFromPoints(points);
      const colorHex =
        vec.role === 'attack' ? 0xf97316 : vec.role === 'defense' ? 0xfacc15 : 0xe879f9;
      const mat = new THREE.LineBasicMaterial({ color: colorHex, transparent: true, opacity: 0.78 });
      const line = new THREE.Line(geo, mat);
      this.intentGroup.add(line);

      // Endpoint diamond
      const marker = new THREE.Mesh(
        new THREE.OctahedronGeometry(0.85, 0),
        new THREE.MeshBasicMaterial({ color: colorHex })
      );
      marker.position.set(vec.toX, endY, vec.toZ);
      this.intentGroup.add(marker);
    }
  }

  private syncOrbitalsAndShockwaves(sim: TheaterSimulation): void {
    this.clearGroup(this.orbitalGroup);
    this.clearGroup(this.shockwaveGroup);

    for (const o of sim.orbitals) {
      const y = getTerrainHeight(o.x, o.z);
      const progress = Math.min(1, o.timer / o.duration);

      if (o.kind === 'orbitalStrike') {
        // Telegraph ring
        const ring = new THREE.Mesh(
          new THREE.RingGeometry(o.radius * (1 - progress * 0.12) - 0.4, o.radius * (1 - progress * 0.12), 40),
          new THREE.MeshBasicMaterial({
            color: 0xf97316,
            transparent: true,
            opacity: o.detonated ? 0.2 : 0.85,
            side: THREE.DoubleSide,
          })
        );
        ring.rotation.x = -Math.PI / 2;
        ring.position.set(o.x, y + 0.4, o.z);
        this.orbitalGroup.add(ring);

        // Descending laser beam
        const beamRadius = o.detonated ? 3.2 * (1 - (o.timer - o.duration) / 0.45) : 0.25 + progress * 0.55;
        if (beamRadius > 0.05) {
          const beam = new THREE.Mesh(
            new THREE.CylinderGeometry(beamRadius, beamRadius * 1.25, 90, 14),
            new THREE.MeshBasicMaterial({
              color: o.detonated ? 0xfff7ed : 0xf97316,
              transparent: true,
              opacity: o.detonated ? 0.92 : 0.45,
            })
          );
          beam.position.set(o.x, y + 45, o.z);
          this.orbitalGroup.add(beam);
        }
      } else if (o.kind === 'empBarrage') {
        const ring = new THREE.Mesh(
          new THREE.RingGeometry(o.radius - 0.45, o.radius, 40),
          new THREE.MeshBasicMaterial({
            color: 0x38bdf8,
            transparent: true,
            opacity: 0.75,
            side: THREE.DoubleSide,
          })
        );
        ring.rotation.x = -Math.PI / 2;
        ring.position.set(o.x, y + 0.4, o.z);
        this.orbitalGroup.add(ring);

        if (!o.detonated) {
          const bolt = new THREE.Mesh(
            new THREE.CylinderGeometry(0.4, 1.1, 75, 10),
            new THREE.MeshBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.55 })
          );
          bolt.position.set(o.x, y + 37.5, o.z);
          this.orbitalGroup.add(bolt);
        }
      } else if (o.kind === 'dropPod' && !o.detonated) {
        const podY = y + (1 - progress) * 58;
        const pod = new THREE.Mesh(
          new THREE.ConeGeometry(1.1, 3.0, 6),
          new THREE.MeshBasicMaterial({ color: 0x2dd4bf })
        );
        pod.rotation.x = Math.PI;
        pod.position.set(o.x, podY, o.z);
        this.orbitalGroup.add(pod);
      }
    }

    for (const sw of sim.shockwaves) {
      const fade = 1 - sw.life / sw.maxLife;
      const mesh = new THREE.Mesh(
        new THREE.RingGeometry(Math.max(0.1, sw.radius - 0.8), sw.radius, 36),
        new THREE.MeshBasicMaterial({
          color: sw.color,
          transparent: true,
          opacity: fade * 0.85,
          side: THREE.DoubleSide,
          depthWrite: false,
        })
      );
      mesh.rotation.x = -Math.PI / 2;
      mesh.position.set(sw.x, sw.y, sw.z);
      this.shockwaveGroup.add(mesh);
    }
  }

  private clearGroup(group: THREE.Group): void {
    while (group.children.length > 0) {
      const child = group.children[0];
      group.remove(child);
      if (child instanceof THREE.Mesh || child instanceof THREE.Line) {
        child.geometry.dispose();
        if (Array.isArray(child.material)) {
          child.material.forEach((m) => m.dispose());
        } else {
          child.material.dispose();
        }
      }
    }
  }
}
