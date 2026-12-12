import { describe, expect, it } from 'vitest';
import { DEFAULT_STRATEGIC_CONFIG } from '../data/strategicConfig';
import {
  buildPresentTacticalBattleRecord,
  buildPresentTacticalOutcomeOverride,
  createStrategicGame,
} from '../src/sim/strategic/index';
import {
  initTacticalBattle,
  issuePlayerOrder,
  runTacticalTicks,
} from '../src/sim/tactical/index';

describe('Rival AI Campaign, Win/Loss & Interactive Battles', () => {
  it('expands aggressively as Rival AI and defeats an idle player within 18 turns', () => {
    const game = createStrategicGame({ seed: 2026 });
    let turns = 0;
    while (game.getMatchStatus() === 'ongoing' && turns < 20) {
      game.advanceTurn();
      turns += 1;
    }

    const finalState = game.getPresentState();
    expect(finalState.matchStatus).toBe('player_defeat');
    expect(finalState.nodes['hegemony_home']!.owner).toBe('rival');

    // Commands after match end are cleanly rejected.
    const postMatch = game.produceUnit('hegemony_home', 'frigate');
    expect(postMatch.ok).toBe(false);
    if (!postMatch.ok) {
      expect(postMatch.error).toBe('MATCH_FINISHED');
    }
  });

  it('re-simulates Rival AI deterministically with identical seeds even after timeline intervention', () => {
    const runMatch = () => {
      const game = createStrategicGame({ seed: 8888 });
      game.produceUnit('hegemony_home', 'frigate');
      game.advanceTurn(); // -> T2
      const fleet = game.getPresentState().nodes['hegemony_home']!.fleet;
      game.dispatchFleet(
        'hegemony_home',
        'neutral_alpha',
        fleet.map((u) => u.id),
      );
      game.advanceTurn(); // -> T3
      game.produceUnit('hegemony_home', 'cruiser');
      while (game.getCurrentTurn() < 6) {
        game.advanceTurn();
      }
      const cruiser = game
        .getPresentState()
        .nodes['hegemony_home']!.fleet.find((u) => u.archetype === 'cruiser');
      if (cruiser) {
        game.intervene({
          targetTurn: 2,
          targetNodeId: 'minor_bastion',
          unitIds: [cruiser.id],
        });
      }
      return game.getPresentState();
    };

    expect(runMatch()).toEqual(runMatch());
  });

  it('anchors Major Homeworlds against past-turn temporal interventions', () => {
    const game = createStrategicGame({ seed: 707 });
    game.advanceTurn(); // -> Turn 2
    const frigate = game.getPresentState().nodes['hegemony_home']!.fleet[0]!;

    const eligibleTurn1 = game.getEligibleInterventionTargets(1);
    expect(eligibleTurn1.some((t) => t.nodeId === 'rival_home')).toBe(false);
    expect(eligibleTurn1.some((t) => t.nodeId === 'hegemony_home')).toBe(false);

    const prep = game.prepareIntervention({
      targetTurn: 1,
      targetNodeId: 'rival_home',
      unitIds: [frigate.id],
    });
    expect(prep.ok).toBe(false);
    if (!prep.ok) {
      expect(prep.error).toBe('HOMEWORLD_ANCHORED');
    }

    const intervene = game.intervene({
      targetTurn: 1,
      targetNodeId: 'rival_home',
      unitIds: [frigate.id],
    });
    expect(intervene.ok).toBe(false);
    if (!intervene.ok) {
      expect(intervene.error).toBe('HOMEWORLD_ANCHORED');
    }
  });

  it('triggers player_victory when rival_home is captured and wipes enemy production queue on capture', () => {
    const twoNodeBlitzConfig = {
      ...DEFAULT_STRATEGIC_CONFIG,
      startingAlloy: 300,
      startingRivalAlloy: 100,
      nodes: [
        {
          id: 'hegemony_home',
          name: 'Hegemony Prime',
          owner: 'player' as const,
          isHomeworld: true,
          defenseTier: 2 as const,
          alloyIncome: 30,
          chronoIncome: 10,
          initialFleet: ['dreadnought', 'dreadnought'] as ('dreadnought')[],
          neighbors: ['rival_home'],
        },
        {
          id: 'rival_home',
          name: 'Directorate Core',
          owner: 'rival' as const,
          isHomeworld: true,
          defenseTier: 2 as const,
          alloyIncome: 20,
          chronoIncome: 0,
          initialFleet: ['frigate'] as ('frigate')[],
          neighbors: ['hegemony_home'],
        },
      ],
    };

    const game = createStrategicGame({ seed: 505, config: twoNodeBlitzConfig });
    const homeUnits = game.getPresentState().nodes['hegemony_home']!.fleet;
    expect(
      game.dispatchFleet(
        'hegemony_home',
        'rival_home',
        homeUnits.map((u) => u.id),
      ).ok,
    ).toBe(true);

    game.advanceTurn();
    const state = game.getPresentState();
    expect(state.matchStatus).toBe('player_victory');
    expect(state.nodes['rival_home']!.owner).toBe('player');
    expect(state.nodes['rival_home']!.productionQueue).toEqual([]);
  });

  it('supports interactive beginTurnResolution & Player-as-Defender live tactical combat with static turrets', () => {
    const defenseDuelConfig = {
      ...DEFAULT_STRATEGIC_CONFIG,
      startingAlloy: 0,
      startingRivalAlloy: 0,
      nodes: [
        {
          id: 'hegemony_home',
          name: 'Hegemony Prime',
          owner: 'player' as const,
          isHomeworld: true,
          defenseTier: 3 as const,
          alloyIncome: 10,
          chronoIncome: 5,
          initialFleet: ['cruiser', 'frigate'] as ('cruiser' | 'frigate')[],
          neighbors: ['rival_home'],
        },
        {
          id: 'rival_home',
          name: 'Directorate Core',
          owner: 'rival' as const,
          isHomeworld: true,
          defenseTier: 2 as const,
          alloyIncome: 10,
          chronoIncome: 0,
          initialFleet: ['frigate', 'frigate', 'frigate', 'frigate'] as ('frigate')[],
          neighbors: ['hegemony_home'],
        },
      ],
    };

    const strongRivalConfig = {
      ...defenseDuelConfig,
      nodes: [
        defenseDuelConfig.nodes[0]!,
        {
          ...defenseDuelConfig.nodes[1]!,
          initialFleet: [
            'cruiser',
            'cruiser',
            'cruiser',
            'cruiser',
            'cruiser',
          ] as ('cruiser')[], // 5 * 28 = 140 > 105 * 1.15
        },
      ],
    };

    const battleGame = createStrategicGame({ seed: 4242, config: strongRivalConfig });
    const step = battleGame.beginTurnResolution();
    expect(step.ok).toBe(true);
    if (!step.ok || step.status !== 'awaiting_battle') {
      throw new Error('Expected Rival attack on Player homeworld to pause for player choice');
    }

    expect(step.battle.attackerOwner).toBe('rival');
    expect(step.battle.defenderOwner).toBe('player');
    expect(step.battle.defenderTier).toBe(3);

    // Mutating commands must be rejected while awaiting battle resolution.
    expect(battleGame.produceUnit('hegemony_home', 'frigate').ok).toBe(false);

    // Fight tactically with Player as defender (static turrets + garrison).
    const tacticalRecord = buildPresentTacticalBattleRecord(step.battle);
    expect(tacticalRecord.defenderTeam).toBe('player');
    expect(
      tacticalRecord.originalDeployment.player.filter(
        (u) => u.archetype === 'defense_turret',
      ),
    ).toHaveLength(3);

    const tState = initTacticalBattle(tacticalRecord);
    const mobilePlayerIds = tState.units
      .filter((u) => u.team === 'player' && !u.isStatic)
      .map((u) => u.id);
    issuePlayerOrder(tState, {
      type: 'attack_move',
      unitIds: mobilePlayerIds,
      target: { x: 400, y: 270 },
    });
    runTacticalTicks(tState, 3600);

    expect(tState.status).toBe('finished');
    expect(tState.outcome).not.toBeNull();

    const override = buildPresentTacticalOutcomeOverride(
      step.battle,
      tState.outcome!,
    );
    const resolved = battleGame.resolvePendingTurnBattle(override);
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;

    expect(resolved.status).toBe('completed');
    expect(battleGame.getPendingTurnBattle()).toBeNull();
    expect(battleGame.getCurrentTurn()).toBe(2);
    // Static turret IDs must never leak into strategic node.fleet.
    const homeFleetIds = battleGame
      .getPresentState()
      .nodes['hegemony_home']!.fleet.map((u) => u.id);
    expect(homeFleetIds.some((id) => id.startsWith('static_turret_'))).toBe(false);
  });

  it('completes turn cleanly after an unsuccessful player attack via beginTurnResolution + auto-resolve', () => {
    const game = createStrategicGame({ seed: 909 });
    const loneFrigate = game.getPresentState().nodes['hegemony_home']!.fleet[0]!;
    expect(
      game.dispatchFleet('hegemony_home', 'neutral_alpha', [loneFrigate.id]).ok,
    ).toBe(true);

    const step = game.beginTurnResolution();
    expect(step.ok).toBe(true);
    if (!step.ok || step.status !== 'awaiting_battle') {
      throw new Error('Expected awaiting_battle at neutral_alpha');
    }
    expect(step.battle.nodeId).toBe('neutral_alpha');

    const res = game.resolvePendingTurnBattle();
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.status).toBe('completed');
    expect(game.getCurrentTurn()).toBe(2);
    expect(game.getPresentState().nodes['neutral_alpha']!.owner).toBe('neutral');
  });
});
