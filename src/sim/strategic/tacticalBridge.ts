import type {
  BattleOutcome,
  DeployedUnitSpec,
  InjectedUnitSpec,
  TacticalArchetypeId,
  TacticalBattleRecord,
} from '../tactical/types';
import type {
  PreparedIntervention,
  TacticalOutcomeOverride,
  UnitArchetypeId,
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
  }
}

function distributeY(index: number, total: number, minY: number, maxY: number): number {
  if (total <= 1) {
    return Math.round((minY + maxY) / 2);
  }
  const t = index / (total - 1);
  return Math.round(minY + t * (maxY - minY));
}

/**
 * Translates a validated, read-only PreparedIntervention into a deterministic
 * TacticalBattleRecord:
 * - Locked originalDeployment.player: original Turn T player attackers (left-mid formation)
 * - Locked originalDeployment.enemy: defenderTier static defense turrets + defender garrison ships
 * - injectedUnits: projected present strike force arriving at the left map edge at t = 0
 *
 * All mobile strategic units retain their exact strategic `UnitInstance.id` so tactical
 * survivors map 1-to-1 back into the strategic timeline engine.
 */
export function buildTacticalBattleRecord(
  prepared: PreparedIntervention,
): TacticalBattleRecord {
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
      };
    },
  );

  const enemyDeployment: DeployedUnitSpec[] = [];

  // Static Defense Turrets: 1 turret per Defense Tier (Tier 1..4).
  const turretCount = prepared.defenderTier;
  for (let i = 0; i < turretCount; i += 1) {
    const y = distributeY(i, turretCount, 125, 415);
    const arcOffset = turretCount > 1 && (i === 0 || i === turretCount - 1) ? -25 : 10;
    enemyDeployment.push({
      id: `static_turret_${prepared.targetNodeId}_${i + 1}`,
      archetype: 'defense_turret',
      x: 755 + arcOffset,
      y,
      facing: Math.PI,
    });
  }

  // Mobile enemy garrison ships stationed in front of static fortifications.
  prepared.defenderUnits.forEach((unit, index) => {
    const col = Math.floor(index / 6);
    const row = index % 6;
    const rowsInCol = Math.min(6, prepared.defenderUnits.length - col * 6);
    enemyDeployment.push({
      id: unit.id,
      archetype: mapStrategicToTacticalArchetype(unit.archetype),
      x: 665 - col * 34,
      y: distributeY(row, rowsInCol, 145, 395),
      facing: Math.PI,
    });
  });

  // Injected future strike force arriving at the left map edge at t = 0.
  const injectedUnits: InjectedUnitSpec[] = prepared.injectedUnits.map(
    (unit, index) => ({
      id: unit.id,
      archetype: mapStrategicToTacticalArchetype(unit.archetype),
      entryEdge: 'left',
      y: distributeY(index, prepared.injectedUnits.length, 140, 400),
    }),
  );

  return {
    id: `tactical_${prepared.interventionId}_${prepared.targetNodeId}_t${prepared.targetTurn}`,
    label: `Intervention: ${prepared.targetNodeName} (Turn ${prepared.targetTurn}, Tier ${prepared.defenderTier})`,
    seed: prepared.seed,
    mapWidth: INTERVENTION_BATTLE_WIDTH,
    mapHeight: INTERVENTION_BATTLE_HEIGHT,
    originalDeployment: {
      player: playerDeployment,
      enemy: enemyDeployment,
    },
    injectedUnits,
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
    expectedAttackerIds,
    expectedDefenderIds,
    expectedDefenderTier: prepared.defenderTier,
  };
}
