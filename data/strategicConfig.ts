import type { StrategicConfig } from '../src/sim/strategic/types';

/**
 * Default 6-node strategic graph and balance parameters:
 * - 1 Player Hegemony homeworld (`hegemony_home`)
 * - 3 Neutral nodes (`neutral_alpha`, `neutral_beta`, `neutral_gamma`)
 * - 2 Minor Faction nodes (`minor_bastion`, `minor_citadel`)
 */
export const DEFAULT_STRATEGIC_CONFIG: StrategicConfig = {
  startingAlloy: 60,
  startingChronoCharge: 40,
  chronoCostPerMassPerTurn: 2,
  eventHorizonTurns: 8,
  minorUpgradeIntervalTurns: 2,
  maxDefenseTier: 4,
  defenseTierPower: {
    1: 15,
    2: 35,
    3: 65,
    4: 110,
  },
  unitArchetypes: {
    militia: {
      id: 'militia',
      name: 'Garrison Militia',
      power: 8,
      mass: 1,
      alloyCost: 12,
    },
    frigate: {
      id: 'frigate',
      name: 'Hegemony Frigate',
      power: 12,
      mass: 1,
      alloyCost: 20,
    },
    cruiser: {
      id: 'cruiser',
      name: 'Hegemony Heavy Cruiser',
      power: 28,
      mass: 2,
      alloyCost: 45,
    },
    dreadnought: {
      id: 'dreadnought',
      name: 'Hegemony Dreadnought',
      power: 60,
      mass: 5,
      alloyCost: 90,
    },
  },
  nodes: [
    {
      id: 'hegemony_home',
      name: 'Hegemony Prime',
      owner: 'player',
      defenseTier: 2,
      alloyIncome: 20,
      chronoIncome: 15,
      initialFleet: ['frigate', 'frigate'],
      neighbors: ['neutral_alpha', 'neutral_beta'],
    },
    {
      id: 'neutral_alpha',
      name: 'Relay Alpha',
      owner: 'neutral',
      defenseTier: 1,
      alloyIncome: 10,
      chronoIncome: 0,
      initialFleet: ['militia'],
      neighbors: ['hegemony_home', 'neutral_gamma', 'minor_bastion'],
    },
    {
      id: 'neutral_beta',
      name: 'Belt Beta',
      owner: 'neutral',
      defenseTier: 1,
      alloyIncome: 10,
      chronoIncome: 0,
      initialFleet: ['militia'],
      neighbors: ['hegemony_home', 'neutral_gamma', 'minor_citadel'],
    },
    {
      id: 'neutral_gamma',
      name: 'Nexus Gamma',
      owner: 'neutral',
      defenseTier: 1,
      alloyIncome: 12,
      chronoIncome: 2,
      initialFleet: ['militia'],
      neighbors: ['neutral_alpha', 'neutral_beta', 'minor_bastion', 'minor_citadel'],
    },
    {
      id: 'minor_bastion',
      name: 'Ironhold Outpost',
      owner: 'minor',
      defenseTier: 1,
      alloyIncome: 15,
      chronoIncome: 0,
      initialFleet: ['militia'],
      neighbors: ['neutral_alpha', 'neutral_gamma'],
    },
    {
      id: 'minor_citadel',
      name: 'Vesper Reach',
      owner: 'minor',
      defenseTier: 1,
      alloyIncome: 15,
      chronoIncome: 0,
      initialFleet: ['militia'],
      neighbors: ['neutral_beta', 'neutral_gamma'],
    },
  ],
};
