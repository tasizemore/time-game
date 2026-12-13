import { describe, expect, it } from 'vitest';
import {
  DEFAULT_STRATEGIC_CONFIG,
  SANDBOX_SIX_NODE_CONFIG,
} from '../data/strategicConfig';
import { createStrategicGame } from '../src/sim/strategic/index';
import { initTacticalBattle } from '../src/sim/tactical/index';

describe('Phase 2: Causal Propagation, Paradoxes, Scars & Anchors', () => {
  it('adapts/skips invalidated downstream commands cleanly instead of aborting on CAUSAL_PARADOX', () => {
    // Same causal topology where Turn 1 rewrite causes Rival to capture neutral_alpha on Turn 2,
    // invalidating Player's Turn 2 produce_unit AND Turn 3 dispatch_fleet from neutral_alpha!
    const config = {
      ...SANDBOX_SIX_NODE_CONFIG,
      startingAlloy: 20,
      startingRivalAlloy: 0,
      startingChronoCharge: 200,
      nodes: [
        {
          id: 'hegemony_home',
          name: 'Hegemony Prime',
          owner: 'player' as const,
          isHomeworld: true,
          defenseTier: 2 as const,
          alloyIncome: 0,
          chronoIncome: 10,
          initialFleet: ['dreadnought'] as ('dreadnought')[],
          neighbors: ['neutral_alpha', 'juicy_neutral'],
        },
        {
          id: 'neutral_alpha',
          name: 'Relay Alpha',
          owner: 'player' as const,
          isChronoRelay: true,
          defenseTier: 1 as const,
          alloyIncome: 0,
          chronoIncome: 0,
          // Keep neutral_alpha garrisoned only by Tier 1 static defense (15) so Rival's
          // cruiser after T1 relay_west attrition (21 power) still captures it on T2 (>= 19).
          initialFleet: [] as ('militia')[],
          neighbors: ['hegemony_home', 'relay_west'],
        },
        {
          id: 'juicy_neutral',
          name: 'Chronos Spire',
          owner: 'neutral' as const,
          isChronoRelay: true,
          defenseTier: 1 as const,
          alloyIncome: 20,
          chronoIncome: 10,
          initialFleet: [] as ('militia')[],
          neighbors: ['hegemony_home', 'relay_west'],
        },
        {
          id: 'relay_west',
          name: 'West Crossing',
          owner: 'neutral' as const,
          defenseTier: 1 as const,
          alloyIncome: 0,
          chronoIncome: 0,
          initialFleet: [] as ('militia')[],
          neighbors: ['neutral_alpha', 'juicy_neutral', 'rival_hub'],
        },
        {
          id: 'rival_hub',
          name: 'Directorate Core',
          owner: 'rival' as const,
          isHomeworld: true,
          defenseTier: 2 as const,
          alloyIncome: 0,
          chronoIncome: 0,
          initialFleet: ['cruiser', 'frigate'] as ('cruiser' | 'frigate')[],
          neighbors: ['relay_west'],
        },
      ],
    };

    const g = createStrategicGame({ seed: 5555, config });
    g.advanceTurn(); // -> Turn 2 (Rival takes relay_west)
    g.advanceTurn(); // -> Turn 3 (Rival takes juicy_neutral; neutral_alpha still player)

    // Turn 3: Player queues frigate at neutral_alpha (completes Turn 4).
    expect(g.produceUnit('neutral_alpha', 'frigate').ok).toBe(true);
    g.advanceTurn(); // -> Turn 4 (frigate finishes at neutral_alpha)

    // Turn 4: Player dispatches neutral_alpha's frigate home to hegemony_home.
    const builtFrig = g
      .getPresentState()
      .nodes['neutral_alpha']!.fleet.find((u) => u.archetype === 'frigate')!;
    expect(
      g.dispatchFleet('neutral_alpha', 'hegemony_home', [builtFrig.id]).ok,
    ).toBe(true);
    g.advanceTurn(); // -> Turn 5 (builtFrig is now at hegemony_home)

    // Turn 5: Project Dreadnought to Turn 1 juicy_neutral -> Rival takes neutral_alpha on Turn 2!
    // Turn 3's produce_unit at neutral_alpha AND Turn 4's dispatch_fleet from neutral_alpha must be skipped cleanly.
    const dread = g.getPresentState().nodes['hegemony_home']!.fleet.find(
      (u) => u.archetype === 'dreadnought',
    )!;
    const res = g.intervene({
      targetTurn: 1,
      targetNodeId: 'juicy_neutral',
      unitIds: [dread.id],
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const disruptedTypes = res.ripple.turnTraces.flatMap((t) =>
      t.disruptedCommands.map((d) => d.commandType),
    );
    expect(disruptedTypes).toContain('produce_unit');
    expect(disruptedTypes).toContain('dispatch_fleet');
    expect(g.getPresentState().nodes['neutral_alpha']!.owner).toBe('rival');
  });

  it('triggers Chronally Unmoored (-35% power, no re-jump, Relay cure) on Grandfather Paradox without aborting', () => {
    const magicConfig = {
      ...SANDBOX_SIX_NODE_CONFIG,
      startingAlloy: 20,
      startingRivalAlloy: 0,
      startingChronoCharge: 200,
      nodes: [
        {
          id: 'hegemony_home',
          name: 'Hegemony Prime',
          owner: 'player' as const,
          isHomeworld: true,
          defenseTier: 2 as const,
          alloyIncome: 0,
          chronoIncome: 10,
          initialFleet: ['dreadnought'] as ('dreadnought')[],
          neighbors: ['neutral_alpha', 'juicy_neutral'],
        },
        {
          id: 'neutral_alpha',
          name: 'Relay Alpha',
          owner: 'player' as const,
          isChronoRelay: true,
          defenseTier: 1 as const,
          alloyIncome: 0,
          chronoIncome: 0,
          // Keep neutral_alpha garrisoned only by Tier 1 static defense (15) so Rival's
          // cruiser after T1 relay_west attrition (21 power) still captures it on T2 (>= 19).
          initialFleet: [] as ('militia')[],
          neighbors: ['hegemony_home', 'relay_west'],
        },
        {
          id: 'juicy_neutral',
          name: 'Chronos Spire',
          owner: 'neutral' as const,
          isChronoRelay: true,
          defenseTier: 1 as const,
          alloyIncome: 20,
          chronoIncome: 10,
          initialFleet: [] as ('militia')[],
          neighbors: ['hegemony_home', 'relay_west'],
        },
        {
          id: 'relay_west',
          name: 'West Crossing',
          owner: 'neutral' as const,
          defenseTier: 1 as const,
          alloyIncome: 0,
          chronoIncome: 0,
          initialFleet: [] as ('militia')[],
          neighbors: ['neutral_alpha', 'juicy_neutral', 'rival_hub'],
        },
        {
          id: 'rival_hub',
          name: 'Directorate Core',
          owner: 'rival' as const,
          isHomeworld: true,
          defenseTier: 2 as const,
          alloyIncome: 0,
          chronoIncome: 0,
          initialFleet: ['cruiser', 'frigate'] as ('cruiser' | 'frigate')[],
          neighbors: ['relay_west'],
        },
      ],
    };

    const g = createStrategicGame({ seed: 5555, config: magicConfig });
    g.advanceTurn(); // -> Turn 2 (Rival takes relay_west)

    expect(g.produceUnit('neutral_alpha', 'frigate').ok).toBe(true);
    g.advanceTurn(); // -> Turn 3 (Rival takes juicy_neutral; newFrig completes at neutral_alpha)

    expect(g.getPresentState().nodes['juicy_neutral']!.owner).toBe('rival');
    expect(g.getPresentState().nodes['neutral_alpha']!.owner).toBe('player');
    const newFrig = g
      .getPresentState()
      .nodes['neutral_alpha']!.fleet.find((u) => u.archetype === 'frigate')!;
    const dread = g.getPresentState().nodes['hegemony_home']!.fleet[0]!;
    expect(newFrig).toBeDefined();

    // Turn 3: Project Dreadnought + newFrig back to Turn 1 at juicy_neutral!
    const jump = g.intervene({
      targetTurn: 1,
      targetNodeId: 'juicy_neutral',
      unitIds: [dread.id, newFrig.id],
    });
    expect(jump.ok).toBe(true);
    if (!jump.ok) return;

    expect(jump.ripple.paradoxEvents.length).toBe(1);
    expect(jump.ripple.paradoxEvents[0]!.consumedUnitId).toBe(newFrig.id);
    expect(jump.ripple.paradoxEvents[0]!.survivedInPresent).toBe(true);

    // Surviving injected frigate at juicy_neutral is Chronally Unmoored (-35% power)
    // and retains T1 static defense attrition partially healed on T2 (hpRatio ~ 0.767 -> power 6).
    const spireFleet = g.getPresentState().nodes['juicy_neutral']!.fleet;
    const unmooredFrig = spireFleet.find(
      (u) => u.id === `${newFrig.id}@intervention_1`,
    )!;
    expect(unmooredFrig).toBeDefined();
    expect(unmooredFrig.unmoored).toBe(true);
    expect(unmooredFrig.hpRatio).toBeLessThan(1);
    expect(unmooredFrig.power).toBe(
      Math.round(12 * (unmooredFrig.hpRatio ?? 1) * 0.65),
    );

    // Tactical simulation also applies -35% HP & damage to unmoored units.
    const tBattle = initTacticalBattle({
      id: 'unmoored-tactical-check',
      label: 'Unmoored Tactical Check',
      mapWidth: 960,
      mapHeight: 540,
      originalDeployment: {
        player: [
          {
            id: unmooredFrig.id,
            archetype: 'light_corvette',
            x: 200,
            y: 270,
            unmoored: true,
          },
        ],
        enemy: [{ id: 'e-1', archetype: 'light_corvette', x: 700, y: 270 }],
      },
    });
    const tPlayer = tBattle.units.find((u) => u.id === unmooredFrig.id)!;
    const tEnemy = tBattle.units.find((u) => u.id === 'e-1')!;
    expect(tPlayer.unmoored).toBe(true);
    expect(tPlayer.maxHp).toBe(Math.round(tEnemy.maxHp * 0.65));
    expect(tPlayer.damage).toBe(Math.round(tEnemy.damage * 0.65));

    // Unmoored unit cannot time-jump a second time.
    const blockedRejump = g.prepareIntervention({
      targetTurn: 2,
      targetNodeId: 'neutral_alpha',
      unitIds: [unmooredFrig.id],
    });
    expect(blockedRejump.ok).toBe(false);
    if (!blockedRejump.ok) {
      expect(blockedRejump.error).toBe('UNIT_UNMOORED');
    }

    // Holding the Unmoored unit idle for 1 turn at controlled Chrono Relay (juicy_neutral) cures it!
    g.advanceTurn();
    const curedFrig = g
      .getPresentState()
      .nodes['juicy_neutral']!.fleet.find((u) => u.id === unmooredFrig.id)!;
    expect(curedFrig.unmoored).toBe(false);
    expect(curedFrig.power).toBe(12);
  });

  it('pauses cascade propagation only on altered/new player battles via beginIntervention + resolvePendingCascadeBattle', () => {
    const cascadeConfig = {
      ...SANDBOX_SIX_NODE_CONFIG,
      startingAlloy: 200,
      startingChronoCharge: 200,
    };
    const game = createStrategicGame({ seed: 6060, config: cascadeConfig });

    const t1Fleet = game.getPresentState().nodes['hegemony_home']!.fleet;
    expect(
      game.dispatchFleet(
        'hegemony_home',
        'neutral_alpha',
        t1Fleet.map((u) => u.id),
      ).ok,
    ).toBe(true);
    game.advanceTurn(); // -> Turn 2

    expect(game.produceUnit('hegemony_home', 'cruiser').ok).toBe(true);
    expect(game.produceUnit('neutral_alpha', 'frigate').ok).toBe(true);
    game.advanceTurn(); // -> Turn 3

    const alphaFrig = game
      .getPresentState()
      .nodes['neutral_alpha']!.fleet.find((u) => u.archetype === 'frigate')!;
    expect(
      game.dispatchFleet('neutral_alpha', 'minor_bastion', [alphaFrig.id]).ok,
    ).toBe(true);
    game.advanceTurn(); // -> Turn 4

    const cruiser = game
      .getPresentState()
      .nodes['hegemony_home']!.fleet.find((u) => u.archetype === 'cruiser')!;

    // Intervening at Turn 2 neutral_beta leaves Turn 3 minor_bastion unchanged -> completes without pause.
    const stepNoPause = game.beginIntervention({
      targetTurn: 2,
      targetNodeId: 'neutral_beta',
      unitIds: [cruiser.id],
    });
    expect(stepNoPause.ok).toBe(true);
    if (!stepNoPause.ok) return;
    expect(stepNoPause.status).toBe('completed');

    // Altered downstream battle scenario: Turn 2 intervention damages minor_bastion's garrison,
    // altering the forces encountered by Player's Turn 3 attack on minor_bastion -> pauses at Turn 3!
    // minor_bastion has T1 (15) + 3 militias (24) = 39 power.
    // Sending 3 frigates (36 power) on Turn 2 loses (36 <= 39) but deals 18 - 7 = 11 fleet damage -> kills 1 militia!
    const g2CascadeCfg = {
      ...cascadeConfig,
      nodes: cascadeConfig.nodes.map((n) =>
        n.id === 'minor_bastion'
          ? {
              ...n,
              initialFleet: ['militia', 'militia', 'militia'] as ('militia')[],
            }
          : n,
      ),
    };
    const g3 = createStrategicGame({ seed: 6062, config: g2CascadeCfg });
    const g3Start = g3.getPresentState().nodes['hegemony_home']!.fleet;
    g3.dispatchFleet(
      'hegemony_home',
      'neutral_alpha',
      g3Start.map((u) => u.id),
    );
    g3.advanceTurn(); // -> Turn 2
    g3.produceUnit('hegemony_home', 'frigate');
    g3.produceUnit('hegemony_home', 'frigate');
    g3.produceUnit('hegemony_home', 'frigate');
    g3.advanceTurn(); // -> Turn 3

    const alphaUnits = g3.getPresentState().nodes['neutral_alpha']!.fleet;
    g3.dispatchFleet(
      'neutral_alpha',
      'minor_bastion',
      alphaUnits.map((u) => u.id),
    );
    g3.advanceTurn(); // -> Turn 4 (2nd frigate completes)
    g3.advanceTurn(); // -> Turn 5 (3rd frigate completes)

    // Send 3 frigates back to Turn 2 minor_bastion (36 vs 39 -> loses, kills 1 militia on Turn 2, altering Turn 3!).
    const homeFrigs = g3.getPresentState().nodes['hegemony_home']!.fleet;
    const cascadeStep = g3.beginIntervention({
      targetTurn: 2,
      targetNodeId: 'minor_bastion',
      unitIds: [homeFrigs[0]!.id, homeFrigs[1]!.id, homeFrigs[2]!.id],
    });
    expect(cascadeStep.ok).toBe(true);
    if (!cascadeStep.ok) return;
    expect(cascadeStep.status).toBe('awaiting_cascade_battle');
    if (cascadeStep.status !== 'awaiting_cascade_battle') return;
    expect(cascadeStep.battle.turn).toBe(3);
    expect(cascadeStep.battle.nodeId).toBe('minor_bastion');
    expect(cascadeStep.battle.reason).toBe('altered_forces');

    const done = g3.resolvePendingCascadeBattle();
    expect(done.ok).toBe(true);
    if (!done.ok) return;
    expect(done.status).toBe('completed');
  });

  it('escalates Chronal Scars on repeat jumps and discounts launches from Chronal Anchors', () => {
    const game = createStrategicGame({
      seed: 7070,
      config: {
        ...DEFAULT_STRATEGIC_CONFIG,
        startingAlloy: 200,
        startingChronoCharge: 200,
      },
    });
    game.produceUnit('hegemony_home', 'frigate');
    game.produceUnit('hegemony_home', 'frigate');
    game.produceUnit('hegemony_home', 'frigate');
    game.advanceTurn(); // -> Turn 2

    const homeFleet = game.getPresentState().nodes['hegemony_home']!.fleet;
    const f1 = homeFleet[0]!;
    const f2 = homeFleet[1]!;
    const f3 = homeFleet[2]!;

    const c1 = game.calculateInterventionCost(1, [f1.id], 'minor_bastion');
    expect(c1.ok).toBe(true);
    if (!c1.ok) return;
    expect(c1.scarMultiplier).toBe(1);
    expect(c1.anchorDiscountApplied).toBe(false);
    expect(c1.chronoCost).toBe(3);

    expect(
      game.intervene({
        targetTurn: 1,
        targetNodeId: 'minor_bastion',
        unitIds: [f1.id],
      }).ok,
    ).toBe(true);

    const c2 = game.calculateInterventionCost(1, [f2.id], 'minor_bastion');
    expect(c2.ok).toBe(true);
    if (!c2.ok) return;
    expect(c2.scarCount).toBe(1);
    expect(c2.scarMultiplier).toBe(2);
    expect(c2.chronoCost).toBe(6);

    const anchorRes = game.deployChronalAnchor('hegemony_home');
    expect(anchorRes.ok).toBe(true);
    expect(
      game.getPresentState().nodes['hegemony_home']!.isAnchored,
    ).toBe(true);

    const c2Anchored = game.calculateInterventionCost(
      1,
      [f2.id],
      'minor_bastion',
    );
    expect(c2Anchored.ok).toBe(true);
    if (!c2Anchored.ok) return;
    expect(c2Anchored.anchorDiscountApplied).toBe(true);
    expect(c2Anchored.chronoCost).toBe(5);

    const cOther = game.calculateInterventionCost(1, [f3.id], 'minor_citadel');
    expect(cOther.ok).toBe(true);
    if (!cOther.ok) return;
    expect(cOther.scarMultiplier).toBe(1);
    expect(cOther.chronoCost).toBe(3);
  });

  it('computes read-only pre-jump Ripple Forecast without mutating engine state', () => {
    const game = createStrategicGame({
      seed: 8080,
      config: {
        ...DEFAULT_STRATEGIC_CONFIG,
        startingChronoCharge: 100,
      },
    });
    while (game.getCurrentTurn() < 4) {
      game.advanceTurn();
    }
    const beforeState = game.getPresentState();
    const beforeHistory = game.getAllTurnRecords();
    const frigate = beforeState.nodes['hegemony_home']!.fleet[0]!;

    const preview = game.previewInterventionRipple({
      targetTurn: 2,
      targetNodeId: 'minor_bastion',
      unitIds: [frigate.id],
    });
    expect(preview.ok).toBe(true);
    if (!preview.ok) return;

    expect(preview.cost.chronoCost).toBe(6);
    expect(preview.targetBattlePreview.nodeId).toBe('minor_bastion');
    expect(game.getPresentState()).toEqual(beforeState);
    expect(game.getAllTurnRecords()).toEqual(beforeHistory);
  });
});
