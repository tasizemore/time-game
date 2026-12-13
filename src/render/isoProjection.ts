import type { Vec2 } from '../sim/tactical/types';

export const DEFAULT_ISO_MAP_WIDTH = 960;
export const DEFAULT_ISO_MAP_HEIGHT = 540;

export interface IsoUnitPose {
  x: number;
  y: number;
  facing: number;
}

export interface IsoHardpointOffset {
  offsetX: number;
  offsetY: number;
}

/**
 * Computes a uniform 2:1 isometric scale factor so the full tactical arena
 * diamond fits cleanly centered inside the target canvas bounds.
 */
export function getIsoScale(
  mapWidth: number,
  mapHeight: number,
  canvasWidth: number = mapWidth,
  canvasHeight: number = mapHeight,
): number {
  const span = Math.max(1, mapWidth + mapHeight);
  const scaleX = (canvasWidth * 0.92) / (span * 0.5);
  const scaleY = (canvasHeight * 0.86) / (span * 0.25);
  return Math.min(scaleX, scaleY);
}

/**
 * Projects a 2D tactical world coordinate into 2:1 isometric screen pixels.
 */
export function worldToIsoScreen(
  wx: number,
  wy: number,
  mapWidth: number,
  mapHeight: number,
  canvasWidth: number = mapWidth,
  canvasHeight: number = mapHeight,
): Vec2 {
  const scale = getIsoScale(mapWidth, mapHeight, canvasWidth, canvasHeight);
  const u = wx - mapWidth * 0.5;
  const v = wy - mapHeight * 0.5;
  return {
    x: (u - v) * 0.5 * scale + canvasWidth * 0.5,
    y: (u + v) * 0.25 * scale + canvasHeight * 0.5,
  };
}

/**
 * Exact inverse of `worldToIsoScreen`, converting 2:1 isometric screen pixels
 * back into tactical world coordinates.
 */
export function isoScreenToWorld(
  sx: number,
  sy: number,
  mapWidth: number,
  mapHeight: number,
  canvasWidth: number = mapWidth,
  canvasHeight: number = mapHeight,
): Vec2 {
  const scale = getIsoScale(mapWidth, mapHeight, canvasWidth, canvasHeight);
  const dx = (sx - canvasWidth * 0.5) / (0.5 * scale);
  const dy = (sy - canvasHeight * 0.5) / (0.25 * scale);
  const u = (dx + dy) * 0.5;
  const v = (dy - dx) * 0.5;
  return {
    x: u + mapWidth * 0.5,
    y: v + mapHeight * 0.5,
  };
}

/**
 * Rotates a unit-local `(localX, localY)` offset by `unit.facing` into world
 * coordinates and projects it through `worldToIsoScreen`.
 */
export function worldOffsetToIsoOffset(
  unit: IsoUnitPose,
  localX: number,
  localY: number,
  mapWidth: number = DEFAULT_ISO_MAP_WIDTH,
  mapHeight: number = DEFAULT_ISO_MAP_HEIGHT,
  canvasWidth: number = mapWidth,
  canvasHeight: number = mapHeight,
): Vec2 {
  const cos = Math.cos(unit.facing);
  const sin = Math.sin(unit.facing);
  const rx = localX * cos - localY * sin;
  const ry = localX * sin + localY * cos;
  return worldToIsoScreen(
    unit.x + rx,
    unit.y + ry,
    mapWidth,
    mapHeight,
    canvasWidth,
    canvasHeight,
  );
}

/**
 * Projects a world facing angle (radians) into the 2:1 isometric screen-space
 * heading angle for oriented ship silhouettes and directional accents.
 */
export function getIsoFacingAngle(unitFacing: number): number {
  const vx = Math.cos(unitFacing);
  const vy = Math.sin(unitFacing);
  return Math.atan2((vx + vy) * 0.25, (vx - vy) * 0.5);
}

/**
 * Computes the shared isometric screen position of a unit's hardpoint socket
 * so rendering and hit-testing align identically.
 */
export function getHardpointScreenPos(
  unit: IsoUnitPose,
  hp: IsoHardpointOffset,
  mapWidth: number,
  mapHeight: number,
  canvasWidth: number = mapWidth,
  canvasHeight: number = mapHeight,
): Vec2 {
  return worldOffsetToIsoOffset(
    unit,
    hp.offsetX,
    hp.offsetY,
    mapWidth,
    mapHeight,
    canvasWidth,
    canvasHeight,
  );
}

/**
 * Projects a world-space circle radius into an axis-aligned 2:1 isometric
 * ellipse radii pair `{ rx, ry }`.
 */
export function worldRadiusToIsoEllipse(
  worldRadius: number,
  mapWidth: number,
  mapHeight: number,
  canvasWidth: number = mapWidth,
  canvasHeight: number = mapHeight,
): { rx: number; ry: number } {
  const scale = getIsoScale(mapWidth, mapHeight, canvasWidth, canvasHeight);
  const rx = worldRadius * 0.5 * Math.SQRT2 * scale;
  return {
    rx,
    ry: rx * 0.5,
  };
}
