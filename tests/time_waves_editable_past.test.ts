import { describe, expect, it } from 'vitest';
import {
  DEFAULT_STRATEGIC_CONFIG,
  SANDBOX_SIX_NODE_CONFIG,
} from '../data/strategicConfig';
import { hashSpatialTemporalSeed } from '../src/sim/rng';
import { createStrategicGame } from '../src/sim/strategic/index';

describe('Phase 4: Editable Mutable Past & Discrete-Turn Time Waves', () => {
  it('Example 1: queues retroactive Dreadnought production at T-3 using T-3 Alloy + Present Chrono and delivers via Time Wave', () => {
    const game = createStrategicGame({
      seed: 1001,
      config: {
        ...SANDBOX_SIX_NODE_CONFIG,
        startingAlloy: 100,
        startingChronoCharge: 60,
        waveSpeedTurnsPerRound: 3,
      },
    });

    // Advance to Turn 5 without spending Turn 2's Alloy.
    while (game.getCurrentTurn() < 5 && game.getMatchStatus() === 'ongoing') {
      game.advanceTurn();
    }
    expect(game.getCurrentTurn()).toBe(5);

    const chronoBefore = game.getPresentState().chronoCharge;
    const t2AlloyBefore = game.getTurnPlanningState(2).alloy;
    expect(t2AlloyBefore).toBeGreaterThanOrEqual(90);

    // Scrub to Turn 2 (T-3) and queue a 3-turn Dreadnought (90A at T2 + Present Chrono).
    const editRes = game.issueHistoricalCommand(2, {
      type: 'produce_unit',
      nodeId: 'hegemony_home',
      archetype: 'dreadnought',
    });
    expect(editRes.ok).toBe(true);
    if (!editRes.ok) return;

    // Present paid Chrono immediately, but does NOT have the Dreadnought yet because the wave is at Turn 2!
    expect(game.getPresentState().chronoCharge).toBe(
      chronoBefore - editRes.chronoCost,
    );
    expect(
      game
        .getPresentState()
        .nodes['hegemony_home']!.fleet.some((u) => u.archetype === 'dreadnought'),
    ).toBe(false);
    expect(game.getTurnPlanningState(2).alloy).toBe(t2AlloyBefore - 90);
    expect(game.getActiveTimeWaves()).toHaveLength(1);
    expect(game.getActiveTimeWaves()[0]!.currentCrestTurn).toBe(2);
    expect(game.getActiveTimeWaves()[0]!.etaTurns).toBe(2);

    // Optimistic wave projection at Turn 4 already shows the Dreadnought with 1T remaining!
    const projectedT4Queue =
      game.getTurnPlanningState(4).nodes['hegemony_home']!.productionQueue;
    expect(projectedT4Queue).toHaveLength(1);
    expect(projectedT4Queue[0]!.archetype).toBe('dreadnought');
    expect(projectedT4Queue[0]!.turnsRemaining).toBe(1);

    // End Turn 1 (Present: T5 -> T6; Wave: T2 -> T5): still 1 turn behind Present!
    game.advanceTurn();
    expect(game.getCurrentTurn()).toBe(6);
    expect(game.getActiveTimeWaves()).toHaveLength(1);
    expect(game.getActiveTimeWaves()[0]!.currentCrestTurn).toBe(5);
    expect(
      game
        .getPresentState()
        .nodes['hegemony_home']!.fleet.some((u) => u.archetype === 'dreadnought'),
    ).toBe(false);

    // End Turn 2 (Present: T6 -> T7; Wave: T5 -> T7 === Present): WAVE IMPACT!
    game.advanceTurn();
    expect(game.getCurrentTurn()).toBe(7);
    expect(game.getActiveTimeWaves()).toHaveLength(0);
    const dread = game
      .getPresentState()
      .nodes['hegemony_home']!.fleet.find((u) => u.archetype === 'dreadnought');
    expect(dread).toBeDefined();
    // Era-native unit built retroactively has zero Chronal Drift!
    expect(dread!.projectedFromTurn).toBeUndefined();
    expect(dread!.chronalDriftTurns).toBeUndefined();
    expect(dread!.power).toBe(60);
  });

  it('Example 2: plots simultaneous multi-turn chain (T-4 Frigate -> T-2 capture Planet B -> T-1 capture Planet C) & skips T-1 if T-2 fails', () => {
    const makeChainGame = () => {
      const g = createStrategicGame({
        seed: 2002,
        config: {
          ...SANDBOX_SIX_NODE_CONFIG,
          startingAlloy: 120,
          startingChronoCharge: 80,
          waveSpeedTurnsPerRound: 3,
        },
      });
      while (g.getCurrentTurn() < 6 && g.getMatchStatus() === 'ongoing') {
        g.advanceTurn();
      }
      return g;
    };

    // Case A: Chain succeeds across T2 -> T4 -> T5 and delivers both Planet B and Planet C on Wave Impact!
    const game = makeChainGame();
    expect(game.getCurrentTurn()).toBe(6);

    // 1. At T2 (T-4): queue a 1T Frigate (spawns unit_hist_1 by start of T3!).
    const buildT2 = game.issueHistoricalCommand(2, {
      type: 'produce_unit',
      nodeId: 'hegemony_home',
      archetype: 'frigate',
    });
    expect(buildT2.ok).toBe(true);

    // 2. Simultaneously on T6, scrub to T4 (T-2): optimistic projection already includes unit_hist_1 + 2 initial frigates (power 36 > 23)!
    const t4Plan = game.getTurnPlanningState(4);
    const t4HomeFleet = t4Plan.nodes['hegemony_home']!.fleet;
    expect(t4HomeFleet).toHaveLength(3);
    expect(t4HomeFleet.some((u) => u.id === 'unit_hist_1')).toBe(true);

    const attackPlanetB = game.issueHistoricalCommand(4, {
      type: 'dispatch_fleet',
      fromNodeId: 'hegemony_home',
      toNodeId: 'neutral_alpha',
      unitIds: t4HomeFleet.map((u) => u.id),
    });
    expect(attackPlanetB.ok).toBe(true);

    // 3. Simultaneously on T6, scrub to T5 (T-1): optimistic projection shows neutral_alpha captured!
    // Dispatch surviving fleet from neutral_alpha -> neutral_gamma (Planet C, T1 15 + Militia 8 = 23 < 24)!
    const t5Plan = game.getTurnPlanningState(5);
    expect(t5Plan.nodes['neutral_alpha']!.owner).toBe('player');
    const t5AlphaSurvivors = t5Plan.nodes['neutral_alpha']!.fleet;
    expect(t5AlphaSurvivors.length).toBeGreaterThanOrEqual(2);

    const attackPlanetC = game.issueHistoricalCommand(5, {
      type: 'dispatch_fleet',
      fromNodeId: 'neutral_alpha',
      toNodeId: 'neutral_gamma',
      unitIds: t5AlphaSurvivors.map((u) => u.id),
    });
    expect(attackPlanetC.ok).toBe(true);

    // Single carrier wave starts at T2 (ETA 2 turns). Present still owns neither planet yet!
    expect(game.getActiveTimeWaves()).toHaveLength(1);
    expect(game.getPresentState().nodes['neutral_alpha']!.owner).toBe('neutral');
    expect(game.getPresentState().nodes['neutral_gamma']!.owner).toBe('neutral');

    // End Turn 1 (T6 -> T7; Wave sweeps T2, T3, T4 -> Crest @ T5)
    game.advanceTurn();
    expect(game.getActiveTimeWaves()[0]!.currentCrestTurn).toBe(5);

    // End Turn 2 (T7 -> T8; Wave sweeps T5, T6, T7 -> Impacts T8!)
    game.advanceTurn();
    expect(game.getActiveTimeWaves()).toHaveLength(0);
    expect(game.getPresentState().nodes['neutral_alpha']!.owner).toBe('player');
    expect(game.getPresentState().nodes['neutral_gamma']!.owner).toBe('player');

    // Case B: If T4 tactical battle goes poorly and fails to capture neutral_alpha, T5's staged attack skips cleanly!
    const failedGame = makeChainGame();
    failedGame.issueHistoricalCommand(2, {
      type: 'produce_unit',
      nodeId: 'hegemony_home',
      archetype: 'frigate',
    });
    const fT4Fleet = failedGame
      .getTurnPlanningState(4)
      .nodes['hegemony_home']!.fleet.map((u) => u.id);
    failedGame.issueHistoricalCommand(4, {
      type: 'dispatch_fleet',
      fromNodeId: 'hegemony_home',
      toNodeId: 'neutral_alpha',
      unitIds: fT4Fleet,
    });
    const fT5Fleet = failedGame
      .getTurnPlanningState(5)
      .nodes['neutral_alpha']!.fleet.map((u) => u.id);
    failedGame.issueHistoricalCommand(5, {
      type: 'dispatch_fleet',
      fromNodeId: 'neutral_alpha',
      toNodeId: 'neutral_gamma',
      unitIds: fT5Fleet,
    });

    // Step End Turn 1 interactively: pauses on the new T4 Time Wave battle at neutral_alpha!
    const step1 = failedGame.beginTurnResolution();
    expect(step1.ok).toBe(true);
    if (!step1.ok || step1.status !== 'awaiting_battle') {
      throw new Error('Expected wave to pause on Turn 4 neutral_alpha battle');
    }
    expect(step1.battle.isWaveBattle).toBe(true);
    expect(step1.battle.turn).toBe(4);
    expect(step1.battle.nodeId).toBe('neutral_alpha');

    // Force a tactical DEFEAT on Turn 4!
    const afterT4Loss = failedGame.resolvePendingTurnBattle({
      winner: 'enemy',
      survivingPlayerUnitIds: [],
      survivingEnemyUnitIds: step1.battle.defenderUnits.map((u) => u.id),
      expectedAttackerIds: step1.battle.attackerUnits.map((u) => u.id).sort(),
      expectedDefenderIds: step1.battle.defenderUnits.map((u) => u.id).sort(),
      expectedDefenderTier: step1.battle.defenderTier,
    });
    expect(afterT4Loss.ok).toBe(true);

    // Advance next turn so the wave impacts Present: T5 order from neutral_alpha was skipped cleanly!
    failedGame.advanceTurn();
    expect(failedGame.getActiveTimeWaves()).toHaveLength(0);
    expect(failedGame.getPresentState().nodes['neutral_alpha']!.owner).toBe(
      'neutral',
    );
    expect(failedGame.getPresentState().nodes['neutral_gamma']!.owner).toBe(
      'neutral',
    );
    const impactRipple = failedGame.getLastWaveImpactRipple();
    expect(impactRipple).not.toBeNull();
    const skippedDispatches = impactRipple!.turnTraces.flatMap((tr) =>
      tr.disruptedCommands.filter((d) => d.commandType === 'dispatch_fleet'),
    );
    expect(skippedDispatches.length).toBeGreaterThanOrEqual(1);
  });

  it('Example 3: 0-hop chronoports rebuilt T-0 fleet at Homeworld to T1, marches to reinforce Planet B on T2, leaving T-0 defenseless across 3 wave turns', () => {
    // 4-node corridor: hegemony_home (Player HQ) <-> planet_b (Player) <-> staging_c (Neutral) <-> rival_home (Rival HQ).
    // Turn 1: Rival takes staging_c. Turn 2: Rival attacks planet_b and wipes out Player's Planet B fleet!
    // Player survives to Turn 7 (T-5 = Turn 2), rebuilds 2 Cruisers at hegemony_home, 0-hop chronoports them to T1 hegemony_home,
    // recovers during Turn 1, and dispatches them 1 hop onto planet_b on Turn 2 to turn the T2 catastrophe into a win!
    const example3Config = {
      ...DEFAULT_STRATEGIC_CONFIG,
      startingAlloy: 90,
      startingCrystal: 30,
      startingRivalAlloy: 0,
      startingChronoCharge: 180,
      waveSpeedTurnsPerRound: 3,
      nodes: [
        {
          id: 'hegemony_home',
          name: 'Hegemony Prime',
          owner: 'player' as const,
          isHomeworld: true,
          defenseTier: 4 as const,
          alloyIncome: 25,
          chronoIncome: 5,
          initialStructures: ['time_gate' as const],
          initialFleet: [] as ('frigate')[],
          neighbors: ['planet_b'],
        },
        {
          id: 'planet_b',
          name: 'Bastion Beta',
          owner: 'player' as const,
          isHomeworld: false,
          isChronoRelay: true,
          defenseTier: 1 as const, // Tier 1 (15) + 2 Frigates (24) = 39
          alloyIncome: 0,
          chronoIncome: 5,
          initialFleet: ['frigate', 'frigate'] as ('frigate')[],
          neighbors: ['hegemony_home', 'staging_c'],
        },
        {
          id: 'staging_c',
          name: 'Corridor C',
          owner: 'neutral' as const,
          isHomeworld: false,
          defenseTier: 1 as const,
          alloyIncome: 0,
          chronoIncome: 0,
          initialFleet: ['militia'] as ('militia')[],
          neighbors: ['planet_b', 'rival_home'],
        },
        {
          id: 'rival_home',
          name: 'Directorate Core',
          owner: 'rival' as const,
          isHomeworld: true,
          defenseTier: 2 as const,
          alloyIncome: 0,
          chronoIncome: 0,
          initialFleet: ['cruiser', 'cruiser', 'frigate'] as (
            | 'cruiser'
            | 'frigate'
          )[],
          neighbors: ['staging_c'],
        },
      ],
    };

    const game = createStrategicGame({ seed: 3003, config: example3Config });

    // Turn 1: Rival takes staging_c. Turn 2: Rival captures planet_b and destroys Player's 2 Frigates!
    game.advanceTurn(); // -> Turn 2
    game.advanceTurn(); // -> Turn 3
    expect(game.getPresentState().nodes['planet_b']!.owner).toBe('rival');
    expect(game.getTurnRecord(2)!.battles[0]!.winner).toBe('rival');

    // Player rebuilds 2 Heavy Cruisers at hegemony_home by Turn 7 (T-5 = Turn 2).
    expect(game.produceUnit('hegemony_home', 'cruiser').ok).toBe(true);
    expect(game.produceUnit('hegemony_home', 'cruiser').ok).toBe(true);
    while (game.getCurrentTurn() < 7 && game.getMatchStatus() === 'ongoing') {
      game.advanceTurn();
    }

    expect(game.getCurrentTurn()).toBe(7);
    const rebuiltFleet = game.getPresentState().nodes['hegemony_home']!.fleet;
    expect(rebuiltFleet).toHaveLength(2);

    // Direct cross-node jump from hegemony_home (T7) -> planet_b (T2) is rejected by Strict 0-Hop rule!
    const illegalCrossJump = game.launchTemporalJump({
      targetTurn: 2,
      targetNodeId: 'planet_b',
      unitIds: rebuiltFleet.map((u) => u.id),
    });
    expect(illegalCrossJump.ok).toBe(false);
    if (!illegalCrossJump.ok) {
      expect(illegalCrossJump.error).toBe('NOT_SAME_NODE_CHRONOPORT');
    }

    // 0-Hop Chronoport rebuilt fleet from hegemony_home (T7) -> hegemony_home (T1)!
    const jumpRes = game.launchTemporalJump({
      targetTurn: 1,
      targetNodeId: 'hegemony_home',
      unitIds: rebuiltFleet.map((u) => u.id),
    });
    expect(jumpRes.ok).toBe(true);
    if (!jumpRes.ok) return;
    expect(jumpRes.intervention.kind).toBe('reinforce');
    expect(jumpRes.wave.etaTurns).toBe(3);

    const jumpedIds = jumpRes.intervention.injectedUnits.map((u) => u.id);

    // Jump Arrival Recovery: cannot dispatch jumped units outward on Turn 1 itself!
    const blockedT1Move = game.issueHistoricalCommand(1, {
      type: 'dispatch_fleet',
      fromNodeId: 'hegemony_home',
      toNodeId: 'planet_b',
      unitIds: jumpedIds,
    });
    expect(blockedT1Move.ok).toBe(false);
    if (!blockedT1Move.ok) {
      expect(blockedT1Move.error).toBe('UNIT_ALREADY_MOVED');
    }

    // On Turn 2 (T-5), Jump Recovery has cleared -> dispatch them 1 hop onto friendly planet_b to reinforce the garrison!
    const reinforceT2 = game.issueHistoricalCommand(2, {
      type: 'dispatch_fleet',
      fromNodeId: 'hegemony_home',
      toNodeId: 'planet_b',
      unitIds: jumpedIds,
    });
    expect(reinforceT2.ok).toBe(true);
    expect(game.getTurnPlanningState(2).nodes['planet_b']!.fleet).toHaveLength(4);

    // IMMEDIATELY on Turn 7 (T-0): hegemony_home has 0 ships, and planet_b is STILL Rival-owned until the wave arrives!
    expect(game.getPresentState().nodes['hegemony_home']!.fleet).toHaveLength(0);
    expect(game.getPresentState().nodes['planet_b']!.owner).toBe('rival');

    // Wave propagates +3T/round across 3 End Turns: T1 -> T4 (on T8), T4 -> T7 (on T9), T7 -> T10 === Present (on T10)!
    game.advanceTurn(); // -> Turn 8 (Wave @ T4)
    expect(game.getActiveTimeWaves()[0]!.currentCrestTurn).toBe(4);
    expect(game.getPresentState().nodes['planet_b']!.owner).toBe('rival');

    game.advanceTurn(); // -> Turn 9 (Wave @ T7)
    expect(game.getActiveTimeWaves()[0]!.currentCrestTurn).toBe(7);

    game.advanceTurn(); // -> Turn 10 (Wave Impact!)
    expect(game.getActiveTimeWaves()).toHaveLength(0);

    const finalPresent = game.getPresentState();
    expect(finalPresent.nodes['planet_b']!.owner).toBe('player');
    const allPlayerUnits = finalPresent.nodeOrder.flatMap(
      (id) => finalPresent.nodes[id]!.fleet.filter((u) => u.owner === 'player'),
    );
    const uniqueIds = new Set(allPlayerUnits.map((u) => u.id));
    expect(uniqueIds.size).toBe(allPlayerUnits.length);
    for (const orig of rebuiltFleet) {
      expect(uniqueIds.has(orig.id)).toBe(false);
      expect(uniqueIds.has(`${orig.id}@intervention_1`)).toBe(true);
    }
  });

  it('Homeworld Temporal Last Stand: enters Contested Collapse (blocking stall jumps) and survives when in-flight wave restores Homeworld', () => {
    const lastStandConfig = {
      ...DEFAULT_STRATEGIC_CONFIG,
      startingAlloy: 0,
      startingRivalAlloy: 50,
      startingChronoCharge: 200,
      waveSpeedTurnsPerRound: 3,
      homeworldDefeatMode: 'wave_grace' as const,
      nodes: [
        {
          id: 'hegemony_home',
          name: 'Hegemony Prime',
          owner: 'player' as const,
          isHomeworld: true,
          defenseTier: 1 as const,
          alloyIncome: 0,
          chronoIncome: 0,
          initialStructures: ['time_gate' as const],
          initialFleet: ['dreadnought', 'dreadnought'] as ('dreadnought')[],
          neighbors: ['relay_mid'],
        },
        {
          id: 'relay_mid',
          name: 'Midway Relay',
          owner: 'neutral' as const,
          isChronoRelay: false,
          defenseTier: 1 as const,
          alloyIncome: 0,
          chronoIncome: 0,
          initialFleet: [] as ('militia')[],
          neighbors: ['hegemony_home', 'rival_home'],
        },
        {
          id: 'rival_home',
          name: 'Directorate Core',
          owner: 'rival' as const,
          isHomeworld: true,
          defenseTier: 2 as const,
          alloyIncome: 0,
          chronoIncome: 0,
          initialFleet: ['cruiser', 'cruiser', 'frigate'] as (
            | 'cruiser'
            | 'frigate'
          )[],
          neighbors: ['relay_mid'],
        },
      ],
    };

    const launchRescueWave = (g: ReturnType<typeof createStrategicGame>) => {
      const dreadIds = g
        .getPresentState()
        .nodes['hegemony_home']!.fleet.map((u) => u.id);
      // 0-hop chronoport Dreadnoughts to T1 hegemony_home, then dispatch to capture relay_mid on T2!
      const j = g.launchTemporalJump({
        targetTurn: 1,
        targetNodeId: 'hegemony_home',
        unitIds: dreadIds,
      });
      expect(j.ok).toBe(true);
      if (!j.ok) return;
      const attackMid = g.issueHistoricalCommand(2, {
        type: 'dispatch_fleet',
        fromNodeId: 'hegemony_home',
        toNodeId: 'relay_mid',
        unitIds: j.intervention.injectedUnits.map((u) => u.id),
      });
      expect(attackMid.ok).toBe(true);
    };

    const game = createStrategicGame({ seed: 4004, config: lastStandConfig });
    while (game.getCurrentTurn() < 5 && game.getMatchStatus() === 'ongoing') {
      game.advanceTurn();
    }
    expect(game.getCurrentTurn()).toBe(5);
    expect(game.getPresentState().nodes['relay_mid']!.owner).toBe('rival');

    launchRescueWave(game);

    // End Turn 5 -> Turn 6: Rival captures stripped hegemony_home on Turn 5!
    // Wave advances T1 -> T4 -> Player enters CONTESTED COLLAPSE instead of immediate defeat!
    game.advanceTurn();
    expect(game.getCurrentTurn()).toBe(6);
    expect(game.getPresentState().nodes['hegemony_home']!.owner).toBe('rival');
    expect(game.getMatchStatus()).toBe('ongoing');
    expect(game.isInContestedCollapse()).toBe(true);

    // Anti-stall guardrail: Temporal Core is OFFLINE while Homeworld is occupied!
    const illegalStallEdit = game.issueHistoricalCommand(2, {
      type: 'produce_unit',
      nodeId: 'hegemony_home',
      archetype: 'frigate',
    });
    expect(illegalStallEdit.ok).toBe(false);
    if (!illegalStallEdit.ok) {
      expect(illegalStallEdit.error).toBe('TEMPORAL_CORE_OFFLINE');
    }

    // End Turn 6 -> Turn 7: Wave advances T4 -> T7 === Present, restoring hegemony_home & relay_mid!
    game.advanceTurn();
    expect(game.getCurrentTurn()).toBe(7);
    expect(game.getActiveTimeWaves()).toHaveLength(0);
    expect(game.isInContestedCollapse()).toBe(false);
    expect(game.getMatchStatus()).toBe('ongoing');
    expect(game.getPresentState().nodes['hegemony_home']!.owner).toBe('player');
    expect(game.getPresentState().nodes['relay_mid']!.owner).toBe('player');

    // Contrast: `homeworldDefeatMode: 'immediate'` ends the match immediately on Turn 5!
    const immediateGame = createStrategicGame({
      seed: 4004,
      config: { ...lastStandConfig, homeworldDefeatMode: 'immediate' },
    });
    while (
      immediateGame.getCurrentTurn() < 5 &&
      immediateGame.getMatchStatus() === 'ongoing'
    ) {
      immediateGame.advanceTurn();
    }
    launchRescueWave(immediateGame);
    immediateGame.advanceTurn();
    expect(immediateGame.getMatchStatus()).toBe('player_defeat');
  });

  it('ticks Chronal Drift (-10%/turn) on anachronistic jumpers outside Relays, buffers at Relays, and Recalls Forward without duplication', () => {
    const game = createStrategicGame({
      seed: 5005,
      config: {
        ...SANDBOX_SIX_NODE_CONFIG,
        startingAlloy: 200,
        startingChronoCharge: 150,
        waveSpeedTurnsPerRound: 3,
      },
    });

    // Build Dreadnought (finishes Turn 4), capture non-relay `neutral_alpha` on Turn 5, then 0-hop chronoport down `neutral_alpha` on Turn 6!
    expect(game.produceUnit('hegemony_home', 'dreadnought').ok).toBe(true);
    while (game.getCurrentTurn() < 4 && game.getMatchStatus() === 'ongoing') {
      game.advanceTurn();
    }
    const dread = game
      .getPresentState()
      .nodes['hegemony_home']!.fleet.find((u) => u.archetype === 'dreadnought')!;
    expect(
      game.dispatchFleet('hegemony_home', 'neutral_alpha', [dread.id]).ok,
    ).toBe(true);
    game.advanceTurn(); // -> Turn 5 (captures neutral_alpha)
    game.advanceTurn(); // -> Turn 6 (Dreadnought idle at neutral_alpha)

    // 0-Hop Chronoport Dreadnought from Turn 6 `neutral_alpha` -> Turn 1 `neutral_alpha` (non-relay in sandbox config).
    const jump = game.launchTemporalJump({
      targetTurn: 1,
      targetNodeId: 'neutral_alpha',
      unitIds: [dread.id],
    });
    expect(jump.ok).toBe(true);
    if (!jump.ok) return;
    const jumpedId = jump.intervention.injectedUnits[0]!.id;

    // Advance 1 round (T6 -> T7; Wave sweeps T1, T2, T3 -> Crest @ T4):
    // Dreadnought lived T1, T2, T3 outside a Relay -> 3 stacks of Chronal Drift (-30% => 60 * 0.7 = 42 power)!
    game.advanceTurn();
    const t4Plan = game.getTurnPlanningState(4);
    const driftedDread = t4Plan.nodes['neutral_alpha']!.fleet.find(
      (u) => u.id === jumpedId,
    )!;
    expect(driftedDread.chronalDriftTurns).toBe(3);
    expect(driftedDread.power).toBe(42);

    // On Turn 4, capture adjacent Chrono Relay `neutral_gamma` with the Dreadnought (42 > 23)!
    const moveToRelay = game.issueHistoricalCommand(4, {
      type: 'dispatch_fleet',
      fromNodeId: 'neutral_alpha',
      toNodeId: 'neutral_gamma',
      unitIds: [jumpedId],
    });
    expect(moveToRelay.ok).toBe(true);

    // Recall it forward from Turn 5 Chrono Relay `neutral_gamma` directly back to Present (Turn 7)!
    const recallRes = game.recallUnitsToPresent(5, 'neutral_gamma', [jumpedId]);
    expect(recallRes.ok).toBe(true);
    if (!recallRes.ok) return;

    const presentUnitsT7 = game.getPresentState().nodeOrder.flatMap(
      (id) => game.getPresentState().nodes[id]!.fleet,
    );
    const recalledNow = presentUnitsT7.find((u) => u.id === jumpedId)!;
    expect(recalledNow).toBeDefined();
    expect(recalledNow.chronalDriftTurns).toBeUndefined();
    // Turn 4 capture of neutral_gamma left hpRatio < 1 (0.738 -> power 44 after drift clears).
    expect(recalledNow.hpRatio).toBeLessThan(1);
    expect(recalledNow.power).toBe(44);

    let safety = 0;
    while (
      game.getActiveTimeWaves().length > 0 &&
      game.getMatchStatus() === 'ongoing' &&
      safety < 10
    ) {
      game.advanceTurn();
      safety += 1;
    }
    const finalUnits = game.getPresentState().nodeOrder.flatMap(
      (id) => game.getPresentState().nodes[id]!.fleet,
    );
    const matchingFinal = finalUnits.filter((u) => u.id === jumpedId);
    expect(matchingFinal).toHaveLength(1);
    // After settling 1 uncontested turn in Present, passive repair restores full 60 power.
    expect(matchingFinal[0]!.hpRatio).toBeUndefined();
    expect(matchingFinal[0]!.power).toBe(60);
  });

  it('expands faction Temporal Reach from 8T to 12T via Deep-Time Chronoscope and preserves spatial-temporal RNG locality', () => {
    const game = createStrategicGame({
      seed: 6006,
      config: {
        ...SANDBOX_SIX_NODE_CONFIG,
        startingAlloy: 200,
        startingChronoCharge: 100,
        eventHorizonTurns: 8,
        maxCrystallizationHorizon: 12,
        nodes: SANDBOX_SIX_NODE_CONFIG.nodes.map((n) =>
          n.id === 'neutral_alpha' ? { ...n, isChronoRelay: true } : n,
        ),
      },
    });

    // Capture Chrono Relay `neutral_alpha` early.
    game.produceUnit('hegemony_home', 'cruiser');
    while (game.getCurrentTurn() < 4 && game.getMatchStatus() === 'ongoing') {
      game.advanceTurn();
    }
    const homeFleet = game.getPresentState().nodes['hegemony_home']!.fleet;
    game.dispatchFleet(
      'hegemony_home',
      'neutral_alpha',
      homeFleet.map((u) => u.id),
    );
    while (game.getCurrentTurn() < 11 && game.getMatchStatus() === 'ongoing') {
      game.advanceTurn();
    }

    // On Turn 11: Turn 1 is 10 turns back (> baseline 8T reach, <= 12T max crystallization cap).
    expect(game.getCurrentTurn()).toBe(11);
    expect(game.getPlayerTemporalReach()).toBe(8);
    expect(game.isTurnCrystallized(1)).toBe(false);
    expect(game.isTurnMutable(1)).toBe(false);

    const blockedDeepEdit = game.issueHistoricalCommand(1, {
      type: 'produce_unit',
      nodeId: 'hegemony_home',
      archetype: 'frigate',
    });
    expect(blockedDeepEdit.ok).toBe(false);
    if (!blockedDeepEdit.ok) {
      expect(blockedDeepEdit.error).toBe('PAST_EVENT_HORIZON');
    }

    // Build a Deep-Time Chronoscope at Chrono Relay `neutral_alpha` -> expands reach 8T -> 12T!
    const upgrade = game.upgradeChronoscope('neutral_alpha');
    expect(upgrade.ok).toBe(true);
    if (!upgrade.ok) return;
    expect(upgrade.newReach).toBe(12);
    expect(game.isTurnMutable(1)).toBe(true);

    // Now Turn 1 (10 turns back!) IS commandable!
    const deepEdit = game.issueHistoricalCommand(1, {
      type: 'produce_unit',
      nodeId: 'hegemony_home',
      archetype: 'frigate',
    });
    expect(deepEdit.ok).toBe(true);

    // Verify spatial-temporal RNG hashing depends purely on (baseSeed, turn, scopeKey).
    const s1 = hashSpatialTemporalSeed(6006, 4, 'battle:minor_citadel');
    const s2 = hashSpatialTemporalSeed(6006, 4, 'battle:minor_citadel');
    const sOther = hashSpatialTemporalSeed(6006, 4, 'battle:minor_bastion');
    expect(s1).toBe(s2);
    expect(s1).not.toBe(sOther);
  });

  it('Playtest Regression: blocks T5 murderball at Relay Alpha from bypassing Nexus Gamma to jump onto T4 Forge Epsilon, and enforces Jump Arrival Recovery', () => {
    const game = createStrategicGame({
      seed: 7007,
      config: {
        ...DEFAULT_STRATEGIC_CONFIG,
        startingAlloy: 200,
        startingCrystal: 60,
        startingChronoCharge: 200,
      },
    });

    // Capture Relay Alpha (`neutral_alpha`) early, build a Time Gate there, and mass a murderball by Turn 5.
    const initialHomeUnits = game
      .getPresentState()
      .nodes['hegemony_home']!.fleet.map((u) => u.id);
    expect(
      game.dispatchFleet('hegemony_home', 'neutral_alpha', initialHomeUnits).ok,
    ).toBe(true);
    game.produceUnit('hegemony_home', 'cruiser');
    game.produceUnit('hegemony_home', 'frigate');
    game.advanceTurn(); // -> Turn 2 (Relay Alpha captured)
    expect(game.queueStructureProduction('neutral_alpha', 'time_gate').ok).toBe(
      true,
    );
    while (game.getCurrentTurn() < 4 && game.getMatchStatus() === 'ongoing') {
      game.advanceTurn();
    }
    const homeUnits = game
      .getPresentState()
      .nodes['hegemony_home']!.fleet.map((u) => u.id);
    expect(
      game.dispatchFleet('hegemony_home', 'neutral_alpha', homeUnits).ok,
    ).toBe(true);
    game.advanceTurn(); // -> Turn 5 (Relay Alpha has Time Gate + murderball!)

    expect(game.getCurrentTurn()).toBe(5);
    const alphaFleet = game.getPresentState().nodes['neutral_alpha']!.fleet;
    expect(alphaFleet.length).toBeGreaterThan(0);
    const murderballIds = alphaFleet.map((u) => u.id);

    // 1. Attempting to jump T5 Relay Alpha murderball to T4 Forge Epsilon (`rival_epsilon`, 2 hops away) MUST fail!
    const bypassToForge = game.launchTemporalJump({
      targetTurn: 4,
      targetNodeId: 'rival_epsilon',
      unitIds: murderballIds,
    });
    expect(bypassToForge.ok).toBe(false);
    if (!bypassToForge.ok) {
      expect(bypassToForge.error).toBe('NOT_SAME_NODE_CHRONOPORT');
    }

    // 2. Even 1-hop cross-node jump from Relay Alpha to adjacent Nexus Gamma (`neutral_gamma`) MUST fail under Strict 0-Hop!
    const bypassToNexus = game.launchTemporalJump({
      targetTurn: 4,
      targetNodeId: 'neutral_gamma',
      unitIds: murderballIds,
    });
    expect(bypassToNexus.ok).toBe(false);
    if (!bypassToNexus.ok) {
      expect(bypassToNexus.error).toBe('NOT_SAME_NODE_CHRONOPORT');
    }

    // 3. UI eligibility filter (`zeroHopOnly: true`) must NOT list Forge Epsilon or Nexus Gamma as valid jump targets on Turn 4!
    const eligibleT4 = game.getEligibleInterventionTargets(4, {
      includeFriendlyNodes: true,
      zeroHopOnly: true,
    });
    expect(eligibleT4.some((t) => t.nodeId === 'rival_epsilon')).toBe(false);
    expect(eligibleT4.some((t) => t.nodeId === 'neutral_gamma')).toBe(false);
    expect(
      eligibleT4.find((t) => t.nodeId === 'neutral_alpha')
        ?.hasSameNodePresentUnits,
    ).toBe(true);

    // 4. Same-node 0-hop chronoport to T4 Relay Alpha (`neutral_alpha`) succeeds,
    //    AND enforces Jump Arrival Recovery (`movedThisTurn = true`) on Turn 4 so it cannot march out on Turn 4!
    const validZeroHop = game.launchTemporalJump({
      targetTurn: 4,
      targetNodeId: 'neutral_alpha',
      unitIds: murderballIds,
    });
    expect(validZeroHop.ok).toBe(true);
    if (!validZeroHop.ok) return;

    // Note: on Turn 4, Relay Alpha wasn't even player-owned at start of Turn 4 (captured at end of Turn 4),
    // AND even if chronoported to a friendly node (e.g. hegemony_home T3 -> T2), Jump Recovery blocks same-turn outward dispatch!
    expect(
      validZeroHop.intervention.injectedUnits.every((u) => u.movedThisTurn),
    ).toBe(true);
  });
});
