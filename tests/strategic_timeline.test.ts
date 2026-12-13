import { describe, expect, it } from 'vitest';
import {
  DEFAULT_STRATEGIC_CONFIG,
  SANDBOX_SIX_NODE_CONFIG,
} from '../data/strategicConfig';
import {
  createStrategicGame,
  resolveBattleStub,
} from '../src/sim/strategic/index';

describe('Headless Strategic Timeline Engine', () => {
  it('initializes the 6-node sandbox graph and 9-node default campaign graph cleanly', () => {
    const sandbox = createStrategicGame({
      seed: 12345,
      config: SANDBOX_SIX_NODE_CONFIG,
    });
    const sState = sandbox.getPresentState();
    expect(sState.turn).toBe(1);
    expect(sState.nodeOrder).toHaveLength(6);
    expect(
      sState.nodeOrder.filter((id) => sState.nodes[id]!.owner === 'player'),
    ).toHaveLength(1);
    expect(
      sState.nodeOrder.filter((id) => sState.nodes[id]!.owner === 'neutral'),
    ).toHaveLength(3);
    expect(
      sState.nodeOrder.filter((id) => sState.nodes[id]!.owner === 'minor'),
    ).toHaveLength(2);

    const campaign = createStrategicGame({ seed: 12345 });
    const cState = campaign.getPresentState();
    expect(cState.nodeOrder).toHaveLength(9);
    expect(
      cState.nodeOrder.filter((id) => cState.nodes[id]!.owner === 'rival'),
    ).toHaveLength(1);
    expect(cState.nodes['hegemony_home']!.isHomeworld).toBe(true);
    expect(cState.nodes['rival_home']!.isHomeworld).toBe(true);
  });

  it('(a) upgrades an uncontested Minor Faction node every 2 turns to reach Tier 4 by turn 8', () => {
    const game = createStrategicGame({
      seed: 42,
      config: SANDBOX_SIX_NODE_CONFIG,
    });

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

  it('(b) builds a Dreadnought (3T), projects it back to Turn 2, defeats Tier 1 outpost, and flips present ownership', () => {
    const game = createStrategicGame({
      seed: 99,
      config: SANDBOX_SIX_NODE_CONFIG,
    });

    // Advance to Turn 5, queue a 3-turn Dreadnought, then advance to Turn 8 when it finishes.
    while (game.getCurrentTurn() < 5) {
      game.advanceTurn();
    }
    const prodResult = game.produceUnit('hegemony_home', 'dreadnought');
    expect(prodResult.ok).toBe(true);
    if (!prodResult.ok) return;
    expect(prodResult.job?.turnsRemaining).toBe(3);

    while (game.getCurrentTurn() < 8) {
      game.advanceTurn();
    }

    const preJumpTurn8 = game.getPresentState();
    expect(preJumpTurn8.turn).toBe(8);
    expect(preJumpTurn8.nodes['minor_bastion']!.owner).toBe('minor');
    expect(preJumpTurn8.nodes['minor_bastion']!.defenseTier).toBe(4);

    const dreadnought = preJumpTurn8.nodes['hegemony_home']!.fleet.find(
      (u) => u.archetype === 'dreadnought',
    )!;
    expect(dreadnought).toBeDefined();

    // Verify this single Dreadnought (power 60) would lose against Turn 8's Tier 4 fortress (110 + 8 = 118).
    const minorTurn8Node = preJumpTurn8.nodes['minor_bastion']!;
    const hypotheticalPresentBattle = resolveBattleStub({
      turn: 8,
      nodeId: 'minor_bastion',
      attackerOwner: 'player',
      attackerUnits: [dreadnought],
      injectedUnits: [],
      defenderOwner: 'minor',
      defenderTier: minorTurn8Node.defenseTier,
      defenderStaticPower:
        SANDBOX_SIX_NODE_CONFIG.defenseTierPower[minorTurn8Node.defenseTier],
      defenderUnits: minorTurn8Node.fleet,
    });
    expect(hypotheticalPresentBattle.winner).toBe('minor');

    const alloyBeforeJump = preJumpTurn8.alloy;
    const chronoBeforeJump = preJumpTurn8.chronoCharge;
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
      SANDBOX_SIX_NODE_CONFIG.chronoCostPerMassPerTurn;
    expect(jumpResult.intervention.chronoCost).toBe(expectedCost);

    // Turn 2 battle resolved against the Tier 1 outpost and won.
    expect(jumpResult.targetTurnBattles).toHaveLength(1);
    const turn2Battle = jumpResult.targetTurnBattles[0]!;
    expect(turn2Battle.defenderTierBefore).toBe(1);
    expect(turn2Battle.winner).toBe('player');
    expect(turn2Battle.ownershipFlipped).toBe(true);

    const turn2Record = game.getTurnRecord(2)!;
    expect(turn2Record.startSnapshot.nodes['minor_bastion']!.owner).toBe('minor');
    expect(turn2Record.startSnapshot.nodes['minor_bastion']!.defenseTier).toBe(1);

    const turn3Record = game.getTurnRecord(3)!;
    expect(turn3Record.startSnapshot.nodes['minor_bastion']!.owner).toBe('player');
    expect(turn3Record.startSnapshot.nodes['minor_bastion']!.defenseTier).toBe(1);
    expect(turn3Record.startSnapshot.alloy).toBe(
      turn3AlloyBeforeJump +
        SANDBOX_SIX_NODE_CONFIG.nodes.find((n) => n.id === 'minor_bastion')!
          .alloyIncome,
    );

    const postJumpPresent = game.getPresentState();
    expect(postJumpPresent.chronoCharge).toBe(chronoBeforeJump - expectedCost);
    expect(
      postJumpPresent.nodes['hegemony_home']!.fleet.map((u) => u.id),
    ).not.toContain(dreadnought.id);

    const capturedNode = postJumpPresent.nodes['minor_bastion']!;
    expect(capturedNode.owner).toBe('player');
    expect(capturedNode.defenseTier).toBe(1);
    expect(capturedNode.fleet).toHaveLength(1);
    expect(capturedNode.fleet[0]?.projectedFromTurn).toBe(8);
    expect(postJumpPresent.alloy).toBe(
      alloyBeforeJump + 6 * capturedNode.alloyIncome,
    );
    expect(postJumpPresent.nodes['minor_citadel']!.owner).toBe('minor');
    expect(postJumpPresent.nodes['minor_citadel']!.defenseTier).toBe(4);
  });

  it('(c) rejects jumping past the 8-turn event horizon cleanly without mutating state', () => {
    const game = createStrategicGame({
      seed: 777,
      config: SANDBOX_SIX_NODE_CONFIG,
    });

    while (game.getCurrentTurn() < 9) {
      game.advanceTurn();
    }
    expect(game.isTurnMutable(1)).toBe(true);
    expect(game.isTurnCrystallized(1)).toBe(false);

    game.advanceTurn();
    expect(game.getCurrentTurn()).toBe(10);
    expect(game.isTurnCrystallized(1)).toBe(true);
    expect(game.isTurnMutable(1)).toBe(false);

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

    expect(game.getPresentState()).toEqual(beforePresent);
    expect(game.getAllTurnRecords()).toEqual(beforeRecords);
  });

  it('re-simulates identically across two engines with the same deterministic seed', () => {
    const runScenario = () => {
      const engine = createStrategicGame({
        seed: 20261211,
        config: SANDBOX_SIX_NODE_CONFIG,
      });
      engine.produceUnit('hegemony_home', 'frigate');
      engine.advanceTurn(); // -> Turn 2 (frigate finishes)
      const homeFleet = engine.getPresentState().nodes['hegemony_home']!.fleet;
      engine.dispatchFleet(
        'hegemony_home',
        'neutral_alpha',
        homeFleet.map((u) => u.id),
      );
      engine.advanceTurn(); // -> Turn 3 (captures neutral_alpha)
      engine.produceUnit('hegemony_home', 'cruiser');
      while (engine.getCurrentTurn() < 6) {
        engine.advanceTurn();
      }
      const cruiser = engine
        .getPresentState()
        .nodes['hegemony_home']!.fleet.find((u) => u.archetype === 'cruiser');
      if (cruiser) {
        engine.intervene({
          targetTurn: 2,
          targetNodeId: 'minor_citadel',
          unitIds: [cruiser.id],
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
    const game = createStrategicGame({
      seed: 31415,
      config: SANDBOX_SIX_NODE_CONFIG,
    });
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

    // Queue a 2-turn Cruiser on Turn 4 -> finishes by Turn 6.
    game.advanceTurn(); // -> Turn 4
    const cruiserRes = game.produceUnit('hegemony_home', 'cruiser');
    expect(cruiserRes.ok).toBe(true);
    while (game.getCurrentTurn() < 6) {
      game.advanceTurn();
    }

    const cruiser = game
      .getPresentState()
      .nodes['hegemony_home']!.fleet.find((u) => u.archetype === 'cruiser')!;
    expect(cruiser).toBeDefined();

    const rewriteRes = game.intervene({
      targetTurn: 2,
      targetNodeId: 'neutral_alpha',
      unitIds: [cruiser.id],
    });
    expect(rewriteRes.ok).toBe(true);
    if (!rewriteRes.ok) {
      return;
    }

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
        baseChroniumIncome: 0,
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
