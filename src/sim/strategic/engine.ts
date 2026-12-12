import { DEFAULT_STRATEGIC_CONFIG } from '../../../data/strategicConfig';
import { DEFAULT_RNG_SEED, normalizeSeed } from '../rng';
import {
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
  cloneTurnRecord,
  cloneUnit,
  cloneUnits,
} from './clone';
import { runMinorFactionTurn } from './minorAi';
import { planRivalTurn } from './rivalAi';
import type {
  ActionResult,
  BattleInput,
  BattleOverrideRecord,
  BattleRecord,
  CascadeResolutionStepResult,
  CausalDisruption,
  DefenseTier,
  EligibleInterventionTarget,
  FactionId,
  FactionProfileConfig,
  GrandfatherParadoxEvent,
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
  TacticalOutcomeOverride,
  TemporalDebtEntry,
  TemporalInterventionRecord,
  TemporalInterventionRequest,
  TemporalInterventionSuccess,
  TimelineRippleSummary,
  TurnCommand,
  TurnRecord,
  TurnResolutionStepResult,
  TurnRippleTrace,
  UnitArchetypeId,
  UnitInstance,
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
  foughtTacticallyKeys: Set<string>;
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
      fleet.push({
        id: `unit_${nextUnitSeq}`,
        archetype: arch.id,
        owner: nodeCfg.owner,
        power: arch.power,
        mass: arch.mass,
        createdTurn: 1,
        movedThisTurn: false,
        unmoored: false,
      });
      nextUnitSeq += 1;
    }

    nodes[nodeCfg.id] = {
      id: nodeCfg.id,
      name: nodeName,
      neighbors: [...nodeCfg.neighbors],
      owner: nodeCfg.owner,
      isHomeworld: Boolean(nodeCfg.isHomeworld),
      isChronoRelay: Boolean(nodeCfg.isChronoRelay),
      isAnchored: false,
      paradoxStunTurns: 0,
      defenseTier: nodeCfg.defenseTier,
      alloyIncome: nodeCfg.alloyIncome,
      chronoIncome: nodeCfg.chronoIncome,
      fleet,
      productionQueue: [],
      minorTurnsHeld: 0,
    };
    nodeOrder.push(nodeCfg.id);
  }

  return {
    turn: 1,
    playerFaction,
    alloy: config.startingAlloy,
    rivalAlloy: config.startingRivalAlloy ?? config.startingAlloy,
    chronoCharge: config.startingChronoCharge,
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
      if (state.alloy < arch.alloyCost) {
        return {
          ok: false,
          error: 'INSUFFICIENT_ALLOY',
          message: `Need ${arch.alloyCost} Alloy to produce ${arch.name}, have ${state.alloy}.`,
        };
      }

      state.alloy -= arch.alloyCost;
      if (arch.buildTurns <= 0) {
        const unit: UnitInstance = {
          id: `unit_${state.nextUnitSeq}`,
          archetype: arch.id,
          owner: 'player',
          power: arch.power,
          mass: arch.mass,
          createdTurn: state.turn,
          movedThisTurn: false,
          unmoored: false,
        };
        state.nextUnitSeq += 1;
        node.fleet.push(unit);
        return { ok: true, spawnedUnit: cloneUnit(unit) };
      }

      const job: ProductionJob = {
        id: `job_${state.nextOrderSeq}`,
        archetype: arch.id,
        owner: 'player',
        turnsRemaining: arch.buildTurns,
        totalTurns: arch.buildTurns,
        costPaid: arch.alloyCost,
      };
      state.nextOrderSeq += 1;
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
        state.alloy += removed.costPaid;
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
      if (state.alloy < command.alloyCost) {
        return {
          ok: false,
          error: 'INSUFFICIENT_ALLOY',
          message: `Need ${command.alloyCost} Alloy to deploy Chronal Anchor, have ${state.alloy}.`,
        };
      }
      if (state.chronoCharge < command.chronoCost) {
        return {
          ok: false,
          error: 'INSUFFICIENT_CHRONO_CHARGE',
          message: `Need ${command.chronoCost} Chrono-Charge to deploy Chronal Anchor, have ${state.chronoCharge}.`,
        };
      }

      state.alloy -= command.alloyCost;
      state.chronoCharge -= command.chronoCost;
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
      if (state.chronoCharge < borrowCost) {
        return {
          ok: false,
          error: 'INSUFFICIENT_CHRONO_CHARGE',
          message: `Need ${borrowCost} Chrono-Charge to borrow ${arch.name}, have ${state.chronoCharge}.`,
        };
      }

      state.chronoCharge -= borrowCost;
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
      if (state.chronoCharge < command.chronoCost) {
        return {
          ok: false,
          error: 'INSUFFICIENT_CHRONO_CHARGE',
          message: `Need ${command.chronoCost} Chrono-Charge for departure, have ${state.chronoCharge}.`,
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

      state.chronoCharge -= command.chronoCost;
      for (const nodeId of state.nodeOrder) {
        const node = state.nodes[nodeId];
        if (!node || node.owner !== 'player') {
          continue;
        }
        node.fleet = node.fleet.filter((unit) => !departingSet.has(unit.id));
      }

      return { ok: true };
    }
  }
}

function markInjectedUnitUnmoored(
  state: StrategicState,
  injectedUnitId: string,
  config: StrategicConfig,
): void {
  const multiplier = config.unmooredStatMultiplier ?? 0.65;
  const applyDebuff = (unit: UnitInstance) => {
    if (unit.id === injectedUnitId) {
      unit.unmoored = true;
      const basePower = config.unitArchetypes[unit.archetype].power;
      unit.power = Math.max(1, Math.round(basePower * multiplier));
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
      cmd.type === 'cancel_production' ||
      cmd.type === 'deploy_anchor' ||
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
    if (state.chronoCharge < cmd.chronoCost) {
      disruptions.push({
        turn,
        commandType: cmd.type,
        nodeId: cmd.targetNodeId,
        status: 'clamped',
        reason: `Chrono-Charge shortfall on Turn ${turn} (${state.chronoCharge} < ${cmd.chronoCost}); clamped to 0.`,
      });
      state.chronoCharge = 0;
    } else {
      state.chronoCharge -= cmd.chronoCost;
    }

    const departingSet = new Set(cmd.consumedUnitIds);
    const locatedIds = new Set<string>();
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
  let hash = (rngState ^ Math.imul(targetTurn, 0x9e3779b1)) >>> 0;
  for (let i = 0; i < targetNodeId.length; i += 1) {
    hash = Math.imul(hash ^ targetNodeId.charCodeAt(i), 0x01000193) >>> 0;
  }
  return normalizeSeed(hash);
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

  const nodeInterventions = interventionsForTurn.filter(
    (intervention) => intervention.targetNodeId === nodeId,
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
): void {
  if (battleRecord.winner === battleRecord.attackerOwner) {
    node.owner = battleRecord.attackerOwner;
    node.defenseTier = 1;
    node.minorTurnsHeld = 0;
    node.isAnchored = false;
    node.paradoxStunTurns = 0;
    node.productionQueue = [];
    node.fleet = cloneUnits(battleRecord.survivingAttackers);
  } else {
    node.fleet = cloneUnits(battleRecord.survivingDefenders);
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

function finalizeTurnEndPostBattles(
  state: StrategicState,
  config: StrategicConfig,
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
      const arch = config.unitArchetypes[activeJob.archetype];
      node.fleet.push({
        id: `unit_${state.nextUnitSeq}`,
        archetype: arch.id,
        owner: node.owner,
        power: arch.power,
        mass: arch.mass,
        createdTurn: state.turn + 1,
        movedThisTurn: false,
        unmoored: false,
      });
      state.nextUnitSeq += 1;
    }
  }

  // Phase 3: Minor Faction turtling AI.
  runMinorFactionTurn(state, config);

  // Phase 4: End-of-turn resource income for Player & Rival (with Paradox Chrono penalty).
  let playerAlloyGain = 0;
  let playerChronoGain = 0;
  for (const nodeId of state.nodeOrder) {
    const node = state.nodes[nodeId];
    if (!node) continue;
    if (node.owner === 'player') {
      playerAlloyGain += node.alloyIncome;
      playerChronoGain += node.chronoIncome;
    } else if (node.owner === 'rival') {
      state.rivalAlloy += node.alloyIncome;
    }
  }
  state.alloy += playerAlloyGain;
  if (state.chronoIncomePenaltyTurns > 0) {
    state.chronoCharge += Math.floor(playerChronoGain * 0.5);
    state.chronoIncomePenaltyTurns -= 1;
  } else {
    state.chronoCharge += playerChronoGain;
  }

  // Phase 5: Cure Unmoored units held idle at controlled Chrono Relays.
  for (const nodeId of state.nodeOrder) {
    const node = state.nodes[nodeId];
    if (!node || node.owner !== 'player' || !node.isChronoRelay) continue;
    for (const unit of node.fleet) {
      if (unit.owner === 'player' && unit.unmoored && !unit.movedThisTurn) {
        unit.unmoored = false;
        unit.power = config.unitArchetypes[unit.archetype].power;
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
    state.chronoCharge = 0;
    state.chronoIncomePenaltyTurns = 2;
    const originNode = state.nodes[debt.originNodeId];
    if (originNode && originNode.owner === 'player') {
      originNode.paradoxStunTurns = Math.max(originNode.paradoxStunTurns, 1);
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
): boolean {
  if (!oldBattle) return false;
  if (oldBattle.defenderTierBefore !== node.defenseTier) return false;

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

      const battleInput: BattleInput = {
        turn: resolution.completedTurn,
        nodeId,
        attackerOwner: group.attackerOwner,
        attackerUnits: group.attackerUnits,
        injectedUnits: group.injectedUnits,
        defenderOwner: node.owner,
        defenderTier: node.defenseTier,
        defenderStaticPower: config.defenseTierPower[node.defenseTier],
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
          if (!isDownstreamPlayerBattleUnchanged(oldBattle, group, node)) {
            const autoResolvePreview = resolveBattleStub(battleInput);
            const cascadePending: PendingCascadeBattle = {
              id: `cascade_t${resolution.completedTurn}_${nodeId}_${group.attackerOwner}`,
              turn: resolution.completedTurn,
              nodeId,
              nodeName: node.name,
              attackerOwner: group.attackerOwner,
              defenderOwner: node.owner,
              defenderTier: node.defenseTier,
              defenderStaticPower: config.defenseTierPower[node.defenseTier],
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
            defenderStaticPower: config.defenseTierPower[node.defenseTier],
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
      applyBattleRecordToNode(node, battleRecord);
    }

    resolution.nodeIndex += 1;
    resolution.nodeGroupsPrepared = false;
  }

  finalizeTurnEndPostBattles(state, config);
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
  let alloySpend = 0;
  let chronoSpend = 0;
  for (let t = startTurn; t <= endTurn; t += 1) {
    const rec = records.get(t);
    if (!rec) continue;
    for (const cmd of rec.commands) {
      if (cmd.type === 'produce_unit') {
        alloySpend += config.unitArchetypes[cmd.archetype].alloyCost;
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
): { alloy: number; chrono: number } {
  let alloy = 0;
  let chrono = 0;
  for (let t = targetTurn; t < presentTurn; t += 1) {
    const postTurnState =
      t + 1 < presentTurn
        ? records.get(t + 1)?.startSnapshot
        : presentState;
    if (!postTurnState) continue;
    for (const nodeId of postTurnState.nodeOrder) {
      const node = postTurnState.nodes[nodeId];
      if (node && node.owner === 'player') {
        alloy += node.alloyIncome;
        chrono += node.chronoIncome;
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
  );
  const incomeAfter = computePassiveIncomeSum(
    candidateRecords,
    afterPresent,
    targetTurn,
    presentTurn,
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
  private activeTurnResolution: ActiveTurnResolution | null;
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
      crystallized: false,
    });
    this.nextInterventionSeq = 1;
    this.activeTurnResolution = null;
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
    return this.activeTurnResolution?.currentPendingBattle
      ? clonePendingTurnBattle(this.activeTurnResolution.currentPendingBattle)
      : null;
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
    if (turnsBack > this.config.eventHorizonTurns) {
      return false;
    }
    const record = this.turnRecords.get(turn);
    return record !== undefined && !record.crystallized;
  }

  public isTurnCrystallized(turn: number): boolean {
    const record = this.turnRecords.get(turn);
    return record ? record.crystallized : false;
  }

  private guardPlayerCommand(): ActionResult<Record<string, never>> | null {
    if (this.presentState.matchStatus !== 'ongoing') {
      return {
        ok: false,
        error: 'MATCH_FINISHED',
        message: 'Match has already ended.',
      };
    }
    if (this.activeTurnResolution || this.activeCascadeResolution) {
      return {
        ok: false,
        error: 'TURN_RESOLUTION_PENDING',
        message: 'Resolve pending battles before issuing new commands.',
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
    const guard = this.guardPlayerCommand();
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
      applyBattleRecordToNode(node, battleRecord);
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

  private commitCompletedTurnResolution(): {
    status: 'completed';
    battles: BattleRecord[];
    state: StrategicState;
  } {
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
      crystallized: false,
    });

    for (const [turnNumber, record] of this.turnRecords.entries()) {
      if (newPresentTurn - turnNumber > this.config.eventHorizonTurns) {
        record.crystallized = true;
      }
    }

    return {
      status: 'completed',
      battles: completedRecord.battles.map(cloneBattleRecord),
      state: cloneState(this.presentState),
    };
  }

  public calculateInterventionCost(
    targetTurn: number,
    unitIds: readonly string[],
    targetNodeId?: string,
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
    const targetRecord = this.turnRecords.get(targetTurn);
    if (turnsBack > this.config.eventHorizonTurns || !targetRecord) {
      return {
        ok: false,
        error: 'PAST_EVENT_HORIZON',
        message: `Target turn ${targetTurn} is ${turnsBack} turns back, exceeding the ${this.config.eventHorizonTurns}-turn event horizon.`,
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
  ): EligibleInterventionTarget[] {
    if (!this.isTurnMutable(targetTurn)) {
      return [];
    }
    const record = this.turnRecords.get(targetTurn);
    if (!record) {
      return [];
    }

    const preBattleState = this.simulateTurnPreBattle(record);
    const battleNodeIds = new Set(record.battles.map((b) => b.nodeId));
    const pendingNodeIds = new Set(
      preBattleState.pendingAttacks.map((a) => a.targetNodeId),
    );

    const targets: EligibleInterventionTarget[] = [];
    for (const nodeId of preBattleState.nodeOrder) {
      const node = preBattleState.nodes[nodeId];
      if (!node || node.owner === 'player' || node.isHomeworld) {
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
        scarCount,
      });
    }
    return targets;
  }

  public prepareIntervention(
    request: TemporalInterventionRequest,
  ): ActionResult<PreparedIntervention> {
    const guard = this.guardPlayerCommand();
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

    const preBattleState = this.simulateTurnPreBattle(targetRecord);
    const targetNode = preBattleState.nodes[request.targetNodeId];
    if (!targetNode) {
      return {
        ok: false,
        error: 'NODE_NOT_FOUND',
        message: `Target node "${request.targetNodeId}" does not exist.`,
      };
    }
    if (targetNode.isHomeworld) {
      return {
        ok: false,
        error: 'HOMEWORLD_ANCHORED',
        message: `Homeworld "${targetNode.name}" is anchored to the Present and immune to past-turn injections.`,
      };
    }
    if (targetNode.owner === 'player') {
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
      .filter((intervention) => intervention.targetNodeId === targetNode.id)
      .flatMap((intervention) => cloneUnits(intervention.injectedUnits));

    const originalAttackers = [
      ...conventionalAttackers,
      ...priorInjectedAttackers,
    ];

    const interventionId = `intervention_${this.nextInterventionSeq}`;
    const injectedUnits: UnitInstance[] = selectedUnits.map(({ unit }) => ({
      id: `${unit.id}@${interventionId}`,
      archetype: unit.archetype,
      owner: 'player',
      power: unit.power,
      mass: unit.mass,
      createdTurn: request.targetTurn,
      movedThisTurn: false,
      unmoored: false,
      ...(unit.isBorrowed ? { isBorrowed: true } : {}),
      ...(unit.borrowedDebtId !== undefined
        ? { borrowedDebtId: unit.borrowedDebtId }
        : {}),
      projectedFromTurn: currentTurn,
    }));

    const hasHistoricalBattle =
      targetRecord.battles.some((b) => b.nodeId === targetNode.id) ||
      conventionalAttackers.length > 0;

    return {
      ok: true,
      interventionId,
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
          const adapted = applyDownstreamCommandsForTurn(
            cascade.simState,
            rec.commands,
            t,
            this.config,
          );
          rec.commands = adapted.keptCommands;
          if (adapted.disruptions.length > 0) {
            cascade.disruptionsByTurn.set(t, adapted.disruptions);
          }
          cascade.paradoxOrphans.push(...adapted.orphans);
        } else {
          for (const cmd of rec.commands) {
            applyCommandToState(cascade.simState, cmd, this.config);
          }
        }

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
    const presentAdapted = applyDownstreamCommandsForTurn(
      cascade.simState,
      presentRec.commands,
      currentTurn,
      this.config,
    );
    presentRec.commands = presentAdapted.keptCommands;
    if (presentAdapted.disruptions.length > 0) {
      cascade.disruptionsByTurn.set(currentTurn, presentAdapted.disruptions);
    }
    cascade.paradoxOrphans.push(...presentAdapted.orphans);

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

  /**
   * Read-only forecast of what an intervention will change across `[targetTurn .. presentTurn]`,
   * surfacing unfavorable downstream shifts, disrupted commands, and Grandfather Paradox risks.
   */
  public previewInterventionRipple(
    request: TemporalInterventionRequest,
  ): ActionResult<InterventionRipplePreview> {
    const prep = this.prepareIntervention(request);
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
      defenderStaticPower: this.config.defenseTierPower[prep.defenderTier],
      defenderTotalPower:
        sumFleetPower(prep.defenderUnits) +
        this.config.defenseTierPower[prep.defenderTier],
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
      applyBattleRecordToNode(node, battleRecord);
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
    for (const cmd of record.commands) {
      applyCommandToState(simState, cmd, this.config);
    }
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

export function createStrategicGame(
  options?: StrategicEngineOptions,
): StrategicTimelineEngine {
  return new StrategicTimelineEngine(options);
}
