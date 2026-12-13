import {
  DEFAULT_STRATEGIC_CONFIG,
  DEFAULT_STRUCTURES,
} from '../../../data/strategicConfig';
import {
  DEFAULT_RNG_SEED,
  hashSpatialTemporalSeed,
  normalizeSeed,
} from '../rng';
import {
  getNodeEffectiveStaticPower,
  resolveBattleStub,
  resolveBattleWithTacticalOutcome,
  sumFleetPower,
} from './battleResolver';
import {
  cloneBattleOverrideRecord,
  cloneBattleRecord,
  cloneCommand,
  cloneIntervention,
  clonePendingCascadeBattle,
  clonePendingTurnBattle,
  cloneProductionJob,
  cloneState,
  cloneTacticalOutcomeOverride,
  cloneTemporalDebt,
  cloneTimeWaveRecord,
  cloneTurnIntelSnapshot,
  cloneTurnRecord,
  cloneUnit,
  cloneUnits,
} from './clone';
import { runMinorFactionTurn } from './minorAi';
import { planRivalTurn } from './rivalAi';
import type {
  ActionResult,
  BackwardResourceTransferRequest,
  BackwardTransferCostBreakdown,
  BattleInput,
  BattleOverrideRecord,
  BattleRecord,
  CascadeResolutionStepResult,
  CausalDisruption,
  DefenseTier,
  EligibleInterventionTarget,
  FactionId,
  FactionProfileConfig,
  ForwardProjectionRequest,
  GrandfatherParadoxEvent,
  HistoricalActionSpec,
  HistoricalCommandCostBreakdown,
  InterventionCostBreakdown,
  InterventionRipplePreview,
  MajorFactionId,
  MatchStatus,
  NodeRippleDiff,
  PendingCascadeBattle,
  PendingTurnBattle,
  PreparedIntervention,
  ProductionJob,
  RippleBattleChange,
  RippleEconomyBreakdown,
  StrategicConfig,
  StrategicNodeState,
  StrategicState,
  StructureDefinitionConfig,
  StructureTypeId,
  TacticalOutcomeOverride,
  TemporalDebtEntry,
  TemporalInterventionRecord,
  TemporalInterventionRequest,
  TemporalInterventionSuccess,
  TemporalJumpRequest,
  TimeWaveRecord,
  TimelineRippleSummary,
  TurnCommand,
  TurnIntelSnapshot,
  TurnRecord,
  TurnResolutionStepResult,
  TurnRippleTrace,
  UnitArchetypeConfig,
  UnitArchetypeId,
  UnitInstance,
  WaveNodeImpactPreview,
} from './types';

export interface StrategicEngineOptions {
  config?: StrategicConfig;
  seed?: number;
  playerFaction?: MajorFactionId;
}

interface AttackerGroup {
  attackerOwner: FactionId;
  attackerUnits: UnitInstance[];
  injectedUnits: UnitInstance[];
}

interface PendingInterceptSpec {
  interceptId: string;
  edgeLabel: string;
  edge: [string, string];
  attackerOwner: FactionId;
  attackerFromNodeId: string;
  attackerTargetNodeId: string;
  attackerUnits: UnitInstance[];
  defenderOwner: FactionId;
  defenderFromNodeId: string;
  defenderTargetNodeId: string;
  defenderUnits: UnitInstance[];
}

interface ActiveTurnResolution {
  completedTurn: number;
  simState: StrategicState;
  interventionsForTurn: readonly TemporalInterventionRecord[];
  battleOverridesForTurn: readonly BattleOverrideRecord[];
  newBattleOverrides: BattleOverrideRecord[];
  pendingIntercepts: PendingInterceptSpec[];
  activeInterceptSpec: PendingInterceptSpec | null;
  nodeIndex: number;
  nodeGroupsPrepared: boolean;
  remainingGroups: AttackerGroup[];
  currentPendingBattle: PendingTurnBattle | null;
  battles: BattleRecord[];
}

interface ParadoxOrphanRef {
  turn: number;
  interventionId: string;
  consumedUnitId: string;
}

interface ActiveCascadeResolution {
  interventionRecord: TemporalInterventionRecord;
  costBreakdown: InterventionCostBreakdown;
  beforePresent: StrategicState;
  beforeRecords: Map<number, TurnRecord>;
  candidateRecords: Map<number, TurnRecord>;
  simState: StrategicState;
  simTurn: number;
  turnResolution: ActiveTurnResolution | null;
  pendingCascadeBattle: PendingCascadeBattle | null;
  disruptionsByTurn: Map<number, CausalDisruption[]>;
  paradoxOrphans: ParadoxOrphanRef[];
  missingRecallUnitKeys: Set<string>;
  foughtTacticallyKeys: Set<string>;
}

interface InternalTimeWave {
  id: string;
  sourceTurn: number;
  createdAtPresentTurn: number;
  currentCrestTurn: number;
  speedTurnsPerRound: number;
  summaries: string[];
}

interface WaveRoundTask {
  wave: InternalTimeWave;
  startTurn: number;
  targetCrestTurn: number;
  simTurn: number;
  simState: StrategicState;
  beforeRecords: Map<number, TurnRecord>;
  candidateRecords: Map<number, TurnRecord>;
  turnResolution: ActiveTurnResolution | null;
  pendingWaveBattle: PendingTurnBattle | null;
  disruptionsByTurn: Map<number, CausalDisruption[]>;
  paradoxOrphans: ParadoxOrphanRef[];
  missingRecallUnitKeys: Set<string>;
  foughtTacticallyKeys: Set<string>;
}

interface ActiveWaveStepSession {
  presentTurnBattles: BattleRecord[];
  pendingWaves: InternalTimeWave[];
  activeTask: WaveRoundTask | null;
}

export function validateStrategicConfig(config: StrategicConfig): void {
  if (config.nodes.length === 0) {
    throw new Error('StrategicConfig must define at least one node.');
  }

  const nodeIds = new Set<string>();
  for (const node of config.nodes) {
    if (nodeIds.has(node.id)) {
      throw new Error(`Duplicate node id "${node.id}" in StrategicConfig.`);
    }
    nodeIds.add(node.id);
  }

  const adjacency = new Map<string, Set<string>>();
  for (const node of config.nodes) {
    const neighborSet = new Set<string>();
    for (const neighborId of node.neighbors) {
      if (neighborId === node.id) {
        throw new Error(`Node "${node.id}" cannot have a self-loop.`);
      }
      if (!nodeIds.has(neighborId)) {
        throw new Error(
          `Node "${node.id}" references unknown neighbor "${neighborId}".`,
        );
      }
      neighborSet.add(neighborId);
    }
    adjacency.set(node.id, neighborSet);
  }

  for (const node of config.nodes) {
    const neighbors = adjacency.get(node.id);
    if (!neighbors) {
      continue;
    }
    for (const neighborId of neighbors) {
      const reverseNeighbors = adjacency.get(neighborId);
      if (!reverseNeighbors || !reverseNeighbors.has(node.id)) {
        throw new Error(
          `Graph edge between "${node.id}" and "${neighborId}" must be symmetric.`,
        );
      }
    }
  }

  const startNode = config.nodes[0];
  if (!startNode) {
    return;
  }
  const visited = new Set<string>([startNode.id]);
  const queue: string[] = [startNode.id];
  while (queue.length > 0) {
    const current = queue.shift();
    if (!current) {
      continue;
    }
    const neighbors = adjacency.get(current);
    if (!neighbors) {
      continue;
    }
    for (const neighborId of neighbors) {
      if (!visited.has(neighborId)) {
        visited.add(neighborId);
        queue.push(neighborId);
      }
    }
  }

  if (visited.size !== config.nodes.length) {
    throw new Error(
      `Strategic graph must be connected (visited ${visited.size} of ${config.nodes.length} nodes).`,
    );
  }
}

function getUnitMetalCost(arch: UnitArchetypeConfig): number {
  return arch.metalCost ?? arch.alloyCost;
}

function getUnitCrystalCost(arch: UnitArchetypeConfig): number {
  return arch.crystalCost ?? 0;
}

function getStructureDefinitions(
  config: StrategicConfig,
): Record<StructureTypeId, StructureDefinitionConfig> {
  return (
    config.structureDefinitions ??
    DEFAULT_STRATEGIC_CONFIG.structureDefinitions ??
    DEFAULT_STRUCTURES
  );
}

function syncEconomyMirrors(state: StrategicState): void {
  state.alloy = state.metal;
  state.rivalAlloy = state.rivalMetal;
  state.chronoCharge = state.chronium;
}

function recomputeNodeDerivedStats(
  node: StrategicNodeState,
  config: StrategicConfig,
): void {
  const defs = getStructureDefinitions(config);
  let metalBonus = 0;
  let crystalBonus = 0;
  let defenseBonus = 0;
  for (const sId of node.structures) {
    const def = defs[sId];
    if (!def) continue;
    metalBonus += def.metalIncomeBonus ?? 0;
    crystalBonus += def.crystalIncomeBonus ?? 0;
    defenseBonus += def.defenseTierBonus ?? 0;
  }
  node.metalIncome = node.baseMetalIncome + metalBonus;
  node.alloyIncome = node.metalIncome;
  node.crystalIncome = node.baseCrystalIncome + crystalBonus;
  const baseTier = node.baseDefenseTier ?? node.defenseTier;
  node.baseDefenseTier = baseTier;
  node.defenseTier = Math.min(
    config.maxDefenseTier,
    baseTier + defenseBonus,
  ) as DefenseTier;
  node.isChronoRelay = node.structures.includes('time_gate');
  node.hasChronoscope = node.structures.includes('chronoscope');
}

function createInitialState(
  config: StrategicConfig,
  seed: number,
  playerFaction: MajorFactionId,
): StrategicState {
  let nextUnitSeq = 1;
  const nodes: Record<string, StrategicNodeState> = {};
  const nodeOrder: string[] = [];
  const profile = config.factionProfiles?.[playerFaction];

  for (const nodeCfg of config.nodes) {
    const useVanguardHome =
      playerFaction === 'vanguard' &&
      nodeCfg.owner === 'player' &&
      Boolean(nodeCfg.isHomeworld) &&
      profile !== undefined;

    const initialArchetypes = useVanguardHome
      ? profile.initialHomeFleet
      : nodeCfg.initialFleet;
    const nodeName = useVanguardHome ? profile.homeworldName : nodeCfg.name;

    const fleet: UnitInstance[] = [];
    for (const archetypeId of initialArchetypes) {
      const arch = config.unitArchetypes[archetypeId];
      const unitId = `unit_${nextUnitSeq}`;
      fleet.push({
        id: unitId,
        archetype: arch.id,
        owner: nodeCfg.owner,
        power: arch.power,
        mass: arch.mass,
        createdTurn: 1,
        movedThisTurn: false,
        unmoored: false,
        lineageRootId: unitId,
      });
      nextUnitSeq += 1;
    }

    const structures: StructureTypeId[] = [...(nodeCfg.initialStructures ?? [])];
    if (nodeCfg.isChronoRelay && !structures.includes('time_gate')) {
      structures.push('time_gate');
    }
    const baseMetalIncome = nodeCfg.metalIncome ?? nodeCfg.alloyIncome;
    const baseCrystalIncome = nodeCfg.crystalIncome ?? 0;

    const nodeState: StrategicNodeState = {
      id: nodeCfg.id,
      name: nodeName,
      neighbors: [...nodeCfg.neighbors],
      owner: nodeCfg.owner,
      isHomeworld: Boolean(nodeCfg.isHomeworld),
      isChronoRelay: Boolean(nodeCfg.isChronoRelay),
      isAnchored: false,
      paradoxStunTurns: 0,
      baseDefenseTier: nodeCfg.defenseTier,
      defenseTier: nodeCfg.defenseTier,
      baseMetalIncome,
      baseCrystalIncome,
      metalIncome: baseMetalIncome,
      crystalIncome: baseCrystalIncome,
      alloyIncome: baseMetalIncome,
      chronoIncome: nodeCfg.chronoIncome,
      structures,
      fleet,
      productionQueue: [],
      minorTurnsHeld: 0,
    };
    recomputeNodeDerivedStats(nodeState, config);
    nodeState.activeTurrets = nodeState.defenseTier;
    nodes[nodeCfg.id] = nodeState;
    nodeOrder.push(nodeCfg.id);
  }

  // Respect legacy spreads `{ ...DEFAULT_STRATEGIC_CONFIG, startingAlloy: X }` cleanly.
  const startingMetal =
    config.startingMetal !== undefined &&
    !(
      config.startingAlloy !== DEFAULT_STRATEGIC_CONFIG.startingAlloy &&
      config.startingMetal === DEFAULT_STRATEGIC_CONFIG.startingMetal
    )
      ? config.startingMetal
      : config.startingAlloy;

  const startingRivalAlloyFallback = config.startingRivalAlloy ?? startingMetal;
  const startingRivalMetal =
    config.startingRivalMetal !== undefined &&
    !(
      config.startingRivalAlloy !==
        DEFAULT_STRATEGIC_CONFIG.startingRivalAlloy &&
      config.startingRivalMetal === DEFAULT_STRATEGIC_CONFIG.startingRivalMetal
    )
      ? config.startingRivalMetal
      : startingRivalAlloyFallback;

  const startingChronium =
    config.startingChronium !== undefined &&
    !(
      config.startingChronoCharge !==
        DEFAULT_STRATEGIC_CONFIG.startingChronoCharge &&
      config.startingChronium === DEFAULT_STRATEGIC_CONFIG.startingChronium
    )
      ? config.startingChronium
      : config.startingChronoCharge;

  const startingCrystal = config.startingCrystal ?? 0;
  const startingRivalCrystal = config.startingRivalCrystal ?? 0;

  const state: StrategicState = {
    turn: 1,
    playerFaction,
    alloy: startingMetal,
    metal: startingMetal,
    crystal: startingCrystal,
    rivalAlloy: startingRivalMetal,
    rivalMetal: startingRivalMetal,
    rivalCrystal: startingRivalCrystal,
    chronoCharge: startingChronium,
    chronium: startingChronium,
    chronoIncomePenaltyTurns: 0,
    temporalDebts: [],
    matchStatus: 'ongoing',
    nodes,
    nodeOrder,
    pendingAttacks: [],
    rngState: normalizeSeed(seed),
    nextUnitSeq,
    nextOrderSeq: 1,
  };
  syncTemporalReachBonus(state, config);
  syncEconomyMirrors(state);
  return state;
}

function applyCommandToState(
  state: StrategicState,
  command: TurnCommand,
  config: StrategicConfig,
): ActionResult<{
  spawnedUnit?: UnitInstance;
  queuedJob?: ProductionJob;
  borrowedDebt?: TemporalDebtEntry;
}> {
  const profile = config.factionProfiles?.[state.playerFaction];

  switch (command.type) {
    case 'produce_unit': {
      const node = state.nodes[command.nodeId];
      if (!node) {
        return {
          ok: false,
          error: 'NODE_NOT_FOUND',
          message: `Node "${command.nodeId}" does not exist.`,
        };
      }
      if (node.owner !== 'player') {
        return {
          ok: false,
          error: 'NOT_PLAYER_NODE',
          message: `Node "${command.nodeId}" is not owned by the player.`,
        };
      }
      if (profile && !profile.buildableArchetypes.includes(command.archetype)) {
        return {
          ok: false,
          error: 'INVALID_ARCHETYPE_FOR_FACTION',
          message: `${profile.name} cannot manufacture ${command.archetype}.`,
        };
      }
      if (node.productionQueue.length >= config.maxProductionQueuePerNode) {
        return {
          ok: false,
          error: 'PRODUCTION_QUEUE_FULL',
          message: `${node.name} production queue is full (${config.maxProductionQueuePerNode} max).`,
        };
      }
      const arch = config.unitArchetypes[command.archetype];
      const metalCost = getUnitMetalCost(arch);
      const crystalCost = getUnitCrystalCost(arch);
      if (state.metal < metalCost) {
        return {
          ok: false,
          error: 'INSUFFICIENT_ALLOY',
          message: `Need ${metalCost} Metal to produce ${arch.name}, have ${state.metal}.`,
        };
      }
      if (state.crystal < crystalCost) {
        return {
          ok: false,
          error: 'INSUFFICIENT_CRYSTAL',
          message: `Need ${crystalCost} Crystal to produce ${arch.name}, have ${state.crystal}.`,
        };
      }

      state.metal -= metalCost;
      state.crystal -= crystalCost;
      syncEconomyMirrors(state);
      const histId = command.historicalCommandId;
      if (arch.buildTurns <= 0) {
        const spawnedId = histId
          ? `unit_${histId}`
          : `unit_${state.nextUnitSeq}`;
        if (!histId) {
          state.nextUnitSeq += 1;
        }
        const unit: UnitInstance = {
          id: spawnedId,
          archetype: arch.id,
          owner: 'player',
          power: arch.power,
          mass: arch.mass,
          createdTurn: state.turn,
          movedThisTurn: false,
          unmoored: false,
          lineageRootId: spawnedId,
        };
        node.fleet.push(unit);
        return { ok: true, spawnedUnit: cloneUnit(unit) };
      }

      const jobId = histId ? `job_${histId}` : `job_${state.nextOrderSeq}`;
      if (!histId) {
        state.nextOrderSeq += 1;
      }
      const job: ProductionJob = {
        id: jobId,
        kind: 'unit',
        archetype: arch.id,
        owner: 'player',
        turnsRemaining: arch.buildTurns,
        totalTurns: arch.buildTurns,
        costPaid: metalCost,
        metalCostPaid: metalCost,
        crystalCostPaid: crystalCost,
        ...(histId ? { resultUnitId: `unit_${histId}` } : {}),
      };
      node.productionQueue.push(job);
      return { ok: true, queuedJob: cloneProductionJob(job) };
    }

    case 'produce_structure': {
      const node = state.nodes[command.nodeId];
      if (!node) {
        return {
          ok: false,
          error: 'NODE_NOT_FOUND',
          message: `Node "${command.nodeId}" does not exist.`,
        };
      }
      if (node.owner !== 'player') {
        return {
          ok: false,
          error: 'NOT_PLAYER_NODE',
          message: `Node "${command.nodeId}" is not owned by the player.`,
        };
      }
      if (node.productionQueue.length >= config.maxProductionQueuePerNode) {
        return {
          ok: false,
          error: 'PRODUCTION_QUEUE_FULL',
          message: `${node.name} production queue is full (${config.maxProductionQueuePerNode} max).`,
        };
      }

      const defs = getStructureDefinitions(config);
      const def = defs[command.structureId];
      if (!def) {
        return {
          ok: false,
          error: 'STRUCTURE_LIMIT_REACHED',
          message: `Unknown structure "${command.structureId}".`,
        };
      }
      if (
        def.requiresTimeGate &&
        !node.structures.includes('time_gate') &&
        !node.isChronoRelay
      ) {
        return {
          ok: false,
          error: 'TIME_GATE_REQUIRED',
          message: `${def.name} requires a completed Time Gate at ${node.name}.`,
        };
      }

      const builtCount = node.structures.filter((s) => s === def.id).length;
      const queuedCount = node.productionQueue.filter(
        (j) => j.kind === 'structure' && j.structureId === def.id,
      ).length;
      if (builtCount + queuedCount >= def.maxPerNode) {
        return {
          ok: false,
          error: 'STRUCTURE_LIMIT_REACHED',
          message: `${node.name} has reached the limit of ${def.maxPerNode} ${def.name}(s).`,
        };
      }

      if (state.metal < def.metalCost) {
        return {
          ok: false,
          error: 'INSUFFICIENT_ALLOY',
          message: `Need ${def.metalCost} Metal to construct ${def.name}, have ${state.metal}.`,
        };
      }
      if (state.crystal < def.crystalCost) {
        return {
          ok: false,
          error: 'INSUFFICIENT_CRYSTAL',
          message: `Need ${def.crystalCost} Crystal to construct ${def.name}, have ${state.crystal}.`,
        };
      }

      state.metal -= def.metalCost;
      state.crystal -= def.crystalCost;
      syncEconomyMirrors(state);

      if (def.buildTurns <= 0) {
        node.structures.push(def.id);
        recomputeNodeDerivedStats(node, config);
        syncTemporalReachBonus(state, config);
        return { ok: true };
      }

      const histId = command.historicalCommandId;
      const jobId = histId ? `job_${histId}` : `job_${state.nextOrderSeq}`;
      if (!histId) {
        state.nextOrderSeq += 1;
      }
      const job: ProductionJob = {
        id: jobId,
        kind: 'structure',
        structureId: def.id,
        owner: 'player',
        turnsRemaining: def.buildTurns,
        totalTurns: def.buildTurns,
        costPaid: def.metalCost,
        metalCostPaid: def.metalCost,
        crystalCostPaid: def.crystalCost,
      };
      node.productionQueue.push(job);
      return { ok: true, queuedJob: cloneProductionJob(job) };
    }

    case 'cancel_production': {
      const node = state.nodes[command.nodeId];
      if (!node) {
        return {
          ok: false,
          error: 'NODE_NOT_FOUND',
          message: `Node "${command.nodeId}" does not exist.`,
        };
      }
      if (node.owner !== 'player') {
        return {
          ok: false,
          error: 'NOT_PLAYER_NODE',
          message: `Node "${command.nodeId}" is not owned by the player.`,
        };
      }
      const idx = node.productionQueue.findIndex((j) => j.id === command.jobId);
      if (idx === -1) {
        return {
          ok: false,
          error: 'PRODUCTION_JOB_NOT_FOUND',
          message: `Production job "${command.jobId}" was not found at ${node.name}.`,
        };
      }
      const [removed] = node.productionQueue.splice(idx, 1);
      if (removed) {
        state.metal += removed.metalCostPaid ?? removed.costPaid;
        state.crystal += removed.crystalCostPaid ?? 0;
        syncEconomyMirrors(state);
      }
      return { ok: true };
    }

    case 'dispatch_fleet': {
      const fromNode = state.nodes[command.fromNodeId];
      const toNode = state.nodes[command.toNodeId];
      if (!fromNode || !toNode) {
        return {
          ok: false,
          error: 'NODE_NOT_FOUND',
          message: `Invalid route "${command.fromNodeId}" -> "${command.toNodeId}".`,
        };
      }
      if (fromNode.owner !== 'player') {
        return {
          ok: false,
          error: 'NOT_PLAYER_NODE',
          message: `Origin node "${command.fromNodeId}" is not owned by the player.`,
        };
      }
      if (!fromNode.neighbors.includes(toNode.id)) {
        return {
          ok: false,
          error: 'NOT_ADJACENT',
          message: `Node "${toNode.id}" is not adjacent to "${fromNode.id}".`,
        };
      }
      if (command.unitIds.length === 0) {
        return {
          ok: false,
          error: 'INVALID_UNIT_SELECTION',
          message: 'Must select at least one unit to dispatch.',
        };
      }

      const uniqueIds = new Set(command.unitIds);
      if (uniqueIds.size !== command.unitIds.length) {
        return {
          ok: false,
          error: 'INVALID_UNIT_SELECTION',
          message: 'Duplicate unit IDs in fleet dispatch.',
        };
      }

      const movingUnits: UnitInstance[] = [];
      for (const unitId of command.unitIds) {
        const found = fromNode.fleet.find(
          (unit) => unit.id === unitId && unit.owner === 'player',
        );
        if (!found) {
          return {
            ok: false,
            error: 'INVALID_UNIT_SELECTION',
            message: `Unit "${unitId}" is not stationed at "${fromNode.id}".`,
          };
        }
        if (found.movedThisTurn) {
          return {
            ok: false,
            error: 'UNIT_ALREADY_MOVED',
            message: `Unit "${unitId}" has already moved this turn.`,
          };
        }
        movingUnits.push(found);
      }

      fromNode.fleet = fromNode.fleet.filter((unit) => !uniqueIds.has(unit.id));
      for (const unit of movingUnits) {
        unit.movedThisTurn = true;
      }

      if (toNode.owner === 'player') {
        toNode.fleet.push(...movingUnits);
      } else {
        state.pendingAttacks.push({
          id: `order_${state.nextOrderSeq}`,
          fromNodeId: fromNode.id,
          targetNodeId: toNode.id,
          attackerOwner: 'player',
          units: movingUnits,
        });
        state.nextOrderSeq += 1;
      }

      return { ok: true };
    }

    case 'deploy_anchor': {
      if (profile && !profile.canDeployChronalAnchor) {
        return {
          ok: false,
          error: 'FACTION_ABILITY_LOCKED',
          message: `${profile.name} cannot deploy Chronal Anchors.`,
        };
      }
      const node = state.nodes[command.nodeId];
      if (!node) {
        return {
          ok: false,
          error: 'NODE_NOT_FOUND',
          message: `Node "${command.nodeId}" does not exist.`,
        };
      }
      if (node.owner !== 'player') {
        return {
          ok: false,
          error: 'NOT_PLAYER_NODE',
          message: `Node "${node.name}" is not owned by the player.`,
        };
      }
      if (node.isAnchored) {
        return {
          ok: false,
          error: 'NODE_ALREADY_ANCHORED',
          message: `${node.name} already has an active Chronal Anchor.`,
        };
      }
      if (state.metal < command.alloyCost) {
        return {
          ok: false,
          error: 'INSUFFICIENT_ALLOY',
          message: `Need ${command.alloyCost} Metal to deploy Chronal Anchor, have ${state.metal}.`,
        };
      }
      if (state.chronium < command.chronoCost) {
        return {
          ok: false,
          error: 'INSUFFICIENT_CHRONO_CHARGE',
          message: `Need ${command.chronoCost} Chronium to deploy Chronal Anchor, have ${state.chronium}.`,
        };
      }

      state.metal -= command.alloyCost;
      state.chronium -= command.chronoCost;
      syncEconomyMirrors(state);
      node.isAnchored = true;
      return { ok: true };
    }

    case 'borrow_from_future': {
      if (profile && !profile.canBorrowFromFuture) {
        return {
          ok: false,
          error: 'FACTION_ABILITY_LOCKED',
          message: `${profile.name} cannot borrow units from the future.`,
        };
      }
      const node = state.nodes[command.nodeId];
      if (!node) {
        return {
          ok: false,
          error: 'NODE_NOT_FOUND',
          message: `Node "${command.nodeId}" does not exist.`,
        };
      }
      if (node.owner !== 'player') {
        return {
          ok: false,
          error: 'NOT_PLAYER_NODE',
          message: `Node "${node.name}" is not owned by the player.`,
        };
      }
      if (profile && !profile.borrowableArchetypes.includes(command.archetype)) {
        return {
          ok: false,
          error: 'INVALID_ARCHETYPE_FOR_FACTION',
          message: `${profile.name} cannot borrow ${command.archetype}.`,
        };
      }

      const maxDebts = config.maxActiveTemporalDebts ?? 3;
      const activeCount = state.temporalDebts.filter(
        (d) => d.status === 'active',
      ).length;
      if (activeCount >= maxDebts) {
        return {
          ok: false,
          error: 'MAX_TEMPORAL_DEBTS_REACHED',
          message: `Maximum active Temporal Debts (${maxDebts}) reached. Repay a debt before borrowing again.`,
        };
      }

      const arch = config.unitArchetypes[command.archetype];
      const borrowCost = arch.borrowChronoCost ?? Math.max(4, arch.mass * 4);
      if (state.chronium < borrowCost) {
        return {
          ok: false,
          error: 'INSUFFICIENT_CHRONO_CHARGE',
          message: `Need ${borrowCost} Chronium to borrow ${arch.name}, have ${state.chronium}.`,
        };
      }

      state.chronium -= borrowCost;
      syncEconomyMirrors(state);
      const debtId = `debt_${state.nextOrderSeq}`;
      state.nextOrderSeq += 1;
      const unitId = `unit_${state.nextUnitSeq}`;
      state.nextUnitSeq += 1;

      const unit: UnitInstance = {
        id: unitId,
        archetype: arch.id,
        owner: 'player',
        power: arch.power,
        mass: arch.mass,
        createdTurn: state.turn,
        movedThisTurn: false,
        unmoored: false,
        isBorrowed: true,
        borrowedDebtId: debtId,
        lineageRootId: unitId,
      };
      node.fleet.push(unit);

      const repaymentTurns = config.debtRepaymentTurns ?? 3;
      const debt: TemporalDebtEntry = {
        id: debtId,
        archetype: arch.id,
        borrowedUnitId: unitId,
        originNodeId: node.id,
        borrowedTurn: state.turn,
        dueTurn: state.turn + repaymentTurns,
        chronoCostPaid: borrowCost,
        status: 'active',
      };
      state.temporalDebts.push(debt);

      return {
        ok: true,
        spawnedUnit: cloneUnit(unit),
        borrowedDebt: cloneTemporalDebt(debt),
      };
    }

    case 'repay_temporal_debt': {
      const debt = state.temporalDebts.find(
        (d) => d.id === command.debtId && d.status === 'active',
      );
      if (!debt) {
        return {
          ok: false,
          error: 'DEBT_NOT_FOUND',
          message: `Active Temporal Debt "${command.debtId}" was not found.`,
        };
      }

      let foundNode: StrategicNodeState | undefined;
      let foundUnit: UnitInstance | undefined;
      for (const nodeId of state.nodeOrder) {
        const node = state.nodes[nodeId];
        if (!node || node.owner !== 'player') continue;
        const unit = node.fleet.find(
          (u) => u.id === command.unitId && u.owner === 'player',
        );
        if (unit) {
          foundNode = node;
          foundUnit = unit;
          break;
        }
      }

      if (!foundNode || !foundUnit || foundUnit.archetype !== debt.archetype) {
        return {
          ok: false,
          error: 'INVALID_UNIT_SELECTION',
          message: `Repayment requires a stationed player ${debt.archetype} unit.`,
        };
      }
      if (foundUnit.isBorrowed) {
        return {
          ok: false,
          error: 'CANNOT_REPAY_WITH_BORROWED_UNIT',
          message: 'Cannot repay a Temporal Debt using a borrowed future unit.',
        };
      }
      if (foundUnit.movedThisTurn) {
        return {
          ok: false,
          error: 'UNIT_ALREADY_MOVED',
          message: `Unit "${foundUnit.id}" already moved this turn and cannot be surrendered for repayment.`,
        };
      }
      if (foundUnit.unmoored) {
        return {
          ok: false,
          error: 'UNIT_UNMOORED',
          message: `Unit "${foundUnit.id}" is Chronally Unmoored and cannot settle a Temporal Debt.`,
        };
      }

      foundNode.fleet = foundNode.fleet.filter((u) => u.id !== foundUnit!.id);
      debt.status = 'repaid';
      return { ok: true };
    }

    case 'temporal_departure': {
      if (state.chronium < command.chronoCost) {
        return {
          ok: false,
          error: 'INSUFFICIENT_CHRONO_CHARGE',
          message: `Need ${command.chronoCost} Chronium for departure, have ${state.chronium}.`,
        };
      }

      const departingSet = new Set(command.consumedUnitIds);
      if (
        command.consumedUnitIds.length === 0 ||
        departingSet.size !== command.consumedUnitIds.length
      ) {
        return {
          ok: false,
          error: 'INVALID_UNIT_SELECTION',
          message: 'Invalid departing unit list.',
        };
      }

      const locatedIds = new Set<string>();
      for (const nodeId of state.nodeOrder) {
        const node = state.nodes[nodeId];
        if (!node || node.owner !== 'player') {
          continue;
        }
        for (const unit of node.fleet) {
          if (unit.owner === 'player' && departingSet.has(unit.id)) {
            if (unit.movedThisTurn) {
              return {
                ok: false,
                error: 'UNIT_ALREADY_MOVED',
                message: `Unit "${unit.id}" already moved this turn and cannot jump.`,
              };
            }
            if (unit.unmoored) {
              return {
                ok: false,
                error: 'UNIT_UNMOORED',
                message: `Unit "${unit.id}" is Chronally Unmoored and cannot time-jump until stabilized.`,
              };
            }
            locatedIds.add(unit.id);
          }
        }
      }

      if (locatedIds.size !== departingSet.size) {
        return {
          ok: false,
          error: 'INVALID_UNIT_SELECTION',
          message: 'One or more departing units are not available in player fleets.',
        };
      }

      state.chronium -= command.chronoCost;
      syncEconomyMirrors(state);
      for (const nodeId of state.nodeOrder) {
        const node = state.nodes[nodeId];
        if (!node || node.owner !== 'player') {
          continue;
        }
        node.fleet = node.fleet.filter((unit) => !departingSet.has(unit.id));
      }

      return { ok: true };
    }

    case 'upgrade_chronoscope': {
      const node = state.nodes[command.nodeId];
      if (!node) {
        return {
          ok: false,
          error: 'NODE_NOT_FOUND',
          message: `Node "${command.nodeId}" does not exist.`,
        };
      }
      if (node.owner !== 'player') {
        return {
          ok: false,
          error: 'NOT_PLAYER_NODE',
          message: `Node "${node.name}" is not owned by the player.`,
        };
      }
      if (!node.isChronoRelay) {
        return {
          ok: false,
          error: 'NOT_CHRONO_RELAY',
          message: `Chronoscopes can only be constructed at Chrono Relay nodes.`,
        };
      }
      if (node.hasChronoscope) {
        return {
          ok: false,
          error: 'CHRONOSCOPE_ALREADY_BUILT',
          message: `${node.name} already houses an active Deep-Time Chronoscope.`,
        };
      }
      if (state.metal < command.alloyCost) {
        return {
          ok: false,
          error: 'INSUFFICIENT_ALLOY',
          message: `Need ${command.alloyCost} Metal to build Chronoscope, have ${state.metal}.`,
        };
      }
      if (state.chronium < command.chronoCost) {
        return {
          ok: false,
          error: 'INSUFFICIENT_CHRONO_CHARGE',
          message: `Need ${command.chronoCost} Chronium to build Chronoscope, have ${state.chronium}.`,
        };
      }

      state.metal -= command.alloyCost;
      state.chronium -= command.chronoCost;
      if (!node.structures.includes('chronoscope')) {
        node.structures.push('chronoscope');
      }
      recomputeNodeDerivedStats(node, config);
      syncTemporalReachBonus(state, config);
      syncEconomyMirrors(state);
      return { ok: true };
    }

    case 'temporal_edit_cost': {
      if (state.chronium < command.chronoCost) {
        return {
          ok: false,
          error: 'INSUFFICIENT_CHRONO_CHARGE',
          message: `Need ${command.chronoCost} Chronium for temporal edit, have ${state.chronium}.`,
        };
      }
      state.chronium -= command.chronoCost;
      syncEconomyMirrors(state);
      return { ok: true };
    }

    case 'temporal_recall_departure': {
      const node = state.nodes[command.nodeId];
      if (!node) {
        return {
          ok: false,
          error: 'NODE_NOT_FOUND',
          message: `Relay node "${command.nodeId}" does not exist.`,
        };
      }
      if (node.owner !== 'player') {
        return {
          ok: false,
          error: 'NOT_PLAYER_NODE',
          message: `${node.name} must be player-controlled to project units forward.`,
        };
      }
      if (!node.structures.includes('time_gate') && !node.isChronoRelay) {
        return {
          ok: false,
          error: 'TIME_GATE_REQUIRED',
          message: `${node.name} requires an active Time Gate to project units forward.`,
        };
      }
      const recallSet = new Set(command.unitIds);
      const foundCount = node.fleet.filter(
        (u) =>
          u.owner === 'player' &&
          recallSet.has(u.id) &&
          !u.movedThisTurn &&
          !u.unmoored,
      ).length;
      if (foundCount !== recallSet.size) {
        return {
          ok: false,
          error: 'INVALID_UNIT_SELECTION',
          message: 'One or more projecting units were not idle and stationed at the Time Gate.',
        };
      }
      node.fleet = node.fleet.filter((u) => !recallSet.has(u.id));
      return { ok: true };
    }

    case 'temporal_recall_arrival': {
      if (!command.paidInPresent) {
        if (state.chronium < command.chronoCost) {
          return {
            ok: false,
            error: 'INSUFFICIENT_CHRONO_CHARGE',
            message: `Need ${command.chronoCost} Chronium for forward recall, have ${state.chronium}.`,
          };
        }
        state.chronium -= command.chronoCost;
        syncEconomyMirrors(state);
      }
      const arrivalNode = findPlayerArrivalNode(state, command.fallbackNodeId);
      if (!arrivalNode) {
        return {
          ok: false,
          error: 'NOT_PLAYER_NODE',
          message: 'No player-controlled node available to receive recalled units.',
        };
      }
      const existingIds = new Set<string>();
      for (const nId of state.nodeOrder) {
        const n = state.nodes[nId];
        if (!n) continue;
        for (const u of n.fleet) existingIds.add(u.id);
      }
      for (const atk of state.pendingAttacks) {
        for (const u of atk.units) existingIds.add(u.id);
      }
      for (const rawUnit of command.recalledUnits) {
        if (existingIds.has(rawUnit.id)) continue;
        const arrived = cloneUnit(rawUnit);
        delete arrived.chronalDriftTurns;
        arrived.movedThisTurn = true;
        recomputeUnitEffectivePower(arrived, config);
        arrivalNode.fleet.push(arrived);
      }
      return { ok: true };
    }

    case 'temporal_resource_departure': {
      if (state.metal < command.metalSent) {
        return {
          ok: false,
          error: 'INSUFFICIENT_ALLOY',
          message: `Need ${command.metalSent} Metal for backward resource transfer, have ${state.metal}.`,
        };
      }
      if (state.crystal < command.crystalSent) {
        return {
          ok: false,
          error: 'INSUFFICIENT_CRYSTAL',
          message: `Need ${command.crystalSent} Crystal for backward resource transfer, have ${state.crystal}.`,
        };
      }
      if (state.chronium < command.chronoCost) {
        return {
          ok: false,
          error: 'INSUFFICIENT_CHRONO_CHARGE',
          message: `Need ${command.chronoCost} Chronium for backward resource transfer, have ${state.chronium}.`,
        };
      }
      state.metal -= command.metalSent;
      state.crystal -= command.crystalSent;
      state.chronium -= command.chronoCost;
      syncEconomyMirrors(state);
      return { ok: true };
    }

    case 'temporal_resource_arrival': {
      state.metal += command.metalReceived;
      state.crystal += command.crystalReceived;
      syncEconomyMirrors(state);
      return { ok: true };
    }
  }
}

function recomputeUnitEffectivePower(
  unit: UnitInstance,
  config: StrategicConfig,
): void {
  const basePower = config.unitArchetypes[unit.archetype].power;
  const hpMult = unit.hpRatio ?? 1;
  const unmooredMult = unit.unmoored
    ? (config.unmooredStatMultiplier ?? 0.65)
    : 1;
  const maxStacks = config.maxChronalDriftStacks ?? 4;
  const driftStacks = Math.min(
    maxStacks,
    Math.max(0, unit.chronalDriftTurns ?? 0),
  );
  const driftPenalty =
    driftStacks * (config.chronalDriftPenaltyPerTurn ?? 0.1);
  const driftMult = Math.max(0.2, 1 - driftPenalty);
  unit.power = Math.max(
    1,
    Math.round(basePower * hpMult * unmooredMult * driftMult),
  );
}

function syncTemporalReachBonus(
  state: StrategicState,
  config: StrategicConfig,
): void {
  const perNode =
    getStructureDefinitions(config).chronoscope?.temporalReachBonus ??
    config.chronoscopeReachBonus ??
    4;
  let count = 0;
  for (const nodeId of state.nodeOrder) {
    const node = state.nodes[nodeId];
    if (node && node.owner === 'player' && node.hasChronoscope) {
      count += 1;
    }
  }
  const bonus = count * perNode;
  if (bonus > 0) {
    state.temporalReachBonus = bonus;
  } else if (state.temporalReachBonus !== undefined) {
    delete state.temporalReachBonus;
  }
}

function findPlayerArrivalNode(
  state: StrategicState,
  preferredNodeId: string,
): StrategicNodeState | undefined {
  const preferred = state.nodes[preferredNodeId];
  if (preferred && preferred.owner === 'player') {
    return preferred;
  }
  for (const nodeId of state.nodeOrder) {
    const node = state.nodes[nodeId];
    if (node && node.owner === 'player' && node.isHomeworld) {
      return node;
    }
  }
  for (const nodeId of state.nodeOrder) {
    const node = state.nodes[nodeId];
    if (node && node.owner === 'player') {
      return node;
    }
  }
  return undefined;
}

function applyReinforceInterventionsForTurn(
  state: StrategicState,
  interventions: readonly TemporalInterventionRecord[],
): void {
  for (const intervention of interventions) {
    if (intervention.kind !== 'reinforce') continue;
    const node = state.nodes[intervention.targetNodeId];
    if (node && node.owner === 'player') {
      const existingIds = new Set(node.fleet.map((u) => u.id));
      for (const injected of intervention.injectedUnits) {
        if (!existingIds.has(injected.id)) {
          node.fleet.push(cloneUnit(injected));
          existingIds.add(injected.id);
        }
      }
    }
  }
}

function markInjectedUnitUnmoored(
  state: StrategicState,
  injectedUnitId: string,
  config: StrategicConfig,
): void {
  const applyDebuff = (unit: UnitInstance) => {
    if (unit.id === injectedUnitId) {
      unit.unmoored = true;
      recomputeUnitEffectivePower(unit, config);
    }
  };

  for (const nodeId of state.nodeOrder) {
    const node = state.nodes[nodeId];
    if (!node) continue;
    for (const unit of node.fleet) {
      applyDebuff(unit);
    }
  }
  for (const atk of state.pendingAttacks) {
    for (const unit of atk.units) {
      applyDebuff(unit);
    }
  }
}

function applyDownstreamCommandsForTurn(
  state: StrategicState,
  commands: readonly TurnCommand[],
  turn: number,
  config: StrategicConfig,
  missingRecallUnitKeys?: Set<string>,
): {
  keptCommands: TurnCommand[];
  disruptions: CausalDisruption[];
  orphans: ParadoxOrphanRef[];
} {
  const keptCommands: TurnCommand[] = [];
  const disruptions: CausalDisruption[] = [];
  const orphans: ParadoxOrphanRef[] = [];

  for (const cmd of commands) {
    if (
      cmd.type === 'produce_unit' ||
      cmd.type === 'produce_structure' ||
      cmd.type === 'cancel_production' ||
      cmd.type === 'deploy_anchor' ||
      cmd.type === 'upgrade_chronoscope' ||
      cmd.type === 'borrow_from_future'
    ) {
      const res = applyCommandToState(state, cmd, config);
      if (res.ok) {
        keptCommands.push(cloneCommand(cmd));
      } else {
        disruptions.push({
          turn,
          commandType: cmd.type,
          nodeId: cmd.nodeId,
          status: 'skipped',
          reason: res.message,
        });
      }
      continue;
    }

    if (cmd.type === 'temporal_edit_cost') {
      if (state.chronium < cmd.chronoCost) {
        disruptions.push({
          turn,
          commandType: cmd.type,
          status: 'clamped',
          reason: `Chronium shortfall for historical edit on Turn ${turn} (${state.chronium} < ${cmd.chronoCost}); clamped to 0.`,
        });
        state.chronium = 0;
      } else {
        state.chronium -= cmd.chronoCost;
      }
      syncEconomyMirrors(state);
      keptCommands.push(cloneCommand(cmd));
      continue;
    }

    if (cmd.type === 'temporal_recall_departure') {
      const node = state.nodes[cmd.nodeId];
      if (
        !node ||
        node.owner !== 'player' ||
        (!node.structures.includes('time_gate') && !node.isChronoRelay)
      ) {
        for (const uid of cmd.unitIds) {
          missingRecallUnitKeys?.add(`${cmd.recallId}:${uid}`);
        }
        disruptions.push({
          turn,
          commandType: cmd.type,
          nodeId: cmd.nodeId,
          status: 'skipped',
          reason: `Time Gate "${cmd.nodeId}" was no longer active/player-controlled on Turn ${turn}.`,
        });
        continue;
      }
      const recallSet = new Set(cmd.unitIds);
      const departedIds = new Set<string>();
      for (const u of node.fleet) {
        if (
          u.owner === 'player' &&
          recallSet.has(u.id) &&
          !u.movedThisTurn &&
          !u.unmoored
        ) {
          departedIds.add(u.id);
        }
      }
      node.fleet = node.fleet.filter((u) => !departedIds.has(u.id));
      for (const uid of cmd.unitIds) {
        if (!departedIds.has(uid)) {
          missingRecallUnitKeys?.add(`${cmd.recallId}:${uid}`);
        }
      }
      if (departedIds.size < cmd.unitIds.length) {
        disruptions.push({
          turn,
          commandType: cmd.type,
          nodeId: cmd.nodeId,
          status: departedIds.size > 0 ? 'clamped' : 'skipped',
          reason: `Recalled ${departedIds.size} of ${cmd.unitIds.length} unit(s) from ${node.name} on Turn ${turn}.`,
        });
      }
      keptCommands.push(cloneCommand(cmd));
      continue;
    }

    if (cmd.type === 'temporal_recall_arrival') {
      if (!cmd.paidInPresent) {
        if (state.chronium < cmd.chronoCost) {
          disruptions.push({
            turn,
            commandType: cmd.type,
            nodeId: cmd.fallbackNodeId,
            status: 'clamped',
            reason: `Chronium shortfall for forward recall on Turn ${turn}; clamped to 0.`,
          });
          state.chronium = 0;
        } else {
          state.chronium -= cmd.chronoCost;
        }
        syncEconomyMirrors(state);
      }
      const arrivalNode = findPlayerArrivalNode(state, cmd.fallbackNodeId);
      if (arrivalNode) {
        const existingIds = new Set<string>();
        for (const nId of state.nodeOrder) {
          const n = state.nodes[nId];
          if (!n) continue;
          for (const u of n.fleet) existingIds.add(u.id);
        }
        for (const atk of state.pendingAttacks) {
          for (const u of atk.units) existingIds.add(u.id);
        }
        for (const rawUnit of cmd.recalledUnits) {
          if (existingIds.has(rawUnit.id)) continue;
          const arrived = cloneUnit(rawUnit);
          delete arrived.chronalDriftTurns;
          arrived.movedThisTurn = true;
          if (missingRecallUnitKeys?.has(`${cmd.recallId}:${arrived.id}`)) {
            arrived.unmoored = true;
          }
          recomputeUnitEffectivePower(arrived, config);
          arrivalNode.fleet.push(arrived);
        }
      }
      keptCommands.push(cloneCommand(cmd));
      continue;
    }

    if (cmd.type === 'temporal_resource_arrival') {
      state.metal += cmd.metalReceived;
      state.crystal += cmd.crystalReceived;
      syncEconomyMirrors(state);
      keptCommands.push(cloneCommand(cmd));
      continue;
    }

    if (cmd.type === 'temporal_resource_departure') {
      const clampedParts: string[] = [];
      if (state.metal < cmd.metalSent) {
        clampedParts.push(`Metal (${state.metal} < ${cmd.metalSent})`);
        state.metal = 0;
      } else {
        state.metal -= cmd.metalSent;
      }
      if (state.crystal < cmd.crystalSent) {
        clampedParts.push(`Crystal (${state.crystal} < ${cmd.crystalSent})`);
        state.crystal = 0;
      } else {
        state.crystal -= cmd.crystalSent;
      }
      if (state.chronium < cmd.chronoCost) {
        clampedParts.push(`Chronium (${state.chronium} < ${cmd.chronoCost})`);
        state.chronium = 0;
      } else {
        state.chronium -= cmd.chronoCost;
      }
      syncEconomyMirrors(state);
      if (clampedParts.length > 0) {
        disruptions.push({
          turn,
          commandType: cmd.type,
          status: 'clamped',
          reason: `Shortfall for backward resource transfer on Turn ${turn} (${clampedParts.join(', ')}); clamped to 0.`,
        });
      }
      keptCommands.push(cloneCommand(cmd));
      continue;
    }

    if (cmd.type === 'repay_temporal_debt') {
      const res = applyCommandToState(state, cmd, config);
      if (res.ok) {
        keptCommands.push(cloneCommand(cmd));
        continue;
      }

      const activeDebt = state.temporalDebts.find(
        (d) => d.id === cmd.debtId && d.status === 'active',
      );
      if (activeDebt) {
        let fallbackUnit: UnitInstance | undefined;
        for (const nodeId of state.nodeOrder) {
          const node = state.nodes[nodeId];
          if (!node || node.owner !== 'player') continue;
          const candidate = node.fleet.find(
            (u) =>
              u.owner === 'player' &&
              u.archetype === activeDebt.archetype &&
              !u.isBorrowed &&
              !u.movedThisTurn &&
              !u.unmoored,
          );
          if (candidate) {
            fallbackUnit = candidate;
            break;
          }
        }
        if (fallbackUnit) {
          const reboundCmd: TurnCommand = {
            type: 'repay_temporal_debt',
            debtId: activeDebt.id,
            unitId: fallbackUnit.id,
          };
          const reboundRes = applyCommandToState(state, reboundCmd, config);
          if (reboundRes.ok) {
            keptCommands.push(reboundCmd);
            disruptions.push({
              turn,
              commandType: cmd.type,
              status: 'clamped',
              reason: `Rebound Temporal Debt ${activeDebt.id} repayment to ${fallbackUnit.id} on Turn ${turn}.`,
            });
            continue;
          }
        }
      }

      disruptions.push({
        turn,
        commandType: cmd.type,
        status: 'skipped',
        reason: res.message,
      });
      continue;
    }

    if (cmd.type === 'dispatch_fleet') {
      const fromNode = state.nodes[cmd.fromNodeId];
      const toNode = state.nodes[cmd.toNodeId];
      if (!fromNode || !toNode || fromNode.owner !== 'player') {
        disruptions.push({
          turn,
          commandType: cmd.type,
          nodeId: cmd.fromNodeId,
          status: 'skipped',
          reason: `Origin node "${cmd.fromNodeId}" is no longer player-controlled on Turn ${turn}.`,
        });
        continue;
      }
      if (!fromNode.neighbors.includes(toNode.id)) {
        disruptions.push({
          turn,
          commandType: cmd.type,
          nodeId: cmd.fromNodeId,
          status: 'skipped',
          reason: `Route "${cmd.fromNodeId}" -> "${cmd.toNodeId}" is invalid.`,
        });
        continue;
      }

      const availableIds = cmd.unitIds.filter((uid) =>
        fromNode.fleet.some(
          (u) => u.id === uid && u.owner === 'player' && !u.movedThisTurn,
        ),
      );
      if (availableIds.length === 0) {
        disruptions.push({
          turn,
          commandType: cmd.type,
          nodeId: cmd.fromNodeId,
          status: 'skipped',
          reason: `None of the ${cmd.unitIds.length} dispatched unit(s) remained at ${fromNode.name} on Turn ${turn}.`,
        });
        continue;
      }

      const clampedCmd: TurnCommand = {
        type: 'dispatch_fleet',
        fromNodeId: cmd.fromNodeId,
        toNodeId: cmd.toNodeId,
        unitIds: availableIds,
      };
      const res = applyCommandToState(state, clampedCmd, config);
      if (res.ok) {
        keptCommands.push(clampedCmd);
        if (availableIds.length < cmd.unitIds.length) {
          disruptions.push({
            turn,
            commandType: cmd.type,
            nodeId: cmd.fromNodeId,
            status: 'clamped',
            reason: `Dispatched ${availableIds.length} of ${cmd.unitIds.length} unit(s) from ${fromNode.name} (missing ${cmd.unitIds.length - availableIds.length}).`,
          });
        }
      } else {
        disruptions.push({
          turn,
          commandType: cmd.type,
          nodeId: cmd.fromNodeId,
          status: 'skipped',
          reason: res.message,
        });
      }
      continue;
    }

    // temporal_departure: never aborts the timeline; clamps Chrono deficit and marks missing origins Unmoored.
    if (state.chronium < cmd.chronoCost) {
      disruptions.push({
        turn,
        commandType: cmd.type,
        nodeId: cmd.targetNodeId,
        status: 'clamped',
        reason: `Chronium shortfall on Turn ${turn} (${state.chronium} < ${cmd.chronoCost}); clamped to 0.`,
      });
      state.chronium = 0;
    } else {
      state.chronium -= cmd.chronoCost;
    }
    syncEconomyMirrors(state);

    const departingSet = new Set(cmd.consumedUnitIds);
    const locatedIds = new Set<string>();
    if (cmd.isZeroHop) {
      const targetNode = state.nodes[cmd.targetNodeId];
      const gateOk =
        config.requireTimeGateForJump === false ||
        Boolean(
          targetNode &&
            (targetNode.structures.includes('time_gate') ||
              targetNode.isChronoRelay),
        );
      if (targetNode && targetNode.owner === 'player' && gateOk) {
        for (const unit of targetNode.fleet) {
          if (
            unit.owner === 'player' &&
            departingSet.has(unit.id) &&
            !unit.movedThisTurn &&
            !unit.unmoored
          ) {
            locatedIds.add(unit.id);
          }
        }
        if (locatedIds.size > 0) {
          targetNode.fleet = targetNode.fleet.filter(
            (u) => !locatedIds.has(u.id),
          );
        }
      }
    } else {
      for (const nodeId of state.nodeOrder) {
        const node = state.nodes[nodeId];
        if (!node || node.owner !== 'player') continue;
        for (const unit of node.fleet) {
          if (
            unit.owner === 'player' &&
            departingSet.has(unit.id) &&
            !unit.movedThisTurn &&
            !unit.unmoored
          ) {
            locatedIds.add(unit.id);
          }
        }
        if (locatedIds.size > 0) {
          node.fleet = node.fleet.filter((u) => !locatedIds.has(u.id));
        }
      }
    }

    for (const uid of cmd.consumedUnitIds) {
      if (!locatedIds.has(uid)) {
        orphans.push({
          turn,
          interventionId: cmd.interventionId,
          consumedUnitId: uid,
        });
        markInjectedUnitUnmoored(state, `${uid}@${cmd.interventionId}`, config);
      }
    }

    keptCommands.push(cloneCommand(cmd));
  }

  return { keptCommands, disruptions, orphans };
}

function sameSortedIds(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) {
    return false;
  }
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) {
      return false;
    }
  }
  return true;
}

function isTacticalOverrideCompatible(
  override: TacticalOutcomeOverride,
  attackerUnits: readonly UnitInstance[],
  injectedUnits: readonly UnitInstance[],
  defenderUnits: readonly UnitInstance[],
  defenderTier: DefenseTier,
): boolean {
  if (
    override.expectedDefenderTier !== undefined &&
    override.expectedDefenderTier !== defenderTier
  ) {
    return false;
  }
  if (override.expectedAttackerIds !== undefined) {
    const actualAttackers = [...attackerUnits, ...injectedUnits]
      .map((u) => u.id)
      .sort();
    const expected = [...override.expectedAttackerIds].sort();
    if (!sameSortedIds(actualAttackers, expected)) {
      return false;
    }
  }
  if (override.expectedDefenderIds !== undefined) {
    const actualDefenders = defenderUnits.map((u) => u.id).sort();
    const expected = [...override.expectedDefenderIds].sort();
    if (!sameSortedIds(actualDefenders, expected)) {
      return false;
    }
  }
  return true;
}

function deriveDeterministicBattleSeed(
  rngState: number,
  targetTurn: number,
  targetNodeId: string,
): number {
  return hashSpatialTemporalSeed(rngState, targetTurn, `battle:${targetNodeId}`);
}

function buildAttackerGroupsForNode(
  state: StrategicState,
  nodeId: string,
  interventionsForTurn: readonly TemporalInterventionRecord[],
): AttackerGroup[] {
  const byOwner = new Map<FactionId, AttackerGroup>();

  for (const attack of state.pendingAttacks) {
    if (attack.targetNodeId !== nodeId) continue;
    let group = byOwner.get(attack.attackerOwner);
    if (!group) {
      group = {
        attackerOwner: attack.attackerOwner,
        attackerUnits: [],
        injectedUnits: [],
      };
      byOwner.set(attack.attackerOwner, group);
    }
    group.attackerUnits.push(...cloneUnits(attack.units));
  }

  const targetOwner = state.nodes[nodeId]?.owner;
  const nodeInterventions = interventionsForTurn.filter(
    (intervention) =>
      intervention.targetNodeId === nodeId &&
      (intervention.kind !== 'reinforce' || targetOwner !== 'player'),
  );
  const injectedUnits = nodeInterventions.flatMap((intervention) =>
    cloneUnits(intervention.injectedUnits),
  );

  if (injectedUnits.length > 0) {
    let playerGroup = byOwner.get('player');
    if (!playerGroup) {
      playerGroup = {
        attackerOwner: 'player',
        attackerUnits: [],
        injectedUnits: [],
      };
      byOwner.set('player', playerGroup);
    }
    playerGroup.injectedUnits.push(...injectedUnits);
  }

  const groups = [...byOwner.values()];
  groups.sort((a, b) => {
    const powerA = sumFleetPower(a.attackerUnits) + sumFleetPower(a.injectedUnits);
    const powerB = sumFleetPower(b.attackerUnits) + sumFleetPower(b.injectedUnits);
    if (powerB !== powerA) return powerB - powerA;
    if (a.attackerOwner === 'player' && b.attackerOwner !== 'player') return -1;
    if (b.attackerOwner === 'player' && a.attackerOwner !== 'player') return 1;
    return a.attackerOwner < b.attackerOwner ? -1 : 1;
  });

  return groups;
}

function applyBattleRecordToNode(
  node: StrategicNodeState,
  battleRecord: BattleRecord,
  config: StrategicConfig,
): void {
  if (battleRecord.winner === battleRecord.attackerOwner) {
    node.owner = battleRecord.attackerOwner;
    node.baseDefenseTier = 1;
    node.defenseTier = 1;
    node.activeTurrets = 1;
    node.minorTurnsHeld = 0;
    node.isAnchored = false;
    node.hasChronoscope = false;
    node.isChronoRelay = false;
    // Strip fragile temporal & orbital defense structures on capture; preserve basic resource extractors.
    // Legacy sandbox maps (requireTimeGateForJump === false) preserve static map Chrono Relays.
    const preserveStaticRelay = config.requireTimeGateForJump === false;
    node.structures = node.structures.filter(
      (s) =>
        s === 'metal_extractor' ||
        s === 'crystal_refinery' ||
        (preserveStaticRelay && s === 'time_gate'),
    );
    recomputeNodeDerivedStats(node, config);
    node.paradoxStunTurns = 0;
    node.productionQueue = [];
    node.fleet = cloneUnits(battleRecord.survivingAttackers);
  } else {
    node.fleet = cloneUnits(battleRecord.survivingDefenders);
    if (battleRecord.survivingDefenderTurrets !== undefined) {
      node.activeTurrets = Math.max(
        0,
        Math.min(node.defenseTier, battleRecord.survivingDefenderTurrets),
      );
    }
  }
}

function evaluateMatchStatus(
  state: StrategicState,
  config: StrategicConfig,
): MatchStatus {
  const playerHomeConfigs = config.nodes.filter(
    (n) => n.owner === 'player' && n.isHomeworld,
  );
  const rivalHomeConfigs = config.nodes.filter(
    (n) => n.owner === 'rival' && n.isHomeworld,
  );
  const hasRivalInConfig = config.nodes.some((n) => n.owner === 'rival');

  let playerNodes = 0;
  let rivalNodes = 0;
  for (const nodeId of state.nodeOrder) {
    const node = state.nodes[nodeId];
    if (!node) continue;
    if (node.owner === 'player') playerNodes += 1;
    if (node.owner === 'rival') rivalNodes += 1;
  }

  const playerHomeLost = playerHomeConfigs.some(
    (cfg) => state.nodes[cfg.id]?.owner !== 'player',
  );
  if (playerHomeLost || playerNodes === 0) {
    return 'player_defeat';
  }

  if (hasRivalInConfig) {
    const rivalHomeLost = rivalHomeConfigs.some(
      (cfg) => state.nodes[cfg.id]?.owner !== 'rival',
    );
    if (rivalHomeLost || rivalNodes === 0) {
      return 'player_victory';
    }
  }

  return 'ongoing';
}

export function computeTurnIntelSnapshot(
  state: StrategicState,
  battlesForTurn: readonly BattleRecord[],
  prevIntel?: TurnIntelSnapshot,
): TurnIntelSnapshot {
  const intel: TurnIntelSnapshot = {};
  const visibleNodeIds = new Set<string>();

  for (const nodeId of state.nodeOrder) {
    const node = state.nodes[nodeId];
    if (!node) continue;
    if (node.owner === 'player') {
      visibleNodeIds.add(nodeId);
      continue;
    }
    if (node.neighbors.some((nId) => state.nodes[nId]?.owner === 'player')) {
      visibleNodeIds.add(nodeId);
    }
  }

  for (const atk of state.pendingAttacks) {
    if (atk.attackerOwner === 'player') {
      visibleNodeIds.add(atk.fromNodeId);
      visibleNodeIds.add(atk.targetNodeId);
    }
  }

  for (const battle of battlesForTurn) {
    if (
      !battle.isIntercept &&
      (battle.attackerOwner === 'player' || battle.defenderOwner === 'player')
    ) {
      visibleNodeIds.add(battle.nodeId);
    }
  }

  for (const nodeId of state.nodeOrder) {
    const node = state.nodes[nodeId];
    if (!node) continue;
    if (visibleNodeIds.has(nodeId)) {
      intel[nodeId] = {
        nodeId,
        visibility: 'visible',
        lastKnownOwner: node.owner,
        lastKnownDefenseTier: node.defenseTier,
        lastKnownStructures: [...node.structures],
        lastSeenTurn: state.turn,
      };
    } else {
      const prev = prevIntel?.[nodeId];
      if (prev) {
        intel[nodeId] = {
          nodeId,
          visibility: 'fogged',
          lastKnownOwner: prev.lastKnownOwner,
          lastKnownDefenseTier: prev.lastKnownDefenseTier,
          lastKnownStructures: [...prev.lastKnownStructures],
          lastSeenTurn: prev.lastSeenTurn,
        };
      } else {
        intel[nodeId] = {
          nodeId,
          visibility: 'fogged',
          lastKnownOwner: node.owner,
          lastKnownDefenseTier: node.defenseTier,
          lastKnownStructures: [...node.structures],
          lastSeenTurn: 0,
        };
      }
    }
  }

  return intel;
}

function finalizeTurnEndPostBattles(
  state: StrategicState,
  config: StrategicConfig,
  contestedNodeIds: ReadonlySet<string> = new Set<string>(),
): void {
  state.pendingAttacks = [];

  // Phase 2: Tick FIFO production queues on all nodes (1 slot progresses per turn, halted if Paradox Stunned).
  for (const nodeId of state.nodeOrder) {
    const node = state.nodes[nodeId];
    if (!node) continue;
    if (node.paradoxStunTurns > 0) {
      node.paradoxStunTurns -= 1;
      continue;
    }
    if (node.productionQueue.length === 0) {
      continue;
    }
    const activeJob = node.productionQueue[0]!;
    activeJob.turnsRemaining -= 1;
    if (activeJob.turnsRemaining <= 0) {
      node.productionQueue.shift();
      if (activeJob.kind === 'structure' && activeJob.structureId) {
        const defs = getStructureDefinitions(config);
        const def = defs[activeJob.structureId];
        const builtCount = node.structures.filter(
          (s) => s === activeJob.structureId,
        ).length;
        if (def && builtCount < def.maxPerNode) {
          const prevTier = node.defenseTier;
          node.structures.push(def.id);
          recomputeNodeDerivedStats(node, config);
          const tierDelta = node.defenseTier - prevTier;
          if (tierDelta > 0) {
            node.activeTurrets = Math.min(
              node.defenseTier,
              (node.activeTurrets ?? prevTier) + tierDelta,
            );
          }
        }
      } else if (activeJob.archetype) {
        const arch = config.unitArchetypes[activeJob.archetype];
        const unitId = activeJob.resultUnitId ?? `unit_${state.nextUnitSeq}`;
        if (!activeJob.resultUnitId) {
          state.nextUnitSeq += 1;
        }
        node.fleet.push({
          id: unitId,
          archetype: arch.id,
          owner: node.owner,
          power: arch.power,
          mass: arch.mass,
          createdTurn: state.turn + 1,
          movedThisTurn: false,
          unmoored: false,
          lineageRootId: unitId,
        });
      }
    }
  }

  // Phase 3: Minor Faction turtling AI.
  runMinorFactionTurn(state, config);

  // Phase 4: End-of-turn resource income for Player & Rival (with Paradox Chronium penalty).
  const defs = getStructureDefinitions(config);
  let playerMetalGain = 0;
  let playerCrystalGain = 0;
  let playerChroniumGain = config.baseChroniumIncome ?? 0;
  let rivalMetalGain = 0;
  let rivalCrystalGain = 0;
  for (const nodeId of state.nodeOrder) {
    const node = state.nodes[nodeId];
    if (!node) continue;
    const spireBonus = node.structures.reduce(
      (sum, sId) => sum + (defs[sId]?.chroniumIncomeBonus ?? 0),
      0,
    );
    if (node.owner === 'player') {
      playerMetalGain += node.metalIncome;
      playerCrystalGain += node.crystalIncome;
      playerChroniumGain += node.chronoIncome + spireBonus;
    } else if (node.owner === 'rival') {
      rivalMetalGain += node.metalIncome;
      rivalCrystalGain += node.crystalIncome;
    }
  }
  state.metal += playerMetalGain;
  state.crystal += playerCrystalGain;
  state.rivalMetal += rivalMetalGain;
  state.rivalCrystal += rivalCrystalGain;
  if (state.chronoIncomePenaltyTurns > 0) {
    state.chronium += Math.floor(playerChroniumGain * 0.5);
    state.chronoIncomePenaltyTurns -= 1;
  } else {
    state.chronium += playerChroniumGain;
  }
  syncEconomyMirrors(state);

  // Phase 5: Cure Unmoored / Chronal Drift at idle Chrono Relays; accumulate Chronal Drift on anachronistic jumpers elsewhere.
  for (const nodeId of state.nodeOrder) {
    const node = state.nodes[nodeId];
    if (!node || node.owner !== 'player') continue;
    for (const unit of node.fleet) {
      if (unit.owner !== 'player') continue;
      const idleAtRelay = node.isChronoRelay && !unit.movedThisTurn;
      if (idleAtRelay) {
        let changed = false;
        if (unit.unmoored) {
          unit.unmoored = false;
          changed = true;
        }
        if (unit.chronalDriftTurns !== undefined) {
          delete unit.chronalDriftTurns;
          changed = true;
        }
        if (changed) {
          recomputeUnitEffectivePower(unit, config);
        }
      } else if (
        !node.isChronoRelay &&
        unit.projectedFromTurn !== undefined &&
        state.turn < unit.projectedFromTurn
      ) {
        const maxStacks = config.maxChronalDriftStacks ?? 4;
        const nextStacks = Math.min(
          maxStacks,
          (unit.chronalDriftTurns ?? 0) + 1,
        );
        if (nextStacks > 0) {
          unit.chronalDriftTurns = nextStacks;
          recomputeUnitEffectivePower(unit, config);
        }
      }
    }
  }

  // Phase 5.5: Enforce overdue Temporal Debt defaults (repossess unit + Chrono wipe + 1T origin node stun).
  for (const debt of state.temporalDebts) {
    if (debt.status !== 'active' || state.turn < debt.dueTurn) {
      continue;
    }
    debt.status = 'defaulted';
    for (const nodeId of state.nodeOrder) {
      const node = state.nodes[nodeId];
      if (!node) continue;
      node.fleet = node.fleet.filter(
        (u) => u.id !== debt.borrowedUnitId && u.borrowedDebtId !== debt.id,
      );
    }
    state.chronium = 0;
    state.chronoIncomePenaltyTurns = 2;
    syncEconomyMirrors(state);
    const originNode = state.nodes[debt.originNodeId];
    if (originNode && originNode.owner === 'player') {
      originNode.paradoxStunTurns = Math.max(originNode.paradoxStunTurns, 1);
    }
  }

  // Phase 5.8: End-of-turn Passive Friendly Repair & Orbital Turret recovery on uncontested owned nodes.
  const repairRate = config.passiveShipRepairPerTurn ?? 0.35;
  for (const nodeId of state.nodeOrder) {
    const node = state.nodes[nodeId];
    if (!node || node.owner === 'neutral' || contestedNodeIds.has(nodeId)) {
      continue;
    }
    const currentTurrets = node.activeTurrets ?? node.defenseTier;
    if (currentTurrets < node.defenseTier) {
      node.activeTurrets = Math.min(node.defenseTier, currentTurrets + 1);
    }
    for (const unit of node.fleet) {
      if (unit.owner !== node.owner) continue;
      if ((unit.hpRatio ?? 1) < 1) {
        const nextHp = Number(((unit.hpRatio ?? 1) + repairRate).toFixed(3));
        if (nextHp >= 1) {
          delete unit.hpRatio;
        } else {
          unit.hpRatio = nextHp;
        }
        recomputeUnitEffectivePower(unit, config);
      }
    }
  }

  // Phase 6: Reset per-turn movement flags, evaluate win/loss, advance turn counter.
  for (const nodeId of state.nodeOrder) {
    const node = state.nodes[nodeId];
    if (!node) continue;
    for (const unit of node.fleet) {
      unit.movedThisTurn = false;
    }
  }

  syncTemporalReachBonus(state, config);
  state.matchStatus = evaluateMatchStatus(state, config);
  state.turn += 1;
}

function findCompatibleTacticalOverride(
  interventions: readonly TemporalInterventionRecord[],
  battleOverrides: readonly BattleOverrideRecord[],
  nodeId: string,
  attackerOwner: FactionId,
  attackerUnits: readonly UnitInstance[],
  injectedUnits: readonly UnitInstance[],
  defenderUnits: readonly UnitInstance[],
  defenderTier: DefenseTier,
): TacticalOutcomeOverride | undefined {
  for (let i = battleOverrides.length - 1; i >= 0; i -= 1) {
    const entry = battleOverrides[i];
    if (
      entry &&
      entry.nodeId === nodeId &&
      entry.attackerOwner === attackerOwner &&
      isTacticalOverrideCompatible(
        entry.tacticalOutcome,
        attackerUnits,
        injectedUnits,
        defenderUnits,
        defenderTier,
      )
    ) {
      return entry.tacticalOutcome;
    }
  }

  if (attackerOwner === 'player') {
    const nodeInterventions = interventions.filter((i) => i.targetNodeId === nodeId);
    for (let i = nodeInterventions.length - 1; i >= 0; i -= 1) {
      const candidate = nodeInterventions[i]?.tacticalOutcome;
      if (
        candidate &&
        isTacticalOverrideCompatible(
          candidate,
          attackerUnits,
          injectedUnits,
          defenderUnits,
          defenderTier,
        )
      ) {
        return candidate;
      }
    }
  }

  return undefined;
}

function isDownstreamPlayerBattleUnchanged(
  oldBattle: BattleRecord | undefined,
  group: AttackerGroup,
  node: StrategicNodeState,
  config: StrategicConfig,
): boolean {
  if (!oldBattle) return false;
  if (oldBattle.defenderTierBefore !== node.defenseTier) return false;
  if (oldBattle.defenderStaticPower !== getNodeEffectiveStaticPower(node, config)) {
    return false;
  }

  const oldAttackers = [...oldBattle.attackerUnits, ...oldBattle.injectedUnits]
    .map((u) => `${u.id}:${u.power}`)
    .sort();
  const newAttackers = [...group.attackerUnits, ...group.injectedUnits]
    .map((u) => `${u.id}:${u.power}`)
    .sort();
  if (!sameSortedIds(oldAttackers, newAttackers)) return false;

  const oldDefenders = oldBattle.defenderUnits
    .map((u) => `${u.id}:${u.power}`)
    .sort();
  const newDefenders = node.fleet.map((u) => `${u.id}:${u.power}`).sort();
  return sameSortedIds(oldDefenders, newDefenders);
}

function isDownstreamInterceptUnchanged(
  oldBattle: BattleRecord | undefined,
  spec: PendingInterceptSpec,
): boolean {
  if (!oldBattle || !oldBattle.isIntercept) return false;
  const oldAttackers = [...oldBattle.attackerUnits, ...oldBattle.injectedUnits]
    .map((u) => `${u.id}:${u.power}`)
    .sort();
  const newAttackers = spec.attackerUnits.map((u) => `${u.id}:${u.power}`).sort();
  if (!sameSortedIds(oldAttackers, newAttackers)) return false;

  const oldDefenders = oldBattle.defenderUnits
    .map((u) => `${u.id}:${u.power}`)
    .sort();
  const newDefenders = spec.defenderUnits.map((u) => `${u.id}:${u.power}`).sort();
  return sameSortedIds(oldDefenders, newDefenders);
}

function extractHeadOnIntercepts(state: StrategicState): PendingInterceptSpec[] {
  const intercepts: PendingInterceptSpec[] = [];
  const consumedAttackIds = new Set<string>();

  for (let i = 0; i < state.nodeOrder.length; i += 1) {
    const u = state.nodeOrder[i]!;
    for (let j = i + 1; j < state.nodeOrder.length; j += 1) {
      const v = state.nodeOrder[j]!;
      const uToV = state.pendingAttacks.filter(
        (a) =>
          !consumedAttackIds.has(a.id) &&
          a.fromNodeId === u &&
          a.targetNodeId === v,
      );
      const vToU = state.pendingAttacks.filter(
        (a) =>
          !consumedAttackIds.has(a.id) &&
          a.fromNodeId === v &&
          a.targetNodeId === u,
      );
      if (uToV.length === 0 || vToU.length === 0) {
        continue;
      }

      const ownerU = uToV[0]!.attackerOwner;
      const ownerV = vToU[0]!.attackerOwner;
      if (ownerU === ownerV) {
        continue;
      }

      for (const atk of uToV) consumedAttackIds.add(atk.id);
      for (const atk of vToU) consumedAttackIds.add(atk.id);

      const uUnits = uToV.flatMap((a) => cloneUnits(a.units));
      const vUnits = vToU.flatMap((a) => cloneUnits(a.units));

      const uIsAttacker = ownerU === 'player' || ownerV !== 'player';
      const attackerOwner = uIsAttacker ? ownerU : ownerV;
      const defenderOwner = uIsAttacker ? ownerV : ownerU;
      const attackerFromNodeId = uIsAttacker ? u : v;
      const attackerTargetNodeId = uIsAttacker ? v : u;
      const defenderFromNodeId = uIsAttacker ? v : u;
      const defenderTargetNodeId = uIsAttacker ? u : v;
      const attackerUnits = uIsAttacker ? uUnits : vUnits;
      const defenderUnits = uIsAttacker ? vUnits : uUnits;

      const fromName =
        state.nodes[attackerFromNodeId]?.name ?? attackerFromNodeId;
      const toName =
        state.nodes[attackerTargetNodeId]?.name ?? attackerTargetNodeId;

      intercepts.push({
        interceptId: `intercept:${u}|${v}`,
        edgeLabel: `${fromName} ↔ ${toName}`,
        edge: [attackerFromNodeId, attackerTargetNodeId],
        attackerOwner,
        attackerFromNodeId,
        attackerTargetNodeId,
        attackerUnits,
        defenderOwner,
        defenderFromNodeId,
        defenderTargetNodeId,
        defenderUnits,
      });
    }
  }

  if (consumedAttackIds.size > 0) {
    state.pendingAttacks = state.pendingAttacks.filter(
      (a) => !consumedAttackIds.has(a.id),
    );
  }

  return intercepts;
}

function applyInterceptOutcomeToState(
  state: StrategicState,
  spec: PendingInterceptSpec,
  battleRecord: BattleRecord,
): void {
  if (
    battleRecord.winner === spec.attackerOwner &&
    battleRecord.survivingAttackers.length > 0
  ) {
    state.pendingAttacks.push({
      id: `order_${state.nextOrderSeq}`,
      fromNodeId: spec.attackerFromNodeId,
      targetNodeId: spec.attackerTargetNodeId,
      attackerOwner: spec.attackerOwner,
      units: cloneUnits(battleRecord.survivingAttackers),
    });
    state.nextOrderSeq += 1;
  } else if (
    battleRecord.winner === spec.defenderOwner &&
    battleRecord.survivingDefenders.length > 0
  ) {
    state.pendingAttacks.push({
      id: `order_${state.nextOrderSeq}`,
      fromNodeId: spec.defenderFromNodeId,
      targetNodeId: spec.defenderTargetNodeId,
      attackerOwner: spec.defenderOwner,
      units: cloneUnits(battleRecord.survivingDefenders),
    });
    state.nextOrderSeq += 1;
  }
}

function stepTurnResolution(
  resolution: ActiveTurnResolution,
  config: StrategicConfig,
  options: {
    interactive: boolean;
    previousBattlesForTurn?: readonly BattleRecord[];
    onPauseCascadeBattle?: (pending: PendingCascadeBattle) => void;
  },
): PendingTurnBattle | null {
  const state = resolution.simState;

  // Phase 1A: Head-on hyperlane edge interceptions (deep space, zero static turrets).
  while (resolution.pendingIntercepts.length > 0) {
    const spec = resolution.pendingIntercepts.shift()!;
    const battleInput: BattleInput = {
      turn: resolution.completedTurn,
      nodeId: spec.interceptId,
      isIntercept: true,
      interceptEdge: spec.edge,
      attackerOwner: spec.attackerOwner,
      attackerUnits: spec.attackerUnits,
      injectedUnits: [],
      defenderOwner: spec.defenderOwner,
      defenderTier: 1,
      defenderStaticPower: 0,
      defenderUnits: spec.defenderUnits,
    };

    const tacticalOverride = findCompatibleTacticalOverride(
      resolution.interventionsForTurn,
      resolution.battleOverridesForTurn,
      spec.interceptId,
      spec.attackerOwner,
      spec.attackerUnits,
      [],
      spec.defenderUnits,
      1,
    );

    const isPlayerInvolved =
      spec.attackerOwner === 'player' || spec.defenderOwner === 'player';

    if (options.interactive && isPlayerInvolved && !tacticalOverride) {
      const prevBattles = options.previousBattlesForTurn;
      if (prevBattles) {
        const oldBattle = prevBattles.find(
          (b) =>
            b.isIntercept === true &&
            b.nodeId === spec.interceptId &&
            b.attackerOwner === spec.attackerOwner &&
            b.defenderOwner === spec.defenderOwner,
        );
        if (!isDownstreamInterceptUnchanged(oldBattle, spec)) {
          const autoResolvePreview = resolveBattleStub(battleInput);
          const cascadePending: PendingCascadeBattle = {
            id: `cascade_intercept_t${resolution.completedTurn}_${spec.interceptId}`,
            turn: resolution.completedTurn,
            nodeId: spec.interceptId,
            nodeName: spec.edgeLabel,
            isIntercept: true,
            interceptEdge: [spec.edge[0], spec.edge[1]],
            attackerOwner: spec.attackerOwner,
            defenderOwner: spec.defenderOwner,
            defenderTier: 1,
            defenderStaticPower: 0,
            attackerUnits: cloneUnits(spec.attackerUnits),
            injectedUnits: [],
            defenderUnits: cloneUnits(spec.defenderUnits),
            seed: deriveDeterministicBattleSeed(
              state.rngState,
              resolution.completedTurn,
              spec.interceptId,
            ),
            autoResolvePreview,
            reason: oldBattle ? 'altered_forces' : 'new_battle',
            ...(oldBattle ? { previousWinner: oldBattle.winner } : {}),
          };
          resolution.activeInterceptSpec = spec;
          resolution.currentPendingBattle = cascadePending;
          options.onPauseCascadeBattle?.(cascadePending);
          return cascadePending;
        }
      } else {
        const autoResolvePreview = resolveBattleStub(battleInput);
        const pending: PendingTurnBattle = {
          id: `intercept_t${resolution.completedTurn}_${spec.interceptId}`,
          turn: resolution.completedTurn,
          nodeId: spec.interceptId,
          nodeName: spec.edgeLabel,
          isIntercept: true,
          interceptEdge: [spec.edge[0], spec.edge[1]],
          attackerOwner: spec.attackerOwner,
          defenderOwner: spec.defenderOwner,
          defenderTier: 1,
          defenderStaticPower: 0,
          attackerUnits: cloneUnits(spec.attackerUnits),
          injectedUnits: [],
          defenderUnits: cloneUnits(spec.defenderUnits),
          seed: deriveDeterministicBattleSeed(
            state.rngState,
            resolution.completedTurn,
            spec.interceptId,
          ),
          autoResolvePreview,
        };
        resolution.activeInterceptSpec = spec;
        resolution.currentPendingBattle = pending;
        return pending;
      }
    }

    const battleRecord = tacticalOverride
      ? resolveBattleWithTacticalOutcome(battleInput, tacticalOverride)
      : resolveBattleStub(battleInput);

    resolution.battles.push(battleRecord);
    applyInterceptOutcomeToState(state, spec, battleRecord);
  }

  // Phase 1B: Planetary battles at destination nodes.
  while (resolution.nodeIndex < state.nodeOrder.length) {
    const nodeId = state.nodeOrder[resolution.nodeIndex]!;
    const node = state.nodes[nodeId];
    if (!node) {
      resolution.nodeIndex += 1;
      resolution.nodeGroupsPrepared = false;
      resolution.remainingGroups = [];
      continue;
    }

    if (!resolution.nodeGroupsPrepared) {
      resolution.remainingGroups = buildAttackerGroupsForNode(
        state,
        nodeId,
        resolution.interventionsForTurn,
      );
      state.pendingAttacks = state.pendingAttacks.filter(
        (attack) => attack.targetNodeId !== nodeId,
      );
      resolution.nodeGroupsPrepared = true;
      if (resolution.remainingGroups.length === 0) {
        resolution.nodeIndex += 1;
        resolution.nodeGroupsPrepared = false;
        continue;
      }
    }

    while (resolution.remainingGroups.length > 0) {
      const group = resolution.remainingGroups.shift()!;

      if (group.attackerOwner === node.owner) {
        node.fleet.push(
          ...cloneUnits(group.attackerUnits),
          ...cloneUnits(group.injectedUnits),
        );
        continue;
      }

      const defenderActiveTurrets = node.activeTurrets ?? node.defenseTier;
      const defenderStaticPower = getNodeEffectiveStaticPower(node, config);
      const battleInput: BattleInput = {
        turn: resolution.completedTurn,
        nodeId,
        attackerOwner: group.attackerOwner,
        attackerUnits: group.attackerUnits,
        injectedUnits: group.injectedUnits,
        defenderOwner: node.owner,
        defenderTier: node.defenseTier,
        defenderActiveTurrets,
        defenderStaticPower,
        defenderUnits: node.fleet,
      };

      const tacticalOverride = findCompatibleTacticalOverride(
        resolution.interventionsForTurn,
        resolution.battleOverridesForTurn,
        nodeId,
        group.attackerOwner,
        group.attackerUnits,
        group.injectedUnits,
        node.fleet,
        node.defenseTier,
      );

      const isPlayerInvolved =
        group.attackerOwner === 'player' || node.owner === 'player';

      if (options.interactive && isPlayerInvolved && !tacticalOverride) {
        const prevBattles = options.previousBattlesForTurn;
        if (prevBattles) {
          const oldBattle = prevBattles.find(
            (b) =>
              b.nodeId === nodeId &&
              b.attackerOwner === group.attackerOwner &&
              b.defenderOwner === node.owner,
          );
          if (!isDownstreamPlayerBattleUnchanged(oldBattle, group, node, config)) {
            const autoResolvePreview = resolveBattleStub(battleInput);
            const cascadePending: PendingCascadeBattle = {
              id: `cascade_t${resolution.completedTurn}_${nodeId}_${group.attackerOwner}`,
              turn: resolution.completedTurn,
              nodeId,
              nodeName: node.name,
              attackerOwner: group.attackerOwner,
              defenderOwner: node.owner,
              defenderTier: node.defenseTier,
              defenderActiveTurrets,
              defenderStaticPower,
              attackerUnits: cloneUnits(group.attackerUnits),
              injectedUnits: cloneUnits(group.injectedUnits),
              defenderUnits: cloneUnits(node.fleet),
              seed: deriveDeterministicBattleSeed(
                state.rngState,
                resolution.completedTurn,
                nodeId,
              ),
              autoResolvePreview,
              reason: oldBattle ? 'altered_forces' : 'new_battle',
              ...(oldBattle ? { previousWinner: oldBattle.winner } : {}),
            };
            resolution.currentPendingBattle = cascadePending;
            options.onPauseCascadeBattle?.(cascadePending);
            return cascadePending;
          }
        } else {
          const autoResolvePreview = resolveBattleStub(battleInput);
          const pending: PendingTurnBattle = {
            id: `battle_t${resolution.completedTurn}_${nodeId}_${group.attackerOwner}`,
            turn: resolution.completedTurn,
            nodeId,
            nodeName: node.name,
            attackerOwner: group.attackerOwner,
            defenderOwner: node.owner,
            defenderTier: node.defenseTier,
            defenderActiveTurrets,
            defenderStaticPower,
            attackerUnits: cloneUnits(group.attackerUnits),
            injectedUnits: cloneUnits(group.injectedUnits),
            defenderUnits: cloneUnits(node.fleet),
            seed: deriveDeterministicBattleSeed(
              state.rngState,
              resolution.completedTurn,
              nodeId,
            ),
            autoResolvePreview,
          };
          resolution.currentPendingBattle = pending;
          return pending;
        }
      }

      const battleRecord = tacticalOverride
        ? resolveBattleWithTacticalOutcome(battleInput, tacticalOverride)
        : resolveBattleStub(battleInput);

      resolution.battles.push(battleRecord);
      applyBattleRecordToNode(node, battleRecord, config);
    }

    resolution.nodeIndex += 1;
    resolution.nodeGroupsPrepared = false;
  }

  const contestedNodeIds = new Set<string>();
  for (const b of resolution.battles) {
    if (!b.isIntercept) {
      contestedNodeIds.add(b.nodeId);
    }
  }
  finalizeTurnEndPostBattles(state, config, contestedNodeIds);
  return null;
}

function findUnitInState(
  state: StrategicState,
  unitId: string,
): UnitInstance | undefined {
  for (const nodeId of state.nodeOrder) {
    const node = state.nodes[nodeId];
    if (!node) continue;
    const found = node.fleet.find((u) => u.id === unitId);
    if (found) return found;
  }
  for (const atk of state.pendingAttacks) {
    const found = atk.units.find((u) => u.id === unitId);
    if (found) return found;
  }
  return undefined;
}

function computeProductionSpendAlloy(
  records: ReadonlyMap<number, TurnRecord>,
  startTurn: number,
  endTurn: number,
  config: StrategicConfig,
): { alloySpend: number; chronoSpend: number } {
  const defs = getStructureDefinitions(config);
  let alloySpend = 0;
  let chronoSpend = 0;
  for (let t = startTurn; t <= endTurn; t += 1) {
    const rec = records.get(t);
    if (!rec) continue;
    for (const cmd of rec.commands) {
      if (cmd.type === 'produce_unit') {
        alloySpend += getUnitMetalCost(config.unitArchetypes[cmd.archetype]);
      } else if (cmd.type === 'produce_structure') {
        alloySpend += defs[cmd.structureId]?.metalCost ?? 0;
      } else if (cmd.type === 'cancel_production') {
        // Approximate using startSnapshot or queue lookup? Better: track exact cost via net diff if needed.
        // We can read the job costPaid from pre-command simulation if needed, or inspect state:
        // Wait: cancel_production only cancels jobs present in the timeline!
      } else if (cmd.type === 'deploy_anchor') {
        alloySpend += cmd.alloyCost;
        chronoSpend += cmd.chronoCost;
      }
    }
  }
  return { alloySpend, chronoSpend };
}

function computePassiveIncomeSum(
  records: ReadonlyMap<number, TurnRecord>,
  presentState: StrategicState,
  targetTurn: number,
  presentTurn: number,
  config: StrategicConfig,
): { alloy: number; chrono: number } {
  const defs = getStructureDefinitions(config);
  let alloy = 0;
  let chrono = 0;
  for (let t = targetTurn; t < presentTurn; t += 1) {
    const postTurnState =
      t + 1 < presentTurn
        ? records.get(t + 1)?.startSnapshot
        : presentState;
    if (!postTurnState) continue;
    chrono += config.baseChroniumIncome ?? 0;
    for (const nodeId of postTurnState.nodeOrder) {
      const node = postTurnState.nodes[nodeId];
      if (node && node.owner === 'player') {
        const spireBonus = node.structures.reduce(
          (sum, sId) => sum + (defs[sId]?.chroniumIncomeBonus ?? 0),
          0,
        );
        alloy += node.metalIncome;
        chrono += node.chronoIncome + spireBonus;
      }
    }
  }
  return { alloy, chrono };
}

function formatBattleLocationName(
  state: StrategicState,
  battle: BattleRecord,
): string {
  if (battle.isIntercept && battle.interceptEdge) {
    const [a, b] = battle.interceptEdge;
    return `${state.nodes[a]?.name ?? a} ↔ ${state.nodes[b]?.name ?? b}`;
  }
  return state.nodes[battle.nodeId]?.name ?? battle.nodeId;
}

function buildDetailedRippleSummary(
  cascade: ActiveCascadeResolution,
  afterPresent: StrategicState,
  config: StrategicConfig,
): TimelineRippleSummary {
  const { beforePresent, beforeRecords, candidateRecords } = cascade;
  const targetTurn = cascade.interventionRecord.targetTurn;
  const targetNodeId = cascade.interventionRecord.targetNodeId;
  const presentTurn = afterPresent.turn;

  const baseRipple = computeTimelineRipple(
    beforePresent,
    afterPresent,
    targetTurn,
    targetNodeId,
  );

  const turnTraces: TurnRippleTrace[] = [];

  for (let t = targetTurn; t <= presentTurn; t += 1) {
    const beforeRec = beforeRecords.get(t);
    const afterRec = candidateRecords.get(t);
    const battleChanges: RippleBattleChange[] = [];

    const beforeBattles = beforeRec?.battles ?? [];
    const afterBattles = afterRec?.battles ?? [];

    const beforeByKey = new Map<string, BattleRecord>();
    for (const b of beforeBattles) {
      beforeByKey.set(`${b.nodeId}|${b.attackerOwner}`, b);
    }
    const afterByKey = new Map<string, BattleRecord>();
    for (const b of afterBattles) {
      afterByKey.set(`${b.nodeId}|${b.attackerOwner}`, b);
    }

    for (const [key, afterB] of afterByKey.entries()) {
      const beforeB = beforeByKey.get(key);
      const nodeName = formatBattleLocationName(afterPresent, afterB);
      const foughtTactically = cascade.foughtTacticallyKeys.has(
        `${t}|${afterB.nodeId}|${afterB.attackerOwner}`,
      );

      if (t === targetTurn && afterB.nodeId === targetNodeId && afterB.attackerOwner === 'player') {
        battleChanges.push({
          turn: t,
          nodeId: afterB.nodeId,
          nodeName,
          kind: 'rewritten_target',
          attackerOwner: afterB.attackerOwner,
          defenderOwner: afterB.defenderOwner,
          ...(beforeB ? { previousWinner: beforeB.winner } : {}),
          newWinner: afterB.winner,
          ownershipFlipped: afterB.ownershipFlipped,
          foughtTactically,
        });
      } else if (!beforeB) {
        battleChanges.push({
          turn: t,
          nodeId: afterB.nodeId,
          nodeName,
          kind: 'new_battle',
          attackerOwner: afterB.attackerOwner,
          defenderOwner: afterB.defenderOwner,
          newWinner: afterB.winner,
          ownershipFlipped: afterB.ownershipFlipped,
          foughtTactically,
        });
      } else if (
        beforeB.winner !== afterB.winner ||
        beforeB.ownershipFlipped !== afterB.ownershipFlipped ||
        beforeB.attackerPower !== afterB.attackerPower ||
        beforeB.defenderTotalPower !== afterB.defenderTotalPower
      ) {
        battleChanges.push({
          turn: t,
          nodeId: afterB.nodeId,
          nodeName,
          kind: 'altered_battle',
          attackerOwner: afterB.attackerOwner,
          defenderOwner: afterB.defenderOwner,
          previousWinner: beforeB.winner,
          newWinner: afterB.winner,
          ownershipFlipped: beforeB.winner !== afterB.winner || afterB.ownershipFlipped,
          foughtTactically,
        });
      }
    }

    for (const [key, beforeB] of beforeByKey.entries()) {
      if (!afterByKey.has(key)) {
        const nodeName = formatBattleLocationName(afterPresent, beforeB);
        battleChanges.push({
          turn: t,
          nodeId: beforeB.nodeId,
          nodeName,
          kind: 'prevented_battle',
          attackerOwner: beforeB.attackerOwner,
          defenderOwner: beforeB.defenderOwner,
          previousWinner: beforeB.winner,
          ownershipFlipped: false,
          foughtTactically: false,
        });
      }
    }

    const ownershipChanges: TurnRippleTrace['ownershipChanges'] = [];
    if (t < presentTurn) {
      const beforeEnd =
        t + 1 < presentTurn
          ? beforeRecords.get(t + 1)?.startSnapshot
          : beforePresent;
      const afterEnd =
        t + 1 < presentTurn
          ? candidateRecords.get(t + 1)?.startSnapshot
          : afterPresent;
      if (beforeEnd && afterEnd) {
        for (const nodeId of afterEnd.nodeOrder) {
          const bn = beforeEnd.nodes[nodeId];
          const an = afterEnd.nodes[nodeId];
          if (bn && an && bn.owner !== an.owner) {
            ownershipChanges.push({
              nodeId,
              nodeName: an.name,
              ownerBefore: bn.owner,
              ownerAfter: an.owner,
            });
          }
        }
      }
    }

    const disruptedCommands = cascade.disruptionsByTurn.get(t) ?? [];

    if (
      battleChanges.length > 0 ||
      ownershipChanges.length > 0 ||
      disruptedCommands.length > 0
    ) {
      turnTraces.push({
        turn: t,
        battleChanges,
        ownershipChanges,
        disruptedCommands: disruptedCommands.map((d) => ({ ...d })),
      });
    }
  }

  const paradoxEvents: GrandfatherParadoxEvent[] = [];
  const seenParadoxIds = new Set<string>();
  for (const orphan of cascade.paradoxOrphans) {
    const injectedId = `${orphan.consumedUnitId}@${orphan.interventionId}`;
    if (seenParadoxIds.has(injectedId)) continue;
    seenParadoxIds.add(injectedId);

    const survivingUnit = findUnitInState(afterPresent, injectedId);
    const interv =
      orphan.interventionId === cascade.interventionRecord.id
        ? cascade.interventionRecord
        : [...candidateRecords.values()]
            .flatMap((r) => r.interventions)
            .find((i) => i.id === orphan.interventionId);
    const arch =
      survivingUnit?.archetype ??
      interv?.injectedUnits.find((u) => u.id === injectedId)?.archetype ??
      'frigate';

    paradoxEvents.push({
      consumedUnitId: orphan.consumedUnitId,
      injectedUnitId: injectedId,
      archetype: arch,
      survivedInPresent: survivingUnit !== undefined,
      reason: `Origin of ${orphan.consumedUnitId} was erased before Turn ${orphan.turn} departure; ${injectedId} is Chronally Unmoored (-35% power).`,
    });
  }

  const incomeBefore = computePassiveIncomeSum(
    beforeRecords,
    beforePresent,
    targetTurn,
    presentTurn,
    config,
  );
  const incomeAfter = computePassiveIncomeSum(
    candidateRecords,
    afterPresent,
    targetTurn,
    presentTurn,
    config,
  );
  const passiveAlloyGainDelta = incomeAfter.alloy - incomeBefore.alloy;
  const passiveChronoGainDelta = incomeAfter.chrono - incomeBefore.chrono;
  const netAlloyDelta = afterPresent.alloy - beforePresent.alloy;
  const netChronoDelta = afterPresent.chronoCharge - beforePresent.chronoCharge;
  const chronoSpentOnJump = cascade.interventionRecord.chronoCost;
  const spendBefore = computeProductionSpendAlloy(
    beforeRecords,
    targetTurn,
    presentTurn,
    config,
  );
  const spendAfter = computeProductionSpendAlloy(
    candidateRecords,
    targetTurn,
    presentTurn,
    config,
  );
  const productionSpendDelta =
    passiveAlloyGainDelta - netAlloyDelta !== 0
      ? passiveAlloyGainDelta - netAlloyDelta
      : spendAfter.alloySpend - spendBefore.alloySpend;

  const economyBreakdown: RippleEconomyBreakdown = {
    chronoSpentOnJump,
    passiveChronoGainDelta,
    netChronoDelta,
    productionSpendDelta,
    passiveAlloyGainDelta,
    netAlloyDelta,
  };

  return {
    ...baseRipple,
    chronoSpent: cascade.interventionRecord.chronoCost,
    scarMultiplier: cascade.costBreakdown.scarMultiplier,
    anchorDiscountApplied: cascade.costBreakdown.anchorDiscountApplied,
    turnTraces,
    paradoxEvents,
    economyBreakdown,
  };
}

export class StrategicTimelineEngine {
  private readonly config: StrategicConfig;
  private presentState: StrategicState;
  private readonly turnRecords: Map<number, TurnRecord>;
  private nextInterventionSeq: number;
  private nextHistoricalEditSeq: number;
  private nextWaveSeq: number;
  private activeWaves: InternalTimeWave[];
  private lastWaveImpactRipple: TimelineRippleSummary | null;
  private activeTurnResolution: ActiveTurnResolution | null;
  private activeWaveStepSession: ActiveWaveStepSession | null;
  private activeCascadeResolution: ActiveCascadeResolution | null;

  constructor(options: StrategicEngineOptions = {}) {
    this.config = options.config ?? DEFAULT_STRATEGIC_CONFIG;
    validateStrategicConfig(this.config);

    const seed = options.seed ?? DEFAULT_RNG_SEED;
    const playerFaction =
      options.playerFaction ?? this.config.defaultPlayerFaction ?? 'hegemony';
    const initial = createInitialState(this.config, seed, playerFaction);
    this.presentState = cloneState(initial);
    this.turnRecords = new Map<number, TurnRecord>();
    this.turnRecords.set(1, {
      turn: 1,
      startSnapshot: cloneState(initial),
      commands: [],
      interventions: [],
      battleOverrides: [],
      battles: [],
      playerIntel: computeTurnIntelSnapshot(initial, [], undefined),
      crystallized: false,
    });
    this.nextInterventionSeq = 1;
    this.nextHistoricalEditSeq = 1;
    this.nextWaveSeq = 1;
    this.activeWaves = [];
    this.lastWaveImpactRipple = null;
    this.activeTurnResolution = null;
    this.activeWaveStepSession = null;
    this.activeCascadeResolution = null;
  }

  public getConfig(): StrategicConfig {
    return this.config;
  }

  public getPlayerFaction(): MajorFactionId {
    return this.presentState.playerFaction;
  }

  public getFactionProfile(): FactionProfileConfig | undefined {
    return this.config.factionProfiles?.[this.presentState.playerFaction];
  }

  public getCurrentTurn(): number {
    return this.presentState.turn;
  }

  public getMatchStatus(): MatchStatus {
    return this.presentState.matchStatus;
  }

  public isInContestedCollapse(): boolean {
    return Boolean(this.presentState.contestedCollapse);
  }

  public getMaxCrystallizationHorizon(): number {
    return Math.max(
      this.config.eventHorizonTurns,
      this.config.maxCrystallizationHorizon ?? this.config.eventHorizonTurns,
    );
  }

  public getPlayerTemporalReach(
    state: StrategicState = this.presentState,
  ): number {
    const profile = this.config.factionProfiles?.[state.playerFaction];
    const baseReach =
      profile?.startingTemporalReach ?? this.config.eventHorizonTurns;
    const bonus = state.temporalReachBonus ?? 0;
    return Math.min(this.getMaxCrystallizationHorizon(), baseReach + bonus);
  }

  public getWaveSpeedTurnsPerRound(): number {
    return Math.max(2, this.config.waveSpeedTurnsPerRound ?? 3);
  }

  public getActiveTimeWaves(): TimeWaveRecord[] {
    const presentTurn = this.presentState.turn;
    return [...this.activeWaves]
      .sort((a, b) => a.currentCrestTurn - b.currentCrestTurn)
      .map((w) => this.toPublicTimeWaveRecord(w, presentTurn));
  }

  public getLastWaveImpactRipple(): TimelineRippleSummary | null {
    return this.lastWaveImpactRipple
      ? {
          ...this.lastWaveImpactRipple,
          flippedNodeIds: [...this.lastWaveImpactRipple.flippedNodeIds],
          nodeDiffs: this.lastWaveImpactRipple.nodeDiffs.map((d) => ({ ...d })),
          turnTraces: this.lastWaveImpactRipple.turnTraces.map((tr) => ({
            turn: tr.turn,
            battleChanges: tr.battleChanges.map((b) => ({ ...b })),
            ownershipChanges: tr.ownershipChanges.map((o) => ({ ...o })),
            disruptedCommands: tr.disruptedCommands.map((c) => ({ ...c })),
          })),
          paradoxEvents: this.lastWaveImpactRipple.paradoxEvents.map((p) => ({
            ...p,
          })),
          economyBreakdown: { ...this.lastWaveImpactRipple.economyBreakdown },
        }
      : null;
  }

  public clearLastWaveImpactRipple(): void {
    this.lastWaveImpactRipple = null;
  }

  public getPresentState(): StrategicState {
    if (this.activeTurnResolution) {
      return cloneState(this.activeTurnResolution.simState);
    }
    if (this.activeCascadeResolution) {
      return cloneState(this.activeCascadeResolution.simState);
    }
    return cloneState(this.presentState);
  }

  public getPendingTurnBattle(): PendingTurnBattle | null {
    if (this.activeTurnResolution?.currentPendingBattle) {
      return clonePendingTurnBattle(
        this.activeTurnResolution.currentPendingBattle,
      );
    }
    if (this.activeWaveStepSession?.activeTask?.pendingWaveBattle) {
      return clonePendingTurnBattle(
        this.activeWaveStepSession.activeTask.pendingWaveBattle,
      );
    }
    return null;
  }

  public getPendingCascadeBattle(): PendingCascadeBattle | null {
    return this.activeCascadeResolution?.pendingCascadeBattle
      ? clonePendingCascadeBattle(
          this.activeCascadeResolution.pendingCascadeBattle,
        )
      : null;
  }

  public getTurnRecord(turn: number): TurnRecord | undefined {
    const record = this.turnRecords.get(turn);
    return record ? cloneTurnRecord(record) : undefined;
  }

  public getAllTurnRecords(): TurnRecord[] {
    const records: TurnRecord[] = [];
    for (let t = 1; t <= this.presentState.turn; t += 1) {
      const record = this.turnRecords.get(t);
      if (record) {
        records.push(cloneTurnRecord(record));
      }
    }
    return records;
  }

  public isTurnMutable(turn: number): boolean {
    const currentTurn = this.presentState.turn;
    if (!Number.isInteger(turn) || turn < 1 || turn >= currentTurn) {
      return false;
    }
    const turnsBack = currentTurn - turn;
    if (turnsBack > this.getPlayerTemporalReach()) {
      return false;
    }
    const record = this.turnRecords.get(turn);
    return record !== undefined && !record.crystallized;
  }

  public isTurnCrystallized(turn: number): boolean {
    const record = this.turnRecords.get(turn);
    return record ? record.crystallized : false;
  }

  public isTurnUnderWaveProjection(turn: number): boolean {
    if (turn >= this.presentState.turn || this.activeWaves.length === 0) {
      return false;
    }
    const minCrest = Math.min(
      ...this.activeWaves.map((w) => w.currentCrestTurn),
    );
    return turn >= minCrest;
  }

  /**
   * Returns the live commandable state for `turn`:
   * - For `turn >= currentTurn`, returns Present state.
   * - For `turn < currentTurn`, returns `turn`'s post-command pre-battle planning state,
   *   incorporating optimistic upstream projections from any active Time Waves at `crest <= turn`.
   */
  public getTurnPlanningState(turn: number): StrategicState {
    const currentTurn = this.presentState.turn;
    if (turn >= currentTurn) {
      return this.getPresentState();
    }
    const clamped = Math.max(1, turn);
    const targetRec = this.turnRecords.get(clamped);
    if (!targetRec) {
      return this.getPresentState();
    }

    const upstreamWaves = this.activeWaves.filter(
      (w) => w.currentCrestTurn <= clamped,
    );
    if (upstreamWaves.length === 0) {
      return this.simulateTurnPreBattle(targetRec);
    }

    const minCrest = Math.min(...upstreamWaves.map((w) => w.currentCrestTurn));
    const startRec = this.turnRecords.get(minCrest);
    if (!startRec) {
      return this.simulateTurnPreBattle(targetRec);
    }

    const missingRecallKeys = new Set<string>();
    let simState = cloneState(startRec.startSnapshot);

    for (let t = minCrest; t < clamped; t += 1) {
      const rec = this.turnRecords.get(t);
      if (!rec) break;
      applyReinforceInterventionsForTurn(simState, rec.interventions);
      applyDownstreamCommandsForTurn(
        simState,
        rec.commands,
        t,
        this.config,
        missingRecallKeys,
      );
      planRivalTurn(simState, this.config);
      const pendingIntercepts = extractHeadOnIntercepts(simState);
      const resolution: ActiveTurnResolution = {
        completedTurn: t,
        simState,
        interventionsForTurn: rec.interventions,
        battleOverridesForTurn: rec.battleOverrides ?? [],
        newBattleOverrides: [],
        pendingIntercepts,
        activeInterceptSpec: null,
        nodeIndex: 0,
        nodeGroupsPrepared: false,
        remainingGroups: [],
        currentPendingBattle: null,
        battles: [],
      };
      stepTurnResolution(resolution, this.config, { interactive: false });
    }

    applyReinforceInterventionsForTurn(simState, targetRec.interventions);
    applyDownstreamCommandsForTurn(
      simState,
      targetRec.commands,
      clamped,
      this.config,
      missingRecallKeys,
    );
    return simState;
  }

  public getTurnSnapshot(turn: number): StrategicState {
    const currentTurn = this.presentState.turn;
    if (turn >= currentTurn) {
      return this.getPresentState();
    }
    const clamped = Math.max(1, turn);
    const rec = this.turnRecords.get(clamped);
    return rec ? cloneState(rec.startSnapshot) : this.getPresentState();
  }

  public getNodeVisibility(
    turn: number = this.presentState.turn,
  ): TurnIntelSnapshot {
    const currentTurn = this.presentState.turn;
    const clamped = Math.max(1, Math.min(currentTurn, turn));
    if (clamped === currentTurn) {
      const rec = this.turnRecords.get(currentTurn);
      const prevIntel =
        currentTurn > 1
          ? this.turnRecords.get(currentTurn - 1)?.playerIntel
          : undefined;
      return computeTurnIntelSnapshot(
        this.getPresentState(),
        rec?.battles ?? [],
        prevIntel,
      );
    }

    if (this.isTurnUnderWaveProjection(clamped)) {
      const upstreamWaves = this.activeWaves.filter(
        (w) => w.currentCrestTurn <= clamped,
      );
      const minCrest = Math.min(...upstreamWaves.map((w) => w.currentCrestTurn));
      const startRec = this.turnRecords.get(minCrest);
      if (startRec) {
        const missingRecallKeys = new Set<string>();
        const simState = cloneState(startRec.startSnapshot);
        let rollingIntel =
          minCrest > 1
            ? this.turnRecords.get(minCrest - 1)?.playerIntel
            : undefined;

        for (let t = minCrest; t < clamped; t += 1) {
          const rec = this.turnRecords.get(t);
          if (!rec) break;
          applyReinforceInterventionsForTurn(simState, rec.interventions);
          applyDownstreamCommandsForTurn(
            simState,
            rec.commands,
            t,
            this.config,
            missingRecallKeys,
          );
          const preBattle = cloneState(simState);
          planRivalTurn(simState, this.config);
          const pendingIntercepts = extractHeadOnIntercepts(simState);
          const resolution: ActiveTurnResolution = {
            completedTurn: t,
            simState,
            interventionsForTurn: rec.interventions,
            battleOverridesForTurn: rec.battleOverrides ?? [],
            newBattleOverrides: [],
            pendingIntercepts,
            activeInterceptSpec: null,
            nodeIndex: 0,
            nodeGroupsPrepared: false,
            remainingGroups: [],
            currentPendingBattle: null,
            battles: [],
          };
          stepTurnResolution(resolution, this.config, { interactive: false });
          rollingIntel = computeTurnIntelSnapshot(
            preBattle,
            resolution.battles,
            rollingIntel,
          );
        }

        const targetRec = this.turnRecords.get(clamped);
        if (targetRec) {
          applyReinforceInterventionsForTurn(simState, targetRec.interventions);
          applyDownstreamCommandsForTurn(
            simState,
            targetRec.commands,
            clamped,
            this.config,
            missingRecallKeys,
          );
          return computeTurnIntelSnapshot(
            simState,
            targetRec.battles,
            rollingIntel,
          );
        }
      }
    }

    const rec = this.turnRecords.get(clamped);
    if (rec?.playerIntel) {
      return cloneTurnIntelSnapshot(rec.playerIntel);
    }
    const prevIntel =
      clamped > 1 ? this.turnRecords.get(clamped - 1)?.playerIntel : undefined;
    const rawState = this.isTurnMutable(clamped)
      ? this.getTurnPlanningState(clamped)
      : this.getTurnSnapshot(clamped);
    return computeTurnIntelSnapshot(rawState, rec?.battles ?? [], prevIntel);
  }

  public getPlayerTurnView(turn: number): {
    state: StrategicState;
    intel: TurnIntelSnapshot;
  } {
    const currentTurn = this.presentState.turn;
    const clamped = Math.max(1, Math.min(currentTurn, turn));
    const state =
      clamped === currentTurn
        ? this.getPresentState()
        : this.isTurnMutable(clamped)
          ? this.getTurnPlanningState(clamped)
          : this.getTurnSnapshot(clamped);

    const intel = this.getNodeVisibility(clamped);

    for (const nodeId of state.nodeOrder) {
      const node = state.nodes[nodeId];
      const intelRecord = intel[nodeId];
      if (!node || !intelRecord) continue;
      if (intelRecord.visibility === 'fogged') {
        node.fleet = [];
        node.productionQueue = [];
        node.maskedFleet = true;
        node.owner = intelRecord.lastKnownOwner;
        node.defenseTier = intelRecord.lastKnownDefenseTier;
        node.activeTurrets = intelRecord.lastKnownDefenseTier;
        node.structures = [...intelRecord.lastKnownStructures];
      }
    }

    state.pendingAttacks = state.pendingAttacks.filter((atk) => {
      if (atk.attackerOwner === 'player') {
        return true;
      }
      const fromVisible = intel[atk.fromNodeId]?.visibility === 'visible';
      const toVisible = intel[atk.targetNodeId]?.visibility === 'visible';
      return fromVisible || toVisible;
    });

    return {
      state,
      intel,
    };
  }

  /**
   * Projects what the Present state would look like if all active in-flight Time Waves
   * reached the Present right now via deterministic auto-resolve.
   */
  public getProjectedPresentAfterWaves(): StrategicState {
    if (this.activeWaves.length === 0) {
      return cloneState(this.presentState);
    }
    const currentTurn = this.presentState.turn;
    const minCrest = Math.min(
      ...this.activeWaves.map((w) => w.currentCrestTurn),
    );
    const startRec = this.turnRecords.get(minCrest);
    if (!startRec) {
      return cloneState(this.presentState);
    }

    const missingRecallKeys = new Set<string>();
    const simState = cloneState(startRec.startSnapshot);

    for (let t = minCrest; t < currentTurn; t += 1) {
      const rec = this.turnRecords.get(t);
      if (!rec) break;
      applyReinforceInterventionsForTurn(simState, rec.interventions);
      applyDownstreamCommandsForTurn(
        simState,
        rec.commands,
        t,
        this.config,
        missingRecallKeys,
      );
      planRivalTurn(simState, this.config);
      const pendingIntercepts = extractHeadOnIntercepts(simState);
      const resolution: ActiveTurnResolution = {
        completedTurn: t,
        simState,
        interventionsForTurn: rec.interventions,
        battleOverridesForTurn: rec.battleOverrides ?? [],
        newBattleOverrides: [],
        pendingIntercepts,
        activeInterceptSpec: null,
        nodeIndex: 0,
        nodeGroupsPrepared: false,
        remainingGroups: [],
        currentPendingBattle: null,
        battles: [],
      };
      stepTurnResolution(resolution, this.config, { interactive: false });
    }

    const presentRec = this.turnRecords.get(currentTurn);
    if (presentRec) {
      applyReinforceInterventionsForTurn(simState, presentRec.interventions);
      applyDownstreamCommandsForTurn(
        simState,
        presentRec.commands,
        currentTurn,
        this.config,
        missingRecallKeys,
      );
    }

    return simState;
  }

  public getWaveImpactPreview(): WaveNodeImpactPreview[] {
    if (this.activeWaves.length === 0) {
      return [];
    }
    const present = this.presentState;
    const projected = this.getProjectedPresentAfterWaves();
    const waves = this.getActiveTimeWaves();
    const earliestEtaTurns = Math.min(...waves.map((w) => w.etaTurns));

    const previews: WaveNodeImpactPreview[] = [];
    for (const nodeId of present.nodeOrder) {
      const nowNode = present.nodes[nodeId];
      const projNode = projected.nodes[nodeId];
      if (!nowNode || !projNode) continue;
      const ownershipWillFlip = nowNode.owner !== projNode.owner;
      if (ownershipWillFlip || nowNode.fleet.length !== projNode.fleet.length) {
        previews.push({
          nodeId,
          nodeName: nowNode.name,
          ownerNow: nowNode.owner,
          projectedOwner: projNode.owner,
          ownershipWillFlip,
          fleetCountNow: nowNode.fleet.length,
          projectedFleetCount: projNode.fleet.length,
          earliestEtaTurns,
        });
      }
    }
    return previews;
  }

  private guardPlayerCommand(): ActionResult<Record<string, never>> | null {
    if (this.presentState.matchStatus !== 'ongoing') {
      return {
        ok: false,
        error: 'MATCH_FINISHED',
        message: 'Match has already ended.',
      };
    }
    if (
      this.activeTurnResolution ||
      this.activeWaveStepSession ||
      this.activeCascadeResolution
    ) {
      return {
        ok: false,
        error: 'TURN_RESOLUTION_PENDING',
        message: 'Resolve pending battles before issuing new commands.',
      };
    }
    return null;
  }

  private guardTemporalAction(): ActionResult<Record<string, never>> | null {
    const base = this.guardPlayerCommand();
    if (base) return base;
    if (this.presentState.contestedCollapse) {
      return {
        ok: false,
        error: 'TEMPORAL_CORE_OFFLINE',
        message:
          'Homeworld Temporal Core is occupied! Hold out until active Time Waves impact the Present.',
      };
    }
    return null;
  }

  public produceUnit(
    nodeId: string,
    archetype: UnitArchetypeId,
  ): ActionResult<{
    unit?: UnitInstance;
    job?: ProductionJob;
    state: StrategicState;
  }> {
    const guard = this.guardPlayerCommand();
    if (guard && !guard.ok) return guard;

    const command: TurnCommand = {
      type: 'produce_unit',
      nodeId,
      archetype,
    };
    const result = applyCommandToState(this.presentState, command, this.config);
    if (!result.ok) {
      return result;
    }

    const currentRecord = this.turnRecords.get(this.presentState.turn);
    if (currentRecord) {
      currentRecord.commands.push(command);
    }

    return {
      ok: true,
      ...(result.spawnedUnit ? { unit: result.spawnedUnit } : {}),
      ...(result.queuedJob ? { job: result.queuedJob } : {}),
      state: cloneState(this.presentState),
    };
  }

  public queueStructureProduction(
    nodeId: string,
    structureId: StructureTypeId,
  ): ActionResult<{
    job?: ProductionJob;
    state: StrategicState;
  }> {
    const guard = this.guardPlayerCommand();
    if (guard && !guard.ok) return guard;

    const command: TurnCommand = {
      type: 'produce_structure',
      nodeId,
      structureId,
    };
    const result = applyCommandToState(this.presentState, command, this.config);
    if (!result.ok) {
      return result;
    }

    const currentRecord = this.turnRecords.get(this.presentState.turn);
    if (currentRecord) {
      currentRecord.commands.push(command);
    }

    return {
      ok: true,
      ...(result.queuedJob ? { job: result.queuedJob } : {}),
      state: cloneState(this.presentState),
    };
  }

  public cancelProduction(
    nodeId: string,
    jobId: string,
  ): ActionResult<{ state: StrategicState }> {
    const guard = this.guardPlayerCommand();
    if (guard && !guard.ok) return guard;

    const command: TurnCommand = {
      type: 'cancel_production',
      nodeId,
      jobId,
    };
    const result = applyCommandToState(this.presentState, command, this.config);
    if (!result.ok) {
      return result;
    }

    const currentRecord = this.turnRecords.get(this.presentState.turn);
    if (currentRecord) {
      currentRecord.commands.push(command);
    }

    return {
      ok: true,
      state: cloneState(this.presentState),
    };
  }

  public dispatchFleet(
    fromNodeId: string,
    toNodeId: string,
    unitIds: string[],
  ): ActionResult<{ state: StrategicState }> {
    const guard = this.guardPlayerCommand();
    if (guard && !guard.ok) return guard;

    const command: TurnCommand = {
      type: 'dispatch_fleet',
      fromNodeId,
      toNodeId,
      unitIds: [...unitIds],
    };
    const result = applyCommandToState(this.presentState, command, this.config);
    if (!result.ok) {
      return result;
    }

    const currentRecord = this.turnRecords.get(this.presentState.turn);
    if (currentRecord) {
      currentRecord.commands.push(command);
    }

    return {
      ok: true,
      state: cloneState(this.presentState),
    };
  }

  /**
   * Hegemony perk: deploys a Chronal Anchor on an owned node, granting a 25% Chrono cost
   * discount on backward projections launched from that node. Cleared if the node is captured.
   */
  public deployChronalAnchor(
    nodeId: string,
  ): ActionResult<{ state: StrategicState }> {
    const guard = this.guardPlayerCommand();
    if (guard && !guard.ok) return guard;

    const command: TurnCommand = {
      type: 'deploy_anchor',
      nodeId,
      alloyCost: this.config.anchorAlloyCost ?? 25,
      chronoCost: this.config.anchorChronoCost ?? 10,
    };
    const result = applyCommandToState(this.presentState, command, this.config);
    if (!result.ok) {
      return result;
    }

    const currentRecord = this.turnRecords.get(this.presentState.turn);
    if (currentRecord) {
      currentRecord.commands.push(command);
    }

    return {
      ok: true,
      state: cloneState(this.presentState),
    };
  }

  /**
   * Vanguard perk: borrows an elite unit from the future into the Present at a
   * player-owned node for Chrono-Charge, creating a 3-turn Temporal Debt timer.
   */
  public borrowFromFuture(
    nodeId: string,
    archetype: UnitArchetypeId,
  ): ActionResult<{
    unit: UnitInstance;
    debt: TemporalDebtEntry;
    state: StrategicState;
  }> {
    const guard = this.guardTemporalAction();
    if (guard && !guard.ok) return guard;

    const command: TurnCommand = {
      type: 'borrow_from_future',
      nodeId,
      archetype,
    };
    const result = applyCommandToState(this.presentState, command, this.config);
    if (!result.ok) {
      return result;
    }

    const currentRecord = this.turnRecords.get(this.presentState.turn);
    if (currentRecord) {
      currentRecord.commands.push(command);
    }

    return {
      ok: true,
      unit: result.spawnedUnit!,
      debt: result.borrowedDebt!,
      state: cloneState(this.presentState),
    };
  }

  /**
   * Builds a Deep-Time Chronoscope at an owned Chrono Relay node in the Present,
   * expanding the player faction's Temporal Reach toward `maxCrystallizationHorizon`.
   */
  public upgradeChronoscope(
    nodeId: string,
  ): ActionResult<{ newReach: number; state: StrategicState }> {
    const guard = this.guardTemporalAction();
    if (guard && !guard.ok) return guard;

    const currentReach = this.getPlayerTemporalReach();
    const maxHorizon = this.getMaxCrystallizationHorizon();
    if (currentReach >= maxHorizon) {
      return {
        ok: false,
        error: 'MAX_HORIZON_REACHED',
        message: `Temporal Reach is already at the universe crystallization cap (${maxHorizon} turns).`,
      };
    }

    const command: TurnCommand = {
      type: 'upgrade_chronoscope',
      nodeId,
      alloyCost: this.config.chronoscopeAlloyCost ?? 40,
      chronoCost: this.config.chronoscopeChronoCost ?? 12,
      reachBonus: this.config.chronoscopeReachBonus ?? 4,
    };
    const result = applyCommandToState(this.presentState, command, this.config);
    if (!result.ok) {
      return result;
    }

    const currentRecord = this.turnRecords.get(this.presentState.turn);
    if (currentRecord) {
      currentRecord.commands.push(command);
    }

    return {
      ok: true,
      newReach: this.getPlayerTemporalReach(),
      state: cloneState(this.presentState),
    };
  }

  /**
   * Dual-Resource cost calculator for executing any strategic command on a mutable past turn:
   * - Validates local historical Alloy/units/queue on `getTurnPlanningState(targetTurn)`
   * - Prices Present Chrono-Charge by temporal depth, action weight/mass, scars, and anchor discount.
   */
  public calculateHistoricalCommandCost(
    targetTurn: number,
    spec: HistoricalActionSpec,
  ): ActionResult<HistoricalCommandCostBreakdown> {
    const currentTurn = this.presentState.turn;
    if (
      !Number.isInteger(targetTurn) ||
      targetTurn < 1 ||
      targetTurn >= currentTurn
    ) {
      return {
        ok: false,
        error: 'INVALID_TARGET_TURN',
        message: `Target turn ${targetTurn} must be a past turn in [1, ${currentTurn - 1}].`,
      };
    }

    const turnsBack = currentTurn - targetTurn;
    const reach = this.getPlayerTemporalReach();
    const targetRecord = this.turnRecords.get(targetTurn);
    if (turnsBack > reach || !targetRecord) {
      return {
        ok: false,
        error: 'PAST_EVENT_HORIZON',
        message: `Target turn ${targetTurn} is ${turnsBack} turns back, exceeding your ${reach}-turn Temporal Reach.`,
      };
    }

    if (targetRecord.crystallized) {
      return {
        ok: false,
        error: 'CRYSTALLIZED_TURN',
        message: `Turn ${targetTurn} has already crystallized into permanent history.`,
      };
    }

    const planningState = this.getTurnPlanningState(targetTurn);
    const profile = this.getFactionProfile();
    const depthMultiplier =
      profile && turnsBack > profile.shallowHorizonTurns
        ? 1 +
          (turnsBack - profile.shallowHorizonTurns) *
            profile.deepJumpPenaltyPerTurn
        : 1;
    const anchorDiscount = this.config.anchorLaunchDiscount ?? 0.75;

    let actionMass = 1;
    let historicalAlloyCost = 0;
    let historicalAlloyRefund = 0;
    let historicalCrystalCost = 0;
    let historicalCrystalRefund = 0;
    let rawChrono = 1;
    let focusNodeId: string | undefined;
    let anchorDiscountApplied = false;

    switch (spec.type) {
      case 'produce_unit': {
        const node = planningState.nodes[spec.nodeId];
        if (!node) {
          return {
            ok: false,
            error: 'NODE_NOT_FOUND',
            message: `Node "${spec.nodeId}" does not exist.`,
          };
        }
        if (node.owner !== 'player') {
          return {
            ok: false,
            error: 'NOT_PLAYER_NODE',
            message: `${node.name} was not player-controlled on Turn ${targetTurn}.`,
          };
        }
        if (
          profile &&
          !profile.buildableArchetypes.includes(spec.archetype)
        ) {
          return {
            ok: false,
            error: 'INVALID_ARCHETYPE_FOR_FACTION',
            message: `${profile.name} cannot manufacture ${spec.archetype}.`,
          };
        }
        if (node.productionQueue.length >= this.config.maxProductionQueuePerNode) {
          return {
            ok: false,
            error: 'PRODUCTION_QUEUE_FULL',
            message: `${node.name} production queue on Turn ${targetTurn} is full (${this.config.maxProductionQueuePerNode} max).`,
          };
        }
        const arch = this.config.unitArchetypes[spec.archetype];
        const metalCost = getUnitMetalCost(arch);
        const crystalCost = getUnitCrystalCost(arch);
        if (planningState.metal < metalCost) {
          return {
            ok: false,
            error: 'INSUFFICIENT_ALLOY',
            message: `Turn ${targetTurn} local Metal insufficient: need ${metalCost}M for ${arch.name}, had ${planningState.metal}M.`,
          };
        }
        if (planningState.crystal < crystalCost) {
          return {
            ok: false,
            error: 'INSUFFICIENT_CRYSTAL',
            message: `Turn ${targetTurn} local Crystal insufficient: need ${crystalCost}C for ${arch.name}, had ${planningState.crystal}C.`,
          };
        }
        focusNodeId = node.id;
        actionMass = arch.mass;
        historicalAlloyCost = metalCost;
        historicalCrystalCost = crystalCost;
        const rate = this.config.historicalProduceChronoPerMass ?? 2;
        rawChrono = actionMass * turnsBack * rate;
        if (node.isAnchored) {
          anchorDiscountApplied = true;
        }
        break;
      }

      case 'produce_structure': {
        const node = planningState.nodes[spec.nodeId];
        if (!node) {
          return {
            ok: false,
            error: 'NODE_NOT_FOUND',
            message: `Node "${spec.nodeId}" does not exist.`,
          };
        }
        if (node.owner !== 'player') {
          return {
            ok: false,
            error: 'NOT_PLAYER_NODE',
            message: `${node.name} was not player-controlled on Turn ${targetTurn}.`,
          };
        }
        if (node.productionQueue.length >= this.config.maxProductionQueuePerNode) {
          return {
            ok: false,
            error: 'PRODUCTION_QUEUE_FULL',
            message: `${node.name} production queue on Turn ${targetTurn} is full (${this.config.maxProductionQueuePerNode} max).`,
          };
        }
        const defs = getStructureDefinitions(this.config);
        const def = defs[spec.structureId];
        if (!def) {
          return {
            ok: false,
            error: 'STRUCTURE_LIMIT_REACHED',
            message: `Unknown structure "${spec.structureId}".`,
          };
        }
        if (
          def.requiresTimeGate &&
          !node.structures.includes('time_gate') &&
          !node.isChronoRelay
        ) {
          return {
            ok: false,
            error: 'TIME_GATE_REQUIRED',
            message: `${def.name} requires a completed Time Gate at ${node.name} on Turn ${targetTurn}.`,
          };
        }
        const builtCount = node.structures.filter((s) => s === def.id).length;
        const queuedCount = node.productionQueue.filter(
          (j) => j.kind === 'structure' && j.structureId === def.id,
        ).length;
        if (builtCount + queuedCount >= def.maxPerNode) {
          return {
            ok: false,
            error: 'STRUCTURE_LIMIT_REACHED',
            message: `${node.name} reached the limit of ${def.maxPerNode} ${def.name}(s) on Turn ${targetTurn}.`,
          };
        }
        if (planningState.metal < def.metalCost) {
          return {
            ok: false,
            error: 'INSUFFICIENT_ALLOY',
            message: `Turn ${targetTurn} local Metal insufficient: need ${def.metalCost}M for ${def.name}, had ${planningState.metal}M.`,
          };
        }
        if (planningState.crystal < def.crystalCost) {
          return {
            ok: false,
            error: 'INSUFFICIENT_CRYSTAL',
            message: `Turn ${targetTurn} local Crystal insufficient: need ${def.crystalCost}C for ${def.name}, had ${planningState.crystal}C.`,
          };
        }
        focusNodeId = node.id;
        actionMass = Math.max(
          1,
          Math.ceil((def.metalCost + def.crystalCost) / 30),
        );
        historicalAlloyCost = def.metalCost;
        historicalCrystalCost = def.crystalCost;
        const rate = this.config.historicalProduceChronoPerMass ?? 2;
        rawChrono = actionMass * turnsBack * rate;
        if (node.isAnchored) {
          anchorDiscountApplied = true;
        }
        break;
      }

      case 'cancel_production': {
        const node = planningState.nodes[spec.nodeId];
        if (!node) {
          return {
            ok: false,
            error: 'NODE_NOT_FOUND',
            message: `Node "${spec.nodeId}" does not exist.`,
          };
        }
        if (node.owner !== 'player') {
          return {
            ok: false,
            error: 'NOT_PLAYER_NODE',
            message: `${node.name} was not player-controlled on Turn ${targetTurn}.`,
          };
        }
        const job = node.productionQueue.find((j) => j.id === spec.jobId);
        if (!job) {
          return {
            ok: false,
            error: 'PRODUCTION_JOB_NOT_FOUND',
            message: `Production job "${spec.jobId}" was not found at ${node.name} on Turn ${targetTurn}.`,
          };
        }
        focusNodeId = node.id;
        actionMass = 1;
        historicalAlloyRefund = job.metalCostPaid ?? job.costPaid;
        historicalCrystalRefund = job.crystalCostPaid ?? 0;
        rawChrono =
          turnsBack * (this.config.historicalCancelBaseChrono ?? 1);
        if (node.isAnchored) {
          anchorDiscountApplied = true;
        }
        break;
      }

      case 'dispatch_fleet': {
        const fromNode = planningState.nodes[spec.fromNodeId];
        const toNode = planningState.nodes[spec.toNodeId];
        if (!fromNode || !toNode) {
          return {
            ok: false,
            error: 'NODE_NOT_FOUND',
            message: `Invalid route "${spec.fromNodeId}" -> "${spec.toNodeId}".`,
          };
        }
        if (fromNode.owner !== 'player') {
          return {
            ok: false,
            error: 'NOT_PLAYER_NODE',
            message: `${fromNode.name} was not player-controlled on Turn ${targetTurn}.`,
          };
        }
        if (!fromNode.neighbors.includes(toNode.id)) {
          return {
            ok: false,
            error: 'NOT_ADJACENT',
            message: `Node "${toNode.name}" is not adjacent to "${fromNode.name}".`,
          };
        }
        if (toNode.isHomeworld && toNode.owner !== 'player') {
          return {
            ok: false,
            error: 'HOMEWORLD_ANCHORED',
            message: `Enemy Homeworld "${toNode.name}" is anchored to the Present and cannot be assaulted in past turns.`,
          };
        }
        if (spec.unitIds.length === 0) {
          return {
            ok: false,
            error: 'INVALID_UNIT_SELECTION',
            message: 'Select at least one historical unit to dispatch.',
          };
        }
        const unique = new Set(spec.unitIds);
        if (unique.size !== spec.unitIds.length) {
          return {
            ok: false,
            error: 'INVALID_UNIT_SELECTION',
            message: 'Duplicate unit IDs in historical fleet dispatch.',
          };
        }
        let massSum = 0;
        for (const uid of spec.unitIds) {
          const found = fromNode.fleet.find(
            (u) => u.id === uid && u.owner === 'player',
          );
          if (!found) {
            return {
              ok: false,
              error: 'INVALID_UNIT_SELECTION',
              message: `Unit "${uid}" was not stationed at ${fromNode.name} on Turn ${targetTurn}.`,
            };
          }
          if (found.movedThisTurn) {
            return {
              ok: false,
              error: 'UNIT_ALREADY_MOVED',
              message: `Unit "${uid}" already moved on Turn ${targetTurn}.`,
            };
          }
          massSum += found.mass;
        }
        focusNodeId = fromNode.id;
        actionMass = massSum;
        const rate = this.config.historicalDispatchChronoPerMass ?? 1.5;
        rawChrono = actionMass * turnsBack * rate;
        if (fromNode.isAnchored) {
          anchorDiscountApplied = true;
        }
        break;
      }

      case 'cancel_dispatch': {
        const matchedIdx = this.findMatchingDispatchCommandIndex(
          targetRecord,
          spec.fromNodeId,
          spec.toNodeId,
          spec.commandIndex,
        );
        if (matchedIdx === -1) {
          return {
            ok: false,
            error: 'ORDER_NOT_FOUND',
            message: `No matching fleet dispatch order found from "${spec.fromNodeId}" on Turn ${targetTurn}.`,
          };
        }
        focusNodeId = spec.fromNodeId;
        actionMass = 1;
        rawChrono =
          turnsBack * (this.config.historicalCancelBaseChrono ?? 1);
        if (planningState.nodes[spec.fromNodeId]?.isAnchored) {
          anchorDiscountApplied = true;
        }
        break;
      }

      case 'deploy_anchor': {
        if (profile && !profile.canDeployChronalAnchor) {
          return {
            ok: false,
            error: 'FACTION_ABILITY_LOCKED',
            message: `${profile.name} cannot deploy Chronal Anchors.`,
          };
        }
        const node = planningState.nodes[spec.nodeId];
        if (!node) {
          return {
            ok: false,
            error: 'NODE_NOT_FOUND',
            message: `Node "${spec.nodeId}" does not exist.`,
          };
        }
        if (node.owner !== 'player') {
          return {
            ok: false,
            error: 'NOT_PLAYER_NODE',
            message: `${node.name} was not player-controlled on Turn ${targetTurn}.`,
          };
        }
        if (node.isAnchored) {
          return {
            ok: false,
            error: 'NODE_ALREADY_ANCHORED',
            message: `${node.name} already has a Chronal Anchor on Turn ${targetTurn}.`,
          };
        }
        const alloyCost = this.config.anchorAlloyCost ?? 25;
        if (planningState.alloy < alloyCost) {
          return {
            ok: false,
            error: 'INSUFFICIENT_ALLOY',
            message: `Turn ${targetTurn} local Alloy insufficient: need ${alloyCost}A for Chronal Anchor, had ${planningState.alloy}A.`,
          };
        }
        focusNodeId = node.id;
        actionMass = 2;
        historicalAlloyCost = alloyCost;
        rawChrono = (this.config.anchorChronoCost ?? 10) + turnsBack * 2;
        break;
      }
    }

    const baseChronoCost = Math.max(1, Math.ceil(rawChrono));
    const discounted = anchorDiscountApplied
      ? rawChrono * anchorDiscount
      : rawChrono;
    const scarCount = focusNodeId
      ? targetRecord.interventions.filter((i) => i.targetNodeId === focusNodeId)
          .length
      : 0;
    const scarMultiplier = 1 + scarCount;
    const chronoCost = Math.max(
      1,
      Math.ceil(discounted * depthMultiplier * scarMultiplier),
    );

    return {
      ok: true,
      targetTurn,
      turnsBack,
      actionType: spec.type,
      actionMass,
      historicalAlloyCost,
      historicalAlloyRefund,
      historicalCrystalCost,
      historicalCrystalRefund,
      baseChronoCost,
      depthMultiplier,
      scarCount,
      scarMultiplier,
      anchorDiscountApplied,
      chronoCost,
    };
  }

  /**
   * Executes a command directly on a mutable past turn (`targetTurn`), deducting Chrono-Charge
   * immediately from the Present and spawning/attaching to a finite-speed Time Wave.
   */
  public issueHistoricalCommand(
    targetTurn: number,
    spec: HistoricalActionSpec,
  ): ActionResult<{
    chronoCost: number;
    wave: TimeWaveRecord;
    turnState: StrategicState;
    presentState: StrategicState;
  }> {
    const guard = this.guardTemporalAction();
    if (guard && !guard.ok) return guard;

    const costCheck = this.calculateHistoricalCommandCost(targetTurn, spec);
    if (!costCheck.ok) {
      return costCheck;
    }

    if (this.presentState.chronoCharge < costCheck.chronoCost) {
      return {
        ok: false,
        error: 'INSUFFICIENT_CHRONO_CHARGE',
        message: `Need ${costCheck.chronoCost} Chrono-Charge for Turn ${targetTurn} ${spec.type}, have ${this.presentState.chronoCharge}.`,
      };
    }

    const targetRecord = this.turnRecords.get(targetTurn)!;
    const currentTurn = this.presentState.turn;
    const editId = `hist_${this.nextHistoricalEditSeq}`;
    this.nextHistoricalEditSeq += 1;

    // Check whether this command could execute on the unprojected pre-wave snapshot of targetTurn.
    const unprojectedPreWaveState = this.simulateTurnPreBattle(targetRecord);
    let executableWithoutUpstreamWave = false;
    let histCommandToAppend: TurnCommand | null = null;
    let summary = `T${targetTurn} Historical Edit`;

    switch (spec.type) {
      case 'produce_unit': {
        const arch = this.config.unitArchetypes[spec.archetype];
        const testCmd: TurnCommand = {
          type: 'produce_unit',
          nodeId: spec.nodeId,
          archetype: spec.archetype,
          historicalCommandId: editId,
        };
        executableWithoutUpstreamWave = applyCommandToState(
          cloneState(unprojectedPreWaveState),
          testCmd,
          this.config,
        ).ok;
        histCommandToAppend = testCmd;
        const nodeName =
          this.presentState.nodes[spec.nodeId]?.name ?? spec.nodeId;
        summary = `T${targetTurn} Queue ${arch.name} @ ${nodeName}`;
        break;
      }

      case 'produce_structure': {
        const defs = getStructureDefinitions(this.config);
        const def = defs[spec.structureId];
        const testCmd: TurnCommand = {
          type: 'produce_structure',
          nodeId: spec.nodeId,
          structureId: spec.structureId,
          historicalCommandId: editId,
        };
        executableWithoutUpstreamWave = applyCommandToState(
          cloneState(unprojectedPreWaveState),
          testCmd,
          this.config,
        ).ok;
        histCommandToAppend = testCmd;
        const nodeName =
          this.presentState.nodes[spec.nodeId]?.name ?? spec.nodeId;
        summary = `T${targetTurn} Queue ${def?.name ?? spec.structureId} @ ${nodeName}`;
        break;
      }

      case 'cancel_production': {
        const testCmd: TurnCommand = {
          type: 'cancel_production',
          nodeId: spec.nodeId,
          jobId: spec.jobId,
        };
        executableWithoutUpstreamWave = applyCommandToState(
          cloneState(unprojectedPreWaveState),
          testCmd,
          this.config,
        ).ok;
        histCommandToAppend = testCmd;
        const nodeName =
          this.presentState.nodes[spec.nodeId]?.name ?? spec.nodeId;
        summary = `T${targetTurn} Cancel Build @ ${nodeName}`;
        break;
      }

      case 'dispatch_fleet': {
        const testCmd: TurnCommand = {
          type: 'dispatch_fleet',
          fromNodeId: spec.fromNodeId,
          toNodeId: spec.toNodeId,
          unitIds: [...spec.unitIds],
        };
        executableWithoutUpstreamWave = applyCommandToState(
          cloneState(unprojectedPreWaveState),
          testCmd,
          this.config,
        ).ok;
        histCommandToAppend = testCmd;
        const fromName =
          this.presentState.nodes[spec.fromNodeId]?.name ?? spec.fromNodeId;
        const toName =
          this.presentState.nodes[spec.toNodeId]?.name ?? spec.toNodeId;
        summary = `T${targetTurn} Dispatch ${spec.unitIds.length} ship(s) ${fromName} -> ${toName}`;
        break;
      }

      case 'cancel_dispatch': {
        const idx = this.findMatchingDispatchCommandIndex(
          targetRecord,
          spec.fromNodeId,
          spec.toNodeId,
          spec.commandIndex,
        );
        if (idx === -1) {
          return {
            ok: false,
            error: 'ORDER_NOT_FOUND',
            message: `No matching dispatch order found on Turn ${targetTurn}.`,
          };
        }
        targetRecord.commands.splice(idx, 1);
        executableWithoutUpstreamWave = true;
        const fromName =
          this.presentState.nodes[spec.fromNodeId]?.name ?? spec.fromNodeId;
        summary = `T${targetTurn} Cancel Dispatch from ${fromName}`;
        break;
      }

      case 'deploy_anchor': {
        const testCmd: TurnCommand = {
          type: 'deploy_anchor',
          nodeId: spec.nodeId,
          alloyCost: costCheck.historicalAlloyCost,
          chronoCost: 0,
        };
        executableWithoutUpstreamWave = applyCommandToState(
          cloneState(unprojectedPreWaveState),
          testCmd,
          this.config,
        ).ok;
        histCommandToAppend = testCmd;
        const nodeName =
          this.presentState.nodes[spec.nodeId]?.name ?? spec.nodeId;
        summary = `T${targetTurn} Deploy Anchor @ ${nodeName}`;
        break;
      }
    }

    if (histCommandToAppend) {
      targetRecord.commands.push(histCommandToAppend);
    }

    // Deduct Present Chrono-Charge immediately and record meta-cost on currentTurn.
    const metaCostCmd: TurnCommand = {
      type: 'temporal_edit_cost',
      editId,
      targetTurn,
      chronoCost: costCheck.chronoCost,
      description: summary,
    };
    this.presentState.chronium -= costCheck.chronoCost;
    syncEconomyMirrors(this.presentState);
    this.turnRecords.get(currentTurn)!.commands.push(metaCostCmd);

    const wave = this.registerWaveForHistoricalEdit(
      targetTurn,
      summary,
      executableWithoutUpstreamWave,
    );

    return {
      ok: true,
      chronoCost: costCheck.chronoCost,
      wave: this.toPublicTimeWaveRecord(wave, currentTurn),
      turnState: this.getTurnPlanningState(targetTurn),
      presentState: cloneState(this.presentState),
    };
  }

  /**
   * Prices a 0-Hop Vertical Chronoport (`originNode === targetNode`) from Present to `targetTurn`.
   */
  public calculateTemporalJumpCost(
    targetTurn: number,
    unitIds: readonly string[],
    targetNodeId: string,
  ): ActionResult<InterventionCostBreakdown> {
    return this.calculateInterventionCost(targetTurn, unitIds, targetNodeId, {
      enforceZeroHopOrigin: true,
    });
  }

  /**
   * Prepares a backward fleet jump (`T-0 -> T-k`) enforcing Strict 0-Hop Chronoporting
   * (`originNode === targetNode`, allowing friendly Homeworld arrival) + Jump Arrival Recovery
   * (`movedThisTurn = true` on `T-k`).
   */
  public prepareTemporalJump(
    request: TemporalJumpRequest,
  ): ActionResult<PreparedIntervention> {
    return this.prepareIntervention(request, {
      allowFriendlyReinforce: true,
      enforceZeroHopOrigin: true,
      applyArrivalRecovery: true,
    });
  }

  /**
   * Launches a physical backward fleet jump (`T-0 -> T-k`) under finite-speed Time Wave
   * and Strict 0-Hop Chronoport + Jump Arrival Recovery rules:
   * - Units may only chronoport to the exact node they occupy in the Present (`Δspace = 0`).
   * - Jumped units and Chrono-Charge are removed from `presentState` (`T-0`) immediately!
   * - Arriving units spend `targetTurn` in Jump Arrival Recovery (`movedThisTurn = true`),
   *   defending or fighting at `targetNodeId` on `targetTurn` and becoming mobile on `targetTurn + 1`.
   */
  public launchTemporalJump(
    request: TemporalJumpRequest,
  ): ActionResult<{
    intervention: TemporalInterventionRecord;
    wave: TimeWaveRecord;
    turnState: StrategicState;
    presentState: StrategicState;
  }> {
    const prep = this.prepareIntervention(request, {
      allowFriendlyReinforce: true,
      enforceZeroHopOrigin: true,
      applyArrivalRecovery: true,
    });
    if (!prep.ok) {
      return prep;
    }

    const currentTurn = this.presentState.turn;
    const interventionRecord: TemporalInterventionRecord = {
      id: prep.interventionId,
      kind: prep.kind ?? 'strike',
      executedAtTurn: currentTurn,
      targetTurn: prep.targetTurn,
      targetNodeId: prep.targetNodeId,
      turnsBack: prep.turnsBack,
      totalMass: prep.totalMass,
      chronoCost: prep.chronoCost,
      consumedUnitIds: [...prep.consumedUnitIds],
      injectedUnits: cloneUnits(prep.injectedUnits),
      ...(request.tacticalOutcome
        ? {
            tacticalOutcome: cloneTacticalOutcomeOverride(
              request.tacticalOutcome,
            ),
          }
        : {}),
    };

    const departureCmd: TurnCommand = {
      type: 'temporal_departure',
      interventionId: prep.interventionId,
      targetTurn: prep.targetTurn,
      targetNodeId: prep.targetNodeId,
      chronoCost: prep.chronoCost,
      consumedUnitIds: [...prep.consumedUnitIds],
      isZeroHop: true,
    };

    const depRes = applyCommandToState(
      this.presentState,
      departureCmd,
      this.config,
    );
    if (!depRes.ok) {
      return depRes;
    }

    this.turnRecords
      .get(prep.targetTurn)!
      .interventions.push(cloneIntervention(interventionRecord));
    this.turnRecords.get(currentTurn)!.commands.push(departureCmd);
    this.nextInterventionSeq += 1;

    const verb =
      interventionRecord.kind === 'reinforce' ? 'Reinforce' : 'Strike';
    const summary = `T${prep.targetTurn} ${verb} ${prep.targetNodeName} (${prep.injectedUnits.length}u from T${currentTurn})`;
    const wave = this.registerWaveForHistoricalEdit(
      prep.targetTurn,
      summary,
      true,
    );

    return {
      ok: true,
      intervention: cloneIntervention(interventionRecord),
      wave: this.toPublicTimeWaveRecord(wave, currentTurn),
      turnState: this.getTurnPlanningState(prep.targetTurn),
      presentState: cloneState(this.presentState),
    };
  }

  /**
   * Projects idle player units stationed at an active Time Gate on `sourceTurn` forward
   * to `targetTurn` (`sourceTurn < targetTurn <= presentTurn`) at the same node (requiring
   * an active player-controlled Time Gate on `targetTurn` as well).
   */
  public projectUnitsForward(
    request: ForwardProjectionRequest,
  ): ActionResult<{
    chronoCost: number;
    recalledUnits: UnitInstance[];
    wave: TimeWaveRecord;
    turnState: StrategicState;
    presentState: StrategicState;
  }> {
    const guard = this.guardTemporalAction();
    if (guard && !guard.ok) return guard;

    const { sourceTurn, targetTurn, nodeId, unitIds } = request;
    const currentTurn = this.presentState.turn;
    if (
      !Number.isInteger(sourceTurn) ||
      sourceTurn < 1 ||
      sourceTurn >= currentTurn
    ) {
      return {
        ok: false,
        error: 'INVALID_TARGET_TURN',
        message: `Source turn ${sourceTurn} must be in [1, ${currentTurn - 1}].`,
      };
    }

    if (!this.isTurnMutable(sourceTurn)) {
      return {
        ok: false,
        error: this.isTurnCrystallized(sourceTurn)
          ? 'CRYSTALLIZED_TURN'
          : 'PAST_EVENT_HORIZON',
        message: `Turn ${sourceTurn} is outside your mutable Temporal Reach.`,
      };
    }

    if (
      !Number.isInteger(targetTurn) ||
      targetTurn <= sourceTurn ||
      targetTurn > currentTurn
    ) {
      return {
        ok: false,
        error: 'INVALID_TARGET_TURN',
        message: `Target turn ${targetTurn} must be in [${sourceTurn + 1}, ${currentTurn}].`,
      };
    }

    if (targetTurn < currentTurn && !this.isTurnMutable(targetTurn)) {
      return {
        ok: false,
        error: this.isTurnCrystallized(targetTurn)
          ? 'CRYSTALLIZED_TURN'
          : 'PAST_EVENT_HORIZON',
        message: `Target turn ${targetTurn} is outside your mutable Temporal Reach.`,
      };
    }

    if (unitIds.length === 0 || new Set(unitIds).size !== unitIds.length) {
      return {
        ok: false,
        error: 'INVALID_UNIT_SELECTION',
        message: 'Select unique idle units at the Time Gate to project forward.',
      };
    }

    const sourcePlanning = this.getTurnPlanningState(sourceTurn);
    const sourceNode = sourcePlanning.nodes[nodeId];
    if (!sourceNode) {
      return {
        ok: false,
        error: 'NODE_NOT_FOUND',
        message: `Node "${nodeId}" does not exist.`,
      };
    }
    if (sourceNode.owner !== 'player') {
      return {
        ok: false,
        error: 'NOT_PLAYER_NODE',
        message: `${sourceNode.name} must be player-controlled on Turn ${sourceTurn} to project units forward.`,
      };
    }
    if (
      !sourceNode.structures.includes('time_gate') &&
      !sourceNode.isChronoRelay
    ) {
      return {
        ok: false,
        error: 'TIME_GATE_REQUIRED',
        message: `${sourceNode.name} requires an active Time Gate on Turn ${sourceTurn} to project units forward.`,
      };
    }

    const allowLegacyPresentFallback =
      targetTurn === currentTurn && this.config.requireTimeGateForJump === false;
    if (!allowLegacyPresentFallback) {
      const targetPlanning =
        targetTurn === currentTurn
          ? this.presentState
          : this.getTurnPlanningState(targetTurn);
      const targetNode = targetPlanning.nodes[nodeId];
      if (!targetNode) {
        return {
          ok: false,
          error: 'NODE_NOT_FOUND',
          message: `Node "${nodeId}" does not exist.`,
        };
      }
      if (targetNode.owner !== 'player') {
        return {
          ok: false,
          error: 'NOT_PLAYER_NODE',
          message: `${targetNode.name} must be player-controlled on Turn ${targetTurn} to receive forward-projected units.`,
        };
      }
      if (
        !targetNode.structures.includes('time_gate') &&
        !targetNode.isChronoRelay
      ) {
        return {
          ok: false,
          error: 'TIME_GATE_REQUIRED',
          message: `${targetNode.name} requires an active Time Gate on Turn ${targetTurn} to receive forward-projected units.`,
        };
      }
    }

    const projecting: UnitInstance[] = [];
    let totalMass = 0;
    for (const uid of unitIds) {
      const unit = sourceNode.fleet.find(
        (u) => u.id === uid && u.owner === 'player',
      );
      if (!unit) {
        return {
          ok: false,
          error: 'INVALID_UNIT_SELECTION',
          message: `Unit "${uid}" is not stationed at ${sourceNode.name} on Turn ${sourceTurn}.`,
        };
      }
      if (unit.movedThisTurn) {
        return {
          ok: false,
          error: 'UNIT_ALREADY_MOVED',
          message: `Unit "${uid}" already moved on Turn ${sourceTurn} and cannot project forward.`,
        };
      }
      if (unit.unmoored) {
        return {
          ok: false,
          error: 'UNIT_UNMOORED',
          message: `Unit "${uid}" is Chronally Unmoored; hold 1 idle turn at ${sourceNode.name} before jumping.`,
        };
      }
      projecting.push(cloneUnit(unit));
      totalMass += unit.mass;
    }

    const turnsForward = targetTurn - sourceTurn;
    const rate = this.config.recallChronoPerMassPerTurn ?? 1;
    const chronoCost = Math.max(1, Math.ceil(totalMass * turnsForward * rate));
    if (this.presentState.chronium < chronoCost) {
      return {
        ok: false,
        error: 'INSUFFICIENT_CHRONO_CHARGE',
        message: `Need ${chronoCost} Chronium to project fleet forward ${turnsForward} turns, have ${this.presentState.chronium}.`,
      };
    }

    const recallId = `recall_${this.nextHistoricalEditSeq}`;
    this.nextHistoricalEditSeq += 1;

    const preparedArrivalUnits = projecting.map((u) => {
      const cleaned = cloneUnit(u);
      delete cleaned.chronalDriftTurns;
      cleaned.movedThisTurn = true;
      recomputeUnitEffectivePower(cleaned, this.config);
      return cleaned;
    });

    const targetLabel =
      targetTurn === currentTurn ? 'Present' : `T${targetTurn}`;
    const summary = `T${sourceTurn} Recall ${projecting.length} ship(s) from ${sourceNode.name} -> ${targetLabel}`;

    const sourceRecord = this.turnRecords.get(sourceTurn)!;
    const departureCmd: TurnCommand = {
      type: 'temporal_recall_departure',
      recallId,
      nodeId,
      unitIds: [...unitIds],
    };
    const unprojectedOk = applyCommandToState(
      this.simulateTurnPreBattle(sourceRecord),
      departureCmd,
      this.config,
    ).ok;

    if (targetTurn === currentTurn) {
      const arrivalCmd: TurnCommand = {
        type: 'temporal_recall_arrival',
        recallId,
        sourceTurn,
        targetTurn: currentTurn,
        fallbackNodeId: nodeId,
        chronoCost,
        recalledUnits: preparedArrivalUnits,
      };
      const arrivalRes = applyCommandToState(
        this.presentState,
        arrivalCmd,
        this.config,
      );
      if (!arrivalRes.ok) {
        return arrivalRes;
      }
      sourceRecord.commands.push(departureCmd);
      this.turnRecords.get(currentTurn)!.commands.push(arrivalCmd);
    } else {
      this.presentState.chronium -= chronoCost;
      syncEconomyMirrors(this.presentState);
      this.turnRecords.get(currentTurn)!.commands.push({
        type: 'temporal_edit_cost',
        editId: recallId,
        targetTurn: sourceTurn,
        chronoCost,
        description: summary,
      });
      sourceRecord.commands.push(departureCmd);
      this.turnRecords.get(targetTurn)!.commands.push({
        type: 'temporal_recall_arrival',
        recallId,
        sourceTurn,
        targetTurn,
        fallbackNodeId: nodeId,
        chronoCost,
        paidInPresent: true,
        recalledUnits: preparedArrivalUnits,
      });
    }

    const wave = this.registerWaveForHistoricalEdit(
      sourceTurn,
      summary,
      unprojectedOk,
    );

    return {
      ok: true,
      chronoCost,
      recalledUnits: cloneUnits(preparedArrivalUnits),
      wave: this.toPublicTimeWaveRecord(wave, currentTurn),
      turnState: this.getTurnPlanningState(targetTurn),
      presentState: cloneState(this.presentState),
    };
  }

  /**
   * Slings units stationed idle at a controlled past Time Gate forward to the Present.
   */
  public recallUnitsToPresent(
    sourceTurn: number,
    relayNodeId: string,
    unitIds: readonly string[],
  ): ActionResult<{
    chronoCost: number;
    recalledUnits: UnitInstance[];
    wave: TimeWaveRecord;
    presentState: StrategicState;
  }> {
    return this.projectUnitsForward({
      sourceTurn,
      targetTurn: this.presentState.turn,
      nodeId: relayNodeId,
      unitIds,
    });
  }

  public calculateBackwardTransferCost(
    targetTurn: number,
    metal: number,
    crystal: number,
  ): ActionResult<BackwardTransferCostBreakdown> {
    const currentTurn = this.presentState.turn;
    if (
      !Number.isInteger(targetTurn) ||
      targetTurn < 1 ||
      targetTurn >= currentTurn
    ) {
      return {
        ok: false,
        error: 'INVALID_TARGET_TURN',
        message: `Target turn ${targetTurn} must be a past turn in [1, ${currentTurn - 1}].`,
      };
    }

    const turnsBack = currentTurn - targetTurn;
    const reach = this.getPlayerTemporalReach();
    const targetRecord = this.turnRecords.get(targetTurn);
    if (turnsBack > reach || !targetRecord) {
      return {
        ok: false,
        error: 'PAST_EVENT_HORIZON',
        message: `Target turn ${targetTurn} is ${turnsBack} turns back, exceeding your ${reach}-turn Temporal Reach.`,
      };
    }
    if (targetRecord.crystallized) {
      return {
        ok: false,
        error: 'CRYSTALLIZED_TURN',
        message: `Turn ${targetTurn} has already crystallized into permanent history.`,
      };
    }

    if (
      !Number.isFinite(metal) ||
      !Number.isFinite(crystal) ||
      !Number.isInteger(metal) ||
      !Number.isInteger(crystal) ||
      metal < 0 ||
      crystal < 0 ||
      metal + crystal <= 0
    ) {
      return {
        ok: false,
        error: 'INVALID_RESOURCE_AMOUNT',
        message: 'Transfer amounts must be non-negative integers totaling > 0.',
      };
    }

    const taxRate = this.config.backwardTransferTaxRate ?? 0.35;
    const metalReceived = Math.floor(metal * (1 - taxRate));
    const crystalReceived = Math.floor(crystal * (1 - taxRate));
    const scarCount = targetRecord.commands.filter(
      (c) => c.type === 'temporal_resource_arrival',
    ).length;
    const scarMultiplier = 1 + scarCount;
    const rate = this.config.backwardTransferChronoPerVolumePerTurn ?? 0.05;
    const chronoCost = Math.max(
      2,
      Math.ceil((metal + crystal * 1.5) * turnsBack * rate * scarMultiplier),
    );

    return {
      ok: true,
      turnsBack,
      metalSent: metal,
      crystalSent: crystal,
      metalReceived,
      crystalReceived,
      taxRate,
      scarCount,
      scarMultiplier,
      chronoCost,
    };
  }

  public transferResourcesBackward(
    request: BackwardResourceTransferRequest,
  ): ActionResult<{
    wave: TimeWaveRecord;
    metalReceived: number;
    crystalReceived: number;
    chronoCost: number;
    turnState: StrategicState;
    presentState: StrategicState;
  }> {
    const guard = this.guardTemporalAction();
    if (guard && !guard.ok) return guard;

    const costRes = this.calculateBackwardTransferCost(
      request.targetTurn,
      request.metal,
      request.crystal,
    );
    if (!costRes.ok) {
      return costRes;
    }

    if (this.presentState.metal < costRes.metalSent) {
      return {
        ok: false,
        error: 'INSUFFICIENT_ALLOY',
        message: `Need ${costRes.metalSent} Metal in Present to transfer backward, have ${this.presentState.metal}.`,
      };
    }
    if (this.presentState.crystal < costRes.crystalSent) {
      return {
        ok: false,
        error: 'INSUFFICIENT_CRYSTAL',
        message: `Need ${costRes.crystalSent} Crystal in Present to transfer backward, have ${this.presentState.crystal}.`,
      };
    }
    if (this.presentState.chronium < costRes.chronoCost) {
      return {
        ok: false,
        error: 'INSUFFICIENT_CHRONO_CHARGE',
        message: `Need ${costRes.chronoCost} Chronium to transfer resources to Turn ${request.targetTurn}, have ${this.presentState.chronium}.`,
      };
    }

    const currentTurn = this.presentState.turn;
    const transferId = `xfer_${this.nextHistoricalEditSeq}`;
    this.nextHistoricalEditSeq += 1;

    const departureCmd: TurnCommand = {
      type: 'temporal_resource_departure',
      transferId,
      targetTurn: request.targetTurn,
      metalSent: costRes.metalSent,
      crystalSent: costRes.crystalSent,
      chronoCost: costRes.chronoCost,
    };
    const depRes = applyCommandToState(
      this.presentState,
      departureCmd,
      this.config,
    );
    if (!depRes.ok) {
      return depRes;
    }

    const arrivalCmd: TurnCommand = {
      type: 'temporal_resource_arrival',
      transferId,
      sourcePresentTurn: currentTurn,
      metalReceived: costRes.metalReceived,
      crystalReceived: costRes.crystalReceived,
    };

    const targetRecord = this.turnRecords.get(request.targetTurn)!;
    targetRecord.commands.unshift(arrivalCmd);
    this.turnRecords.get(currentTurn)!.commands.push(departureCmd);

    const summary = `T${request.targetTurn} Transfer +${costRes.metalReceived}M/+${costRes.crystalReceived}C from T${currentTurn}`;
    const wave = this.registerWaveForHistoricalEdit(
      request.targetTurn,
      summary,
      true,
    );

    return {
      ok: true,
      wave: this.toPublicTimeWaveRecord(wave, currentTurn),
      metalReceived: costRes.metalReceived,
      crystalReceived: costRes.crystalReceived,
      chronoCost: costRes.chronoCost,
      turnState: this.getTurnPlanningState(request.targetTurn),
      presentState: cloneState(this.presentState),
    };
  }

  private findMatchingDispatchCommandIndex(
    record: TurnRecord,
    fromNodeId: string,
    toNodeId?: string,
    commandIndex?: number,
  ): number {
    if (commandIndex !== undefined) {
      const cmd = record.commands[commandIndex];
      if (
        cmd &&
        cmd.type === 'dispatch_fleet' &&
        cmd.fromNodeId === fromNodeId &&
        (toNodeId === undefined || cmd.toNodeId === toNodeId)
      ) {
        return commandIndex;
      }
      return -1;
    }
    for (let i = record.commands.length - 1; i >= 0; i -= 1) {
      const cmd = record.commands[i];
      if (
        cmd &&
        cmd.type === 'dispatch_fleet' &&
        cmd.fromNodeId === fromNodeId &&
        (toNodeId === undefined || cmd.toNodeId === toNodeId)
      ) {
        return i;
      }
    }
    return -1;
  }

  private toPublicTimeWaveRecord(
    wave: InternalTimeWave,
    presentTurn: number,
  ): TimeWaveRecord {
    const netCatchup = Math.max(1, wave.speedTurnsPerRound - 1);
    const gap = Math.max(0, presentTurn - wave.currentCrestTurn);
    const etaTurns = Math.max(1, Math.ceil(gap / netCatchup));
    return cloneTimeWaveRecord({
      id: wave.id,
      sourceTurn: wave.sourceTurn,
      createdAtPresentTurn: wave.createdAtPresentTurn,
      currentCrestTurn: wave.currentCrestTurn,
      speedTurnsPerRound: wave.speedTurnsPerRound,
      etaTurns,
      summary: wave.summaries.join(' · '),
    });
  }

  private registerWaveForHistoricalEdit(
    targetTurn: number,
    summary: string,
    executableWithoutUpstreamWave: boolean,
  ): InternalTimeWave {
    const exactExisting = this.activeWaves.find(
      (w) => w.currentCrestTurn === targetTurn,
    );
    if (exactExisting) {
      exactExisting.summaries.push(summary);
      return exactExisting;
    }

    const upstreamWaves = this.activeWaves
      .filter((w) => w.currentCrestTurn < targetTurn)
      .sort((a, b) => a.currentCrestTurn - b.currentCrestTurn);

    if (upstreamWaves.length > 0 && !executableWithoutUpstreamWave) {
      const carrier = upstreamWaves[0]!;
      carrier.summaries.push(summary);
      return carrier;
    }

    const wave: InternalTimeWave = {
      id: `wave_${this.nextWaveSeq}`,
      sourceTurn: targetTurn,
      createdAtPresentTurn: this.presentState.turn,
      currentCrestTurn: targetTurn,
      speedTurnsPerRound: this.getWaveSpeedTurnsPerRound(),
      summaries: [summary],
    };
    this.nextWaveSeq += 1;
    this.activeWaves.push(wave);
    return wave;
  }

  /**
   * Vanguard perk: settles an active Temporal Debt by surrendering a newly manufactured,
   * non-borrowed matching unit stationed at any player-owned node.
   */
  public repayTemporalDebt(
    debtId: string,
    unitId: string,
  ): ActionResult<{ state: StrategicState }> {
    const guard = this.guardPlayerCommand();
    if (guard && !guard.ok) return guard;

    const command: TurnCommand = {
      type: 'repay_temporal_debt',
      debtId,
      unitId,
    };
    const result = applyCommandToState(this.presentState, command, this.config);
    if (!result.ok) {
      return result;
    }

    const currentRecord = this.turnRecords.get(this.presentState.turn);
    if (currentRecord) {
      currentRecord.commands.push(command);
    }

    return {
      ok: true,
      state: cloneState(this.presentState),
    };
  }

  public beginTurnResolution(): ActionResult<TurnResolutionStepResult> {
    if (this.presentState.matchStatus !== 'ongoing') {
      return {
        ok: false,
        error: 'MATCH_FINISHED',
        message: 'Match has already ended.',
      };
    }
    if (this.activeCascadeResolution) {
      return {
        ok: false,
        error: 'TURN_RESOLUTION_PENDING',
        message: 'Resolve pending cascade battles before ending the turn.',
      };
    }

    if (this.activeWaveStepSession?.activeTask?.pendingWaveBattle) {
      return {
        ok: true,
        status: 'awaiting_battle',
        battle: clonePendingTurnBattle(
          this.activeWaveStepSession.activeTask.pendingWaveBattle,
        ),
        state: cloneState(this.presentState),
      };
    }

    this.lastWaveImpactRipple = null;

    if (this.activeTurnResolution) {
      if (this.activeTurnResolution.currentPendingBattle) {
        return {
          ok: true,
          status: 'awaiting_battle',
          battle: clonePendingTurnBattle(
            this.activeTurnResolution.currentPendingBattle,
          ),
          state: cloneState(this.activeTurnResolution.simState),
        };
      }
    } else {
      const completedTurn = this.presentState.turn;
      const completedRecord = this.turnRecords.get(completedTurn);
      if (!completedRecord) {
        throw new Error(`Missing TurnRecord for active turn ${completedTurn}.`);
      }

      const simState = cloneState(this.presentState);
      planRivalTurn(simState, this.config);
      const pendingIntercepts = extractHeadOnIntercepts(simState);

      this.activeTurnResolution = {
        completedTurn,
        simState,
        interventionsForTurn: completedRecord.interventions,
        battleOverridesForTurn: completedRecord.battleOverrides ?? [],
        newBattleOverrides: [],
        pendingIntercepts,
        activeInterceptSpec: null,
        nodeIndex: 0,
        nodeGroupsPrepared: false,
        remainingGroups: [],
        currentPendingBattle: null,
        battles: [],
      };
    }

    const pending = stepTurnResolution(
      this.activeTurnResolution,
      this.config,
      { interactive: true },
    );
    if (pending) {
      return {
        ok: true,
        status: 'awaiting_battle',
        battle: clonePendingTurnBattle(pending),
        state: cloneState(this.activeTurnResolution.simState),
      };
    }

    return {
      ok: true,
      ...this.commitCompletedTurnResolution(),
    };
  }

  public resolvePendingTurnBattle(
    tacticalOutcome?: TacticalOutcomeOverride,
  ): ActionResult<TurnResolutionStepResult> {
    if (this.activeWaveStepSession) {
      return this.resolvePendingWaveTurnBattle(tacticalOutcome);
    }

    const resolution = this.activeTurnResolution;
    if (!resolution || !resolution.currentPendingBattle) {
      return {
        ok: false,
        error: 'NO_PENDING_BATTLE',
        message: 'There is no pending turn battle awaiting resolution.',
      };
    }

    const pending = resolution.currentPendingBattle;
    const activeIntercept = resolution.activeInterceptSpec;
    const node = activeIntercept
      ? undefined
      : resolution.simState.nodes[pending.nodeId];
    if (!activeIntercept && !node) {
      throw new Error(`Missing node "${pending.nodeId}" during battle resolution.`);
    }

    const battleInput: BattleInput = {
      turn: pending.turn,
      nodeId: pending.nodeId,
      ...(pending.isIntercept !== undefined
        ? { isIntercept: pending.isIntercept }
        : {}),
      ...(pending.interceptEdge !== undefined
        ? {
            interceptEdge: [
              pending.interceptEdge[0],
              pending.interceptEdge[1],
            ] as [string, string],
          }
        : {}),
      attackerOwner: pending.attackerOwner,
      attackerUnits: pending.attackerUnits,
      injectedUnits: pending.injectedUnits,
      defenderOwner: pending.defenderOwner,
      defenderTier: pending.defenderTier,
      ...(pending.defenderActiveTurrets !== undefined
        ? { defenderActiveTurrets: pending.defenderActiveTurrets }
        : {}),
      defenderStaticPower: pending.defenderStaticPower,
      defenderUnits: pending.defenderUnits,
    };

    if (tacticalOutcome) {
      resolution.newBattleOverrides.push({
        nodeId: pending.nodeId,
        attackerOwner: pending.attackerOwner,
        ...(pending.isIntercept !== undefined
          ? { isIntercept: pending.isIntercept }
          : {}),
        ...(pending.interceptEdge !== undefined
          ? {
              interceptEdge: [
                pending.interceptEdge[0],
                pending.interceptEdge[1],
              ] as [string, string],
            }
          : {}),
        tacticalOutcome: cloneTacticalOutcomeOverride(tacticalOutcome),
      });
    }

    const battleRecord = tacticalOutcome
      ? resolveBattleWithTacticalOutcome(battleInput, tacticalOutcome)
      : resolveBattleStub(battleInput);

    resolution.battles.push(battleRecord);
    if (activeIntercept) {
      applyInterceptOutcomeToState(
        resolution.simState,
        activeIntercept,
        battleRecord,
      );
      resolution.activeInterceptSpec = null;
    } else if (node) {
      applyBattleRecordToNode(node, battleRecord, this.config);
    }
    resolution.currentPendingBattle = null;

    const nextPending = stepTurnResolution(resolution, this.config, {
      interactive: true,
    });
    if (nextPending) {
      return {
        ok: true,
        status: 'awaiting_battle',
        battle: clonePendingTurnBattle(nextPending),
        state: cloneState(resolution.simState),
      };
    }

    return {
      ok: true,
      ...this.commitCompletedTurnResolution(),
    };
  }

  public advanceTurn(): StrategicState {
    if (this.presentState.matchStatus !== 'ongoing') {
      return cloneState(this.presentState);
    }

    let step = this.beginTurnResolution();
    if (!step.ok) {
      return cloneState(this.presentState);
    }
    while (step.status === 'awaiting_battle') {
      const nextStep = this.resolvePendingTurnBattle();
      if (!nextStep.ok) {
        throw new Error(nextStep.message);
      }
      step = nextStep;
    }
    return step.state;
  }

  private commitCompletedTurnResolution(): TurnResolutionStepResult {
    const resolution = this.activeTurnResolution!;
    const completedRecord = this.turnRecords.get(resolution.completedTurn);
    if (!completedRecord) {
      throw new Error(
        `Missing TurnRecord for completed turn ${resolution.completedTurn}.`,
      );
    }

    completedRecord.battles = resolution.battles.map(cloneBattleRecord);
    if (resolution.newBattleOverrides.length > 0) {
      const existing = completedRecord.battleOverrides ?? [];
      completedRecord.battleOverrides = [
        ...existing,
        ...resolution.newBattleOverrides.map(cloneBattleOverrideRecord),
      ];
    }

    const prevTurnIntel =
      resolution.completedTurn > 1
        ? this.turnRecords.get(resolution.completedTurn - 1)?.playerIntel
        : undefined;
    const completedPreBattle = this.simulateTurnPreBattle(completedRecord);
    completedRecord.playerIntel = computeTurnIntelSnapshot(
      completedPreBattle,
      completedRecord.battles,
      prevTurnIntel,
    );

    const defeatMode = this.config.homeworldDefeatMode ?? 'wave_grace';
    if (
      resolution.simState.matchStatus === 'player_defeat' &&
      defeatMode === 'wave_grace' &&
      this.activeWaves.length > 0
    ) {
      resolution.simState.matchStatus = 'ongoing';
      resolution.simState.contestedCollapse = true;
    }

    this.presentState = resolution.simState;
    this.activeTurnResolution = null;

    const newPresentTurn = this.presentState.turn;
    this.turnRecords.set(newPresentTurn, {
      turn: newPresentTurn,
      startSnapshot: cloneState(this.presentState),
      commands: [],
      interventions: [],
      battleOverrides: [],
      battles: [],
      playerIntel: computeTurnIntelSnapshot(
        this.presentState,
        [],
        completedRecord.playerIntel,
      ),
      crystallized: false,
    });

    const presentBattles = completedRecord.battles.map(cloneBattleRecord);

    if (
      this.activeWaves.length > 0 &&
      this.presentState.matchStatus === 'ongoing'
    ) {
      const orderedWaves = [...this.activeWaves].sort(
        (a, b) => b.currentCrestTurn - a.currentCrestTurn,
      );
      this.activeWaveStepSession = {
        presentTurnBattles: presentBattles,
        pendingWaves: orderedWaves,
        activeTask: null,
      };
      return this.stepWaveAdvancementSession();
    }

    this.crystallizeExpiredTurns();

    return {
      status: 'completed',
      battles: presentBattles,
      state: cloneState(this.presentState),
    };
  }

  private crystallizeExpiredTurns(): void {
    const maxHorizon = this.getMaxCrystallizationHorizon();
    const presentTurn = this.presentState.turn;
    for (const [turnNumber, record] of this.turnRecords.entries()) {
      if (presentTurn - turnNumber > maxHorizon) {
        record.crystallized = true;
      }
    }
  }

  private buildNextWaveRoundTask(wave: InternalTimeWave): WaveRoundTask {
    const presentTurn = this.presentState.turn;
    const startTurn = wave.currentCrestTurn;
    const targetCrestTurn = Math.min(
      presentTurn,
      startTurn + wave.speedTurnsPerRound,
    );

    const beforeRecords = new Map<number, TurnRecord>();
    const candidateRecords = new Map<number, TurnRecord>();
    for (let t = startTurn; t <= presentTurn; t += 1) {
      const rec = this.turnRecords.get(t);
      if (rec) {
        beforeRecords.set(t, cloneTurnRecord(rec));
        candidateRecords.set(t, cloneTurnRecord(rec));
      }
    }

    const simState = cloneState(
      candidateRecords.get(startTurn)!.startSnapshot,
    );

    return {
      wave,
      startTurn,
      targetCrestTurn,
      simTurn: startTurn,
      simState,
      beforeRecords,
      candidateRecords,
      turnResolution: null,
      pendingWaveBattle: null,
      disruptionsByTurn: new Map<number, CausalDisruption[]>(),
      paradoxOrphans: [],
      missingRecallUnitKeys: new Set<string>(),
      foughtTacticallyKeys: new Set<string>(),
    };
  }

  private stepWaveAdvancementSession(): TurnResolutionStepResult {
    const session = this.activeWaveStepSession!;
    const presentTurn = this.presentState.turn;

    while (session.activeTask || session.pendingWaves.length > 0) {
      if (!session.activeTask) {
        const nextWave = session.pendingWaves.shift()!;
        session.activeTask = this.buildNextWaveRoundTask(nextWave);
      }

      const task = session.activeTask;

      while (task.simTurn < task.targetCrestTurn) {
        const t = task.simTurn;
        const rec = task.candidateRecords.get(t)!;

        if (!task.turnResolution) {
          if (t > task.startTurn) {
            rec.startSnapshot = cloneState(task.simState);
          }
          applyReinforceInterventionsForTurn(task.simState, rec.interventions);
          const adapted = applyDownstreamCommandsForTurn(
            task.simState,
            rec.commands,
            t,
            this.config,
            task.missingRecallUnitKeys,
          );
          if (adapted.disruptions.length > 0) {
            task.disruptionsByTurn.set(t, adapted.disruptions);
          }
          task.paradoxOrphans.push(...adapted.orphans);

          const preBattleSnapshot = cloneState(task.simState);
          const prevIntel =
            t > 1
              ? (task.candidateRecords.get(t - 1)?.playerIntel ??
                this.turnRecords.get(t - 1)?.playerIntel)
              : undefined;
          rec.playerIntel = computeTurnIntelSnapshot(
            preBattleSnapshot,
            rec.battles,
            prevIntel,
          );

          planRivalTurn(task.simState, this.config);
          const pendingIntercepts = extractHeadOnIntercepts(task.simState);

          task.turnResolution = {
            completedTurn: t,
            simState: task.simState,
            interventionsForTurn: rec.interventions,
            battleOverridesForTurn: rec.battleOverrides ?? [],
            newBattleOverrides: [],
            pendingIntercepts,
            activeInterceptSpec: null,
            nodeIndex: 0,
            nodeGroupsPrepared: false,
            remainingGroups: [],
            currentPendingBattle: null,
            battles: [],
          };
        }

        const previousBattles = task.beforeRecords.get(t)?.battles ?? [];
        let pausedCascade: PendingCascadeBattle | null = null;
        stepTurnResolution(task.turnResolution, this.config, {
          interactive: true,
          previousBattlesForTurn: previousBattles,
          onPauseCascadeBattle: (pending) => {
            pausedCascade = pending;
          },
        });

        if (pausedCascade) {
          const paused: PendingCascadeBattle = pausedCascade;
          const waveBattle: PendingTurnBattle = {
            ...clonePendingTurnBattle(paused),
            isWaveBattle: true,
            waveId: task.wave.id,
            waveReason: paused.reason,
            ...(paused.previousWinner !== undefined
              ? { previousWinner: paused.previousWinner }
              : {}),
          };
          task.pendingWaveBattle = waveBattle;
          return {
            status: 'awaiting_battle',
            battle: clonePendingTurnBattle(waveBattle),
            state: cloneState(this.presentState),
          };
        }

        rec.battles = task.turnResolution.battles.map(cloneBattleRecord);
        const prevIntel =
          t > 1
            ? (task.candidateRecords.get(t - 1)?.playerIntel ??
              this.turnRecords.get(t - 1)?.playerIntel)
            : undefined;
        rec.playerIntel = computeTurnIntelSnapshot(
          this.simulateTurnPreBattle(rec),
          rec.battles,
          prevIntel,
        );
        if (task.turnResolution.newBattleOverrides.length > 0) {
          const existing = rec.battleOverrides ?? [];
          rec.battleOverrides = [
            ...existing,
            ...task.turnResolution.newBattleOverrides.map(
              cloneBattleOverrideRecord,
            ),
          ];
        }

        task.turnResolution = null;
        task.simTurn += 1;
      }

      // Commit completed wave step `[task.startTurn .. task.targetCrestTurn]`.
      for (let t = task.startTurn; t < task.targetCrestTurn; t += 1) {
        const updatedRec = task.candidateRecords.get(t);
        if (updatedRec) {
          this.turnRecords.set(t, updatedRec);
        }
      }

      if (task.targetCrestTurn < presentTurn) {
        const crestRec = this.turnRecords.get(task.targetCrestTurn);
        if (crestRec) {
          crestRec.startSnapshot = cloneState(task.simState);
          const prevIntel =
            task.targetCrestTurn > 1
              ? (task.candidateRecords.get(task.targetCrestTurn - 1)
                  ?.playerIntel ??
                this.turnRecords.get(task.targetCrestTurn - 1)?.playerIntel)
              : undefined;
          crestRec.playerIntel = computeTurnIntelSnapshot(
            this.simulateTurnPreBattle(crestRec),
            crestRec.battles,
            prevIntel,
          );
        }
        task.wave.currentCrestTurn = task.targetCrestTurn;
      } else {
        // Wave Impact at Present!
        const beforePresent = cloneState(this.presentState);
        const presentRec = this.turnRecords.get(presentTurn)!;
        presentRec.startSnapshot = cloneState(task.simState);
        applyReinforceInterventionsForTurn(
          task.simState,
          presentRec.interventions,
        );
        const presentAdapted = applyDownstreamCommandsForTurn(
          task.simState,
          presentRec.commands,
          presentTurn,
          this.config,
          task.missingRecallUnitKeys,
        );
        if (presentAdapted.disruptions.length > 0) {
          task.disruptionsByTurn.set(presentTurn, presentAdapted.disruptions);
        }
        task.paradoxOrphans.push(...presentAdapted.orphans);

        const prevPresentIntel =
          presentTurn > 1
            ? (task.candidateRecords.get(presentTurn - 1)?.playerIntel ??
              this.turnRecords.get(presentTurn - 1)?.playerIntel)
            : undefined;
        presentRec.playerIntel = computeTurnIntelSnapshot(
          task.simState,
          presentRec.battles,
          prevPresentIntel,
        );

        this.presentState = cloneState(task.simState);
        this.lastWaveImpactRipple = this.buildWaveImpactRipple(
          beforePresent,
          this.presentState,
          task,
        );
        this.activeWaves = this.activeWaves.filter(
          (w) => w.id !== task.wave.id,
        );
      }

      session.activeTask = null;
    }

    // Merge any waves that landed on the exact same crest turn.
    const mergedByCrest = new Map<number, InternalTimeWave>();
    for (const w of this.activeWaves) {
      const existing = mergedByCrest.get(w.currentCrestTurn);
      if (existing) {
        existing.sourceTurn = Math.min(existing.sourceTurn, w.sourceTurn);
        existing.summaries.push(...w.summaries);
      } else {
        mergedByCrest.set(w.currentCrestTurn, w);
      }
    }
    this.activeWaves = [...mergedByCrest.values()];

    // Re-evaluate Present matchStatus & Contested Collapse after all wave steps this round.
    const rawStatus = evaluateMatchStatus(this.presentState, this.config);
    const defeatMode = this.config.homeworldDefeatMode ?? 'wave_grace';
    if (rawStatus === 'ongoing') {
      if (this.presentState.contestedCollapse !== undefined) {
        delete this.presentState.contestedCollapse;
      }
      this.presentState.matchStatus = 'ongoing';
    } else if (rawStatus === 'player_victory') {
      if (this.presentState.contestedCollapse !== undefined) {
        delete this.presentState.contestedCollapse;
      }
      this.presentState.matchStatus = 'player_victory';
    } else if (defeatMode === 'wave_grace' && this.activeWaves.length > 0) {
      this.presentState.matchStatus = 'ongoing';
      this.presentState.contestedCollapse = true;
    } else {
      if (this.presentState.contestedCollapse !== undefined) {
        delete this.presentState.contestedCollapse;
      }
      this.presentState.matchStatus = 'player_defeat';
    }

    const latestPresentRec = this.turnRecords.get(presentTurn);
    if (latestPresentRec && latestPresentRec.commands.length === 0) {
      latestPresentRec.startSnapshot = cloneState(this.presentState);
      const prevIntel =
        presentTurn > 1 ? this.turnRecords.get(presentTurn - 1)?.playerIntel : undefined;
      latestPresentRec.playerIntel = computeTurnIntelSnapshot(
        this.presentState,
        latestPresentRec.battles,
        prevIntel,
      );
    }

    this.crystallizeExpiredTurns();
    const presentBattles = session.presentTurnBattles;
    this.activeWaveStepSession = null;

    return {
      status: 'completed',
      battles: presentBattles,
      state: cloneState(this.presentState),
    };
  }

  private resolvePendingWaveTurnBattle(
    tacticalOutcome?: TacticalOutcomeOverride,
  ): ActionResult<TurnResolutionStepResult> {
    const session = this.activeWaveStepSession;
    const task = session?.activeTask;
    const pending = task?.pendingWaveBattle;
    const resolution = task?.turnResolution;

    if (!session || !task || !pending || !resolution) {
      return {
        ok: false,
        error: 'NO_PENDING_BATTLE',
        message: 'There is no pending Time Wave battle awaiting resolution.',
      };
    }

    const activeIntercept = resolution.activeInterceptSpec;
    const node = activeIntercept
      ? undefined
      : resolution.simState.nodes[pending.nodeId];
    if (!activeIntercept && !node) {
      throw new Error(`Missing node "${pending.nodeId}" during Time Wave battle.`);
    }

    const battleInput: BattleInput = {
      turn: pending.turn,
      nodeId: pending.nodeId,
      ...(pending.isIntercept !== undefined
        ? { isIntercept: pending.isIntercept }
        : {}),
      ...(pending.interceptEdge !== undefined
        ? {
            interceptEdge: [
              pending.interceptEdge[0],
              pending.interceptEdge[1],
            ] as [string, string],
          }
        : {}),
      attackerOwner: pending.attackerOwner,
      attackerUnits: pending.attackerUnits,
      injectedUnits: pending.injectedUnits,
      defenderOwner: pending.defenderOwner,
      defenderTier: pending.defenderTier,
      ...(pending.defenderActiveTurrets !== undefined
        ? { defenderActiveTurrets: pending.defenderActiveTurrets }
        : {}),
      defenderStaticPower: pending.defenderStaticPower,
      defenderUnits: pending.defenderUnits,
    };

    if (tacticalOutcome) {
      task.foughtTacticallyKeys.add(
        `${pending.turn}|${pending.nodeId}|${pending.attackerOwner}`,
      );
      resolution.newBattleOverrides.push({
        nodeId: pending.nodeId,
        attackerOwner: pending.attackerOwner,
        ...(pending.isIntercept !== undefined
          ? { isIntercept: pending.isIntercept }
          : {}),
        ...(pending.interceptEdge !== undefined
          ? {
              interceptEdge: [
                pending.interceptEdge[0],
                pending.interceptEdge[1],
              ] as [string, string],
            }
          : {}),
        tacticalOutcome: cloneTacticalOutcomeOverride(tacticalOutcome),
      });
    }

    const battleRecord = tacticalOutcome
      ? resolveBattleWithTacticalOutcome(battleInput, tacticalOutcome)
      : resolveBattleStub(battleInput);

    resolution.battles.push(battleRecord);
    if (activeIntercept) {
      applyInterceptOutcomeToState(
        resolution.simState,
        activeIntercept,
        battleRecord,
      );
      resolution.activeInterceptSpec = null;
    } else if (node) {
      applyBattleRecordToNode(node, battleRecord, this.config);
    }
    resolution.currentPendingBattle = null;
    task.pendingWaveBattle = null;

    return {
      ok: true,
      ...this.stepWaveAdvancementSession(),
    };
  }

  private buildWaveImpactRipple(
    beforePresent: StrategicState,
    afterPresent: StrategicState,
    task: WaveRoundTask,
  ): TimelineRippleSummary {
    const base = computeTimelineRipple(
      beforePresent,
      afterPresent,
      task.wave.sourceTurn,
      beforePresent.nodeOrder[0] ?? 'hegemony_home',
    );
    const turnTraces: TurnRippleTrace[] = [];
    for (let t = task.startTurn; t <= afterPresent.turn; t += 1) {
      const disrupted = task.disruptionsByTurn.get(t) ?? [];
      if (disrupted.length > 0) {
        turnTraces.push({
          turn: t,
          battleChanges: [],
          ownershipChanges: [],
          disruptedCommands: disrupted.map((d) => ({ ...d })),
        });
      }
    }

    const paradoxEvents: GrandfatherParadoxEvent[] = [];
    const seen = new Set<string>();
    for (const orphan of task.paradoxOrphans) {
      const injectedId = `${orphan.consumedUnitId}@${orphan.interventionId}`;
      if (seen.has(injectedId)) continue;
      seen.add(injectedId);
      const surviving = findUnitInState(afterPresent, injectedId);
      paradoxEvents.push({
        consumedUnitId: orphan.consumedUnitId,
        injectedUnitId: injectedId,
        archetype: surviving?.archetype ?? 'frigate',
        survivedInPresent: surviving !== undefined,
        reason: `Origin of ${orphan.consumedUnitId} was erased before Turn ${orphan.turn} departure; ${injectedId} is Chronally Unmoored (-35% power).`,
      });
    }

    return {
      ...base,
      turnTraces,
      paradoxEvents,
    };
  }

  public calculateInterventionCost(
    targetTurn: number,
    unitIds: readonly string[],
    targetNodeId?: string,
    options?: { enforceZeroHopOrigin?: boolean },
  ): ActionResult<InterventionCostBreakdown> {
    const currentTurn = this.presentState.turn;
    if (
      !Number.isInteger(targetTurn) ||
      targetTurn < 1 ||
      targetTurn >= currentTurn
    ) {
      return {
        ok: false,
        error: 'INVALID_TARGET_TURN',
        message: `Target turn ${targetTurn} must be a past turn in [1, ${currentTurn - 1}].`,
      };
    }

    const turnsBack = currentTurn - targetTurn;
    const reach = this.getPlayerTemporalReach();
    const targetRecord = this.turnRecords.get(targetTurn);
    if (turnsBack > reach || !targetRecord) {
      return {
        ok: false,
        error: 'PAST_EVENT_HORIZON',
        message: `Target turn ${targetTurn} is ${turnsBack} turns back, exceeding your ${reach}-turn event horizon.`,
      };
    }

    if (targetRecord.crystallized) {
      return {
        ok: false,
        error: 'CRYSTALLIZED_TURN',
        message: `Turn ${targetTurn} has already crystallized into permanent history.`,
      };
    }

    const selected = this.findPlayerUnitsWithNodesInPresent(unitIds);
    if (!selected) {
      return {
        ok: false,
        error: 'INVALID_UNIT_SELECTION',
        message: 'Strike force must specify unique, available player units in the present.',
      };
    }

    let totalMass = 0;
    let discountedUnitCostSum = 0;
    let anchorDiscountApplied = false;
    const anchorDiscount = this.config.anchorLaunchDiscount ?? 0.75;

    for (const { unit, node } of selected) {
      if (
        options?.enforceZeroHopOrigin &&
        targetNodeId !== undefined &&
        node.id !== targetNodeId
      ) {
        return {
          ok: false,
          error: 'NOT_SAME_NODE_CHRONOPORT',
          message: `0-Hop Chronoport rule: Unit "${unit.id}" is stationed at ${node.name} in the Present and can only chronoport to ${node.name} in the past.`,
        };
      }
      if (
        options?.enforceZeroHopOrigin &&
        this.config.requireTimeGateForJump !== false &&
        !node.structures.includes('time_gate')
      ) {
        return {
          ok: false,
          error: 'TIME_GATE_REQUIRED',
          message: `${node.name} requires an active Time Gate to launch a backward jump.`,
        };
      }
      if (unit.movedThisTurn) {
        return {
          ok: false,
          error: 'UNIT_ALREADY_MOVED',
          message: `Unit "${unit.id}" already moved this turn and cannot time-jump.`,
        };
      }
      if (unit.unmoored) {
        return {
          ok: false,
          error: 'UNIT_UNMOORED',
          message: `Unit "${unit.id}" is Chronally Unmoored and must stabilize at a Chrono Relay before jumping again.`,
        };
      }
      totalMass += unit.mass;
      const rawCost =
        unit.mass * turnsBack * this.config.chronoCostPerMassPerTurn;
      if (node.isAnchored) {
        discountedUnitCostSum += rawCost * anchorDiscount;
        anchorDiscountApplied = true;
      } else {
        discountedUnitCostSum += rawCost;
      }
    }

    const baseChronoCost =
      totalMass * turnsBack * this.config.chronoCostPerMassPerTurn;
    const profile =
      this.config.factionProfiles?.[this.presentState.playerFaction];
    const depthMultiplier =
      profile && turnsBack > profile.shallowHorizonTurns
        ? 1 + (turnsBack - profile.shallowHorizonTurns) * profile.deepJumpPenaltyPerTurn
        : 1;
    const scarCount = targetNodeId
      ? targetRecord.interventions.filter((i) => i.targetNodeId === targetNodeId)
          .length
      : 0;
    const scarMultiplier = 1 + scarCount;
    const chronoCost = Math.max(
      1,
      Math.ceil(discountedUnitCostSum * depthMultiplier * scarMultiplier),
    );

    return {
      ok: true,
      turnsBack,
      totalMass,
      baseChronoCost,
      depthMultiplier,
      scarCount,
      scarMultiplier,
      anchorDiscountApplied,
      chronoCost,
    };
  }

  public getEligibleInterventionTargets(
    targetTurn: number,
    options?: { includeFriendlyNodes?: boolean; zeroHopOnly?: boolean },
  ): EligibleInterventionTarget[] {
    if (!this.isTurnMutable(targetTurn)) {
      return [];
    }
    const record = this.turnRecords.get(targetTurn);
    if (!record) {
      return [];
    }

    const preBattleState = this.getTurnPlanningState(targetTurn);
    const battleNodeIds = new Set(record.battles.map((b) => b.nodeId));
    const pendingNodeIds = new Set(
      preBattleState.pendingAttacks.map((a) => a.targetNodeId),
    );
    const includeFriendly = Boolean(options?.includeFriendlyNodes);
    const zeroHopOnly = Boolean(options?.zeroHopOnly);

    const targets: EligibleInterventionTarget[] = [];
    for (const nodeId of preBattleState.nodeOrder) {
      const node = preBattleState.nodes[nodeId];
      if (!node) {
        continue;
      }
      if (zeroHopOnly) {
        if (node.isHomeworld && node.owner !== 'player') {
          continue;
        }
      } else if (node.isHomeworld) {
        continue;
      }

      const presentNode = this.presentState.nodes[nodeId];
      const hasPresentGate =
        this.config.requireTimeGateForJump === false ||
        Boolean(
          presentNode &&
            presentNode.owner === 'player' &&
            presentNode.structures.includes('time_gate'),
        );
      const hasSameNodePresentUnits = Boolean(
        presentNode &&
          presentNode.owner === 'player' &&
          hasPresentGate &&
          presentNode.fleet.some(
            (u) => u.owner === 'player' && !u.movedThisTurn && !u.unmoored,
          ),
      );

      if (zeroHopOnly) {
        if (!hasPresentGate) {
          continue;
        }
        if (node.owner !== 'player' && !hasSameNodePresentUnits) {
          continue;
        }
        if (node.owner === 'player' && !includeFriendly && !hasSameNodePresentUnits) {
          continue;
        }
      } else if (node.owner === 'player' && !includeFriendly) {
        continue;
      }

      const scarCount = record.interventions.filter(
        (i) => i.targetNodeId === node.id,
      ).length;
      targets.push({
        nodeId: node.id,
        owner: node.owner,
        defenseTier: node.defenseTier,
        hasHistoricalBattle:
          battleNodeIds.has(node.id) || pendingNodeIds.has(node.id),
        ...(node.owner === 'player' ? { isFriendlyReinforce: true } : {}),
        ...(zeroHopOnly ? { hasSameNodePresentUnits } : {}),
        scarCount,
      });
    }
    return targets;
  }

  public prepareIntervention(
    request: TemporalInterventionRequest,
    options?: {
      allowFriendlyReinforce?: boolean;
      enforceZeroHopOrigin?: boolean;
      applyArrivalRecovery?: boolean;
    },
  ): ActionResult<PreparedIntervention> {
    const guard = this.guardTemporalAction();
    if (guard && !guard.ok) return guard;

    const currentTurn = this.presentState.turn;
    const targetRecord = this.turnRecords.get(request.targetTurn);
    if (!this.presentState.nodes[request.targetNodeId]) {
      return {
        ok: false,
        error: 'NODE_NOT_FOUND',
        message: `Target node "${request.targetNodeId}" does not exist.`,
      };
    }

    const costCheck = this.calculateInterventionCost(
      request.targetTurn,
      request.unitIds,
      request.targetNodeId,
      { enforceZeroHopOrigin: options?.enforceZeroHopOrigin },
    );
    if (!costCheck.ok) {
      return costCheck;
    }

    if (!targetRecord) {
      return {
        ok: false,
        error: 'INVALID_TARGET_TURN',
        message: `Target turn ${request.targetTurn} record is missing.`,
      };
    }

    if (this.presentState.chronoCharge < costCheck.chronoCost) {
      return {
        ok: false,
        error: 'INSUFFICIENT_CHRONO_CHARGE',
        message: `Need ${costCheck.chronoCost} Chrono-Charge to jump ${costCheck.turnsBack} turns with mass ${costCheck.totalMass}, have ${this.presentState.chronoCharge}.`,
      };
    }

    const selectedUnits = this.findPlayerUnitsWithNodesInPresent(request.unitIds);
    if (!selectedUnits) {
      return {
        ok: false,
        error: 'INVALID_UNIT_SELECTION',
        message: 'Strike force must specify unique, available player units in the present.',
      };
    }

    const preBattleState = this.getTurnPlanningState(request.targetTurn);
    const targetNode = preBattleState.nodes[request.targetNodeId];
    if (!targetNode) {
      return {
        ok: false,
        error: 'NODE_NOT_FOUND',
        message: `Target node "${request.targetNodeId}" does not exist.`,
      };
    }
    const isFriendlyReinforce = targetNode.owner === 'player';
    const allowOwnHomeworldZeroHop =
      targetNode.isHomeworld &&
      isFriendlyReinforce &&
      Boolean(options?.allowFriendlyReinforce) &&
      Boolean(options?.enforceZeroHopOrigin);

    if (targetNode.isHomeworld && !allowOwnHomeworldZeroHop) {
      return {
        ok: false,
        error: 'HOMEWORLD_ANCHORED',
        message: `Homeworld "${targetNode.name}" is anchored to the Present and immune to past-turn injections.`,
      };
    }
    if (isFriendlyReinforce && !options?.allowFriendlyReinforce) {
      return {
        ok: false,
        error: 'NODE_ALREADY_PLAYER_OWNED',
        message: `Node "${targetNode.name}" was already player-owned on Turn ${request.targetTurn}.`,
      };
    }

    const conventionalAttackers = preBattleState.pendingAttacks
      .filter(
        (attack) =>
          attack.targetNodeId === targetNode.id &&
          attack.attackerOwner === 'player',
      )
      .flatMap((attack) => cloneUnits(attack.units));

    const priorInjectedAttackers = targetRecord.interventions
      .filter(
        (intervention) =>
          intervention.targetNodeId === targetNode.id &&
          intervention.kind !== 'reinforce',
      )
      .flatMap((intervention) => cloneUnits(intervention.injectedUnits));

    const originalAttackers = [
      ...conventionalAttackers,
      ...priorInjectedAttackers,
    ];

    const arrivalMoved = Boolean(options?.applyArrivalRecovery);
    const interventionId = `intervention_${this.nextInterventionSeq}`;
    const injectedUnits: UnitInstance[] = selectedUnits.map(({ unit }) => ({
      id: `${unit.id}@${interventionId}`,
      archetype: unit.archetype,
      owner: 'player',
      power: unit.power,
      mass: unit.mass,
      createdTurn: request.targetTurn,
      movedThisTurn: arrivalMoved,
      unmoored: false,
      ...(unit.hpRatio !== undefined ? { hpRatio: unit.hpRatio } : {}),
      ...(unit.isBorrowed ? { isBorrowed: true } : {}),
      ...(unit.borrowedDebtId !== undefined
        ? { borrowedDebtId: unit.borrowedDebtId }
        : {}),
      projectedFromTurn: currentTurn,
      lineageRootId: unit.lineageRootId ?? unit.id,
    }));

    const hasHistoricalBattle =
      targetRecord.battles.some((b) => b.nodeId === targetNode.id) ||
      conventionalAttackers.length > 0;

    return {
      ok: true,
      interventionId,
      kind: isFriendlyReinforce ? 'reinforce' : 'strike',
      executedAtTurn: currentTurn,
      targetTurn: request.targetTurn,
      targetNodeId: targetNode.id,
      targetNodeName: targetNode.name,
      turnsBack: costCheck.turnsBack,
      totalMass: costCheck.totalMass,
      baseChronoCost: costCheck.baseChronoCost,
      depthMultiplier: costCheck.depthMultiplier,
      scarCount: costCheck.scarCount,
      scarMultiplier: costCheck.scarMultiplier,
      anchorDiscountApplied: costCheck.anchorDiscountApplied,
      chronoCost: costCheck.chronoCost,
      consumedUnitIds: [...request.unitIds],
      originalAttackers,
      injectedUnits,
      defenderOwner: targetNode.owner,
      defenderTier: targetNode.defenseTier,
      defenderActiveTurrets: targetNode.activeTurrets ?? targetNode.defenseTier,
      defenderStaticPower: getNodeEffectiveStaticPower(targetNode, this.config),
      defenderUnits: cloneUnits(targetNode.fleet),
      hasHistoricalBattle,
      seed: deriveDeterministicBattleSeed(
        preBattleState.rngState,
        request.targetTurn,
        targetNode.id,
      ),
    };
  }

  private buildCascadeSession(
    prep: PreparedIntervention,
    request: TemporalInterventionRequest,
  ): ActiveCascadeResolution {
    const currentTurn = this.presentState.turn;
    const interventionRecord: TemporalInterventionRecord = {
      id: prep.interventionId,
      executedAtTurn: currentTurn,
      targetTurn: prep.targetTurn,
      targetNodeId: prep.targetNodeId,
      turnsBack: prep.turnsBack,
      totalMass: prep.totalMass,
      chronoCost: prep.chronoCost,
      consumedUnitIds: [...prep.consumedUnitIds],
      injectedUnits: cloneUnits(prep.injectedUnits),
      ...(request.tacticalOutcome
        ? {
            tacticalOutcome: cloneTacticalOutcomeOverride(
              request.tacticalOutcome,
            ),
          }
        : {}),
    };

    const beforeRecords = new Map<number, TurnRecord>();
    const candidateRecords = new Map<number, TurnRecord>();
    for (let t = prep.targetTurn; t <= currentTurn; t += 1) {
      const existing = this.turnRecords.get(t);
      if (!existing) {
        throw new Error(`Missing TurnRecord for turn ${t} during intervention.`);
      }
      beforeRecords.set(t, cloneTurnRecord(existing));
      candidateRecords.set(t, cloneTurnRecord(existing));
    }

    candidateRecords
      .get(prep.targetTurn)!
      .interventions.push(cloneIntervention(interventionRecord));

    candidateRecords.get(currentTurn)!.commands.push({
      type: 'temporal_departure',
      interventionId: prep.interventionId,
      targetTurn: prep.targetTurn,
      targetNodeId: prep.targetNodeId,
      chronoCost: prep.chronoCost,
      consumedUnitIds: [...prep.consumedUnitIds],
    });

    const simState = cloneState(
      candidateRecords.get(prep.targetTurn)!.startSnapshot,
    );

    const foughtTacticallyKeys = new Set<string>();
    if (request.tacticalOutcome) {
      foughtTacticallyKeys.add(
        `${prep.targetTurn}|${prep.targetNodeId}|player`,
      );
    }

    return {
      interventionRecord,
      costBreakdown: {
        turnsBack: prep.turnsBack,
        totalMass: prep.totalMass,
        baseChronoCost: prep.baseChronoCost,
        depthMultiplier: prep.depthMultiplier,
        scarCount: prep.scarCount,
        scarMultiplier: prep.scarMultiplier,
        anchorDiscountApplied: prep.anchorDiscountApplied,
        chronoCost: prep.chronoCost,
      },
      beforePresent: cloneState(this.presentState),
      beforeRecords,
      candidateRecords,
      simState,
      simTurn: prep.targetTurn,
      turnResolution: null,
      pendingCascadeBattle: null,
      disruptionsByTurn: new Map<number, CausalDisruption[]>(),
      paradoxOrphans: [],
      missingRecallUnitKeys: new Set<string>(),
      foughtTacticallyKeys,
    };
  }

  private runCascadePropagation(
    cascade: ActiveCascadeResolution,
    interactive: boolean,
  ):
    | {
        status: 'awaiting_cascade_battle';
        battle: PendingCascadeBattle;
        currentSimTurn: number;
      }
    | {
        status: 'completed';
        presentState: StrategicState;
        targetTurnBattles: BattleRecord[];
        ripple: TimelineRippleSummary;
      } {
    const targetTurn = cascade.interventionRecord.targetTurn;
    const currentTurn = cascade.beforePresent.turn;

    while (cascade.simTurn < currentTurn) {
      const t = cascade.simTurn;
      const rec = cascade.candidateRecords.get(t)!;

      if (!cascade.turnResolution) {
        if (t > targetTurn) {
          rec.startSnapshot = cloneState(cascade.simState);
        }
        applyReinforceInterventionsForTurn(cascade.simState, rec.interventions);
        const adapted = applyDownstreamCommandsForTurn(
          cascade.simState,
          rec.commands,
          t,
          this.config,
          cascade.missingRecallUnitKeys,
        );
        rec.commands = adapted.keptCommands;
        if (adapted.disruptions.length > 0) {
          cascade.disruptionsByTurn.set(t, adapted.disruptions);
        }
        cascade.paradoxOrphans.push(...adapted.orphans);

        planRivalTurn(cascade.simState, this.config);
        const pendingIntercepts = extractHeadOnIntercepts(cascade.simState);

        cascade.turnResolution = {
          completedTurn: t,
          simState: cascade.simState,
          interventionsForTurn: rec.interventions,
          battleOverridesForTurn: rec.battleOverrides ?? [],
          newBattleOverrides: [],
          pendingIntercepts,
          activeInterceptSpec: null,
          nodeIndex: 0,
          nodeGroupsPrepared: false,
          remainingGroups: [],
          currentPendingBattle: null,
          battles: [],
        };
      }

      const previousBattles =
        t > targetTurn
          ? cascade.beforeRecords.get(t)?.battles ?? []
          : undefined;

      let pausedBattle: PendingCascadeBattle | null = null;
      stepTurnResolution(cascade.turnResolution, this.config, {
        interactive: interactive && t > targetTurn,
        previousBattlesForTurn: previousBattles,
        onPauseCascadeBattle: (pending) => {
          pausedBattle = pending;
        },
      });

      if (pausedBattle) {
        cascade.pendingCascadeBattle = pausedBattle;
        return {
          status: 'awaiting_cascade_battle',
          battle: clonePendingCascadeBattle(pausedBattle),
          currentSimTurn: t,
        };
      }

      rec.battles = cascade.turnResolution.battles.map(cloneBattleRecord);
      const prevIntel =
        t > 1
          ? (cascade.candidateRecords.get(t - 1)?.playerIntel ??
            this.turnRecords.get(t - 1)?.playerIntel)
          : undefined;
      rec.playerIntel = computeTurnIntelSnapshot(
        this.simulateTurnPreBattle(rec),
        rec.battles,
        prevIntel,
      );
      if (cascade.turnResolution.newBattleOverrides.length > 0) {
        const existing = rec.battleOverrides ?? [];
        rec.battleOverrides = [
          ...existing,
          ...cascade.turnResolution.newBattleOverrides.map(
            cloneBattleOverrideRecord,
          ),
        ];
      }

      cascade.turnResolution = null;
      cascade.simTurn += 1;
    }

    // Apply present-turn startSnapshot & adapt all present-turn commands (including temporal_departure).
    const presentRec = cascade.candidateRecords.get(currentTurn)!;
    presentRec.startSnapshot = cloneState(cascade.simState);
    applyReinforceInterventionsForTurn(
      cascade.simState,
      presentRec.interventions,
    );
    const presentAdapted = applyDownstreamCommandsForTurn(
      cascade.simState,
      presentRec.commands,
      currentTurn,
      this.config,
      cascade.missingRecallUnitKeys,
    );
    presentRec.commands = presentAdapted.keptCommands;
    if (presentAdapted.disruptions.length > 0) {
      cascade.disruptionsByTurn.set(currentTurn, presentAdapted.disruptions);
    }
    cascade.paradoxOrphans.push(...presentAdapted.orphans);
    const prevPresentIntel =
      currentTurn > 1
        ? (cascade.candidateRecords.get(currentTurn - 1)?.playerIntel ??
          this.turnRecords.get(currentTurn - 1)?.playerIntel)
        : undefined;
    presentRec.playerIntel = computeTurnIntelSnapshot(
      cascade.simState,
      presentRec.battles,
      prevPresentIntel,
    );

    const ripple = buildDetailedRippleSummary(
      cascade,
      cascade.simState,
      this.config,
    );
    const targetTurnBattles = cascade.candidateRecords
      .get(targetTurn)!
      .battles.map(cloneBattleRecord);

    return {
      status: 'completed',
      presentState: cloneState(cascade.simState),
      targetTurnBattles,
      ripple,
    };
  }

  public previewTemporalJumpRipple(
    request: TemporalJumpRequest,
  ): ActionResult<InterventionRipplePreview> {
    return this.previewInterventionRipple(request, {
      allowFriendlyReinforce: true,
      enforceZeroHopOrigin: true,
      applyArrivalRecovery: true,
    });
  }

  /**
   * Read-only forecast of what an intervention will change across `[targetTurn .. presentTurn]`,
   * surfacing unfavorable downstream shifts, disrupted commands, and Grandfather Paradox risks.
   */
  public previewInterventionRipple(
    request: TemporalInterventionRequest,
    options?: {
      allowFriendlyReinforce?: boolean;
      enforceZeroHopOrigin?: boolean;
      applyArrivalRecovery?: boolean;
    },
  ): ActionResult<InterventionRipplePreview> {
    const prep = this.prepareIntervention(request, options);
    if (!prep.ok) {
      return prep;
    }

    const cascade = this.buildCascadeSession(prep, request);
    const outcome = this.runCascadePropagation(cascade, false);
    if (outcome.status !== 'completed') {
      throw new Error('Non-interactive preview propagation paused unexpectedly.');
    }

    const targetBattlePreview = outcome.targetTurnBattles.find(
      (b) => b.nodeId === prep.targetNodeId && b.attackerOwner === 'player',
    ) ?? {
      turn: prep.targetTurn,
      nodeId: prep.targetNodeId,
      attackerOwner: 'player',
      defenderOwner: prep.defenderOwner,
      defenderTierBefore: prep.defenderTier,
      attackerUnits: prep.originalAttackers,
      injectedUnits: prep.injectedUnits,
      defenderUnits: prep.defenderUnits,
      attackerPower:
        sumFleetPower(prep.originalAttackers) + sumFleetPower(prep.injectedUnits),
      defenderFleetPower: sumFleetPower(prep.defenderUnits),
      defenderStaticPower:
        prep.defenderStaticPower ??
        this.config.defenseTierPower[prep.defenderTier],
      defenderTotalPower:
        sumFleetPower(prep.defenderUnits) +
        (prep.defenderStaticPower ??
          this.config.defenseTierPower[prep.defenderTier]),
      winner: 'player',
      survivingAttackers: prep.injectedUnits,
      survivingDefenders: [],
      ownershipFlipped: true,
    };

    const allBattleChanges: RippleBattleChange[] = [];
    const unfavorableBattleShifts: RippleBattleChange[] = [];
    const disruptedCommands: CausalDisruption[] = [];

    for (const trace of outcome.ripple.turnTraces) {
      for (const bc of trace.battleChanges) {
        allBattleChanges.push(bc);
        if (trace.turn > prep.targetTurn) {
          const isPlayerInvolved =
            bc.attackerOwner === 'player' || bc.defenderOwner === 'player';
          const wasPlayerWin = bc.previousWinner === 'player';
          const isNowPlayerLoss =
            bc.newWinner !== undefined && bc.newWinner !== 'player';
          if (
            isPlayerInvolved &&
            ((wasPlayerWin && isNowPlayerLoss) ||
              (bc.kind === 'new_battle' &&
                bc.defenderOwner === 'player' &&
                isNowPlayerLoss))
          ) {
            unfavorableBattleShifts.push(bc);
          }
        }
      }
      disruptedCommands.push(...trace.disruptedCommands);
    }

    const paradoxRiskUnitIds = outcome.ripple.paradoxEvents.map(
      (p) => p.consumedUnitId,
    );

    return {
      ok: true,
      cost: cascade.costBreakdown,
      targetBattlePreview,
      unfavorableBattleShifts,
      allBattleChanges,
      disruptedCommands,
      paradoxRiskUnitIds,
      projectedAlloyDelta: outcome.ripple.alloyDelta,
      projectedChronoDelta: outcome.ripple.chronoDelta,
      projectedFlippedNodeIds: [...outcome.ripple.flippedNodeIds],
    };
  }

  /**
   * Starts a Temporal Intervention with interactive cascade propagation:
   * pauses if any altered or newly created downstream player battle needs
   * an Auto-Resolve vs. Fight Tactically decision.
   */
  public beginIntervention(
    request: TemporalInterventionRequest,
  ): ActionResult<CascadeResolutionStepResult> {
    const prep = this.prepareIntervention(request);
    if (!prep.ok) {
      return prep;
    }

    const cascade = this.buildCascadeSession(prep, request);
    const step = this.runCascadePropagation(cascade, true);

    if (step.status === 'awaiting_cascade_battle') {
      this.activeCascadeResolution = cascade;
      return {
        ok: true,
        status: 'awaiting_cascade_battle',
        battle: step.battle,
        currentSimTurn: step.currentSimTurn,
      };
    }

    this.commitCompletedCascade(cascade);
    return {
      ok: true,
      status: 'completed',
      result: {
        intervention: cloneIntervention(cascade.interventionRecord),
        targetTurnBattles: step.targetTurnBattles,
        presentState: step.presentState,
        ripple: step.ripple,
      },
      ripple: step.ripple,
    };
  }

  /**
   * Resolves the currently paused downstream cascade battle (via Auto-Resolve or
   * a live TacticalOutcomeOverride) and resumes causal propagation toward Present.
   */
  public resolvePendingCascadeBattle(
    tacticalOutcome?: TacticalOutcomeOverride,
  ): ActionResult<CascadeResolutionStepResult> {
    const cascade = this.activeCascadeResolution;
    if (
      !cascade ||
      !cascade.pendingCascadeBattle ||
      !cascade.turnResolution
    ) {
      return {
        ok: false,
        error: 'NO_PENDING_BATTLE',
        message: 'There is no pending cascade battle awaiting resolution.',
      };
    }

    const pending = cascade.pendingCascadeBattle;
    const resolution = cascade.turnResolution;
    const activeIntercept = resolution.activeInterceptSpec;
    const node = activeIntercept
      ? undefined
      : resolution.simState.nodes[pending.nodeId];
    if (!activeIntercept && !node) {
      throw new Error(`Missing node "${pending.nodeId}" during cascade battle.`);
    }

    const battleInput: BattleInput = {
      turn: pending.turn,
      nodeId: pending.nodeId,
      ...(pending.isIntercept !== undefined
        ? { isIntercept: pending.isIntercept }
        : {}),
      ...(pending.interceptEdge !== undefined
        ? {
            interceptEdge: [
              pending.interceptEdge[0],
              pending.interceptEdge[1],
            ] as [string, string],
          }
        : {}),
      attackerOwner: pending.attackerOwner,
      attackerUnits: pending.attackerUnits,
      injectedUnits: pending.injectedUnits,
      defenderOwner: pending.defenderOwner,
      defenderTier: pending.defenderTier,
      ...(pending.defenderActiveTurrets !== undefined
        ? { defenderActiveTurrets: pending.defenderActiveTurrets }
        : {}),
      defenderStaticPower: pending.defenderStaticPower,
      defenderUnits: pending.defenderUnits,
    };

    if (tacticalOutcome) {
      cascade.foughtTacticallyKeys.add(
        `${pending.turn}|${pending.nodeId}|${pending.attackerOwner}`,
      );
      resolution.newBattleOverrides.push({
        nodeId: pending.nodeId,
        attackerOwner: pending.attackerOwner,
        ...(pending.isIntercept !== undefined
          ? { isIntercept: pending.isIntercept }
          : {}),
        ...(pending.interceptEdge !== undefined
          ? {
              interceptEdge: [
                pending.interceptEdge[0],
                pending.interceptEdge[1],
              ] as [string, string],
            }
          : {}),
        tacticalOutcome: cloneTacticalOutcomeOverride(tacticalOutcome),
      });
    }

    const battleRecord = tacticalOutcome
      ? resolveBattleWithTacticalOutcome(battleInput, tacticalOutcome)
      : resolveBattleStub(battleInput);

    resolution.battles.push(battleRecord);
    if (activeIntercept) {
      applyInterceptOutcomeToState(
        resolution.simState,
        activeIntercept,
        battleRecord,
      );
      resolution.activeInterceptSpec = null;
    } else if (node) {
      applyBattleRecordToNode(node, battleRecord, this.config);
    }
    resolution.currentPendingBattle = null;
    cascade.pendingCascadeBattle = null;

    const step = this.runCascadePropagation(cascade, true);
    if (step.status === 'awaiting_cascade_battle') {
      return {
        ok: true,
        status: 'awaiting_cascade_battle',
        battle: step.battle,
        currentSimTurn: step.currentSimTurn,
      };
    }

    this.commitCompletedCascade(cascade);
    return {
      ok: true,
      status: 'completed',
      result: {
        intervention: cloneIntervention(cascade.interventionRecord),
        targetTurnBattles: step.targetTurnBattles,
        presentState: step.presentState,
        ripple: step.ripple,
      },
      ripple: step.ripple,
    };
  }

  private commitCompletedCascade(cascade: ActiveCascadeResolution): void {
    for (const [t, rec] of cascade.candidateRecords.entries()) {
      this.turnRecords.set(t, rec);
    }
    this.presentState = cascade.simState;
    this.nextInterventionSeq += 1;
    this.activeCascadeResolution = null;
  }

  /**
   * Synchronous Temporal Intervention API (auto-resolves any altered downstream battles).
   */
  public intervene(
    request: TemporalInterventionRequest,
  ): ActionResult<TemporalInterventionSuccess> {
    const prep = this.prepareIntervention(request);
    if (!prep.ok) {
      return prep;
    }

    const cascade = this.buildCascadeSession(prep, request);
    const outcome = this.runCascadePropagation(cascade, false);
    if (outcome.status !== 'completed') {
      throw new Error('Non-interactive intervene paused unexpectedly.');
    }

    this.commitCompletedCascade(cascade);
    return {
      ok: true,
      intervention: cloneIntervention(cascade.interventionRecord),
      targetTurnBattles: outcome.targetTurnBattles,
      presentState: outcome.presentState,
      ripple: outcome.ripple,
    };
  }

  private simulateTurnPreBattle(record: TurnRecord): StrategicState {
    const simState = cloneState(record.startSnapshot);
    applyReinforceInterventionsForTurn(simState, record.interventions);
    applyDownstreamCommandsForTurn(
      simState,
      record.commands,
      record.turn,
      this.config,
    );
    return simState;
  }

  private findPlayerUnitsWithNodesInPresent(
    unitIds: readonly string[],
  ): Array<{ unit: UnitInstance; node: StrategicNodeState }> | undefined {
    if (unitIds.length === 0) {
      return undefined;
    }
    const unique = new Set(unitIds);
    if (unique.size !== unitIds.length) {
      return undefined;
    }

    const unitLookup = new Map<
      string,
      { unit: UnitInstance; node: StrategicNodeState }
    >();
    for (const nodeId of this.presentState.nodeOrder) {
      const node = this.presentState.nodes[nodeId];
      if (!node || node.owner !== 'player') {
        continue;
      }
      for (const unit of node.fleet) {
        if (unit.owner === 'player') {
          unitLookup.set(unit.id, { unit, node });
        }
      }
    }

    const found: Array<{ unit: UnitInstance; node: StrategicNodeState }> = [];
    for (const unitId of unitIds) {
      const entry = unitLookup.get(unitId);
      if (!entry) {
        return undefined;
      }
      found.push(entry);
    }
    return found;
  }
}

export function computeTimelineRipple(
  before: StrategicState,
  after: StrategicState,
  targetTurn: number,
  targetNodeId: string,
): TimelineRippleSummary {
  const nodeDiffs: NodeRippleDiff[] = [];
  const flippedNodeIds: string[] = [];

  for (const nodeId of after.nodeOrder) {
    const prev = before.nodes[nodeId];
    const next = after.nodes[nodeId];
    if (!prev || !next) {
      continue;
    }

    const ownershipFlipped = prev.owner !== next.owner;
    if (ownershipFlipped) {
      flippedNodeIds.push(nodeId);
    }

    if (
      ownershipFlipped ||
      prev.defenseTier !== next.defenseTier ||
      prev.fleet.length !== next.fleet.length
    ) {
      nodeDiffs.push({
        nodeId,
        nodeName: next.name,
        ownerBefore: prev.owner,
        ownerAfter: next.owner,
        ownershipFlipped,
        tierBefore: prev.defenseTier,
        tierAfter: next.defenseTier,
        fleetCountBefore: prev.fleet.length,
        fleetCountAfter: next.fleet.length,
      });
    }
  }

  const alloyDelta = after.alloy - before.alloy;
  const chronoDelta = after.chronoCharge - before.chronoCharge;

  return {
    targetTurn,
    targetNodeId,
    presentTurn: after.turn,
    alloyDelta,
    chronoDelta,
    flippedNodeIds,
    nodeDiffs,
    chronoSpent: 0,
    scarMultiplier: 1,
    anchorDiscountApplied: false,
    turnTraces: [],
    paradoxEvents: [],
    economyBreakdown: {
      chronoSpentOnJump: 0,
      passiveChronoGainDelta: chronoDelta,
      netChronoDelta: chronoDelta,
      productionSpendDelta: 0,
      passiveAlloyGainDelta: alloyDelta,
      netAlloyDelta: alloyDelta,
    },
  };
}

export function getCoexistingTwinUnitIds(
  fleet: readonly UnitInstance[],
): Set<string> {
  const counts = new Map<string, number>();
  for (const unit of fleet) {
    const rootId = unit.lineageRootId ?? unit.id;
    counts.set(rootId, (counts.get(rootId) ?? 0) + 1);
  }
  const twins = new Set<string>();
  for (const unit of fleet) {
    const rootId = unit.lineageRootId ?? unit.id;
    if ((counts.get(rootId) ?? 0) >= 2) {
      twins.add(unit.id);
    }
  }
  return twins;
}

export function createStrategicGame(
  options?: StrategicEngineOptions,
): StrategicTimelineEngine {
  return new StrategicTimelineEngine(options);
}
