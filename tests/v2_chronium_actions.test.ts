import { describe, expect, it } from 'vitest';
import { DEFAULT_STRATEGIC_CONFIG } from '../data/strategicConfig';
import {
  createStrategicGame,
  getCoexistingTwinUnitIds,
} from '../src/sim/strategic/index';

describe('Phase V2-2: Chronium Action Suite v2', () => {
  it('enforces Time Gate gating on 0-hop backward jumps and unlocks after construction', () => {
    const game = createStrategicGame({
      seed: 8101,
      config: {
        ...DEFAULT_STRATEGIC_CONFIG,
        startingMetal: 120,
        startingCrystal: 80,
        startingChronium: 60,
      },
    });

    game.advanceTurn(); // -> Turn 2
    const homeUnit = game.getPresentState().nodes['hegemony_home']!.fleet[0]!;

    // 1. Before building a Time Gate, cost/prepare/launch all return TIME_GATE_REQUIRED,
    //    and zeroHopOnly eligibility excludes nodes without an active Time Gate.
    const costBlocked = game.calculateTemporalJumpCost(
      1,
      [homeUnit.id],
      'hegemony_home',
    );
    expect(costBlocked.ok).toBe(false);
    if (!costBlocked.ok) {
      expect(costBlocked.error).toBe('TIME_GATE_REQUIRED');
    }

    const prepBlocked = game.prepareTemporalJump({
      targetTurn: 1,
      targetNodeId: 'hegemony_home',
      unitIds: [homeUnit.id],
    });
    expect(prepBlocked.ok).toBe(false);
    if (!prepBlocked.ok) {
      expect(prepBlocked.error).toBe('TIME_GATE_REQUIRED');
    }

    const launchBlocked = game.launchTemporalJump({
      targetTurn: 1,
      targetNodeId: 'hegemony_home',
      unitIds: [homeUnit.id],
    });
    expect(launchBlocked.ok).toBe(false);
    if (!launchBlocked.ok) {
      expect(launchBlocked.error).toBe('TIME_GATE_REQUIRED');
    }

    const eligibleBefore = game.getEligibleInterventionTargets(1, {
      includeFriendlyNodes: true,
      zeroHopOnly: true,
    });
    expect(eligibleBefore.some((t) => t.nodeId === 'hegemony_home')).toBe(false);

    // 2. Queue Time Gate (buildTurns = 2): still gated while under construction on Turn 3.
    expect(
      game.queueStructureProduction('hegemony_home', 'time_gate').ok,
    ).toBe(true);
    game.advanceTurn(); // -> Turn 3 (1 turn remaining)
    const whileBuilding = game.launchTemporalJump({
      targetTurn: 1,
      targetNodeId: 'hegemony_home',
      unitIds: [homeUnit.id],
    });
    expect(whileBuilding.ok).toBe(false);
    if (!whileBuilding.ok) {
      expect(whileBuilding.error).toBe('TIME_GATE_REQUIRED');
    }

    // 3. Time Gate completes at start of Turn 4 -> 0-hop jump to friendly Homeworld unlocks!
    game.advanceTurn(); // -> Turn 4
    expect(
      game.getPresentState().nodes['hegemony_home']!.structures,
    ).toContain('time_gate');

    const eligibleAfter = game.getEligibleInterventionTargets(2, {
      includeFriendlyNodes: true,
      zeroHopOnly: true,
    });
    expect(eligibleAfter.some((t) => t.nodeId === 'hegemony_home')).toBe(true);
    expect(eligibleAfter.some((t) => t.nodeId === 'rival_home')).toBe(false);

    const costOk = game.calculateTemporalJumpCost(
      2,
      [homeUnit.id],
      'hegemony_home',
    );
    expect(costOk.ok).toBe(true);

    const launchOk = game.launchTemporalJump({
      targetTurn: 2,
      targetNodeId: 'hegemony_home',
      unitIds: [homeUnit.id],
    });
    expect(launchOk.ok).toBe(true);
    if (!launchOk.ok) return;
    expect(launchOk.intervention.injectedUnits[0]!.movedThisTurn).toBe(true);
  });

  it('transfers Metal and Crystal backward at a 35% tax to fund retroactive Cruiser construction', () => {
    const game = createStrategicGame({
      seed: 8202,
      config: {
        ...DEFAULT_STRATEGIC_CONFIG,
        startingMetal: 20,
        startingCrystal: 0,
        startingChronium: 80,
        waveSpeedTurnsPerRound: 3,
      },
    });

    // Advance to Turn 6 (no builds on Turn 3, so T3 accumulates passive Metal/Crystal;
    // spend Turn 1-3 resources on Turn 3? Better: advance to Turn 3, spend all Metal on Metal Extractors,
    // then advance to Turn 6 so Turn 3 has low Metal & Crystal!)
    game.advanceTurn(); // -> Turn 2
    game.advanceTurn(); // -> Turn 3 (metal = 20 + 20 + 20 = 60, crystal = 0 + 8 + 8 = 16)
    expect(
      game.queueStructureProduction('hegemony_home', 'metal_extractor').ok,
    ).toBe(true);
    expect(
      game.queueStructureProduction('hegemony_home', 'metal_extractor').ok,
    ).toBe(true); // Turn 3 post-command now has 12M, 16C (insufficient for 42M/14C Cruiser!)
    expect(game.getTurnPlanningState(3).metal).toBe(12);

    while (game.getCurrentTurn() < 6 && game.getMatchStatus() === 'ongoing') {
      game.advanceTurn();
    }
    expect(game.getCurrentTurn()).toBe(6);

    const presentBefore = game.getPresentState();
    expect(presentBefore.metal).toBeGreaterThanOrEqual(100);
    expect(presentBefore.crystal).toBeGreaterThanOrEqual(40);

    // 1. Price transfer of 100 Metal + 40 Crystal to Turn 3 (T-3):
    //    65 Metal & 26 Crystal delivered (35% tax), Chronium = ceil((100 + 40*1.5) * 3 * 0.05) = 24C.
    const costPreview = game.calculateBackwardTransferCost(3, 100, 40);
    expect(costPreview.ok).toBe(true);
    if (!costPreview.ok) return;
    expect(costPreview.turnsBack).toBe(3);
    expect(costPreview.metalReceived).toBe(65);
    expect(costPreview.crystalReceived).toBe(26);
    expect(costPreview.taxRate).toBe(0.35);
    expect(costPreview.scarMultiplier).toBe(1);
    expect(costPreview.chronoCost).toBe(24);

    // 2. Execute transferResourcesBackward: Present pays gross immediately, Turn 3 receives taxed resources.
    const xfer = game.transferResourcesBackward({
      targetTurn: 3,
      metal: 100,
      crystal: 40,
    });
    expect(xfer.ok).toBe(true);
    if (!xfer.ok) return;
    expect(xfer.metalReceived).toBe(65);
    expect(xfer.crystalReceived).toBe(26);
    expect(xfer.chronoCost).toBe(24);

    expect(game.getPresentState().metal).toBe(presentBefore.metal - 100);
    expect(game.getPresentState().crystal).toBe(presentBefore.crystal - 40);
    expect(game.getPresentState().chronium).toBe(presentBefore.chronium - 24);

    // Turn 3 planning state immediately shows the injected 65 Metal & 26 Crystal (12 + 65 = 77M, 16 + 26 = 42C).
    const t3Plan = game.getTurnPlanningState(3);
    expect(t3Plan.metal).toBe(77);
    expect(t3Plan.crystal).toBe(42);

    // 3. Second transfer to Turn 3 escalates Chronal Scar to 2x.
    const secondCost = game.calculateBackwardTransferCost(3, 10, 0);
    expect(secondCost.ok).toBe(true);
    if (secondCost.ok) {
      expect(secondCost.scarCount).toBe(1);
      expect(secondCost.scarMultiplier).toBe(2);
      expect(secondCost.chronoCost).toBe(3); // ceil(10 * 3 * 0.05 * 2) = 3
    }

    // 4. Use the transferred Turn 3 funds to retroactively queue a Heavy Cruiser (42M, 14C, 2T) on Turn 3!
    const buildCruiser = game.issueHistoricalCommand(3, {
      type: 'produce_unit',
      nodeId: 'hegemony_home',
      archetype: 'cruiser',
    });
    expect(buildCruiser.ok).toBe(true);

    // Invalid transfer requests fail cleanly.
    const invalidZero = game.transferResourcesBackward({
      targetTurn: 3,
      metal: 0,
      crystal: 0,
    });
    expect(invalidZero.ok).toBe(false);
    if (!invalidZero.ok) {
      expect(invalidZero.error).toBe('INVALID_RESOURCE_AMOUNT');
    }

    const tooExpensive = game.transferResourcesBackward({
      targetTurn: 3,
      metal: 9999,
      crystal: 0,
    });
    expect(tooExpensive.ok).toBe(false);
    if (!tooExpensive.ok) {
      expect(tooExpensive.error).toBe('INSUFFICIENT_ALLOY');
    }

    // Propagate wave to Present -> retroactive Cruiser arrives in Present fleet!
    let safety = 0;
    while (
      game.getActiveTimeWaves().length > 0 &&
      game.getMatchStatus() === 'ongoing' &&
      safety < 10
    ) {
      game.advanceTurn();
      safety += 1;
    }
    expect(game.getActiveTimeWaves()).toHaveLength(0);
    expect(
      game
        .getPresentState()
        .nodes['hegemony_home']!.fleet.some((u) => u.archetype === 'cruiser'),
    ).toBe(true);
  });

  it('projects units forward from T-4 to T-2 between active Time Gates and allows onward movement', () => {
    const game = createStrategicGame({
      seed: 8303,
      config: {
        ...DEFAULT_STRATEGIC_CONFIG,
        startingMetal: 120,
        startingCrystal: 60,
        startingRivalMetal: 0,
        startingRivalCrystal: 0,
        startingChronium: 80,
        waveSpeedTurnsPerRound: 3,
      },
    });

    // Build a Time Gate at hegemony_home on Turn 1 -> completes at start of Turn 3!
    expect(
      game.queueStructureProduction('hegemony_home', 'time_gate').ok,
    ).toBe(true);
    while (game.getCurrentTurn() < 7 && game.getMatchStatus() === 'ongoing') {
      game.advanceTurn();
    }
    expect(game.getCurrentTurn()).toBe(7);

    // At Turn 3 (T-4) and Turn 5 (T-2), hegemony_home is player-owned with an active Time Gate.
    const t3Plan = game.getTurnPlanningState(3);
    expect(t3Plan.nodes['hegemony_home']!.structures).toContain('time_gate');
    const unitsToProject = t3Plan.nodes['hegemony_home']!.fleet;
    const projectIds = unitsToProject.map((u) => u.id);
    expect(projectIds).toHaveLength(2);

    // On Turn 2 (T-5), Time Gate wasn't finished yet -> projectUnitsForward from T2 must fail with TIME_GATE_REQUIRED!
    const blockedNoGate = game.projectUnitsForward({
      sourceTurn: 2,
      targetTurn: 5,
      nodeId: 'hegemony_home',
      unitIds: projectIds,
    });
    expect(blockedNoGate.ok).toBe(false);
    if (!blockedNoGate.ok) {
      expect(blockedNoGate.error).toBe('TIME_GATE_REQUIRED');
    }

    // Project era-native units forward from Turn 3 (T-4) to Turn 5 (T-2)!
    const chronoBefore = game.getPresentState().chronium;
    const proj = game.projectUnitsForward({
      sourceTurn: 3,
      targetTurn: 5,
      nodeId: 'hegemony_home',
      unitIds: projectIds,
    });
    expect(proj.ok).toBe(true);
    if (!proj.ok) return;
    expect(proj.chronoCost).toBe(4); // 2 mass * (5 - 3) turns * 1
    expect(game.getPresentState().chronium).toBe(chronoBefore - 4);

    // Absent during intermediate Turn 4, arrived on Turn 5 with Jump Arrival Recovery!
    expect(
      game
        .getTurnPlanningState(4)
        .nodes['hegemony_home']!.fleet.some((u) => projectIds.includes(u.id)),
    ).toBe(false);
    const arrivedT5 = proj.turnState.nodes['hegemony_home']!.fleet.filter(
      (u) => projectIds.includes(u.id),
    );
    expect(arrivedT5).toHaveLength(2);
    expect(arrivedT5.every((u) => u.movedThisTurn)).toBe(true);

    // Cannot march outward on Turn 5 due to Jump Arrival Recovery, CAN march on Turn 6 (24 > 23 captures neutral_alpha)!
    const blockedT5Move = game.issueHistoricalCommand(5, {
      type: 'dispatch_fleet',
      fromNodeId: 'hegemony_home',
      toNodeId: 'neutral_alpha',
      unitIds: projectIds,
    });
    expect(blockedT5Move.ok).toBe(false);
    if (!blockedT5Move.ok) {
      expect(blockedT5Move.error).toBe('UNIT_ALREADY_MOVED');
    }

    const moveT6 = game.issueHistoricalCommand(6, {
      type: 'dispatch_fleet',
      fromNodeId: 'hegemony_home',
      toNodeId: 'neutral_alpha',
      unitIds: projectIds,
    });
    expect(moveT6.ok).toBe(true);

    // Propagate wave across T3 -> T5 -> Present cleanly without duplicating the units!
    let safety = 0;
    while (
      game.getActiveTimeWaves().length > 0 &&
      game.getMatchStatus() === 'ongoing' &&
      safety < 10
    ) {
      game.advanceTurn();
      safety += 1;
    }
    expect(game.getActiveTimeWaves()).toHaveLength(0);
    const allPlayerUnits = game
      .getPresentState()
      .nodeOrder.flatMap((id) =>
        game
          .getPresentState()
          .nodes[id]!.fleet.filter((u) => u.owner === 'player'),
      );
    for (const pid of projectIds) {
      expect(allPlayerUnits.filter((u) => u.id === pid)).toHaveLength(1);
    }
    expect(game.getPresentState().nodes['neutral_alpha']!.owner).toBe('player');
  });

  it('supports coexisting self-copies in battle and marks surviving future copy Unmoored when past self dies', () => {
    const twinConfig = {
      ...DEFAULT_STRATEGIC_CONFIG,
      startingMetal: 100,
      startingCrystal: 50,
      startingChronium: 150,
      waveSpeedTurnsPerRound: 3,
      nodes: DEFAULT_STRATEGIC_CONFIG.nodes.map((n) =>
        n.id === 'hegemony_home'
          ? {
              ...n,
              initialStructures: ['time_gate' as const],
              initialFleet: ['cruiser'] as ('cruiser')[],
            }
          : n,
      ),
    };

    const game = createStrategicGame({ seed: 8404, config: twinConfig });
    while (game.getCurrentTurn() < 5 && game.getMatchStatus() === 'ongoing') {
      game.advanceTurn();
    }
    expect(game.getCurrentTurn()).toBe(5);

    const pastCruiser = game.getPresentState().nodes['hegemony_home']!.fleet[0]!;
    expect(pastCruiser.lineageRootId).toBe(pastCruiser.id);

    // Jump pastCruiser from Turn 5 back to Turn 2 hegemony_home -> creates twin at Turn 2!
    const jump = game.launchTemporalJump({
      targetTurn: 2,
      targetNodeId: 'hegemony_home',
      unitIds: [pastCruiser.id],
    });
    expect(jump.ok).toBe(true);
    if (!jump.ok) return;

    const futureCruiser = jump.intervention.injectedUnits[0]!;
    expect(futureCruiser.id).toBe(`${pastCruiser.id}@intervention_1`);
    expect(futureCruiser.lineageRootId).toBe(pastCruiser.id);

    // On Turn 3 (after Turn 2 arrival recovery), BOTH copies coexist at hegemony_home!
    const t3Fleet = game.getTurnPlanningState(3).nodes['hegemony_home']!.fleet;
    expect(t3Fleet.map((u) => u.id).sort()).toEqual(
      [pastCruiser.id, futureCruiser.id].sort(),
    );
    const twinIds = getCoexistingTwinUnitIds(t3Fleet);
    expect(twinIds.has(pastCruiser.id)).toBe(true);
    expect(twinIds.has(futureCruiser.id)).toBe(true);

    // Dispatch BOTH copies together onto neutral_alpha on Turn 3 so they fight side-by-side!
    const dispatchTwins = game.issueHistoricalCommand(3, {
      type: 'dispatch_fleet',
      fromNodeId: 'hegemony_home',
      toNodeId: 'neutral_alpha',
      unitIds: [pastCruiser.id, futureCruiser.id],
    });
    expect(dispatchTwins.ok).toBe(true);

    // Step End Turn (Turn 5 -> Turn 6): Wave sweeps T2, T3, T4 and pauses on Turn 3 battle at neutral_alpha!
    const step1 = game.beginTurnResolution();
    expect(step1.ok).toBe(true);
    if (!step1.ok || step1.status !== 'awaiting_battle') {
      throw new Error('Expected wave to pause on Turn 3 coexisting-twin battle');
    }
    expect(step1.battle.turn).toBe(3);
    expect(step1.battle.nodeId).toBe('neutral_alpha');

    // Verify BOTH copies are fighting side-by-side in the same battle!
    const attackerIds = step1.battle.attackerUnits.map((u) => u.id);
    expect(attackerIds).toContain(pastCruiser.id);
    expect(attackerIds).toContain(futureCruiser.id);

    // Resolve tactically: player wins, past self (unit_1) DIES while future self (unit_1@intervention_1) SURVIVES!
    let nextStep = game.resolvePendingTurnBattle({
      winner: 'player',
      survivingPlayerUnitIds: [futureCruiser.id],
      survivingEnemyUnitIds: [],
      expectedAttackerIds: [...attackerIds].sort(),
      expectedDefenderIds: step1.battle.defenderUnits.map((u) => u.id).sort(),
      expectedDefenderTier: step1.battle.defenderTier,
    });
    expect(nextStep.ok).toBe(true);
    while (nextStep.ok && nextStep.status === 'awaiting_battle') {
      nextStep = game.resolvePendingTurnBattle();
    }

    // Advance remaining turn so wave impacts Present (Turn 5 departure -> Turn 7 Present).
    let safety = 0;
    while (
      game.getActiveTimeWaves().length > 0 &&
      game.getMatchStatus() === 'ongoing' &&
      safety < 10
    ) {
      game.advanceTurn();
      safety += 1;
    }

    // Past self died before Turn 5 departure -> Grandfather Paradox!
    // Future self MUST NOT be deleted; it survives at neutral_alpha marked Chronally Unmoored (-35% power)!
    const impact = game.getLastWaveImpactRipple();
    expect(impact).not.toBeNull();
    expect(
      impact!.paradoxEvents.some(
        (p) =>
          p.consumedUnitId === pastCruiser.id &&
          p.injectedUnitId === futureCruiser.id &&
          p.survivedInPresent,
      ),
    ).toBe(true);

    const alphaFleet = game.getPresentState().nodes['neutral_alpha']!.fleet;
    const survivingFuture = alphaFleet.find((u) => u.id === futureCruiser.id);
    expect(survivingFuture).toBeDefined();
    expect(survivingFuture!.unmoored).toBe(true);
    // 2 turns outside a Time Gate before origin (T3, T4) + Unmoored (-35%): round(28 * 0.65 * 0.8) = 15.
    expect(survivingFuture!.chronalDriftTurns).toBe(2);
    expect(survivingFuture!.power).toBe(Math.round(28 * 0.65 * 0.8));

    // Move back to hegemony_home (active Time Gate) -> still blocked from jumping until held 1 idle turn!
    expect(
      game.dispatchFleet('neutral_alpha', 'hegemony_home', [futureCruiser.id])
        .ok,
    ).toBe(true);
    game.advanceTurn(); // movedThisTurn was true during this turn, so NOT cured yet!

    const blockedJump = game.launchTemporalJump({
      targetTurn: game.getCurrentTurn() - 1,
      targetNodeId: 'hegemony_home',
      unitIds: [futureCruiser.id],
    });
    expect(blockedJump.ok).toBe(false);
    if (!blockedJump.ok) {
      expect(blockedJump.error).toBe('UNIT_UNMOORED');
    }

    // Hold 1 idle turn at hegemony_home Time Gate -> cures Unmoored + Chronal Drift!
    game.advanceTurn();
    const curedFuture = game
      .getPresentState()
      .nodes['hegemony_home']!.fleet.find((u) => u.id === futureCruiser.id)!;
    expect(curedFuture.unmoored).toBe(false);
    expect(curedFuture.chronalDriftTurns).toBeUndefined();
    expect(curedFuture.power).toBe(28);
  });
});
