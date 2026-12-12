import { DEFAULT_RNG_SEED, normalizeSeed } from '../rng';
import { DEFAULT_TACTICAL_UNITS, type TacticalUnitCatalog } from './units';
import type {
  BattleOutcome,
  BattleRecord,
  DeployedUnitSpec,
  EntryEdge,
  InjectedUnitSpec,
  PlayerOrder,
  TacticalState,
  TacticalUnit,
  TeamId,
  Vec2,
} from './types';

export const TACTICAL_TICK_RATE = 60;
export const TACTICAL_FIXED_DT = 1 / TACTICAL_TICK_RATE;
export const LASER_DURATION_TICKS = 6;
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

function createUnit(
  spec: {
    id: string;
    archetype: DeployedUnitSpec['archetype'];
    x: number;
    y: number;
    facing: number;
    unmoored?: boolean;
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
  const maxHp = unmoored ? Math.max(1, Math.round(def.maxHp * 0.65)) : def.maxHp;
  const damage = unmoored ? Math.max(1, Math.round(def.damage * 0.65)) : def.damage;

  return {
    id: spec.id,
    archetype: def.id,
    team,
    origin,
    x,
    y,
    facing: spec.facing,
    hp: maxHp,
    maxHp,
    radius: def.radius,
    speed: def.speed,
    range: def.range,
    damage,
    fireCooldownTicks: def.fireCooldownTicks,
    cooldownTicks: 0,
    shape: def.shape,
    isStatic: def.isStatic,
    unmoored,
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

function evaluateOutcome(state: TacticalState): BattleOutcome | null {
  const survivingPlayerUnitIds: string[] = [];
  const survivingEnemyUnitIds: string[] = [];

  for (const unit of state.units) {
    if (!unit.alive) continue;
    if (unit.team === 'player') {
      survivingPlayerUnitIds.push(unit.id);
    } else {
      survivingEnemyUnitIds.push(unit.id);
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

  const state: TacticalState = {
    battleId: record.id,
    label: record.label,
    tick: 0,
    tickRate: TACTICAL_TICK_RATE,
    defenderTeam: record.defenderTeam ?? 'enemy',
    mapWidth: record.mapWidth,
    mapHeight: record.mapHeight,
    rngState: normalizeSeed(record.seed ?? DEFAULT_RNG_SEED),
    nextLaserId: 1,
    hasInjectedUnits: injected.length > 0,
    units,
    activeLasers: [],
    status: 'running',
    outcome: null,
  };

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
      unit.order = { type: 'attack_target', targetUnitId: target.id };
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

function findNearestOpponent(
  unit: TacticalUnit,
  units: readonly TacticalUnit[],
  maxRange?: number,
): TacticalUnit | null {
  const maxDistSq = maxRange !== undefined ? maxRange * maxRange : Number.POSITIVE_INFINITY;
  let best: TacticalUnit | null = null;
  let bestDistSq = Number.POSITIVE_INFINITY;

  for (const other of units) {
    if (!other.alive || other.team === unit.team) continue;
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
  target: TacticalUnit;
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

  // Tick down weapon cooldowns.
  for (const unit of state.units) {
    if (unit.alive && unit.cooldownTicks > 0) {
      unit.cooldownTicks -= 1;
    }
  }

  // Map id -> unit for O(1) lookup.
  const unitById = new Map<string, TacticalUnit>();
  for (const unit of state.units) {
    unitById.set(unit.id, unit);
  }

  const moveIntents = new Map<string, Vec2>();
  const pendingShots: PendingShot[] = [];

  // Phase A: Simultaneous decision pass (movement intents + firing targets).
  for (const unit of state.units) {
    if (!unit.alive) continue;

    if (unit.team === 'enemy') {
      if (unit.isStatic) {
        // Static defense turret: never moves; fires at nearest player unit in range.
        const target = findNearestOpponent(unit, state.units, unit.range);
        if (target) {
          unit.facing = Math.atan2(target.y - unit.y, target.x - unit.x);
          if (unit.cooldownTicks === 0) {
            pendingShots.push({ shooter: unit, target });
          }
        }
      } else {
        // Enemy ship AI: engage nearest alive player threat.
        const threat = findNearestOpponent(unit, state.units);
        if (threat) {
          const d2 = distSq(unit.x, unit.y, threat.x, threat.y);
          unit.facing = Math.atan2(threat.y - unit.y, threat.x - unit.x);
          if (d2 <= unit.range * unit.range) {
            if (unit.cooldownTicks === 0) {
              pendingShots.push({ shooter: unit, target: threat });
            }
          } else {
            moveIntents.set(unit.id, { x: threat.x, y: threat.y });
          }
        }
      }
      continue;
    }

    // Player units: strictly obey player orders (zero autonomous ghost AI).
    const order = unit.order;
    if (order.type === 'idle') {
      const targetInRange = findNearestOpponent(unit, state.units, unit.range);
      if (targetInRange) {
        unit.facing = Math.atan2(targetInRange.y - unit.y, targetInRange.x - unit.x);
        if (unit.cooldownTicks === 0) {
          pendingShots.push({ shooter: unit, target: targetInRange });
        }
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
      const targetInRange = findNearestOpponent(unit, state.units, unit.range);
      if (targetInRange) {
        unit.facing = Math.atan2(targetInRange.y - unit.y, targetInRange.x - unit.x);
        if (unit.cooldownTicks === 0) {
          pendingShots.push({ shooter: unit, target: targetInRange });
        }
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
        if (d2 <= unit.range * unit.range) {
          if (unit.cooldownTicks === 0) {
            pendingShots.push({ shooter: unit, target });
          }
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

    const intent = moveIntents.get(unit.id);
    if (intent) {
      const dx = intent.x - unit.x;
      const dy = intent.y - unit.y;
      const dist = Math.hypot(dx, dy);
      if (dist > 0.0001) {
        const stepDist = Math.min(dist, unit.speed * TACTICAL_FIXED_DT);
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

  // Phase C: Resolve weapon fire simultaneously.
  for (const shot of pendingShots) {
    shot.shooter.cooldownTicks = shot.shooter.fireCooldownTicks;
    shot.target.hp -= shot.shooter.damage;
    state.activeLasers.push({
      id: state.nextLaserId++,
      shooterId: shot.shooter.id,
      targetId: shot.target.id,
      team: shot.shooter.team,
      fromX: shot.shooter.x,
      fromY: shot.shooter.y,
      toX: shot.target.x,
      toY: shot.target.y,
      ticksRemaining: LASER_DURATION_TICKS,
    });
  }

  // Phase D: Mark destroyed units.
  for (const unit of state.units) {
    if (unit.alive && unit.hp <= 0) {
      unit.hp = 0;
      unit.alive = false;
      unit.order = { type: 'idle' };
    }
  }

  // Phase E: Victory / defeat check.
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
