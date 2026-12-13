import type {
  BattleOverrideRecord,
  BattleRecord,
  PendingAttack,
  PendingCascadeBattle,
  PendingTurnBattle,
  ProductionJob,
  StrategicNodeState,
  StrategicState,
  TacticalOutcomeOverride,
  TemporalDebtEntry,
  TemporalInterventionRecord,
  TimeWaveRecord,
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
    movedThisTurn: unit.movedThisTurn,
  };
  if (unit.unmoored !== undefined) {
    cloned.unmoored = unit.unmoored;
  }
  if (unit.chronalDriftTurns !== undefined) {
    cloned.chronalDriftTurns = unit.chronalDriftTurns;
  }
  if (unit.isBorrowed !== undefined) {
    cloned.isBorrowed = unit.isBorrowed;
  }
  if (unit.borrowedDebtId !== undefined) {
    cloned.borrowedDebtId = unit.borrowedDebtId;
  }
  if (unit.projectedFromTurn !== undefined) {
    cloned.projectedFromTurn = unit.projectedFromTurn;
  }
  return cloned;
}

export function cloneTemporalDebt(debt: TemporalDebtEntry): TemporalDebtEntry {
  return {
    id: debt.id,
    archetype: debt.archetype,
    borrowedUnitId: debt.borrowedUnitId,
    originNodeId: debt.originNodeId,
    borrowedTurn: debt.borrowedTurn,
    dueTurn: debt.dueTurn,
    chronoCostPaid: debt.chronoCostPaid,
    status: debt.status,
  };
}

export function cloneUnits(units: readonly UnitInstance[]): UnitInstance[] {
  return units.map(cloneUnit);
}

export function cloneProductionJob(job: ProductionJob): ProductionJob {
  const cloned: ProductionJob = {
    id: job.id,
    archetype: job.archetype,
    owner: job.owner,
    turnsRemaining: job.turnsRemaining,
    totalTurns: job.totalTurns,
    costPaid: job.costPaid,
  };
  if (job.resultUnitId !== undefined) {
    cloned.resultUnitId = job.resultUnitId;
  }
  return cloned;
}

export function cloneNodeState(node: StrategicNodeState): StrategicNodeState {
  const cloned: StrategicNodeState = {
    id: node.id,
    name: node.name,
    neighbors: [...node.neighbors],
    owner: node.owner,
    isHomeworld: node.isHomeworld,
    isChronoRelay: node.isChronoRelay,
    isAnchored: node.isAnchored,
    paradoxStunTurns: node.paradoxStunTurns,
    defenseTier: node.defenseTier,
    alloyIncome: node.alloyIncome,
    chronoIncome: node.chronoIncome,
    fleet: cloneUnits(node.fleet),
    productionQueue: node.productionQueue.map(cloneProductionJob),
    minorTurnsHeld: node.minorTurnsHeld,
  };
  if (node.hasChronoscope !== undefined) {
    cloned.hasChronoscope = node.hasChronoscope;
  }
  return cloned;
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
  const cloned: StrategicState = {
    turn: state.turn,
    playerFaction: state.playerFaction,
    alloy: state.alloy,
    rivalAlloy: state.rivalAlloy,
    chronoCharge: state.chronoCharge,
    chronoIncomePenaltyTurns: state.chronoIncomePenaltyTurns,
    temporalDebts: state.temporalDebts.map(cloneTemporalDebt),
    matchStatus: state.matchStatus,
    nodes,
    nodeOrder: [...state.nodeOrder],
    pendingAttacks: state.pendingAttacks.map(clonePendingAttack),
    rngState: state.rngState,
    nextUnitSeq: state.nextUnitSeq,
    nextOrderSeq: state.nextOrderSeq,
  };
  if (state.contestedCollapse !== undefined) {
    cloned.contestedCollapse = state.contestedCollapse;
  }
  if (state.temporalReachBonus !== undefined) {
    cloned.temporalReachBonus = state.temporalReachBonus;
  }
  return cloned;
}

export function cloneCommand(command: TurnCommand): TurnCommand {
  switch (command.type) {
    case 'produce_unit':
      return {
        type: 'produce_unit',
        nodeId: command.nodeId,
        archetype: command.archetype,
        ...(command.historicalCommandId !== undefined
          ? { historicalCommandId: command.historicalCommandId }
          : {}),
      };
    case 'cancel_production':
      return {
        type: 'cancel_production',
        nodeId: command.nodeId,
        jobId: command.jobId,
      };
    case 'dispatch_fleet':
      return {
        type: 'dispatch_fleet',
        fromNodeId: command.fromNodeId,
        toNodeId: command.toNodeId,
        unitIds: [...command.unitIds],
      };
    case 'deploy_anchor':
      return {
        type: 'deploy_anchor',
        nodeId: command.nodeId,
        alloyCost: command.alloyCost,
        chronoCost: command.chronoCost,
      };
    case 'upgrade_chronoscope':
      return {
        type: 'upgrade_chronoscope',
        nodeId: command.nodeId,
        alloyCost: command.alloyCost,
        chronoCost: command.chronoCost,
        reachBonus: command.reachBonus,
      };
    case 'borrow_from_future':
      return {
        type: 'borrow_from_future',
        nodeId: command.nodeId,
        archetype: command.archetype,
      };
    case 'repay_temporal_debt':
      return {
        type: 'repay_temporal_debt',
        debtId: command.debtId,
        unitId: command.unitId,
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
    case 'temporal_edit_cost':
      return {
        type: 'temporal_edit_cost',
        editId: command.editId,
        targetTurn: command.targetTurn,
        chronoCost: command.chronoCost,
        description: command.description,
      };
    case 'temporal_recall_departure':
      return {
        type: 'temporal_recall_departure',
        recallId: command.recallId,
        nodeId: command.nodeId,
        unitIds: [...command.unitIds],
      };
    case 'temporal_recall_arrival':
      return {
        type: 'temporal_recall_arrival',
        recallId: command.recallId,
        sourceTurn: command.sourceTurn,
        fallbackNodeId: command.fallbackNodeId,
        chronoCost: command.chronoCost,
        recalledUnits: cloneUnits(command.recalledUnits),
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
    ...(intervention.kind !== undefined ? { kind: intervention.kind } : {}),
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

export function cloneTimeWaveRecord(wave: TimeWaveRecord): TimeWaveRecord {
  return {
    id: wave.id,
    sourceTurn: wave.sourceTurn,
    createdAtPresentTurn: wave.createdAtPresentTurn,
    currentCrestTurn: wave.currentCrestTurn,
    speedTurnsPerRound: wave.speedTurnsPerRound,
    etaTurns: wave.etaTurns,
    summary: wave.summary,
  };
}

export function cloneBattleRecord(battle: BattleRecord): BattleRecord {
  return {
    turn: battle.turn,
    nodeId: battle.nodeId,
    ...(battle.isIntercept !== undefined
      ? { isIntercept: battle.isIntercept }
      : {}),
    ...(battle.interceptEdge !== undefined
      ? {
          interceptEdge: [
            battle.interceptEdge[0],
            battle.interceptEdge[1],
          ] as [string, string],
        }
      : {}),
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

export function cloneBattleOverrideRecord(
  entry: BattleOverrideRecord,
): BattleOverrideRecord {
  return {
    nodeId: entry.nodeId,
    attackerOwner: entry.attackerOwner,
    ...(entry.isIntercept !== undefined
      ? { isIntercept: entry.isIntercept }
      : {}),
    ...(entry.interceptEdge !== undefined
      ? {
          interceptEdge: [
            entry.interceptEdge[0],
            entry.interceptEdge[1],
          ] as [string, string],
        }
      : {}),
    tacticalOutcome: cloneTacticalOutcomeOverride(entry.tacticalOutcome),
  };
}

export function cloneTurnRecord(record: TurnRecord): TurnRecord {
  return {
    turn: record.turn,
    startSnapshot: cloneState(record.startSnapshot),
    commands: record.commands.map(cloneCommand),
    interventions: record.interventions.map(cloneIntervention),
    battleOverrides: (record.battleOverrides ?? []).map(
      cloneBattleOverrideRecord,
    ),
    battles: record.battles.map(cloneBattleRecord),
    crystallized: record.crystallized,
  };
}

export function clonePendingTurnBattle(
  battle: PendingTurnBattle,
): PendingTurnBattle {
  return {
    id: battle.id,
    turn: battle.turn,
    nodeId: battle.nodeId,
    nodeName: battle.nodeName,
    ...(battle.isIntercept !== undefined
      ? { isIntercept: battle.isIntercept }
      : {}),
    ...(battle.interceptEdge !== undefined
      ? {
          interceptEdge: [
            battle.interceptEdge[0],
            battle.interceptEdge[1],
          ] as [string, string],
        }
      : {}),
    ...(battle.isWaveBattle !== undefined
      ? { isWaveBattle: battle.isWaveBattle }
      : {}),
    ...(battle.waveId !== undefined ? { waveId: battle.waveId } : {}),
    ...(battle.waveReason !== undefined
      ? { waveReason: battle.waveReason }
      : {}),
    ...(battle.previousWinner !== undefined
      ? { previousWinner: battle.previousWinner }
      : {}),
    attackerOwner: battle.attackerOwner,
    defenderOwner: battle.defenderOwner,
    defenderTier: battle.defenderTier,
    defenderStaticPower: battle.defenderStaticPower,
    attackerUnits: cloneUnits(battle.attackerUnits),
    injectedUnits: cloneUnits(battle.injectedUnits),
    defenderUnits: cloneUnits(battle.defenderUnits),
    seed: battle.seed,
    autoResolvePreview: cloneBattleRecord(battle.autoResolvePreview),
  };
}

export function clonePendingCascadeBattle(
  battle: PendingCascadeBattle,
): PendingCascadeBattle {
  return {
    ...clonePendingTurnBattle(battle),
    reason: battle.reason,
    ...(battle.previousWinner !== undefined
      ? { previousWinner: battle.previousWinner }
      : {}),
  };
}
