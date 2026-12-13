import { describe, expect, it } from 'vitest';
import { SANDBOX_SIX_NODE_CONFIG } from '../data/strategicConfig';
import {
  buildPresentTacticalBattleRecord,
  buildPresentTacticalOutcomeOverride,
  buildTacticalBattleRecord,
  buildTacticalOutcomeOverride,
  createStrategicGame,
  type PendingTurnBattle,
  type StrategicConfig,
  type UnitInstance,
} from '../src/sim/strategic/index';
import {
  getHardpointScreenPos,
  getIsoFacingAngle,
  isoScreenToWorld,
  worldOffsetToIsoOffset,
  worldToIsoScreen,
} from '../src/render/isoProjection';
import {
  getEffectiveUnitSpeed,
  initTacticalBattle,
  issuePlayerOrder,
  runTacticalTicks,
  segmentIntersectsCircle,
  stepTacticalTick,
  type BattleRecord,
} from '../src/sim/tactical/index';

describe('Tactical Space Battles v2: Multi-Hardpoints, Projectiles, LOS & Bridge', () => {
  it('focus-firing hp_engines reduces ship speed by 60% and actual travel distance', () => {
    const record: BattleRecord = {
      id: 'hardpoint-engines-test',
      label: 'Engine Hardpoint Focus',
      mapWidth: 960,
      mapHeight: 540,
      originalDeployment: {
        player: [
          { id: 'p-1', archetype: 'light_corvette', x: 200, y: 270 },
          { id: 'p-2', archetype: 'light_corvette', x: 200, y: 295 },
          { id: 'p-3', archetype: 'light_corvette', x: 200, y: 245 },
        ],
        enemy: [{ id: 'e-cruiser', archetype: 'heavy_cruiser', x: 300, y: 270 }],
      },
    };

    const state = initTacticalBattle(record);
    const enemyCruiser = state.units.find((u) => u.id === 'e-cruiser')!;
    expect(getEffectiveUnitSpeed(enemyCruiser)).toBe(78);

    issuePlayerOrder(state, {
      type: 'attack_target',
      unitIds: ['p-1', 'p-2', 'p-3'],
      targetUnitId: 'e-cruiser',
      targetHardpointId: 'hp_engines',
    });

    // 3 corvettes = 30 dmg/s -> hp_engines has 90 HP -> destroyed in ~90-120 ticks.
    runTacticalTicks(state, 150);

    const engines = enemyCruiser.hardpoints.find((h) => h.id === 'hp_engines')!;
    expect(engines.alive).toBe(false);
    expect(engines.hp).toBe(0);
    expect(getEffectiveUnitSpeed(enemyCruiser)).toBeCloseTo(78 * 0.4, 5);
    expect(enemyCruiser.alive).toBe(true);

    // Also verify actual movement distance per tick drops by 60% for a player cruiser with destroyed engines.
    const moveRecord: BattleRecord = {
      id: 'hardpoint-engines-move-test',
      label: 'Engine Speed Drop Verification',
      mapWidth: 960,
      mapHeight: 540,
      originalDeployment: {
        player: [{ id: 'p-cruiser', archetype: 'heavy_cruiser', x: 100, y: 270 }],
        enemy: [{ id: 'e-dummy', archetype: 'defense_turret', x: 900, y: 270 }],
      },
    };
    const healthyState = initTacticalBattle(moveRecord);
    issuePlayerOrder(healthyState, {
      type: 'move',
      unitIds: ['p-cruiser'],
      target: { x: 600, y: 270 },
    });
    runTacticalTicks(healthyState, 60);
    const healthyDist = healthyState.units.find((u) => u.id === 'p-cruiser')!.x - 100;

    const crippledState = initTacticalBattle(moveRecord);
    const pCruiser = crippledState.units.find((u) => u.id === 'p-cruiser')!;
    const pEngines = pCruiser.hardpoints.find((h) => h.id === 'hp_engines')!;
    pEngines.hp = 0;
    pEngines.alive = false;
    issuePlayerOrder(crippledState, {
      type: 'move',
      unitIds: ['p-cruiser'],
      target: { x: 600, y: 270 },
    });
    runTacticalTicks(crippledState, 60);
    const crippledDist = crippledState.units.find((u) => u.id === 'p-cruiser')!.x - 100;

    expect(crippledDist).toBeCloseTo(healthyDist * 0.4, 2);
  });

  it('focus-firing hp_shields removes 45% shield damage mitigation', () => {
    const baseRecord: BattleRecord = {
      id: 'hardpoint-shields-test',
      label: 'Shield Hardpoint Focus',
      mapWidth: 960,
      mapHeight: 540,
      originalDeployment: {
        player: [
          { id: 'p-1', archetype: 'light_corvette', x: 220, y: 240 },
          { id: 'p-2', archetype: 'light_corvette', x: 220, y: 260 },
          { id: 'p-3', archetype: 'light_corvette', x: 220, y: 280 },
          { id: 'p-4', archetype: 'light_corvette', x: 220, y: 300 },
        ],
        enemy: [{ id: 'e-cruiser', archetype: 'heavy_cruiser', x: 310, y: 270 }],
      },
    };

    // First verify untargeted hit splits 45% to shields and 55% to hull using a single corvette in range.
    const singleCorvetteRecord: BattleRecord = {
      id: 'hardpoint-shields-single-test',
      label: 'Single Shot Shield Mitigation',
      mapWidth: 960,
      mapHeight: 540,
      originalDeployment: {
        player: [{ id: 'p-1', archetype: 'light_corvette', x: 220, y: 270 }],
        enemy: [{ id: 'e-cruiser', archetype: 'heavy_cruiser', x: 310, y: 270 }],
      },
    };
    const untargetedState = initTacticalBattle(singleCorvetteRecord);
    const untargetedCruiser = untargetedState.units.find((u) => u.id === 'e-cruiser')!;
    const shieldsBefore = untargetedCruiser.hardpoints.find((h) => h.id === 'hp_shields')!.hp;

    issuePlayerOrder(untargetedState, {
      type: 'attack_target',
      unitIds: ['p-1'],
      targetUnitId: 'e-cruiser',
    });
    stepTacticalTick(untargetedState); // p-1 laser hits immediately (10 dmg -> 5 shield, 5 hull)
    const shieldsAfterOneShot = untargetedCruiser.hardpoints.find(
      (h) => h.id === 'hp_shields',
    )!.hp;
    expect(shieldsBefore - shieldsAfterOneShot).toBe(5);
    expect(untargetedCruiser.maxHp - untargetedCruiser.hp).toBe(5);

    // Now focus-fire hp_shields until destroyed, then verify full 10 dmg hits hull.
    const focusedState = initTacticalBattle(baseRecord);
    const focusedCruiser = focusedState.units.find((u) => u.id === 'e-cruiser')!;
    issuePlayerOrder(focusedState, {
      type: 'attack_target',
      unitIds: ['p-1', 'p-2', 'p-3', 'p-4'],
      targetUnitId: 'e-cruiser',
      targetHardpointId: 'hp_shields',
    });

    runTacticalTicks(focusedState, 100);
    const shields = focusedCruiser.hardpoints.find((h) => h.id === 'hp_shields')!;
    expect(shields.alive).toBe(false);
    expect(focusedCruiser.alive).toBe(true);

    // Move 3 corvettes away and leave p-1 to deal one clean unmitigated 10-dmg hit.
    issuePlayerOrder(focusedState, {
      type: 'move',
      unitIds: ['p-2', 'p-3', 'p-4'],
      target: { x: 40, y: 40 },
    });
    runTacticalTicks(focusedState, 32);
    const p1 = focusedState.units.find((u) => u.id === 'p-1')!;
    expect(p1.alive).toBe(true);
    p1.cooldownTicks = 0;
    issuePlayerOrder(focusedState, {
      type: 'attack_target',
      unitIds: ['p-1'],
      targetUnitId: 'e-cruiser',
    });
    const hpBeforeFullHit = focusedCruiser.hp;
    stepTacticalTick(focusedState);
    expect(hpBeforeFullHit - focusedCruiser.hp).toBe(10);
  });

  it('destroying weapon hardpoints degrades cruiser to emergency hull laser', () => {
    const record: BattleRecord = {
      id: 'hardpoint-weapons-test',
      label: 'Weapon Hardpoint Focus',
      mapWidth: 960,
      mapHeight: 540,
      originalDeployment: {
        player: [
          { id: 'p-1', archetype: 'light_corvette', x: 210, y: 240 },
          { id: 'p-2', archetype: 'light_corvette', x: 210, y: 270 },
          { id: 'p-3', archetype: 'light_corvette', x: 210, y: 300 },
        ],
        enemy: [{ id: 'e-cruiser', archetype: 'heavy_cruiser', x: 310, y: 270 }],
      },
    };

    const state = initTacticalBattle(record);
    const cruiser = state.units.find((u) => u.id === 'e-cruiser')!;
    issuePlayerOrder(state, {
      type: 'attack_target',
      unitIds: ['p-1', 'p-2', 'p-3'],
      targetUnitId: 'e-cruiser',
      targetHardpointId: 'hp_plasma',
    });

    runTacticalTicks(state, 160);
    const plasmaHp = cruiser.hardpoints.find((h) => h.id === 'hp_plasma')!;
    expect(plasmaHp.alive).toBe(false);
    expect(cruiser.alive).toBe(true);

    // Clear existing projectiles and verify cruiser now fires emergency hull laser beams instead of plasma projectiles.
    state.activeProjectiles = [];
    state.activeLasers = [];
    cruiser.cooldownTicks = 0;

    let cruiserFiredLaser = false;
    let cruiserFiredPlasma = false;
    for (let i = 0; i < 60; i += 1) {
      stepTacticalTick(state);
      if (state.activeLasers.some((l) => l.shooterId === 'e-cruiser')) {
        cruiserFiredLaser = true;
      }
      if (state.activeProjectiles.some((p) => p.shooterId === 'e-cruiser')) {
        cruiserFiredPlasma = true;
      }
    }

    expect(cruiserFiredLaser).toBe(true);
    expect(cruiserFiredPlasma).toBe(false);
  });

  it('spawns deterministic direct-fire plasma and torpedo projectiles that fly and impact targets', () => {
    const record: BattleRecord = {
      id: 'projectile-flight-test',
      label: 'Direct-Fire Projectiles',
      mapWidth: 960,
      mapHeight: 540,
      originalDeployment: {
        player: [{ id: 'p-dread', archetype: 'dreadnought', x: 200, y: 270 }],
        enemy: [{ id: 'e-turret', archetype: 'defense_turret', x: 400, y: 270 }],
      },
    };

    const runScenario = () => {
      const state = initTacticalBattle(record);
      issuePlayerOrder(state, {
        type: 'attack_target',
        unitIds: ['p-dread'],
        targetUnitId: 'e-turret',
      });

      stepTacticalTick(state);
      const torpedoSpawned = state.activeProjectiles.find(
        (p) => p.shooterId === 'p-dread' && p.weaponClass === 'torpedo',
      );
      const plasmaSpawned = state.activeProjectiles.find(
        (p) => p.shooterId === 'e-turret' && p.weaponClass === 'plasma',
      );
      const laserFired = state.activeLasers.find(
        (l) => l.shooterId === 'p-dread' && l.targetId === 'e-turret',
      );

      expect(torpedoSpawned).toBeDefined();
      expect(plasmaSpawned).toBeDefined();
      expect(laserFired).toBeDefined();

      const turretHpAfterLaser = state.units.find((u) => u.id === 'e-turret')!.hp;
      expect(torpedoSpawned!.speed).toBe(230);
      expect(plasmaSpawned!.speed).toBe(420);

      // Run 55 ticks so both projectiles travel and collide with their targets.
      runTacticalTicks(state, 55);
      const turret = state.units.find((u) => u.id === 'e-turret')!;
      expect(turret.hp).toBeLessThan(turretHpAfterLaser - 30);
      return state;
    };

    expect(runScenario()).toEqual(runScenario());
  });

  it('enforces LOS fog of war across obstacles, reveals when flanking clear, and flashes on weapon fire', () => {
    expect(segmentIntersectsCircle(100, 270, 500, 270, 300, 270, 50)).toBe(true);
    expect(segmentIntersectsCircle(100, 100, 500, 100, 300, 270, 50)).toBe(false);

    const losRecord: BattleRecord = {
      id: 'los-occlusion-test',
      label: 'LOS Fog of War',
      mapWidth: 960,
      mapHeight: 540,
      obstacles: [{ id: 'rock-center', x: 350, y: 270, radius: 60, kind: 'asteroid' }],
      originalDeployment: {
        player: [{ id: 'p-1', archetype: 'light_corvette', x: 220, y: 270 }],
        enemy: [{ id: 'e-turret', archetype: 'defense_turret', x: 480, y: 270 }],
      },
    };

    const state = initTacticalBattle(losRecord);
    // Distance is 260 (< 340 sightRange), yet blocked by center obstacle!
    expect(state.visibleToPlayerIds).toEqual([]);
    expect(state.visibleToEnemyIds).toEqual([]);

    // Move player ship upward to y = 140 to flank around the asteroid and establish clear LOS.
    issuePlayerOrder(state, {
      type: 'move',
      unitIds: ['p-1'],
      target: { x: 260, y: 140 },
    });
    runTacticalTicks(state, 70);

    expect(state.visibleToPlayerIds).toContain('e-turret');
    expect(state.visibleToEnemyIds).toContain('p-1');

    // Verify shooter flash reveal sets revealedShooterTicks = 45 even if another unit fires.
    state.obstacles.push({ id: 'rock-upper', x: 370, y: 200, radius: 75, kind: 'nebula' });
    state.revealedShooterTicks['e-turret'] = 45;
    runTacticalTicks(state, 1);
    expect(state.revealedShooterTicks['e-turret']).toBe(44);
    expect(state.visibleToPlayerIds).toContain('e-turret');

    // Verify deterministic obstacle generation when enableObstacles is true.
    const genRecord: BattleRecord = {
      id: 'auto-obs',
      label: 'Auto Obstacles',
      seed: 12345,
      mapWidth: 960,
      mapHeight: 540,
      enableObstacles: true,
      originalDeployment: {
        player: [{ id: 'p-1', archetype: 'light_corvette', x: 180, y: 270 }],
        enemy: [{ id: 'e-1', archetype: 'light_corvette', x: 760, y: 270 }],
      },
    };
    const obsA = initTacticalBattle(genRecord).obstacles;
    const obsB = initTacticalBattle(genRecord).obstacles;
    expect(obsA).toEqual(obsB);
    expect(obsA).toHaveLength(2);
    for (const obs of obsA) {
      expect(obs.x).toBeGreaterThanOrEqual(360);
      expect(obs.x).toBeLessThanOrEqual(600);
      expect(obs.radius).toBeGreaterThanOrEqual(48);
      expect(obs.radius).toBeLessThanOrEqual(62);
    }
  });

  it('bridges strategic hpRatio, chronalDriftStacks, isTwin self-copies, and survivingTurretCount round-trip', () => {
    const unitPast: UnitInstance = {
      id: 'u_cruiser_past',
      archetype: 'cruiser',
      owner: 'player',
      power: 28,
      mass: 2,
      createdTurn: 1,
      movedThisTurn: false,
      lineageRootId: 'u_cruiser_past',
    };
    const unitFutureTwin: UnitInstance = {
      id: 'u_cruiser_future',
      archetype: 'cruiser',
      owner: 'player',
      power: 22,
      mass: 2,
      createdTurn: 1,
      movedThisTurn: false,
      hpRatio: 0.75,
      chronalDriftTurns: 2,
      lineageRootId: 'u_cruiser_past',
    };

    const presentBattle: PendingTurnBattle = {
      id: 'battle_roundtrip_1',
      turn: 4,
      nodeId: 'minor_bastion',
      nodeName: 'Ironhold Outpost',
      attackerOwner: 'player',
      defenderOwner: 'minor',
      defenderTier: 3,
      defenderActiveTurrets: 2,
      defenderStaticPower: 35,
      attackerUnits: [unitPast],
      injectedUnits: [unitFutureTwin],
      defenderUnits: [],
      seed: 999,
      autoResolvePreview: {} as PendingTurnBattle['autoResolvePreview'],
    };

    const tacticalRecord = buildPresentTacticalBattleRecord(presentBattle);
    expect(tacticalRecord.enableObstacles).toBe(true);
    expect(
      tacticalRecord.originalDeployment.enemy.filter((u) => u.archetype === 'defense_turret'),
    ).toHaveLength(2);

    const interceptBattle: PendingTurnBattle = {
      ...presentBattle,
      isIntercept: true,
      interceptEdge: ['hegemony_home', 'minor_bastion'],
      defenderUnits: [
        {
          id: 'e_frig',
          archetype: 'frigate',
          owner: 'rival',
          power: 10,
          mass: 1,
          createdTurn: 1,
          movedThisTurn: false,
        },
      ],
    };
    expect(buildPresentTacticalBattleRecord(interceptBattle).enableObstacles).toBe(false);

    const state = initTacticalBattle(tacticalRecord);
    const pastTactical = state.units.find((u) => u.id === 'u_cruiser_past')!;
    const futureTactical = state.units.find((u) => u.id === 'u_cruiser_future')!;

    expect(pastTactical.isTwin).toBe(true);
    expect(futureTactical.isTwin).toBe(true);
    expect(futureTactical.lineageRootId).toBe('u_cruiser_past');
    expect(futureTactical.chronalDriftStacks).toBe(2);
    // 2 drift stacks => 0.8x maxHp (360 * 0.8 = 288), initialHpRatio 0.75 => 216 HP.
    expect(futureTactical.maxHp).toBe(288);
    expect(futureTactical.hp).toBe(216);

    issuePlayerOrder(state, {
      type: 'attack_move',
      unitIds: ['u_cruiser_past', 'u_cruiser_future'],
      target: { x: 755, y: 270 },
    });
    runTacticalTicks(state, 3600);

    expect(state.status).toBe('finished');
    expect(state.outcome!.winner).toBe('player');
    expect(state.outcome!.survivingEnemyTurrets).toBe(0);

    const override = buildPresentTacticalOutcomeOverride(presentBattle, state.outcome!);
    expect(override.survivingTurretCount).toBe(0);
    expect(override.unitHpRatios).toEqual(state.outcome!.survivingUnitHpRatios);

    // Also verify buildTacticalBattleRecord + buildTacticalOutcomeOverride with StrategicTimelineEngine.
    const cfg: StrategicConfig = {
      ...SANDBOX_SIX_NODE_CONFIG,
      startingChronoCharge: 100,
    };
    const game = createStrategicGame({ seed: 5511, config: cfg });
    while (game.getCurrentTurn() < 4) game.advanceTurn();
    game.produceUnit('hegemony_home', 'cruiser');
    while (game.getCurrentTurn() < 6) game.advanceTurn();

    const cruiser = game
      .getPresentState()
      .nodes['hegemony_home']!.fleet.find((u) => u.archetype === 'cruiser')!;
    const prep = game.prepareIntervention({
      targetTurn: 2,
      targetNodeId: 'minor_bastion',
      unitIds: [cruiser.id],
    });
    expect(prep.ok).toBe(true);
    if (!prep.ok) return;

    const prepRecord = buildTacticalBattleRecord(prep);
    expect(prepRecord.enableObstacles).toBe(true);
    const prepState = initTacticalBattle(prepRecord);
    issuePlayerOrder(prepState, {
      type: 'attack_move',
      unitIds: [prep.injectedUnits[0]!.id],
      target: { x: 760, y: 270 },
    });
    runTacticalTicks(prepState, 3600);
    const prepOverride = buildTacticalOutcomeOverride(prep, prepState.outcome!);
    expect(prepOverride.survivingTurretCount).toBe(prepState.outcome!.survivingEnemyTurrets);
    expect(prepOverride.unitHpRatios).toEqual(prepState.outcome!.survivingUnitHpRatios);
  });

  it('projects and inverts 2:1 isometric coordinates with exact round-trip accuracy', () => {
    const mapW = 960;
    const mapH = 540;
    const canvasW = 960;
    const canvasH = 540;

    const samples = [
      { x: 0, y: 0 },
      { x: mapW, y: 0 },
      { x: mapW, y: mapH },
      { x: 0, y: mapH },
      { x: mapW / 2, y: mapH / 2 },
      { x: 185.25, y: 375.5 },
      { x: 742.75, y: 118.125 },
    ];

    for (const pt of samples) {
      const screen = worldToIsoScreen(pt.x, pt.y, mapW, mapH, canvasW, canvasH);
      expect(screen.x).toBeGreaterThanOrEqual(0);
      expect(screen.x).toBeLessThanOrEqual(canvasW);
      expect(screen.y).toBeGreaterThanOrEqual(0);
      expect(screen.y).toBeLessThanOrEqual(canvasH);

      const roundTrip = isoScreenToWorld(screen.x, screen.y, mapW, mapH, canvasW, canvasH);
      expect(roundTrip.x).toBeCloseTo(pt.x, 9);
      expect(roundTrip.y).toBeCloseTo(pt.y, 9);
    }

    // Center of world maps strictly to center of canvas.
    const center = worldToIsoScreen(mapW / 2, mapH / 2, mapW, mapH, canvasW, canvasH);
    expect(center.x).toBeCloseTo(canvasW / 2, 9);
    expect(center.y).toBeCloseTo(canvasH / 2, 9);

    // Hardpoint screen pos matches rotated world offset projected through worldToIsoScreen.
    const unit = { x: 400, y: 260, facing: Math.PI / 3 };
    const hp = { offsetX: 14, offsetY: -8 };
    const hpScreen = getHardpointScreenPos(unit, hp, mapW, mapH, canvasW, canvasH);
    const offsetScreen = worldOffsetToIsoOffset(unit, 14, -8, mapW, mapH, canvasW, canvasH);
    expect(hpScreen.x).toBeCloseTo(offsetScreen.x, 9);
    expect(hpScreen.y).toBeCloseTo(offsetScreen.y, 9);

    // Iso facing angle for +X (0 rad) aligns down-right (+26.565 deg = atan2(0.25, 0.5)).
    expect(getIsoFacingAngle(0)).toBeCloseTo(Math.atan2(0.25, 0.5), 9);
  });
});
