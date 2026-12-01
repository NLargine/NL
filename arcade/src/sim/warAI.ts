import type {
  AIDecisionLog,
  AIPosture,
  IntentVector,
  Sector,
  Structure,
  StructureKind,
  Unit,
  UnitKind,
  WarAITelemetry,
} from './types.ts';

export interface WarAIActions {
  spawnStructure: (kind: StructureKind, x: number, z: number, sectorId: string | null) => boolean;
  spawnUnit: (kind: UnitKind, x: number, z: number, role: 'attack' | 'defense' | 'reserve') => boolean;
}

const COSTS: Record<StructureKind | UnitKind, number> = {
  hq: 9999,
  extractor: 70,
  turret: 55,
  barracks: 110,
  trooper: 16,
  skirmisher: 22,
  mech: 44,
};

export class DominionWarAI {
  public resources = 160;
  public incomePerSec = 18;
  public posture: AIPosture = 'EXPANDING';
  public economyRatio = 0.45;
  public militaryRatio = 0.55;
  public threatIndex = 18;
  public intentVectors: IntentVector[] = [];
  public logs: AIDecisionLog[] = [];
  public lastAction = 'Initializing theater war plan';

  private planTimer = 0;
  private buildTimer = 0;
  private spawnTimer = 0;
  private lastPosture: AIPosture = 'EXPANDING';
  private recentStrikeHeat = 0;

  public reset(): void {
    this.resources = 160;
    this.incomePerSec = 18;
    this.posture = 'EXPANDING';
    this.lastPosture = 'EXPANDING';
    this.economyRatio = 0.45;
    this.militaryRatio = 0.55;
    this.threatIndex = 18;
    this.intentVectors = [];
    this.logs = [];
    this.lastAction = 'Theater war plan online';
    this.planTimer = 0;
    this.buildTimer = 0;
    this.spawnTimer = 0;
    this.recentStrikeHeat = 0;
    this.pushLog(0, 'EXPANDING', 'War-AI online: securing perimeter extractors', 'info');
  }

  public notifyPlayerStrike(elapsed: number, x: number, z: number, kind: string): void {
    this.recentStrikeHeat = Math.min(100, this.recentStrikeHeat + 38);
    const sectorTag = `(${Math.round(x)}, ${Math.round(z)})`;
    this.pushLog(
      elapsed,
      this.posture,
      `Detected ${kind} at ${sectorTag} — recalculating reserve routing`,
      'alert'
    );
    this.planTimer = 99; // force immediate replan
  }

  public notifyStructureLost(elapsed: number, kind: StructureKind): void {
    this.recentStrikeHeat = Math.min(100, this.recentStrikeHeat + 24);
    this.pushLog(
      elapsed,
      this.posture,
      `Lost ${kind.toUpperCase()} — queueing rebuild & shifting defense`,
      'warn'
    );
    this.planTimer = 99;
  }

  private pushLog(
    time: number,
    posture: AIPosture,
    message: string,
    severity: 'info' | 'warn' | 'alert'
  ): void {
    this.lastAction = message;
    this.logs.unshift({ time, posture, message, severity });
    if (this.logs.length > 14) {
      this.logs.length = 14;
    }
  }

  public update(
    dt: number,
    elapsed: number,
    units: Unit[],
    structures: Structure[],
    sectors: Sector[],
    actions: WarAIActions
  ): void {
    const domStructures = structures.filter((s) => s.faction === 'dominion');
    const domHq = domStructures.find((s) => s.kind === 'hq');
    const vanHq = structures.find((s) => s.faction === 'vanguard' && s.kind === 'hq');
    if (!domHq || !vanHq) return;

    const extractors = domStructures.filter((s) => s.kind === 'extractor' && s.buildProgress >= 1);
    const ownedSectors = sectors.filter((s) => s.owner === 'dominion');

    this.incomePerSec = 14 + extractors.length * 6.5 + ownedSectors.length * 2.5;
    this.resources = Math.min(900, this.resources + this.incomePerSec * dt);
    this.recentStrikeHeat = Math.max(0, this.recentStrikeHeat - dt * 4.5);

    this.planTimer += dt;
    this.buildTimer += dt;
    this.spawnTimer += dt;

    if (this.planTimer >= 1.15) {
      this.planTimer = 0;
      this.replan(elapsed, units, domStructures, domHq, vanHq, sectors);
    }

    if (this.buildTimer >= 2.2) {
      this.buildTimer = 0;
      this.handleConstruction(elapsed, domStructures, domHq, sectors, actions);
    }

    if (this.spawnTimer >= 1.1) {
      this.spawnTimer = 0;
      this.handleProduction(units, domStructures, domHq, actions);
    }
  }

  private replan(
    elapsed: number,
    units: Unit[],
    domStructures: Structure[],
    domHq: Structure,
    vanHq: Structure,
    sectors: Sector[]
  ): void {
    const domUnits = units.filter((u) => u.faction === 'dominion');
    const vanUnits = units.filter((u) => u.faction === 'vanguard');

    // Measure threat near Dominion HQ and owned sectors
    let hqThreat = 0;
    for (const u of vanUnits) {
      const d = Math.hypot(u.x - domHq.x, u.z - domHq.z);
      if (d < 34) {
        hqThreat += (34 - d) * (u.kind === 'mech' ? 2.4 : 1.0);
      }
    }

    let maxSectorThreat = 0;
    let mostThreatenedSector: Sector | null = null;
    let bestOpportunitySector: Sector | null = null;
    let bestOppScore = -Infinity;

    for (const s of sectors) {
      const distToDom = Math.hypot(s.x - domHq.x, s.z - domHq.z);
      s.threatToDominion = s.vanguardPower * (s.owner === 'dominion' ? 1.5 : 0.7);
      s.opportunityForDominion =
        (s.owner === 'dominion' ? 0.25 : 1.35) * 40 -
        s.vanguardPower * 1.1 -
        distToDom * 0.28 +
        (s.id === 'CORE-0' ? 16 : 0);

      if (s.owner === 'dominion' && s.threatToDominion > maxSectorThreat) {
        maxSectorThreat = s.threatToDominion;
        mostThreatenedSector = s;
      }
      if (s.owner !== 'dominion' && s.opportunityForDominion > bestOppScore) {
        bestOppScore = s.opportunityForDominion;
        bestOpportunitySector = s;
      }
    }

    const forceRatio = (domUnits.length + 1) / (vanUnits.length + 1);
    const hqHpFrac = domHq.hp / domHq.maxHp;

    this.threatIndex = Math.round(
      Math.min(100, hqThreat * 0.9 + maxSectorThreat * 2.2 + this.recentStrikeHeat * 0.65 + (1 - hqHpFrac) * 45)
    );

    // Choose Posture
    if (hqThreat > 22 || hqHpFrac < 0.65) {
      this.posture = 'FORTIFYING';
    } else if (this.recentStrikeHeat > 32 || (mostThreatenedSector && maxSectorThreat > 8)) {
      this.posture = 'COUNTER-ATTACK';
    } else if (domUnits.length >= 26 && forceRatio >= 1.15) {
      this.posture = 'ALL-OUT ASSAULT';
    } else if (domUnits.length < 12) {
      this.posture = 'RECOVERY';
    } else {
      this.posture = 'EXPANDING';
    }

    if (this.posture !== this.lastPosture) {
      const msgMap: Record<AIPosture, string> = {
        EXPANDING: `Shifting to EXPANDING — contesting ${bestOpportunitySector?.id ?? 'midline'}`,
        FORTIFYING: 'HQ under pressure — recalling defense & queueing perimeter turrets',
        'COUNTER-ATTACK': `Counter-attacking threat at ${mostThreatenedSector?.id ?? 'flank'}`,
        'ALL-OUT ASSAULT': `Force advantage (${domUnits.length} vs ${vanUnits.length}) — launching HQ assault`,
        RECOVERY: 'Force depleted — prioritizing economy & reserve rebuild',
      };
      this.pushLog(
        elapsed,
        this.posture,
        msgMap[this.posture],
        this.posture === 'FORTIFYING' || this.posture === 'COUNTER-ATTACK' ? 'warn' : 'info'
      );
      this.lastPosture = this.posture;
    }

    // Dynamic Economy vs. Military ratio
    switch (this.posture) {
      case 'RECOVERY':
        this.economyRatio = 0.62;
        break;
      case 'EXPANDING':
        this.economyRatio = 0.44;
        break;
      case 'FORTIFYING':
        this.economyRatio = 0.32;
        break;
      case 'COUNTER-ATTACK':
        this.economyRatio = 0.28;
        break;
      case 'ALL-OUT ASSAULT':
        this.economyRatio = 0.18;
        break;
    }
    this.militaryRatio = 1 - this.economyRatio;

    // Split forces into Attack / Defense / Reserve based on posture
    let attackShare = 0.45;
    let defenseShare = 0.3;
    if (this.posture === 'FORTIFYING') {
      attackShare = 0.2;
      defenseShare = 0.6;
    } else if (this.posture === 'COUNTER-ATTACK') {
      attackShare = 0.55;
      defenseShare = 0.3;
    } else if (this.posture === 'ALL-OUT ASSAULT') {
      attackShare = 0.74;
      defenseShare = 0.16;
    } else if (this.posture === 'RECOVERY') {
      attackShare = 0.25;
      defenseShare = 0.4;
    }

    const total = domUnits.length;
    const attackQuota = Math.round(total * attackShare);
    const defenseQuota = Math.round(total * defenseShare);

    // Determine tactical destinations for each role
    const attackTarget =
      this.posture === 'ALL-OUT ASSAULT'
        ? { x: vanHq.x, z: vanHq.z }
        : this.posture === 'COUNTER-ATTACK' && mostThreatenedSector
          ? { x: mostThreatenedSector.x, z: mostThreatenedSector.z }
          : bestOpportunitySector
            ? { x: bestOpportunitySector.x, z: bestOpportunitySector.z }
            : { x: 0, z: 0 };

    const defenseTarget =
      hqThreat > 16
        ? { x: domHq.x - 10, z: domHq.z + 10 }
        : mostThreatenedSector
          ? { x: mostThreatenedSector.x, z: mostThreatenedSector.z }
          : { x: domHq.x - 14, z: domHq.z + 14 };

    const reserveTarget = {
      x: domHq.x - 18,
      z: domHq.z + 12,
    };

    // Assign roles cleanly
    domUnits.forEach((u, idx) => {
      if (idx < attackQuota) {
        u.role = 'attack';
        u.targetX = attackTarget.x + Math.cos(idx * 1.7) * 5;
        u.targetZ = attackTarget.z + Math.sin(idx * 1.7) * 5;
      } else if (idx < attackQuota + defenseQuota) {
        u.role = 'defense';
        u.targetX = defenseTarget.x + Math.cos(idx * 2.1) * 4.5;
        u.targetZ = defenseTarget.z + Math.sin(idx * 2.1) * 4.5;
      } else {
        u.role = 'reserve';
        u.targetX = reserveTarget.x + Math.cos(idx * 1.3) * 6;
        u.targetZ = reserveTarget.z + Math.sin(idx * 1.3) * 6;
      }
    });

    // Build intent vectors for 3D visualization
    this.intentVectors = [];
    const rallyOrigin = domStructures.find((s) => s.kind === 'barracks') ?? domHq;
    if (attackQuota > 0) {
      this.intentVectors.push({
        fromX: rallyOrigin.x,
        fromZ: rallyOrigin.z,
        toX: attackTarget.x,
        toZ: attackTarget.z,
        role: 'attack',
        strength: attackQuota,
      });
    }
    if (defenseQuota > 0) {
      this.intentVectors.push({
        fromX: domHq.x,
        fromZ: domHq.z,
        toX: defenseTarget.x,
        toZ: defenseTarget.z,
        role: 'defense',
        strength: defenseQuota,
      });
    }
    const reserveCount = Math.max(0, total - attackQuota - defenseQuota);
    if (reserveCount > 0) {
      this.intentVectors.push({
        fromX: domHq.x,
        fromZ: domHq.z,
        toX: reserveTarget.x,
        toZ: reserveTarget.z,
        role: 'reserve',
        strength: reserveCount,
      });
    }
  }

  private handleConstruction(
    elapsed: number,
    domStructures: Structure[],
    domHq: Structure,
    sectors: Sector[],
    actions: WarAIActions
  ): void {
    const barracksCount = domStructures.filter((s) => s.kind === 'barracks').length;
    const turretCount = domStructures.filter((s) => s.kind === 'turret').length;

    // 1. Ensure at least 1 barracks, up to 2 when rich
    if ((barracksCount < 1 && this.resources >= COSTS.barracks) || (barracksCount < 2 && this.resources >= 220)) {
      const offsetAngle = barracksCount === 0 ? 2.5 : 3.4;
      const bx = domHq.x + Math.cos(offsetAngle) * 11;
      const bz = domHq.z + Math.sin(offsetAngle) * 11;
      if (actions.spawnStructure('barracks', bx, bz, null)) {
        this.resources -= COSTS.barracks;
        this.pushLog(elapsed, this.posture, 'Constructing forward BARRACKS to scale production', 'info');
        return;
      }
    }

    // 2. Build extractors on owned sectors that don't have one
    if (this.resources >= COSTS.extractor) {
      const openSector = sectors.find((s) => s.owner === 'dominion' && !s.hasExtractor);
      if (openSector) {
        if (actions.spawnStructure('extractor', openSector.x + 3.2, openSector.z - 2.4, openSector.id)) {
          this.resources -= COSTS.extractor;
          this.pushLog(elapsed, this.posture, `Deploying EXTRACTOR at ${openSector.id}`, 'info');
          return;
        }
      }
    }

    // 3. Build turrets on threatened owned sectors or HQ perimeter
    if (this.resources >= COSTS.turret && turretCount < 5) {
      const needySector = sectors.find(
        (s) => s.owner === 'dominion' && !s.hasTurret && (this.posture === 'FORTIFYING' || s.threatToDominion > 2)
      );
      if (needySector) {
        if (actions.spawnStructure('turret', needySector.x - 4.2, needySector.z + 3.5, needySector.id)) {
          this.resources -= COSTS.turret;
          this.pushLog(elapsed, this.posture, `Fortifying ${needySector.id} with defense TURRET`, 'warn');
          return;
        }
      } else if (this.posture === 'FORTIFYING' && turretCount < 3) {
        const ang = 2.1 + turretCount * 0.65;
        if (actions.spawnStructure('turret', domHq.x + Math.cos(ang) * 13, domHq.z + Math.sin(ang) * 13, null)) {
          this.resources -= COSTS.turret;
          this.pushLog(elapsed, this.posture, 'Placing perimeter TURRET near Dominion HQ', 'warn');
        }
      }
    }
  }

  private handleProduction(
    units: Unit[],
    domStructures: Structure[],
    domHq: Structure,
    actions: WarAIActions
  ): void {
    const domUnits = units.filter((u) => u.faction === 'dominion');
    if (domUnits.length >= 95) return;

    const spawners = domStructures.filter(
      (s) => (s.kind === 'barracks' || s.kind === 'hq') && s.buildProgress >= 1 && s.stunTimer <= 0
    );
    if (spawners.length === 0) return;

    const spawner = spawners[Math.floor(Math.random() * spawners.length)] ?? domHq;

    // Decide unit mix based on posture and resources
    let kind: UnitKind = 'trooper';
    const roll = Math.random();
    if (this.resources >= COSTS.mech + 30 && roll < (this.posture === 'ALL-OUT ASSAULT' ? 0.42 : 0.25)) {
      kind = 'mech';
    } else if (this.resources >= COSTS.skirmisher + 15 && roll < 0.65) {
      kind = 'skirmisher';
    }

    if (this.resources >= COSTS[kind]) {
      const ang = Math.random() * Math.PI * 2;
      const sx = spawner.x + Math.cos(ang) * 5.2;
      const sz = spawner.z + Math.sin(ang) * 5.2;
      const role = this.posture === 'FORTIFYING' ? 'defense' : 'attack';
      if (actions.spawnUnit(kind, sx, sz, role)) {
        this.resources -= COSTS[kind];
      }
    }
  }

  public getTelemetry(units: Unit[]): WarAITelemetry {
    let attackCount = 0;
    let defenseCount = 0;
    let reserveCount = 0;
    for (const u of units) {
      if (u.faction !== 'dominion') continue;
      if (u.role === 'attack') attackCount++;
      else if (u.role === 'defense') defenseCount++;
      else reserveCount++;
    }
    return {
      posture: this.posture,
      economyRatio: this.economyRatio,
      militaryRatio: this.militaryRatio,
      threatIndex: this.threatIndex,
      resources: Math.round(this.resources),
      incomePerSec: Number(this.incomePerSec.toFixed(1)),
      attackCount,
      defenseCount,
      reserveCount,
      intentVectors: this.intentVectors,
      logs: this.logs,
      lastAction: this.lastAction,
    };
  }
}
