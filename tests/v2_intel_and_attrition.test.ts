import { describe, expect, it } from 'vitest';
import {
  DEFAULT_STRATEGIC_CONFIG,
  SANDBOX_SIX_NODE_CONFIG,
} from '../data/strategicConfig';
import {
  createStrategicGame,
  getNodeEffectiveStaticPower,
} from '../src/sim/strategic/index';
import type { StrategicConfig } from '../src/sim/strategic/types';

describe('Phase V2-3: Strategic Fog of War, Historical Intel, and Persistent Attrition', () => {
  it('masks fogged nodes and distant enemy pendingAttacks in Present and past scrubbed views, revealing 1-hop neighbors on capture', () => {
    const game = createStrategicGame({
      seed: 7101,
      config: DEFAULT_STRATEGIC_CONFIG,
    });

    // Turn 1: Player owns hegemony_home -> hegemony_home, neutral_alpha, neutral_beta are visible;
    // rival_home, rival_delta, minor_bastion, neutral_gamma are fogged.
    const t1Intel = game.getNodeVisibility(1);
    expect(t1Intel['hegemony_home']!.visibility).toBe('visible');
    expect(t1Intel['hegemony_home']!.lastSeenTurn).toBe(1);
    expect(t1Intel['neutral_alpha']!.visibility).toBe('visible');
    expect(t1Intel['neutral_beta']!.visibility).toBe('visible');
    expect(t1Intel['minor_bastion']!.visibility).toBe('fogged');
    expect(t1Intel['neutral_gamma']!.visibility).toBe('fogged');
    expect(t1Intel['rival_delta']!.visibility).toBe('fogged');
    expect(t1Intel['rival_home']!.visibility).toBe('fogged');
    expect(t1Intel['rival_home']!.lastSeenTurn).toBe(0);

    // Authoritative present state keeps real rival_home fleet, while getPlayerTurnView(1) masks it.
    expect(game.getPresentState().nodes['rival_home']!.fleet.length).toBeGreaterThan(0);
    const t1View = game.getPlayerTurnView(1);
    const maskedRivalHomeT1 = t1View.state.nodes['rival_home']!;
    expect(maskedRivalHomeT1.maskedFleet).toBe(true);
    expect(maskedRivalHomeT1.fleet).toEqual([]);
    expect(maskedRivalHomeT1.productionQueue).toEqual([]);
    expect(maskedRivalHomeT1.owner).toBe('rival');

    // Queue a cruiser at hegemony_home on Turn 1 (completes Turn 3) and send starting frigates -> neutral_alpha.
    expect(game.produceUnit('hegemony_home', 'cruiser').ok).toBe(true);
    const homeFleet = game.getPresentState().nodes['hegemony_home']!.fleet;
    expect(
      game.dispatchFleet(
        'hegemony_home',
        'neutral_alpha',
        homeFleet.map((u) => u.id),
      ).ok,
    ).toBe(true);
    game.advanceTurn(); // -> Turn 2 (Player captures neutral_alpha; Rival operates in fog)

    expect(game.getPresentState().nodes['neutral_alpha']!.owner).toBe('player');
    const t2View = game.getPlayerTurnView(2);
    expect(t2View.intel['neutral_alpha']!.visibility).toBe('visible');
    expect(t2View.intel['minor_bastion']!.visibility).toBe('visible');
    expect(t2View.intel['neutral_gamma']!.visibility).toBe('visible');
    expect(t2View.intel['neutral_gamma']!.lastSeenTurn).toBe(2);
    expect(t2View.state.nodes['neutral_gamma']!.maskedFleet).toBeUndefined();
    expect(t2View.state.nodes['neutral_gamma']!.fleet.length).toBeGreaterThan(0);

    // rival_delta & rival_home remain fogged on Turn 2; rival_home fleet is still masked.
    expect(t2View.intel['rival_delta']!.visibility).toBe('fogged');
    expect(t2View.intel['rival_home']!.visibility).toBe('fogged');
    expect(t2View.state.nodes['rival_home']!.maskedFleet).toBe(true);
    expect(t2View.state.nodes['rival_home']!.fleet).toEqual([]);

    // Turn 2 -> Turn 3: cruiser finishes at hegemony_home; damaged frigate repairs at neutral_alpha.
    game.advanceTurn(); // -> Turn 3
    const homeCruiser = game
      .getPresentState()
      .nodes['hegemony_home']!.fleet.find((u) => u.archetype === 'cruiser')!;
    expect(
      game.dispatchFleet('hegemony_home', 'neutral_alpha', [homeCruiser.id]).ok,
    ).toBe(true);
    game.advanceTurn(); // -> Turn 4 (cruiser arrives at neutral_alpha)

    // Turn 4 -> Turn 5: combined fleet captures neutral_gamma so rival_delta becomes visible!
    const alphaFleet = game.getPresentState().nodes['neutral_alpha']!.fleet;
    expect(
      game.dispatchFleet(
        'neutral_alpha',
        'neutral_gamma',
        alphaFleet.map((u) => u.id),
      ).ok,
    ).toBe(true);
    game.advanceTurn(); // -> Turn 5

    // Verify Turn 5 view sees rival_delta (1-hop from newly captured neutral_gamma)
    // while Turn 1 and Turn 2 scrubbed views still respect Turn 1/2 fog!
    const presentT5 = game.getPresentState();
    expect(presentT5.nodes['neutral_gamma']!.owner).toBe('player');

    const t5View = game.getPlayerTurnView(5);
    expect(t5View.intel['rival_delta']!.visibility).toBe('visible');
    expect(t5View.intel['rival_delta']!.lastSeenTurn).toBe(5);
    expect(t5View.state.nodes['rival_delta']!.maskedFleet).toBeUndefined();
    expect(t5View.intel['rival_home']!.visibility).toBe('fogged');
    expect(t5View.state.nodes['rival_home']!.maskedFleet).toBe(true);
    expect(t5View.state.nodes['rival_home']!.fleet).toEqual([]);

    // Scrub back to T-2 (Turn 3) and T-4 (Turn 1):
    // Turn 3 still masks rival_delta & rival_home; Turn 1 still masks neutral_gamma, rival_delta, rival_home!
    const scrubT3 = game.getPlayerTurnView(3);
    expect(scrubT3.intel['rival_delta']!.visibility).toBe('fogged');
    expect(scrubT3.state.nodes['rival_delta']!.maskedFleet).toBe(true);
    expect(scrubT3.state.nodes['rival_delta']!.fleet).toEqual([]);
    expect(scrubT3.intel['rival_home']!.visibility).toBe('fogged');
    expect(scrubT3.state.nodes['rival_home']!.fleet).toEqual([]);

    const scrubT1 = game.getPlayerTurnView(1);
    expect(scrubT1.intel['neutral_gamma']!.visibility).toBe('fogged');
    expect(scrubT1.state.nodes['neutral_gamma']!.maskedFleet).toBe(true);
    expect(scrubT1.state.nodes['neutral_gamma']!.fleet).toEqual([]);
    expect(scrubT1.state.nodes['rival_home']!.maskedFleet).toBe(true);
    expect(scrubT1.state.nodes['rival_home']!.fleet).toEqual([]);

    // Enemy pendingAttacks between two fogged nodes are hidden in getPlayerTurnView.
    const fogAttackCheck = createStrategicGame({
      seed: 7102,
      config: {
        ...DEFAULT_STRATEGIC_CONFIG,
        nodes: DEFAULT_STRATEGIC_CONFIG.nodes.map((n) =>
          n.id === 'rival_home'
            ? { ...n, initialFleet: ['cruiser', 'cruiser', 'frigate'] }
            : n,
        ),
      },
    });
    // On Turn 1, Rival launches from rival_home -> rival_delta (both fogged) when step runs,
    // or verify Turn 2 view hides any fogged-to-fogged pendingAttacks if present.
    const step1 = fogAttackCheck.beginTurnResolution();
    expect(step1.ok).toBe(true);
    const midResView = fogAttackCheck.getPlayerTurnView(1);
    for (const atk of midResView.state.pendingAttacks) {
      if (atk.attackerOwner !== 'player') {
        const fromVis = midResView.intel[atk.fromNodeId]?.visibility;
        const toVis = midResView.intel[atk.targetNodeId]?.visibility;
        expect(fromVis === 'visible' || toVis === 'visible').toBe(true);
      }
    }
  });

  it('persists auto-resolve ship hpRatio damage and orbital activeTurrets attrition across turns, then passively recovers on uncontested turns', () => {
    const attritionConfig: StrategicConfig = {
      ...SANDBOX_SIX_NODE_CONFIG,
      startingAlloy: 0,
      startingMetal: 0,
      startingCrystal: 0,
      startingRivalAlloy: 0,
      startingRivalMetal: 0,
      startingRivalCrystal: 0,
      passiveShipRepairPerTurn: 0.35,
      nodes: [
        {
          id: 'hegemony_home',
          name: 'Hegemony Prime',
          owner: 'player',
          isHomeworld: true,
          defenseTier: 2,
          alloyIncome: 0,
          chronoIncome: 0,
          initialFleet: ['cruiser', 'frigate'], // 28 + 12 = 40
          neighbors: ['fortified_minor'],
        },
        {
          id: 'fortified_minor',
          name: 'Bastion Two',
          owner: 'minor',
          defenseTier: 2, // 35 static power (2 turrets -> ~18 each)
          alloyIncome: 0,
          chronoIncome: 0,
          initialFleet: ['militia'], // +8 = 43 total > 40 -> defender holds!
          neighbors: ['hegemony_home', 'minor_backline'],
        },
        {
          id: 'minor_backline',
          name: 'Outer Rim',
          owner: 'neutral',
          defenseTier: 1,
          alloyIncome: 0,
          chronoIncome: 0,
          initialFleet: ['militia'],
          neighbors: ['fortified_minor'],
        },
      ],
    };

    const game = createStrategicGame({ seed: 7201, config: attritionConfig });
    const homeUnits = game.getPresentState().nodes['hegemony_home']!.fleet;
    expect(
      game.dispatchFleet(
        'hegemony_home',
        'fortified_minor',
        homeUnits.map((u) => u.id),
      ).ok,
    ).toBe(true);

    // Turn 1 -> Turn 2: Attacker power 40 vs Defender 43 (35 static + 8 militia).
    // Defender holds! rawAttackerDamage = 20, staticMitigation = 17, fleetDamage = 3 -> militia survives damaged!
    // perTurret = round(35/2) = 18; destroyedTurrets = floor(20 / (18 * 1.15)) = floor(20 / 20.7) = 0 -> wait:
    // Let's test both: first check if 40 damages militia (`fleetDamage = 3`), OR boost attacker to 42?
    // Wait: 42 < 43 so defender still holds, rawAttackerDamage = 21 -> floor(21 / 20.7) = 1 turret destroyed!
    game.advanceTurn();
    const t1Battle = game.getTurnRecord(1)!.battles[0]!;
    expect(t1Battle.winner).toBe('minor');
    expect(t1Battle.survivingDefenders.length).toBe(1);
    const damagedMilitiaAfterT1 = game
      .getPresentState()
      .nodes['fortified_minor']!.fleet[0]!;
    expect(damagedMilitiaAfterT1.hpRatio).toBeLessThan(1);
    expect(damagedMilitiaAfterT1.power).toBeLessThan(8);

    // Wait 1 uncontested turn (Turn 2 -> Turn 3): militia repairs +0.35!
    const hpAfterT1 = damagedMilitiaAfterT1.hpRatio!;
    game.advanceTurn();
    const militiaAfterT2 = game
      .getPresentState()
      .nodes['fortified_minor']!.fleet[0]!;
    expect(militiaAfterT2.hpRatio ?? 1).toBeGreaterThan(hpAfterT1);
    expect(militiaAfterT2.power).toBeGreaterThanOrEqual(damagedMilitiaAfterT1.power);

    // Now test orbital turret knockout via auto-resolve:
    // Attacker with 42 power (cruiser 28 + militia 8? No, cruiser 28 + 14? Let's use cruiser 28 + raider 13 = 41, or 1 cruiser + 2 militia = 44 vs Tier 2 (35) + 1 frigate (12) = 47).
    const turretConfig: StrategicConfig = {
      ...attritionConfig,
      minorUpgradeIntervalTurns: 10,
      nodes: [
        {
          id: 'hegemony_home',
          name: 'Hegemony Prime',
          owner: 'player',
          isHomeworld: true,
          defenseTier: 2,
          alloyIncome: 0,
          chronoIncome: 0,
          initialFleet: ['cruiser', 'militia', 'militia'], // 28 + 8 + 8 = 44
          neighbors: ['fortified_minor'],
        },
        {
          id: 'fortified_minor',
          name: 'Bastion Two',
          owner: 'minor',
          defenseTier: 2, // 35 static
          alloyIncome: 0,
          chronoIncome: 0,
          initialFleet: ['frigate'], // +12 = 47 > 44 -> defender holds!
          neighbors: ['hegemony_home'],
        },
      ],
    };
    const turretGame = createStrategicGame({ seed: 7202, config: turretConfig });
    const tFleet = turretGame.getPresentState().nodes['hegemony_home']!.fleet;
    expect(
      turretGame.dispatchFleet(
        'hegemony_home',
        'fortified_minor',
        tFleet.map((u) => u.id),
      ).ok,
    ).toBe(true);
    turretGame.advanceTurn(); // -> Turn 2

    const battle = turretGame.getTurnRecord(1)!.battles[0]!;
    expect(battle.winner).toBe('minor');
    // rawAttackerDamage = floor(44 * 0.5) = 22 >= 18 * 1.15 (20.7) -> 1 turret destroyed!
    expect(battle.survivingDefenderTurrets).toBe(1);
    const minorAfterT1 = turretGame.getPresentState().nodes['fortified_minor']!;
    expect(minorAfterT1.activeTurrets).toBe(1);
    expect(getNodeEffectiveStaticPower(minorAfterT1, turretConfig)).toBe(18);

    // Wait 1 uncontested turn (Turn 2 -> Turn 3): activeTurrets recovers +1 back to 2 (35 static power)!
    turretGame.advanceTurn();
    const minorAfterT2 = turretGame.getPresentState().nodes['fortified_minor']!;
    expect(minorAfterT2.activeTurrets).toBe(2);
    expect(getNodeEffectiveStaticPower(minorAfterT2, turretConfig)).toBe(35);
  });

  it('persists TacticalOutcomeOverride unitHpRatios and survivingTurretCount and recovers over subsequent uncontested turns', () => {
    const tacConfig: StrategicConfig = {
      ...SANDBOX_SIX_NODE_CONFIG,
      startingAlloy: 0,
      startingMetal: 0,
      startingCrystal: 0,
      startingRivalAlloy: 0,
      startingRivalMetal: 0,
      startingRivalCrystal: 0,
      passiveShipRepairPerTurn: 0.35,
      nodes: [
        {
          id: 'hegemony_home',
          name: 'Hegemony Prime',
          owner: 'player',
          isHomeworld: true,
          defenseTier: 2, // 35 static power, 2 turrets
          alloyIncome: 0,
          chronoIncome: 0,
          initialFleet: ['cruiser'], // 28 power
          neighbors: ['rival_outpost'],
        },
        {
          id: 'rival_outpost',
          name: 'Rival Outpost',
          owner: 'rival',
          isHomeworld: true,
          defenseTier: 2,
          alloyIncome: 0,
          chronoIncome: 0,
          initialFleet: ['dreadnought', 'frigate'], // 72 >= ceil((35+28)*1.15)=73? Let's make 1 dread + 1 cruiser = 88!
          neighbors: ['hegemony_home'],
        },
      ],
    };
    tacConfig.nodes[1]!.initialFleet = ['dreadnought', 'cruiser'];

    const game = createStrategicGame({ seed: 7301, config: tacConfig });
    const cruiser = game.getPresentState().nodes['hegemony_home']!.fleet[0]!;

    // Begin Turn 1 resolution: Rival attacks hegemony_home -> pauses for tactical decision.
    const step1 = game.beginTurnResolution();
    expect(step1.ok).toBe(true);
    if (!step1.ok || step1.status !== 'awaiting_battle') {
      throw new Error('Expected awaiting_battle');
    }
    expect(step1.battle.nodeId).toBe('hegemony_home');

    // Player defends tactically: wins with cruiser surviving at 0.45 HP ratio and 1 of 2 turrets left!
    const resolved = game.resolvePendingTurnBattle({
      winner: 'player',
      survivingPlayerUnitIds: [cruiser.id],
      survivingEnemyUnitIds: [],
      unitHpRatios: { [cruiser.id]: 0.45 },
      survivingTurretCount: 1,
    });
    expect(resolved.ok).toBe(true);

    // Immediately on Turn 2 (contested Turn 1, so no Turn 1 repair):
    const homeT2 = game.getPresentState().nodes['hegemony_home']!;
    const cruiserT2 = homeT2.fleet.find((u) => u.id === cruiser.id)!;
    expect(cruiserT2.hpRatio).toBe(0.45);
    expect(cruiserT2.power).toBe(Math.round(28 * 0.45)); // 13
    expect(homeT2.activeTurrets).toBe(1);
    expect(getNodeEffectiveStaticPower(homeT2, tacConfig)).toBe(18);

    // Uncontested Turn 2 -> Turn 3: cruiser repairs 0.45 + 0.35 = 0.80 (power = round(28 * 0.8) = 22),
    // and turret recovers +1 back to 2 (35 static power)!
    game.advanceTurn();
    const homeT3 = game.getPresentState().nodes['hegemony_home']!;
    const cruiserT3 = homeT3.fleet.find((u) => u.id === cruiser.id)!;
    expect(cruiserT3.hpRatio).toBe(0.8);
    expect(cruiserT3.power).toBe(Math.round(28 * 0.8)); // 22
    expect(homeT3.activeTurrets).toBe(2);
    expect(getNodeEffectiveStaticPower(homeT3, tacConfig)).toBe(35);

    // Uncontested Turn 3 -> Turn 4: cruiser repairs 0.80 + 0.35 >= 1 -> hpRatio cleared, full 28 power!
    game.advanceTurn();
    const homeT4 = game.getPresentState().nodes['hegemony_home']!;
    const cruiserT4 = homeT4.fleet.find((u) => u.id === cruiser.id)!;
    expect(cruiserT4.hpRatio).toBeUndefined();
    expect(cruiserT4.power).toBe(28);
  });
});
