export type FactionId = 'player' | 'rival' | 'neutral' | 'minor';

export type MajorFactionId = 'hegemony' | 'vanguard';

export type MatchStatus = 'ongoing' | 'player_victory' | 'player_defeat';

export type HomeworldDefeatMode = 'immediate' | 'wave_grace';

export type DefenseTier = 1 | 2 | 3 | 4;

export type StructureTypeId =
  | 'metal_extractor'
  | 'crystal_refinery'
  | 'orbital_defense'
  | 'time_gate'
  | 'chronoscope'
  | 'chronium_spire';

export interface StructureDefinitionConfig {
  id: StructureTypeId;
  name: string;
  metalCost: number;
  crystalCost: number;
  buildTurns: number;
  maxPerNode: number;
  requiresTimeGate?: boolean;
  metalIncomeBonus?: number;
  crystalIncomeBonus?: number;
  defenseTierBonus?: number;
  temporalReachBonus?: number;
  chroniumIncomeBonus?: number;
}

export type UnitArchetypeId =
  | 'militia'
  | 'frigate'
  | 'cruiser'
  | 'dreadnought'
  | 'raider'
  | 'interceptor'
  | 'phase_cruiser';

export interface UnitArchetypeConfig {
  id: UnitArchetypeId;
  name: string;
  power: number;
  mass: number;
  alloyCost: number;
  metalCost?: number;
  crystalCost?: number;
  buildTurns: number;
  borrowChronoCost?: number;
}

export interface FactionProfileConfig {
  id: MajorFactionId;
  name: string;
  homeworldName: string;
  buildableArchetypes: UnitArchetypeId[];
  borrowableArchetypes: UnitArchetypeId[];
  initialHomeFleet: UnitArchetypeId[];
  canDeployChronalAnchor: boolean;
  canBorrowFromFuture: boolean;
  shallowHorizonTurns: number;
  deepJumpPenaltyPerTurn: number;
  startingTemporalReach?: number;
}

export interface TemporalDebtEntry {
  id: string;
  archetype: UnitArchetypeId;
  borrowedUnitId: string;
  originNodeId: string;
  borrowedTurn: number;
  dueTurn: number;
  chronoCostPaid: number;
  status: 'active' | 'repaid' | 'defaulted';
}

export interface MapNodeConfig {
  id: string;
  name: string;
  owner: FactionId;
  isHomeworld?: boolean;
  isChronoRelay?: boolean;
  defenseTier: DefenseTier;
  alloyIncome: number;
  metalIncome?: number;
  crystalIncome?: number;
  chronoIncome: number;
  initialStructures?: StructureTypeId[];
  initialFleet: UnitArchetypeId[];
  neighbors: string[];
}

export interface StrategicConfig {
  startingAlloy: number;
  startingMetal?: number;
  startingCrystal?: number;
  startingRivalAlloy?: number;
  startingRivalMetal?: number;
  startingRivalCrystal?: number;
  startingChronoCharge: number;
  startingChronium?: number;
  baseChroniumIncome?: number;
  requireTimeGateForJump?: boolean;
  structureDefinitions?: Record<StructureTypeId, StructureDefinitionConfig>;
  chronoCostPerMassPerTurn: number;
  eventHorizonTurns: number;
  maxCrystallizationHorizon?: number;
  waveSpeedTurnsPerRound?: number;
  homeworldDefeatMode?: HomeworldDefeatMode;
  chronalDriftPenaltyPerTurn?: number;
  maxChronalDriftStacks?: number;
  historicalProduceChronoPerMass?: number;
  historicalDispatchChronoPerMass?: number;
  historicalCancelBaseChrono?: number;
  recallChronoPerMassPerTurn?: number;
  backwardTransferTaxRate?: number;
  backwardTransferChronoPerVolumePerTurn?: number;
  chronoscopeAlloyCost?: number;
  chronoscopeChronoCost?: number;
  chronoscopeReachBonus?: number;
  minorUpgradeIntervalTurns: number;
  maxDefenseTier: DefenseTier;
  maxProductionQueuePerNode: number;
  passiveShipRepairPerTurn?: number;
  defaultPlayerFaction?: MajorFactionId;
  factionProfiles?: Record<MajorFactionId, FactionProfileConfig>;
  debtRepaymentTurns?: number;
  maxActiveTemporalDebts?: number;
  anchorAlloyCost?: number;
  anchorChronoCost?: number;
  anchorLaunchDiscount?: number;
  unmooredStatMultiplier?: number;
  defenseTierPower: Record<DefenseTier, number>;
  unitArchetypes: Record<UnitArchetypeId, UnitArchetypeConfig>;
  nodes: MapNodeConfig[];
}

export interface UnitInstance {
  id: string;
  archetype: UnitArchetypeId;
  owner: FactionId;
  power: number;
  mass: number;
  createdTurn: number;
  movedThisTurn: boolean;
  hpRatio?: number;
  unmoored?: boolean;
  chronalDriftTurns?: number;
  isBorrowed?: boolean;
  borrowedDebtId?: string;
  projectedFromTurn?: number;
  lineageRootId?: string;
}

export interface ProductionJob {
  id: string;
  kind?: 'unit' | 'structure';
  archetype?: UnitArchetypeId;
  structureId?: StructureTypeId;
  owner: FactionId;
  turnsRemaining: number;
  totalTurns: number;
  costPaid: number;
  metalCostPaid?: number;
  crystalCostPaid?: number;
  resultUnitId?: string;
}

export interface StrategicNodeState {
  id: string;
  name: string;
  neighbors: string[];
  owner: FactionId;
  isHomeworld: boolean;
  isChronoRelay: boolean;
  isAnchored: boolean;
  hasChronoscope?: boolean;
  paradoxStunTurns: number;
  baseDefenseTier?: DefenseTier;
  defenseTier: DefenseTier;
  activeTurrets?: number;
  maskedFleet?: boolean;
  baseMetalIncome: number;
  baseCrystalIncome: number;
  metalIncome: number;
  crystalIncome: number;
  alloyIncome: number;
  chronoIncome: number;
  structures: StructureTypeId[];
  fleet: UnitInstance[];
  productionQueue: ProductionJob[];
  /** Counts completed turns held continuously by the Minor Faction for turtling upgrades. */
  minorTurnsHeld: number;
}

export interface PendingAttack {
  id: string;
  fromNodeId: string;
  targetNodeId: string;
  attackerOwner: FactionId;
  units: UnitInstance[];
}

export interface StrategicState {
  turn: number;
  playerFaction: MajorFactionId;
  alloy: number;
  metal: number;
  crystal: number;
  rivalAlloy: number;
  rivalMetal: number;
  rivalCrystal: number;
  chronoCharge: number;
  chronium: number;
  chronoIncomePenaltyTurns: number;
  temporalDebts: TemporalDebtEntry[];
  matchStatus: MatchStatus;
  contestedCollapse?: boolean;
  temporalReachBonus?: number;
  nodes: Record<string, StrategicNodeState>;
  nodeOrder: string[];
  pendingAttacks: PendingAttack[];
  rngState: number;
  nextUnitSeq: number;
  nextOrderSeq: number;
}

export interface BattleInput {
  turn: number;
  nodeId: string;
  isIntercept?: boolean;
  interceptEdge?: [string, string];
  attackerOwner: FactionId;
  attackerUnits: UnitInstance[];
  injectedUnits: UnitInstance[];
  defenderOwner: FactionId;
  defenderTier: DefenseTier;
  defenderActiveTurrets?: number;
  defenderStaticPower: number;
  defenderUnits: UnitInstance[];
}

export interface BattleRecord {
  turn: number;
  nodeId: string;
  isIntercept?: boolean;
  interceptEdge?: [string, string];
  attackerOwner: FactionId;
  defenderOwner: FactionId;
  defenderTierBefore: DefenseTier;
  attackerUnits: UnitInstance[];
  injectedUnits: UnitInstance[];
  defenderUnits: UnitInstance[];
  attackerPower: number;
  defenderFleetPower: number;
  defenderStaticPower: number;
  defenderTotalPower: number;
  winner: FactionId;
  survivingAttackers: UnitInstance[];
  survivingDefenders: UnitInstance[];
  survivingDefenderTurrets?: number;
  ownershipFlipped: boolean;
}

export type TurnCommand =
  | {
      type: 'produce_unit';
      nodeId: string;
      archetype: UnitArchetypeId;
      historicalCommandId?: string;
    }
  | {
      type: 'produce_structure';
      nodeId: string;
      structureId: StructureTypeId;
      historicalCommandId?: string;
    }
  | {
      type: 'cancel_production';
      nodeId: string;
      jobId: string;
    }
  | {
      type: 'dispatch_fleet';
      fromNodeId: string;
      toNodeId: string;
      unitIds: string[];
    }
  | {
      type: 'deploy_anchor';
      nodeId: string;
      alloyCost: number;
      chronoCost: number;
    }
  | {
      type: 'upgrade_chronoscope';
      nodeId: string;
      alloyCost: number;
      chronoCost: number;
      reachBonus: number;
    }
  | {
      type: 'borrow_from_future';
      nodeId: string;
      archetype: UnitArchetypeId;
    }
  | {
      type: 'repay_temporal_debt';
      debtId: string;
      unitId: string;
    }
  | {
      type: 'temporal_departure';
      interventionId: string;
      targetTurn: number;
      targetNodeId: string;
      chronoCost: number;
      consumedUnitIds: string[];
      isZeroHop?: boolean;
    }
  | {
      type: 'temporal_edit_cost';
      editId: string;
      targetTurn: number;
      chronoCost: number;
      description: string;
    }
  | {
      type: 'temporal_recall_departure';
      recallId: string;
      nodeId: string;
      unitIds: string[];
    }
  | {
      type: 'temporal_recall_arrival';
      recallId: string;
      sourceTurn: number;
      targetTurn?: number;
      fallbackNodeId: string;
      chronoCost: number;
      paidInPresent?: boolean;
      recalledUnits: UnitInstance[];
    }
  | {
      type: 'temporal_resource_departure';
      transferId: string;
      targetTurn: number;
      metalSent: number;
      crystalSent: number;
      chronoCost: number;
    }
  | {
      type: 'temporal_resource_arrival';
      transferId: string;
      sourcePresentTurn: number;
      metalReceived: number;
      crystalReceived: number;
    };

export interface TacticalOutcomeOverride {
  winner: 'player' | 'enemy';
  survivingPlayerUnitIds: string[];
  survivingEnemyUnitIds: string[];
  unitHpRatios?: Record<string, number>;
  survivingTurretCount?: number;
  /** Optional sorted roster guards so cached tactical results fall back cleanly if an earlier turn rewrite changes the battle forces. */
  expectedAttackerIds?: string[];
  expectedDefenderIds?: string[];
  expectedDefenderTier?: DefenseTier;
}

export interface BattleOverrideRecord {
  nodeId: string;
  attackerOwner: FactionId;
  isIntercept?: boolean;
  interceptEdge?: [string, string];
  tacticalOutcome: TacticalOutcomeOverride;
}

export interface TemporalInterventionRecord {
  id: string;
  kind?: 'strike' | 'reinforce';
  executedAtTurn: number;
  targetTurn: number;
  targetNodeId: string;
  turnsBack: number;
  totalMass: number;
  chronoCost: number;
  consumedUnitIds: string[];
  injectedUnits: UnitInstance[];
  tacticalOutcome?: TacticalOutcomeOverride;
}

export type NodeVisibilityState = 'visible' | 'fogged';

export interface NodeIntelRecord {
  nodeId: string;
  visibility: NodeVisibilityState;
  lastKnownOwner: FactionId;
  lastKnownDefenseTier: DefenseTier;
  lastKnownStructures: StructureTypeId[];
  lastSeenTurn: number;
}

export type TurnIntelSnapshot = Record<string, NodeIntelRecord>;

export interface TurnRecord {
  turn: number;
  /** Full strategic state captured at the START of `turn` (before commands, battles, minor AI, or end-of-turn income). */
  startSnapshot: StrategicState;
  commands: TurnCommand[];
  interventions: TemporalInterventionRecord[];
  battleOverrides?: BattleOverrideRecord[];
  battles: BattleRecord[];
  playerIntel?: TurnIntelSnapshot;
  crystallized: boolean;
}

export interface TimeWaveRecord {
  id: string;
  sourceTurn: number;
  createdAtPresentTurn: number;
  currentCrestTurn: number;
  speedTurnsPerRound: number;
  etaTurns: number;
  summary: string;
}

export type HistoricalActionSpec =
  | {
      type: 'produce_unit';
      nodeId: string;
      archetype: UnitArchetypeId;
    }
  | {
      type: 'produce_structure';
      nodeId: string;
      structureId: StructureTypeId;
    }
  | {
      type: 'cancel_production';
      nodeId: string;
      jobId: string;
    }
  | {
      type: 'dispatch_fleet';
      fromNodeId: string;
      toNodeId: string;
      unitIds: string[];
    }
  | {
      type: 'cancel_dispatch';
      fromNodeId: string;
      toNodeId?: string;
      commandIndex?: number;
    }
  | {
      type: 'deploy_anchor';
      nodeId: string;
    };

export interface HistoricalCommandCostBreakdown {
  targetTurn: number;
  turnsBack: number;
  actionType: HistoricalActionSpec['type'];
  actionMass: number;
  historicalAlloyCost: number;
  historicalAlloyRefund: number;
  historicalCrystalCost?: number;
  historicalCrystalRefund?: number;
  baseChronoCost: number;
  depthMultiplier: number;
  scarCount: number;
  scarMultiplier: number;
  anchorDiscountApplied: boolean;
  chronoCost: number;
}

export interface TemporalJumpRequest {
  targetTurn: number;
  targetNodeId: string;
  unitIds: string[];
  tacticalOutcome?: TacticalOutcomeOverride;
}

export interface ForwardProjectionRequest {
  sourceTurn: number;
  targetTurn: number;
  nodeId: string;
  unitIds: readonly string[];
}

export interface BackwardResourceTransferRequest {
  targetTurn: number;
  metal: number;
  crystal: number;
}

export interface BackwardTransferCostBreakdown {
  turnsBack: number;
  metalSent: number;
  crystalSent: number;
  metalReceived: number;
  crystalReceived: number;
  taxRate: number;
  scarCount: number;
  scarMultiplier: number;
  chronoCost: number;
}

export interface WaveNodeImpactPreview {
  nodeId: string;
  nodeName: string;
  ownerNow: FactionId;
  projectedOwner: FactionId;
  ownershipWillFlip: boolean;
  fleetCountNow: number;
  projectedFleetCount: number;
  earliestEtaTurns: number;
}

export type ActionErrorCode =
  | 'NODE_NOT_FOUND'
  | 'NOT_PLAYER_NODE'
  | 'NODE_ALREADY_PLAYER_OWNED'
  | 'NOT_ADJACENT'
  | 'INVALID_UNIT_SELECTION'
  | 'UNIT_ALREADY_MOVED'
  | 'UNIT_UNMOORED'
  | 'INSUFFICIENT_ALLOY'
  | 'INSUFFICIENT_CRYSTAL'
  | 'STRUCTURE_LIMIT_REACHED'
  | 'TIME_GATE_REQUIRED'
  | 'PRODUCTION_QUEUE_FULL'
  | 'PRODUCTION_JOB_NOT_FOUND'
  | 'NODE_ALREADY_ANCHORED'
  | 'INSUFFICIENT_CHRONO_CHARGE'
  | 'INVALID_TARGET_TURN'
  | 'PAST_EVENT_HORIZON'
  | 'CRYSTALLIZED_TURN'
  | 'HOMEWORLD_ANCHORED'
  | 'MATCH_FINISHED'
  | 'TURN_RESOLUTION_PENDING'
  | 'NO_PENDING_BATTLE'
  | 'CAUSAL_PARADOX'
  | 'FACTION_ABILITY_LOCKED'
  | 'INVALID_ARCHETYPE_FOR_FACTION'
  | 'MAX_TEMPORAL_DEBTS_REACHED'
  | 'DEBT_NOT_FOUND'
  | 'CANNOT_REPAY_WITH_BORROWED_UNIT'
  | 'TEMPORAL_CORE_OFFLINE'
  | 'NOT_CHRONO_RELAY'
  | 'CHRONOSCOPE_ALREADY_BUILT'
  | 'MAX_HORIZON_REACHED'
  | 'NOT_ANACHRONISTIC_UNIT'
  | 'ORDER_NOT_FOUND'
  | 'NOT_SAME_NODE_CHRONOPORT'
  | 'INVALID_RESOURCE_AMOUNT';

export interface PendingTurnBattle {
  id: string;
  turn: number;
  nodeId: string;
  nodeName: string;
  isIntercept?: boolean;
  interceptEdge?: [string, string];
  isWaveBattle?: boolean;
  waveId?: string;
  waveReason?: 'new_battle' | 'altered_forces';
  previousWinner?: FactionId;
  attackerOwner: FactionId;
  defenderOwner: FactionId;
  defenderTier: DefenseTier;
  defenderActiveTurrets?: number;
  defenderStaticPower: number;
  attackerUnits: UnitInstance[];
  injectedUnits: UnitInstance[];
  defenderUnits: UnitInstance[];
  seed: number;
  autoResolvePreview: BattleRecord;
}

export type TurnResolutionStepResult =
  | {
      status: 'awaiting_battle';
      battle: PendingTurnBattle;
      state: StrategicState;
    }
  | {
      status: 'completed';
      battles: BattleRecord[];
      state: StrategicState;
    };

export type ActionResult<T> =
  | ({ ok: true } & T)
  | {
      ok: false;
      error: ActionErrorCode;
      message: string;
    };

export interface TemporalInterventionRequest {
  targetTurn: number;
  targetNodeId: string;
  unitIds: string[];
  tacticalOutcome?: TacticalOutcomeOverride;
}

export interface CausalDisruption {
  turn: number;
  commandType: TurnCommand['type'];
  nodeId?: string;
  status: 'skipped' | 'clamped';
  reason: string;
}

export interface GrandfatherParadoxEvent {
  consumedUnitId: string;
  injectedUnitId: string;
  archetype: UnitArchetypeId;
  survivedInPresent: boolean;
  reason: string;
}

export interface RippleBattleChange {
  turn: number;
  nodeId: string;
  nodeName: string;
  kind: 'rewritten_target' | 'new_battle' | 'altered_battle' | 'prevented_battle';
  attackerOwner: FactionId;
  defenderOwner: FactionId;
  previousWinner?: FactionId;
  newWinner?: FactionId;
  ownershipFlipped: boolean;
  foughtTactically: boolean;
}

export interface TurnRippleTrace {
  turn: number;
  battleChanges: RippleBattleChange[];
  ownershipChanges: Array<{
    nodeId: string;
    nodeName: string;
    ownerBefore: FactionId;
    ownerAfter: FactionId;
  }>;
  disruptedCommands: CausalDisruption[];
}

export interface RippleEconomyBreakdown {
  chronoSpentOnJump: number;
  passiveChronoGainDelta: number;
  netChronoDelta: number;
  productionSpendDelta: number;
  passiveAlloyGainDelta: number;
  netAlloyDelta: number;
}

export interface InterventionCostBreakdown {
  turnsBack: number;
  totalMass: number;
  baseChronoCost: number;
  depthMultiplier: number;
  scarCount: number;
  scarMultiplier: number;
  anchorDiscountApplied: boolean;
  chronoCost: number;
}

export interface PendingCascadeBattle extends PendingTurnBattle {
  reason: 'new_battle' | 'altered_forces';
  previousWinner?: FactionId;
}

export interface TemporalInterventionSuccess {
  intervention: TemporalInterventionRecord;
  targetTurnBattles: BattleRecord[];
  presentState: StrategicState;
  ripple: TimelineRippleSummary;
}

export type CascadeResolutionStepResult =
  | {
      status: 'awaiting_cascade_battle';
      battle: PendingCascadeBattle;
      currentSimTurn: number;
    }
  | {
      status: 'completed';
      result: TemporalInterventionSuccess;
      ripple: TimelineRippleSummary;
    };

export interface InterventionRipplePreview {
  cost: InterventionCostBreakdown;
  targetBattlePreview: BattleRecord;
  unfavorableBattleShifts: RippleBattleChange[];
  allBattleChanges: RippleBattleChange[];
  disruptedCommands: CausalDisruption[];
  paradoxRiskUnitIds: string[];
  projectedAlloyDelta: number;
  projectedChronoDelta: number;
  projectedFlippedNodeIds: string[];
}

export interface EligibleInterventionTarget {
  nodeId: string;
  owner: FactionId;
  defenseTier: DefenseTier;
  hasHistoricalBattle: boolean;
  isFriendlyReinforce?: boolean;
  hasSameNodePresentUnits?: boolean;
  scarCount?: number;
}

export interface PreparedIntervention {
  interventionId: string;
  kind?: 'strike' | 'reinforce';
  executedAtTurn: number;
  targetTurn: number;
  targetNodeId: string;
  targetNodeName: string;
  turnsBack: number;
  totalMass: number;
  baseChronoCost: number;
  depthMultiplier: number;
  scarCount: number;
  scarMultiplier: number;
  anchorDiscountApplied: boolean;
  chronoCost: number;
  consumedUnitIds: string[];
  originalAttackers: UnitInstance[];
  injectedUnits: UnitInstance[];
  defenderOwner: FactionId;
  defenderTier: DefenseTier;
  defenderActiveTurrets?: number;
  defenderStaticPower?: number;
  defenderUnits: UnitInstance[];
  hasHistoricalBattle: boolean;
  seed: number;
}

export interface NodeRippleDiff {
  nodeId: string;
  nodeName: string;
  ownerBefore: FactionId;
  ownerAfter: FactionId;
  ownershipFlipped: boolean;
  tierBefore: DefenseTier;
  tierAfter: DefenseTier;
  fleetCountBefore: number;
  fleetCountAfter: number;
}

export interface TimelineRippleSummary {
  targetTurn: number;
  targetNodeId: string;
  presentTurn: number;
  alloyDelta: number;
  chronoDelta: number;
  flippedNodeIds: string[];
  nodeDiffs: NodeRippleDiff[];
  chronoSpent: number;
  scarMultiplier: number;
  anchorDiscountApplied: boolean;
  turnTraces: TurnRippleTrace[];
  paradoxEvents: GrandfatherParadoxEvent[];
  economyBreakdown: RippleEconomyBreakdown;
}
