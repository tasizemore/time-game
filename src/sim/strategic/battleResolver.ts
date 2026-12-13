import { cloneUnits } from './clone';
import type {
  BattleInput,
  BattleRecord,
  StrategicConfig,
  StrategicNodeState,
  TacticalOutcomeOverride,
  UnitInstance,
} from './types';

export function getNodeEffectiveStaticPower(
  node: StrategicNodeState,
  config: StrategicConfig,
): number {
  const tierPower = config.defenseTierPower[node.defenseTier];
  const turrets = node.activeTurrets ?? node.defenseTier;
  return node.defenseTier <= 0
    ? 0
    : Math.round(
        tierPower *
          (Math.max(0, Math.min(node.defenseTier, turrets)) /
            node.defenseTier),
      );
}

export function sumFleetPower(units: readonly UnitInstance[]): number {
  let total = 0;
  for (const unit of units) {
    total += unit.power;
  }
  return total;
}

/**
 * Applies deterministic casualties (`damageBudget` absorbed weakest-first by power asc, id asc),
 * preserving original unit order among survivors.
 */
function applyWeakestFirstDamage(
  units: readonly UnitInstance[],
  damageBudget: number,
): UnitInstance[] {
  if (units.length === 0 || damageBudget <= 0) {
    return cloneUnits(units);
  }

  const sortedByVulnerability = [...units].sort((a, b) => {
    if (a.power !== b.power) {
      return a.power - b.power;
    }
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });

  let remainingDamage = damageBudget;
  const destroyedIds = new Set<string>();

  for (const unit of sortedByVulnerability) {
    if (remainingDamage >= unit.power) {
      destroyedIds.add(unit.id);
      remainingDamage -= unit.power;
    }
  }

  // Ensure winning/surviving side retains at least its strongest unit if damage did not exceed total power.
  if (destroyedIds.size === units.length) {
    const strongest = sortedByVulnerability[sortedByVulnerability.length - 1];
    if (strongest) {
      destroyedIds.delete(strongest.id);
    }
  }

  const survivors = cloneUnits(units.filter((unit) => !destroyedIds.has(unit.id)));
  if (remainingDamage > 0 && survivors.length > 0) {
    const nextWeakest = sortedByVulnerability.find(
      (u) => !destroyedIds.has(u.id),
    );
    if (nextWeakest) {
      const survivor = survivors.find((u) => u.id === nextWeakest.id);
      if (survivor) {
        const curHp = survivor.hpRatio ?? 1;
        const newHp = Math.max(
          0.25,
          Number(
            (
              curHp *
              (1 -
                Math.min(0.75, remainingDamage / Math.max(1, survivor.power)))
            ).toFixed(3),
          ),
        );
        survivor.hpRatio = newHp;
        survivor.power = Math.max(
          1,
          Math.round(survivor.power * (newHp / curHp)),
        );
      }
    }
  }

  return survivors;
}

/**
 * Headless deterministic power-comparison battle resolver stub.
 * Replaces tactical RTS combat until tactical simulation is introduced.
 */
export function resolveBattleStub(input: BattleInput): BattleRecord {
  const attackerUnits = cloneUnits(input.attackerUnits);
  const injectedUnits = cloneUnits(input.injectedUnits);
  const defenderUnits = cloneUnits(input.defenderUnits);

  const combinedAttackers = [...attackerUnits, ...injectedUnits];
  const attackerPower = sumFleetPower(combinedAttackers);
  const defenderFleetPower = sumFleetPower(defenderUnits);
  const isIntercept = Boolean(input.isIntercept);
  const interceptMeta = isIntercept
    ? {
        isIntercept: true,
        ...(input.interceptEdge
          ? {
              interceptEdge: [
                input.interceptEdge[0],
                input.interceptEdge[1],
              ] as [string, string],
            }
          : {}),
      }
    : {};

  if (isIntercept) {
    // Open-space head-on fleet intercept: zero static turrets, no ownership flip.
    if (attackerPower === defenderFleetPower) {
      return {
        turn: input.turn,
        nodeId: input.nodeId,
        ...interceptMeta,
        attackerOwner: input.attackerOwner,
        defenderOwner: input.defenderOwner,
        defenderTierBefore: input.defenderTier,
        attackerUnits,
        injectedUnits,
        defenderUnits,
        attackerPower,
        defenderFleetPower,
        defenderStaticPower: 0,
        defenderTotalPower: defenderFleetPower,
        winner: input.defenderOwner,
        survivingAttackers: [],
        survivingDefenders: [],
        ownershipFlipped: false,
      };
    }

    if (attackerPower > defenderFleetPower) {
      const incomingDamage = Math.floor(defenderFleetPower * 0.5);
      const survivingAttackers = applyWeakestFirstDamage(
        combinedAttackers,
        incomingDamage,
      );
      return {
        turn: input.turn,
        nodeId: input.nodeId,
        ...interceptMeta,
        attackerOwner: input.attackerOwner,
        defenderOwner: input.defenderOwner,
        defenderTierBefore: input.defenderTier,
        attackerUnits,
        injectedUnits,
        defenderUnits,
        attackerPower,
        defenderFleetPower,
        defenderStaticPower: 0,
        defenderTotalPower: defenderFleetPower,
        winner: input.attackerOwner,
        survivingAttackers,
        survivingDefenders: [],
        ownershipFlipped: false,
      };
    }

    const incomingDamage = Math.floor(attackerPower * 0.5);
    const survivingDefenders = applyWeakestFirstDamage(
      defenderUnits,
      incomingDamage,
    );
    return {
      turn: input.turn,
      nodeId: input.nodeId,
      ...interceptMeta,
      attackerOwner: input.attackerOwner,
      defenderOwner: input.defenderOwner,
      defenderTierBefore: input.defenderTier,
      attackerUnits,
      injectedUnits,
      defenderUnits,
      attackerPower,
      defenderFleetPower,
      defenderStaticPower: 0,
      defenderTotalPower: defenderFleetPower,
      winner: input.defenderOwner,
      survivingAttackers: [],
      survivingDefenders,
      ownershipFlipped: false,
    };
  }

  const defenderStaticPower = input.defenderStaticPower;
  const defenderTotalPower = defenderFleetPower + defenderStaticPower;

  // Ties hold for the fortified defender.
  const attackerWins = attackerPower > defenderTotalPower;

  if (attackerWins) {
    const incomingDamage = Math.floor(defenderTotalPower * 0.5);
    const survivingAttackers = applyWeakestFirstDamage(combinedAttackers, incomingDamage);

    return {
      turn: input.turn,
      nodeId: input.nodeId,
      attackerOwner: input.attackerOwner,
      defenderOwner: input.defenderOwner,
      defenderTierBefore: input.defenderTier,
      attackerUnits,
      injectedUnits,
      defenderUnits,
      attackerPower,
      defenderFleetPower,
      defenderStaticPower,
      defenderTotalPower,
      winner: input.attackerOwner,
      survivingAttackers,
      survivingDefenders: [],
      survivingDefenderTurrets: 0,
      ownershipFlipped: input.attackerOwner !== input.defenderOwner,
    };
  }

  // Defender holds: static fortifications absorb half their static rating before garrison casualties.
  const rawAttackerDamage = Math.floor(attackerPower * 0.5);
  const staticMitigation = Math.floor(defenderStaticPower * 0.5);
  const fleetDamage = Math.max(0, rawAttackerDamage - staticMitigation);
  const survivingDefenders =
    fleetDamage >= defenderFleetPower
      ? []
      : applyWeakestFirstDamage(defenderUnits, fleetDamage);

  const turretCount = input.defenderActiveTurrets ?? input.defenderTier;
  const perTurret = Math.max(
    1,
    Math.round(defenderStaticPower / Math.max(1, turretCount)),
  );
  const destroyedTurrets =
    turretCount > 0 && rawAttackerDamage > 0
      ? Math.min(turretCount, Math.floor(rawAttackerDamage / (perTurret * 1.15)))
      : 0;
  const survivingDefenderTurrets = Math.max(0, turretCount - destroyedTurrets);

  return {
    turn: input.turn,
    nodeId: input.nodeId,
    attackerOwner: input.attackerOwner,
    defenderOwner: input.defenderOwner,
    defenderTierBefore: input.defenderTier,
    attackerUnits,
    injectedUnits,
    defenderUnits,
    attackerPower,
    defenderFleetPower,
    defenderStaticPower,
    defenderTotalPower,
    winner: input.defenderOwner,
    survivingAttackers: [],
    survivingDefenders,
    survivingDefenderTurrets,
    ownershipFlipped: false,
  };
}

function applyTacticalUnitHpRatios(
  units: UnitInstance[],
  unitHpRatios: Record<string, number> | undefined,
): UnitInstance[] {
  if (!unitHpRatios) {
    return units;
  }
  for (const unit of units) {
    const raw = unitHpRatios[unit.id];
    if (raw === undefined || !Number.isFinite(raw)) {
      continue;
    }
    const clamped = Math.max(0.01, Math.min(1, Number(raw.toFixed(3))));
    const curHp = unit.hpRatio ?? 1;
    if (clamped < 1) {
      unit.hpRatio = clamped;
    } else if (unit.hpRatio !== undefined) {
      delete unit.hpRatio;
    }
    unit.power = Math.max(1, Math.round(unit.power * (clamped / curHp)));
  }
  return units;
}

/**
 * Resolves a strategic battle using the exact winner and surviving units reported
 * by a live tactical RTS skirmish.
 */
export function resolveBattleWithTacticalOutcome(
  input: BattleInput,
  override: TacticalOutcomeOverride,
): BattleRecord {
  const attackerUnits = cloneUnits(input.attackerUnits);
  const injectedUnits = cloneUnits(input.injectedUnits);
  const defenderUnits = cloneUnits(input.defenderUnits);

  const combinedAttackers = [...attackerUnits, ...injectedUnits];
  const attackerPower = sumFleetPower(combinedAttackers);
  const defenderFleetPower = sumFleetPower(defenderUnits);
  const isIntercept = Boolean(input.isIntercept);
  const defenderStaticPower = isIntercept ? 0 : input.defenderStaticPower;
  const defenderTotalPower = defenderFleetPower + defenderStaticPower;

  const playerWon = override.winner === 'player';
  const playerIsAttacker = input.attackerOwner === 'player';

  const survivingPlayerSet = new Set(override.survivingPlayerUnitIds);
  const survivingEnemySet = new Set(override.survivingEnemyUnitIds);

  let winner: BattleRecord['winner'];
  let survivingAttackers: UnitInstance[];
  let survivingDefenders: UnitInstance[];
  let ownershipFlipped: boolean;

  if (playerIsAttacker) {
    winner = playerWon ? input.attackerOwner : input.defenderOwner;
    survivingAttackers = playerWon
      ? cloneUnits(combinedAttackers.filter((u) => survivingPlayerSet.has(u.id)))
      : [];
    survivingDefenders = playerWon
      ? []
      : cloneUnits(defenderUnits.filter((u) => survivingEnemySet.has(u.id)));
    ownershipFlipped =
      !isIntercept && playerWon && input.attackerOwner !== input.defenderOwner;
  } else {
    // Player is the defender (e.g., Rival attacking a Player-owned node).
    winner = playerWon ? input.defenderOwner : input.attackerOwner;
    survivingDefenders = playerWon
      ? cloneUnits(defenderUnits.filter((u) => survivingPlayerSet.has(u.id)))
      : [];
    survivingAttackers = playerWon
      ? []
      : cloneUnits(combinedAttackers.filter((u) => survivingEnemySet.has(u.id)));
    ownershipFlipped =
      !isIntercept && !playerWon && input.attackerOwner !== input.defenderOwner;
  }

  applyTacticalUnitHpRatios(survivingAttackers, override.unitHpRatios);
  applyTacticalUnitHpRatios(survivingDefenders, override.unitHpRatios);

  let survivingDefenderTurrets: number | undefined;
  if (!isIntercept) {
    if (winner === input.attackerOwner) {
      survivingDefenderTurrets = 0;
    } else if (override.survivingTurretCount !== undefined) {
      survivingDefenderTurrets = Math.max(
        0,
        Math.min(input.defenderTier, Math.round(override.survivingTurretCount)),
      );
    }
  }

  return {
    turn: input.turn,
    nodeId: input.nodeId,
    ...(isIntercept
      ? {
          isIntercept: true,
          ...(input.interceptEdge
            ? {
                interceptEdge: [
                  input.interceptEdge[0],
                  input.interceptEdge[1],
                ] as [string, string],
              }
            : {}),
        }
      : {}),
    attackerOwner: input.attackerOwner,
    defenderOwner: input.defenderOwner,
    defenderTierBefore: input.defenderTier,
    attackerUnits,
    injectedUnits,
    defenderUnits,
    attackerPower,
    defenderFleetPower,
    defenderStaticPower,
    defenderTotalPower,
    winner,
    survivingAttackers,
    survivingDefenders,
    ...(survivingDefenderTurrets !== undefined
      ? { survivingDefenderTurrets }
      : {}),
    ownershipFlipped,
  };
}
