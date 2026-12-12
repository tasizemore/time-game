export type FactionId = 'player' | 'neutral' | 'minor';

export type DefenseTier = 1 | 2 | 3 | 4;

export type UnitArchetypeId = 'militia' | 'frigate' | 'cruiser' | 'dreadnought';

export interface UnitArchetypeConfig {
  id: UnitArchetypeId;
  name: string;
  power: number;
  mass: number;
  alloyCost: number;
}

export interface MapNodeConfig {
  id: string;
  name: string;
  owner: FactionId;
  defenseTier: DefenseTier;
  alloyIncome: number;
  chronoIncome: number;
  initialFleet: UnitArchetypeId[];
  neighbors: string[];
}

export interface StrategicConfig {
  startingAlloy: number;
  startingChronoCharge: number;
  chronoCostPerMassPerTurn: number;
  eventHorizonTurns: number;
  minorUpgradeIntervalTurns: number;
  maxDefenseTier: DefenseTier;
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
  projectedFromTurn?: number;
}

export interface StrategicNodeState {
  id: string;
  name: string;
  neighbors: string[];
  owner: FactionId;
  defenseTier: DefenseTier;
  alloyIncome: number;
  chronoIncome: number;
  fleet: UnitInstance[];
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
  alloy: number;
  chronoCharge: number;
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
  attackerOwner: FactionId;
  attackerUnits: UnitInstance[];
  injectedUnits: UnitInstance[];
  defenderOwner: FactionId;
  defenderTier: DefenseTier;
  defenderStaticPower: number;
  defenderUnits: UnitInstance[];
}

export interface BattleRecord {
  turn: number;
  nodeId: string;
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
  ownershipFlipped: boolean;
}

export type TurnCommand =
  | {
      type: 'produce_unit';
      nodeId: string;
      archetype: UnitArchetypeId;
    }
  | {
      type: 'dispatch_fleet';
      fromNodeId: string;
      toNodeId: string;
      unitIds: string[];
    }
  | {
      type: 'temporal_departure';
      interventionId: string;
      targetTurn: number;
      targetNodeId: string;
      chronoCost: number;
      consumedUnitIds: string[];
    };

export interface TacticalOutcomeOverride {
  winner: 'player' | 'enemy';
  survivingPlayerUnitIds: string[];
  survivingEnemyUnitIds: string[];
  /** Optional sorted roster guards so cached tactical results fall back cleanly if an earlier turn rewrite changes the battle forces. */
  expectedAttackerIds?: string[];
  expectedDefenderIds?: string[];
  expectedDefenderTier?: DefenseTier;
}

export interface TemporalInterventionRecord {
  id: string;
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

export interface TurnRecord {
  turn: number;
  /** Full strategic state captured at the START of `turn` (before commands, battles, minor AI, or end-of-turn income). */
  startSnapshot: StrategicState;
  commands: TurnCommand[];
  interventions: TemporalInterventionRecord[];
  battles: BattleRecord[];
  crystallized: boolean;
}

export type ActionErrorCode =
  | 'NODE_NOT_FOUND'
  | 'NOT_PLAYER_NODE'
  | 'NODE_ALREADY_PLAYER_OWNED'
  | 'NOT_ADJACENT'
  | 'INVALID_UNIT_SELECTION'
  | 'INSUFFICIENT_ALLOY'
  | 'INSUFFICIENT_CHRONO_CHARGE'
  | 'INVALID_TARGET_TURN'
  | 'PAST_EVENT_HORIZON'
  | 'CRYSTALLIZED_TURN'
  | 'CAUSAL_PARADOX';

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

export interface TemporalInterventionSuccess {
  intervention: TemporalInterventionRecord;
  targetTurnBattles: BattleRecord[];
  presentState: StrategicState;
}

export interface EligibleInterventionTarget {
  nodeId: string;
  owner: FactionId;
  defenseTier: DefenseTier;
  hasHistoricalBattle: boolean;
}

export interface PreparedIntervention {
  interventionId: string;
  executedAtTurn: number;
  targetTurn: number;
  targetNodeId: string;
  targetNodeName: string;
  turnsBack: number;
  totalMass: number;
  chronoCost: number;
  consumedUnitIds: string[];
  originalAttackers: UnitInstance[];
  injectedUnits: UnitInstance[];
  defenderOwner: FactionId;
  defenderTier: DefenseTier;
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
}
