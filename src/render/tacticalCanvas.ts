import type {
  TacticalObstacle,
  TacticalState,
  TacticalUnit,
  Vec2,
} from '../sim/tactical/types';
import {
  getHardpointScreenPos,
  getIsoFacingAngle,
  worldOffsetToIsoOffset,
  worldRadiusToIsoEllipse,
  worldToIsoScreen,
} from './isoProjection';

export interface SelectionBoxRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface HoveredHardpointOverlay {
  unitId: string;
  hardpointId: string;
  label: string;
  hp?: number;
  maxHp?: number;
}

export interface TacticalRenderOverlay {
  selectedUnitIds: ReadonlySet<string>;
  dragBox: SelectionBoxRect | null;
  attackMoveMode: boolean;
  hoveredHardpoint?: HoveredHardpointOverlay | null;
}

const COLORS = {
  voidBg: '#050914',
  fogFloor: '#070c18',
  fogGrid: '#111a2b',
  litFloor: '#0f172a',
  litGrid: '#1e293b',
  arenaBorder: '#334155',
  sightRim: 'rgba(56, 189, 248, 0.18)',
  edgeZone: 'rgba(250, 204, 21, 0.16)',
  edgeLine: '#facc15',
  playerOriginalFill: '#3b82f6',
  playerOriginalStroke: '#93c5fd',
  playerDorsalFill: '#60a5fa',
  playerTurretFill: '#1d4ed8',
  playerTurretStroke: '#bfdbfe',
  playerTurretRange: 'rgba(59, 130, 246, 0.22)',
  playerInjectedFill: '#06b6d4',
  playerInjectedStroke: '#facc15',
  playerInjectedDorsal: '#67e8f9',
  enemyShipFill: '#ef4444',
  enemyShipStroke: '#fca5a5',
  enemyDorsalFill: '#b91c1c',
  enemyTurretFill: '#991b1b',
  enemyTurretStroke: '#fecaca',
  turretRange: 'rgba(239, 68, 68, 0.2)',
  selectionRing: '#4ade80',
  boxSelectFill: 'rgba(74, 222, 128, 0.15)',
  boxSelectStroke: '#4ade80',
  moveOrder: '#4ade80',
  attackMoveOrder: '#f59e0b',
  attackTargetOrder: '#ef4444',
  laserPlayer: '#38bdf8',
  laserEnemy: '#fb923c',
  twinGold: '#facc15',
  hpBg: '#1e293b',
  hpBorder: '#020617',
  hpHigh: '#22c55e',
  hpMid: '#eab308',
  hpLow: '#ef4444',
} as const;

const VANGUARD_ARCHETYPES = new Set([
  'strike_raider',
  'pulse_interceptor',
  'phase_cruiser',
]);

function hashString(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function pseudoRand(seed: number): number {
  let x = (seed | 0) + 0x9e3779b9;
  x = Math.imul(x ^ (x >>> 16), 0x85ebca6b);
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35);
  return ((x ^ (x >>> 16)) >>> 0) / 4294967296;
}

export function resizeTacticalCanvas(
  canvas: HTMLCanvasElement,
  logicalWidth: number,
  logicalHeight: number,
): CanvasRenderingContext2D {
  const dpr = Math.max(1, window.devicePixelRatio || 1);
  const targetWidth = Math.round(logicalWidth * dpr);
  const targetHeight = Math.round(logicalHeight * dpr);

  if (canvas.width !== targetWidth || canvas.height !== targetHeight) {
    canvas.width = targetWidth;
    canvas.height = targetHeight;
  }

  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Could not acquire 2D canvas rendering context');
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return ctx;
}

function traceArenaDiamond(
  ctx: CanvasRenderingContext2D,
  mapW: number,
  mapH: number,
): void {
  const c0 = worldToIsoScreen(0, 0, mapW, mapH, mapW, mapH);
  const c1 = worldToIsoScreen(mapW, 0, mapW, mapH, mapW, mapH);
  const c2 = worldToIsoScreen(mapW, mapH, mapW, mapH, mapW, mapH);
  const c3 = worldToIsoScreen(0, mapH, mapW, mapH, mapW, mapH);

  ctx.beginPath();
  ctx.moveTo(c0.x, c0.y);
  ctx.lineTo(c1.x, c1.y);
  ctx.lineTo(c2.x, c2.y);
  ctx.lineTo(c3.x, c3.y);
  ctx.closePath();
}

function drawIsoGridLines(
  ctx: CanvasRenderingContext2D,
  mapW: number,
  mapH: number,
  strokeColor: string,
): void {
  const step = 60;
  ctx.strokeStyle = strokeColor;
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let x = step; x < mapW; x += step) {
    const a = worldToIsoScreen(x, 0, mapW, mapH, mapW, mapH);
    const b = worldToIsoScreen(x, mapH, mapW, mapH, mapW, mapH);
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
  }
  for (let y = step; y < mapH; y += step) {
    const a = worldToIsoScreen(0, y, mapW, mapH, mapW, mapH);
    const b = worldToIsoScreen(mapW, y, mapW, mapH, mapW, mapH);
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
  }
  ctx.stroke();
}

function drawInjectionEdgeStrip(
  ctx: CanvasRenderingContext2D,
  mapW: number,
  mapH: number,
): void {
  const edgeW = Math.min(56, mapW);
  const p0 = worldToIsoScreen(0, 0, mapW, mapH, mapW, mapH);
  const p1 = worldToIsoScreen(edgeW, 0, mapW, mapH, mapW, mapH);
  const p2 = worldToIsoScreen(edgeW, mapH, mapW, mapH, mapW, mapH);
  const p3 = worldToIsoScreen(0, mapH, mapW, mapH, mapW, mapH);

  ctx.fillStyle = COLORS.edgeZone;
  ctx.beginPath();
  ctx.moveTo(p0.x, p0.y);
  ctx.lineTo(p1.x, p1.y);
  ctx.lineTo(p2.x, p2.y);
  ctx.lineTo(p3.x, p3.y);
  ctx.closePath();
  ctx.fill();

  ctx.strokeStyle = COLORS.edgeLine;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(p1.x, p1.y);
  ctx.lineTo(p2.x, p2.y);
  ctx.stroke();
}

function drawArenaAndFogOfWar(
  ctx: CanvasRenderingContext2D,
  state: TacticalState,
): void {
  const mapW = state.mapWidth;
  const mapH = state.mapHeight;

  ctx.fillStyle = COLORS.voidBg;
  ctx.fillRect(0, 0, mapW, mapH);

  // Base fog-of-war arena diamond + dim grid.
  ctx.save();
  traceArenaDiamond(ctx, mapW, mapH);
  ctx.fillStyle = COLORS.fogFloor;
  ctx.fill();
  ctx.clip();
  drawIsoGridLines(ctx, mapW, mapH, COLORS.fogGrid);
  ctx.restore();

  const alivePlayerUnits = state.units.filter(
    (u) => u.alive && u.team === 'player',
  );

  // Lit union of friendly LOS sight ellipses (nonzero winding avoids overlap artifacts).
  if (alivePlayerUnits.length > 0) {
    ctx.save();
    traceArenaDiamond(ctx, mapW, mapH);
    ctx.clip();

    ctx.beginPath();
    for (const unit of alivePlayerUnits) {
      const center = worldToIsoScreen(unit.x, unit.y, mapW, mapH, mapW, mapH);
      const { rx, ry } = worldRadiusToIsoEllipse(
        unit.sightRange,
        mapW,
        mapH,
        mapW,
        mapH,
      );
      ctx.moveTo(center.x + rx, center.y);
      ctx.ellipse(center.x, center.y, rx, ry, 0, 0, Math.PI * 2);
    }
    ctx.clip('nonzero');

    traceArenaDiamond(ctx, mapW, mapH);
    ctx.fillStyle = COLORS.litFloor;
    ctx.fill();
    drawIsoGridLines(ctx, mapW, mapH, COLORS.litGrid);

    if (state.hasInjectedUnits) {
      drawInjectionEdgeStrip(ctx, mapW, mapH);
    }
    ctx.restore();

    // Subtle bright rim around friendly sight ellipses clipped to the arena diamond.
    ctx.save();
    traceArenaDiamond(ctx, mapW, mapH);
    ctx.clip();
    ctx.strokeStyle = COLORS.sightRim;
    ctx.lineWidth = 1;
    for (const unit of alivePlayerUnits) {
      const center = worldToIsoScreen(unit.x, unit.y, mapW, mapH, mapW, mapH);
      const { rx, ry } = worldRadiusToIsoEllipse(
        unit.sightRange,
        mapW,
        mapH,
        mapW,
        mapH,
      );
      ctx.beginPath();
      ctx.ellipse(center.x, center.y, rx, ry, 0, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
  }

  // Crisp outer arena border.
  traceArenaDiamond(ctx, mapW, mapH);
  ctx.strokeStyle = COLORS.arenaBorder;
  ctx.lineWidth = 1.5;
  ctx.stroke();
}

function drawObstacles(
  ctx: CanvasRenderingContext2D,
  obstacles: readonly TacticalObstacle[],
  mapW: number,
  mapH: number,
): void {
  for (const obs of obstacles) {
    const center = worldToIsoScreen(obs.x, obs.y, mapW, mapH, mapW, mapH);
    const { rx, ry } = worldRadiusToIsoEllipse(
      obs.radius,
      mapW,
      mapH,
      mapW,
      mapH,
    );

    if (obs.kind === 'nebula') {
      ctx.save();
      ctx.fillStyle = 'rgba(147, 51, 234, 0.2)';
      ctx.beginPath();
      ctx.ellipse(center.x, center.y, rx, ry, 0, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = 'rgba(168, 85, 247, 0.16)';
      ctx.beginPath();
      ctx.ellipse(
        center.x - rx * 0.22,
        center.y - ry * 0.15,
        rx * 0.58,
        ry * 0.55,
        0,
        0,
        Math.PI * 2,
      );
      ctx.fill();

      ctx.strokeStyle = 'rgba(192, 132, 252, 0.72)';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.ellipse(center.x, center.y, rx, ry, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    } else {
      // Asteroid: faceted grey rock polygon with 2.5D iso depth skirt.
      const seed = hashString(obs.id);
      const vertexCount = 9;
      const topVerts: Vec2[] = [];
      for (let i = 0; i < vertexCount; i += 1) {
        const angle = (i / vertexCount) * Math.PI * 2;
        const radScale = 0.78 + pseudoRand(seed + i * 31) * 0.28;
        const wx = obs.x + Math.cos(angle) * obs.radius * radScale;
        const wy = obs.y + Math.sin(angle) * obs.radius * radScale;
        topVerts.push(worldToIsoScreen(wx, wy, mapW, mapH, mapW, mapH));
      }

      ctx.save();
      // Lower 2.5D bevel shadow
      ctx.fillStyle = '#334155';
      ctx.beginPath();
      topVerts.forEach((v, idx) => {
        if (idx === 0) ctx.moveTo(v.x, v.y + 6);
        else ctx.lineTo(v.x, v.y + 6);
      });
      ctx.closePath();
      ctx.fill();

      // Main faceted asteroid body
      ctx.fillStyle = '#475569';
      ctx.strokeStyle = '#94a3b8';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      topVerts.forEach((v, idx) => {
        if (idx === 0) ctx.moveTo(v.x, v.y);
        else ctx.lineTo(v.x, v.y);
      });
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Inner ridge highlight
      ctx.strokeStyle = '#64748b';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(topVerts[0]!.x, topVerts[0]!.y);
      ctx.lineTo(center.x, center.y - 2);
      ctx.lineTo(topVerts[4]!.x, topVerts[4]!.y);
      ctx.moveTo(center.x, center.y - 2);
      ctx.lineTo(topVerts[7]!.x, topVerts[7]!.y);
      ctx.stroke();
      ctx.restore();
    }
  }
}

function drawTurretRanges(
  ctx: CanvasRenderingContext2D,
  units: readonly TacticalUnit[],
  visibleEnemyIds: ReadonlySet<string>,
  mapW: number,
  mapH: number,
): void {
  ctx.lineWidth = 1;
  for (const unit of units) {
    if (!unit.alive || !unit.isStatic) continue;
    if (unit.team === 'enemy' && !visibleEnemyIds.has(unit.id)) continue;

    const center = worldToIsoScreen(unit.x, unit.y, mapW, mapH, mapW, mapH);
    const { rx, ry } = worldRadiusToIsoEllipse(
      unit.range,
      mapW,
      mapH,
      mapW,
      mapH,
    );
    ctx.strokeStyle =
      unit.team === 'player' ? COLORS.playerTurretRange : COLORS.turretRange;
    ctx.beginPath();
    ctx.ellipse(center.x, center.y, rx, ry, 0, 0, Math.PI * 2);
    ctx.stroke();
  }
}

function drawSelectedOrderMarkers(
  ctx: CanvasRenderingContext2D,
  state: TacticalState,
  selectedIds: ReadonlySet<string>,
  visibleEnemyIds: ReadonlySet<string>,
): void {
  const mapW = state.mapWidth;
  const mapH = state.mapHeight;
  const unitById = new Map<string, TacticalUnit>();
  for (const unit of state.units) {
    unitById.set(unit.id, unit);
  }

  for (const unit of state.units) {
    if (!unit.alive || !selectedIds.has(unit.id)) continue;

    const order = unit.order;
    if (order.type === 'idle') continue;

    let tx: number;
    let ty: number;
    let color: string;

    if (order.type === 'move') {
      tx = order.target.x;
      ty = order.target.y;
      color = COLORS.moveOrder;
    } else if (order.type === 'attack_move') {
      tx = order.target.x;
      ty = order.target.y;
      color = COLORS.attackMoveOrder;
    } else {
      const target = unitById.get(order.targetUnitId);
      if (
        !target ||
        !target.alive ||
        (target.team === 'enemy' && !visibleEnemyIds.has(target.id))
      ) {
        continue;
      }
      if (order.targetHardpointId) {
        const hp = target.hardpoints.find(
          (h) => h.id === order.targetHardpointId && h.alive,
        );
        if (hp) {
          const hpPos = getHardpointScreenPos(
            target,
            hp,
            mapW,
            mapH,
            mapW,
            mapH,
          );
          const fromPos = worldToIsoScreen(
            unit.x,
            unit.y,
            mapW,
            mapH,
            mapW,
            mapH,
          );
          ctx.save();
          ctx.strokeStyle = COLORS.attackTargetOrder;
          ctx.globalAlpha = 0.55;
          ctx.lineWidth = 1.2;
          ctx.setLineDash([4, 3]);
          ctx.beginPath();
          ctx.moveTo(fromPos.x, fromPos.y);
          ctx.lineTo(hpPos.x, hpPos.y);
          ctx.stroke();
          ctx.restore();
          continue;
        }
      }
      tx = target.x;
      ty = target.y;
      color = COLORS.attackTargetOrder;
    }

    const fromPos = worldToIsoScreen(unit.x, unit.y, mapW, mapH, mapW, mapH);
    const toPos = worldToIsoScreen(tx, ty, mapW, mapH, mapW, mapH);

    ctx.save();
    ctx.strokeStyle = color;
    ctx.globalAlpha = 0.45;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(fromPos.x, fromPos.y);
    ctx.lineTo(toPos.x, toPos.y);
    ctx.stroke();

    ctx.globalAlpha = 0.9;
    ctx.fillStyle = color;
    ctx.fillRect(toPos.x - 2.5, toPos.y - 2.5, 5, 5);
    ctx.restore();
  }
}

function traceIsoLocalPoly(
  ctx: CanvasRenderingContext2D,
  unit: TacticalUnit,
  points: readonly [number, number][],
  mapW: number,
  mapH: number,
  elevationY = 0,
): void {
  ctx.beginPath();
  for (let i = 0; i < points.length; i += 1) {
    const [lx, ly] = points[i]!;
    const p = worldOffsetToIsoOffset(unit, lx, ly, mapW, mapH, mapW, mapH);
    if (i === 0) ctx.moveTo(p.x, p.y - elevationY);
    else ctx.lineTo(p.x, p.y - elevationY);
  }
  ctx.closePath();
}

function getUnitPalette(unit: TacticalUnit): {
  fill: string;
  stroke: string;
  dorsal: string;
  strokeWidth: number;
} {
  if (unit.team === 'player') {
    if (unit.isStatic) {
      return {
        fill: COLORS.playerTurretFill,
        stroke: COLORS.playerTurretStroke,
        dorsal: '#3b82f6',
        strokeWidth: 1.5,
      };
    }
    if (unit.origin === 'injected') {
      return {
        fill: COLORS.playerInjectedFill,
        stroke: COLORS.playerInjectedStroke,
        dorsal: COLORS.playerInjectedDorsal,
        strokeWidth: 2,
      };
    }
    return {
      fill: COLORS.playerOriginalFill,
      stroke: COLORS.playerOriginalStroke,
      dorsal: COLORS.playerDorsalFill,
      strokeWidth: 1.5,
    };
  }

  if (unit.isStatic) {
    return {
      fill: COLORS.enemyTurretFill,
      stroke: COLORS.enemyTurretStroke,
      dorsal: '#ef4444',
      strokeWidth: 1.5,
    };
  }
  return {
    fill: COLORS.enemyShipFill,
    stroke: COLORS.enemyShipStroke,
    dorsal: COLORS.enemyDorsalFill,
    strokeWidth: 1.5,
  };
}

function drawUnitShape(
  ctx: CanvasRenderingContext2D,
  unit: TacticalUnit,
  mapW: number,
  mapH: number,
): void {
  const { fill, stroke, dorsal, strokeWidth } = getUnitPalette(unit);
  const r = unit.radius;

  ctx.save();
  ctx.lineWidth = strokeWidth;
  ctx.lineJoin = 'round';

  if (unit.archetype === 'defense_turret' || unit.isStatic) {
    // Fortified isometric square turret bunker + octagonal cap + rotating barrel.
    const basePoly: [number, number][] = [
      [-r * 0.95, -r * 0.95],
      [r * 0.95, -r * 0.95],
      [r * 0.95, r * 0.95],
      [-r * 0.95, r * 0.95],
    ];
    // 2.5D depth skirt
    ctx.fillStyle = '#0f172a';
    traceIsoLocalPoly(ctx, unit, basePoly, mapW, mapH, -3);
    ctx.fill();

    ctx.fillStyle = fill;
    ctx.strokeStyle = stroke;
    traceIsoLocalPoly(ctx, unit, basePoly, mapW, mapH, 0);
    ctx.fill();
    ctx.stroke();

    // Armored octagonal turret cap
    const capPoly: [number, number][] = [
      [r * 0.55, -r * 0.26],
      [r * 0.55, r * 0.26],
      [r * 0.26, r * 0.55],
      [-r * 0.26, r * 0.55],
      [-r * 0.55, r * 0.26],
      [-r * 0.55, -r * 0.26],
      [-r * 0.26, -r * 0.55],
      [r * 0.26, -r * 0.55],
    ];
    ctx.fillStyle = dorsal;
    traceIsoLocalPoly(ctx, unit, capPoly, mapW, mapH, 3.5);
    ctx.fill();
    ctx.stroke();

    // Heavy barrel
    const bStart = worldOffsetToIsoOffset(unit, 0, 0, mapW, mapH, mapW, mapH);
    const bEnd = worldOffsetToIsoOffset(
      unit,
      r * 1.35,
      0,
      mapW,
      mapH,
      mapW,
      mapH,
    );
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(bStart.x, bStart.y - 3.5);
    ctx.lineTo(bEnd.x, bEnd.y - 3.5);
    ctx.stroke();
    ctx.restore();
    return;
  }

  if (VANGUARD_ARCHETYPES.has(unit.archetype)) {
    // Vanguard: sleek sailing-ship inspired prow with swept outrigger fins / crescent sails.
    const sailSweep = unit.archetype === 'strike_raider' ? 1.05 : 1.22;
    const portSail: [number, number][] = [
      [r * 0.35, -r * 0.28],
      [-r * 0.35, -r * sailSweep],
      [-r * 1.05, -r * (sailSweep * 0.72)],
      [-r * 0.5, -r * 0.28],
    ];
    const starboardSail: [number, number][] = [
      [r * 0.35, r * 0.28],
      [-r * 0.35, r * sailSweep],
      [-r * 1.05, r * (sailSweep * 0.72)],
      [-r * 0.5, r * 0.28],
    ];
    const prowHull: [number, number][] = [
      [r * 1.45, 0],
      [r * 0.35, -r * 0.36],
      [-r * 1.1, -r * 0.3],
      [-r * 0.8, 0],
      [-r * 1.1, r * 0.3],
      [r * 0.35, r * 0.36],
    ];
    const dorsalKeel: [number, number][] = [
      [r * 0.75, 0],
      [-r * 0.25, -r * 0.16],
      [-r * 0.85, 0],
      [-r * 0.25, r * 0.16],
    ];

    ctx.fillStyle = dorsal;
    ctx.strokeStyle = stroke;
    traceIsoLocalPoly(ctx, unit, portSail, mapW, mapH, 1);
    ctx.fill();
    ctx.stroke();
    traceIsoLocalPoly(ctx, unit, starboardSail, mapW, mapH, 1);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = fill;
    traceIsoLocalPoly(ctx, unit, prowHull, mapW, mapH, 1.5);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = dorsal;
    traceIsoLocalPoly(ctx, unit, dorsalKeel, mapW, mapH, 4.5);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
    return;
  }

  if (unit.team === 'enemy') {
    // Enemy / Directorate: broad industrial twin-prong / heavy octagonal armored hull.
    const hullPoly: [number, number][] = [
      [r * 1.25, -r * 0.58],
      [r * 1.25, -r * 0.22],
      [r * 0.55, -r * 0.16],
      [r * 0.55, r * 0.16],
      [r * 1.25, r * 0.22],
      [r * 1.25, r * 0.58],
      [r * 0.45, r * 0.88],
      [-r * 0.75, r * 0.88],
      [-r * 1.15, r * 0.45],
      [-r * 1.15, -r * 0.45],
      [-r * 0.75, -r * 0.88],
      [r * 0.45, -r * 0.88],
    ];
    const reactorPoly: [number, number][] = [
      [r * 0.25, -r * 0.42],
      [r * 0.25, r * 0.42],
      [-r * 0.65, r * 0.42],
      [-r * 0.85, 0],
      [-r * 0.65, -r * 0.42],
    ];

    ctx.fillStyle = '#0f172a';
    traceIsoLocalPoly(ctx, unit, hullPoly, mapW, mapH, -2.5);
    ctx.fill();

    ctx.fillStyle = fill;
    ctx.strokeStyle = stroke;
    traceIsoLocalPoly(ctx, unit, hullPoly, mapW, mapH, 0.5);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = dorsal;
    traceIsoLocalPoly(ctx, unit, reactorPoly, mapW, mapH, 3.5);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
    return;
  }

  // Hegemony (player corvette/cruiser/dreadnought): sharp angular stepped wedge + dorsal command fin.
  const wedgePoly: [number, number][] =
    unit.archetype === 'light_corvette'
      ? [
          [r * 1.38, 0],
          [r * 0.3, -r * 0.5],
          [-r * 0.2, -r * 0.85],
          [-r * 1.05, -r * 0.7],
          [-r * 0.7, 0],
          [-r * 1.05, r * 0.7],
          [-r * 0.2, r * 0.85],
          [r * 0.3, r * 0.5],
        ]
      : [
          [r * 1.4, -r * 0.22],
          [r * 1.4, r * 0.22],
          [r * 0.55, r * 0.58],
          [r * 0.15, r * 0.84],
          [-r * 1.2, r * 0.82],
          [-r * 0.98, 0],
          [-r * 1.2, -r * 0.82],
          [r * 0.15, -r * 0.84],
          [r * 0.55, -r * 0.58],
        ];

  const dorsalFin: [number, number][] = [
    [r * 0.55, 0],
    [-r * 0.35, -r * 0.26],
    [-r * 0.9, 0],
    [-r * 0.35, r * 0.26],
  ];

  // 2.5D hull shadow skirt
  ctx.fillStyle = '#090f1d';
  traceIsoLocalPoly(ctx, unit, wedgePoly, mapW, mapH, -2.5);
  ctx.fill();

  ctx.fillStyle = fill;
  ctx.strokeStyle = stroke;
  traceIsoLocalPoly(ctx, unit, wedgePoly, mapW, mapH, 0.5);
  ctx.fill();
  ctx.stroke();

  if (unit.archetype === 'dreadnought') {
    const midDeck: [number, number][] = [
      [r * 0.9, -r * 0.18],
      [r * 0.9, r * 0.18],
      [-r * 0.15, r * 0.48],
      [-r * 0.95, r * 0.42],
      [-r * 0.95, -r * 0.42],
      [-r * 0.15, -r * 0.48],
    ];
    ctx.fillStyle = dorsal;
    traceIsoLocalPoly(ctx, unit, midDeck, mapW, mapH, 3);
    ctx.fill();
    ctx.stroke();
  }

  ctx.fillStyle = dorsal;
  traceIsoLocalPoly(
    ctx,
    unit,
    dorsalFin,
    mapW,
    mapH,
    unit.archetype === 'dreadnought' ? 6 : 3.5,
  );
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

function drawShieldBubble(
  ctx: CanvasRenderingContext2D,
  unit: TacticalUnit,
  mapW: number,
  mapH: number,
): void {
  const shieldHp = unit.hardpoints.find(
    (h) => h.role === 'shields' && h.alive && h.maxHp > 0,
  );
  if (!shieldHp) return;

  const ratio = Math.max(0, Math.min(1, shieldHp.hp / shieldHp.maxHp));
  const center = worldToIsoScreen(unit.x, unit.y, mapW, mapH, mapW, mapH);
  const { rx, ry } = worldRadiusToIsoEllipse(
    unit.radius * 1.48,
    mapW,
    mapH,
    mapW,
    mapH,
  );

  ctx.save();
  ctx.fillStyle = `rgba(34, 211, 238, ${(0.05 + 0.13 * ratio).toFixed(3)})`;
  ctx.strokeStyle = `rgba(56, 189, 248, ${(0.28 + 0.52 * ratio).toFixed(3)})`;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.ellipse(center.x, center.y - 1, rx, ry, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

function drawLayeredDamageVfx(
  ctx: CanvasRenderingContext2D,
  unit: TacticalUnit,
  tick: number,
  mapW: number,
  mapH: number,
): void {
  const hpRatio = unit.maxHp > 0 ? unit.hp / unit.maxHp : 1;
  const r = unit.radius;
  const unitSeed =
    hashString(unit.id) ^ Math.round(unit.x * 13 + unit.y * 29);

  // < 65% HP: Jagged hull scar strokes.
  if (hpRatio < 0.65) {
    ctx.save();
    const s1a = worldOffsetToIsoOffset(
      unit,
      r * 0.45,
      -r * 0.35,
      mapW,
      mapH,
      mapW,
      mapH,
    );
    const s1b = worldOffsetToIsoOffset(
      unit,
      r * 0.05,
      r * 0.05,
      mapW,
      mapH,
      mapW,
      mapH,
    );
    const s1c = worldOffsetToIsoOffset(
      unit,
      -r * 0.35,
      -r * 0.18,
      mapW,
      mapH,
      mapW,
      mapH,
    );
    ctx.strokeStyle = '#334155';
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.moveTo(s1a.x, s1a.y - 2);
    ctx.lineTo(s1b.x, s1b.y - 2);
    ctx.lineTo(s1c.x, s1c.y - 2);
    ctx.stroke();

    ctx.strokeStyle = '#f97316';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(s1a.x, s1a.y - 2);
    ctx.lineTo(s1b.x, s1b.y - 2);
    ctx.lineTo(s1c.x, s1c.y - 2);
    ctx.stroke();

    const s2a = worldOffsetToIsoOffset(
      unit,
      -r * 0.25,
      r * 0.35,
      mapW,
      mapH,
      mapW,
      mapH,
    );
    const s2b = worldOffsetToIsoOffset(
      unit,
      -r * 0.68,
      r * 0.05,
      mapW,
      mapH,
      mapW,
      mapH,
    );
    ctx.strokeStyle = '#475569';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(s2a.x, s2a.y - 2);
    ctx.lineTo(s2b.x, s2b.y - 2);
    ctx.stroke();
    ctx.restore();
  }

  // < 35% HP: Deterministic flickering cyan/amber electric arcs + venting/fire plumes.
  if (hpRatio < 0.35) {
    ctx.save();
    const arcPhase = (tick + unitSeed) % 10;
    if (arcPhase < 6) {
      const a0 = worldOffsetToIsoOffset(
        unit,
        r * 0.4,
        -r * 0.25,
        mapW,
        mapH,
        mapW,
        mapH,
      );
      const a1 = worldOffsetToIsoOffset(
        unit,
        (pseudoRand(unitSeed + tick * 7) - 0.5) * r * 0.6,
        (pseudoRand(unitSeed + tick * 13) - 0.5) * r * 0.6,
        mapW,
        mapH,
        mapW,
        mapH,
      );
      const a2 = worldOffsetToIsoOffset(
        unit,
        -r * 0.5,
        r * 0.3,
        mapW,
        mapH,
        mapW,
        mapH,
      );
      ctx.strokeStyle = arcPhase % 2 === 0 ? '#38bdf8' : '#fbbf24';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(a0.x, a0.y - 3);
      ctx.lineTo(a1.x, a1.y - 5);
      ctx.lineTo(a2.x, a2.y - 2);
      ctx.stroke();
    }

    // Orange venting/fire triangle plumes.
    const flameAnchor = worldOffsetToIsoOffset(
      unit,
      -r * 0.2,
      0,
      mapW,
      mapH,
      mapW,
      mapH,
    );
    const flicker = 5 + ((tick + unitSeed) % 5) * 1.4;
    ctx.fillStyle = 'rgba(249, 115, 22, 0.85)';
    ctx.beginPath();
    ctx.moveTo(flameAnchor.x - 4, flameAnchor.y - 2);
    ctx.lineTo(flameAnchor.x + 1, flameAnchor.y - 2 - flicker);
    ctx.lineTo(flameAnchor.x + 4, flameAnchor.y - 2);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = 'rgba(253, 224, 71, 0.9)';
    ctx.beginPath();
    ctx.moveTo(flameAnchor.x - 2, flameAnchor.y - 2);
    ctx.lineTo(flameAnchor.x + 0.5, flameAnchor.y - 2 - flicker * 0.55);
    ctx.lineTo(flameAnchor.x + 2, flameAnchor.y - 2);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  // Destroyed engines: deterministic grey smoke/drift pips behind ship.
  const engineHps = unit.hardpoints.filter((h) => h.role === 'engines');
  if (engineHps.length > 0 && engineHps.every((h) => !h.alive)) {
    ctx.save();
    for (let i = 0; i < 3; i += 1) {
      const phase = ((tick + i * 7 + unitSeed) % 21) / 21;
      const lx = -r * (1.1 + phase * 1.15);
      const ly = ((i - 1) * 0.28 + (phase - 0.5) * 0.2) * r;
      const p = worldOffsetToIsoOffset(unit, lx, ly, mapW, mapH, mapW, mapH);
      ctx.fillStyle = `rgba(148, 163, 184, ${(0.65 * (1 - phase)).toFixed(2)})`;
      ctx.beginPath();
      ctx.arc(p.x, p.y - phase * 5, 2.2 + phase * 2.2, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }
}

function drawHardpointsAndBadges(
  ctx: CanvasRenderingContext2D,
  unit: TacticalUnit,
  overlay: TacticalRenderOverlay,
  focusedHardpoints: ReadonlySet<string>,
  mapW: number,
  mapH: number,
): void {
  if (unit.hardpoints.length === 0) return;

  const isoFacing = getIsoFacingAngle(unit.facing);

  for (const hp of unit.hardpoints) {
    const pos = getHardpointScreenPos(unit, hp, mapW, mapH, mapW, mapH);
    const isHovered =
      overlay.hoveredHardpoint?.unitId === unit.id &&
      overlay.hoveredHardpoint?.hardpointId === hp.id;
    const isFocused = focusedHardpoints.has(`${unit.id}:${hp.id}`);

    ctx.save();
    ctx.translate(pos.x, pos.y - 3);

    if (hp.alive) {
      const roleColor =
        hp.role === 'shields'
          ? '#22d3ee'
          : hp.role === 'weapons'
            ? '#f59e0b'
            : '#a3e635';
      ctx.fillStyle = roleColor;
      ctx.strokeStyle = '#020617';
      ctx.lineWidth = 1.2;

      if (hp.role === 'shields') {
        ctx.beginPath();
        ctx.moveTo(0, -4);
        ctx.lineTo(4, 0);
        ctx.lineTo(0, 4);
        ctx.lineTo(-4, 0);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      } else if (hp.role === 'weapons') {
        ctx.beginPath();
        ctx.rect(-3.2, -3.2, 6.4, 6.4);
        ctx.fill();
        ctx.stroke();
      } else {
        ctx.rotate(isoFacing);
        ctx.beginPath();
        ctx.moveTo(4, 0);
        ctx.lineTo(-3.2, -3.2);
        ctx.lineTo(-1.8, 0);
        ctx.lineTo(-3.2, 3.2);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      }
    } else {
      ctx.fillStyle = 'rgba(15, 23, 42, 0.85)';
      ctx.beginPath();
      ctx.arc(0, 0, 4, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = '#ef4444';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(-3, -3);
      ctx.lineTo(3, 3);
      ctx.moveTo(3, -3);
      ctx.lineTo(-3, 3);
      ctx.stroke();
    }

    ctx.restore();

    if (isHovered || isFocused) {
      ctx.save();
      ctx.strokeStyle = '#facc15';
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.arc(pos.x, pos.y - 3, 7.5, 0, Math.PI * 2);
      ctx.stroke();

      const hpText =
        isHovered && overlay.hoveredHardpoint?.hp !== undefined
          ? `[${hp.label.toUpperCase()} ${hp.hp}/${hp.maxHp}]`
          : `[${hp.label.toUpperCase()}]`;
      ctx.font = 'bold 10px ui-monospace, SFMono-Regular, Menlo, monospace';
      const textWidth = ctx.measureText(hpText).width;
      const boxW = textWidth + 10;
      const boxH = 15;
      const bx = Math.max(4, Math.min(mapW - boxW - 4, pos.x - boxW / 2));
      const by = Math.max(4, pos.y - 26);

      ctx.fillStyle = 'rgba(2, 6, 23, 0.9)';
      ctx.strokeStyle = '#facc15';
      ctx.lineWidth = 1;
      ctx.fillRect(bx, by, boxW, boxH);
      ctx.strokeRect(bx + 0.5, by + 0.5, boxW, boxH);

      ctx.fillStyle = '#fef08a';
      ctx.textBaseline = 'middle';
      ctx.fillText(hpText, bx + 5, by + boxH / 2 + 0.5);
      ctx.restore();
    }
  }
}

function drawHealthBar(
  ctx: CanvasRenderingContext2D,
  unit: TacticalUnit,
  screenPos: Vec2,
): void {
  const barWidth = Math.max(24, unit.radius * 1.75);
  const barHeight = 4;
  const x = screenPos.x - barWidth / 2;
  const y = screenPos.y - unit.radius * 0.85 - 12;
  const ratio = Math.max(0, Math.min(1, unit.hp / unit.maxHp));

  ctx.fillStyle = COLORS.hpBg;
  ctx.fillRect(x, y, barWidth, barHeight);

  ctx.fillStyle =
    ratio > 0.55 ? COLORS.hpHigh : ratio > 0.25 ? COLORS.hpMid : COLORS.hpLow;
  ctx.fillRect(x, y, barWidth * ratio, barHeight);

  ctx.strokeStyle = COLORS.hpBorder;
  ctx.lineWidth = 1;
  ctx.strokeRect(x, y, barWidth, barHeight);

  if (unit.isTwin) {
    ctx.save();
    ctx.font = 'bold 9px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillStyle = COLORS.twinGold;
    ctx.textAlign = 'center';
    ctx.fillText('TWIN', screenPos.x, y - 3);
    ctx.restore();
  }
}

function drawTwinTethers(
  ctx: CanvasRenderingContext2D,
  units: readonly TacticalUnit[],
  mapW: number,
  mapH: number,
): void {
  const groups = new Map<string, TacticalUnit[]>();
  for (const unit of units) {
    if (!unit.isTwin || !unit.lineageRootId) continue;
    const list = groups.get(unit.lineageRootId);
    if (list) list.push(unit);
    else groups.set(unit.lineageRootId, [unit]);
  }

  ctx.save();
  ctx.strokeStyle = 'rgba(250, 204, 21, 0.65)';
  ctx.lineWidth = 1.4;
  ctx.setLineDash([5, 4]);
  for (const list of groups.values()) {
    if (list.length < 2) continue;
    for (let i = 0; i < list.length - 1; i += 1) {
      const a = worldToIsoScreen(
        list[i]!.x,
        list[i]!.y,
        mapW,
        mapH,
        mapW,
        mapH,
      );
      const b = worldToIsoScreen(
        list[i + 1]!.x,
        list[i + 1]!.y,
        mapW,
        mapH,
        mapW,
        mapH,
      );
      const midX = (a.x + b.x) * 0.5;
      const midY = (a.y + b.y) * 0.5 - 12;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.quadraticCurveTo(midX, midY, b.x, b.y);
      ctx.stroke();
    }
  }
  ctx.restore();
}

function drawLasers(
  ctx: CanvasRenderingContext2D,
  state: TacticalState,
): void {
  const mapW = state.mapWidth;
  const mapH = state.mapHeight;
  for (const beam of state.activeLasers) {
    const from = worldToIsoScreen(beam.fromX, beam.fromY, mapW, mapH, mapW, mapH);
    const to = worldToIsoScreen(beam.toX, beam.toY, mapW, mapH, mapW, mapH);
    const color = beam.team === 'player' ? COLORS.laserPlayer : COLORS.laserEnemy;

    ctx.save();
    ctx.strokeStyle = color;
    ctx.globalAlpha = 0.35;
    ctx.lineWidth = beam.team === 'player' ? 4.5 : 3.8;
    ctx.beginPath();
    ctx.moveTo(from.x, from.y - 2);
    ctx.lineTo(to.x, to.y - 2);
    ctx.stroke();

    ctx.globalAlpha = 1;
    ctx.lineWidth = beam.team === 'player' ? 2 : 1.6;
    ctx.beginPath();
    ctx.moveTo(from.x, from.y - 2);
    ctx.lineTo(to.x, to.y - 2);
    ctx.stroke();
    ctx.restore();
  }
}

function drawProjectiles(
  ctx: CanvasRenderingContext2D,
  state: TacticalState,
): void {
  const mapW = state.mapWidth;
  const mapH = state.mapHeight;

  for (const proj of state.activeProjectiles) {
    const head = worldToIsoScreen(proj.x, proj.y, mapW, mapH, mapW, mapH);
    const tail = worldToIsoScreen(
      proj.x - proj.vx * 0.035,
      proj.y - proj.vy * 0.035,
      mapW,
      mapH,
      mapW,
      mapH,
    );
    const angle = Math.atan2(head.y - tail.y, head.x - tail.x);

    ctx.save();
    if (proj.weaponClass === 'plasma') {
      const glow = proj.team === 'player' ? '#22d3ee' : '#fb923c';
      ctx.strokeStyle = glow;
      ctx.globalAlpha = 0.55;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(tail.x, tail.y - 2);
      ctx.lineTo(head.x, head.y - 2);
      ctx.stroke();

      ctx.translate(head.x, head.y - 2);
      ctx.rotate(angle);
      ctx.globalAlpha = 0.95;
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.ellipse(0, 0, 5.5, 2.6, 0, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#f8fafc';
      ctx.beginPath();
      ctx.ellipse(0.5, 0, 2.8, 1.3, 0, 0, Math.PI * 2);
      ctx.fill();
    } else {
      // Torpedo: red/gold streaked dart.
      ctx.strokeStyle = proj.team === 'player' ? '#facc15' : '#ef4444';
      ctx.globalAlpha = 0.65;
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.moveTo(tail.x, tail.y - 2);
      ctx.lineTo(head.x, head.y - 2);
      ctx.stroke();

      ctx.translate(head.x, head.y - 2);
      ctx.rotate(angle);
      ctx.globalAlpha = 1;
      ctx.fillStyle = proj.team === 'player' ? '#ef4444' : '#dc2626';
      ctx.strokeStyle = '#facc15';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(6.5, 0);
      ctx.lineTo(-4, -3);
      ctx.lineTo(-2, 0);
      ctx.lineTo(-4, 3);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }
    ctx.restore();
  }
}

function drawDragBox(ctx: CanvasRenderingContext2D, rect: SelectionBoxRect): void {
  ctx.save();
  ctx.fillStyle = COLORS.boxSelectFill;
  ctx.strokeStyle = COLORS.boxSelectStroke;
  ctx.lineWidth = 1;
  ctx.fillRect(rect.x, rect.y, rect.width, rect.height);
  ctx.strokeRect(rect.x + 0.5, rect.y + 0.5, rect.width, rect.height);
  ctx.restore();
}

/**
 * Renders the current tactical simulation snapshot onto an HTML5 Canvas using
 * a greybox 2:1 isometric projection, LOS fog of war, procedural faction
 * silhouettes, layered damage VFX, hardpoint sockets, and direct-fire projectiles.
 */
export function renderTacticalCanvas(
  canvas: HTMLCanvasElement,
  state: TacticalState,
  overlay: TacticalRenderOverlay,
): void {
  const mapW = state.mapWidth;
  const mapH = state.mapHeight;
  const ctx = resizeTacticalCanvas(canvas, mapW, mapH);
  const visibleEnemyIds = new Set(state.visibleToPlayerIds);

  drawArenaAndFogOfWar(ctx, state);
  drawObstacles(ctx, state.obstacles, mapW, mapH);
  drawTurretRanges(ctx, state.units, visibleEnemyIds, mapW, mapH);
  drawSelectedOrderMarkers(
    ctx,
    state,
    overlay.selectedUnitIds,
    visibleEnemyIds,
  );

  const visibleUnits = state.units.filter(
    (u) => u.alive && (u.team === 'player' || visibleEnemyIds.has(u.id)),
  );

  // Collect hardpoints currently focus-targeted by selected friendly ships.
  const focusedHardpoints = new Set<string>();
  for (const unit of state.units) {
    if (!unit.alive || !overlay.selectedUnitIds.has(unit.id)) continue;
    if (unit.order.type === 'attack_target' && unit.order.targetHardpointId) {
      focusedHardpoints.add(
        `${unit.order.targetUnitId}:${unit.order.targetHardpointId}`,
      );
    }
  }

  // Isometric back-to-front depth sort.
  const sortedUnits = visibleUnits
    .map((unit) => ({
      unit,
      screenPos: worldToIsoScreen(unit.x, unit.y, mapW, mapH, mapW, mapH),
    }))
    .sort((a, b) =>
      a.screenPos.y !== b.screenPos.y
        ? a.screenPos.y - b.screenPos.y
        : a.unit.id < b.unit.id
          ? -1
          : a.unit.id > b.unit.id
            ? 1
            : 0,
    );

  // Twin tethers beneath unit bodies.
  drawTwinTethers(ctx, visibleUnits, mapW, mapH);

  // Selection ellipses and unmoored paradox rings under units.
  for (const { unit, screenPos } of sortedUnits) {
    if (overlay.selectedUnitIds.has(unit.id)) {
      const { rx, ry } = worldRadiusToIsoEllipse(
        unit.radius + 5,
        mapW,
        mapH,
        mapW,
        mapH,
      );
      ctx.save();
      ctx.strokeStyle = COLORS.selectionRing;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.ellipse(screenPos.x, screenPos.y, rx, ry, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    if (unit.unmoored) {
      const { rx, ry } = worldRadiusToIsoEllipse(
        unit.radius + 8,
        mapW,
        mapH,
        mapW,
        mapH,
      );
      ctx.save();
      ctx.strokeStyle = '#c084fc';
      ctx.lineWidth = 2;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.ellipse(screenPos.x, screenPos.y, rx, ry, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
  }

  // Unit bodies, shields, damage VFX, hardpoints, and health bars.
  for (const { unit, screenPos } of sortedUnits) {
    drawUnitShape(ctx, unit, mapW, mapH);
    drawLayeredDamageVfx(ctx, unit, state.tick, mapW, mapH);
    drawShieldBubble(ctx, unit, mapW, mapH);
    drawHardpointsAndBadges(
      ctx,
      unit,
      overlay,
      focusedHardpoints,
      mapW,
      mapH,
    );
    drawHealthBar(ctx, unit, screenPos);
  }

  drawLasers(ctx, state);
  drawProjectiles(ctx, state);

  if (overlay.dragBox) {
    drawDragBox(ctx, overlay.dragBox);
  }

  // Subtle amber border indicator while Attack-Move cursor mode is armed.
  if (overlay.attackMoveMode) {
    ctx.strokeStyle = COLORS.attackMoveOrder;
    ctx.lineWidth = 3;
    ctx.strokeRect(1.5, 1.5, mapW - 3, mapH - 3);
  }
}
