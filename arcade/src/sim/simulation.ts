import { clampToMap, getTerrainHeight, HALF_MAP, MAP_SIZE } from './terrain.ts';
import type {
  AbilityState,
  CommandMode,
  Faction,
  OrbitalEvent,
  Particle,
  Projectile,
  Sector,
  Shockwave,
  SimTelemetry,
  SquadRole,
  Structure,
  StructureKind,
  Unit,
  UnitKind,
} from './types.ts';
import { DominionWarAI } from './warAI.ts';

export const HEATMAP_RES = 24;

interface UnitStats {
  hp: number;
  speed: number;
  range: number;
  damage: number;
  fireRate: number;
  scale: number;
}

const UNIT_STATS: Record<UnitKind, UnitStats> = {
  trooper: { hp: 58, speed: 6.4, range: 11.5, damage: 7, fireRate: 0.72, scale: 1.0 },
  skirmisher: { hp: 46, speed: 8.8, range: 14.2, damage: 9, fireRate: 0.95, scale: 0.92 },
  mech: { hp: 210, speed: 4.3, range: 16.5, damage: 24, fireRate: 1.45, scale: 1.75 },
};

const STRUCTURE_HP: Record<StructureKind, number> = {
  hq: 2400,
  extractor: 380,
  barracks: 560,
  turret: 340,
};

export interface SimCallbacks {
  onOrbitalCharge?: () => void;
  onExplosion?: (intensity: number) => void;
  onEmp?: () => void;
  onDropPod?: () => void;
  onCameraShake?: (amount: number) => void;
}

export class TheaterSimulation {
  public units: Unit[] = [];
  public structures: Structure[] = [];
  public sectors: Sector[] = [];
  public projectiles: Projectile[] = [];
  public orbitals: OrbitalEvent[] = [];
  public particles: Particle[] = [];
  public shockwaves: Shockwave[] = [];
  public heatmap: Float32Array = new Float32Array(HEATMAP_RES * HEATMAP_RES);

  public dominionAI = new DominionWarAI();
  public elapsed = 0;
  public paused = false;
  public speed = 1;
  public winner: Faction | null = null;
  public totalCasualties = 0;
  public vanguardResources = 180;
  public playerRallyPoint: { x: number; z: number; timer: number } | null = null;

  public abilities: Record<CommandMode, AbilityState> = {
    rally: { cooldown: 0, maxCooldown: 1.2 },
    dropPod: { cooldown: 0, maxCooldown: 10 },
    orbitalStrike: { cooldown: 0, maxCooldown: 14 },
    empBarrage: { cooldown: 0, maxCooldown: 12 },
  };

  private nextId = 1;
  private vanguardSpawnTimer = 0;
  private vanguardPlanTimer = 0;
  private heatmapTimer = 0;
  private callbacks: SimCallbacks;

  constructor(callbacks: SimCallbacks = {}) {
    this.callbacks = callbacks;
    this.reset();
  }

  public reset(): void {
    this.units = [];
    this.structures = [];
    this.projectiles = [];
    this.orbitals = [];
    this.particles = [];
    this.shockwaves = [];
    this.heatmap.fill(0);
    this.elapsed = 0;
    this.winner = null;
    this.totalCasualties = 0;
    this.vanguardResources = 180;
    this.playerRallyPoint = null;
    this.vanguardSpawnTimer = 0;
    this.vanguardPlanTimer = 0;
    this.heatmapTimer = 0;
    this.nextId = 1;

    for (const key of Object.keys(this.abilities) as CommandMode[]) {
      this.abilities[key].cooldown = 0;
    }

    this.sectors = [
      this.createSector('CORE-0', 'Central Basin', 0, 0, 11, null),
      this.createSector('DELTA-W', 'West Ridge', -28, -14, 10, null),
      this.createSector('ECHO-E', 'East Relay', 28, 14, 10, null),
      this.createSector('SIGMA-S', 'South Foundry', -14, 34, 9.5, 'vanguard'),
      this.createSector('ALPHA-N', 'North Spire', 14, -34, 9.5, 'dominion'),
    ];

    this.dominionAI.reset();

    // Vanguard Base (SW)
    this.spawnStructure('vanguard', 'hq', -42, 38, null, true);
    this.spawnStructure('vanguard', 'barracks', -34, 32, null, true);
    this.spawnStructure('vanguard', 'turret', -29, 39, null, true);
    this.spawnStructure('vanguard', 'extractor', -11, 32, 'SIGMA-S', true);

    // Dominion Base (NE)
    this.spawnStructure('dominion', 'hq', 42, -38, null, true);
    this.spawnStructure('dominion', 'barracks', 34, -32, null, true);
    this.spawnStructure('dominion', 'turret', 29, -39, null, true);
    this.spawnStructure('dominion', 'extractor', 11, -32, 'ALPHA-N', true);

    // Starting forces so action begins immediately
    for (let i = 0; i < 16; i++) {
      const kind: UnitKind = i < 2 ? 'mech' : i < 7 ? 'skirmisher' : 'trooper';
      this.spawnUnit('vanguard', kind, -30 + (Math.random() - 0.5) * 14, 28 + (Math.random() - 0.5) * 14, 'attack');
    }
    for (let i = 0; i < 18; i++) {
      const kind: UnitKind = i < 2 ? 'mech' : i < 8 ? 'skirmisher' : 'trooper';
      this.spawnUnit('dominion', kind, 30 + (Math.random() - 0.5) * 14, -28 + (Math.random() - 0.5) * 14, 'attack');
    }
  }

  private createSector(
    id: string,
    name: string,
    x: number,
    z: number,
    radius: number,
    owner: Faction | null
  ): Sector {
    return {
      id,
      name,
      x,
      z,
      radius,
      owner,
      captureProgress: owner === 'vanguard' ? 1 : owner === 'dominion' ? -1 : 0,
      vanguardPower: 0,
      dominionPower: 0,
      threatToDominion: 0,
      opportunityForDominion: 0,
      hasExtractor: false,
      hasTurret: false,
    };
  }

  public spawnStructure(
    faction: Faction,
    kind: StructureKind,
    x: number,
    z: number,
    sectorId: string | null,
    instant = false
  ): boolean {
    const pos = clampToMap(x, z, 8);
    // Avoid overlapping existing structures
    for (const s of this.structures) {
      if (Math.hypot(s.x - pos.x, s.z - pos.z) < 5.5) {
        return false;
      }
    }
    const maxHp = STRUCTURE_HP[kind];
    this.structures.push({
      id: this.nextId++,
      faction,
      kind,
      sectorId,
      x: pos.x,
      y: getTerrainHeight(pos.x, pos.z),
      z: pos.z,
      hp: instant ? maxHp : maxHp * 0.25,
      maxHp,
      buildProgress: instant ? 1 : 0.05,
      cooldown: 0,
      stunTimer: 0,
      turretYaw: faction === 'vanguard' ? -Math.PI * 0.25 : Math.PI * 0.75,
      hitFlash: 0,
    });
    return true;
  }

  public spawnUnit(faction: Faction, kind: UnitKind, x: number, z: number, role: SquadRole): boolean {
    const pos = clampToMap(x, z, 5);
    const stats = UNIT_STATS[kind];
    this.units.push({
      id: this.nextId++,
      faction,
      kind,
      role,
      x: pos.x,
      y: getTerrainHeight(pos.x, pos.z),
      z: pos.z,
      vx: 0,
      vz: 0,
      facing: faction === 'vanguard' ? -Math.PI * 0.25 : Math.PI * 0.75,
      hp: stats.hp,
      maxHp: stats.hp,
      speed: stats.speed,
      range: stats.range,
      damage: stats.damage,
      fireRate: stats.fireRate,
      cooldown: Math.random() * stats.fireRate,
      stunTimer: 0,
      targetX: 0,
      targetZ: 0,
      targetUnitId: null,
      targetStructureId: null,
      hitFlash: 0,
      scale: stats.scale,
    });
    return true;
  }

  public issuePlayerCommand(mode: CommandMode, x: number, z: number): boolean {
    const ability = this.abilities[mode];
    if (ability.cooldown > 0) return false;
    const pos = clampToMap(x, z, 6);

    if (mode === 'rally') {
      ability.cooldown = ability.maxCooldown;
      this.playerRallyPoint = { x: pos.x, z: pos.z, timer: 14 };
      // Redirect nearby / attack Vanguard units
      let idx = 0;
      for (const u of this.units) {
        if (u.faction !== 'vanguard') continue;
        u.targetX = pos.x + Math.cos(idx * 1.4) * 5.5;
        u.targetZ = pos.z + Math.sin(idx * 1.4) * 5.5;
        idx++;
      }
      this.spawnShockwave(pos.x, pos.z, 7, 0x2dd4bf, 0.55);
      return true;
    }

    if (mode === 'dropPod') {
      ability.cooldown = ability.maxCooldown;
      this.orbitals.push({
        id: this.nextId++,
        kind: 'dropPod',
        faction: 'vanguard',
        x: pos.x,
        z: pos.z,
        radius: 6.5,
        timer: 0,
        duration: 0.75,
        detonated: false,
      });
      this.dominionAI.notifyPlayerStrike(this.elapsed, pos.x, pos.z, 'Vanguard Drop Pod');
      return true;
    }

    if (mode === 'orbitalStrike') {
      ability.cooldown = ability.maxCooldown;
      this.orbitals.push({
        id: this.nextId++,
        kind: 'orbitalStrike',
        faction: 'vanguard',
        x: pos.x,
        z: pos.z,
        radius: 13.5,
        timer: 0,
        duration: 1.05,
        detonated: false,
      });
      this.callbacks.onOrbitalCharge?.();
      this.dominionAI.notifyPlayerStrike(this.elapsed, pos.x, pos.z, 'Orbital Strike');
      return true;
    }

    if (mode === 'empBarrage') {
      ability.cooldown = ability.maxCooldown;
      this.orbitals.push({
        id: this.nextId++,
        kind: 'empBarrage',
        faction: 'vanguard',
        x: pos.x,
        z: pos.z,
        radius: 16,
        timer: 0,
        duration: 0.65,
        detonated: false,
      });
      this.dominionAI.notifyPlayerStrike(this.elapsed, pos.x, pos.z, 'EMP Barrage');
      return true;
    }

    return false;
  }

  public step(rawDt: number): void {
    if (this.paused) return;
    const dt = Math.min(rawDt, 0.05) * this.speed;
    this.elapsed += dt;

    // Tick ability cooldowns
    for (const key of Object.keys(this.abilities) as CommandMode[]) {
      if (this.abilities[key].cooldown > 0) {
        this.abilities[key].cooldown = Math.max(0, this.abilities[key].cooldown - dt);
      }
    }

    if (this.playerRallyPoint) {
      this.playerRallyPoint.timer -= dt;
      if (this.playerRallyPoint.timer <= 0) {
        this.playerRallyPoint = null;
      }
    }

    this.updateSectors(dt);
    this.updateVanguardCommander(dt);
    this.dominionAI.update(dt, this.elapsed, this.units, this.structures, this.sectors, {
      spawnStructure: (kind, x, z, sectorId) => this.spawnStructure('dominion', kind, x, z, sectorId, false),
      spawnUnit: (kind, x, z, role) => this.spawnUnit('dominion', kind, x, z, role),
    });

    this.updateStructures(dt);
    this.updateUnits(dt);
    this.updateProjectiles(dt);
    this.updateOrbitals(dt);
    this.updateParticlesAndShockwaves(dt);

    this.heatmapTimer += dt;
    if (this.heatmapTimer >= 0.25) {
      this.heatmapTimer = 0;
      this.rebuildHeatmap();
    }

    // Check victory
    if (!this.winner) {
      const vanHq = this.structures.find((s) => s.faction === 'vanguard' && s.kind === 'hq');
      const domHq = this.structures.find((s) => s.faction === 'dominion' && s.kind === 'hq');
      if (!vanHq) this.winner = 'dominion';
      else if (!domHq) this.winner = 'vanguard';
    }
  }

  private updateSectors(dt: number): void {
    for (const s of this.sectors) {
      s.vanguardPower = 0;
      s.dominionPower = 0;
      s.hasExtractor = false;
      s.hasTurret = false;
    }

    for (const st of this.structures) {
      if (!st.sectorId) continue;
      const sec = this.sectors.find((s) => s.id === st.sectorId);
      if (!sec) continue;
      if (st.kind === 'extractor') sec.hasExtractor = true;
      if (st.kind === 'turret') sec.hasTurret = true;
    }

    for (const u of this.units) {
      const weight = u.kind === 'mech' ? 2.6 : 1.0;
      for (const s of this.sectors) {
        const d = Math.hypot(u.x - s.x, u.z - s.z);
        if (d <= s.radius + 4) {
          if (u.faction === 'vanguard') s.vanguardPower += weight;
          else s.dominionPower += weight;
        }
      }
    }

    for (const s of this.sectors) {
      const diff = s.vanguardPower - s.dominionPower;
      if (Math.abs(diff) > 0.2) {
        s.captureProgress = Math.max(-1, Math.min(1, s.captureProgress + Math.sign(diff) * Math.min(4, Math.abs(diff)) * 0.08 * dt));
      }
      if (s.captureProgress >= 0.95) s.owner = 'vanguard';
      else if (s.captureProgress <= -0.95) s.owner = 'dominion';
    }
  }

  private updateVanguardCommander(dt: number): void {
    const vanStructures = this.structures.filter((s) => s.faction === 'vanguard');
    const vanHq = vanStructures.find((s) => s.kind === 'hq');
    const domHq = this.structures.find((s) => s.faction === 'dominion' && s.kind === 'hq');
    if (!vanHq || !domHq) return;

    const extractors = vanStructures.filter((s) => s.kind === 'extractor' && s.buildProgress >= 1);
    const ownedSectors = this.sectors.filter((s) => s.owner === 'vanguard');
    this.vanguardResources = Math.min(
      800,
      this.vanguardResources + (13.5 + extractors.length * 6 + ownedSectors.length * 2.2) * dt
    );

    this.vanguardSpawnTimer += dt;
    if (this.vanguardSpawnTimer >= 1.25) {
      this.vanguardSpawnTimer = 0;
      const vanUnits = this.units.filter((u) => u.faction === 'vanguard');
      if (vanUnits.length < 90) {
        const spawners = vanStructures.filter(
          (s) => (s.kind === 'barracks' || s.kind === 'hq') && s.buildProgress >= 1 && s.stunTimer <= 0
        );
        const spawner = spawners[Math.floor(Math.random() * spawners.length)];
        if (spawner) {
          const roll = Math.random();
          const kind: UnitKind =
            this.vanguardResources >= 70 && roll < 0.24
              ? 'mech'
              : this.vanguardResources >= 34 && roll < 0.6
                ? 'skirmisher'
                : 'trooper';
          const cost = kind === 'mech' ? 44 : kind === 'skirmisher' ? 22 : 16;
          if (this.vanguardResources >= cost) {
            const ang = Math.random() * Math.PI * 2;
            this.spawnUnit('vanguard', kind, spawner.x + Math.cos(ang) * 5.2, spawner.z + Math.sin(ang) * 5.2, 'attack');
            this.vanguardResources -= cost;
          }
        }
      }
      // Auto-build extractor on owned un-extracted sector
      if (this.vanguardResources >= 75) {
        const openSec = this.sectors.find((s) => s.owner === 'vanguard' && !s.hasExtractor);
        if (openSec && this.spawnStructure('vanguard', 'extractor', openSec.x - 3.2, openSec.z + 2.4, openSec.id, false)) {
          this.vanguardResources -= 70;
        }
      }
    }

    this.vanguardPlanTimer += dt;
    if (this.vanguardPlanTimer >= 1.8 && !this.playerRallyPoint) {
      this.vanguardPlanTimer = 0;
      const targetSector =
        this.sectors.find((s) => s.id === 'CORE-0' && s.owner !== 'vanguard') ??
        this.sectors.find((s) => s.owner !== 'vanguard');
      const goal = targetSector ? { x: targetSector.x, z: targetSector.z } : { x: domHq.x, z: domHq.z };
      let idx = 0;
      for (const u of this.units) {
        if (u.faction !== 'vanguard') continue;
        u.targetX = goal.x + Math.cos(idx * 1.9) * 6;
        u.targetZ = goal.z + Math.sin(idx * 1.9) * 6;
        idx++;
      }
    }
  }

  private updateStructures(dt: number): void {
    for (let i = this.structures.length - 1; i >= 0; i--) {
      const s = this.structures[i];
      if (s.hitFlash > 0) s.hitFlash = Math.max(0, s.hitFlash - dt * 4);
      if (s.stunTimer > 0) s.stunTimer = Math.max(0, s.stunTimer - dt);

      if (s.buildProgress < 1) {
        s.buildProgress = Math.min(1, s.buildProgress + dt * 0.28);
        s.hp = Math.min(s.maxHp, s.hp + s.maxHp * 0.25 * dt);
        continue;
      }

      if ((s.kind === 'turret' || s.kind === 'hq') && s.stunTimer <= 0) {
        s.cooldown -= dt;
        const range = s.kind === 'hq' ? 22 : 20;
        if (s.cooldown <= 0) {
          let nearest: Unit | null = null;
          let bestDist = range;
          for (const u of this.units) {
            if (u.faction === s.faction) continue;
            const d = Math.hypot(u.x - s.x, u.z - s.z);
            if (d < bestDist) {
              bestDist = d;
              nearest = u;
            }
          }
          if (nearest) {
            s.turretYaw = Math.atan2(nearest.x - s.x, nearest.z - s.z);
            this.fireProjectile(
              s.faction,
              s.x,
              s.y + (s.kind === 'hq' ? 4.8 : 2.8),
              s.z,
              nearest.x,
              nearest.y + 0.9,
              nearest.z,
              s.kind === 'hq' ? 28 : 18,
              s.kind === 'hq' ? 2.5 : 0,
              true
            );
            s.cooldown = s.kind === 'hq' ? 0.85 : 0.65;
          }
        }
      }

      if (s.hp <= 0) {
        this.spawnExplosion(s.x, s.y + 1.5, s.z, s.faction === 'vanguard' ? 0x2dd4bf : 0xf97316, s.kind === 'hq' ? 38 : 18);
        this.spawnShockwave(s.x, s.z, s.kind === 'hq' ? 20 : 9, s.faction === 'vanguard' ? 0x2dd4bf : 0xf97316, 0.7);
        this.callbacks.onExplosion?.(s.kind === 'hq' ? 1.2 : 0.65);
        this.callbacks.onCameraShake?.(s.kind === 'hq' ? 1.4 : 0.45);
        if (s.faction === 'dominion') {
          this.dominionAI.notifyStructureLost(this.elapsed, s.kind);
        }
        this.structures.splice(i, 1);
      }
    }
  }

  private updateUnits(dt: number): void {
    // Simple spatial hash grid for fast separation & target lookup
    const cellSize = 12;
    const grid = new Map<number, Unit[]>();
    const cellKey = (cx: number, cz: number): number => ((cx + 64) << 8) | (cz + 64);

    for (const u of this.units) {
      const cx = Math.floor(u.x / cellSize);
      const cz = Math.floor(u.z / cellSize);
      const key = cellKey(cx, cz);
      let bucket = grid.get(key);
      if (!bucket) {
        bucket = [];
        grid.set(key, bucket);
      }
      bucket.push(u);
    }

    for (let i = this.units.length - 1; i >= 0; i--) {
      const u = this.units[i];
      if (u.hp <= 0) {
        this.totalCasualties++;
        this.spawnExplosion(
          u.x,
          u.y + 0.7,
          u.z,
          u.faction === 'vanguard' ? 0x2dd4bf : 0xf97316,
          u.kind === 'mech' ? 14 : 6
        );
        this.units.splice(i, 1);
        continue;
      }

      if (u.hitFlash > 0) u.hitFlash = Math.max(0, u.hitFlash - dt * 5);
      if (u.stunTimer > 0) {
        u.stunTimer = Math.max(0, u.stunTimer - dt);
        u.vx *= 0.85;
        u.vz *= 0.85;
        continue;
      }

      u.cooldown = Math.max(0, u.cooldown - dt);

      const cx = Math.floor(u.x / cellSize);
      const cz = Math.floor(u.z / cellSize);

      // Find nearest enemy unit in nearby cells + separation force
      let sepX = 0;
      let sepZ = 0;
      let nearestEnemy: Unit | null = null;
      let bestEnemyDist = Math.max(u.range + 9, 19);

      for (let ox = -1; ox <= 1; ox++) {
        for (let oz = -1; oz <= 1; oz++) {
          const bucket = grid.get(cellKey(cx + ox, cz + oz));
          if (!bucket) continue;
          for (const other of bucket) {
            if (other === u) continue;
            const dx = u.x - other.x;
            const dz = u.z - other.z;
            const dSq = dx * dx + dz * dz;
            if (dSq < 4.4 && dSq > 0.001) {
              const d = Math.sqrt(dSq);
              const push = (2.1 - d) / d;
              sepX += dx * push * 3.6;
              sepZ += dz * push * 3.6;
            }
            if (other.faction !== u.faction) {
              const d = Math.sqrt(dSq);
              if (d < bestEnemyDist) {
                bestEnemyDist = d;
                nearestEnemy = other;
              }
            }
          }
        }
      }

      // Check enemy structures if no closer unit
      let nearestStruct: Structure | null = null;
      let bestStructDist = u.range + 7;
      if (!nearestEnemy || bestEnemyDist > u.range) {
        for (const s of this.structures) {
          if (s.faction === u.faction) continue;
          const d = Math.hypot(s.x - u.x, s.z - u.z);
          if (d < bestStructDist) {
            bestStructDist = d;
            nearestStruct = s;
          }
        }
      }

      // Decide movement & combat
      let desiredVx = 0;
      let desiredVz = 0;

      if (nearestEnemy && bestEnemyDist <= u.range) {
        u.facing = Math.atan2(nearestEnemy.x - u.x, nearestEnemy.z - u.z);
        if (u.cooldown <= 0) {
          this.fireProjectile(
            u.faction,
            u.x,
            u.y + 0.85 * u.scale,
            u.z,
            nearestEnemy.x,
            nearestEnemy.y + 0.7,
            nearestEnemy.z,
            u.damage,
            u.kind === 'mech' ? 2.2 : 0,
            u.kind === 'mech'
          );
          u.cooldown = u.fireRate * (0.88 + Math.random() * 0.24);
        }
        // Skirmishers strafe slightly while firing
        if (u.kind === 'skirmisher') {
          desiredVx = Math.cos(u.facing) * u.speed * 0.45;
          desiredVz = -Math.sin(u.facing) * u.speed * 0.45;
        }
      } else if (nearestStruct && bestStructDist <= u.range + 2.5) {
        u.facing = Math.atan2(nearestStruct.x - u.x, nearestStruct.z - u.z);
        if (u.cooldown <= 0) {
          this.fireProjectile(
            u.faction,
            u.x,
            u.y + 0.85 * u.scale,
            u.z,
            nearestStruct.x,
            nearestStruct.y + 1.4,
            nearestStruct.z,
            u.damage,
            u.kind === 'mech' ? 2.2 : 0,
            u.kind === 'mech'
          );
          u.cooldown = u.fireRate;
        }
      } else {
        const goalX = nearestEnemy ? nearestEnemy.x : nearestStruct ? nearestStruct.x : u.targetX;
        const goalZ = nearestEnemy ? nearestEnemy.z : nearestStruct ? nearestStruct.z : u.targetZ;
        const dx = goalX - u.x;
        const dz = goalZ - u.z;
        const dist = Math.hypot(dx, dz);
        if (dist > 1.5) {
          desiredVx = (dx / dist) * u.speed;
          desiredVz = (dz / dist) * u.speed;
          u.facing = Math.atan2(dx, dz);
        }
      }

      u.vx += (desiredVx + sepX - u.vx) * Math.min(1, dt * 6);
      u.vz += (desiredVz + sepZ - u.vz) * Math.min(1, dt * 6);

      const nextPos = clampToMap(u.x + u.vx * dt, u.z + u.vz * dt, 4);
      u.x = nextPos.x;
      u.z = nextPos.z;
      u.y = getTerrainHeight(u.x, u.z);
    }
  }

  private fireProjectile(
    faction: Faction,
    x: number,
    y: number,
    z: number,
    tx: number,
    ty: number,
    tz: number,
    damage: number,
    splash: number,
    heavy: boolean
  ): void {
    const dx = tx - x;
    const dy = ty - y;
    const dz = tz - z;
    const dist = Math.max(0.1, Math.hypot(dx, dy, dz));
    const speed = heavy ? 46 : 58;
    this.projectiles.push({
      id: this.nextId++,
      faction,
      x,
      y,
      z,
      vx: (dx / dist) * speed,
      vy: (dy / dist) * speed,
      vz: (dz / dist) * speed,
      damage,
      splash,
      life: 0,
      maxLife: Math.min(1.4, dist / speed + 0.12),
      heavy,
    });
  }

  private updateProjectiles(dt: number): void {
    for (let i = this.projectiles.length - 1; i >= 0; i--) {
      const p = this.projectiles[i];
      p.life += dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;

      let hit = false;
      const hitRadius = p.heavy ? 1.7 : 1.25;

      for (const u of this.units) {
        if (u.faction === p.faction) continue;
        const d = Math.hypot(u.x - p.x, u.z - p.z);
        if (d < hitRadius * u.scale) {
          this.applyDamage(p.faction, p.x, p.z, p.damage, p.splash, u, null);
          hit = true;
          break;
        }
      }

      if (!hit) {
        for (const s of this.structures) {
          if (s.faction === p.faction) continue;
          const rad = s.kind === 'hq' ? 4.4 : 2.6;
          if (Math.hypot(s.x - p.x, s.z - p.z) < rad) {
            this.applyDamage(p.faction, p.x, p.z, p.damage, p.splash, null, s);
            hit = true;
            break;
          }
        }
      }

      if (hit || p.life >= p.maxLife || p.y < getTerrainHeight(p.x, p.z) - 0.2) {
        if (!hit && p.splash > 0) {
          this.applyDamage(p.faction, p.x, p.z, p.damage, p.splash, null, null);
        }
        this.projectiles.splice(i, 1);
      }
    }
  }

  private applyDamage(
    attacker: Faction,
    x: number,
    z: number,
    damage: number,
    splash: number,
    directUnit: Unit | null,
    directStruct: Structure | null
  ): void {
    if (splash > 0) {
      for (const u of this.units) {
        if (u.faction === attacker) continue;
        const d = Math.hypot(u.x - x, u.z - z);
        if (d <= splash) {
          u.hp -= damage * (1 - (d / splash) * 0.45);
          u.hitFlash = 1;
        }
      }
      for (const s of this.structures) {
        if (s.faction === attacker) continue;
        const d = Math.hypot(s.x - x, s.z - z);
        if (d <= splash + 2.5) {
          s.hp -= damage * 0.85;
          s.hitFlash = 1;
        }
      }
      this.spawnExplosion(x, getTerrainHeight(x, z) + 0.6, z, attacker === 'vanguard' ? 0x38bdf8 : 0xfb923c, 5);
    } else {
      if (directUnit) {
        directUnit.hp -= damage;
        directUnit.hitFlash = 1;
      }
      if (directStruct) {
        directStruct.hp -= damage;
        directStruct.hitFlash = 1;
      }
    }
  }

  private updateOrbitals(dt: number): void {
    for (let i = this.orbitals.length - 1; i >= 0; i--) {
      const o = this.orbitals[i];
      o.timer += dt;
      if (!o.detonated && o.timer >= o.duration) {
        o.detonated = true;
        const y = getTerrainHeight(o.x, o.z);
        if (o.kind === 'orbitalStrike') {
          for (const u of this.units) {
            const d = Math.hypot(u.x - o.x, u.z - o.z);
            if (d <= o.radius) {
              const dmg = u.faction === 'dominion' ? 240 : 40;
              u.hp -= dmg * (1 - (d / o.radius) * 0.35);
              u.hitFlash = 1;
            }
          }
          for (const s of this.structures) {
            if (s.faction === o.faction) continue;
            const d = Math.hypot(s.x - o.x, s.z - o.z);
            if (d <= o.radius + 2.5) {
              s.hp -= 280;
              s.hitFlash = 1;
            }
          }
          this.spawnExplosion(o.x, y + 1.2, o.z, 0xf97316, 44);
          this.spawnShockwave(o.x, o.z, o.radius * 1.25, 0xf97316, 0.85);
          this.callbacks.onExplosion?.(1.15);
          this.callbacks.onCameraShake?.(1.2);
        } else if (o.kind === 'empBarrage') {
          for (const u of this.units) {
            if (u.faction === o.faction) continue;
            if (Math.hypot(u.x - o.x, u.z - o.z) <= o.radius) {
              u.stunTimer = 5.5;
              u.hp -= 24;
              u.hitFlash = 1;
            }
          }
          for (const s of this.structures) {
            if (s.faction === o.faction) continue;
            if (Math.hypot(s.x - o.x, s.z - o.z) <= o.radius + 2) {
              s.stunTimer = 7.0;
              s.hitFlash = 1;
            }
          }
          this.spawnExplosion(o.x, y + 1.2, o.z, 0x38bdf8, 28);
          this.spawnShockwave(o.x, o.z, o.radius * 1.15, 0x38bdf8, 0.75);
          this.callbacks.onEmp?.();
          this.callbacks.onCameraShake?.(0.65);
        } else if (o.kind === 'dropPod') {
          for (let k = 0; k < 8; k++) {
            const ang = (k / 8) * Math.PI * 2;
            const kind: UnitKind = k < 2 ? 'mech' : k < 5 ? 'skirmisher' : 'trooper';
            this.spawnUnit('vanguard', kind, o.x + Math.cos(ang) * 3.8, o.z + Math.sin(ang) * 3.8, 'raid');
          }
          this.spawnExplosion(o.x, y + 0.8, o.z, 0x2dd4bf, 22);
          this.spawnShockwave(o.x, o.z, 8.5, 0x2dd4bf, 0.6);
          this.callbacks.onDropPod?.();
          this.callbacks.onCameraShake?.(0.55);
        }
      }
      if (o.timer >= o.duration + 0.45) {
        this.orbitals.splice(i, 1);
      }
    }
  }

  private spawnExplosion(x: number, y: number, z: number, color: number, count: number): void {
    for (let i = 0; i < count; i++) {
      if (this.particles.length > 650) break;
      const ang = Math.random() * Math.PI * 2;
      const spd = 2.5 + Math.random() * 11;
      const maxLife = 0.35 + Math.random() * 0.55;
      this.particles.push({
        x,
        y,
        z,
        vx: Math.cos(ang) * spd,
        vy: 3 + Math.random() * 11,
        vz: Math.sin(ang) * spd,
        life: 0,
        maxLife,
        size: 0.28 + Math.random() * 0.55,
        color,
      });
    }
  }

  private spawnShockwave(x: number, z: number, maxRadius: number, color: number, maxLife: number): void {
    this.shockwaves.push({
      x,
      y: getTerrainHeight(x, z) + 0.45,
      z,
      radius: 0.5,
      maxRadius,
      life: 0,
      maxLife,
      color,
    });
  }

  private updateParticlesAndShockwaves(dt: number): void {
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.life += dt;
      if (p.life >= p.maxLife) {
        this.particles.splice(i, 1);
        continue;
      }
      p.vy -= 22 * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      const floor = getTerrainHeight(p.x, p.z) + 0.15;
      if (p.y < floor) {
        p.y = floor;
        p.vy *= -0.35;
        p.vx *= 0.7;
        p.vz *= 0.7;
      }
    }

    for (let i = this.shockwaves.length - 1; i >= 0; i--) {
      const sw = this.shockwaves[i];
      sw.life += dt;
      if (sw.life >= sw.maxLife) {
        this.shockwaves.splice(i, 1);
        continue;
      }
      const t = sw.life / sw.maxLife;
      sw.radius = sw.maxRadius * (1 - (1 - t) * (1 - t));
    }
  }

  private rebuildHeatmap(): void {
    this.heatmap.fill(0);
    // Negative = Dominion dominance, Positive = Vanguard dominance, Magnitude = combat intensity
    for (const u of this.units) {
      const gx = Math.floor(((u.x + HALF_MAP) / MAP_SIZE) * HEATMAP_RES);
      const gz = Math.floor(((u.z + HALF_MAP) / MAP_SIZE) * HEATMAP_RES);
      const val = (u.faction === 'vanguard' ? 1 : -1) * (u.kind === 'mech' ? 2.2 : 1.0);
      for (let ox = -1; ox <= 1; ox++) {
        for (let oz = -1; oz <= 1; oz++) {
          const nx = gx + ox;
          const nz = gz + oz;
          if (nx < 0 || nx >= HEATMAP_RES || nz < 0 || nz >= HEATMAP_RES) continue;
          const falloff = ox === 0 && oz === 0 ? 1 : 0.4;
          this.heatmap[nz * HEATMAP_RES + nx] += val * falloff;
        }
      }
    }
  }

  public getTelemetry(fps: number): SimTelemetry {
    let vanguardUnits = 0;
    let dominionUnits = 0;
    for (const u of this.units) {
      if (u.faction === 'vanguard') vanguardUnits++;
      else dominionUnits++;
    }

    let vanguardStructures = 0;
    let dominionStructures = 0;
    let vanguardHqHp = 0;
    let vanguardHqMaxHp = STRUCTURE_HP.hq;
    let dominionHqHp = 0;
    let dominionHqMaxHp = STRUCTURE_HP.hq;

    for (const s of this.structures) {
      if (s.faction === 'vanguard') {
        vanguardStructures++;
        if (s.kind === 'hq') {
          vanguardHqHp = Math.max(0, Math.round(s.hp));
          vanguardHqMaxHp = s.maxHp;
        }
      } else {
        dominionStructures++;
        if (s.kind === 'hq') {
          dominionHqHp = Math.max(0, Math.round(s.hp));
          dominionHqMaxHp = s.maxHp;
        }
      }
    }

    let vanguardSectors = 0;
    let dominionSectors = 0;
    for (const sec of this.sectors) {
      if (sec.owner === 'vanguard') vanguardSectors++;
      else if (sec.owner === 'dominion') dominionSectors++;
    }

    return {
      elapsed: this.elapsed,
      paused: this.paused,
      speed: this.speed,
      winner: this.winner,
      vanguardUnits,
      dominionUnits,
      vanguardStructures,
      dominionStructures,
      vanguardHqHp,
      vanguardHqMaxHp,
      dominionHqHp,
      dominionHqMaxHp,
      vanguardSectors,
      dominionSectors,
      vanguardResources: Math.round(this.vanguardResources),
      dominionAI: this.dominionAI.getTelemetry(this.units),
      abilities: {
        rally: { ...this.abilities.rally },
        dropPod: { ...this.abilities.dropPod },
        orbitalStrike: { ...this.abilities.orbitalStrike },
        empBarrage: { ...this.abilities.empBarrage },
      },
      totalCasualties: this.totalCasualties,
      fps,
    };
  }
}
