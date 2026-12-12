import type { BattleRecord } from '../src/sim/tactical/types';

export const TACTICAL_MAP_WIDTH = 960;
export const TACTICAL_MAP_HEIGHT = 540;

/**
 * Locked historical deployment shared identically between "Original Fight"
 * and "Temporal Replay".
 *
 * Player original force: 4 Light Corvettes (360 total HP, 80 DPS, 135 range).
 * Enemy turtled outpost: 3 Static Defense Turrets + 2 Light Corvettes
 *                        (780 total HP, 120 DPS, 210 turret range).
 */
export const LOCKED_ORIGINAL_DEPLOYMENT: BattleRecord['originalDeployment'] = {
  player: [
    { id: 'orig-p-corv-1', archetype: 'light_corvette', x: 185, y: 165, facing: 0 },
    { id: 'orig-p-corv-2', archetype: 'light_corvette', x: 215, y: 235, facing: 0 },
    { id: 'orig-p-corv-3', archetype: 'light_corvette', x: 215, y: 305, facing: 0 },
    { id: 'orig-p-corv-4', archetype: 'light_corvette', x: 185, y: 375, facing: 0 },
  ],
  enemy: [
    { id: 'orig-e-turret-1', archetype: 'defense_turret', x: 725, y: 155, facing: Math.PI },
    { id: 'orig-e-turret-2', archetype: 'defense_turret', x: 760, y: 270, facing: Math.PI },
    { id: 'orig-e-turret-3', archetype: 'defense_turret', x: 725, y: 385, facing: Math.PI },
    { id: 'orig-e-corv-1', archetype: 'light_corvette', x: 675, y: 215, facing: Math.PI },
    { id: 'orig-e-corv-2', archetype: 'light_corvette', x: 675, y: 325, facing: Math.PI },
  ],
};

/**
 * Scenario 1: "Original Fight"
 * Locked original forces with no future reinforcements. Player is outgunned by
 * the fortified outpost and loses.
 */
export const ORIGINAL_FIGHT_RECORD: BattleRecord = {
  id: 'scenario-original-fight',
  label: 'Original Fight (Turtled Outpost)',
  seed: 0x1001,
  mapWidth: TACTICAL_MAP_WIDTH,
  mapHeight: TACTICAL_MAP_HEIGHT,
  originalDeployment: LOCKED_ORIGINAL_DEPLOYMENT,
  injectedUnits: [],
};

/**
 * Scenario 2: "Temporal Replay"
 * Exact same locked original deployment plus 2 future Heavy Cruisers arriving
 * at the left map edge at t = 0. Player actively controls all 6 friendly units.
 */
export const TEMPORAL_REPLAY_RECORD: BattleRecord = {
  id: 'scenario-temporal-replay',
  label: 'Temporal Replay (+2 Heavy Cruisers)',
  seed: 0x1001,
  mapWidth: TACTICAL_MAP_WIDTH,
  mapHeight: TACTICAL_MAP_HEIGHT,
  originalDeployment: LOCKED_ORIGINAL_DEPLOYMENT,
  injectedUnits: [
    { id: 'inj-p-cruiser-1', archetype: 'heavy_cruiser', entryEdge: 'left', y: 210 },
    { id: 'inj-p-cruiser-2', archetype: 'heavy_cruiser', entryEdge: 'left', y: 330 },
  ],
};
