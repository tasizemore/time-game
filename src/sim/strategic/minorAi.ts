import type { DefenseTier, StrategicConfig, StrategicState } from './types';

/**
 * Chronally blind Minor Faction AI:
 * Executed at end-of-turn (after battles resolve) for every node still owned by `'minor'`.
 * Every `minorUpgradeIntervalTurns` (default: 2 turns), upgrades `defenseTier` by +1 up to Tier 4.
 */
export function runMinorFactionTurn(
  state: StrategicState,
  config: StrategicConfig,
): void {
  for (const nodeId of state.nodeOrder) {
    const node = state.nodes[nodeId];
    if (!node) {
      continue;
    }

    if (node.owner !== 'minor') {
      node.minorTurnsHeld = 0;
      continue;
    }

    node.minorTurnsHeld += 1;
    if (
      node.minorTurnsHeld % config.minorUpgradeIntervalTurns === 0 &&
      node.defenseTier < config.maxDefenseTier
    ) {
      const prevTier = node.defenseTier;
      const nextTier = Math.min(
        config.maxDefenseTier,
        node.defenseTier + 1,
      ) as DefenseTier;
      node.defenseTier = nextTier;
      node.baseDefenseTier = nextTier;
      node.activeTurrets = Math.min(
        nextTier,
        (node.activeTurrets ?? prevTier) + (nextTier - prevTier),
      );
    }
  }
}
