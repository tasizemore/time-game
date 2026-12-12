import type { TacticalState, TacticalUnit } from '../sim/tactical/types';

export interface SelectionBoxRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface TacticalRenderOverlay {
  selectedUnitIds: ReadonlySet<string>;
  dragBox: SelectionBoxRect | null;
  attackMoveMode: boolean;
}

const COLORS = {
  bg: '#0f172a',
  grid: '#1e293b',
  edgeZone: 'rgba(250, 204, 21, 0.16)',
  edgeLine: '#facc15',
  playerOriginalFill: '#3b82f6',
  playerOriginalStroke: '#93c5fd',
  playerTurretFill: '#1d4ed8',
  playerTurretStroke: '#bfdbfe',
  playerTurretRange: 'rgba(59, 130, 246, 0.2)',
  playerInjectedFill: '#06b6d4',
  playerInjectedStroke: '#facc15',
  enemyShipFill: '#ef4444',
  enemyShipStroke: '#fca5a5',
  enemyTurretFill: '#b91c1c',
  enemyTurretStroke: '#fecaca',
  turretRange: 'rgba(239, 68, 68, 0.18)',
  selectionRing: '#4ade80',
  boxSelectFill: 'rgba(74, 222, 128, 0.15)',
  boxSelectStroke: '#4ade80',
  moveOrder: '#4ade80',
  attackMoveOrder: '#f59e0b',
  attackTargetOrder: '#ef4444',
  laserPlayer: '#38bdf8',
  laserEnemy: '#fb923c',
  hpBg: '#1e293b',
  hpBorder: '#020617',
  hpHigh: '#22c55e',
  hpMid: '#eab308',
  hpLow: '#ef4444',
} as const;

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

function drawGrid(ctx: CanvasRenderingContext2D, width: number, height: number): void {
  ctx.fillStyle = COLORS.bg;
  ctx.fillRect(0, 0, width, height);

  ctx.strokeStyle = COLORS.grid;
  ctx.lineWidth = 1;
  ctx.beginPath();
  const step = 60;
  for (let x = step; x < width; x += step) {
    ctx.moveTo(x + 0.5, 0);
    ctx.lineTo(x + 0.5, height);
  }
  for (let y = step; y < height; y += step) {
    ctx.moveTo(0, y + 0.5);
    ctx.lineTo(width, y + 0.5);
  }
  ctx.stroke();
}

function drawInjectionEdgeStrip(
  ctx: CanvasRenderingContext2D,
  height: number,
): void {
  ctx.fillStyle = COLORS.edgeZone;
  ctx.fillRect(0, 0, 56, height);

  ctx.strokeStyle = COLORS.edgeLine;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(56, 0);
  ctx.lineTo(56, height);
  ctx.stroke();
}

function drawTurretRanges(
  ctx: CanvasRenderingContext2D,
  units: readonly TacticalUnit[],
): void {
  ctx.lineWidth = 1;
  for (const unit of units) {
    if (!unit.alive || !unit.isStatic) continue;
    ctx.strokeStyle =
      unit.team === 'player' ? COLORS.playerTurretRange : COLORS.turretRange;
    ctx.beginPath();
    ctx.arc(unit.x, unit.y, unit.range, 0, Math.PI * 2);
    ctx.stroke();
  }
}

function drawSelectedOrderMarkers(
  ctx: CanvasRenderingContext2D,
  state: TacticalState,
  selectedIds: ReadonlySet<string>,
): void {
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
      if (!target || !target.alive) continue;
      tx = target.x;
      ty = target.y;
      color = COLORS.attackTargetOrder;
    }

    ctx.save();
    ctx.strokeStyle = color;
    ctx.globalAlpha = 0.45;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(unit.x, unit.y);
    ctx.lineTo(tx, ty);
    ctx.stroke();

    ctx.globalAlpha = 0.9;
    ctx.fillStyle = color;
    ctx.fillRect(tx - 2.5, ty - 2.5, 5, 5);
    ctx.restore();
  }
}

function drawUnitShape(ctx: CanvasRenderingContext2D, unit: TacticalUnit): void {
  let fill: string;
  let stroke: string;
  let strokeWidth = 1.5;

  if (unit.team === 'player') {
    if (unit.isStatic) {
      fill = COLORS.playerTurretFill;
      stroke = COLORS.playerTurretStroke;
    } else if (unit.origin === 'injected') {
      fill = COLORS.playerInjectedFill;
      stroke = COLORS.playerInjectedStroke;
      strokeWidth = 2;
    } else {
      fill = COLORS.playerOriginalFill;
      stroke = COLORS.playerOriginalStroke;
    }
  } else if (unit.isStatic) {
    fill = COLORS.enemyTurretFill;
    stroke = COLORS.enemyTurretStroke;
  } else {
    fill = COLORS.enemyShipFill;
    stroke = COLORS.enemyShipStroke;
  }

  ctx.save();
  ctx.translate(unit.x, unit.y);
  ctx.rotate(unit.facing);
  ctx.fillStyle = fill;
  ctx.strokeStyle = stroke;
  ctx.lineWidth = strokeWidth;

  const r = unit.radius;
  if (unit.shape === 'triangle') {
    // Directional Light Corvette triangle
    ctx.beginPath();
    ctx.moveTo(r * 1.2, 0);
    ctx.lineTo(-r * 0.9, -r * 0.85);
    ctx.lineTo(-r * 0.55, 0);
    ctx.lineTo(-r * 0.9, r * 0.85);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  } else if (unit.shape === 'rectangle') {
    // Heavy Cruiser armored rectangular hull + prow marker
    const halfLen = r * 1.15;
    const halfWid = r * 0.68;
    ctx.beginPath();
    ctx.rect(-halfLen, -halfWid, halfLen * 2, halfWid * 2);
    ctx.fill();
    ctx.stroke();

    // Forward cannon / prow line
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(halfLen + 4, 0);
    ctx.stroke();
  } else if (unit.shape === 'diamond') {
    // Vanguard high-mobility diamond strike craft + forward prow spine
    ctx.beginPath();
    ctx.moveTo(r * 1.3, 0);
    ctx.lineTo(-r * 0.15, -r * 0.82);
    ctx.lineTo(-r * 1.05, 0);
    ctx.lineTo(-r * 0.15, r * 0.82);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(-r * 0.6, 0);
    ctx.lineTo(r * 1.3, 0);
    ctx.stroke();
  } else {
    // Static Defense Turret square + rotating barrel
    const half = r * 0.9;
    ctx.beginPath();
    ctx.rect(-half, -half, half * 2, half * 2);
    ctx.fill();
    ctx.stroke();

    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(r * 1.25, 0);
    ctx.stroke();
  }

  ctx.restore();
}

function drawHealthBar(ctx: CanvasRenderingContext2D, unit: TacticalUnit): void {
  const barWidth = Math.max(24, unit.radius * 2);
  const barHeight = 4;
  const x = unit.x - barWidth / 2;
  const y = unit.y - unit.radius - 11;
  const ratio = Math.max(0, Math.min(1, unit.hp / unit.maxHp));

  ctx.fillStyle = COLORS.hpBg;
  ctx.fillRect(x, y, barWidth, barHeight);

  ctx.fillStyle =
    ratio > 0.55 ? COLORS.hpHigh : ratio > 0.25 ? COLORS.hpMid : COLORS.hpLow;
  ctx.fillRect(x, y, barWidth * ratio, barHeight);

  ctx.strokeStyle = COLORS.hpBorder;
  ctx.lineWidth = 1;
  ctx.strokeRect(x, y, barWidth, barHeight);
}

function drawLasers(ctx: CanvasRenderingContext2D, state: TacticalState): void {
  for (const beam of state.activeLasers) {
    ctx.save();
    ctx.strokeStyle = beam.team === 'player' ? COLORS.laserPlayer : COLORS.laserEnemy;
    ctx.lineWidth = beam.team === 'player' ? 2.2 : 1.8;
    ctx.beginPath();
    ctx.moveTo(beam.fromX, beam.fromY);
    ctx.lineTo(beam.toX, beam.toY);
    ctx.stroke();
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
 * greybox geometric shapes, health bars, selection rings, and laser lines.
 */
export function renderTacticalCanvas(
  canvas: HTMLCanvasElement,
  state: TacticalState,
  overlay: TacticalRenderOverlay,
): void {
  const ctx = resizeTacticalCanvas(canvas, state.mapWidth, state.mapHeight);

  drawGrid(ctx, state.mapWidth, state.mapHeight);

  if (state.hasInjectedUnits) {
    drawInjectionEdgeStrip(ctx, state.mapHeight);
  }

  drawTurretRanges(ctx, state.units);
  drawSelectedOrderMarkers(ctx, state, overlay.selectedUnitIds);

  // Selection rings under units.
  for (const unit of state.units) {
    if (!unit.alive || !overlay.selectedUnitIds.has(unit.id)) continue;
    ctx.strokeStyle = COLORS.selectionRing;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(unit.x, unit.y, unit.radius + 5, 0, Math.PI * 2);
    ctx.stroke();
  }

  // Unit bodies, unmoored paradox rings, and health bars.
  for (const unit of state.units) {
    if (!unit.alive) continue;
    if (unit.unmoored) {
      ctx.save();
      ctx.strokeStyle = '#c084fc';
      ctx.lineWidth = 2;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.arc(unit.x, unit.y, unit.radius + 8, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
    drawUnitShape(ctx, unit);
    drawHealthBar(ctx, unit);
  }

  drawLasers(ctx, state);

  if (overlay.dragBox) {
    drawDragBox(ctx, overlay.dragBox);
  }

  // Subtle amber border indicator while Attack-Move cursor mode is armed.
  if (overlay.attackMoveMode) {
    ctx.strokeStyle = COLORS.attackMoveOrder;
    ctx.lineWidth = 3;
    ctx.strokeRect(1.5, 1.5, state.mapWidth - 3, state.mapHeight - 3);
  }
}
