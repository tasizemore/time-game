import { describe, expect, it } from 'vitest';
import {
  ORIGINAL_FIGHT_RECORD,
  TEMPORAL_REPLAY_RECORD,
} from '../data/tacticalScenarios';
import {
  DEFAULT_TACTICAL_UNITS,
  TACTICAL_TICK_RATE,
  initTacticalBattle,
  issuePlayerOrder,
  runTacticalTicks,
  stepTacticalTick,
  type BattleRecord,
} from '../src/sim/tactical/index';

describe('Headless Tactical RTS Simulation', () => {
  it('loads the 3 required archetypes from data/units.json', () => {
    expect(DEFAULT_TACTICAL_UNITS.light_corvette.name).toBe('Light Corvette');
    expect(DEFAULT_TACTICAL_UNITS.light_corvette.isStatic).toBe(false);
    expect(DEFAULT_TACTICAL_UNITS.light_corvette.shape).toBe('triangle');

    expect(DEFAULT_TACTICAL_UNITS.heavy_cruiser.name).toBe('Heavy Cruiser');
    expect(DEFAULT_TACTICAL_UNITS.heavy_cruiser.isStatic).toBe(false);
    expect(DEFAULT_TACTICAL_UNITS.heavy_cruiser.shape).toBe('rectangle');
    expect(DEFAULT_TACTICAL_UNITS.heavy_cruiser.maxHp).toBeGreaterThan(
      DEFAULT_TACTICAL_UNITS.light_corvette.maxHp,
    );

    expect(DEFAULT_TACTICAL_UNITS.defense_turret.name).toBe('Static Defense Turret');
    expect(DEFAULT_TACTICAL_UNITS.defense_turret.isStatic).toBe(true);
    expect(DEFAULT_TACTICAL_UNITS.defense_turret.speed).toBe(0);
    expect(DEFAULT_TACTICAL_UNITS.defense_turret.shape).toBe('square');
  });

  it('initializes identical locked originalDeployment and spawns injectedUnits at map edge at t = 0', () => {
    const original = initTacticalBattle(ORIGINAL_FIGHT_RECORD);
    const replay = initTacticalBattle(TEMPORAL_REPLAY_RECORD);

    expect(original.tick).toBe(0);
    expect(original.tickRate).toBe(TACTICAL_TICK_RATE);
    expect(original.hasInjectedUnits).toBe(false);
    expect(replay.hasInjectedUnits).toBe(true);

    const origUnitsFromOriginal = original.units.filter((u) => u.origin === 'original');
    const origUnitsFromReplay = replay.units.filter((u) => u.origin === 'original');

    expect(origUnitsFromReplay).toEqual(origUnitsFromOriginal);

    const injected = replay.units.filter((u) => u.origin === 'injected');
    expect(injected).toHaveLength(2);
    for (const unit of injected) {
      expect(unit.team).toBe('player');
      expect(unit.archetype).toBe('heavy_cruiser');
      expect(unit.x).toBeLessThanOrEqual(40); // Spawned at left map edge at t = 0
      expect(unit.alive).toBe(true);
    }
  });

  it('is strictly deterministic across identical runs with timed orders', () => {
    const runWithOrders = () => {
      const state = initTacticalBattle(TEMPORAL_REPLAY_RECORD);
      const allPlayerIds = state.units
        .filter((u) => u.team === 'player')
        .map((u) => u.id);

      runTacticalTicks(state, 15);
      issuePlayerOrder(state, {
        type: 'attack_move',
        unitIds: allPlayerIds,
        target: { x: 750, y: 270 },
      });
      runTacticalTicks(state, 1200);
      return state;
    };

    const runA = runWithOrders();
    const runB = runWithOrders();

    expect(runA).toEqual(runB);
    expect(runA.status).toBe('finished');
  });

  it('gives the player full control of both original and injected units with zero ghost AI', () => {
    const isolatedRecord: BattleRecord = {
      id: 'isolated-control-test',
      label: 'Isolated Control Test',
      mapWidth: 960,
      mapHeight: 540,
      originalDeployment: {
        player: [{ id: 'p-orig', archetype: 'light_corvette', x: 200, y: 200 }],
        enemy: [{ id: 'e-turret', archetype: 'defense_turret', x: 850, y: 270 }],
      },
      injectedUnits: [{ id: 'p-inj', archetype: 'heavy_cruiser', entryEdge: 'left', y: 320 }],
    };

    const state = initTacticalBattle(isolatedRecord);
    const origStart = {
      x: state.units.find((u) => u.id === 'p-orig')!.x,
      y: state.units.find((u) => u.id === 'p-orig')!.y,
    };
    const injStart = {
      x: state.units.find((u) => u.id === 'p-inj')!.x,
      y: state.units.find((u) => u.id === 'p-inj')!.y,
    };

    // Advance 2 seconds without player orders: friendly units must NOT autonomously march.
    runTacticalTicks(state, 120);
    expect(state.units.find((u) => u.id === 'p-orig')!.x).toBe(origStart.x);
    expect(state.units.find((u) => u.id === 'p-orig')!.y).toBe(origStart.y);
    expect(state.units.find((u) => u.id === 'p-inj')!.x).toBe(injStart.x);
    expect(state.units.find((u) => u.id === 'p-inj')!.y).toBe(injStart.y);

    // Command BOTH original and injected units to move right.
    issuePlayerOrder(state, {
      type: 'move',
      unitIds: ['p-orig', 'p-inj'],
      target: { x: 460, y: 260 },
    });
    runTacticalTicks(state, 90);

    expect(state.units.find((u) => u.id === 'p-orig')!.x).toBeGreaterThan(origStart.x + 80);
    expect(state.units.find((u) => u.id === 'p-inj')!.x).toBeGreaterThan(injStart.x + 60);
  });

  it('runs enemy AI: static turrets hold position and fire in range, enemy ships engage nearest threat', () => {
    const aiRecord: BattleRecord = {
      id: 'enemy-ai-test',
      label: 'Enemy AI Test',
      mapWidth: 960,
      mapHeight: 540,
      originalDeployment: {
        player: [{ id: 'p-1', archetype: 'heavy_cruiser', x: 180, y: 270 }],
        enemy: [
          { id: 'e-ship', archetype: 'light_corvette', x: 520, y: 270 },
          { id: 'e-turret', archetype: 'defense_turret', x: 320, y: 270 }, // within 210 range of p-1
        ],
      },
    };

    const state = initTacticalBattle(aiRecord);
    const turretBefore = { x: 320, y: 270 };
    const shipBeforeX = 520;
    const playerHpBefore = state.units.find((u) => u.id === 'p-1')!.hp;

    runTacticalTicks(state, 60);

    const turret = state.units.find((u) => u.id === 'e-turret')!;
    const enemyShip = state.units.find((u) => u.id === 'e-ship')!;
    const playerUnit = state.units.find((u) => u.id === 'p-1')!;

    // Static turret stayed fixed in place and fired at player within range.
    expect(turret.x).toBe(turretBefore.x);
    expect(turret.y).toBe(turretBefore.y);
    expect(playerUnit.hp).toBeLessThan(playerHpBefore);

    // Enemy ship moved toward the player threat.
    expect(enemyShip.x).toBeLessThan(shipBeforeX - 50);
  });

  it('Scenario 1 (Original Fight): player loses decisively against the turtled outpost', () => {
    const state = initTacticalBattle(ORIGINAL_FIGHT_RECORD);
    const playerIds = state.units
      .filter((u) => u.team === 'player')
      .map((u) => u.id);

    issuePlayerOrder(state, {
      type: 'attack_move',
      unitIds: playerIds,
      target: { x: 750, y: 270 },
    });

    runTacticalTicks(state, 3600);

    expect(state.status).toBe('finished');
    expect(state.outcome).not.toBeNull();
    expect(state.outcome!.winner).toBe('enemy');
    expect(state.outcome!.survivingPlayerUnitIds).toEqual([]);
    expect(state.outcome!.survivingEnemyUnitIds.length).toBeGreaterThan(0);
    expect(state.outcome!.survivingUnitIds).toEqual(state.outcome!.survivingEnemyUnitIds);

    // Stepping after battle finishes is a pure no-op.
    const finishedTick = state.tick;
    stepTacticalTick(state);
    expect(state.tick).toBe(finishedTick);
  });

  it('Scenario 2 (Temporal Replay): locked deployment + 2 injected Heavy Cruisers wins decisively', () => {
    const state = initTacticalBattle(TEMPORAL_REPLAY_RECORD);
    const allPlayerIds = state.units
      .filter((u) => u.team === 'player')
      .map((u) => u.id);

    expect(allPlayerIds).toHaveLength(6);

    issuePlayerOrder(state, {
      type: 'attack_move',
      unitIds: allPlayerIds,
      target: { x: 750, y: 270 },
    });

    runTacticalTicks(state, 3600);

    expect(state.status).toBe('finished');
    expect(state.outcome).not.toBeNull();
    expect(state.outcome!.winner).toBe('player');
    expect(state.outcome!.survivingEnemyUnitIds).toEqual([]);
    expect(state.outcome!.survivingPlayerUnitIds.length).toBeGreaterThan(0);
    expect(state.outcome!.survivingUnitIds).toEqual(state.outcome!.survivingPlayerUnitIds);
    // At least one injected Heavy Cruiser survives to carry the victory.
    expect(
      state.outcome!.survivingPlayerUnitIds.some((id) => id.startsWith('inj-p-cruiser-')),
    ).toBe(true);
  });
});
