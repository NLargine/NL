import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import type { SoundEngine } from '../audio/sfx.ts';

type EnemyKind = 'caster' | 'striker' | 'prism' | 'sentinel';

interface ParryEnemy {
  id: number;
  kind: EnemyKind;
  x: number;
  z: number;
  vx: number;
  vz: number;
  hp: number;
  maxHp: number;
  radius: number;
  cooldown: number;
  telegraph: number;
  telegraphMax: number;
  aimAngle: number;
  hitFlash: number;
  mesh: THREE.Group;
  bodyMat: THREE.MeshStandardMaterial;
  ringMesh?: THREE.Mesh;
  laserLine?: THREE.Line;
}

interface ParryOrb {
  id: number;
  x: number;
  z: number;
  vx: number;
  vz: number;
  reflected: boolean;
  damage: number;
  radius: number;
  life: number;
  mesh: THREE.Mesh;
}

interface Spark {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  life: number;
  maxLife: number;
  size: number;
  color: number;
}

interface RingWave {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  life: number;
  maxLife: number;
  maxRadius: number;
}

const ARENA_RADIUS = 26;
const BEST_SCORE_KEY = 'starfall_parry_best_score_v1';

export class StarfallParryGame {
  private viewport: HTMLElement;
  private hudRoot: HTMLElement;
  private sfx: SoundEngine;
  private onSwitchToTheater: () => void;

  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private renderer: THREE.WebGLRenderer;
  private composer: EffectComposer;
  private bloomPass: UnrealBloomPass;

  private playerGroup: THREE.Group;
  private playerCoreMat: THREE.MeshStandardMaterial;
  private wardMesh: THREE.Mesh;
  private wardMat: THREE.MeshBasicMaterial;
  private aimRing: THREE.Mesh;

  private sparkMesh: THREE.InstancedMesh;
  private dummy = new THREE.Object3D();
  private tmpColor = new THREE.Color();

  private enemies: ParryEnemy[] = [];
  private orbs: ParryOrb[] = [];
  private sparks: Spark[] = [];
  private rings: RingWave[] = [];
  private ghostMeshes: { mesh: THREE.Mesh; life: number }[] = [];

  private keys = new Set<string>();
  private pointerNdc = new THREE.Vector2(0, 0);
  private raycaster = new THREE.Raycaster();
  private groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  private aimPoint = new THREE.Vector3(0, 0, -5);

  private active = false;
  private phase: 'title' | 'playing' | 'gameover' = 'title';
  private animId = 0;
  private lastTime = 0;
  private nextId = 1;

  // Player state
  private px = 0;
  private pz = 6;
  private pvx = 0;
  private pvz = 0;
  private hp = 5;
  private maxHp = 5;
  private invulnTimer = 0;
  private parryTimer = 0;
  private parryCooldown = 0;
  private dashTimer = 0;
  private dashCooldown = 0;
  private dashDirX = 0;
  private dashDirZ = -1;

  // Juice & progression
  private hitStop = 0;
  private shake = 0;
  private score = 0;
  private bestScore = 0;
  private combo = 0;
  private comboTimer = 0;
  private wave = 1;
  private waveClearDelay = 0;
  private parriesTotal = 0;

  // HUD refs
  private elScore!: HTMLElement;
  private elBest!: HTMLElement;
  private elWave!: HTMLElement;
  private elCombo!: HTMLElement;
  private elHpRow!: HTMLElement;
  private elParryFill!: HTMLElement;
  private elDashFill!: HTMLElement;
  private elOverlay!: HTMLElement;
  private elOverlayTitle!: HTMLElement;
  private elOverlaySub!: HTMLElement;
  private elStartBtn!: HTMLButtonElement;
  private elAudioBtn!: HTMLButtonElement;
  private elCallout!: HTMLElement;
  private calloutTimer = 0;

  constructor(
    viewport: HTMLElement,
    hudRoot: HTMLElement,
    sfx: SoundEngine,
    onSwitchToTheater: () => void
  ) {
    this.viewport = viewport;
    this.hudRoot = hudRoot;
    this.sfx = sfx;
    this.onSwitchToTheater = onSwitchToTheater;

    try {
      this.bestScore = Number(localStorage.getItem(BEST_SCORE_KEY) || '0') || 0;
    } catch {
      this.bestScore = 0;
    }

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x05080e);
    this.scene.fog = new THREE.FogExp2(0x05080e, 0.011);

    const w = viewport.clientWidth || window.innerWidth;
    const h = viewport.clientHeight || window.innerHeight;
    this.camera = new THREE.PerspectiveCamera(45, w / h, 0.5, 220);
    this.camera.position.set(0, 36, 30);
    this.camera.lookAt(0, 0, 0);

    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.setSize(w, h);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.15;

    this.composer = new EffectComposer(this.renderer);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloomPass = new UnrealBloomPass(new THREE.Vector2(w, h), 0.72, 0.45, 0.55);
    this.composer.addPass(this.bloomPass);

    this.setupLightsAndArena();

    // Player avatar
    this.playerGroup = new THREE.Group();
    this.playerCoreMat = new THREE.MeshStandardMaterial({
      color: 0x2dd4bf,
      emissive: 0x2dd4bf,
      emissiveIntensity: 1.4,
      roughness: 0.2,
      metalness: 0.6,
    });
    const body = new THREE.Mesh(new THREE.OctahedronGeometry(0.95, 0), this.playerCoreMat);
    body.scale.set(0.9, 1.35, 0.9);
    body.position.y = 1.15;
    const halo = new THREE.Mesh(
      new THREE.TorusGeometry(1.35, 0.08, 8, 32),
      new THREE.MeshBasicMaterial({ color: 0x5eead4, transparent: true, opacity: 0.7 })
    );
    halo.rotation.x = Math.PI / 2;
    halo.position.y = 0.25;
    this.playerGroup.add(body, halo);

    // Parry ward sphere/ring
    this.wardMat = new THREE.MeshBasicMaterial({
      color: 0x5eead4,
      transparent: true,
      opacity: 0,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.wardMesh = new THREE.Mesh(new THREE.RingGeometry(2.6, 3.3, 36), this.wardMat);
    this.wardMesh.rotation.x = -Math.PI / 2;
    this.wardMesh.position.y = 0.4;
    this.playerGroup.add(this.wardMesh);
    this.scene.add(this.playerGroup);

    // Subtle aim reticle
    this.aimRing = new THREE.Mesh(
      new THREE.RingGeometry(0.45, 0.62, 24),
      new THREE.MeshBasicMaterial({ color: 0x5eead4, transparent: true, opacity: 0.55, side: THREE.DoubleSide })
    );
    this.aimRing.rotation.x = -Math.PI / 2;
    this.aimRing.position.y = 0.15;
    this.scene.add(this.aimRing);

    // Spark particles
    this.sparkMesh = new THREE.InstancedMesh(
      new THREE.OctahedronGeometry(0.32, 0),
      new THREE.MeshBasicMaterial({ color: 0xffffff }),
      420
    );
    this.sparkMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.scene.add(this.sparkMesh);
  }

  private setupLightsAndArena(): void {
    this.scene.add(new THREE.HemisphereLight(0x93c5fd, 0x0b1220, 0.9));
    const dir = new THREE.DirectionalLight(0xe0f2fe, 1.3);
    dir.position.set(20, 45, 25);
    this.scene.add(dir);

    // Hexagonal obsidian platform
    const floorGeo = new THREE.CylinderGeometry(ARENA_RADIUS, ARENA_RADIUS + 1.4, 1.2, 6);
    const floorMat = new THREE.MeshStandardMaterial({
      color: 0x0b121b,
      roughness: 0.72,
      metalness: 0.35,
    });
    const floor = new THREE.Mesh(floorGeo, floorMat);
    floor.position.y = -0.6;
    this.scene.add(floor);

    // Glowing arena rim
    const rim = new THREE.Mesh(
      new THREE.RingGeometry(ARENA_RADIUS - 0.35, ARENA_RADIUS + 0.15, 6),
      new THREE.MeshBasicMaterial({ color: 0x2dd4bf, side: THREE.DoubleSide, transparent: true, opacity: 0.75 })
    );
    rim.rotation.x = -Math.PI / 2;
    rim.rotation.z = Math.PI / 6;
    rim.position.y = 0.05;
    this.scene.add(rim);

    // Inner tactical circles
    for (const r of [8, 16]) {
      const c = new THREE.Mesh(
        new THREE.RingGeometry(r - 0.08, r + 0.08, 48),
        new THREE.MeshBasicMaterial({ color: 0x1e3a4c, side: THREE.DoubleSide, transparent: true, opacity: 0.4 })
      );
      c.rotation.x = -Math.PI / 2;
      c.position.y = 0.04;
      this.scene.add(c);
    }

    // Floating starfield particles in void around arena
    const starCount = 260;
    const starPos = new Float32Array(starCount * 3);
    for (let i = 0; i < starCount; i++) {
      const ang = Math.random() * Math.PI * 2;
      const dist = ARENA_RADIUS + 6 + Math.random() * 48;
      starPos[i * 3] = Math.cos(ang) * dist;
      starPos[i * 3 + 1] = (Math.random() - 0.5) * 28 - 4;
      starPos[i * 3 + 2] = Math.sin(ang) * dist;
    }
    const starGeo = new THREE.BufferGeometry();
    starGeo.setAttribute('position', new THREE.BufferAttribute(starPos, 3));
    const stars = new THREE.Points(
      starGeo,
      new THREE.PointsMaterial({ color: 0x38bdf8, size: 0.45, transparent: true, opacity: 0.65 })
    );
    this.scene.add(stars);
  }

  public mount(): void {
    if (this.active) return;
    this.active = true;
    this.viewport.innerHTML = '';
    this.viewport.appendChild(this.renderer.domElement);
    this.renderHud();
    this.bindEvents();
    this.handleResize();
    this.lastTime = performance.now();
    this.loop(this.lastTime);
  }

  public unmount(): void {
    if (!this.active) return;
    this.active = false;
    cancelAnimationFrame(this.animId);
    this.unbindEvents();
    this.keys.clear();
  }

  private renderHud(): void {
    this.hudRoot.innerHTML = `
      <header class="top-bar parry-top">
        <div class="brand-block">
          <div class="brand-mark parry-mark">SF</div>
          <div>
            <div class="brand-title">STARFALL // PARRY</div>
            <div class="brand-sub">REFLECT CYAN ORBS · BLINK THROUGH RED BEAMS</div>
          </div>
        </div>

        <div class="parry-stats">
          <div class="p-stat">
            <span class="meta-label">WAVE</span>
            <span class="p-val" id="p-wave">01</span>
          </div>
          <div class="p-stat">
            <span class="meta-label">SCORE</span>
            <span class="p-val teal" id="p-score">0</span>
          </div>
          <div class="p-stat">
            <span class="meta-label">COMBO</span>
            <span class="p-val orange" id="p-combo">×1</span>
          </div>
          <div class="p-stat">
            <span class="meta-label">BEST</span>
            <span class="p-val muted" id="p-best">${this.bestScore}</span>
          </div>
        </div>

        <div class="top-controls">
          <button class="icon-btn" id="p-btn-audio">${this.sfx.enabled ? 'SFX ON' : 'SFX OFF'}</button>
          <a class="icon-btn" href="../Project13.html" title="Back to the Starfall Legacy project">PROJECT</a>
          <button class="icon-btn accent" id="p-btn-switch" title="Switch to 3D War-AI RTS Sandbox">SWITCH TO THEATER // 09</button>
        </div>
      </header>

      <div class="parry-callout hidden" id="p-callout">PERFECT PARRY!</div>

      <footer class="parry-dock">
        <div class="hp-row" id="p-hp-row"></div>
        <div class="dock-divider"></div>
        <div class="ability-meter">
          <span class="meta-label">PARRY [CLICK / SPACE]</span>
          <div class="meter-track"><div class="meter-fill parry-bar" id="p-parry-fill"></div></div>
        </div>
        <div class="ability-meter">
          <span class="meta-label">BLINK [SHIFT / R-CLICK]</span>
          <div class="meter-track"><div class="meter-fill dash-bar" id="p-dash-fill"></div></div>
        </div>
      </footer>

      <div class="parry-overlay" id="p-overlay">
        <div class="parry-card">
          <div class="victory-kicker">3D ACTION-PARRY ARCADE</div>
          <h2 id="p-ov-title">STARFALL // PARRY</h2>
          <p id="p-ov-sub">Time your ward to reflect glowing <strong>cyan</strong> projectiles &amp; lunges back at enemies for chain explosions. Blink-dash through <strong>red</strong> laser beams.</p>
          <div class="controls-strip">
            <span><b>WASD</b> Move</span>
            <span><b>CLICK / SPACE</b> Parry</span>
            <span><b>SHIFT / R-CLICK</b> Blink</span>
          </div>
          <button class="victory-btn" id="p-start-btn">START ARENA</button>
        </div>
      </div>
    `;

    this.elScore = this.hudRoot.querySelector('#p-score')!;
    this.elBest = this.hudRoot.querySelector('#p-best')!;
    this.elWave = this.hudRoot.querySelector('#p-wave')!;
    this.elCombo = this.hudRoot.querySelector('#p-combo')!;
    this.elHpRow = this.hudRoot.querySelector('#p-hp-row')!;
    this.elParryFill = this.hudRoot.querySelector('#p-parry-fill')!;
    this.elDashFill = this.hudRoot.querySelector('#p-dash-fill')!;
    this.elOverlay = this.hudRoot.querySelector('#p-overlay')!;
    this.elOverlayTitle = this.hudRoot.querySelector('#p-ov-title')!;
    this.elOverlaySub = this.hudRoot.querySelector('#p-ov-sub')!;
    this.elStartBtn = this.hudRoot.querySelector('#p-start-btn')!;
    this.elAudioBtn = this.hudRoot.querySelector('#p-btn-audio')!;
    this.elCallout = this.hudRoot.querySelector('#p-callout')!;

    this.elStartBtn.addEventListener('click', () => this.startGame());
    this.elAudioBtn.addEventListener('click', () => {
      const on = this.sfx.toggle();
      this.elAudioBtn.textContent = on ? 'SFX ON' : 'SFX OFF';
      this.elAudioBtn.classList.toggle('active', on);
    });
    this.hudRoot.querySelector('#p-btn-switch')!.addEventListener('click', () => {
      this.sfx.playClick();
      this.onSwitchToTheater();
    });

    this.updateHpUi();
    this.syncOverlayVisibility();
  }

  private syncOverlayVisibility(): void {
    if (this.phase === 'playing') {
      this.elOverlay.classList.add('hidden');
    } else {
      this.elOverlay.classList.remove('hidden');
      if (this.phase === 'gameover') {
        this.elOverlayTitle.textContent = 'ARENA OVERRUN';
        this.elOverlaySub.innerHTML = `Reached <strong>Wave ${this.wave}</strong> · Score <strong>${this.score}</strong> · <strong>${this.parriesTotal}</strong> Parries.`;
        this.elStartBtn.textContent = 'PLAY AGAIN';
      } else {
        this.elOverlayTitle.textContent = 'STARFALL // PARRY';
        this.elStartBtn.textContent = 'START ARENA';
      }
    }
  }

  private startGame(): void {
    this.clearEntities();
    this.px = 0;
    this.pz = 6;
    this.pvx = 0;
    this.pvz = 0;
    this.hp = this.maxHp;
    this.invulnTimer = 0.6;
    this.parryTimer = 0;
    this.parryCooldown = 0;
    this.dashTimer = 0;
    this.dashCooldown = 0;
    this.score = 0;
    this.combo = 0;
    this.comboTimer = 0;
    this.wave = 1;
    this.parriesTotal = 0;
    this.hitStop = 0;
    this.shake = 0;
    this.phase = 'playing';
    this.sfx.playClick();
    this.spawnWave(1);
    this.updateHpUi();
    this.syncOverlayVisibility();
  }

  private clearEntities(): void {
    for (const e of this.enemies) {
      this.scene.remove(e.mesh);
      if (e.laserLine) this.scene.remove(e.laserLine);
    }
    this.enemies = [];
    for (const o of this.orbs) {
      this.scene.remove(o.mesh);
    }
    this.orbs = [];
    for (const r of this.rings) {
      this.scene.remove(r.mesh);
    }
    this.rings = [];
    for (const g of this.ghostMeshes) {
      this.scene.remove(g.mesh);
    }
    this.ghostMeshes = [];
    this.sparks = [];
  }

  private spawnWave(waveNum: number): void {
    const isBossWave = waveNum % 3 === 0;
    const count = isBossWave ? 3 + Math.min(4, Math.floor(waveNum / 2)) : 3 + Math.min(7, waveNum);

    if (isBossWave) {
      this.spawnEnemy('sentinel', 0, -14);
      this.showCallout(`WAVE ${waveNum} — STARFALL SENTINEL`);
    } else {
      this.showCallout(`WAVE ${waveNum}`);
    }

    for (let i = 0; i < count; i++) {
      const ang = (i / count) * Math.PI * 2 + Math.random() * 0.4;
      const dist = 16 + Math.random() * 6;
      let kind: EnemyKind = 'caster';
      const r = Math.random();
      if (waveNum >= 2 && r < 0.34) kind = 'striker';
      else if (waveNum >= 3 && r < 0.56) kind = 'prism';
      this.spawnEnemy(kind, Math.cos(ang) * dist, Math.sin(ang) * dist);
    }
  }

  private spawnEnemy(kind: EnemyKind, x: number, z: number): void {
    const group = new THREE.Group();
    const isSentinel = kind === 'sentinel';
    const baseHex =
      kind === 'caster' ? 0x38bdf8 : kind === 'striker' ? 0xf97316 : kind === 'prism' ? 0xef4444 : 0xf59e0b;

    const bodyMat = new THREE.MeshStandardMaterial({
      color: baseHex,
      emissive: baseHex,
      emissiveIntensity: 0.9,
      roughness: 0.3,
      metalness: 0.65,
    });

    let radius = 1.2;
    let maxHp = 2;
    if (kind === 'caster') {
      const m = new THREE.Mesh(new THREE.OctahedronGeometry(1.05, 0), bodyMat);
      m.position.y = 1.4;
      group.add(m);
      maxHp = 2;
    } else if (kind === 'striker') {
      const m = new THREE.Mesh(new THREE.ConeGeometry(0.95, 2.1, 4), bodyMat);
      m.rotation.x = Math.PI / 2;
      m.position.y = 1.1;
      group.add(m);
      maxHp = 2;
    } else if (kind === 'prism') {
      const m = new THREE.Mesh(new THREE.BoxGeometry(1.3, 2.2, 1.3), bodyMat);
      m.position.y = 1.25;
      group.add(m);
      maxHp = 3;
    } else {
      // Sentinel boss
      radius = 2.4;
      maxHp = 10 + this.wave * 2;
      const core = new THREE.Mesh(new THREE.IcosahedronGeometry(2.0, 0), bodyMat);
      core.position.y = 2.4;
      const orbit = new THREE.Mesh(
        new THREE.TorusGeometry(2.9, 0.16, 8, 28),
        new THREE.MeshBasicMaterial({ color: 0x38bdf8 })
      );
      orbit.rotation.x = Math.PI / 2;
      orbit.position.y = 2.4;
      group.add(core, orbit);
    }

    // Telegraph ring under enemy
    const ringMesh = new THREE.Mesh(
      new THREE.RingGeometry(radius + 0.35, radius + 0.72, 28),
      new THREE.MeshBasicMaterial({
        color: kind === 'prism' ? 0xef4444 : 0x2dd4bf,
        transparent: true,
        opacity: 0,
        side: THREE.DoubleSide,
      })
    );
    ringMesh.rotation.x = -Math.PI / 2;
    ringMesh.position.y = 0.16;
    group.add(ringMesh);

    group.position.set(x, 0, z);
    this.scene.add(group);

    this.enemies.push({
      id: this.nextId++,
      kind,
      x,
      z,
      vx: 0,
      vz: 0,
      hp: maxHp,
      maxHp,
      radius,
      cooldown: 0.9 + Math.random() * 1.1,
      telegraph: 0,
      telegraphMax: isSentinel ? 0.65 : kind === 'prism' ? 0.95 : 0.55,
      aimAngle: 0,
      hitFlash: 0,
      mesh: group,
      bodyMat,
      ringMesh,
    });
  }

  private triggerParry(): void {
    if (this.phase !== 'playing' || this.parryCooldown > 0) return;
    this.parryTimer = 0.28;
    this.parryCooldown = 0.52;
    this.spawnRing(this.px, this.pz, 3.6, 0x5eead4, 0.26);
    this.sfx.playClick();
  }

  private triggerDash(): void {
    if (this.phase !== 'playing' || this.dashCooldown > 0) return;
    let dx = 0;
    let dz = 0;
    if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) dz -= 1;
    if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) dz += 1;
    if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) dx -= 1;
    if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) dx += 1;
    if (dx === 0 && dz === 0) {
      dx = this.aimPoint.x - this.px;
      dz = this.aimPoint.z - this.pz;
    }
    const len = Math.max(0.001, Math.hypot(dx, dz));
    this.dashDirX = dx / len;
    this.dashDirZ = dz / len;
    this.dashTimer = 0.16;
    this.dashCooldown = 1.05;
    this.invulnTimer = Math.max(this.invulnTimer, 0.24);
    this.sfx.playDash();

    // Afterimage ghost
    const ghost = new THREE.Mesh(
      new THREE.OctahedronGeometry(0.95, 0),
      new THREE.MeshBasicMaterial({ color: 0x2dd4bf, transparent: true, opacity: 0.65 })
    );
    ghost.position.set(this.px, 1.15, this.pz);
    this.scene.add(ghost);
    this.ghostMeshes.push({ mesh: ghost, life: 0.3 });
  }

  private showCallout(text: string): void {
    this.elCallout.textContent = text;
    this.elCallout.classList.remove('hidden');
    this.calloutTimer = 1.15;
  }

  private spawnOrb(x: number, z: number, vx: number, vz: number, reflected = false): void {
    const color = reflected ? 0xfacc15 : 0x38bdf8;
    const mesh = new THREE.Mesh(
      new THREE.SphereGeometry(reflected ? 0.65 : 0.52, 12, 12),
      new THREE.MeshBasicMaterial({ color })
    );
    mesh.position.set(x, 1.15, z);
    this.scene.add(mesh);
    this.orbs.push({
      id: this.nextId++,
      x,
      z,
      vx,
      vz,
      reflected,
      damage: reflected ? 3 : 1,
      radius: reflected ? 0.85 : 0.65,
      life: 0,
      mesh,
    });
  }

  private spawnSparks(x: number, y: number, z: number, color: number, count: number): void {
    for (let i = 0; i < count; i++) {
      if (this.sparks.length > 400) break;
      const ang = Math.random() * Math.PI * 2;
      const spd = 4 + Math.random() * 14;
      this.sparks.push({
        x,
        y,
        z,
        vx: Math.cos(ang) * spd,
        vy: 2 + Math.random() * 9,
        vz: Math.sin(ang) * spd,
        life: 0,
        maxLife: 0.28 + Math.random() * 0.35,
        size: 0.25 + Math.random() * 0.45,
        color,
      });
    }
  }

  private spawnRing(x: number, z: number, maxRadius: number, color: number, maxLife: number): void {
    const mat = new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: 0.85,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(new THREE.RingGeometry(0.75, 1.0, 36), mat);
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.set(x, 0.2, z);
    this.scene.add(mesh);
    this.rings.push({ mesh, mat, life: 0, maxLife, maxRadius });
  }

  private damagePlayer(): void {
    if (this.invulnTimer > 0 || this.phase !== 'playing') return;
    this.hp = Math.max(0, this.hp - 1);
    this.invulnTimer = 1.0;
    this.combo = 0;
    this.shake = 0.9;
    this.hitStop = 0.05;
    this.spawnSparks(this.px, 1.1, this.pz, 0xef4444, 20);
    this.spawnRing(this.px, this.pz, 5.5, 0xef4444, 0.35);
    this.sfx.playHurt();
    this.updateHpUi();

    if (this.hp <= 0) {
      this.phase = 'gameover';
      if (this.score > this.bestScore) {
        this.bestScore = this.score;
        try {
          localStorage.setItem(BEST_SCORE_KEY, String(this.bestScore));
        } catch {
          // ignore storage errors
        }
      }
      this.syncOverlayVisibility();
    }
  }

  private updateHpUi(): void {
    this.elHpRow.innerHTML = Array.from({ length: this.maxHp }, (_, i) =>
      `<span class="hp-pip ${i < this.hp ? 'full' : ''}"></span>`
    ).join('');
  }

  private loop = (now: number): void => {
    if (!this.active) return;
    this.animId = requestAnimationFrame(this.loop);

    const rawDt = Math.min(0.05, (now - this.lastTime) / 1000);
    this.lastTime = now;

    if (this.hitStop > 0) {
      this.hitStop = Math.max(0, this.hitStop - rawDt);
      this.composer.render();
      return;
    }

    this.update(rawDt, now * 0.001);
    this.composer.render();
  };

  private update(dt: number, time: number): void {
    if (this.calloutTimer > 0) {
      this.calloutTimer -= dt;
      if (this.calloutTimer <= 0) this.elCallout.classList.add('hidden');
    }

    if (this.phase === 'playing') {
      this.updatePlayer(dt);
      this.updateEnemies(dt, time);
      this.updateOrbs(dt);

      if (this.enemies.length === 0) {
        this.waveClearDelay += dt;
        if (this.waveClearDelay >= 1.1) {
          this.waveClearDelay = 0;
          this.wave++;
          // Heal 1 shard every 2 waves
          if (this.wave % 2 === 0 && this.hp < this.maxHp) {
            this.hp++;
            this.updateHpUi();
          }
          this.spawnWave(this.wave);
        }
      }
    }

    this.updateEffects(dt);

    // Camera follow with subtle punch + shake
    const targetCamX = this.px * 0.25;
    const targetCamZ = 30 + this.pz * 0.25;
    this.camera.position.x += (targetCamX - this.camera.position.x) * Math.min(1, dt * 6);
    this.camera.position.z += (targetCamZ - this.camera.position.z) * Math.min(1, dt * 6);
    if (this.shake > 0.01) {
      this.camera.position.x += (Math.random() - 0.5) * this.shake;
      this.camera.position.y = 36 + (Math.random() - 0.5) * this.shake * 0.6;
      this.shake *= 0.86;
    } else {
      this.camera.position.y = 36;
    }
    this.camera.lookAt(this.px * 0.15, 0, this.pz * 0.15);

    // Update HUD numbers
    this.elScore.textContent = String(this.score);
    this.elBest.textContent = String(Math.max(this.bestScore, this.score));
    this.elWave.textContent = String(this.wave).padStart(2, '0');
    const mult = Math.min(10, 1 + Math.floor(this.combo / 2));
    this.elCombo.textContent = `×${mult}`;
    this.elParryFill.style.width = `${Math.max(0, (1 - this.parryCooldown / 0.52) * 100)}%`;
    this.elDashFill.style.width = `${Math.max(0, (1 - this.dashCooldown / 1.05) * 100)}%`;
  }

  private updatePlayer(dt: number): void {
    this.invulnTimer = Math.max(0, this.invulnTimer - dt);
    this.parryTimer = Math.max(0, this.parryTimer - dt);
    this.parryCooldown = Math.max(0, this.parryCooldown - dt);
    this.dashCooldown = Math.max(0, this.dashCooldown - dt);
    if (this.comboTimer > 0) {
      this.comboTimer -= dt;
      if (this.comboTimer <= 0) this.combo = 0;
    }

    if (this.dashTimer > 0) {
      this.dashTimer -= dt;
      this.px += this.dashDirX * 42 * dt;
      this.pz += this.dashDirZ * 42 * dt;
    } else {
      let ix = 0;
      let iz = 0;
      if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) iz -= 1;
      if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) iz += 1;
      if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) ix -= 1;
      if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) ix += 1;
      const len = Math.hypot(ix, iz);
      if (len > 0) {
        ix /= len;
        iz /= len;
      }
      const speed = 15.5;
      this.pvx += (ix * speed - this.pvx) * Math.min(1, dt * 14);
      this.pvz += (iz * speed - this.pvz) * Math.min(1, dt * 14);
      this.px += this.pvx * dt;
      this.pz += this.pvz * dt;
    }

    // Clamp to hex arena
    const dist = Math.hypot(this.px, this.pz);
    const maxR = ARENA_RADIUS - 1.8;
    if (dist > maxR) {
      this.px = (this.px / dist) * maxR;
      this.pz = (this.pz / dist) * maxR;
    }

    this.playerGroup.position.set(this.px, 0, this.pz);
    this.playerGroup.rotation.y = Math.atan2(this.aimPoint.x - this.px, this.aimPoint.z - this.pz);

    // Ward visual
    if (this.parryTimer > 0) {
      this.wardMat.opacity = 0.85 * (this.parryTimer / 0.28);
      const s = 1 + (1 - this.parryTimer / 0.28) * 0.25;
      this.wardMesh.scale.set(s, s, 1);
    } else {
      this.wardMat.opacity = 0;
    }

    this.playerCoreMat.emissiveIntensity = this.invulnTimer > 0 ? 0.35 : 1.4;
    this.aimRing.position.set(this.aimPoint.x, 0.15, this.aimPoint.z);
  }

  private updateEnemies(dt: number, time: number): void {
    for (let i = this.enemies.length - 1; i >= 0; i--) {
      const e = this.enemies[i];
      if (e.hp <= 0) {
        const mult = Math.min(10, 1 + Math.floor(this.combo / 2));
        this.score += (e.kind === 'sentinel' ? 500 : 100) * mult;
        this.spawnSparks(e.x, 1.4, e.z, e.kind === 'sentinel' ? 0xfacc15 : 0xf97316, e.kind === 'sentinel' ? 36 : 16);
        this.spawnRing(e.x, e.z, e.kind === 'sentinel' ? 9 : 4.2, 0xf97316, 0.42);
        this.sfx.playExplosion(e.kind === 'sentinel' ? 1.1 : 0.6);
        this.shake = Math.max(this.shake, e.kind === 'sentinel' ? 1.1 : 0.4);
        this.scene.remove(e.mesh);
        if (e.laserLine) this.scene.remove(e.laserLine);
        this.enemies.splice(i, 1);
        continue;
      }

      if (e.hitFlash > 0) {
        e.hitFlash = Math.max(0, e.hitFlash - dt * 5);
        e.bodyMat.emissive.setHex(0xffffff);
      } else {
        const hex =
          e.kind === 'caster' ? 0x38bdf8 : e.kind === 'striker' ? 0xf97316 : e.kind === 'prism' ? 0xef4444 : 0xf59e0b;
        e.bodyMat.emissive.setHex(hex);
      }

      const dx = this.px - e.x;
      const dz = this.pz - e.z;
      const dist = Math.max(0.1, Math.hypot(dx, dz));

      // Movement
      if (e.kind === 'caster' || e.kind === 'prism') {
        const desired = e.kind === 'caster' ? 15 : 19;
        const radial = dist > desired + 2 ? 1 : dist < desired - 2 ? -0.8 : 0;
        const strafe = Math.sin(time * 0.9 + e.id) > 0 ? 1 : -1;
        e.vx = ((dx / dist) * radial + (-dz / dist) * 0.55 * strafe) * 5.2;
        e.vz = ((dz / dist) * radial + (dx / dist) * 0.55 * strafe) * 5.2;
      } else if (e.kind === 'striker') {
        if (e.telegraph <= 0) {
          e.vx = (dx / dist) * 7.8;
          e.vz = (dz / dist) * 7.8;
        } else {
          e.vx *= 0.85;
          e.vz *= 0.85;
        }
      } else {
        // Sentinel slow orbit
        e.vx = ((dx / dist) * (dist > 13 ? 1 : -0.4) + (-dz / dist) * 0.5) * 3.8;
        e.vz = ((dz / dist) * (dist > 13 ? 1 : -0.4) + (dx / dist) * 0.5) * 3.8;
      }

      e.x += e.vx * dt;
      e.z += e.vz * dt;
      const ed = Math.hypot(e.x, e.z);
      if (ed > ARENA_RADIUS - 2) {
        e.x = (e.x / ed) * (ARENA_RADIUS - 2);
        e.z = (e.z / ed) * (ARENA_RADIUS - 2);
      }

      e.mesh.position.set(e.x, Math.sin(time * 3 + e.id) * 0.2, e.z);
      e.mesh.rotation.y = Math.atan2(dx, dz);

      // Attack / Telegraph state machine
      if (e.telegraph > 0) {
        e.telegraph -= dt;
        const frac = 1 - e.telegraph / e.telegraphMax;
        if (e.ringMesh) {
          (e.ringMesh.material as THREE.MeshBasicMaterial).opacity = 0.25 + frac * 0.7;
          const s = 1.3 - frac * 0.45;
          e.ringMesh.scale.set(s, s, 1);
        }

        // Prism laser telegraph line
        if (e.kind === 'prism') {
          if (!e.laserLine) {
            const pts = [new THREE.Vector3(e.x, 1.1, e.z), new THREE.Vector3(e.x + Math.sin(e.aimAngle) * 48, 1.1, e.z + Math.cos(e.aimAngle) * 48)];
            e.laserLine = new THREE.Line(
              new THREE.BufferGeometry().setFromPoints(pts),
              new THREE.LineBasicMaterial({ color: 0xef4444, transparent: true, opacity: 0.75 })
            );
            this.scene.add(e.laserLine);
          }
        }

        if (e.telegraph <= 0) {
          if (e.ringMesh) (e.ringMesh.material as THREE.MeshBasicMaterial).opacity = 0;
          if (e.kind === 'caster') {
            const spd = 17 + Math.min(8, this.wave * 0.8);
            this.spawnOrb(e.x, e.z, (dx / dist) * spd, (dz / dist) * spd, false);
            e.cooldown = Math.max(1.1, 2.2 - this.wave * 0.08);
          } else if (e.kind === 'striker') {
            // Lunge toward player — parryable if player has ward up!
            const lungeDist = Math.min(10, dist + 2);
            e.x += (dx / dist) * lungeDist;
            e.z += (dz / dist) * lungeDist;
            if (Math.hypot(this.px - e.x, this.pz - e.z) < 3.6) {
              if (this.parryTimer > 0) {
                this.onSuccessfulParry(e.x, e.z);
                e.hp -= 3;
                e.hitFlash = 1;
              } else {
                this.damagePlayer();
              }
            }
            e.cooldown = 1.9;
          } else if (e.kind === 'prism') {
            // Unparryable red laser beam check
            const lx = Math.sin(e.aimAngle);
            const lz = Math.cos(e.aimAngle);
            const pxRel = this.px - e.x;
            const pzRel = this.pz - e.z;
            const proj = pxRel * lx + pzRel * lz;
            if (proj > 0 && proj < 48) {
              const perp = Math.abs(pxRel * lz - pzRel * lx);
              if (perp < 1.5) {
                this.damagePlayer();
              }
            }
            this.spawnRing(e.x, e.z, 3.2, 0xef4444, 0.3);
            this.sfx.playExplosion(0.45);
            if (e.laserLine) {
              this.scene.remove(e.laserLine);
              e.laserLine = undefined;
            }
            e.cooldown = 2.6;
          } else {
            // Sentinel 5-orb radial cyan volley
            const baseAng = Math.atan2(dx, dz);
            for (let k = -2; k <= 2; k++) {
              const a = baseAng + k * 0.24;
              this.spawnOrb(e.x, e.z, Math.sin(a) * 16.5, Math.cos(a) * 16.5, false);
            }
            e.cooldown = 2.1;
          }
        }
      } else {
        e.cooldown -= dt;
        if (e.cooldown <= 0) {
          if (e.kind === 'striker' && dist > 11) {
            e.cooldown = 0.25;
          } else {
            e.telegraph = e.telegraphMax;
            e.aimAngle = Math.atan2(dx, dz);
          }
        }
      }
    }
  }

  private onSuccessfulParry(x: number, z: number): void {
    this.parriesTotal++;
    this.combo++;
    this.comboTimer = 4.2;
    this.parryCooldown = 0.08; // Instant parry chain reset!
    this.hitStop = 0.055;
    this.shake = 0.65;
    this.spawnRing(x, z, 5.2, 0xfacc15, 0.34);
    this.spawnSparks(x, 1.2, z, 0xfacc15, 18);
    this.sfx.playParry(this.combo);
    this.showCallout(this.combo >= 4 ? `PARRY CHAIN ×${this.combo}!` : 'PERFECT PARRY!');
  }

  private updateOrbs(dt: number): void {
    for (let i = this.orbs.length - 1; i >= 0; i--) {
      const o = this.orbs[i];
      o.life += dt;
      o.x += o.vx * dt;
      o.z += o.vz * dt;
      o.mesh.position.set(o.x, 1.15, o.z);

      let remove = o.life > 4.0 || Math.hypot(o.x, o.z) > ARENA_RADIUS + 4;

      if (!o.reflected) {
        const d = Math.hypot(o.x - this.px, o.z - this.pz);
        if (this.parryTimer > 0 && d < 3.6) {
          // Reflect toward cursor or nearest enemy at 2.8x speed!
          o.reflected = true;
          o.damage = 3;
          o.life = 0;
          (o.mesh.material as THREE.MeshBasicMaterial).color.setHex(0xfacc15);
          o.mesh.scale.setScalar(1.35);

          // Aim at nearest enemy to cursor for super satisfying feel
          let tx = this.aimPoint.x;
          let tz = this.aimPoint.z;
          let bestD = 14;
          for (const e of this.enemies) {
            const ed = Math.hypot(e.x - this.aimPoint.x, e.z - this.aimPoint.z);
            if (ed < bestD) {
              bestD = ed;
              tx = e.x;
              tz = e.z;
            }
          }
          const rdx = tx - o.x;
          const rdz = tz - o.z;
          const rLen = Math.max(0.1, Math.hypot(rdx, rdz));
          o.vx = (rdx / rLen) * 44;
          o.vz = (rdz / rLen) * 44;
          this.onSuccessfulParry(o.x, o.z);
        } else if (d < 1.25) {
          this.damagePlayer();
          remove = true;
        }
      } else {
        for (const e of this.enemies) {
          if (Math.hypot(o.x - e.x, o.z - e.z) < e.radius + o.radius) {
            e.hp -= o.damage;
            e.hitFlash = 1;
            this.spawnSparks(o.x, 1.2, o.z, 0xfacc15, 14);
            this.spawnRing(o.x, o.z, 3.4, 0xfacc15, 0.25);
            this.hitStop = 0.03;
            remove = true;
            break;
          }
        }
      }

      if (remove) {
        this.scene.remove(o.mesh);
        this.orbs.splice(i, 1);
      }
    }
  }

  private updateEffects(dt: number): void {
    let idx = 0;
    for (let i = this.sparks.length - 1; i >= 0; i--) {
      const s = this.sparks[i];
      s.life += dt;
      if (s.life >= s.maxLife) {
        this.sparks.splice(i, 1);
        continue;
      }
      s.vy -= 22 * dt;
      s.x += s.vx * dt;
      s.y = Math.max(0.15, s.y + s.vy * dt);
      s.z += s.vz * dt;

      if (idx < 420) {
        const fade = 1 - s.life / s.maxLife;
        this.dummy.position.set(s.x, s.y, s.z);
        this.dummy.rotation.set(s.life * 8, s.life * 5, 0);
        this.dummy.scale.setScalar(s.size * fade);
        this.dummy.updateMatrix();
        this.sparkMesh.setMatrixAt(idx, this.dummy.matrix);
        this.tmpColor.setHex(s.color);
        this.sparkMesh.setColorAt(idx, this.tmpColor);
        idx++;
      }
    }
    this.sparkMesh.count = idx;
    this.sparkMesh.instanceMatrix.needsUpdate = true;
    if (this.sparkMesh.instanceColor) this.sparkMesh.instanceColor.needsUpdate = true;

    for (let i = this.rings.length - 1; i >= 0; i--) {
      const r = this.rings[i];
      r.life += dt;
      if (r.life >= r.maxLife) {
        this.scene.remove(r.mesh);
        this.rings.splice(i, 1);
        continue;
      }
      const t = r.life / r.maxLife;
      const rad = r.maxRadius * (1 - (1 - t) * (1 - t));
      r.mesh.scale.set(rad, rad, 1);
      r.mat.opacity = (1 - t) * 0.85;
    }

    for (let i = this.ghostMeshes.length - 1; i >= 0; i--) {
      const g = this.ghostMeshes[i];
      g.life -= dt;
      if (g.life <= 0) {
        this.scene.remove(g.mesh);
        this.ghostMeshes.splice(i, 1);
      } else {
        (g.mesh.material as THREE.MeshBasicMaterial).opacity = g.life * 2;
      }
    }
  }

  private onKeyDown = (e: KeyboardEvent): void => {
    this.keys.add(e.code);
    if (e.code === 'Space') {
      e.preventDefault();
      if (this.phase !== 'playing') this.startGame();
      else this.triggerParry();
    } else if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') {
      this.triggerDash();
    }
  };

  private onKeyUp = (e: KeyboardEvent): void => {
    this.keys.delete(e.code);
  };

  private onPointerMove = (e: PointerEvent): void => {
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.pointerNdc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    this.pointerNdc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    this.raycaster.setFromCamera(this.pointerNdc, this.camera);
    this.raycaster.ray.intersectPlane(this.groundPlane, this.aimPoint);
  };

  private onPointerDown = (e: PointerEvent): void => {
    if (this.phase !== 'playing') return;
    if (e.button === 0) this.triggerParry();
    else if (e.button === 2) this.triggerDash();
  };

  private onContextMenu = (e: MouseEvent): void => {
    e.preventDefault();
  };

  private handleResize = (): void => {
    const w = this.viewport.clientWidth || window.innerWidth;
    const h = this.viewport.clientHeight || window.innerHeight;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
    this.composer.setSize(w, h);
    this.bloomPass.setSize(w, h);
  };

  private bindEvents(): void {
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('resize', this.handleResize);
    this.renderer.domElement.addEventListener('pointermove', this.onPointerMove);
    this.renderer.domElement.addEventListener('pointerdown', this.onPointerDown);
    this.renderer.domElement.addEventListener('contextmenu', this.onContextMenu);
  }

  private unbindEvents(): void {
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('resize', this.handleResize);
    this.renderer.domElement.removeEventListener('pointermove', this.onPointerMove);
    this.renderer.domElement.removeEventListener('pointerdown', this.onPointerDown);
    this.renderer.domElement.removeEventListener('contextmenu', this.onContextMenu);
  }
}
