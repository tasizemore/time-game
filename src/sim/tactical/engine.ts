import { DEFAULT_RNG_SEED, SeededRng, normalizeSeed } from '../rng';
import { DEFAULT_TACTICAL_UNITS, type TacticalUnitCatalog } from './units';
import type {
  ActiveProjectile,
  BattleOutcome,
  BattleRecord,
  DeployedUnitSpec,
  EntryEdge,
  HardpointState,
  InjectedUnitSpec,
  PlayerOrder,
  TacticalObstacle,
  TacticalState,
  TacticalUnit,
  TeamId,
  Vec2,
  WeaponClass,
} from './types';

export const TACTICAL_TICK_RATE = 60;
export const TACTICAL_FIXED_DT = 1 / TACTICAL_TICK_RATE;
export const LASER_DURATION_TICKS = 6;
export const SHOOTER_REVEAL_TICKS = 45;
const EDGE_INJECTION_MARGIN = 34;
const ARRIVAL_EPSILON = 6;
const FORMATION_SPACING = 44;
const SEPARATION_STRENGTH = 140;

function clamp(value: number, min: number, max: number): number {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function distSq(ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  return dx * dx + dy * dy;
}

export function segmentIntersectsCircle(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  r: number,
): boolean {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 0.000001) {
    return distSq(ax, ay, cx, cy) <= r * r;
  }
  const t = clamp(((cx - ax) * dx + (cy - ay) * dy) / lenSq, 0, 1);
  const px = ax + t * dx;
  const py = ay + t * dy;
  return distSq(px, py, cx, cy) <= r * r;
}

export function getEffectiveUnitSpeed(unit: TacticalUnit): number {
  const engineHardpoints = unit.hardpoints.filter((h) => h.role === 'engines');
  if (engineHardpoints.length > 0 && engineHardpoints.every((h) => !h.alive)) {
    return unit.speed * 0.4;
  }
  return unit.speed;
}

function getEffectiveMaxRange(unit: TacticalUnit): number {
  const aliveWeapons = unit.hardpoints.filter(
    (h) => h.role === 'weapons' && h.alive,
  );
  if (aliveWeapons.length === 0) {
    return unit.range;
  }
  let maxRange = 0;
  for (const hp of aliveWeapons) {
    const r = hp.range ?? unit.range;
    if (r > maxRange) {
      maxRange = r;
    }
  }
  return maxRange > 0 ? maxRange : unit.range;
}

function getHardpointWorldPos(unit: TacticalUnit, hp: HardpointState): Vec2 {
  const cos = Math.cos(unit.facing);
  const sin = Math.sin(unit.facing);
  return {
    x: unit.x + hp.offsetX * cos - hp.offsetY * sin,
    y: unit.y + hp.offsetX * sin + hp.offsetY * cos,
  };
}

function computeTeamVisibility(
  state: TacticalState,
  viewerTeam: TeamId,
): string[] {
  const viewers = state.units.filter((u) => u.alive && u.team === viewerTeam);
  const targets = state.units.filter((u) => u.alive && u.team !== viewerTeam);
  const visibleIds: string[] = [];

  for (const target of targets) {
    if ((state.revealedShooterTicks[target.id] ?? 0) > 0) {
      visibleIds.push(target.id);
      continue;
    }

    let seen = false;
    for (const viewer of viewers) {
      if (
        distSq(viewer.x, viewer.y, target.x, target.y) >
        viewer.sightRange * viewer.sightRange
      ) {
        continue;
      }
      let occluded = false;
      for (const obs of state.obstacles) {
        if (
          segmentIntersectsCircle(
            viewer.x,
            viewer.y,
            target.x,
            target.y,
            obs.x,
            obs.y,
            obs.radius,
          )
        ) {
          occluded = true;
          break;
        }
      }
      if (!occluded) {
        seen = true;
        break;
      }
    }

    if (seen) {
      visibleIds.push(target.id);
    }
  }

  return visibleIds;
}

export function recomputeTeamVisibility(state: TacticalState): void {
  state.visibleToPlayerIds = computeTeamVisibility(state, 'player');
  state.visibleToEnemyIds = computeTeamVisibility(state, 'enemy');
}

function createUnit(
  spec: {
    id: string;
    archetype: DeployedUnitSpec['archetype'];
    x: number;
    y: number;
    facing: number;
    unmoored?: boolean;
    chronalDriftStacks?: number;
    initialHpRatio?: number;
    lineageRootId?: string;
    isTwin?: boolean;
  },
  team: TeamId,
  origin: TacticalUnit['origin'],
  catalog: TacticalUnitCatalog,
  mapWidth: number,
  mapHeight: number,
): TacticalUnit {
  const def = catalog[spec.archetype];
  if (!def) {
    throw new Error(`Unknown tactical unit archetype: ${spec.archetype}`);
  }

  const x = clamp(spec.x, def.radius, mapWidth - def.radius);
  const y = clamp(spec.y, def.radius, mapHeight - def.radius);
  const unmoored = Boolean(spec.unmoored);
  const chronalDriftStacks = Math.max(0, Math.floor(spec.chronalDriftStacks ?? 0));

  const unmooredMult = unmoored ? 0.65 : 1;
  const driftMult =
    chronalDriftStacks > 0
      ? Math.max(0.2, 1 - Math.min(4, chronalDriftStacks) * 0.1)
      : 1;
  const statMult = unmooredMult * driftMult;
  const scaleStat = (value: number): number =>
    statMult === 1 ? value : Math.max(1, Math.round(value * statMult));

  const maxHp = scaleStat(def.maxHp);
  const damage = scaleStat(def.damage);
  const hp =
    spec.initialHpRatio !== undefined && spec.initialHpRatio < 1
      ? Math.max(1, Math.round(maxHp * Math.max(0.01, spec.initialHpRatio)))
      : maxHp;

  const hardpoints: HardpointState[] = (def.hardpoints ?? []).map((hpSpec) => {
    const hpMax = scaleStat(hpSpec.maxHp);
    return {
      id: hpSpec.id,
      role: hpSpec.role,
      label: hpSpec.label,
      hp: hpMax,
      maxHp: hpMax,
      alive: true,
      offsetX: hpSpec.offsetX,
      offsetY: hpSpec.offsetY,
      ...(hpSpec.weaponClass !== undefined ? { weaponClass: hpSpec.weaponClass } : {}),
      ...(hpSpec.damage !== undefined ? { damage: scaleStat(hpSpec.damage) } : {}),
      ...(hpSpec.range !== undefined ? { range: hpSpec.range } : {}),
      ...(hpSpec.fireCooldownTicks !== undefined
        ? { fireCooldownTicks: hpSpec.fireCooldownTicks }
        : {}),
      cooldownTicks: 0,
      ...(hpSpec.projectileSpeed !== undefined
        ? { projectileSpeed: hpSpec.projectileSpeed }
        : {}),
    };
  });

  return {
    id: spec.id,
    archetype: def.id,
    team,
    origin,
    x,
    y,
    facing: spec.facing,
    hp,
    maxHp,
    radius: def.radius,
    speed: def.speed,
    range: def.range,
    damage,
    fireCooldownTicks: def.fireCooldownTicks,
    cooldownTicks: 0,
    shape: def.shape,
    isStatic: def.isStatic,
    weaponClass: def.weaponClass,
    sightRange: def.sightRange,
    ...(def.projectileSpeed !== undefined
      ? { projectileSpeed: def.projectileSpeed }
      : {}),
    hardpoints,
    unmoored,
    chronalDriftStacks,
    ...(spec.lineageRootId !== undefined
      ? { lineageRootId: spec.lineageRootId }
      : {}),
    isTwin: Boolean(spec.isTwin),
    alive: true,
    order: { type: 'idle' },
  };
}

function computeInjectedSpawn(
  spec: InjectedUnitSpec,
  index: number,
  total: number,
  mapWidth: number,
  mapHeight: number,
): { x: number; y: number; facing: number } {
  const edge: EntryEdge = spec.entryEdge ?? 'left';
  const fraction = (index + 1) / (total + 1);

  switch (edge) {
    case 'left':
      return {
        x: EDGE_INJECTION_MARGIN,
        y: spec.y ?? mapHeight * fraction,
        facing: 0,
      };
    case 'right':
      return {
        x: mapWidth - EDGE_INJECTION_MARGIN,
        y: spec.y ?? mapHeight * fraction,
        facing: Math.PI,
      };
    case 'top':
      return {
        x: spec.y ?? mapWidth * fraction,
        y: EDGE_INJECTION_MARGIN,
        facing: Math.PI / 2,
      };
    case 'bottom':
      return {
        x: spec.y ?? mapWidth * fraction,
        y: mapHeight - EDGE_INJECTION_MARGIN,
        facing: -Math.PI / 2,
      };
  }
}

function generateDefaultObstacles(
  mapWidth: number,
  mapHeight: number,
  rng: SeededRng,
): TacticalObstacle[] {
  const xMin = Math.min(360, Math.round(mapWidth * 0.375));
  const xMax = Math.max(xMin, Math.min(600, Math.round(mapWidth * 0.625)));

  const rUpper = rng.nextInt(48, 62);
  const xUpper = rng.nextInt(xMin, xMax);
  const upperMinY = Math.max(rUpper + 24, Math.round(mapHeight * 0.17));
  const upperMaxY = Math.max(upperMinY, Math.round(mapHeight * 0.32));
  const yUpper = rng.nextInt(upperMinY, upperMaxY);
  const kindUpper: TacticalObstacle['kind'] =
    rng.nextFloat() < 0.5 ? 'asteroid' : 'nebula';

  const rLower = rng.nextInt(48, 62);
  const xLower = rng.nextInt(xMin, xMax);
  const lowerMaxY = Math.min(mapHeight - rLower - 24, Math.round(mapHeight * 0.83));
  const lowerMinY = Math.min(lowerMaxY, Math.round(mapHeight * 0.68));
  const yLower = rng.nextInt(lowerMinY, lowerMaxY);
  const kindLower: TacticalObstacle['kind'] =
    rng.nextFloat() < 0.5 ? 'asteroid' : 'nebula';

  return [
    {
      id: 'obs_upper_1',
      x: xUpper,
      y: yUpper,
      radius: rUpper,
      kind: kindUpper,
    },
    {
      id: 'obs_lower_2',
      x: xLower,
      y: yLower,
      radius: rLower,
      kind: kindLower,
    },
  ];
}

function evaluateOutcome(state: TacticalState): BattleOutcome | null {
  const survivingPlayerUnitIds: string[] = [];
  const survivingEnemyUnitIds: string[] = [];
  const survivingUnitHpRatios: Record<string, number> = {};
  let survivingPlayerTurrets = 0;
  let survivingEnemyTurrets = 0;

  for (const unit of state.units) {
    if (!unit.alive) continue;
    survivingUnitHpRatios[unit.id] = Number((unit.hp / unit.maxHp).toFixed(3));
    if (unit.team === 'player') {
      survivingPlayerUnitIds.push(unit.id);
      if (unit.isStatic) survivingPlayerTurrets += 1;
    } else {
      survivingEnemyUnitIds.push(unit.id);
      if (unit.isStatic) survivingEnemyTurrets += 1;
    }
  }

  if (survivingPlayerUnitIds.length > 0 && survivingEnemyUnitIds.length > 0) {
    return null;
  }

  // Ties (simultaneous mutual wipe) hold for the fortified defenderTeam.
  let winner: TeamId;
  if (survivingEnemyUnitIds.length === 0 && survivingPlayerUnitIds.length > 0) {
    winner = 'player';
  } else if (
    survivingPlayerUnitIds.length === 0 &&
    survivingEnemyUnitIds.length > 0
  ) {
    winner = 'enemy';
  } else {
    winner = state.defenderTeam;
  }

  const survivingUnitIds =
    winner === 'player' ? survivingPlayerUnitIds : survivingEnemyUnitIds;

  return {
    winner,
    survivingUnitIds,
    survivingPlayerUnitIds,
    survivingEnemyUnitIds,
    survivingUnitHpRatios,
    survivingPlayerTurrets,
    survivingEnemyTurrets,
    durationTicks: state.tick,
  };
}

/**
 * Initializes a fresh deterministic tactical battle from a BattleRecord.
 * Spawns locked originalDeployment units for both sides, plus any optional
 * future player injectedUnits at the map edge at t = 0.
 */
export function initTacticalBattle(
  record: BattleRecord,
  catalog: TacticalUnitCatalog = DEFAULT_TACTICAL_UNITS,
): TacticalState {
  const units: TacticalUnit[] = [];
  const seenIds = new Set<string>();

  const pushUnique = (unit: TacticalUnit): void => {
    if (seenIds.has(unit.id)) {
      throw new Error(`Duplicate tactical unit id: ${unit.id}`);
    }
    seenIds.add(unit.id);
    units.push(unit);
  };

  for (const spec of record.originalDeployment.player) {
    pushUnique(
      createUnit(
        {
          id: spec.id,
          archetype: spec.archetype,
          x: spec.x,
          y: spec.y,
          facing: spec.facing ?? 0,
          unmoored: spec.unmoored,
          chronalDriftStacks: spec.chronalDriftStacks,
          initialHpRatio: spec.initialHpRatio,
          lineageRootId: spec.lineageRootId,
          isTwin: spec.isTwin,
        },
        'player',
        'original',
        catalog,
        record.mapWidth,
        record.mapHeight,
      ),
    );
  }

  for (const spec of record.originalDeployment.enemy) {
    pushUnique(
      createUnit(
        {
          id: spec.id,
          archetype: spec.archetype,
          x: spec.x,
          y: spec.y,
          facing: spec.facing ?? Math.PI,
          unmoored: spec.unmoored,
          chronalDriftStacks: spec.chronalDriftStacks,
          initialHpRatio: spec.initialHpRatio,
          lineageRootId: spec.lineageRootId,
          isTwin: spec.isTwin,
        },
        'enemy',
        'original',
        catalog,
        record.mapWidth,
        record.mapHeight,
      ),
    );
  }

  const injected = record.injectedUnits ?? [];
  for (let i = 0; i < injected.length; i += 1) {
    const spec = injected[i]!;
    const spawn = computeInjectedSpawn(
      spec,
      i,
      injected.length,
      record.mapWidth,
      record.mapHeight,
    );
    pushUnique(
      createUnit(
        {
          id: spec.id,
          archetype: spec.archetype,
          x: spawn.x,
          y: spawn.y,
          facing: spawn.facing,
          unmoored: spec.unmoored,
          chronalDriftStacks: spec.chronalDriftStacks,
          initialHpRatio: spec.initialHpRatio,
          lineageRootId: spec.lineageRootId,
          isTwin: spec.isTwin,
        },
        'player',
        'injected',
        catalog,
        record.mapWidth,
        record.mapHeight,
      ),
    );
  }

  // Deterministic unit processing order.
  units.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  let rngState = normalizeSeed(record.seed ?? DEFAULT_RNG_SEED);
  let obstacles: TacticalObstacle[] = [];
  if (record.obstacles) {
    obstacles = record.obstacles.map((obs) => ({ ...obs }));
  } else if (record.enableObstacles) {
    const rng = new SeededRng(rngState);
    obstacles = generateDefaultObstacles(record.mapWidth, record.mapHeight, rng);
    rngState = rng.getState();
  }

  const state: TacticalState = {
    battleId: record.id,
    label: record.label,
    tick: 0,
    tickRate: TACTICAL_TICK_RATE,
    defenderTeam: record.defenderTeam ?? 'enemy',
    mapWidth: record.mapWidth,
    mapHeight: record.mapHeight,
    rngState,
    nextLaserId: 1,
    nextProjectileId: 1,
    hasInjectedUnits: injected.length > 0,
    units,
    activeLasers: [],
    activeProjectiles: [],
    obstacles,
    visibleToPlayerIds: [],
    visibleToEnemyIds: [],
    revealedShooterTicks: {},
    status: 'running',
    outcome: null,
  };

  recomputeTeamVisibility(state);

  const initialOutcome = evaluateOutcome(state);
  if (initialOutcome) {
    state.status = 'finished';
    state.outcome = initialOutcome;
  }

  return state;
}

/**
 * Issues a player RTS command to the specified friendly units (both original
 * deployment units and injected future reinforcements).
 */
export function issuePlayerOrder(state: TacticalState, order: PlayerOrder): void {
  if (state.status !== 'running') {
    return;
  }

  const requestedIds = new Set(order.unitIds);
  const controlled = state.units.filter(
    (u) => u.alive && u.team === 'player' && !u.isStatic && requestedIds.has(u.id),
  );

  if (controlled.length === 0) {
    return;
  }

  if (order.type === 'attack_target') {
    const target = state.units.find(
      (u) => u.alive && u.team === 'enemy' && u.id === order.targetUnitId,
    );
    if (!target) {
      return;
    }
    for (const unit of controlled) {
      unit.order = {
        type: 'attack_target',
        targetUnitId: target.id,
        ...(order.targetHardpointId !== undefined
          ? { targetHardpointId: order.targetHardpointId }
          : {}),
      };
    }
    return;
  }

  // Formation offsets so groups do not stack on a single coordinate.
  const count = controlled.length;
  const cols = Math.ceil(Math.sqrt(count));
  const rows = Math.ceil(count / cols);

  for (let i = 0; i < count; i += 1) {
    const unit = controlled[i]!;
    const col = i % cols;
    const row = Math.floor(i / cols);
    const offsetX = count === 1 ? 0 : (col - (cols - 1) / 2) * FORMATION_SPACING;
    const offsetY = count === 1 ? 0 : (row - (rows - 1) / 2) * FORMATION_SPACING;

    const target: Vec2 = {
      x: clamp(order.target.x + offsetX, unit.radius + 4, state.mapWidth - unit.radius - 4),
      y: clamp(order.target.y + offsetY, unit.radius + 4, state.mapHeight - unit.radius - 4),
    };

    unit.order =
      order.type === 'attack_move'
        ? { type: 'attack_move', target }
        : { type: 'move', target };
  }
}

function findNearestVisibleOpponent(
  unit: TacticalUnit,
  units: readonly TacticalUnit[],
  visibleOpponentIds: ReadonlySet<string>,
  maxRange?: number,
): TacticalUnit | null {
  const maxDistSq = maxRange !== undefined ? maxRange * maxRange : Number.POSITIVE_INFINITY;
  let best: TacticalUnit | null = null;
  let bestDistSq = Number.POSITIVE_INFINITY;

  for (const other of units) {
    if (!other.alive || other.team === unit.team) continue;
    if (!visibleOpponentIds.has(other.id)) continue;
    const d2 = distSq(unit.x, unit.y, other.x, other.y);
    if (d2 > maxDistSq) continue;

    if (d2 < bestDistSq || (d2 === bestDistSq && best !== null && other.id < best.id)) {
      best = other;
      bestDistSq = d2;
    }
  }

  return best;
}

interface PendingShot {
  shooter: TacticalUnit;
  hardpoint: HardpointState | null;
  target: TacticalUnit;
  targetHardpointId?: string;
  weaponClass: WeaponClass;
  damage: number;
  range: number;
  projectileSpeed?: number;
}

function queueUnitShots(
  shooter: TacticalUnit,
  target: TacticalUnit,
  d2: number,
  pendingShots: PendingShot[],
  targetHardpointId?: string,
): void {
  const weaponHardpoints = shooter.hardpoints.filter((h) => h.role === 'weapons');
  if (weaponHardpoints.length > 0) {
    const aliveWeapons = weaponHardpoints.filter((h) => h.alive);
    if (aliveWeapons.length > 0) {
      for (const hp of aliveWeapons) {
        const hpRange = hp.range ?? shooter.range;
        if (d2 <= hpRange * hpRange && hp.cooldownTicks === 0) {
          pendingShots.push({
            shooter,
            hardpoint: hp,
            target,
            targetHardpointId,
            weaponClass: hp.weaponClass ?? shooter.weaponClass,
            damage: hp.damage ?? shooter.damage,
            range: hpRange,
            projectileSpeed: hp.projectileSpeed ?? shooter.projectileSpeed,
          });
        }
      }
      return;
    }

    // All weapon hardpoints destroyed: fall back to weak emergency hull laser.
    if (d2 <= shooter.range * shooter.range && shooter.cooldownTicks === 0) {
      pendingShots.push({
        shooter,
        hardpoint: null,
        target,
        targetHardpointId,
        weaponClass: 'laser',
        damage: Math.max(3, Math.round(shooter.damage * 0.25)),
        range: shooter.range,
      });
    }
    return;
  }

  if (d2 <= shooter.range * shooter.range && shooter.cooldownTicks === 0) {
    pendingShots.push({
      shooter,
      hardpoint: null,
      target,
      targetHardpointId,
      weaponClass: shooter.weaponClass,
      damage: shooter.damage,
      range: shooter.range,
      projectileSpeed: shooter.projectileSpeed,
    });
  }
}

function applyDamageToUnit(
  target: TacticalUnit,
  damage: number,
  targetHardpointId?: string,
): void {
  if (!target.alive) return;

  if (targetHardpointId) {
    const focused = target.hardpoints.find(
      (h) => h.id === targetHardpointId && h.alive,
    );
    if (focused) {
      focused.hp = Math.max(0, focused.hp - damage);
      if (focused.hp <= 0) {
        focused.hp = 0;
        focused.alive = false;
      }
      const spillDamage = Math.max(1, Math.round(damage * 0.5));
      target.hp -= spillDamage;
      return;
    }
  }

  const shieldHardpoint = target.hardpoints.find(
    (h) => h.role === 'shields' && h.alive,
  );
  if (shieldHardpoint) {
    const absorbed = Math.round(damage * 0.45);
    const hullDamage = Math.max(1, damage - absorbed);
    shieldHardpoint.hp = Math.max(0, shieldHardpoint.hp - absorbed);
    if (shieldHardpoint.hp <= 0) {
      shieldHardpoint.hp = 0;
      shieldHardpoint.alive = false;
    }
    target.hp -= hullDamage;
    return;
  }

  target.hp -= damage;
}

/**
 * Advances the tactical skirmish by exactly one deterministic fixed tick (1/60s).
 */
export function stepTacticalTick(state: TacticalState): TacticalState {
  if (state.status === 'finished') {
    return state;
  }

  state.tick += 1;

  // Decay active laser beams deterministically by tick.
  state.activeLasers = state.activeLasers
    .map((beam) => ({ ...beam, ticksRemaining: beam.ticksRemaining - 1 }))
    .filter((beam) => beam.ticksRemaining > 0);

  // Decay shooter flash reveal timers.
  for (const shooterId of Object.keys(state.revealedShooterTicks)) {
    const remaining = (state.revealedShooterTicks[shooterId] ?? 0) - 1;
    if (remaining <= 0) {
      delete state.revealedShooterTicks[shooterId];
    } else {
      state.revealedShooterTicks[shooterId] = remaining;
    }
  }

  // Tick down unit & hardpoint weapon cooldowns.
  for (const unit of state.units) {
    if (!unit.alive) continue;
    if (unit.cooldownTicks > 0) {
      unit.cooldownTicks -= 1;
    }
    for (const hp of unit.hardpoints) {
      if (hp.alive && hp.cooldownTicks > 0) {
        hp.cooldownTicks -= 1;
      }
    }
  }

  // Map id -> unit for O(1) lookup.
  const unitById = new Map<string, TacticalUnit>();
  for (const unit of state.units) {
    unitById.set(unit.id, unit);
  }

  const visibleToPlayerSet = new Set(state.visibleToPlayerIds);
  const visibleToEnemySet = new Set(state.visibleToEnemyIds);

  const moveIntents = new Map<string, Vec2>();
  const pendingShots: PendingShot[] = [];

  // Phase A: Simultaneous decision pass (movement intents + firing targets).
  for (const unit of state.units) {
    if (!unit.alive) continue;
    const effectiveRange = getEffectiveMaxRange(unit);

    if (unit.team === 'enemy') {
      if (unit.isStatic) {
        // Static defense turret: never moves; fires at nearest visible player unit in range.
        const target = findNearestVisibleOpponent(
          unit,
          state.units,
          visibleToEnemySet,
          effectiveRange,
        );
        if (target) {
          unit.facing = Math.atan2(target.y - unit.y, target.x - unit.x);
          const d2 = distSq(unit.x, unit.y, target.x, target.y);
          queueUnitShots(unit, target, d2, pendingShots);
        }
      } else {
        // Enemy ship AI: engage nearest visible alive player threat, or probe player side.
        const threat = findNearestVisibleOpponent(
          unit,
          state.units,
          visibleToEnemySet,
        );
        if (threat) {
          const d2 = distSq(unit.x, unit.y, threat.x, threat.y);
          unit.facing = Math.atan2(threat.y - unit.y, threat.x - unit.x);
          if (d2 <= effectiveRange * effectiveRange) {
            queueUnitShots(unit, threat, d2, pendingShots);
          } else {
            moveIntents.set(unit.id, { x: threat.x, y: threat.y });
          }
        } else {
          const probeX = 220;
          const probeY = state.mapHeight / 2;
          const d2 = distSq(unit.x, unit.y, probeX, probeY);
          if (d2 > ARRIVAL_EPSILON * ARRIVAL_EPSILON) {
            unit.facing = Math.atan2(probeY - unit.y, probeX - unit.x);
            moveIntents.set(unit.id, { x: probeX, y: probeY });
          }
        }
      }
      continue;
    }

    // Player units: strictly obey player orders (zero autonomous ghost AI).
    const order = unit.order;
    if (order.type === 'idle') {
      const targetInRange = findNearestVisibleOpponent(
        unit,
        state.units,
        visibleToPlayerSet,
        effectiveRange,
      );
      if (targetInRange) {
        unit.facing = Math.atan2(targetInRange.y - unit.y, targetInRange.x - unit.x);
        const d2 = distSq(unit.x, unit.y, targetInRange.x, targetInRange.y);
        queueUnitShots(unit, targetInRange, d2, pendingShots);
      }
    } else if (order.type === 'move') {
      const d2 = distSq(unit.x, unit.y, order.target.x, order.target.y);
      if (d2 <= ARRIVAL_EPSILON * ARRIVAL_EPSILON) {
        unit.order = { type: 'idle' };
      } else {
        unit.facing = Math.atan2(order.target.y - unit.y, order.target.x - unit.x);
        moveIntents.set(unit.id, order.target);
      }
    } else if (order.type === 'attack_move') {
      const targetInRange = findNearestVisibleOpponent(
        unit,
        state.units,
        visibleToPlayerSet,
        effectiveRange,
      );
      if (targetInRange) {
        unit.facing = Math.atan2(targetInRange.y - unit.y, targetInRange.x - unit.x);
        const d2 = distSq(unit.x, unit.y, targetInRange.x, targetInRange.y);
        queueUnitShots(unit, targetInRange, d2, pendingShots);
      } else {
        const d2 = distSq(unit.x, unit.y, order.target.x, order.target.y);
        if (d2 <= ARRIVAL_EPSILON * ARRIVAL_EPSILON) {
          unit.order = { type: 'idle' };
        } else {
          unit.facing = Math.atan2(order.target.y - unit.y, order.target.x - unit.x);
          moveIntents.set(unit.id, order.target);
        }
      }
    } else if (order.type === 'attack_target') {
      const target = unitById.get(order.targetUnitId);
      if (!target || !target.alive || target.team === unit.team) {
        unit.order = { type: 'idle' };
      } else {
        const d2 = distSq(unit.x, unit.y, target.x, target.y);
        unit.facing = Math.atan2(target.y - unit.y, target.x - unit.x);
        if (
          visibleToPlayerSet.has(target.id) &&
          d2 <= effectiveRange * effectiveRange
        ) {
          queueUnitShots(unit, target, d2, pendingShots, order.targetHardpointId);
        } else {
          moveIntents.set(unit.id, { x: target.x, y: target.y });
        }
      }
    }
  }

  // Phase B: Movement and deterministic pairwise separation for mobile units.
  const nextPositions = new Map<string, Vec2>();
  for (const unit of state.units) {
    if (!unit.alive || unit.isStatic) continue;

    let vx = 0;
    let vy = 0;
    const effectiveSpeed = getEffectiveUnitSpeed(unit);

    const intent = moveIntents.get(unit.id);
    if (intent) {
      const dx = intent.x - unit.x;
      const dy = intent.y - unit.y;
      const dist = Math.hypot(dx, dy);
      if (dist > 0.0001) {
        const stepDist = Math.min(dist, effectiveSpeed * TACTICAL_FIXED_DT);
        vx += (dx / dist) * (stepDist / TACTICAL_FIXED_DT);
        vy += (dy / dist) * (stepDist / TACTICAL_FIXED_DT);
      }
    }

    // Soft separation from overlapping neighbors (both friendly and enemy).
    for (const other of state.units) {
      if (!other.alive || other.id === unit.id) continue;
      const dx = unit.x - other.x;
      const dy = unit.y - other.y;
      const minSep = unit.radius + other.radius + 4;
      const d2 = dx * dx + dy * dy;
      if (d2 < minSep * minSep) {
        const dist = Math.sqrt(d2);
        const overlap = minSep - dist;
        if (dist > 0.0001) {
          vx += (dx / dist) * (overlap / minSep) * SEPARATION_STRENGTH;
          vy += (dy / dist) * (overlap / minSep) * SEPARATION_STRENGTH;
        } else {
          // Deterministic tie-breaker push when exact overlap occurs.
          const dir = unit.id < other.id ? -1 : 1;
          vx += dir * SEPARATION_STRENGTH;
        }
      }
    }

    const nx = clamp(
      unit.x + vx * TACTICAL_FIXED_DT,
      unit.radius,
      state.mapWidth - unit.radius,
    );
    const ny = clamp(
      unit.y + vy * TACTICAL_FIXED_DT,
      unit.radius,
      state.mapHeight - unit.radius,
    );
    nextPositions.set(unit.id, { x: nx, y: ny });
  }

  for (const [id, pos] of nextPositions.entries()) {
    const unit = unitById.get(id)!;
    unit.x = pos.x;
    unit.y = pos.y;
  }

  // Phase B.5: Advance direct-fire plasma/torpedo projectiles and resolve collisions.
  const survivingProjectiles: ActiveProjectile[] = [];
  for (const proj of state.activeProjectiles) {
    proj.ticksRemaining -= 1;
    if (proj.ticksRemaining <= 0) {
      continue;
    }

    const primaryTarget = unitById.get(proj.targetId);
    if (primaryTarget && primaryTarget.alive) {
      const dx = primaryTarget.x - proj.x;
      const dy = primaryTarget.y - proj.y;
      const dist = Math.hypot(dx, dy);
      if (dist > 0.0001 && proj.speed > 0) {
        const dirX = proj.vx / proj.speed;
        const dirY = proj.vy / proj.speed;
        const toX = dx / dist;
        const toY = dy / dist;
        const dot = dirX * toX + dirY * toY;
        // Gentle direct-fire tracking within forward field of view.
        if (dot > 0.25) {
          const maxTurn = proj.weaponClass === 'torpedo' ? 0.055 : 0.085;
          const currentAngle = Math.atan2(dirY, dirX);
          const desiredAngle = Math.atan2(toY, toX);
          let delta = desiredAngle - currentAngle;
          while (delta > Math.PI) delta -= Math.PI * 2;
          while (delta < -Math.PI) delta += Math.PI * 2;
          const clampedDelta = clamp(delta, -maxTurn, maxTurn);
          const nextAngle = currentAngle + clampedDelta;
          proj.vx = Math.cos(nextAngle) * proj.speed;
          proj.vy = Math.sin(nextAngle) * proj.speed;
        }
      }
    }

    proj.x += proj.vx * TACTICAL_FIXED_DT;
    proj.y += proj.vy * TACTICAL_FIXED_DT;

    let hitTarget: TacticalUnit | null = null;
    if (primaryTarget && primaryTarget.alive) {
      const hitRadius = primaryTarget.radius + 6;
      if (
        distSq(proj.x, proj.y, primaryTarget.x, primaryTarget.y) <=
        hitRadius * hitRadius
      ) {
        hitTarget = primaryTarget;
      }
    }
    if (!hitTarget) {
      for (const other of state.units) {
        if (!other.alive || other.team === proj.team) continue;
        const hitRadius = other.radius + 6;
        if (distSq(proj.x, proj.y, other.x, other.y) <= hitRadius * hitRadius) {
          hitTarget = other;
          break;
        }
      }
    }

    if (hitTarget) {
      const targetHpId =
        hitTarget.id === proj.targetId ? proj.targetHardpointId : undefined;
      applyDamageToUnit(hitTarget, proj.damage, targetHpId);
      continue;
    }

    if (
      proj.x < -60 ||
      proj.x > state.mapWidth + 60 ||
      proj.y < -60 ||
      proj.y > state.mapHeight + 60
    ) {
      continue;
    }

    survivingProjectiles.push(proj);
  }
  state.activeProjectiles = survivingProjectiles;

  // Phase C: Resolve weapon fire simultaneously (lasers hitscan, plasma/torpedo projectiles).
  for (const shot of pendingShots) {
    if (shot.hardpoint) {
      shot.hardpoint.cooldownTicks =
        shot.hardpoint.fireCooldownTicks ?? shot.shooter.fireCooldownTicks;
    } else {
      shot.shooter.cooldownTicks = shot.shooter.fireCooldownTicks;
    }

    const origin = shot.hardpoint
      ? getHardpointWorldPos(shot.shooter, shot.hardpoint)
      : { x: shot.shooter.x, y: shot.shooter.y };

    state.revealedShooterTicks[shot.shooter.id] = SHOOTER_REVEAL_TICKS;

    if (shot.weaponClass === 'laser') {
      applyDamageToUnit(shot.target, shot.damage, shot.targetHardpointId);
      state.activeLasers.push({
        id: state.nextLaserId++,
        shooterId: shot.shooter.id,
        targetId: shot.target.id,
        team: shot.shooter.team,
        fromX: origin.x,
        fromY: origin.y,
        toX: shot.target.x,
        toY: shot.target.y,
        ticksRemaining: LASER_DURATION_TICKS,
      });
    } else {
      const speed =
        shot.projectileSpeed ?? (shot.weaponClass === 'torpedo' ? 230 : 360);
      const dx = shot.target.x - origin.x;
      const dy = shot.target.y - origin.y;
      const dist = Math.hypot(dx, dy);
      const dirX = dist > 0.0001 ? dx / dist : Math.cos(shot.shooter.facing);
      const dirY = dist > 0.0001 ? dy / dist : Math.sin(shot.shooter.facing);
      const ticksRemaining = Math.max(
        45,
        Math.ceil(((shot.range * 1.6) / speed) * TACTICAL_TICK_RATE),
      );
      state.activeProjectiles.push({
        id: state.nextProjectileId++,
        weaponClass: shot.weaponClass,
        shooterId: shot.shooter.id,
        targetId: shot.target.id,
        ...(shot.targetHardpointId !== undefined
          ? { targetHardpointId: shot.targetHardpointId }
          : {}),
        team: shot.shooter.team,
        x: origin.x,
        y: origin.y,
        vx: dirX * speed,
        vy: dirY * speed,
        speed,
        damage: shot.damage,
        ticksRemaining,
      });
    }
  }

  // Phase D: Mark destroyed units.
  for (const unit of state.units) {
    if (unit.alive && unit.hp <= 0) {
      unit.hp = 0;
      unit.alive = false;
      unit.order = { type: 'idle' };
      delete state.revealedShooterTicks[unit.id];
    }
  }

  // Phase E: Update team LOS visibility and check victory/defeat.
  recomputeTeamVisibility(state);

  const outcome = evaluateOutcome(state);
  if (outcome) {
    state.status = 'finished';
    state.outcome = outcome;
  }

  return state;
}

/**
 * Convenience helper to advance a tactical battle by `ticks` fixed steps.
 */
export function runTacticalTicks(state: TacticalState, ticks: number): TacticalState {
  for (let i = 0; i < ticks; i += 1) {
    if (state.status === 'finished') break;
    stepTacticalTick(state);
  }
  return state;
}
