import { describe, expect, it } from 'vitest';
import {
  DEFAULT_STRATEGIC_CONFIG,
  DEFAULT_STRUCTURES,
} from '../data/strategicConfig';
import { createStrategicGame } from '../src/sim/strategic/index';

describe('Phase V2-1: Dual-Resource Economy, Structures & Rival AI v2', () => {
  it('initializes Metal, Crystal & Present-baseline Chronium and enforces Crystal costs on advanced ships', () => {
    const game = createStrategicGame({ seed: 1001 });
    const s1 = game.getPresentState();

    expect(s1.metal).toBe(60);
    expect(s1.alloy).toBe(60);
    expect(s1.crystal).toBe(24);
    expect(s1.rivalMetal).toBe(60);
    expect(s1.rivalAlloy).toBe(60);
    expect(s1.rivalCrystal).toBe(24);
    expect(s1.chronium).toBe(18);
    expect(s1.chronoCharge).toBe(18);

    const home = s1.nodes['hegemony_home']!;
    expect(home.metalIncome).toBe(20);
    expect(home.crystalIncome).toBe(8);
    expect(home.chronoIncome).toBe(0);
    expect(home.isChronoRelay).toBe(false);
    expect(home.structures).toEqual([]);

    // Cruiser costs 42M / 14C -> succeeds, leaving 18M / 10C.
    const cruiserRes = game.produceUnit('hegemony_home', 'cruiser');
    expect(cruiserRes.ok).toBe(true);
    expect(game.getPresentState().metal).toBe(18);
    expect(game.getPresentState().alloy).toBe(18);
    expect(game.getPresentState().crystal).toBe(10);

    // Advance 2 turns -> +40M, +16C per turn -> Turn 3 has plenty of Metal (98M) and Crystal (42C).
    // Verify Dreadnought (80M / 32C) fails if Crystal < 32C.
    const lowCrystalGame = createStrategicGame({
      seed: 1002,
      config: {
        ...DEFAULT_STRATEGIC_CONFIG,
        startingMetal: 120,
        startingCrystal: 20,
      },
    });
    const dreadFail = lowCrystalGame.produceUnit('hegemony_home', 'dreadnought');
    expect(dreadFail.ok).toBe(false);
    if (!dreadFail.ok) {
      expect(dreadFail.error).toBe('INSUFFICIENT_CRYSTAL');
    }

    // Advance 1 turn in lowCrystalGame (+20M / +8C -> 28C, still < 32C), then another (+8C -> 36C >= 32C).
    lowCrystalGame.advanceTurn();
    expect(
      lowCrystalGame.produceUnit('hegemony_home', 'dreadnought').ok,
    ).toBe(false);
    lowCrystalGame.advanceTurn();
    const dreadOk = lowCrystalGame.produceUnit('hegemony_home', 'dreadnought');
    expect(dreadOk.ok).toBe(true);
    expect(lowCrystalGame.getPresentState().crystal).toBe(4);
  });

  it('queues structures in unified FIFO queue, enforces requiresTimeGate & maxPerNode, and caps Orbital Defense at Tier 4', () => {
    const game = createStrategicGame({
      seed: 2002,
      config: {
        ...DEFAULT_STRATEGIC_CONFIG,
        startingMetal: 500,
        startingCrystal: 500,
        startingRivalMetal: 0,
        startingRivalCrystal: 0,
        maxProductionQueuePerNode: 5,
        nodes: DEFAULT_STRATEGIC_CONFIG.nodes.map((n) =>
          n.id === 'hegemony_home'
            ? {
                ...n,
                initialFleet: [
                  'dreadnought',
                  'dreadnought',
                  'dreadnought',
                ] as ('dreadnought')[],
              }
            : n,
        ),
      },
    });

    // Chronoscope & Chronium Spire require Time Gate first.
    const scopeFail = game.queueStructureProduction(
      'hegemony_home',
      'chronoscope',
    );
    expect(scopeFail.ok).toBe(false);
    if (!scopeFail.ok) {
      expect(scopeFail.error).toBe('TIME_GATE_REQUIRED');
    }
    const spireFail = game.queueStructureProduction(
      'hegemony_home',
      'chronium_spire',
    );
    expect(spireFail.ok).toBe(false);
    if (!spireFail.ok) {
      expect(spireFail.error).toBe('TIME_GATE_REQUIRED');
    }

    // Queue Metal Extractor (1T, +8M) and Crystal Refinery (2T, +6C) FIFO.
    expect(
      game.queueStructureProduction('hegemony_home', 'metal_extractor').ok,
    ).toBe(true);
    expect(
      game.queueStructureProduction('hegemony_home', 'crystal_refinery').ok,
    ).toBe(true);
    // Max 2 Metal Extractors per node (1 built/queued + 1 more allowed, 3rd rejected).
    expect(
      game.queueStructureProduction('hegemony_home', 'metal_extractor').ok,
    ).toBe(true);
    const thirdExtractor = game.queueStructureProduction(
      'hegemony_home',
      'metal_extractor',
    );
    expect(thirdExtractor.ok).toBe(false);
    if (!thirdExtractor.ok) {
      expect(thirdExtractor.error).toBe('STRUCTURE_LIMIT_REACHED');
    }

    // Turn 1 -> 2: first Metal Extractor finishes (+8M income immediately for Turn 1 end!).
    game.advanceTurn();
    let home = game.getPresentState().nodes['hegemony_home']!;
    expect(home.structures).toEqual(['metal_extractor']);
    expect(home.metalIncome).toBe(28);
    expect(home.alloyIncome).toBe(28);
    expect(home.crystalIncome).toBe(8);

    // Turns 2 -> 3 -> 4: Crystal Refinery (2T) finishes -> +6C income!
    game.advanceTurn();
    game.advanceTurn();
    home = game.getPresentState().nodes['hegemony_home']!;
    expect(home.structures).toEqual(['metal_extractor', 'crystal_refinery']);
    expect(home.crystalIncome).toBe(14);

    // Turn 4 -> 5: second Metal Extractor (1T) finishes -> +36M income!
    game.advanceTurn();
    home = game.getPresentState().nodes['hegemony_home']!;
    expect(home.metalIncome).toBe(36);

    // Queue Time Gate (2T, max 1 per node) -> queuing a 2nd Time Gate fails.
    expect(game.queueStructureProduction('hegemony_home', 'time_gate').ok).toBe(
      true,
    );
    const secondGate = game.queueStructureProduction(
      'hegemony_home',
      'time_gate',
    );
    expect(secondGate.ok).toBe(false);
    if (!secondGate.ok) {
      expect(secondGate.error).toBe('STRUCTURE_LIMIT_REACHED');
    }

    game.advanceTurn();
    game.advanceTurn();
    home = game.getPresentState().nodes['hegemony_home']!;
    expect(home.isChronoRelay).toBe(true);

    // Now Chronoscope (2T) & Chronium Spire (3T) are unlocked!
    expect(
      game.queueStructureProduction('hegemony_home', 'chronoscope').ok,
    ).toBe(true);
    expect(
      game.queueStructureProduction('hegemony_home', 'chronium_spire').ok,
    ).toBe(true);

    // Advance 2 turns -> Chronoscope finishes, expanding Temporal Reach 8 -> 12.
    game.advanceTurn();
    game.advanceTurn();
    expect(game.getPresentState().nodes['hegemony_home']!.hasChronoscope).toBe(
      true,
    );
    expect(game.getPlayerTemporalReach()).toBe(12);

    // Advance 3 turns -> Chronium Spire finishes; Chronium gain jumps from +5/T to +7/T!
    game.advanceTurn();
    game.advanceTurn();
    const preSpireChronium = game.getPresentState().chronium;
    game.advanceTurn(); // Spire completes & pays +7 Chronium (5 base + 2 spire)!
    expect(game.getPresentState().nodes['hegemony_home']!.structures).toContain(
      'chronium_spire',
    );
    expect(game.getPresentState().chronium).toBe(preSpireChronium + 7);

    // Orbital Defense caps defenseTier at maxDefenseTier = 4 (homeworld starts at T2, +3 Orbital Defenses -> capped at 4).
    for (let i = 0; i < 3; i += 1) {
      expect(
        game.queueStructureProduction('hegemony_home', 'orbital_defense').ok,
      ).toBe(true);
    }
    const fourthDefense = game.queueStructureProduction(
      'hegemony_home',
      'orbital_defense',
    );
    expect(fourthDefense.ok).toBe(false);
    if (!fourthDefense.ok) {
      expect(fourthDefense.error).toBe('STRUCTURE_LIMIT_REACHED');
    }
    for (let i = 0; i < 6; i += 1) {
      game.advanceTurn();
    }
    expect(game.getPresentState().nodes['hegemony_home']!.defenseTier).toBe(4);
  });

  it('refunds 100% Metal & Crystal on cancelProduction (Present and retroactive Time Wave)', () => {
    const game = createStrategicGame({
      seed: 3003,
      config: {
        ...DEFAULT_STRATEGIC_CONFIG,
        startingMetal: 200,
        startingCrystal: 100,
        startingChronium: 60,
        startingRivalMetal: 0,
        startingRivalCrystal: 0,
      },
    });

    // Present cancel refunds 100% Metal & Crystal.
    const startMetal = game.getPresentState().metal;
    const startCrystal = game.getPresentState().crystal;
    const gateRes = game.queueStructureProduction('hegemony_home', 'time_gate');
    expect(gateRes.ok).toBe(true);
    if (!gateRes.ok || !gateRes.job) return;
    expect(game.getPresentState().metal).toBe(
      startMetal - DEFAULT_STRUCTURES.time_gate.metalCost,
    );
    expect(game.getPresentState().crystal).toBe(
      startCrystal - DEFAULT_STRUCTURES.time_gate.crystalCost,
    );

    expect(game.cancelProduction('hegemony_home', gateRes.job.id).ok).toBe(true);
    expect(game.getPresentState().metal).toBe(startMetal);
    expect(game.getPresentState().crystal).toBe(startCrystal);

    // Advance to Turn 4, then retroactively queue a 1T Metal Extractor on Turn 2 via Time Wave.
    while (game.getCurrentTurn() < 4) {
      game.advanceTurn();
    }
    const t2MetalBefore = game.getTurnPlanningState(2).metal;
    const histCost = game.calculateHistoricalCommandCost(2, {
      type: 'produce_structure',
      nodeId: 'hegemony_home',
      structureId: 'metal_extractor',
    });
    expect(histCost.ok).toBe(true);
    if (!histCost.ok) return;
    expect(histCost.historicalAlloyCost).toBe(
      DEFAULT_STRUCTURES.metal_extractor.metalCost,
    );
    expect(histCost.historicalCrystalCost).toBe(0);

    const histBuild = game.issueHistoricalCommand(2, {
      type: 'produce_structure',
      nodeId: 'hegemony_home',
      structureId: 'metal_extractor',
    });
    expect(histBuild.ok).toBe(true);
    expect(game.getTurnPlanningState(2).metal).toBe(
      t2MetalBefore - DEFAULT_STRUCTURES.metal_extractor.metalCost,
    );

    // Advance 1 turn -> Wave T2 -> T5 === Present impacts! Metal Extractor is built and boosted income!
    game.advanceTurn();
    expect(game.getActiveTimeWaves()).toHaveLength(0);
    expect(game.getPresentState().nodes['hegemony_home']!.structures).toContain(
      'metal_extractor',
    );
    expect(game.getPresentState().nodes['hegemony_home']!.metalIncome).toBe(28);
  });

  it('tracks Present-baseline Chronium (+5/T, halved on Temporal Debt default) and strips fragile structures on capture', () => {
    // 1. Present-baseline Chronium is +5/T even with node chronoIncome = 0, and halved on Vanguard debt default.
    const vanguard = createStrategicGame({
      seed: 4004,
      playerFaction: 'vanguard',
      config: {
        ...DEFAULT_STRATEGIC_CONFIG,
        startingChronium: 10,
        startingRivalMetal: 0,
        startingRivalCrystal: 0,
      },
    });
    vanguard.advanceTurn(); // -> Turn 2: 10 + 5 = 15 Chronium
    expect(vanguard.getPresentState().chronium).toBe(15);

    const borrow = vanguard.borrowFromFuture('hegemony_home', 'raider'); // costs 4C -> 11C, dueTurn = 5
    expect(borrow.ok).toBe(true);
    while (vanguard.getCurrentTurn() < 6) {
      vanguard.advanceTurn();
    }
    // End of Turn 5 defaulted -> Chronium wiped to 0 and penalty = 2T.
    expect(vanguard.getPresentState().chronium).toBe(0);
    expect(vanguard.getPresentState().chronoIncomePenaltyTurns).toBe(2);
    vanguard.advanceTurn(); // -> Turn 7: floor(5 * 0.5) = 2 Chronium!
    expect(vanguard.getPresentState().chronium).toBe(2);
    expect(vanguard.getPresentState().chronoIncomePenaltyTurns).toBe(1);

    // 2. Node capture wipes productionQueue, isAnchored, orbital_defense, time_gate, chronoscope, chronium_spire,
    // resets defenseTier = 1, and preserves metal_extractor / crystal_refinery.
    const captureConfig = {
      ...DEFAULT_STRATEGIC_CONFIG,
      startingMetal: 200,
      startingCrystal: 200,
      startingRivalMetal: 0,
      startingRivalCrystal: 0,
      nodes: [
        {
          id: 'hegemony_home',
          name: 'Hegemony Prime',
          owner: 'player' as const,
          isHomeworld: true,
          defenseTier: 2 as const,
          alloyIncome: 20,
          metalIncome: 20,
          crystalIncome: 8,
          chronoIncome: 0,
          initialFleet: ['dreadnought', 'dreadnought'] as ('dreadnought')[],
          neighbors: ['contested_fort'],
        },
        {
          id: 'contested_fort',
          name: 'Bastion X',
          owner: 'rival' as const,
          defenseTier: 1 as const,
          alloyIncome: 10,
          metalIncome: 10,
          crystalIncome: 4,
          chronoIncome: 0,
          initialStructures: [
            'metal_extractor',
            'crystal_refinery',
            'orbital_defense',
            'time_gate',
            'chronoscope',
            'chronium_spire',
          ] as (
            | 'metal_extractor'
            | 'crystal_refinery'
            | 'orbital_defense'
            | 'time_gate'
            | 'chronoscope'
            | 'chronium_spire'
          )[],
          initialFleet: ['frigate'] as ('frigate')[],
          neighbors: ['hegemony_home'],
        },
      ],
    };

    const capGame = createStrategicGame({ seed: 4005, config: captureConfig });
    const preFort = capGame.getPresentState().nodes['contested_fort']!;
    expect(preFort.defenseTier).toBe(2);
    expect(preFort.isChronoRelay).toBe(true);
    expect(preFort.hasChronoscope).toBe(true);
    expect(preFort.metalIncome).toBe(18);
    expect(preFort.crystalIncome).toBe(10);

    const dreads = capGame.getPresentState().nodes['hegemony_home']!.fleet;
    expect(
      capGame.dispatchFleet(
        'hegemony_home',
        'contested_fort',
        dreads.map((u) => u.id),
      ).ok,
    ).toBe(true);
    capGame.advanceTurn();

    const postFort = capGame.getPresentState().nodes['contested_fort']!;
    expect(postFort.owner).toBe('player');
    expect(postFort.defenseTier).toBe(1);
    expect(postFort.isChronoRelay).toBe(false);
    expect(postFort.hasChronoscope).toBe(false);
    expect(postFort.isAnchored).toBe(false);
    expect(postFort.productionQueue).toEqual([]);
    expect(postFort.structures).toEqual(['metal_extractor', 'crystal_refinery']);
    expect(postFort.metalIncome).toBe(18);
    expect(postFort.crystalIncome).toBe(10);
  });

  it('drives Rival AI v2 to construct structures and Crystal-costed cruisers/dreadnoughts across 15+ turns', () => {
    // Give Player fortified Homeworld so match runs 16 turns while Rival AI builds structures & heavy ships!
    const aiShowcaseConfig = {
      ...DEFAULT_STRATEGIC_CONFIG,
      nodes: DEFAULT_STRATEGIC_CONFIG.nodes.map((n) =>
        n.id === 'hegemony_home'
          ? {
              ...n,
              defenseTier: 4 as const,
              initialFleet: [
                'dreadnought',
                'dreadnought',
                'dreadnought',
              ] as ('dreadnought')[],
            }
          : n,
      ),
    };

    const game = createStrategicGame({ seed: 2027, config: aiShowcaseConfig });
    let sawRivalStructure = false;
    let sawRivalCruiserOrDread = false;

    for (let t = 0; t < 16 && game.getMatchStatus() === 'ongoing'; t += 1) {
      game.advanceTurn();
      const s = game.getPresentState();
      for (const id of s.nodeOrder) {
        const node = s.nodes[id]!;
        if (node.owner !== 'rival') continue;
        if (
          node.structures.length > 0 ||
          node.productionQueue.some((j) => j.kind === 'structure')
        ) {
          sawRivalStructure = true;
        }
        if (
          node.fleet.some(
            (u) => u.archetype === 'cruiser' || u.archetype === 'dreadnought',
          ) ||
          node.productionQueue.some(
            (j) =>
              j.kind !== 'structure' &&
              (j.archetype === 'cruiser' || j.archetype === 'dreadnought'),
          )
        ) {
          sawRivalCruiserOrDread = true;
        }
      }
      for (const atk of s.pendingAttacks) {
        if (
          atk.attackerOwner === 'rival' &&
          atk.units.some(
            (u) => u.archetype === 'cruiser' || u.archetype === 'dreadnought',
          )
        ) {
          sawRivalCruiserOrDread = true;
        }
      }
    }

    expect(game.getCurrentTurn()).toBe(17);
    expect(sawRivalStructure).toBe(true);
    expect(sawRivalCruiserOrDread).toBe(true);
  });
});
