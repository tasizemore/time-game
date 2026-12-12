import type {
  BattleRecord,
  PendingAttack,
  StrategicNodeState,
  StrategicState,
  TacticalOutcomeOverride,
  TemporalInterventionRecord,
  TurnCommand,
  TurnRecord,
  UnitInstance,
} from './types';

export function cloneUnit(unit: UnitInstance): UnitInstance {
  const cloned: UnitInstance = {
    id: unit.id,
    archetype: unit.archetype,
    owner: unit.owner,
    power: unit.power,
    mass: unit.mass,
    createdTurn: unit.createdTurn,
  };
  if (unit.projectedFromTurn !== undefined) {
    cloned.projectedFromTurn = unit.projectedFromTurn;
  }
  return cloned;
}

export function cloneUnits(units: readonly UnitInstance[]): UnitInstance[] {
  return units.map(cloneUnit);
}

export function cloneNodeState(node: StrategicNodeState): StrategicNodeState {
  return {
    id: node.id,
    name: node.name,
    neighbors: [...node.neighbors],
    owner: node.owner,
    defenseTier: node.defenseTier,
    alloyIncome: node.alloyIncome,
    chronoIncome: node.chronoIncome,
    fleet: cloneUnits(node.fleet),
    minorTurnsHeld: node.minorTurnsHeld,
  };
}

export function clonePendingAttack(attack: PendingAttack): PendingAttack {
  return {
    id: attack.id,
    fromNodeId: attack.fromNodeId,
    targetNodeId: attack.targetNodeId,
    attackerOwner: attack.attackerOwner,
    units: cloneUnits(attack.units),
  };
}

export function cloneState(state: StrategicState): StrategicState {
  const nodes: Record<string, StrategicNodeState> = {};
  for (const nodeId of state.nodeOrder) {
    const node = state.nodes[nodeId];
    if (node) {
      nodes[nodeId] = cloneNodeState(node);
    }
  }
  return {
    turn: state.turn,
    alloy: state.alloy,
    chronoCharge: state.chronoCharge,
    nodes,
    nodeOrder: [...state.nodeOrder],
    pendingAttacks: state.pendingAttacks.map(clonePendingAttack),
    rngState: state.rngState,
    nextUnitSeq: state.nextUnitSeq,
    nextOrderSeq: state.nextOrderSeq,
  };
}

export function cloneCommand(command: TurnCommand): TurnCommand {
  switch (command.type) {
    case 'produce_unit':
      return {
        type: 'produce_unit',
        nodeId: command.nodeId,
        archetype: command.archetype,
      };
    case 'dispatch_fleet':
      return {
        type: 'dispatch_fleet',
        fromNodeId: command.fromNodeId,
        toNodeId: command.toNodeId,
        unitIds: [...command.unitIds],
      };
    case 'temporal_departure':
      return {
        type: 'temporal_departure',
        interventionId: command.interventionId,
        targetTurn: command.targetTurn,
        targetNodeId: command.targetNodeId,
        chronoCost: command.chronoCost,
        consumedUnitIds: [...command.consumedUnitIds],
      };
  }
}

export function cloneTacticalOutcomeOverride(
  override: TacticalOutcomeOverride,
): TacticalOutcomeOverride {
  const cloned: TacticalOutcomeOverride = {
    winner: override.winner,
    survivingPlayerUnitIds: [...override.survivingPlayerUnitIds],
    survivingEnemyUnitIds: [...override.survivingEnemyUnitIds],
  };
  if (override.expectedAttackerIds !== undefined) {
    cloned.expectedAttackerIds = [...override.expectedAttackerIds];
  }
  if (override.expectedDefenderIds !== undefined) {
    cloned.expectedDefenderIds = [...override.expectedDefenderIds];
  }
  if (override.expectedDefenderTier !== undefined) {
    cloned.expectedDefenderTier = override.expectedDefenderTier;
  }
  return cloned;
}

export function cloneIntervention(
  intervention: TemporalInterventionRecord,
): TemporalInterventionRecord {
  const cloned: TemporalInterventionRecord = {
    id: intervention.id,
    executedAtTurn: intervention.executedAtTurn,
    targetTurn: intervention.targetTurn,
    targetNodeId: intervention.targetNodeId,
    turnsBack: intervention.turnsBack,
    totalMass: intervention.totalMass,
    chronoCost: intervention.chronoCost,
    consumedUnitIds: [...intervention.consumedUnitIds],
    injectedUnits: cloneUnits(intervention.injectedUnits),
  };
  if (intervention.tacticalOutcome !== undefined) {
    cloned.tacticalOutcome = cloneTacticalOutcomeOverride(
      intervention.tacticalOutcome,
    );
  }
  return cloned;
}

export function cloneBattleRecord(battle: BattleRecord): BattleRecord {
  return {
    turn: battle.turn,
    nodeId: battle.nodeId,
    attackerOwner: battle.attackerOwner,
    defenderOwner: battle.defenderOwner,
    defenderTierBefore: battle.defenderTierBefore,
    attackerUnits: cloneUnits(battle.attackerUnits),
    injectedUnits: cloneUnits(battle.injectedUnits),
    defenderUnits: cloneUnits(battle.defenderUnits),
    attackerPower: battle.attackerPower,
    defenderFleetPower: battle.defenderFleetPower,
    defenderStaticPower: battle.defenderStaticPower,
    defenderTotalPower: battle.defenderTotalPower,
    winner: battle.winner,
    survivingAttackers: cloneUnits(battle.survivingAttackers),
    survivingDefenders: cloneUnits(battle.survivingDefenders),
    ownershipFlipped: battle.ownershipFlipped,
  };
}

export function cloneTurnRecord(record: TurnRecord): TurnRecord {
  return {
    turn: record.turn,
    startSnapshot: cloneState(record.startSnapshot),
    commands: record.commands.map(cloneCommand),
    interventions: record.interventions.map(cloneIntervention),
    battles: record.battles.map(cloneBattleRecord),
    crystallized: record.crystallized,
  };
}
