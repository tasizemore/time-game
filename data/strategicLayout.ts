export interface StrategicNodePosition {
  x: number;
  y: number;
}

export const STRATEGIC_MAP_WIDTH = 960;
export const STRATEGIC_MAP_HEIGHT = 420;
export const STRATEGIC_NODE_RADIUS = 34;

/**
 * Static 2D greybox coordinates for the 6-node strategic graph.
 * Left: Hegemony homeworld | Center: Neutral frontier | Right: Minor Faction strongholds.
 */
export const STRATEGIC_NODE_LAYOUT: Record<string, StrategicNodePosition> = {
  hegemony_home: { x: 135, y: 210 },
  neutral_alpha: { x: 375, y: 105 },
  neutral_beta: { x: 375, y: 315 },
  neutral_gamma: { x: 575, y: 210 },
  minor_bastion: { x: 810, y: 105 },
  minor_citadel: { x: 810, y: 315 },
};
