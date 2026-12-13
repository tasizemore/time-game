import { describe, expect, it } from 'vitest';
import { DEFAULT_STRATEGIC_CONFIG } from '../data/strategicConfig';
import {
  buildPresentTacticalBattleRecord,
  buildPresentTacticalOutcomeOverride,
  createStrategicGame,
  getCoexistingTwinUnitIds,
  getNodeEffectiveStaticPower,
} from '../src/sim/strategic/index';
import {
  initTacticalBattle,
  issuePlayerOrder,
  runTacticalTicks,
} from '../src/sim/tactical/index';

describe('Phase V2-6: Full V2 End-to-End Campaign & Balance Integration', () => {
  it('runs a 10+ turn Hegemony campaign on DEFAULT_STRATEGIC_CONFIG with dual economy, taxed backward transfer, 0-hop twin battle, hardpoint focus-fire, turret/HP attrition+repair, and fog of war', () => {
    const game = createStrategicGame({
      seed: 9101,
      playerFaction: 'hegemony',
      config: DEFAULT_STRATEGIC_CONFIG,
    });

    // Turn 1: Verify initial Metal/Crystal/Chronium and 1-hop Strategic Fog of War.
    const s1 = game.getPresentState();
    expect(s1.metal).toBe(60);
    expect(s1.crystal).toBe(24);
    expect(s1.chronium).toBe(18);

    const viewT1 = game.getPlayerTurnView(1);
    expect(viewT1.intel['hegemony_home']!.visibility).toBe('visible');
    expect(viewT1.intel['neutral_alpha']!.visibility).toBe('visible');
    expect(viewT1.intel['neutral_beta']!.visibility).toBe('visible');
    expect(viewT1.intel['neutral_gamma']!.visibility).toBe('fogged');
    expect(viewT1.intel['rival_delta']!.visibility).toBe('fogged');
    expect(viewT1.intel['rival_home']!.visibility).toBe('fogged');
    expect(viewT1.state.nodes['rival_home']!.maskedFleet).toBe(true);
    expect(viewT1.state.nodes['rival_home']!.fleet).toEqual([]);

    // Turn 1: Build Metal Extractor (24M, 0C, 1T) at hegemony_home and capture neutral_alpha.
    expect(game.queueStructureProduction('hegemony_home', 'metal_extractor').ok).toBe(true);
    const t1HomeFleet = game.getPresentState().nodes['hegemony_home']!.fleet;
    expect(
      game.dispatchFleet(
        'hegemony_home',
        'neutral_alpha',
        t1HomeFleet.map((u) => u.id),
      ).ok,
    ).toBe(true);

    game.advanceTurn(); // -> Turn 2
    const s2 = game.getPresentState();
    expect(s2.turn).toBe(2);
    expect(s2.chronium).toBe(23); // +5/turn Present-baseline Chronium
    expect(s2.nodes['hegemony_home']!.structures).toContain('metal_extractor');
    expect(s2.nodes['hegemony_home']!.metalIncome).toBe(28);
    expect(s2.nodes['neutral_alpha']!.owner).toBe('player');

    // Turn 2 Fog check: capturing neutral_alpha reveals neutral_gamma & minor_bastion (1-hop), while rival backline stays fogged.
    const viewT2 = game.getPlayerTurnView(2);
    expect(viewT2.intel['neutral_gamma']!.visibility).toBe('visible');
    expect(viewT2.intel['minor_bastion']!.visibility).toBe('visible');
    expect(viewT2.intel['rival_delta']!.visibility).toBe('fogged');
    expect(viewT2.intel['rival_home']!.visibility).toBe('fogged');
    expect(viewT2.state.nodes['rival_home']!.maskedFleet).toBe(true);

    // Turn 2: Queue Time Gate (45M, 25C, 2T) at hegemony_home and Crystal Refinery (28M, 8C, 2T) at neutral_alpha.
    expect(game.queueStructureProduction('hegemony_home', 'time_gate').ok).toBe(true);
    expect(game.queueStructureProduction('neutral_alpha', 'crystal_refinery').ok).toBe(true);

    game.advanceTurn(); // -> Turn 3
    expect(game.getPresentState().chronium).toBe(28);
    // Queue Heavy Cruiser (42M, 14C, 2T) behind Time Gate in unified 1-slot FIFO queue.
    expect(game.produceUnit('hegemony_home', 'cruiser').ok).toBe(true);

    game.advanceTurn(); // -> Turn 4
    const s4 = game.getPresentState();
    expect(s4.turn).toBe(4);
    expect(s4.chronium).toBe(33);
    // Time Gate finishes cleanly by Turn 4!
    expect(s4.nodes['hegemony_home']!.structures).toContain('time_gate');
    expect(s4.nodes['hegemony_home']!.isChronoRelay).toBe(true);
    // Crystal Refinery finishes at neutral_alpha (+6C -> 14C/turn).
    expect(s4.nodes['neutral_alpha']!.structures).toContain('crystal_refinery');
    expect(s4.nodes['neutral_alpha']!.crystalIncome).toBe(14);

    // Turn 4: Queue a frigate at neutral_alpha (20M, 0C, 1T).
    expect(game.produceUnit('neutral_alpha', 'frigate').ok).toBe(true);

    game.advanceTurn(); // -> Turn 5
    expect(game.getPresentState().chronium).toBe(38);
    expect(game.produceUnit('neutral_alpha', 'frigate').ok).toBe(true);

    game.advanceTurn(); // -> Turn 6
    const s6 = game.getPresentState();
    expect(s6.turn).toBe(6);
    expect(s6.chronium).toBe(43);
    expect(s6.nodes['hegemony_home']!.fleet.some((u) => u.archetype === 'cruiser')).toBe(true);

    // Turn 6: Backward Resource Transfer (35% tax) to Turn 4 + immediate retroactive Cruiser order -> Time Wave propagation!
    const preXfer = game.getPresentState();
    const xfer = game.transferResourcesBackward({
      targetTurn: 4,
      metal: 50,
      crystal: 10,
    });
    expect(xfer.ok).toBe(true);
    if (!xfer.ok) return;
    expect(xfer.metalReceived).toBe(32); // floor(50 * 0.65)
    expect(xfer.crystalReceived).toBe(6); // floor(10 * 0.65)
    expect(game.getActiveTimeWaves().length).toBeGreaterThan(0);
    expect(game.getPresentState().metal).toBe(preXfer.metal - 50);
    expect(game.getPresentState().crystal).toBe(preXfer.crystal - 10);

    // Spend transferred Turn 4 resources retroactively on a Heavy Cruiser at neutral_alpha (42M, 14C, 2T).
    const retroOrder = game.issueHistoricalCommand(4, {
      type: 'produce_unit',
      nodeId: 'neutral_alpha',
      archetype: 'cruiser',
    });
    expect(retroOrder.ok).toBe(true);

    // Propagate Time Wave to Present (Turn 7).
    let waveSafety = 0;
    while (
      game.getActiveTimeWaves().length > 0 &&
      game.getMatchStatus() === 'ongoing' &&
      waveSafety < 10
    ) {
      game.advanceTurn();
      waveSafety += 1;
    }
    expect(game.getActiveTimeWaves()).toHaveLength(0);
    expect(
      game
        .getPresentState()
        .nodes['neutral_alpha']!.fleet.some((u) => u.archetype === 'cruiser'),
    ).toBe(true);

    // Turn 7: Probe fortified minor_bastion (Tier 4 = 4 turrets) with neutral_alpha's fleet (Cruiser + Frigates) via tactical battle
    // to verify survivingTurretCount -> persistent activeTurrets attrition and passive turret recovery!
    const s7 = game.getPresentState();
    expect(s7.turn).toBe(7);
    const bastionBefore = s7.nodes['minor_bastion']!;
    expect(bastionBefore.owner).toBe('minor');
    expect(bastionBefore.defenseTier).toBe(4);
    expect(bastionBefore.activeTurrets ?? bastionBefore.defenseTier).toBe(4);

    const alphaFleetT7 = s7.nodes['neutral_alpha']!.fleet.map((u) => u.id);
    expect(alphaFleetT7.length).toBeGreaterThanOrEqual(4);
    expect(
      game.dispatchFleet('neutral_alpha', 'minor_bastion', alphaFleetT7).ok,
    ).toBe(true);

    let sawBastionTurretAttrition = false;
    let stepT7 = game.beginTurnResolution();
    while (stepT7.ok && stepT7.status === 'awaiting_battle') {
      const b = stepT7.battle;
      if (b.nodeId === 'minor_bastion' && b.attackerOwner === 'player') {
        const rec = buildPresentTacticalBattleRecord(b);
        const st = initTacticalBattle(rec);
        const pIds = st.units
          .filter((u) => u.team === 'player')
          .map((u) => u.id);
        const targetTurret = st.units.find(
          (u) => u.team === 'enemy' && u.isStatic,
        )!;
        expect(targetTurret).toBeDefined();

        issuePlayerOrder(st, {
          type: 'attack_target',
          unitIds: pIds,
          targetUnitId: targetTurret.id,
        });
        runTacticalTicks(st, 3600);
        expect(st.status).toBe('finished');
        expect(st.outcome!.survivingEnemyTurrets).toBeLessThan(4);

        const ov = buildPresentTacticalOutcomeOverride(b, st.outcome!);
        expect(ov.survivingTurretCount).toBe(st.outcome!.survivingEnemyTurrets);
        sawBastionTurretAttrition = true;

        const next = game.resolvePendingTurnBattle(ov);
        if (!next.ok) throw new Error(next.message);
        stepT7 = next;
      } else {
        const next = game.resolvePendingTurnBattle();
        if (!next.ok) throw new Error(next.message);
        stepT7 = next;
      }
    }
    expect(sawBastionTurretAttrition).toBe(true);

    const bastionAfterT7 = game.getPresentState().nodes['minor_bastion']!;
    expect(bastionAfterT7.owner).toBe('minor');
    expect(bastionAfterT7.activeTurrets).toBeLessThan(4);
    expect(
      getNodeEffectiveStaticPower(bastionAfterT7, DEFAULT_STRATEGIC_CONFIG),
    ).toBeLessThan(DEFAULT_STRATEGIC_CONFIG.defenseTierPower[4]);

    // Advance Turn 8 -> Turn 9: uncontested Turn 8 repairs minor_bastion activeTurrets (+1) back toward 4!
    const turretsAfterT7 = bastionAfterT7.activeTurrets!;
    game.advanceTurn(); // -> Turn 9
    const bastionAfterRepair = game.getPresentState().nodes['minor_bastion']!;
    expect(bastionAfterRepair.owner).toBe('minor');
    expect(bastionAfterRepair.activeTurrets).toBe(
      Math.min(4, turretsAfterT7 + 1),
    );

    // Advance to Turn 10, then launch 0-hop jump of cruiserT10 from hegemony_home (time_gate) back to Turn 8!
    game.advanceTurn(); // -> Turn 10
    const s10 = game.getPresentState();
    expect(s10.turn).toBe(10);
    const cruiserT10 = s10.nodes['hegemony_home']!.fleet.find(
      (u) => u.archetype === 'cruiser',
    )!;
    expect(cruiserT10).toBeDefined();

    const jumpBack = game.launchTemporalJump({
      targetTurn: 8,
      targetNodeId: 'hegemony_home',
      unitIds: [cruiserT10.id],
    });
    expect(jumpBack.ok).toBe(true);
    if (!jumpBack.ok) return;

    const twinUnit = jumpBack.intervention.injectedUnits[0]!;
    // On Turn 9 planning state (post-arrival-recovery), BOTH coexisting self-copies occupy hegemony_home!
    const t9Plan = game.getTurnPlanningState(9);
    const t9HomeFleet = t9Plan.nodes['hegemony_home']!.fleet;
    const twinIds = getCoexistingTwinUnitIds(t9HomeFleet);
    expect(twinIds.has(cruiserT10.id)).toBe(true);
    expect(twinIds.has(twinUnit.id)).toBe(true);

    // Rival holds neutral_alpha on Turn 9 with a Rival Cruiser + Turret.
    const t9Alpha = t9Plan.nodes['neutral_alpha']!;
    expect(t9Alpha.owner).toBe('rival');
    expect(t9Alpha.fleet.some((u) => u.archetype === 'cruiser')).toBe(true);

    // Dispatch BOTH coexisting twins onto neutral_alpha on Turn 9!
    const dispatchTwins = game.issueHistoricalCommand(9, {
      type: 'dispatch_fleet',
      fromNodeId: 'hegemony_home',
      toNodeId: 'neutral_alpha',
      unitIds: [cruiserT10.id, twinUnit.id],
    });
    expect(dispatchTwins.ok).toBe(true);

    // Step End Turn interactively: wave sweeps Turn 8 -> Turn 9 and pauses on the Turn 9 twin battle at neutral_alpha!
    let step = game.beginTurnResolution();
    expect(step.ok).toBe(true);
    let foughtTwinBattle = false;
    let damagedSurvivorId: string | null = null;
    let damagedSurvivorHpRatio = 1;

    while (step.ok && step.status === 'awaiting_battle') {
      const battle = step.battle;
      if (battle.turn === 9 && battle.nodeId === 'neutral_alpha') {
        const record = buildPresentTacticalBattleRecord(battle);
        const tacState = initTacticalBattle(record);

        // Verify both coexisting twins are in the tactical battle with isTwin = true!
        const tacTwinA = tacState.units.find((u) => u.id === cruiserT10.id)!;
        const tacTwinB = tacState.units.find((u) => u.id === twinUnit.id)!;
        expect(tacTwinA).toBeDefined();
        expect(tacTwinB).toBeDefined();
        expect(tacTwinA.isTwin).toBe(true);
        expect(tacTwinB.isTwin).toBe(true);

        const enemyCruiser = tacState.units.find(
          (u) => u.team === 'enemy' && u.archetype === 'heavy_cruiser',
        )!;
        expect(enemyCruiser).toBeDefined();
        const playerIds = tacState.units
          .filter((u) => u.team === 'player')
          .map((u) => u.id);

        // Focus-fire enemy Cruiser's hp_shields hardpoint!
        issuePlayerOrder(tacState, {
          type: 'attack_target',
          unitIds: playerIds,
          targetUnitId: enemyCruiser.id,
          targetHardpointId: 'hp_shields',
        });
        runTacticalTicks(tacState, 420);
        const shieldsHp = enemyCruiser.hardpoints.find(
          (h) => h.id === 'hp_shields',
        )!;
        expect(shieldsHp.alive).toBe(false);

        // Finish off remaining enemy forces via attack_move.
        issuePlayerOrder(tacState, {
          type: 'attack_move',
          unitIds: playerIds,
          target: { x: 755, y: 270 },
        });
        runTacticalTicks(tacState, 3600);
        expect(tacState.status).toBe('finished');
        expect(tacState.outcome!.winner).toBe('player');
        expect(tacState.outcome!.survivingEnemyTurrets).toBe(0);

        const override = buildPresentTacticalOutcomeOverride(
          battle,
          tacState.outcome!,
        );
        expect(override.survivingTurretCount).toBe(0);
        for (const [uid, ratio] of Object.entries(override.unitHpRatios ?? {})) {
          if (ratio < 1 && tacState.outcome!.survivingPlayerUnitIds.includes(uid)) {
            damagedSurvivorId = uid;
            damagedSurvivorHpRatio = ratio;
            break;
          }
        }
        foughtTwinBattle = true;

        const next = game.resolvePendingTurnBattle(override);
        if (!next.ok) throw new Error(next.message);
        step = next;
      } else {
        const next = game.resolvePendingTurnBattle();
        if (!next.ok) throw new Error(next.message);
        step = next;
      }
    }
    expect(foughtTwinBattle).toBe(true);
    expect(damagedSurvivorId).not.toBeNull();

    // Propagate wave to Present (Turn 11) and verify persistent hpRatio & passive repair over uncontested turns!
    while (
      game.getActiveTimeWaves().length > 0 &&
      game.getMatchStatus() === 'ongoing'
    ) {
      game.advanceTurn();
    }
    expect(game.getActiveTimeWaves()).toHaveLength(0);

    const postBattlePresent = game.getPresentState();
    expect(postBattlePresent.turn).toBeGreaterThanOrEqual(11);
    expect(postBattlePresent.nodes['neutral_alpha']!.owner).toBe('player');

    // Start of Turn 10 (immediately after Turn 9's contested battle) retains exact tactical hpRatio < 1!
    const t10Alpha = game.getTurnSnapshot(10).nodes['neutral_alpha']!;
    const t10Survivor = t10Alpha.fleet.find((u) => u.id === damagedSurvivorId);
    expect(t10Survivor).toBeDefined();
    expect(t10Survivor!.hpRatio).toBe(damagedSurvivorHpRatio);
    expect(t10Survivor!.hpRatio).toBeLessThan(1);

    // Over uncontested Turn 10 -> Present (Turn 11), passive repair heals hpRatio upward!
    const healedSurvivor = postBattlePresent.nodes['neutral_alpha']!.fleet.find(
      (u) => u.id === damagedSurvivorId,
    );
    expect(healedSurvivor).toBeDefined();
    expect(healedSurvivor!.hpRatio ?? 1).toBeGreaterThan(damagedSurvivorHpRatio);

    // Verify 1-hop Strategic Fog of War in Present & historical scrubbing via getPlayerTurnView.
    const presentView = game.getPlayerTurnView(postBattlePresent.turn);
    expect(presentView.intel['rival_home']!.visibility).toBe('fogged');
    expect(presentView.state.nodes['rival_home']!.maskedFleet).toBe(true);
    expect(presentView.state.nodes['rival_home']!.fleet).toEqual([]);

    const scrubT1 = game.getPlayerTurnView(1);
    expect(scrubT1.intel['neutral_gamma']!.visibility).toBe('fogged');
    expect(scrubT1.state.nodes['neutral_gamma']!.maskedFleet).toBe(true);
    expect(scrubT1.state.nodes['neutral_gamma']!.fleet).toEqual([]);
    expect(scrubT1.intel['rival_home']!.visibility).toBe('fogged');
    expect(scrubT1.state.nodes['rival_home']!.fleet).toEqual([]);
  });

  it('runs a 10+ turn Vanguard campaign on DEFAULT_STRATEGIC_CONFIG with diamond tactical archetypes, Temporal Debt borrow+repay, shallow rewind, and Rival AI structures/fleets', () => {
    const game = createStrategicGame({
      seed: 9202,
      playerFaction: 'vanguard',
      config: DEFAULT_STRATEGIC_CONFIG,
    });

    const s1 = game.getPresentState();
    expect(s1.playerFaction).toBe('vanguard');
    expect(s1.nodes['hegemony_home']!.fleet.map((u) => u.archetype)).toEqual([
      'raider',
      'raider',
    ]);

    // Turn 1: Borrow a Vanguard Interceptor (8 Chronium, dueTurn = 4) and build replacement Interceptor (38M, 12C, 2T).
    const borrow = game.borrowFromFuture('hegemony_home', 'interceptor');
    expect(borrow.ok).toBe(true);
    if (!borrow.ok) return;
    expect(borrow.debt.dueTurn).toBe(4);
    expect(game.getPresentState().chronium).toBe(10);

    expect(game.produceUnit('hegemony_home', 'interceptor').ok).toBe(true);

    // Send starting raiders + borrowed interceptor to capture neutral_alpha on Turn 1!
    const t1Fleet = game.getPresentState().nodes['hegemony_home']!.fleet;
    expect(
      game.dispatchFleet(
        'hegemony_home',
        'neutral_alpha',
        t1Fleet.map((u) => u.id),
      ).ok,
    ).toBe(true);

    // Step Turn 1 interactively so we verify Vanguard tactical archetype mapping via buildPresentTacticalBattleRecord!
    let step = game.beginTurnResolution();
    expect(step.ok).toBe(true);
    let sawVanguardTactical = false;
    while (step.ok && step.status === 'awaiting_battle') {
      const battle = step.battle;
      if (
        battle.attackerOwner === 'player' &&
        battle.nodeId === 'neutral_alpha'
      ) {
        const record = buildPresentTacticalBattleRecord(battle);
        const playerArchs = record.originalDeployment.player.map((u) => u.archetype);
        expect(playerArchs).toContain('strike_raider');
        expect(playerArchs).toContain('pulse_interceptor');

        const tacState = initTacticalBattle(record);
        const pIds = tacState.units
          .filter((u) => u.team === 'player')
          .map((u) => u.id);
        issuePlayerOrder(tacState, {
          type: 'attack_move',
          unitIds: pIds,
          target: { x: 755, y: 270 },
        });
        runTacticalTicks(tacState, 3600);
        expect(tacState.status).toBe('finished');
        expect(tacState.outcome!.winner).toBe('player');
        sawVanguardTactical = true;

        const next = game.resolvePendingTurnBattle(
          buildPresentTacticalOutcomeOverride(battle, tacState.outcome!),
        );
        if (!next.ok) throw new Error(next.message);
        step = next;
      } else {
        const next = game.resolvePendingTurnBattle();
        if (!next.ok) throw new Error(next.message);
        step = next;
      }
    }
    expect(sawVanguardTactical).toBe(true);
    expect(game.getPresentState().nodes['neutral_alpha']!.owner).toBe('player');

    // Turn 2: Queue Metal Extractor at neutral_alpha (24M, 0C, 1T).
    expect(game.queueStructureProduction('neutral_alpha', 'metal_extractor').ok).toBe(true);
    game.advanceTurn(); // -> Turn 3

    // Turn 3: Replacement Interceptor finished at hegemony_home -> repay Temporal Debt before dueTurn 4!
    const replacement = game
      .getPresentState()
      .nodes['hegemony_home']!.fleet.find(
        (u) => u.archetype === 'interceptor' && !u.isBorrowed,
      )!;
    expect(replacement).toBeDefined();
    expect(game.repayTemporalDebt(borrow.debt.id, replacement.id).ok).toBe(true);
    expect(
      game
        .getPresentState()
        .temporalDebts.find((d) => d.id === borrow.debt.id)?.status,
    ).toBe('repaid');

    // Turn 3: Build Time Gate at hegemony_home (45M, 25C, 2T -> finishes Turn 5).
    expect(game.queueStructureProduction('hegemony_home', 'time_gate').ok).toBe(true);

    game.advanceTurn(); // -> Turn 4 (no default penalty!)
    expect(game.getPresentState().chronoIncomePenaltyTurns).toBe(0);
    expect(game.getPresentState().nodes['hegemony_home']!.paradoxStunTurns).toBe(0);

    game.advanceTurn(); // -> Turn 5 (Time Gate finished at hegemony_home!)
    expect(game.getPresentState().nodes['hegemony_home']!.structures).toContain('time_gate');

    // Turn 5: Shallow 1-turn retroactive produce_unit (Raider at hegemony_home on Turn 4) via Time Wave!
    const shallowOrder = game.issueHistoricalCommand(4, {
      type: 'produce_unit',
      nodeId: 'hegemony_home',
      archetype: 'raider',
    });
    expect(shallowOrder.ok).toBe(true);

    // Verify phase_cruiser also maps cleanly in tactical battles via a quick Phase Cruiser check on Turn 5+.
    expect(game.produceUnit('hegemony_home', 'phase_cruiser').ok).toBe(true);

    // Advance to Turn 9 so Phase Cruiser completes, then fight a tactical battle with it to verify phase_cruiser mapping!
    while (game.getCurrentTurn() < 9 && game.getMatchStatus() === 'ongoing') {
      game.advanceTurn();
    }
    const phaseNodeId = game
      .getPresentState()
      .nodeOrder.find((id) =>
        game
          .getPresentState()
          .nodes[id]!.fleet.some((u) => u.archetype === 'phase_cruiser'),
      );
    expect(phaseNodeId).toBeDefined();
    const phaseUnit = game
      .getPresentState()
      .nodes[phaseNodeId!]!.fleet.find((u) => u.archetype === 'phase_cruiser')!;
    const nonPlayerNeighbor = game
      .getPresentState()
      .nodes[phaseNodeId!]!.neighbors.find(
        (nid) => game.getPresentState().nodes[nid]!.owner !== 'player',
      );
    expect(nonPlayerNeighbor).toBeDefined();
    expect(
      game.dispatchFleet(phaseNodeId!, nonPlayerNeighbor!, [phaseUnit.id]).ok,
    ).toBe(true);

    let sawPhaseCruiserTactical = false;
    let stepPhase = game.beginTurnResolution();
    while (stepPhase.ok && stepPhase.status === 'awaiting_battle') {
      const b = stepPhase.battle;
      if (
        b.attackerOwner === 'player' &&
        b.attackerUnits.some((u) => u.id === phaseUnit.id)
      ) {
        const rec = buildPresentTacticalBattleRecord(b);
        expect(
          rec.originalDeployment.player.map((u) => u.archetype),
        ).toContain('phase_cruiser');
        const st = initTacticalBattle(rec);
        expect(
          st.units.some(
            (u) => u.team === 'player' && u.archetype === 'phase_cruiser' && u.shape === 'diamond',
          ),
        ).toBe(true);
        sawPhaseCruiserTactical = true;
        const pIds = st.units.filter((u) => u.team === 'player').map((u) => u.id);
        issuePlayerOrder(st, {
          type: 'attack_move',
          unitIds: pIds,
          target: { x: 755, y: 270 },
        });
        runTacticalTicks(st, 3600);
        expect(st.status).toBe('finished');
        const next = game.resolvePendingTurnBattle(
          buildPresentTacticalOutcomeOverride(b, st.outcome!),
        );
        if (!next.ok) throw new Error(next.message);
        stepPhase = next;
      } else {
        const next = game.resolvePendingTurnBattle();
        if (!next.ok) throw new Error(next.message);
        stepPhase = next;
      }
    }
    expect(sawPhaseCruiserTactical).toBe(true);

    // Advance to Turn 12 while checking Rival AI builds structures & Crystal-gated cruisers/dreadnoughts!
    let sawRivalStructure = false;
    let sawRivalAdvancedShip = false;
    while (game.getCurrentTurn() < 12 && game.getMatchStatus() === 'ongoing') {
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
          sawRivalAdvancedShip = true;
        }
      }
    }

    expect(game.getCurrentTurn()).toBeGreaterThanOrEqual(12);
    expect(game.getActiveTimeWaves()).toHaveLength(0);
    expect(sawRivalStructure).toBe(true);
    expect(sawRivalAdvancedShip).toBe(true);
    // Vanguard borrowed interceptor survived all 12 turns without repossession!
    const allPlayerUnits = game
      .getPresentState()
      .nodeOrder.flatMap((id) => game.getPresentState().nodes[id]!.fleet)
      .filter((u) => u.owner === 'player');
    expect(allPlayerUnits.some((u) => u.id === borrow.unit.id)).toBe(true);
  });
});
