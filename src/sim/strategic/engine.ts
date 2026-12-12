import { DEFAULT_STRATEGIC_CONFIG } from '../../../data/strategicConfig';
import { DEFAULT_RNG_SEED, normalizeSeed } from '../rng';
import {
  resolveBattleStub,
  resolveBattleWithTacticalOutcome,
} from './battleResolver';
import {
  cloneBattleRecord,
  cloneIntervention,
  cloneState,
  cloneTacticalOutcomeOverride,
  cloneTurnRecord,
  cloneUnit,
  cloneUnits,
} from './clone';
import { runMinorFactionTurn } from './minorAi';
import type {
  ActionResult,
  BattleInput,
  BattleRecord,
  DefenseTier,
  EligibleInterventionTarget,
  NodeRippleDiff,
  PreparedIntervention,
  StrategicConfig,
  StrategicNodeState,
  StrategicState,
  TacticalOutcomeOverride,
  TemporalInterventionRecord,
  TemporalInterventionRequest,
  TemporalInterventionSuccess,
  TimelineRippleSummary,
  TurnCommand,
  TurnRecord,
  UnitArchetypeId,
  UnitInstance,
} from './types';

export interface StrategicEngineOptions {
  config?: StrategicConfig;
  seed?: number;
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

  // Verify the strategic graph is connected via BFS.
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

function createInitialState(config: StrategicConfig, seed: number): StrategicState {
  let nextUnitSeq = 1;
  const nodes: Record<string, StrategicNodeState> = {};
  const nodeOrder: string[] = [];

  for (const nodeCfg of config.nodes) {
    const fleet: UnitInstance[] = [];
    for (const archetypeId of nodeCfg.initialFleet) {
      const arch = config.unitArchetypes[archetypeId];
      fleet.push({
        id: `unit_${nextUnitSeq}`,
        archetype: arch.id,
        owner: nodeCfg.owner,
        power: arch.power,
        mass: arch.mass,
        createdTurn: 1,
      });
      nextUnitSeq += 1;
    }

    nodes[nodeCfg.id] = {
      id: nodeCfg.id,
      name: nodeCfg.name,
      neighbors: [...nodeCfg.neighbors],
      owner: nodeCfg.owner,
      defenseTier: nodeCfg.defenseTier,
      alloyIncome: nodeCfg.alloyIncome,
      chronoIncome: nodeCfg.chronoIncome,
      fleet,
      minorTurnsHeld: 0,
    };
    nodeOrder.push(nodeCfg.id);
  }

  return {
    turn: 1,
    alloy: config.startingAlloy,
    chronoCharge: config.startingChronoCharge,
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
): ActionResult<{ spawnedUnit?: UnitInstance }> {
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
      const arch = config.unitArchetypes[command.archetype];
      if (state.alloy < arch.alloyCost) {
        return {
          ok: false,
          error: 'INSUFFICIENT_ALLOY',
          message: `Need ${arch.alloyCost} Alloy to produce ${arch.name}, have ${state.alloy}.`,
        };
      }

      state.alloy -= arch.alloyCost;
      const unit: UnitInstance = {
        id: `unit_${state.nextUnitSeq}`,
        archetype: arch.id,
        owner: 'player',
        power: arch.power,
        mass: arch.mass,
        createdTurn: state.turn,
      };
      state.nextUnitSeq += 1;
      node.fleet.push(unit);
      return { ok: true, spawnedUnit: cloneUnit(unit) };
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
        movingUnits.push(found);
      }

      fromNode.fleet = fromNode.fleet.filter((unit) => !uniqueIds.has(unit.id));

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

/**
 * Resolves end-of-turn phases on `state` in deterministic order:
 * 1. Battles (conventional pending attacks + temporal strike-force injections)
 * 2. Minor Faction turtling AI (+1 defense tier every 2 turns up to Tier 4 on remaining minor nodes)
 * 3. Resource income (Alloy and Chrono-Charge from player-owned nodes, including newly captured nodes)
 * 4. Turn counter increment (`turn` -> `turn + 1`)
 */
function resolveTurnEnd(
  state: StrategicState,
  interventionsForTurn: readonly TemporalInterventionRecord[],
  config: StrategicConfig,
): BattleRecord[] {
  const battles: BattleRecord[] = [];
  const turn = state.turn;

  for (const nodeId of state.nodeOrder) {
    const node = state.nodes[nodeId];
    if (!node) {
      continue;
    }

    const conventionalUnits = state.pendingAttacks
      .filter(
        (attack) =>
          attack.targetNodeId === nodeId && attack.attackerOwner === 'player',
      )
      .flatMap((attack) => attack.units);

    const nodeInterventions = interventionsForTurn.filter(
      (intervention) => intervention.targetNodeId === nodeId,
    );

    const injectedUnits = nodeInterventions.flatMap((intervention) =>
      cloneUnits(intervention.injectedUnits),
    );

    if (conventionalUnits.length === 0 && injectedUnits.length === 0) {
      continue;
    }

    if (node.owner === 'player') {
      node.fleet.push(...cloneUnits(conventionalUnits), ...injectedUnits);
      continue;
    }

    const battleInput: BattleInput = {
      turn,
      nodeId,
      attackerOwner: 'player',
      attackerUnits: conventionalUnits,
      injectedUnits,
      defenderOwner: node.owner,
      defenderTier: node.defenseTier,
      defenderStaticPower: config.defenseTierPower[node.defenseTier],
      defenderUnits: node.fleet,
    };

    let tacticalOverride: TacticalOutcomeOverride | undefined;
    for (let i = nodeInterventions.length - 1; i >= 0; i -= 1) {
      const candidate = nodeInterventions[i]?.tacticalOutcome;
      if (
        candidate &&
        isTacticalOverrideCompatible(
          candidate,
          conventionalUnits,
          injectedUnits,
          node.fleet,
          node.defenseTier,
        )
      ) {
        tacticalOverride = candidate;
        break;
      }
    }

    const battleRecord = tacticalOverride
      ? resolveBattleWithTacticalOutcome(battleInput, tacticalOverride)
      : resolveBattleStub(battleInput);

    battles.push(battleRecord);

    if (battleRecord.winner === 'player') {
      node.owner = 'player';
      node.defenseTier = 1;
      node.minorTurnsHeld = 0;
      node.fleet = cloneUnits(battleRecord.survivingAttackers);
    } else {
      node.fleet = cloneUnits(battleRecord.survivingDefenders);
    }
  }

  state.pendingAttacks = [];

  // Phase 2: Minor Faction turtling AI (runs after Turn T battles).
  runMinorFactionTurn(state, config);

  // Phase 3: End-of-turn Alloy and Chrono-Charge income (runs after Turn T battles).
  for (const nodeId of state.nodeOrder) {
    const node = state.nodes[nodeId];
    if (node && node.owner === 'player') {
      state.alloy += node.alloyIncome;
      state.chronoCharge += node.chronoIncome;
    }
  }

  // Phase 4: Advance turn counter to T + 1.
  state.turn += 1;

  return battles;
}

export class StrategicTimelineEngine {
  private readonly config: StrategicConfig;
  private presentState: StrategicState;
  private readonly turnRecords: Map<number, TurnRecord>;
  private nextInterventionSeq: number;

  constructor(options: StrategicEngineOptions = {}) {
    this.config = options.config ?? DEFAULT_STRATEGIC_CONFIG;
    validateStrategicConfig(this.config);

    const seed = options.seed ?? DEFAULT_RNG_SEED;
    const initial = createInitialState(this.config, seed);
    this.presentState = cloneState(initial);
    this.turnRecords = new Map<number, TurnRecord>();
    this.turnRecords.set(1, {
      turn: 1,
      startSnapshot: cloneState(initial),
      commands: [],
      interventions: [],
      battles: [],
      crystallized: false,
    });
    this.nextInterventionSeq = 1;
  }

  public getConfig(): StrategicConfig {
    return this.config;
  }

  public getCurrentTurn(): number {
    return this.presentState.turn;
  }

  public getPresentState(): StrategicState {
    return cloneState(this.presentState);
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

  /**
   * Returns true iff `turn` is a past turn within `1 <= currentTurn - turn <= eventHorizonTurns`
   * and has not crystallized.
   */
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

  /** Produces a unit at a player-owned node in the present turn. */
  public produceUnit(
    nodeId: string,
    archetype: UnitArchetypeId,
  ): ActionResult<{ unit: UnitInstance; state: StrategicState }> {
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
      unit: result.spawnedUnit!,
      state: cloneState(this.presentState),
    };
  }

  /** Dispatches a player fleet across an adjacent graph edge in the present turn. */
  public dispatchFleet(
    fromNodeId: string,
    toNodeId: string,
    unitIds: string[],
  ): ActionResult<{ state: StrategicState }> {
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
   * Resolves the current turn, snapshots the start-of-turn state for `turn + 1`,
   * and crystallizes any past turns beyond the 8-turn event horizon.
   */
  public advanceTurn(): StrategicState {
    const completedTurn = this.presentState.turn;
    const completedRecord = this.turnRecords.get(completedTurn);
    if (!completedRecord) {
      throw new Error(`Missing TurnRecord for active turn ${completedTurn}.`);
    }

    const battles = resolveTurnEnd(
      this.presentState,
      completedRecord.interventions,
      this.config,
    );
    completedRecord.battles = battles;

    const newPresentTurn = this.presentState.turn;
    this.turnRecords.set(newPresentTurn, {
      turn: newPresentTurn,
      startSnapshot: cloneState(this.presentState),
      commands: [],
      interventions: [],
      battles: [],
      crystallized: false,
    });

    // Lock turns older than the rolling event horizon (`newPresentTurn - turn > eventHorizonTurns`).
    for (const [turnNumber, record] of this.turnRecords.entries()) {
      if (newPresentTurn - turnNumber > this.config.eventHorizonTurns) {
        record.crystallized = true;
      }
    }

    return cloneState(this.presentState);
  }

  public calculateInterventionCost(
    targetTurn: number,
    unitIds: readonly string[],
  ): ActionResult<{ turnsBack: number; totalMass: number; chronoCost: number }> {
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

    const selected = this.findPlayerUnitsInPresent(unitIds);
    if (!selected) {
      return {
        ok: false,
        error: 'INVALID_UNIT_SELECTION',
        message: 'Strike force must specify unique, available player units in the present.',
      };
    }

    let totalMass = 0;
    for (const unit of selected) {
      totalMass += unit.mass;
    }

    const chronoCost =
      totalMass * turnsBack * this.config.chronoCostPerMassPerTurn;
    return {
      ok: true,
      turnsBack,
      totalMass,
      chronoCost,
    };
  }

  /**
   * Returns all non-player nodes eligible for a temporal intervention at `targetTurn`
   * (or an empty array if `targetTurn` is outside the mutable 8-turn window).
   */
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
      if (!node || node.owner === 'player') {
        continue;
      }
      targets.push({
        nodeId: node.id,
        owner: node.owner,
        defenseTier: node.defenseTier,
        hasHistoricalBattle:
          battleNodeIds.has(node.id) || pendingNodeIds.has(node.id),
      });
    }
    return targets;
  }

  /**
   * Read-only preview/preparation for launching a live tactical intervention battle.
   * Validates horizon, Chrono-Charge, selected present units, and node eligibility,
   * and returns the locked Turn `T` deployment plus deterministic injected unit IDs.
   */
  public prepareIntervention(
    request: TemporalInterventionRequest,
  ): ActionResult<PreparedIntervention> {
    const currentTurn = this.presentState.turn;
    const costCheck = this.calculateInterventionCost(
      request.targetTurn,
      request.unitIds,
    );
    if (!costCheck.ok) {
      return costCheck;
    }

    const targetRecord = this.turnRecords.get(request.targetTurn);
    if (!targetRecord || !this.presentState.nodes[request.targetNodeId]) {
      return {
        ok: false,
        error: 'NODE_NOT_FOUND',
        message: `Target node "${request.targetNodeId}" does not exist.`,
      };
    }

    if (this.presentState.chronoCharge < costCheck.chronoCost) {
      return {
        ok: false,
        error: 'INSUFFICIENT_CHRONO_CHARGE',
        message: `Need ${costCheck.chronoCost} Chrono-Charge to jump ${costCheck.turnsBack} turns with mass ${costCheck.totalMass}, have ${this.presentState.chronoCharge}.`,
      };
    }

    const selectedUnits = this.findPlayerUnitsInPresent(request.unitIds);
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
    const injectedUnits: UnitInstance[] = selectedUnits.map((unit) => ({
      id: `${unit.id}@${interventionId}`,
      archetype: unit.archetype,
      owner: 'player',
      power: unit.power,
      mass: unit.mass,
      createdTurn: request.targetTurn,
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

  /**
   * Temporal Intervention API:
   * - Validates `targetTurn` is within the mutable 8-turn event horizon (`1 <= currentTurn - T <= 8`).
   * - Deducts Chrono-Charge scaled by (`forceMass * turnsBack * rate`) and removes sent units from the present.
   * - Injects the strike force into Turn `T`'s battle at `targetNodeId` (before Turn `T`'s end-of-turn
   *   Minor Faction upgrades and income), records the new battle outcome (using live tactical results when provided),
   *   and deterministically re-simulates Turns `T + 1` through `currentTurn`.
   */
  public intervene(
    request: TemporalInterventionRequest,
  ): ActionResult<TemporalInterventionSuccess> {
    const currentTurn = this.presentState.turn;
    const costCheck = this.calculateInterventionCost(
      request.targetTurn,
      request.unitIds,
    );
    if (!costCheck.ok) {
      return costCheck;
    }

    if (!this.presentState.nodes[request.targetNodeId]) {
      return {
        ok: false,
        error: 'NODE_NOT_FOUND',
        message: `Target node "${request.targetNodeId}" does not exist.`,
      };
    }

    if (this.presentState.chronoCharge < costCheck.chronoCost) {
      return {
        ok: false,
        error: 'INSUFFICIENT_CHRONO_CHARGE',
        message: `Need ${costCheck.chronoCost} Chrono-Charge to jump ${costCheck.turnsBack} turns with mass ${costCheck.totalMass}, have ${this.presentState.chronoCharge}.`,
      };
    }

    const selectedUnits = this.findPlayerUnitsInPresent(request.unitIds);
    if (!selectedUnits) {
      return {
        ok: false,
        error: 'INVALID_UNIT_SELECTION',
        message: 'Strike force must specify unique, available player units in the present.',
      };
    }

    const interventionId = `intervention_${this.nextInterventionSeq}`;
    const injectedUnits: UnitInstance[] = selectedUnits.map((unit) => ({
      id: `${unit.id}@${interventionId}`,
      archetype: unit.archetype,
      owner: 'player',
      power: unit.power,
      mass: unit.mass,
      createdTurn: request.targetTurn,
      projectedFromTurn: currentTurn,
    }));

    const interventionRecord: TemporalInterventionRecord = {
      id: interventionId,
      executedAtTurn: currentTurn,
      targetTurn: request.targetTurn,
      targetNodeId: request.targetNodeId,
      turnsBack: costCheck.turnsBack,
      totalMass: costCheck.totalMass,
      chronoCost: costCheck.chronoCost,
      consumedUnitIds: [...request.unitIds],
      injectedUnits,
      ...(request.tacticalOutcome
        ? {
            tacticalOutcome: cloneTacticalOutcomeOverride(
              request.tacticalOutcome,
            ),
          }
        : {}),
    };

    // Clone mutable timeline slice [targetTurn .. currentTurn] so replay is atomic.
    const candidateRecords = new Map<number, TurnRecord>();
    for (let t = request.targetTurn; t <= currentTurn; t += 1) {
      const existing = this.turnRecords.get(t);
      if (!existing) {
        throw new Error(`Missing TurnRecord for turn ${t} during intervention.`);
      }
      candidateRecords.set(t, cloneTurnRecord(existing));
    }

    candidateRecords
      .get(request.targetTurn)!
      .interventions.push(cloneIntervention(interventionRecord));

    candidateRecords.get(currentTurn)!.commands.push({
      type: 'temporal_departure',
      interventionId,
      targetTurn: request.targetTurn,
      targetNodeId: request.targetNodeId,
      chronoCost: costCheck.chronoCost,
      consumedUnitIds: [...request.unitIds],
    });

    // Deterministically re-simulate from Turn T's start-of-turn snapshot forward to present.
    const simState = cloneState(
      candidateRecords.get(request.targetTurn)!.startSnapshot,
    );

    for (let t = request.targetTurn; t < currentTurn; t += 1) {
      const rec = candidateRecords.get(t)!;
      if (t > request.targetTurn) {
        rec.startSnapshot = cloneState(simState);
      }

      for (const cmd of rec.commands) {
        const cmdResult = applyCommandToState(simState, cmd, this.config);
        if (!cmdResult.ok) {
          return {
            ok: false,
            error: 'CAUSAL_PARADOX',
            message: `Rewriting turn ${request.targetTurn} invalidated a turn ${t} action (${cmdResult.message}).`,
          };
        }
      }

      rec.battles = resolveTurnEnd(simState, rec.interventions, this.config);
    }

    // Re-apply present turn startSnapshot and all present-turn commands (including temporal_departure).
    const presentRec = candidateRecords.get(currentTurn)!;
    presentRec.startSnapshot = cloneState(simState);
    for (const cmd of presentRec.commands) {
      const cmdResult = applyCommandToState(simState, cmd, this.config);
      if (!cmdResult.ok) {
        return {
          ok: false,
          error: 'CAUSAL_PARADOX',
          message: `Rewriting turn ${request.targetTurn} caused a present-turn paradox (${cmdResult.message}).`,
        };
      }
    }

    // Commit rewritten timeline slice.
    for (const [t, rec] of candidateRecords.entries()) {
      this.turnRecords.set(t, rec);
    }
    this.presentState = simState;
    this.nextInterventionSeq += 1;

    const targetTurnBattles = candidateRecords
      .get(request.targetTurn)!
      .battles.map(cloneBattleRecord);

    return {
      ok: true,
      intervention: cloneIntervention(interventionRecord),
      targetTurnBattles,
      presentState: cloneState(this.presentState),
    };
  }

  private simulateTurnPreBattle(record: TurnRecord): StrategicState {
    const simState = cloneState(record.startSnapshot);
    for (const cmd of record.commands) {
      applyCommandToState(simState, cmd, this.config);
    }
    return simState;
  }

  private findPlayerUnitsInPresent(
    unitIds: readonly string[],
  ): UnitInstance[] | undefined {
    if (unitIds.length === 0) {
      return undefined;
    }
    const unique = new Set(unitIds);
    if (unique.size !== unitIds.length) {
      return undefined;
    }

    const unitLookup = new Map<string, UnitInstance>();
    for (const nodeId of this.presentState.nodeOrder) {
      const node = this.presentState.nodes[nodeId];
      if (!node || node.owner !== 'player') {
        continue;
      }
      for (const unit of node.fleet) {
        if (unit.owner === 'player') {
          unitLookup.set(unit.id, unit);
        }
      }
    }

    const found: UnitInstance[] = [];
    for (const unitId of unitIds) {
      const unit = unitLookup.get(unitId);
      if (!unit) {
        return undefined;
      }
      found.push(unit);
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

  return {
    targetTurn,
    targetNodeId,
    presentTurn: after.turn,
    alloyDelta: after.alloy - before.alloy,
    chronoDelta: after.chronoCharge - before.chronoCharge,
    flippedNodeIds,
    nodeDiffs,
  };
}

export function createStrategicGame(
  options?: StrategicEngineOptions,
): StrategicTimelineEngine {
  return new StrategicTimelineEngine(options);
}
