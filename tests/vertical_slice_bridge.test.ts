import { describe, expect, it } from 'vitest';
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
  it('identifies eligible minor/neutral/battle nodes on mutable past turns and returns empty on crystallized turns', () => {
    const game = createStrategicGame({ seed: 101 });
    // Advance to Turn 2, launch a doomed lone frigate attack on neutral_alpha, then advance to Turn 10.
    game.advanceTurn(); // -> Turn 2
    const loneFrigate = game.getPresentState().nodes['hegemony_home']!.fleet[0]!;
    expect(
      game.dispatchFleet('hegemony_home', 'neutral_alpha', [loneFrigate.id]).ok,
    ).toBe(true);

    while (game.getCurrentTurn() < 10) {
      game.advanceTurn();
    }

    // Turn 1 is crystallized (10 - 1 = 9 > 8) -> no eligible targets.
    expect(game.isTurnCrystallized(1)).toBe(true);
    expect(game.getEligibleInterventionTargets(1)).toEqual([]);

    // Turn 10 (Present) is not a past turn -> no eligible targets.
    expect(game.getEligibleInterventionTargets(10)).toEqual([]);

    // Turn 2 is mutable (10 - 2 = 8 <= 8) -> 5 non-player nodes eligible, with neutral_alpha flagged as a battle site.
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
    const game = createStrategicGame({ seed: 2026 });

    // Advance to Turn 6 so minor_bastion turtles from Tier 1 to Tier 3.
    while (game.getCurrentTurn() < 6) {
      game.advanceTurn();
    }

    const turn6Before = game.getPresentState();
    expect(turn6Before.turn).toBe(6);
    expect(turn6Before.nodes['minor_bastion']!.owner).toBe('minor');
    expect(turn6Before.nodes['minor_bastion']!.defenseTier).toBe(3);

    // Produce a modern Heavy Cruiser in Present (Turn 6).
    const prod = game.produceUnit('hegemony_home', 'cruiser');
    expect(prod.ok).toBe(true);
    if (!prod.ok) return;

    const beforeInterventionPresent = game.getPresentState();
    const chronoBefore = beforeInterventionPresent.chronoCharge;
    const alloyBefore = beforeInterventionPresent.alloy;

    // Prepare intervention against Turn 2 minor_bastion (Tier 1: 1 turret + 1 militia).
    const prep = game.prepareIntervention({
      targetTurn: 2,
      targetNodeId: 'minor_bastion',
      unitIds: [prod.unit.id],
    });
    expect(prep.ok).toBe(true);
    if (!prep.ok) return;

    expect(prep.defenderTier).toBe(1);
    expect(prep.turnsBack).toBe(4);
    expect(prep.chronoCost).toBe(2 * 4 * 2); // mass 2 * 4 turns * 2 = 16
    expect(prep.injectedUnits).toHaveLength(1);
    expect(prep.originalAttackers).toHaveLength(0);

    // Translate to TacticalBattleRecord and fight the live tactical RTS skirmish.
    const battleRecord = buildTacticalBattleRecord(prep);
    expect(
      battleRecord.originalDeployment.enemy.filter(
        (u) => u.archetype === 'defense_turret',
      ),
    ).toHaveLength(1);
    expect(battleRecord.injectedUnits).toHaveLength(1);
    expect(battleRecord.injectedUnits![0]!.id).toBe(prep.injectedUnits[0]!.id);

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

    // Feed exact tactical outcome back into strategic engine & propagate to Turn 6 present.
    const override = buildTacticalOutcomeOverride(prep, tacticalState.outcome!);
    const result = game.intervene({
      targetTurn: 2,
      targetNodeId: 'minor_bastion',
      unitIds: [prod.unit.id],
      tacticalOutcome: override,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const ripple = computeTimelineRipple(
      beforeInterventionPresent,
      result.presentState,
      2,
      'minor_bastion',
    );
    expect(ripple.flippedNodeIds).toEqual(['minor_bastion']);
    expect(ripple.chronoDelta).toBe(-16);
    // Captured at end of Turn 2 -> grants 15 Alloy/turn for Turns 2, 3, 4, 5 (4 turns * 15 = +60 Alloy).
    expect(ripple.alloyDelta).toBe(60);

    const presentAfter = game.getPresentState();
    expect(presentAfter.chronoCharge).toBe(chronoBefore - 16);
    expect(presentAfter.alloy).toBe(alloyBefore + 60);
    expect(presentAfter.nodes['minor_bastion']!.owner).toBe('player');
    expect(presentAfter.nodes['minor_bastion']!.defenseTier).toBe(1);
    expect(presentAfter.nodes['minor_bastion']!.fleet.map((u) => u.id)).toEqual([
      prep.injectedUnits[0]!.id,
    ]);
    // Sent cruiser no longer at hegemony_home in present.
    expect(
      presentAfter.nodes['hegemony_home']!.fleet.map((u) => u.id),
    ).not.toContain(prod.unit.id);
    // Untouched minor_citadel still turtled to Tier 3.
    expect(presentAfter.nodes['minor_citadel']!.owner).toBe('minor');
    expect(presentAfter.nodes['minor_citadel']!.defenseTier).toBe(3);
  });

  it('combines locked original Turn 2 attacker with injected Turn 6 cruiser in tactical combat and saves both', () => {
    const game = createStrategicGame({ seed: 3030 });
    game.advanceTurn(); // -> Turn 2

    const origFrigate = game.getPresentState().nodes['hegemony_home']!.fleet[0]!;
    expect(
      game.dispatchFleet('hegemony_home', 'neutral_alpha', [origFrigate.id]).ok,
    ).toBe(true);

    while (game.getCurrentTurn() < 6) {
      game.advanceTurn();
    }
    expect(game.getPresentState().nodes['neutral_alpha']!.owner).toBe('neutral');

    const cruiserProd = game.produceUnit('hegemony_home', 'cruiser');
    expect(cruiserProd.ok).toBe(true);
    if (!cruiserProd.ok) return;

    const prep = game.prepareIntervention({
      targetTurn: 2,
      targetNodeId: 'neutral_alpha',
      unitIds: [cruiserProd.unit.id],
    });
    expect(prep.ok).toBe(true);
    if (!prep.ok) return;

    expect(prep.hasHistoricalBattle).toBe(true);
    expect(prep.originalAttackers.map((u) => u.id)).toEqual([origFrigate.id]);
    expect(prep.injectedUnits).toHaveLength(1);

    const record = buildTacticalBattleRecord(prep);
    expect(record.originalDeployment.player.map((u) => u.id)).toEqual([
      origFrigate.id,
    ]);

    const tacticalState = initTacticalBattle(record);
    // Pull the fragile original Frigate off-axis behind the incoming Heavy Cruiser so the Cruiser tanks.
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
      unitIds: [cruiserProd.unit.id],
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
    const game = createStrategicGame({ seed: 4040 });
    while (game.getCurrentTurn() < 6) {
      game.advanceTurn();
    }

    // Send a single lone starting frigate against Turn 2 minor_bastion (1 turret + 1 corvette) -> loses tactically.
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
      const game = createStrategicGame({ seed: 98765 });
      while (game.getCurrentTurn() < 6) {
        game.advanceTurn();
      }
      const cruiser = game.produceUnit('hegemony_home', 'cruiser');
      if (!cruiser.ok) throw new Error('Expected cruiser production to succeed');

      const prep = game.prepareIntervention({
        targetTurn: 2,
        targetNodeId: 'minor_citadel',
        unitIds: [cruiser.unit.id],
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
        unitIds: [cruiser.unit.id],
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
