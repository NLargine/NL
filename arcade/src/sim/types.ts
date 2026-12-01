export type Faction = 'vanguard' | 'dominion';

export type UnitKind = 'trooper' | 'skirmisher' | 'mech';

export type SquadRole = 'attack' | 'defense' | 'reserve' | 'raid';

export type StructureKind = 'hq' | 'extractor' | 'barracks' | 'turret';

export type AIPosture =
  | 'EXPANDING'
  | 'FORTIFYING'
  | 'COUNTER-ATTACK'
  | 'ALL-OUT ASSAULT'
  | 'RECOVERY';

export type CommandMode = 'rally' | 'dropPod' | 'orbitalStrike' | 'empBarrage';

export interface Vec2 {
  x: number;
  z: number;
}

export interface Sector {
  id: string;
  name: string;
  x: number;
  z: number;
  radius: number;
  owner: Faction | null;
  captureProgress: number; // -1 (dominion) to +1 (vanguard)
  vanguardPower: number;
  dominionPower: number;
  threatToDominion: number;
  opportunityForDominion: number;
  hasExtractor: boolean;
  hasTurret: boolean;
}

export interface Unit {
  id: number;
  faction: Faction;
  kind: UnitKind;
  role: SquadRole;
  x: number;
  y: number;
  z: number;
  vx: number;
  vz: number;
  facing: number;
  hp: number;
  maxHp: number;
  speed: number;
  range: number;
  damage: number;
  fireRate: number;
  cooldown: number;
  stunTimer: number;
  targetX: number;
  targetZ: number;
  targetUnitId: number | null;
  targetStructureId: number | null;
  hitFlash: number;
  scale: number;
}

export interface Structure {
  id: number;
  faction: Faction;
  kind: StructureKind;
  sectorId: string | null;
  x: number;
  y: number;
  z: number;
  hp: number;
  maxHp: number;
  buildProgress: number; // 0..1
  cooldown: number;
  stunTimer: number;
  turretYaw: number;
  hitFlash: number;
}

export interface Projectile {
  id: number;
  faction: Faction;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  damage: number;
  splash: number;
  life: number;
  maxLife: number;
  heavy: boolean;
}

export interface OrbitalEvent {
  id: number;
  kind: 'orbitalStrike' | 'empBarrage' | 'dropPod';
  faction: Faction;
  x: number;
  z: number;
  radius: number;
  timer: number;
  duration: number;
  detonated: boolean;
}

export interface Particle {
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

export interface Shockwave {
  x: number;
  y: number;
  z: number;
  radius: number;
  maxRadius: number;
  life: number;
  maxLife: number;
  color: number;
}

export interface IntentVector {
  fromX: number;
  fromZ: number;
  toX: number;
  toZ: number;
  role: SquadRole;
  strength: number;
}

export interface AIDecisionLog {
  time: number;
  posture: AIPosture;
  message: string;
  severity: 'info' | 'warn' | 'alert';
}

export interface WarAITelemetry {
  posture: AIPosture;
  economyRatio: number; // 0..1
  militaryRatio: number; // 0..1
  threatIndex: number; // 0..100
  resources: number;
  incomePerSec: number;
  attackCount: number;
  defenseCount: number;
  reserveCount: number;
  intentVectors: IntentVector[];
  logs: AIDecisionLog[];
  lastAction: string;
}

export interface AbilityState {
  cooldown: number;
  maxCooldown: number;
}

export interface SimTelemetry {
  elapsed: number;
  paused: boolean;
  speed: number;
  winner: Faction | null;
  vanguardUnits: number;
  dominionUnits: number;
  vanguardStructures: number;
  dominionStructures: number;
  vanguardHqHp: number;
  vanguardHqMaxHp: number;
  dominionHqHp: number;
  dominionHqMaxHp: number;
  vanguardSectors: number;
  dominionSectors: number;
  vanguardResources: number;
  dominionAI: WarAITelemetry;
  abilities: Record<CommandMode, AbilityState>;
  totalCasualties: number;
  fps: number;
}
