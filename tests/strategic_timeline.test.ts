import { describe, expect, it } from 'vitest';
import { DEFAULT_STRATEGIC_CONFIG } from '../data/strategicConfig';
import {
  createStrategicGame,
  resolveBattleStub,
} from '../src/sim/strategic/index';

describe('Headless Strategic Timeline Engine', () => {
  it('initializes a connected 6-node graph with 1 player, 3 neutral, and 2 minor nodes', () => {
    const game = createStrategicGame({ seed: 12345 });
    const state = game.getPresentState();

    expect(state.turn).toBe(1);
    expect(state.nodeOrder).toHaveLength(6);

    const nodes = state.nodeOrder.map((id) => state.nodes[id]!);
    const playerNodes = nodes.filter((n) => n.owner === 'player');
    const neutralNodes = nodes.filter((n) => n.owner === 'neutral');
    const minorNodes = nodes.filter((n) => n.owner === 'minor');

    expect(playerNodes).toHaveLength(1);
    expect(playerNodes[0]?.id).toBe('hegemony_home');
    expect(neutralNodes).toHaveLength(3);
    expect(minorNodes).toHaveLength(2);
  });

  it('(a) upgrades an uncontested Minor Faction node every 2 turns to reach Tier 4 by turn 8', () => {
    const game = createStrategicGame({ seed: 42 });

    const observedTiersByTurn: Record<number, number> = {
      1: game.getPresentState().nodes['minor_bastion']!.defenseTier,
    };

    while (game.getCurrentTurn() < 9) {
      const nextState = game.advanceTurn();
      observedTiersByTurn[nextState.turn] =
        nextState.nodes['minor_bastion']!.defenseTier;
    }

    // Turns 1-2: Tier 1; Turns 3-4: Tier 2; Turns 5-6: Tier 3; Turns 7-8+: Tier 4 (capped).
    expect(observedTiersByTurn[1]).toBe(1);
    expect(observedTiersByTurn[2]).toBe(1);
    expect(observedTiersByTurn[3]).toBe(2);
    expect(observedTiersByTurn[4]).toBe(2);
    expect(observedTiersByTurn[5]).toBe(3);
    expect(observedTiersByTurn[6]).toBe(3);
    expect(observedTiersByTurn[7]).toBe(4);
    expect(observedTiersByTurn[8]).toBe(4);
    expect(observedTiersByTurn[9]).toBe(4);
  });

  it('(b) sends a modern strike force back to turn 2 to defeat the Tier 1 outpost and flip present ownership', () => {
    const game = createStrategicGame({ seed: 99 });

    // Advance from Turn 1 to Turn 8 without intervening.
    while (game.getCurrentTurn() < 8) {
      game.advanceTurn();
    }

    const preJumpTurn8 = game.getPresentState();
    expect(preJumpTurn8.turn).toBe(8);
    expect(preJumpTurn8.nodes['minor_bastion']!.owner).toBe('minor');
    expect(preJumpTurn8.nodes['minor_bastion']!.defenseTier).toBe(4);

    // Produce a modern Dreadnought in the present (Turn 8).
    const prodResult = game.produceUnit('hegemony_home', 'dreadnought');
    expect(prodResult.ok).toBe(true);
    if (!prodResult.ok) {
      return;
    }
    const dreadnought = prodResult.unit;

    // Verify this single Dreadnought (power 60) would lose against Turn 8's Tier 4 fortress (110 + 8 = 118).
    const minorTurn8Node = game.getPresentState().nodes['minor_bastion']!;
    const hypotheticalPresentBattle = resolveBattleStub({
      turn: 8,
      nodeId: 'minor_bastion',
      attackerOwner: 'player',
      attackerUnits: [dreadnought],
      injectedUnits: [],
      defenderOwner: 'minor',
      defenderTier: minorTurn8Node.defenseTier,
      defenderStaticPower:
        DEFAULT_STRATEGIC_CONFIG.defenseTierPower[minorTurn8Node.defenseTier],
      defenderUnits: minorTurn8Node.fleet,
    });
    expect(hypotheticalPresentBattle.winner).toBe('minor');

    const alloyBeforeJump = game.getPresentState().alloy;
    const chronoBeforeJump = game.getPresentState().chronoCharge;
    const turn3AlloyBeforeJump = game.getTurnRecord(3)!.startSnapshot.alloy;

    // Project the Dreadnought back to Turn 2 (6 turns back, mass 5 => cost = 5 * 6 * 2 = 60).
    const jumpResult = game.intervene({
      targetTurn: 2,
      targetNodeId: 'minor_bastion',
      unitIds: [dreadnought.id],
    });

    expect(jumpResult.ok).toBe(true);
    if (!jumpResult.ok) {
      return;
    }

    const expectedCost =
      dreadnought.mass *
      (8 - 2) *
      DEFAULT_STRATEGIC_CONFIG.chronoCostPerMassPerTurn;
    expect(jumpResult.intervention.chronoCost).toBe(expectedCost);

    // Turn 2 battle resolved against the Tier 1 outpost and won.
    expect(jumpResult.targetTurnBattles).toHaveLength(1);
    const turn2Battle = jumpResult.targetTurnBattles[0]!;
    expect(turn2Battle.defenderTierBefore).toBe(1);
    expect(turn2Battle.winner).toBe('player');
    expect(turn2Battle.ownershipFlipped).toBe(true);

    // Start-of-turn snapshot causality:
    // Turn 2 startSnapshot remains pre-battle ('minor', Tier 1), while Turn 2's victory
    // prevents Turn 2's end-of-turn Minor upgrade and already grants Turn 2's Alloy income into Turn 3.
    const turn2Record = game.getTurnRecord(2)!;
    expect(turn2Record.startSnapshot.nodes['minor_bastion']!.owner).toBe('minor');
    expect(turn2Record.startSnapshot.nodes['minor_bastion']!.defenseTier).toBe(1);

    const turn3Record = game.getTurnRecord(3)!;
    expect(turn3Record.startSnapshot.nodes['minor_bastion']!.owner).toBe('player');
    expect(turn3Record.startSnapshot.nodes['minor_bastion']!.defenseTier).toBe(1);
    expect(turn3Record.startSnapshot.alloy).toBe(
      turn3AlloyBeforeJump + DEFAULT_STRATEGIC_CONFIG.nodes.find((n) => n.id === 'minor_bastion')!.alloyIncome,
    );

    // Present (Turn 8) verification:
    const postJumpPresent = game.getPresentState();
    // 1. Chrono-Charge deducted cleanly.
    expect(postJumpPresent.chronoCharge).toBe(chronoBeforeJump - expectedCost);
    // 2. Sent unit removed from hegemony_home in the present.
    const homeUnitIds = postJumpPresent.nodes['hegemony_home']!.fleet.map(
      (u) => u.id,
    );
    expect(homeUnitIds).not.toContain(dreadnought.id);
    // 3. Target node is player-owned in the present (never turtled to Tier 4) and holds surviving strike force.
    const capturedNode = postJumpPresent.nodes['minor_bastion']!;
    expect(capturedNode.owner).toBe('player');
    expect(capturedNode.defenseTier).toBe(1);
    expect(capturedNode.fleet).toHaveLength(1);
    expect(capturedNode.fleet[0]?.projectedFromTurn).toBe(8);
    // 4. Recalculated Alloy income across Turns 2..7 (6 completed turns * 15 Alloy = +90 Alloy).
    expect(postJumpPresent.alloy).toBe(alloyBeforeJump + 6 * capturedNode.alloyIncome);
    // 5. The other untouched Minor Faction node still reached Tier 4 by Turn 8.
    expect(postJumpPresent.nodes['minor_citadel']!.owner).toBe('minor');
    expect(postJumpPresent.nodes['minor_citadel']!.defenseTier).toBe(4);
  });

  it('(c) rejects jumping past the 8-turn event horizon cleanly without mutating state', () => {
    const game = createStrategicGame({ seed: 777 });

    // Advance to Turn 9: Turn 1 is exactly 8 turns back (9 - 1 = 8) and still mutable.
    while (game.getCurrentTurn() < 9) {
      game.advanceTurn();
    }
    expect(game.isTurnMutable(1)).toBe(true);
    expect(game.isTurnCrystallized(1)).toBe(false);

    // Advance to Turn 10: Turn 1 is now 9 turns back (10 - 1 = 9 > 8) and crystallized.
    game.advanceTurn();
    expect(game.getCurrentTurn()).toBe(10);
    expect(game.isTurnCrystallized(1)).toBe(true);
    expect(game.isTurnMutable(1)).toBe(false);

    // Last 8 past turns (Turns 2..9) remain mutable.
    for (let t = 2; t <= 9; t += 1) {
      expect(game.isTurnMutable(t)).toBe(true);
      expect(game.isTurnCrystallized(t)).toBe(false);
    }

    const beforePresent = game.getPresentState();
    const beforeRecords = game.getAllTurnRecords();
    const homeFrigateId = beforePresent.nodes['hegemony_home']!.fleet[0]!.id;

    const failedJump = game.intervene({
      targetTurn: 1,
      targetNodeId: 'minor_bastion',
      unitIds: [homeFrigateId],
    });

    expect(failedJump.ok).toBe(false);
    if (!failedJump.ok) {
      expect(failedJump.error).toBe('PAST_EVENT_HORIZON');
    }

    // State and historical snapshots remain completely untouched.
    expect(game.getPresentState()).toEqual(beforePresent);
    expect(game.getAllTurnRecords()).toEqual(beforeRecords);
  });

  it('re-simulates identically across two engines with the same deterministic seed', () => {
    const runScenario = () => {
      const engine = createStrategicGame({ seed: 20261211 });
      engine.advanceTurn(); // -> Turn 2
      engine.produceUnit('hegemony_home', 'frigate');
      engine.advanceTurn(); // -> Turn 3
      const homeFleet = engine.getPresentState().nodes['hegemony_home']!.fleet;
      engine.dispatchFleet(
        'hegemony_home',
        'neutral_alpha',
        homeFleet.map((u) => u.id),
      );
      while (engine.getCurrentTurn() < 8) {
        engine.advanceTurn();
      }
      const cruiser = engine.produceUnit('hegemony_home', 'cruiser');
      const cruiser2 = engine.produceUnit('hegemony_home', 'cruiser');
      if (cruiser.ok && cruiser2.ok) {
        engine.intervene({
          targetTurn: 2,
          targetNodeId: 'minor_citadel',
          unitIds: [cruiser.unit.id, cruiser2.unit.id],
        });
      }
      return {
        present: engine.getPresentState(),
        history: engine.getAllTurnRecords(),
      };
    };

    const runA = runScenario();
    const runB = runScenario();
    expect(runA.present).toEqual(runB.present);
    expect(runA.history).toEqual(runB.history);
  });

  it('combines locked original Turn T attackers with projected reinforcements to overturn a past defeat', () => {
    const game = createStrategicGame({ seed: 31415 });
    game.advanceTurn(); // -> Turn 2

    // On Turn 2, send a lone Frigate (power 12) against neutral_alpha (Tier 1 = 15 + Militia 8 = 23) -> doomed defeat.
    const loneFrigate = game.getPresentState().nodes['hegemony_home']!.fleet[0]!;
    const dispatchRes = game.dispatchFleet('hegemony_home', 'neutral_alpha', [
      loneFrigate.id,
    ]);
    expect(dispatchRes.ok).toBe(true);

    game.advanceTurn(); // Resolves Turn 2 defeat -> Turn 3
    expect(game.getTurnRecord(2)!.battles[0]?.winner).toBe('neutral');
    expect(game.getPresentState().nodes['neutral_alpha']!.owner).toBe('neutral');

    while (game.getCurrentTurn() < 6) {
      game.advanceTurn();
    }

    // Build a Cruiser on Turn 6 (power 28) and project it back into Turn 2's battle at neutral_alpha.
    const cruiserRes = game.produceUnit('hegemony_home', 'cruiser');
    expect(cruiserRes.ok).toBe(true);
    if (!cruiserRes.ok) {
      return;
    }

    const rewriteRes = game.intervene({
      targetTurn: 2,
      targetNodeId: 'neutral_alpha',
      unitIds: [cruiserRes.unit.id],
    });
    expect(rewriteRes.ok).toBe(true);
    if (!rewriteRes.ok) {
      return;
    }

    // Combined power (12 + 28 = 40 > 23) flips Turn 2's defeat into a victory, saving the original Frigate too!
    const rewrittenBattle = rewriteRes.targetTurnBattles[0]!;
    expect(rewrittenBattle.attackerPower).toBe(40);
    expect(rewrittenBattle.winner).toBe('player');
    expect(
      rewrittenBattle.survivingAttackers.map((u) => u.id),
    ).toContain(loneFrigate.id);
    expect(game.getPresentState().nodes['neutral_alpha']!.owner).toBe('player');
  });

  it('rejects interventions cleanly when Chrono-Charge is insufficient', () => {
    const lowChronoGame = createStrategicGame({
      seed: 555,
      config: {
        ...DEFAULT_STRATEGIC_CONFIG,
        startingChronoCharge: 0,
        nodes: DEFAULT_STRATEGIC_CONFIG.nodes.map((n) =>
          n.id === 'hegemony_home' ? { ...n, chronoIncome: 1 } : n,
        ),
      },
    });
    lowChronoGame.advanceTurn(); // -> Turn 2 (chronoCharge = 1)
    const before = lowChronoGame.getPresentState();
    const frigateId = before.nodes['hegemony_home']!.fleet[0]!.id; // mass 1, 1 turn back => cost 2 > 1

    const res = lowChronoGame.intervene({
      targetTurn: 1,
      targetNodeId: 'minor_bastion',
      unitIds: [frigateId],
    });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error).toBe('INSUFFICIENT_CHRONO_CHARGE');
    }
    expect(lowChronoGame.getPresentState()).toEqual(before);
  });
});
