import { describe, expect, it } from 'vitest';
import {
  DEFAULT_STRATEGIC_CONFIG,
  SANDBOX_SIX_NODE_CONFIG,
} from '../data/strategicConfig';
import {
  buildTacticalBattleRecord,
  createStrategicGame,
} from '../src/sim/strategic/index';
import {
  DEFAULT_TACTICAL_UNITS,
  initTacticalBattle,
  issuePlayerOrder,
  runTacticalTicks,
} from '../src/sim/tactical/index';

describe('Phase 3: The Vanguard (Temporal Debt & Asymmetry)', () => {
  it('enforces faction asymmetry on rosters, abilities, and tactical diamond units', () => {
    // Check tactical catalog loads all 3 Vanguard diamond archetypes.
    expect(DEFAULT_TACTICAL_UNITS.strike_raider.shape).toBe('diamond');
    expect(DEFAULT_TACTICAL_UNITS.pulse_interceptor.shape).toBe('diamond');
    expect(DEFAULT_TACTICAL_UNITS.phase_cruiser.shape).toBe('diamond');
    expect(DEFAULT_TACTICAL_UNITS.strike_raider.speed).toBeGreaterThan(
      DEFAULT_TACTICAL_UNITS.light_corvette.speed,
    );

    const vanguard = createStrategicGame({
      seed: 101,
      playerFaction: 'vanguard',
    });
    const vState = vanguard.getPresentState();
    expect(vState.playerFaction).toBe('vanguard');
    expect(vState.nodes['hegemony_home']!.name).toBe('Vanguard Drift');
    expect(vState.nodes['hegemony_home']!.fleet.map((u) => u.archetype)).toEqual([
      'raider',
      'raider',
    ]);

    // Vanguard cannot build Hegemony ships or deploy Chronal Anchors.
    const badBuild = vanguard.produceUnit('hegemony_home', 'frigate');
    expect(badBuild.ok).toBe(false);
    if (!badBuild.ok) expect(badBuild.error).toBe('INVALID_ARCHETYPE_FOR_FACTION');

    const badAnchor = vanguard.deployChronalAnchor('hegemony_home');
    expect(badAnchor.ok).toBe(false);
    if (!badAnchor.ok) expect(badAnchor.error).toBe('FACTION_ABILITY_LOCKED');

    // Hegemony cannot borrow from future or build Vanguard ships.
    const hegemony = createStrategicGame({
      seed: 101,
      playerFaction: 'hegemony',
    });
    const badBorrow = hegemony.borrowFromFuture('hegemony_home', 'raider');
    expect(badBorrow.ok).toBe(false);
    if (!badBorrow.ok) expect(badBorrow.error).toBe('FACTION_ABILITY_LOCKED');

    const badHegBuild = hegemony.produceUnit('hegemony_home', 'raider');
    expect(badHegBuild.ok).toBe(false);
    if (!badHegBuild.ok) {
      expect(badHegBuild.error).toBe('INVALID_ARCHETYPE_FOR_FACTION');
    }

    // Tactical bridge maps Vanguard units cleanly and runs RTS combat to completion.
    const tacVanguard = createStrategicGame({
      seed: 101,
      playerFaction: 'vanguard',
      config: { ...DEFAULT_STRATEGIC_CONFIG, startingChronoCharge: 30 },
    });
    tacVanguard.advanceTurn(); // -> Turn 2
    const raiderId =
      tacVanguard.getPresentState().nodes['hegemony_home']!.fleet[0]!.id;
    const borrow = tacVanguard.borrowFromFuture(
      'hegemony_home',
      'phase_cruiser',
    );
    expect(borrow.ok).toBe(true);
    if (!borrow.ok) return;

    const prep = tacVanguard.prepareIntervention({
      targetTurn: 1,
      targetNodeId: 'minor_bastion',
      unitIds: [borrow.unit.id, raiderId],
    });
    expect(prep.ok).toBe(true);
    if (!prep.ok) return;

    const tRecord = buildTacticalBattleRecord(prep);
    expect(tRecord.injectedUnits?.map((u) => u.archetype)).toEqual([
      'phase_cruiser',
      'strike_raider',
    ]);

    const tState = initTacticalBattle(tRecord);
    const pIds = tState.units
      .filter((u) => u.team === 'player')
      .map((u) => u.id);
    issuePlayerOrder(tState, {
      type: 'attack_move',
      unitIds: pIds,
      target: { x: 760, y: 270 },
    });
    runTacticalTicks(tState, 3600);
    expect(tState.status).toBe('finished');
    expect(tState.outcome!.winner).toBe('player');
  });

  it('scales Vanguard backward jump cost steeply past 3 turns while keeping 1-3T rewinds linear', () => {
    const vanguard = createStrategicGame({
      seed: 202,
      playerFaction: 'vanguard',
      config: {
        ...SANDBOX_SIX_NODE_CONFIG,
        startingChronoCharge: 200,
      },
    });
    while (vanguard.getCurrentTurn() < 7) {
      vanguard.advanceTurn();
    }
    const raiderId = vanguard.getPresentState().nodes['hegemony_home']!.fleet[0]!.id;

    // 2 turns back (Turn 5): within shallowHorizonTurns (3) -> depthMultiplier = 1 -> 1 * 2 * 2 = 4.
    const shallowCost = vanguard.calculateInterventionCost(
      5,
      [raiderId],
      'minor_bastion',
    );
    expect(shallowCost.ok).toBe(true);
    if (!shallowCost.ok) return;
    expect(shallowCost.depthMultiplier).toBe(1);
    expect(shallowCost.chronoCost).toBe(4);

    // 5 turns back (Turn 2): 2 turns past shallow horizon -> depthMultiplier = 1 + 2 * 0.5 = 2 -> 1 * 5 * 2 * 2 = 20.
    const deepCost = vanguard.calculateInterventionCost(
      2,
      [raiderId],
      'minor_bastion',
    );
    expect(deepCost.ok).toBe(true);
    if (!deepCost.ok) return;
    expect(deepCost.depthMultiplier).toBe(2);
    expect(deepCost.chronoCost).toBe(20);
  });

  it('completes the Borrow -> Build -> Repay Temporal Debt loop without default penalties', () => {
    const game = createStrategicGame({
      seed: 303,
      playerFaction: 'vanguard',
      config: {
        ...SANDBOX_SIX_NODE_CONFIG,
        startingAlloy: 100,
        startingChronoCharge: 20,
      },
    });

    // Turn 1: Borrow an Interceptor (8C, dueTurn = 4) and queue a replacement Interceptor (2T build).
    const borrowRes = game.borrowFromFuture('hegemony_home', 'interceptor');
    expect(borrowRes.ok).toBe(true);
    if (!borrowRes.ok) return;

    expect(borrowRes.unit.isBorrowed).toBe(true);
    expect(borrowRes.debt.dueTurn).toBe(4);
    expect(borrowRes.debt.status).toBe('active');
    expect(game.getPresentState().chronoCharge).toBe(12);

    // Cannot repay a debt with the borrowed unit itself.
    const selfRepay = game.repayTemporalDebt(borrowRes.debt.id, borrowRes.unit.id);
    expect(selfRepay.ok).toBe(false);
    if (!selfRepay.ok) {
      expect(selfRepay.error).toBe('CANNOT_REPAY_WITH_BORROWED_UNIT');
    }

    // Manufacture a replacement Interceptor on Turn 1 -> finishes by start of Turn 3.
    expect(game.produceUnit('hegemony_home', 'interceptor').ok).toBe(true);
    game.advanceTurn(); // -> Turn 2 (1T left)
    game.advanceTurn(); // -> Turn 3 (built interceptor spawns!)

    const builtInterceptor = game
      .getPresentState()
      .nodes['hegemony_home']!.fleet.find(
        (u) => u.archetype === 'interceptor' && !u.isBorrowed,
      )!;
    expect(builtInterceptor).toBeDefined();

    // Repay debt on Turn 3 before dueTurn (4).
    const repayRes = game.repayTemporalDebt(
      borrowRes.debt.id,
      builtInterceptor.id,
    );
    expect(repayRes.ok).toBe(true);
    const postRepay = game.getPresentState();
    expect(
      postRepay.temporalDebts.find((d) => d.id === borrowRes.debt.id)?.status,
    ).toBe('repaid');
    expect(
      postRepay.nodes['hegemony_home']!.fleet.some(
        (u) => u.id === borrowRes.unit.id,
      ),
    ).toBe(true);
    expect(
      postRepay.nodes['hegemony_home']!.fleet.some(
        (u) => u.id === builtInterceptor.id,
      ),
    ).toBe(false);

    // Advance past Turn 4 -> borrowed unit stays intact and no Chrono/Stun penalties trigger!
    game.advanceTurn(); // -> Turn 4
    game.advanceTurn(); // -> Turn 5
    const t5 = game.getPresentState();
    expect(t5.chronoIncomePenaltyTurns).toBe(0);
    expect(t5.nodes['hegemony_home']!.paradoxStunTurns).toBe(0);
    expect(
      t5.nodes['hegemony_home']!.fleet.some((u) => u.id === borrowRes.unit.id),
    ).toBe(true);
  });

  it('enforces unpaid Temporal Debt defaults (repossesses past-projected unit, wipes Chrono, halves income 2T, stuns origin 1T)', () => {
    const game = createStrategicGame({
      seed: 404,
      playerFaction: 'vanguard',
      config: {
        ...SANDBOX_SIX_NODE_CONFIG,
        startingAlloy: 200,
        startingChronoCharge: 40,
      },
    });

    // Turn 1: Borrow a Phase Cruiser (14C, dueTurn = 4).
    const borrowRes = game.borrowFromFuture('hegemony_home', 'phase_cruiser');
    expect(borrowRes.ok).toBe(true);
    if (!borrowRes.ok) return;

    game.advanceTurn(); // -> Turn 2
    game.advanceTurn(); // -> Turn 3

    // Queue a Raider on Turn 3 so we can verify Paradox Stun halts production during Turn 5!
    // Actually queue on Turn 4 (after Turn 4 starts) so it's in queue when Turn 4 ends!
    // Also project the borrowed Phase Cruiser back to Turn 2 minor_bastion on Turn 3 to verify anti-hide repossession!
    const jump = game.intervene({
      targetTurn: 2,
      targetNodeId: 'minor_bastion',
      unitIds: [borrowRes.unit.id],
    });
    expect(jump.ok).toBe(true);
    expect(
      game
        .getPresentState()
        .nodes['minor_bastion']!.fleet.some(
          (u) => u.borrowedDebtId === borrowRes.debt.id,
        ),
    ).toBe(true);

    game.advanceTurn(); // -> Turn 4 (dueTurn = 4)
    // Queue a 2T Interceptor on Turn 4: ticks 2 -> 1 at end of Turn 4, then Paradox Stun freezes it during Turn 5!
    expect(game.produceUnit('hegemony_home', 'interceptor').ok).toBe(true);

    // End Turn 4 without repaying -> Debt defaults at end of Turn 4!
    game.advanceTurn(); // -> Turn 5
    const t5 = game.getPresentState();
    expect(t5.temporalDebts[0]!.status).toBe('defaulted');
    // Past-projected copy at minor_bastion was repossessed!
    expect(
      t5.nodes['minor_bastion']!.fleet.some(
        (u) => u.borrowedDebtId === borrowRes.debt.id,
      ),
    ).toBe(false);
    expect(t5.chronoCharge).toBe(0);
    expect(t5.chronoIncomePenaltyTurns).toBe(2);
    expect(t5.nodes['hegemony_home']!.paradoxStunTurns).toBe(1);
    expect(t5.nodes['hegemony_home']!.productionQueue[0]!.turnsRemaining).toBe(1);

    // Turn 5 -> Turn 6: production at hegemony_home is halted by Paradox Stun and Chrono income is halved!
    // Homeworld (15C) + captured minor_bastion (0C) = 15C -> halved = floor(15 * 0.5) = 7C.
    game.advanceTurn(); // -> Turn 6
    const t6 = game.getPresentState();
    expect(t6.nodes['hegemony_home']!.paradoxStunTurns).toBe(0);
    expect(t6.nodes['hegemony_home']!.productionQueue).toHaveLength(1);
    expect(t6.nodes['hegemony_home']!.productionQueue[0]!.turnsRemaining).toBe(1);
    expect(t6.chronoCharge).toBe(7);
    expect(t6.chronoIncomePenaltyTurns).toBe(1);

    // Turn 6 -> Turn 7: stun expired -> interceptor finishes!
    game.advanceTurn();
    expect(
      game
        .getPresentState()
        .nodes['hegemony_home']!.fleet.some(
          (u) => u.archetype === 'interceptor',
        ),
    ).toBe(true);
  });

  it('re-simulates Vanguard borrow + repay + past intervention deterministically across identical seeds', () => {
    const runVanguard = () => {
      const g = createStrategicGame({
        seed: 5050,
        playerFaction: 'vanguard',
        config: {
          ...DEFAULT_STRATEGIC_CONFIG,
          startingAlloy: 150,
          startingChronoCharge: 30,
        },
      });
      const borrow = g.borrowFromFuture('hegemony_home', 'raider');
      if (!borrow.ok) throw new Error('Borrow failed');
      g.produceUnit('hegemony_home', 'raider');
      g.advanceTurn(); // -> Turn 2
      const builtRaider = g
        .getPresentState()
        .nodes['hegemony_home']!.fleet.find(
          (u) => u.archetype === 'raider' && !u.isBorrowed && u.createdTurn === 2,
        )!;
      g.repayTemporalDebt(borrow.debt.id, builtRaider.id);
      g.advanceTurn(); // -> Turn 3
      const jumpUnit = g.getPresentState().nodes['hegemony_home']!.fleet[0]!;
      g.intervene({
        targetTurn: 2,
        targetNodeId: 'minor_bastion',
        unitIds: [jumpUnit.id],
      });
      return {
        present: g.getPresentState(),
        history: g.getAllTurnRecords(),
      };
    };

    expect(runVanguard()).toEqual(runVanguard());
  });
});
