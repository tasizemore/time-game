import type {
  BattleOutcome,
  DeployedUnitSpec,
  InjectedUnitSpec,
  TacticalArchetypeId,
  TacticalBattleRecord,
} from '../tactical/types';
import type {
  PendingTurnBattle,
  PreparedIntervention,
  TacticalOutcomeOverride,
  UnitArchetypeId,
  UnitInstance,
} from './types';

export const INTERVENTION_BATTLE_WIDTH = 960;
export const INTERVENTION_BATTLE_HEIGHT = 540;

/**
 * Deterministic 1-to-1 archetype mapping from Strategic units to Tactical RTS archetypes.
 */
export function mapStrategicToTacticalArchetype(
  archetype: UnitArchetypeId,
): TacticalArchetypeId {
  switch (archetype) {
    case 'militia':
    case 'frigate':
      return 'light_corvette';
    case 'cruiser':
      return 'heavy_cruiser';
    case 'dreadnought':
      return 'dreadnought';
    case 'raider':
      return 'strike_raider';
    case 'interceptor':
      return 'pulse_interceptor';
    case 'phase_cruiser':
      return 'phase_cruiser';
  }
}

function distributeY(index: number, total: number, minY: number, maxY: number): number {
  if (total <= 1) {
    return Math.round((minY + maxY) / 2);
  }
  const t = index / (total - 1);
  return Math.round(minY + t * (maxY - minY));
}

function computeTwinRoots(units: readonly UnitInstance[]): Set<string> {
  const counts = new Map<string, number>();
  for (const unit of units) {
    const rootId = unit.lineageRootId ?? unit.id;
    counts.set(rootId, (counts.get(rootId) ?? 0) + 1);
  }
  const twins = new Set<string>();
  for (const [rootId, count] of counts.entries()) {
    if (count >= 2) {
      twins.add(rootId);
    }
  }
  return twins;
}

function buildUnitTacticalFields(
  unit: UnitInstance,
  twinRoots: ReadonlySet<string>,
): Pick<
  DeployedUnitSpec,
  'unmoored' | 'chronalDriftStacks' | 'initialHpRatio' | 'lineageRootId' | 'isTwin'
> {
  const rootId = unit.lineageRootId ?? unit.id;
  return {
    unmoored: Boolean(unit.unmoored),
    ...(unit.chronalDriftTurns !== undefined
      ? { chronalDriftStacks: unit.chronalDriftTurns }
      : {}),
    ...(unit.hpRatio !== undefined ? { initialHpRatio: unit.hpRatio } : {}),
    ...(unit.lineageRootId !== undefined
      ? { lineageRootId: unit.lineageRootId }
      : {}),
    isTwin: twinRoots.has(rootId),
  };
}

function buildFleetSpecs(
  units: readonly UnitInstance[],
  baseX: number,
  colStepX: number,
  facing: number,
  minY: number,
  maxY: number,
  twinRoots: ReadonlySet<string>,
): DeployedUnitSpec[] {
  return units.map((unit, index) => {
    const col = Math.floor(index / 6);
    const row = index % 6;
    const rowsInCol = Math.min(6, units.length - col * 6);
    return {
      id: unit.id,
      archetype: mapStrategicToTacticalArchetype(unit.archetype),
      x: baseX + col * colStepX + (row % 2 === 0 ? 0 : colStepX >= 0 ? 14 : -14),
      y: distributeY(row, rowsInCol, minY, maxY),
      facing,
      ...buildUnitTacticalFields(unit, twinRoots),
    };
  });
}

function buildInjectedSpecs(
  units: readonly UnitInstance[],
  twinRoots: ReadonlySet<string>,
): InjectedUnitSpec[] {
  return units.map((unit, index) => ({
    id: unit.id,
    archetype: mapStrategicToTacticalArchetype(unit.archetype),
    entryEdge: 'left',
    y: distributeY(index, units.length, 140, 400),
    ...buildUnitTacticalFields(unit, twinRoots),
  }));
}

function buildStaticTurretSpecs(
  nodeId: string,
  tier: number,
  baseX: number,
  arcDir: 1 | -1,
  facing: number,
): DeployedUnitSpec[] {
  const specs: DeployedUnitSpec[] = [];
  for (let i = 0; i < tier; i += 1) {
    const y = distributeY(i, tier, 125, 415);
    const arcOffset = tier > 1 && (i === 0 || i === tier - 1) ? -25 * arcDir : 10 * arcDir;
    specs.push({
      id: `static_turret_${nodeId}_${i + 1}`,
      archetype: 'defense_turret',
      x: baseX + arcOffset,
      y,
      facing,
    });
  }
  return specs;
}

/**
 * Translates a validated, read-only PreparedIntervention into a deterministic
 * TacticalBattleRecord:
 * - Locked originalDeployment.player: original Turn T player attackers (left-mid formation)
 * - Locked originalDeployment.enemy: active static defense turrets + defender garrison ships
 * - injectedUnits: projected present strike force arriving at the left map edge at t = 0
 *
 * All mobile strategic units retain their exact strategic `UnitInstance.id` so tactical
 * survivors map 1-to-1 back into the strategic timeline engine.
 */
export function buildTacticalBattleRecord(
  prepared: PreparedIntervention,
): TacticalBattleRecord {
  const playerTwinRoots = computeTwinRoots([
    ...prepared.originalAttackers,
    ...prepared.injectedUnits,
  ]);
  const enemyTwinRoots = computeTwinRoots(prepared.defenderUnits);

  const playerDeployment: DeployedUnitSpec[] = prepared.originalAttackers.map(
    (unit, index) => {
      const col = Math.floor(index / 6);
      const row = index % 6;
      const rowsInCol = Math.min(6, prepared.originalAttackers.length - col * 6);
      return {
        id: unit.id,
        archetype: mapStrategicToTacticalArchetype(unit.archetype),
        x: 185 + col * 36 + (row % 2 === 0 ? 0 : 18),
        y: distributeY(row, rowsInCol, 130, 410),
        facing: 0,
        ...buildUnitTacticalFields(unit, playerTwinRoots),
      };
    },
  );

  const turretCount = prepared.defenderActiveTurrets ?? prepared.defenderTier;
  const enemyTurrets = buildStaticTurretSpecs(
    prepared.targetNodeId,
    turretCount,
    755,
    1,
    Math.PI,
  );
  const enemyFleet = buildFleetSpecs(
    prepared.defenderUnits,
    665,
    -34,
    Math.PI,
    145,
    395,
    enemyTwinRoots,
  );

  const injectedUnits = buildInjectedSpecs(prepared.injectedUnits, playerTwinRoots);

  return {
    id: `tactical_${prepared.interventionId}_${prepared.targetNodeId}_t${prepared.targetTurn}`,
    label: `Intervention: ${prepared.targetNodeName} (Turn ${prepared.targetTurn}, Tier ${prepared.defenderTier})`,
    seed: prepared.seed,
    defenderTeam: 'enemy',
    mapWidth: INTERVENTION_BATTLE_WIDTH,
    mapHeight: INTERVENTION_BATTLE_HEIGHT,
    enableObstacles: true,
    originalDeployment: {
      player: playerDeployment,
      enemy: [...enemyTurrets, ...enemyFleet],
    },
    injectedUnits,
  };
}

/**
 * Translates a Present-day PendingTurnBattle (player attacking OR defending)
 * into a deterministic TacticalBattleRecord.
 */
export function buildPresentTacticalBattleRecord(
  battle: PendingTurnBattle,
): TacticalBattleRecord {
  const playerIsAttacker = battle.attackerOwner === 'player';

  if (battle.isIntercept) {
    const playerUnits = playerIsAttacker
      ? [...battle.attackerUnits, ...battle.injectedUnits]
      : battle.defenderUnits;
    const enemyUnits = playerIsAttacker
      ? battle.defenderUnits
      : [...battle.attackerUnits, ...battle.injectedUnits];

    const playerTwinRoots = computeTwinRoots(playerUnits);
    const enemyTwinRoots = computeTwinRoots(enemyUnits);

    return {
      id: `intercept_${battle.id}_${battle.nodeId}_t${battle.turn}`,
      label: `Turn ${battle.turn} Deep Space Intercept: ${battle.nodeName}`,
      seed: battle.seed,
      defenderTeam: 'enemy',
      mapWidth: INTERVENTION_BATTLE_WIDTH,
      mapHeight: INTERVENTION_BATTLE_HEIGHT,
      enableObstacles: false,
      originalDeployment: {
        player: buildFleetSpecs(playerUnits, 185, 36, 0, 130, 410, playerTwinRoots),
        enemy: buildFleetSpecs(enemyUnits, 775, -36, Math.PI, 130, 410, enemyTwinRoots),
      },
      injectedUnits: [],
    };
  }

  const turretCount = battle.defenderActiveTurrets ?? battle.defenderTier;

  if (playerIsAttacker) {
    const playerTwinRoots = computeTwinRoots([
      ...battle.attackerUnits,
      ...battle.injectedUnits,
    ]);
    const enemyTwinRoots = computeTwinRoots(battle.defenderUnits);

    const playerDeployment = buildFleetSpecs(
      battle.attackerUnits,
      185,
      36,
      0,
      130,
      410,
      playerTwinRoots,
    );
    const enemyTurrets = buildStaticTurretSpecs(
      battle.nodeId,
      turretCount,
      755,
      1,
      Math.PI,
    );
    const enemyFleet = buildFleetSpecs(
      battle.defenderUnits,
      665,
      -34,
      Math.PI,
      145,
      395,
      enemyTwinRoots,
    );
    const injectedUnits = buildInjectedSpecs(battle.injectedUnits, playerTwinRoots);

    return {
      id: `present_${battle.id}_${battle.nodeId}_t${battle.turn}`,
      label: `Turn ${battle.turn} Assault: ${battle.nodeName} (Tier ${battle.defenderTier})`,
      seed: battle.seed,
      defenderTeam: 'enemy',
      mapWidth: INTERVENTION_BATTLE_WIDTH,
      mapHeight: INTERVENTION_BATTLE_HEIGHT,
      enableObstacles: true,
      originalDeployment: {
        player: playerDeployment,
        enemy: [...enemyTurrets, ...enemyFleet],
      },
      injectedUnits,
    };
  }

  // Player is defending against a Rival attack.
  const playerTwinRoots = computeTwinRoots(battle.defenderUnits);
  const enemyTwinRoots = computeTwinRoots([
    ...battle.attackerUnits,
    ...battle.injectedUnits,
  ]);

  const playerTurrets = buildStaticTurretSpecs(
    battle.nodeId,
    turretCount,
    205,
    -1,
    0,
  );
  const playerFleet = buildFleetSpecs(
    battle.defenderUnits,
    295,
    34,
    0,
    145,
    395,
    playerTwinRoots,
  );
  const enemyAttackers = buildFleetSpecs(
    [...battle.attackerUnits, ...battle.injectedUnits],
    775,
    -36,
    Math.PI,
    130,
    410,
    enemyTwinRoots,
  );

  return {
    id: `present_${battle.id}_${battle.nodeId}_t${battle.turn}`,
    label: `Turn ${battle.turn} Defense: ${battle.nodeName} (Tier ${battle.defenderTier})`,
    seed: battle.seed,
    defenderTeam: 'player',
    mapWidth: INTERVENTION_BATTLE_WIDTH,
    mapHeight: INTERVENTION_BATTLE_HEIGHT,
    enableObstacles: true,
    originalDeployment: {
      player: [...playerTurrets, ...playerFleet],
      enemy: enemyAttackers,
    },
    injectedUnits: [],
  };
}

/**
 * Packages a finished tactical BattleOutcome from a Present-day battle into a
 * TacticalOutcomeOverride with roster guards.
 */
export function buildPresentTacticalOutcomeOverride(
  battle: PendingTurnBattle,
  outcome: BattleOutcome,
): TacticalOutcomeOverride {
  const playerIsAttacker = battle.attackerOwner === 'player';
  const expectedAttackerIds = [
    ...battle.attackerUnits.map((u) => u.id),
    ...battle.injectedUnits.map((u) => u.id),
  ].sort();
  const expectedDefenderIds = battle.defenderUnits.map((u) => u.id).sort();

  return {
    winner: outcome.winner,
    survivingPlayerUnitIds: [...outcome.survivingPlayerUnitIds],
    survivingEnemyUnitIds: [...outcome.survivingEnemyUnitIds],
    unitHpRatios: { ...outcome.survivingUnitHpRatios },
    ...(!battle.isIntercept
      ? {
          survivingTurretCount: playerIsAttacker
            ? outcome.survivingEnemyTurrets
            : outcome.survivingPlayerTurrets,
        }
      : {}),
    expectedAttackerIds,
    expectedDefenderIds,
    expectedDefenderTier: battle.defenderTier,
  };
}

/**
 * Packages a finished tactical BattleOutcome into a Strategic TacticalOutcomeOverride
 * with roster guards so timeline re-simulation stays strictly deterministic.
 */
export function buildTacticalOutcomeOverride(
  prepared: PreparedIntervention,
  outcome: BattleOutcome,
): TacticalOutcomeOverride {
  const expectedAttackerIds = [
    ...prepared.originalAttackers.map((u) => u.id),
    ...prepared.injectedUnits.map((u) => u.id),
  ].sort();
  const expectedDefenderIds = prepared.defenderUnits.map((u) => u.id).sort();

  return {
    winner: outcome.winner,
    survivingPlayerUnitIds: [...outcome.survivingPlayerUnitIds],
    survivingEnemyUnitIds: [...outcome.survivingEnemyUnitIds],
    unitHpRatios: { ...outcome.survivingUnitHpRatios },
    survivingTurretCount: outcome.survivingEnemyTurrets,
    expectedAttackerIds,
    expectedDefenderIds,
    expectedDefenderTier: prepared.defenderTier,
  };
}
