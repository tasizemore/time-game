import rawUnits from '../../../data/units.json';
import type { TacticalArchetypeId, UnitArchetypeDef } from './types';

export type TacticalUnitCatalog = Record<TacticalArchetypeId, UnitArchetypeDef>;

function validateUnitCatalog(raw: unknown): TacticalUnitCatalog {
  const catalog = raw as Record<string, UnitArchetypeDef>;
  const requiredIds: TacticalArchetypeId[] = [
    'light_corvette',
    'heavy_cruiser',
    'dreadnought',
    'strike_raider',
    'pulse_interceptor',
    'phase_cruiser',
    'defense_turret',
  ];

  for (const id of requiredIds) {
    const entry = catalog[id];
    if (!entry || entry.id !== id) {
      throw new Error(`Missing or invalid tactical unit archetype: ${id}`);
    }
  }

  return {
    light_corvette: { ...catalog.light_corvette! },
    heavy_cruiser: { ...catalog.heavy_cruiser! },
    dreadnought: { ...catalog.dreadnought! },
    strike_raider: { ...catalog.strike_raider! },
    pulse_interceptor: { ...catalog.pulse_interceptor! },
    phase_cruiser: { ...catalog.phase_cruiser! },
    defense_turret: { ...catalog.defense_turret! },
  };
}

export const DEFAULT_TACTICAL_UNITS: TacticalUnitCatalog = validateUnitCatalog(rawUnits);
