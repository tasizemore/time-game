export interface StrategicNodePosition {
  x: number;
  y: number;
}

export const STRATEGIC_MAP_WIDTH = 960;
export const STRATEGIC_MAP_HEIGHT = 440;
export const STRATEGIC_NODE_RADIUS = 30;

/**
 * Static 2D greybox coordinates for the 9-node campaign graph (and 6-node sandbox fallback).
 * Left: Hegemony homeworld | Center: Frontier & Minor strongholds | Right: Rival homeworld.
 */
export const STRATEGIC_NODE_LAYOUT: Record<string, StrategicNodePosition> = {
  hegemony_home: { x: 105, y: 220 },
  neutral_alpha: { x: 295, y: 120 },
  neutral_beta: { x: 295, y: 320 },
  minor_bastion: { x: 480, y: 68 },
  neutral_gamma: { x: 480, y: 220 },
  minor_citadel: { x: 480, y: 372 },
  rival_delta: { x: 665, y: 120 },
  rival_epsilon: { x: 665, y: 320 },
  rival_home: { x: 855, y: 220 },
};
