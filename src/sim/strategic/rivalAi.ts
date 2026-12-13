import { SeededRng, hashSpatialTemporalSeed } from '../rng';
import { sumFleetPower } from './battleResolver';
import type {
  FactionId,
  ProductionJob,
  StrategicConfig,
  StrategicNodeState,
  StrategicState,
  UnitArchetypeId,
  UnitInstance,
} from './types';

function sumDepartingOwnerPower(
  state: StrategicState,
  nodeId: string,
  owner: FactionId,
): number {
  let total = 0;
  for (const atk of state.pendingAttacks) {
    if (atk.fromNodeId === nodeId && atk.attackerOwner === owner) {
      total += sumFleetPower(atk.units);
    }
  }
  return total;
}

function isFrontlineRivalNode(
  node: StrategicNodeState,
  state: StrategicState,
): boolean {
  return node.neighbors.some((nId) => {
    const neighbor = state.nodes[nId];
    return neighbor !== undefined && neighbor.owner !== 'rival';
  });
}

function computeDistancesToNonRival(state: StrategicState): Map<string, number> {
  const dist = new Map<string, number>();
  const queue: string[] = [];

  for (const nodeId of state.nodeOrder) {
    const node = state.nodes[nodeId];
    if (node && node.owner !== 'rival') {
      dist.set(nodeId, 0);
      queue.push(nodeId);
    }
  }

  let head = 0;
  while (head < queue.length) {
    const currentId = queue[head]!;
    head += 1;
    const currentDist = dist.get(currentId)!;
    const current = state.nodes[currentId];
    if (!current) continue;

    for (const neighborId of current.neighbors) {
      if (!dist.has(neighborId)) {
        dist.set(neighborId, currentDist + 1);
        queue.push(neighborId);
      }
    }
  }

  return dist;
}

function chooseProductionArchetype(
  state: StrategicState,
  config: StrategicConfig,
  rivalNodeCount: number,
  totalRivalUnits: number,
  isThreatened: boolean,
): UnitArchetypeId | null {
  const dreadCost = config.unitArchetypes.dreadnought.alloyCost;
  const cruiserCost = config.unitArchetypes.cruiser.alloyCost;
  const frigateCost = config.unitArchetypes.frigate.alloyCost;

  if (state.rivalAlloy >= dreadCost && rivalNodeCount >= 3 && totalRivalUnits >= 4) {
    return 'dreadnought';
  }
  if (state.rivalAlloy >= cruiserCost && totalRivalUnits >= 3) {
    return 'cruiser';
  }
  // Hold Alloy for a Cruiser next turn when healthy and unthreatened.
  if (
    state.rivalAlloy >= Math.floor(cruiserCost * 0.65) &&
    totalRivalUnits >= 4 &&
    !isThreatened
  ) {
    return null;
  }
  if (state.rivalAlloy >= frigateCost) {
    return 'frigate';
  }
  return null;
}

/**
 * Chronally blind aggressive Rival AI:
 * Driven purely by current StrategicState + deterministic SeededRng.
 * 1. Queues ship production at owned Rival nodes (front-line shipyards first).
 * 2. Launches coordinated 1-hop attacks on adjacent non-rival nodes when local power exceeds threshold.
 * 3. Moves idle rear-node fleets 1 hop toward the front line.
 */
export function planRivalTurn(
  state: StrategicState,
  config: StrategicConfig,
): void {
  if (state.matchStatus !== 'ongoing') {
    return;
  }

  const rivalNodes = state.nodeOrder
    .map((id) => state.nodes[id])
    .filter((n): n is StrategicNodeState => n !== undefined && n.owner === 'rival');

  if (rivalNodes.length === 0) {
    return;
  }

  let totalRivalUnits = 0;
  for (const node of rivalNodes) {
    totalRivalUnits += node.fleet.length + node.productionQueue.length;
  }

  // 1. Production Pass: front-line nodes first, 1 active build job per node at a time.
  const productionOrder = [...rivalNodes].sort((a, b) => {
    const aFront = isFrontlineRivalNode(a, state) ? 0 : 1;
    const bFront = isFrontlineRivalNode(b, state) ? 0 : 1;
    return aFront - bFront;
  });

  for (const node of productionOrder) {
    if (
      node.productionQueue.length >= config.maxProductionQueuePerNode ||
      node.productionQueue.length > 0
    ) {
      continue;
    }

    const adjacentHostilePower = node.neighbors.reduce((maxPwr, neighborId) => {
      const neighbor = state.nodes[neighborId];
      if (!neighbor || neighbor.owner === 'rival') return maxPwr;
      return Math.max(maxPwr, sumFleetPower(neighbor.fleet));
    }, 0);
    const localDefense =
      config.defenseTierPower[node.defenseTier] + sumFleetPower(node.fleet);
    const isThreatened = adjacentHostilePower >= localDefense * 0.8;

    const archetypeId = chooseProductionArchetype(
      state,
      config,
      rivalNodes.length,
      totalRivalUnits,
      isThreatened,
    );
    if (!archetypeId) {
      continue;
    }

    const arch = config.unitArchetypes[archetypeId];
    if (state.rivalAlloy < arch.alloyCost) {
      continue;
    }

    state.rivalAlloy -= arch.alloyCost;
    if (arch.buildTurns <= 0) {
      node.fleet.push({
        id: `unit_${state.nextUnitSeq}`,
        archetype: arch.id,
        owner: 'rival',
        power: arch.power,
        mass: arch.mass,
        createdTurn: state.turn,
        movedThisTurn: false,
      });
      state.nextUnitSeq += 1;
    } else {
      const job: ProductionJob = {
        id: `job_${state.nextOrderSeq}`,
        archetype: arch.id,
        owner: 'rival',
        turnsRemaining: arch.buildTurns,
        totalTurns: arch.buildTurns,
        costPaid: arch.alloyCost,
      };
      state.nextOrderSeq += 1;
      node.productionQueue.push(job);
    }
    totalRivalUnits += 1;
  }

  // 2. Attack Pass: evaluate adjacent non-rival targets.
  const targetCandidates: Array<{ target: StrategicNodeState; score: number }> = [];
  for (const nodeId of state.nodeOrder) {
    const target = state.nodes[nodeId];
    if (!target || target.owner === 'rival') continue;

    const hasAdjacentRival = target.neighbors.some(
      (nId) => state.nodes[nId]?.owner === 'rival',
    );
    if (!hasAdjacentRival) continue;

    const defensePower =
      config.defenseTierPower[target.defenseTier] +
      sumFleetPower(target.fleet) +
      sumDepartingOwnerPower(state, target.id, target.owner);

    let priority = 30;
    if (target.owner === 'player' && target.isHomeworld) {
      priority = 120;
    } else if (target.owner === 'player') {
      priority = 65;
    } else if (target.owner === 'neutral') {
      priority = 42 + target.chronoIncome * 4;
    } else if (target.owner === 'minor') {
      priority = target.defenseTier <= 2 ? 46 : 24;
    }

    const localRng = new SeededRng(
      hashSpatialTemporalSeed(
        state.rngState,
        state.turn,
        `rival_target:${target.id}`,
      ),
    );
    const jitter = localRng.nextFloat() * 2;
    const score = priority + target.alloyIncome - defensePower * 0.4 + jitter;
    targetCandidates.push({ target, score });
  }

  targetCandidates.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.target.id < b.target.id ? -1 : a.target.id > b.target.id ? 1 : 0;
  });

  // Track which units have already been reserved to defend homeworlds this turn.
  const reservedGarrisonIds = new Set<string>();
  for (const node of rivalNodes) {
    if (node.isHomeworld && isFrontlineRivalNode(node, state)) {
      const unmoved = node.fleet.filter((u) => u.owner === 'rival' && !u.movedThisTurn);
      if (unmoved.length > 0) {
        // Reserve weakest unit at homeworld unless overridden for lethal homeworld strike.
        const weakest = [...unmoved].sort((a, b) => a.power - b.power)[0];
        if (weakest) {
          reservedGarrisonIds.add(weakest.id);
        }
      }
    }
  }

  for (const { target } of targetCandidates) {
    const defensePower =
      config.defenseTierPower[target.defenseTier] +
      sumFleetPower(target.fleet) +
      sumDepartingOwnerPower(state, target.id, target.owner);
    const requiredPower = Math.max(
      defensePower + 4,
      Math.ceil(defensePower * 1.15),
    );
    const allowReservedForLethal = target.owner === 'player' && target.isHomeworld;

    const availableEntries: Array<{ fromNode: StrategicNodeState; unit: UnitInstance }> =
      [];
    for (const neighborId of target.neighbors) {
      const neighbor = state.nodes[neighborId];
      if (!neighbor || neighbor.owner !== 'rival') continue;
      for (const unit of neighbor.fleet) {
        if (unit.owner !== 'rival' || unit.movedThisTurn) continue;
        if (!allowReservedForLethal && reservedGarrisonIds.has(unit.id)) continue;
        availableEntries.push({ fromNode: neighbor, unit });
      }
    }

    let totalAvailablePower = 0;
    for (const entry of availableEntries) {
      totalAvailablePower += entry.unit.power;
    }

    if (totalAvailablePower < requiredPower) {
      continue;
    }

    // Prefer committing units from nodes with higher surplus, strongest first.
    availableEntries.sort((a, b) => {
      if (b.unit.power !== a.unit.power) return b.unit.power - a.unit.power;
      return a.unit.id < b.unit.id ? -1 : a.unit.id > b.unit.id ? 1 : 0;
    });

    const chosenByOrigin = new Map<string, UnitInstance[]>();
    const chosenIds = new Set<string>();
    let committedPower = 0;
    const targetPowerWithMargin = Math.ceil(defensePower * 1.35) + 4;

    for (const entry of availableEntries) {
      if (committedPower >= targetPowerWithMargin) break;
      committedPower += entry.unit.power;
      chosenIds.add(entry.unit.id);
      const list = chosenByOrigin.get(entry.fromNode.id) ?? [];
      list.push(entry.unit);
      chosenByOrigin.set(entry.fromNode.id, list);
    }

    if (committedPower < requiredPower) {
      continue;
    }

    for (const [fromNodeId, units] of chosenByOrigin.entries()) {
      const fromNode = state.nodes[fromNodeId];
      if (!fromNode) continue;
      fromNode.fleet = fromNode.fleet.filter((u) => !chosenIds.has(u.id));
      for (const unit of units) {
        unit.movedThisTurn = true;
      }
      state.pendingAttacks.push({
        id: `order_${state.nextOrderSeq}`,
        fromNodeId,
        targetNodeId: target.id,
        attackerOwner: 'rival',
        units,
      });
      state.nextOrderSeq += 1;
    }
  }

  // 3. Rear Reinforcement Pass: move idle rear units 1 hop toward the front line.
  const distToFront = computeDistancesToNonRival(state);
  for (const node of rivalNodes) {
    if (isFrontlineRivalNode(node, state)) {
      continue;
    }
    const currentDist = distToFront.get(node.id) ?? Number.POSITIVE_INFINITY;
    let bestNeighbor: StrategicNodeState | null = null;
    let bestNeighborDist = currentDist;

    for (const neighborId of node.neighbors) {
      const neighbor = state.nodes[neighborId];
      if (!neighbor || neighbor.owner !== 'rival') continue;
      const d = distToFront.get(neighbor.id) ?? Number.POSITIVE_INFINITY;
      if (d < bestNeighborDist) {
        bestNeighborDist = d;
        bestNeighbor = neighbor;
      }
    }

    if (!bestNeighbor) continue;

    const movable = node.fleet.filter(
      (u) =>
        u.owner === 'rival' &&
        !u.movedThisTurn &&
        !reservedGarrisonIds.has(u.id),
    );
    if (movable.length === 0) continue;

    const movableIds = new Set(movable.map((u) => u.id));
    node.fleet = node.fleet.filter((u) => !movableIds.has(u.id));
    for (const unit of movable) {
      unit.movedThisTurn = true;
      bestNeighbor.fleet.push(unit);
    }
  }
}
