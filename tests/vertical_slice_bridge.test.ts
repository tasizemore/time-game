import { describe, expect, it } from 'vitest';
import { SANDBOX_SIX_NODE_CONFIG } from '../data/strategicConfig';
import {
  buildTacticalBattleRecord,
  buildTacticalOutcomeOverride,
  computeTimelineRipple,
  createStrategicGame,
} from '../src/sim/strategic/index';
import {
  initTacticalBattle,
  issuePlayerOrder,
  runTacticalTicks,
} from '../src/sim/tactical/index';

describe('Strategic <-> Tactical Vertical Slice Bridge', () => {
  it('identifies eligible minor/neutral/battle nodes on mutable past turns and excludes anchored homeworlds & crystallized turns', () => {
    const game = createStrategicGame({
      seed: 101,
      config: SANDBOX_SIX_NODE_CONFIG,
    });
    game.advanceTurn(); // -> Turn 2
    const loneFrigate = game.getPresentState().nodes['hegemony_home']!.fleet[0]!;
    expect(
      game.dispatchFleet('hegemony_home', 'neutral_alpha', [loneFrigate.id]).ok,
    ).toBe(true);

    while (game.getCurrentTurn() < 10) {
      game.advanceTurn();
    }

    expect(game.isTurnCrystallized(1)).toBe(true);
    expect(game.getEligibleInterventionTargets(1)).toEqual([]);
    expect(game.getEligibleInterventionTargets(10)).toEqual([]);

    const turn2Targets = game.getEligibleInterventionTargets(2);
    expect(turn2Targets).toHaveLength(5);
    const alpha = turn2Targets.find((t) => t.nodeId === 'neutral_alpha');
    const bastion = turn2Targets.find((t) => t.nodeId === 'minor_bastion');
    expect(alpha?.hasHistoricalBattle).toBe(true);
    expect(bastion?.owner).toBe('minor');
    expect(bastion?.defenseTier).toBe(1);
    expect(bastion?.hasHistoricalBattle).toBe(false);
  });

  it('plays Turn 6 -> scrub Turn 2 -> live tactical win -> exact survivors propagate & flip present ownership', () => {
    const game = createStrategicGame({
      seed: 2026,
      config: SANDBOX_SIX_NODE_CONFIG,
    });

    // Queue a 2-turn Heavy Cruiser on Turn 4 so it completes by Turn 6.
    while (game.getCurrentTurn() < 4) {
      game.advanceTurn();
    }
    const prod = game.produceUnit('hegemony_home', 'cruiser');
    expect(prod.ok).toBe(true);
    while (game.getCurrentTurn() < 6) {
      game.advanceTurn();
    }

    const turn6Before = game.getPresentState();
    expect(turn6Before.turn).toBe(6);
    expect(turn6Before.nodes['minor_bastion']!.owner).toBe('minor');
    expect(turn6Before.nodes['minor_bastion']!.defenseTier).toBe(3);

    const cruiser = turn6Before.nodes['hegemony_home']!.fleet.find(
      (u) => u.archetype === 'cruiser',
    )!;
    expect(cruiser).toBeDefined();

    const chronoBefore = turn6Before.chronoCharge;
    const alloyBefore = turn6Before.alloy;

    const prep = game.prepareIntervention({
      targetTurn: 2,
      targetNodeId: 'minor_bastion',
      unitIds: [cruiser.id],
    });
    expect(prep.ok).toBe(true);
    if (!prep.ok) return;

    expect(prep.defenderTier).toBe(1);
    expect(prep.turnsBack).toBe(4);
    expect(prep.chronoCost).toBe(2 * 4 * 2); // mass 2 * 4 turns * 2 = 16
    expect(prep.injectedUnits).toHaveLength(1);
    expect(prep.originalAttackers).toHaveLength(0);

    const battleRecord = buildTacticalBattleRecord(prep);
    expect(
      battleRecord.originalDeployment.enemy.filter(
        (u) => u.archetype === 'defense_turret',
      ),
    ).toHaveLength(1);
    expect(battleRecord.injectedUnits).toHaveLength(1);

    const tacticalState = initTacticalBattle(battleRecord);
    const playerIds = tacticalState.units
      .filter((u) => u.team === 'player')
      .map((u) => u.id);

    issuePlayerOrder(tacticalState, {
      type: 'attack_move',
      unitIds: playerIds,
      target: { x: 760, y: 270 },
    });
    runTacticalTicks(tacticalState, 3600);

    expect(tacticalState.status).toBe('finished');
    expect(tacticalState.outcome).not.toBeNull();
    expect(tacticalState.outcome!.winner).toBe('player');
    expect(tacticalState.outcome!.survivingPlayerUnitIds).toEqual([
      prep.injectedUnits[0]!.id,
    ]);

    const override = buildTacticalOutcomeOverride(prep, tacticalState.outcome!);
    const result = game.intervene({
      targetTurn: 2,
      targetNodeId: 'minor_bastion',
      unitIds: [cruiser.id],
      tacticalOutcome: override,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const ripple = computeTimelineRipple(
      turn6Before,
      result.presentState,
      2,
      'minor_bastion',
    );
    expect(ripple.flippedNodeIds).toEqual(['minor_bastion']);
    expect(ripple.chronoDelta).toBe(-16);
    expect(ripple.alloyDelta).toBe(60);

    const presentAfter = game.getPresentState();
    expect(presentAfter.chronoCharge).toBe(chronoBefore - 16);
    expect(presentAfter.alloy).toBe(alloyBefore + 60);
    expect(presentAfter.nodes['minor_bastion']!.owner).toBe('player');
    expect(presentAfter.nodes['minor_bastion']!.defenseTier).toBe(1);
    expect(presentAfter.nodes['minor_bastion']!.fleet.map((u) => u.id)).toEqual([
      prep.injectedUnits[0]!.id,
    ]);
    expect(
      presentAfter.nodes['hegemony_home']!.fleet.map((u) => u.id),
    ).not.toContain(cruiser.id);
    expect(presentAfter.nodes['minor_citadel']!.owner).toBe('minor');
    expect(presentAfter.nodes['minor_citadel']!.defenseTier).toBe(3);
  });

  it('combines locked original Turn 2 attacker with injected Turn 6 cruiser in tactical combat and saves both', () => {
    const game = createStrategicGame({
      seed: 3030,
      config: SANDBOX_SIX_NODE_CONFIG,
    });
    game.advanceTurn(); // -> Turn 2

    const origFrigate = game.getPresentState().nodes['hegemony_home']!.fleet[0]!;
    expect(
      game.dispatchFleet('hegemony_home', 'neutral_alpha', [origFrigate.id]).ok,
    ).toBe(true);

    while (game.getCurrentTurn() < 4) {
      game.advanceTurn();
    }
    expect(game.produceUnit('hegemony_home', 'cruiser').ok).toBe(true);

    while (game.getCurrentTurn() < 6) {
      game.advanceTurn();
    }
    expect(game.getPresentState().nodes['neutral_alpha']!.owner).toBe('neutral');

    const cruiser = game
      .getPresentState()
      .nodes['hegemony_home']!.fleet.find((u) => u.archetype === 'cruiser')!;
    expect(cruiser).toBeDefined();

    const prep = game.prepareIntervention({
      targetTurn: 2,
      targetNodeId: 'neutral_alpha',
      unitIds: [cruiser.id],
    });
    expect(prep.ok).toBe(true);
    if (!prep.ok) return;

    expect(prep.hasHistoricalBattle).toBe(true);
    expect(prep.originalAttackers.map((u) => u.id)).toEqual([origFrigate.id]);
    expect(prep.injectedUnits).toHaveLength(1);

    const record = buildTacticalBattleRecord(prep);
    const tacticalState = initTacticalBattle(record);
    issuePlayerOrder(tacticalState, {
      type: 'move',
      unitIds: [origFrigate.id],
      target: { x: 80, y: 120 },
    });
    issuePlayerOrder(tacticalState, {
      type: 'attack_move',
      unitIds: [prep.injectedUnits[0]!.id],
      target: { x: 760, y: 270 },
    });
    runTacticalTicks(tacticalState, 3600);

    expect(tacticalState.status).toBe('finished');
    expect(tacticalState.outcome!.winner).toBe('player');
    expect(tacticalState.outcome!.survivingPlayerUnitIds).toContain(
      origFrigate.id,
    );
    expect(tacticalState.outcome!.survivingPlayerUnitIds).toContain(
      prep.injectedUnits[0]!.id,
    );

    const res = game.intervene({
      targetTurn: 2,
      targetNodeId: 'neutral_alpha',
      unitIds: [cruiser.id],
      tacticalOutcome: buildTacticalOutcomeOverride(
        prep,
        tacticalState.outcome!,
      ),
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    const alphaPresent = game.getPresentState().nodes['neutral_alpha']!;
    expect(alphaPresent.owner).toBe('player');
    expect(alphaPresent.fleet.map((u) => u.id)).toContain(origFrigate.id);
    expect(alphaPresent.fleet.map((u) => u.id)).toContain(
      prep.injectedUnits[0]!.id,
    );
  });

  it('propagates a tactical defeat cleanly (deducts chrono, consumes sent unit, keeps enemy owner)', () => {
    const game = createStrategicGame({
      seed: 4040,
      config: SANDBOX_SIX_NODE_CONFIG,
    });
    while (game.getCurrentTurn() < 6) {
      game.advanceTurn();
    }

    const loneFrigate = game.getPresentState().nodes['hegemony_home']!.fleet[0]!;
    const chronoBefore = game.getPresentState().chronoCharge;

    const prep = game.prepareIntervention({
      targetTurn: 2,
      targetNodeId: 'minor_bastion',
      unitIds: [loneFrigate.id],
    });
    expect(prep.ok).toBe(true);
    if (!prep.ok) return;

    const tacticalState = initTacticalBattle(buildTacticalBattleRecord(prep));
    issuePlayerOrder(tacticalState, {
      type: 'attack_move',
      unitIds: [prep.injectedUnits[0]!.id],
      target: { x: 760, y: 270 },
    });
    runTacticalTicks(tacticalState, 3600);

    expect(tacticalState.status).toBe('finished');
    expect(tacticalState.outcome!.winner).toBe('enemy');

    const res = game.intervene({
      targetTurn: 2,
      targetNodeId: 'minor_bastion',
      unitIds: [loneFrigate.id],
      tacticalOutcome: buildTacticalOutcomeOverride(
        prep,
        tacticalState.outcome!,
      ),
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    const after = game.getPresentState();
    expect(after.chronoCharge).toBe(chronoBefore - prep.chronoCost);
    expect(after.nodes['hegemony_home']!.fleet.map((u) => u.id)).not.toContain(
      loneFrigate.id,
    );
    expect(after.nodes['minor_bastion']!.owner).toBe('minor');
    expect(after.nodes['minor_bastion']!.defenseTier).toBe(3);
  });

  it('is strictly deterministic across two full strategic+tactical bridge runs', () => {
    const runFullFlow = () => {
      const game = createStrategicGame({
        seed: 98765,
        config: SANDBOX_SIX_NODE_CONFIG,
      });
      while (game.getCurrentTurn() < 4) {
        game.advanceTurn();
      }
      if (!game.produceUnit('hegemony_home', 'cruiser').ok) {
        throw new Error('Expected cruiser production to succeed');
      }
      while (game.getCurrentTurn() < 6) {
        game.advanceTurn();
      }
      const cruiser = game
        .getPresentState()
        .nodes['hegemony_home']!.fleet.find((u) => u.archetype === 'cruiser')!;

      const prep = game.prepareIntervention({
        targetTurn: 2,
        targetNodeId: 'minor_citadel',
        unitIds: [cruiser.id],
      });
      if (!prep.ok) throw new Error('Expected prepareIntervention to succeed');

      const tacticalState = initTacticalBattle(buildTacticalBattleRecord(prep));
      issuePlayerOrder(tacticalState, {
        type: 'attack_move',
        unitIds: [prep.injectedUnits[0]!.id],
        target: { x: 760, y: 270 },
      });
      runTacticalTicks(tacticalState, 3600);

      game.intervene({
        targetTurn: 2,
        targetNodeId: 'minor_citadel',
        unitIds: [cruiser.id],
        tacticalOutcome: buildTacticalOutcomeOverride(
          prep,
          tacticalState.outcome!,
        ),
      });

      return {
        present: game.getPresentState(),
        history: game.getAllTurnRecords(),
      };
    };

    expect(runFullFlow()).toEqual(runFullFlow());
  });
});
