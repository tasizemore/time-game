import rawUnits from '../../../data/units.json';
import type { TacticalArchetypeId, UnitArchetypeDef } from './types';

export type TacticalUnitCatalog = Record<TacticalArchetypeId, UnitArchetypeDef>;

function cloneArchetype(def: UnitArchetypeDef): UnitArchetypeDef {
  return {
    ...def,
    hardpoints: def.hardpoints ? def.hardpoints.map((hp) => ({ ...hp })) : [],
  };
}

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
    if (
      !entry ||
      entry.id !== id ||
      !entry.weaponClass ||
      typeof entry.sightRange !== 'number'
    ) {
      throw new Error(`Missing or invalid tactical unit archetype: ${id}`);
    }
  }

  return {
    light_corvette: cloneArchetype(catalog.light_corvette!),
    heavy_cruiser: cloneArchetype(catalog.heavy_cruiser!),
    dreadnought: cloneArchetype(catalog.dreadnought!),
    strike_raider: cloneArchetype(catalog.strike_raider!),
    pulse_interceptor: cloneArchetype(catalog.pulse_interceptor!),
    phase_cruiser: cloneArchetype(catalog.phase_cruiser!),
    defense_turret: cloneArchetype(catalog.defense_turret!),
  };
}

export const DEFAULT_TACTICAL_UNITS: TacticalUnitCatalog = validateUnitCatalog(rawUnits);
