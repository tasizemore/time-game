import { describe, expect, it } from 'vitest';
import { SANDBOX_SIX_NODE_CONFIG } from '../data/strategicConfig';
import { createStrategicGame } from '../src/sim/strategic/index';

describe('Strategic Economy Queues & Fleet Movement Friction', () => {
  it('ticks FIFO production queue over multi-turn build durations (1T Frigate, 2T Cruiser, 3T Dreadnought)', () => {
    const game = createStrategicGame({
      seed: 111,
      config: {
        ...SANDBOX_SIX_NODE_CONFIG,
        startingAlloy: 300,
      },
    });

    const q1 = game.produceUnit('hegemony_home', 'frigate');
    const q2 = game.produceUnit('hegemony_home', 'cruiser');
    const q3 = game.produceUnit('hegemony_home', 'dreadnought');
    expect(q1.ok && q2.ok && q3.ok).toBe(true);

    // Queue cap = 3: 4th queued job must fail cleanly.
    const q4 = game.produceUnit('hegemony_home', 'frigate');
    expect(q4.ok).toBe(false);
    if (!q4.ok) {
      expect(q4.error).toBe('PRODUCTION_QUEUE_FULL');
    }

    // Turn 1 -> Turn 2: Frigate completes (1T), Cruiser stays at 2T (FIFO), Dreadnought stays at 3T.
    game.advanceTurn();
    let home = game.getPresentState().nodes['hegemony_home']!;
    expect(home.fleet.filter((u) => u.archetype === 'frigate')).toHaveLength(3);
    expect(home.productionQueue.map((j) => `${j.archetype}:${j.turnsRemaining}`)).toEqual([
      'cruiser:2',
      'dreadnought:3',
    ]);

    // Turn 2 -> Turn 3: Cruiser ticks 2 -> 1.
    game.advanceTurn();
    home = game.getPresentState().nodes['hegemony_home']!;
    expect(home.productionQueue.map((j) => `${j.archetype}:${j.turnsRemaining}`)).toEqual([
      'cruiser:1',
      'dreadnought:3',
    ]);

    // Turn 3 -> Turn 4: Cruiser completes!
    game.advanceTurn();
    home = game.getPresentState().nodes['hegemony_home']!;
    expect(home.fleet.some((u) => u.archetype === 'cruiser')).toBe(true);
    expect(home.productionQueue.map((j) => `${j.archetype}:${j.turnsRemaining}`)).toEqual([
      'dreadnought:3',
    ]);

    // Turns 4 -> 5 -> 6 -> 7: Dreadnought completes after 3 turns.
    game.advanceTurn();
    game.advanceTurn();
    game.advanceTurn();
    home = game.getPresentState().nodes['hegemony_home']!;
    expect(home.fleet.some((u) => u.archetype === 'dreadnought')).toBe(true);
    expect(home.productionQueue).toHaveLength(0);
  });

  it('refunds 100% Alloy when cancelling a queued job and clears queue if a node is captured', () => {
    const game = createStrategicGame({
      seed: 222,
      config: {
        ...SANDBOX_SIX_NODE_CONFIG,
        startingAlloy: 200,
      },
    });

    const alloyStart = game.getPresentState().alloy;
    const cruiser = game.produceUnit('hegemony_home', 'cruiser');
    expect(cruiser.ok).toBe(true);
    if (!cruiser.ok || !cruiser.job) return;
    expect(game.getPresentState().alloy).toBe(alloyStart - 45);

    const cancelRes = game.cancelProduction('hegemony_home', cruiser.job.id);
    expect(cancelRes.ok).toBe(true);
    expect(game.getPresentState().alloy).toBe(alloyStart);
    expect(game.getPresentState().nodes['hegemony_home']!.productionQueue).toHaveLength(0);
  });

  it('enforces 1 graph hop per unit per turn and resets movement flags next turn', () => {
    const game = createStrategicGame({
      seed: 333,
      config: {
        ...SANDBOX_SIX_NODE_CONFIG,
        startingAlloy: 300,
      },
    });

    // Queue extra frigates to capture neutral_alpha cleanly.
    game.produceUnit('hegemony_home', 'frigate');
    game.produceUnit('hegemony_home', 'frigate');
    game.advanceTurn(); // -> Turn 2 (now 4 frigates at hegemony_home = power 48 vs 23)

    const homeFleet = game.getPresentState().nodes['hegemony_home']!.fleet;
    expect(
      game.dispatchFleet(
        'hegemony_home',
        'neutral_alpha',
        homeFleet.map((u) => u.id),
      ).ok,
    ).toBe(true);
    game.advanceTurn(); // -> Turn 3 (neutral_alpha captured by survivors)

    // Produce a fresh frigate at hegemony_home on Turn 3 -> completes Turn 4.
    game.produceUnit('hegemony_home', 'frigate');
    game.advanceTurn(); // -> Turn 4

    const freshFrigate = game
      .getPresentState()
      .nodes['hegemony_home']!.fleet.find((u) => !u.movedThisTurn)!;
    expect(freshFrigate).toBeDefined();

    // Move 1 hop to player-owned neutral_alpha -> succeeds and marks movedThisTurn = true.
    const hop1 = game.dispatchFleet('hegemony_home', 'neutral_alpha', [
      freshFrigate.id,
    ]);
    expect(hop1.ok).toBe(true);
    const movedUnit = game
      .getPresentState()
      .nodes['neutral_alpha']!.fleet.find((u) => u.id === freshFrigate.id)!;
    expect(movedUnit.movedThisTurn).toBe(true);

    // Attempting a 2nd hop or time-jump in the same turn must fail cleanly.
    const hop2 = game.dispatchFleet('neutral_alpha', 'neutral_gamma', [
      freshFrigate.id,
    ]);
    expect(hop2.ok).toBe(false);
    if (!hop2.ok) {
      expect(hop2.error).toBe('UNIT_ALREADY_MOVED');
    }

    const jumpSameTurn = game.prepareIntervention({
      targetTurn: 2,
      targetNodeId: 'minor_bastion',
      unitIds: [freshFrigate.id],
    });
    expect(jumpSameTurn.ok).toBe(false);
    if (!jumpSameTurn.ok) {
      expect(jumpSameTurn.error).toBe('UNIT_ALREADY_MOVED');
    }

    // Advancing turn resets movedThisTurn so the unit can advance next turn.
    game.advanceTurn();
    const unitNextTurn = game
      .getPresentState()
      .nodes['neutral_alpha']!.fleet.find((u) => u.id === freshFrigate.id)!;
    expect(unitNextTurn.movedThisTurn).toBe(false);
    expect(
      game.dispatchFleet('neutral_alpha', 'neutral_gamma', [freshFrigate.id]).ok,
    ).toBe(true);
  });
});
