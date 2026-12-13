import {
  STRATEGIC_MAP_HEIGHT,
  STRATEGIC_MAP_WIDTH,
  STRATEGIC_NODE_LAYOUT,
  STRATEGIC_NODE_RADIUS,
} from '../../data/strategicLayout';
import type {
  EligibleInterventionTarget,
  FactionId,
  StrategicNodeState,
  StrategicState,
  WaveNodeImpactPreview,
} from '../sim/strategic/types';

export type StrategicViewMode = 'present' | 'past_mutable' | 'past_crystallized';

export interface StrategicRenderOverlay {
  viewMode: StrategicViewMode;
  presentTurn: number;
  selectedNodeId: string | null;
  hoveredNodeId: string | null;
  eligibleTargets: readonly EligibleInterventionTarget[];
  flippedNodeIds: ReadonlySet<string>;
  scarCountsByNode?: ReadonlyMap<string, number>;
  isWaveProjection?: boolean;
  contestedCollapse?: boolean;
  waveImpactsByNode?: ReadonlyMap<string, WaveNodeImpactPreview>;
}

const COLORS = {
  bgPresent: '#0f172a',
  bgPastMutable: '#0b1526',
  bgPastCrystallized: '#141124',
  grid: '#1e293b',
  edge: '#334155',
  edgeSelected: '#60a5fa',
  pendingAttack: '#f59e0b',
  rivalPendingAttack: '#fb7185',
  playerFill: '#1d4ed8',
  playerStroke: '#93c5fd',
  rivalFill: '#c2410c',
  rivalStroke: '#fdba74',
  neutralFill: '#334155',
  neutralStroke: '#cbd5e1',
  minorFill: '#991b1b',
  minorStroke: '#fca5a5',
  selectedRing: '#4ade80',
  hoverRing: 'rgba(226, 232, 240, 0.55)',
  eligibleRing: '#22d3ee',
  battleSiteRing: '#f59e0b',
  flippedRingOuter: '#facc15',
  flippedRingInner: '#22c55e',
  textPrimary: '#f8fafc',
  textSecondary: '#cbd5e1',
  textMuted: '#94a3b8',
  pipActive: '#f8fafc',
  pipInactive: 'rgba(15, 23, 42, 0.65)',
  badgeBg: '#020617',
} as const;

function resizeStrategicCanvas(
  canvas: HTMLCanvasElement,
): CanvasRenderingContext2D {
  const dpr = Math.max(1, window.devicePixelRatio || 1);
  const targetWidth = Math.round(STRATEGIC_MAP_WIDTH * dpr);
  const targetHeight = Math.round(STRATEGIC_MAP_HEIGHT * dpr);

  if (canvas.width !== targetWidth || canvas.height !== targetHeight) {
    canvas.width = targetWidth;
    canvas.height = targetHeight;
  }

  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Could not acquire 2D context for strategic map canvas');
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return ctx;
}

function drawRegularPolygon(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  radius: number,
  sides: number,
  rotationOffset: number,
): void {
  ctx.beginPath();
  for (let i = 0; i < sides; i += 1) {
    const angle = rotationOffset + (i * Math.PI * 2) / sides;
    const px = x + Math.cos(angle) * radius;
    const py = y + Math.sin(angle) * radius;
    if (i === 0) {
      ctx.moveTo(px, py);
    } else {
      ctx.lineTo(px, py);
    }
  }
  ctx.closePath();
}

function drawFactionNodeShape(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  radius: number,
  owner: FactionId,
): void {
  if (owner === 'player') {
    drawRegularPolygon(ctx, x, y, radius, 6, -Math.PI / 6);
    ctx.fillStyle = COLORS.playerFill;
    ctx.strokeStyle = COLORS.playerStroke;
  } else if (owner === 'rival') {
    drawRegularPolygon(ctx, x, y, radius, 4, 0);
    ctx.fillStyle = COLORS.rivalFill;
    ctx.strokeStyle = COLORS.rivalStroke;
  } else if (owner === 'minor') {
    drawRegularPolygon(ctx, x, y, radius, 8, Math.PI / 8);
    ctx.fillStyle = COLORS.minorFill;
    ctx.strokeStyle = COLORS.minorStroke;
  } else {
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fillStyle = COLORS.neutralFill;
    ctx.strokeStyle = COLORS.neutralStroke;
  }
  ctx.lineWidth = 2.5;
  ctx.fill();
  ctx.stroke();
}

function drawPillBadge(
  ctx: CanvasRenderingContext2D,
  centerX: number,
  centerY: number,
  text: string,
  borderColor: string,
  textColor: string,
): void {
  ctx.save();
  ctx.font = 'bold 11px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
  const paddingX = 7;
  const width = Math.ceil(ctx.measureText(text).width) + paddingX * 2;
  const height = 18;
  const left = centerX - width / 2;
  const top = centerY - height / 2;

  ctx.fillStyle = COLORS.badgeBg;
  ctx.strokeStyle = borderColor;
  ctx.lineWidth = 1.5;
  ctx.fillRect(left, top, width, height);
  ctx.strokeRect(left, top, width, height);

  ctx.fillStyle = textColor;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, centerX, centerY + 0.5);
  ctx.restore();
}

function drawBackground(
  ctx: CanvasRenderingContext2D,
  viewMode: StrategicViewMode,
): void {
  ctx.fillStyle =
    viewMode === 'present'
      ? COLORS.bgPresent
      : viewMode === 'past_mutable'
        ? COLORS.bgPastMutable
        : COLORS.bgPastCrystallized;
  ctx.fillRect(0, 0, STRATEGIC_MAP_WIDTH, STRATEGIC_MAP_HEIGHT);

  ctx.strokeStyle = COLORS.grid;
  ctx.lineWidth = 1;
  ctx.beginPath();
  const step = 60;
  for (let x = step; x < STRATEGIC_MAP_WIDTH; x += step) {
    ctx.moveTo(x + 0.5, 0);
    ctx.lineTo(x + 0.5, STRATEGIC_MAP_HEIGHT);
  }
  for (let y = step; y < STRATEGIC_MAP_HEIGHT; y += step) {
    ctx.moveTo(0, y + 0.5);
    ctx.lineTo(STRATEGIC_MAP_WIDTH, y + 0.5);
  }
  ctx.stroke();

  if (viewMode !== 'present') {
    ctx.save();
    ctx.strokeStyle =
      viewMode === 'past_mutable' ? COLORS.eligibleRing : '#a78bfa';
    ctx.lineWidth = 3;
    ctx.setLineDash([8, 6]);
    ctx.strokeRect(2, 2, STRATEGIC_MAP_WIDTH - 4, STRATEGIC_MAP_HEIGHT - 4);
    ctx.restore();
  }
}

function drawEdges(
  ctx: CanvasRenderingContext2D,
  state: StrategicState,
  selectedNodeId: string | null,
): void {
  const drawn = new Set<string>();
  for (const nodeId of state.nodeOrder) {
    const node = state.nodes[nodeId];
    const fromPos = STRATEGIC_NODE_LAYOUT[nodeId];
    if (!node || !fromPos) continue;

    for (const neighborId of node.neighbors) {
      const key = nodeId < neighborId ? `${nodeId}|${neighborId}` : `${neighborId}|${nodeId}`;
      if (drawn.has(key)) continue;
      drawn.add(key);

      const toPos = STRATEGIC_NODE_LAYOUT[neighborId];
      if (!toPos) continue;

      const isSelectedEdge =
        selectedNodeId === nodeId || selectedNodeId === neighborId;

      ctx.save();
      ctx.strokeStyle = isSelectedEdge ? COLORS.edgeSelected : COLORS.edge;
      ctx.lineWidth = isSelectedEdge ? 2.5 : 2;
      ctx.beginPath();
      ctx.moveTo(fromPos.x, fromPos.y);
      ctx.lineTo(toPos.x, toPos.y);
      ctx.stroke();
      ctx.restore();
    }
  }
}

function drawPendingAttacks(
  ctx: CanvasRenderingContext2D,
  state: StrategicState,
): void {
  for (const attack of state.pendingAttacks) {
    const from = STRATEGIC_NODE_LAYOUT[attack.fromNodeId];
    const to = STRATEGIC_NODE_LAYOUT[attack.targetNodeId];
    if (!from || !to) continue;

    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const len = Math.hypot(dx, dy);
    if (len < 1) continue;

    const ux = dx / len;
    const uy = dy / len;
    const startX = from.x + ux * (STRATEGIC_NODE_RADIUS + 6);
    const startY = from.y + uy * (STRATEGIC_NODE_RADIUS + 6);
    const endX = to.x - ux * (STRATEGIC_NODE_RADIUS + 10);
    const endY = to.y - uy * (STRATEGIC_NODE_RADIUS + 10);

    const arrowColor =
      attack.attackerOwner === 'rival'
        ? COLORS.rivalPendingAttack
        : COLORS.pendingAttack;

    ctx.save();
    ctx.strokeStyle = arrowColor;
    ctx.lineWidth = 3;
    ctx.setLineDash([6, 4]);
    ctx.beginPath();
    ctx.moveTo(startX, startY);
    ctx.lineTo(endX, endY);
    ctx.stroke();

    // Arrowhead
    ctx.setLineDash([]);
    ctx.fillStyle = arrowColor;
    const headLen = 10;
    const angle = Math.atan2(dy, dx);
    ctx.beginPath();
    ctx.moveTo(endX, endY);
    ctx.lineTo(
      endX - headLen * Math.cos(angle - Math.PI / 6),
      endY - headLen * Math.sin(angle - Math.PI / 6),
    );
    ctx.lineTo(
      endX - headLen * Math.cos(angle + Math.PI / 6),
      endY - headLen * Math.sin(angle + Math.PI / 6),
    );
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }
}

function drawNode(
  ctx: CanvasRenderingContext2D,
  state: StrategicState,
  node: StrategicNodeState,
  x: number,
  y: number,
  overlay: StrategicRenderOverlay,
  eligibleInfo: EligibleInterventionTarget | undefined,
): void {
  const isSelected = overlay.selectedNodeId === node.id;
  const isHovered = overlay.hoveredNodeId === node.id;
  const isFlipped =
    overlay.viewMode === 'present' && overlay.flippedNodeIds.has(node.id);
  const waveImpact =
    overlay.viewMode === 'present'
      ? overlay.waveImpactsByNode?.get(node.id)
      : undefined;

  // Outer eligibility highlight in mutable past view.
  if (overlay.viewMode === 'past_mutable' && eligibleInfo) {
    const ringColor = eligibleInfo.hasSameNodePresentUnits
      ? eligibleInfo.hasHistoricalBattle
        ? COLORS.battleSiteRing
        : COLORS.eligibleRing
      : '#38bdf8';
    ctx.save();
    ctx.strokeStyle = ringColor;
    ctx.lineWidth = 2.5;
    ctx.setLineDash([6, 4]);
    ctx.beginPath();
    ctx.arc(x, y, STRATEGIC_NODE_RADIUS + 10, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  // Incoming Time Wave impact ring in Present view.
  if (waveImpact && waveImpact.ownershipWillFlip) {
    ctx.save();
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 2.5;
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    ctx.arc(x, y, STRATEGIC_NODE_RADIUS + 11, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  // Outer highlight for nodes flipped by a temporal intervention in Present view.
  if (isFlipped) {
    ctx.save();
    ctx.strokeStyle = COLORS.flippedRingOuter;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(x, y, STRATEGIC_NODE_RADIUS + 12, 0, Math.PI * 2);
    ctx.stroke();

    ctx.strokeStyle = COLORS.flippedRingInner;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(x, y, STRATEGIC_NODE_RADIUS + 7, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  // Hover or selection ring.
  if (isSelected) {
    ctx.save();
    ctx.strokeStyle = COLORS.selectedRing;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(x, y, STRATEGIC_NODE_RADIUS + 5, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  } else if (isHovered) {
    ctx.save();
    ctx.strokeStyle = COLORS.hoverRing;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(x, y, STRATEGIC_NODE_RADIUS + 5, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  // Core faction geometric body.
  drawFactionNodeShape(ctx, x, y, STRATEGIC_NODE_RADIUS, node.owner);

  // Chrono Relay subtle cyan inner ring.
  if (node.isChronoRelay) {
    ctx.save();
    ctx.strokeStyle = '#22d3ee';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(x, y, STRATEGIC_NODE_RADIUS - 5, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  // Chronal Anchor gold corner diamond ticks.
  if (node.isAnchored) {
    ctx.save();
    ctx.strokeStyle = '#facc15';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(x, y, STRATEGIC_NODE_RADIUS + 2, -Math.PI * 0.15, Math.PI * 0.15);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(x, y, STRATEGIC_NODE_RADIUS + 2, Math.PI * 0.85, Math.PI * 1.15);
    ctx.stroke();
    ctx.restore();
  }

  // Defense Tier label + 4-pip tier bar inside the node.
  ctx.save();
  ctx.fillStyle = COLORS.textPrimary;
  ctx.font = 'bold 16px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(`T${node.defenseTier}`, x, y - 5);

  const pipSize = 6;
  const pipGap = 4;
  const totalPipWidth = 4 * pipSize + 3 * pipGap;
  const pipStartX = x - totalPipWidth / 2;
  const pipY = y + 9;
  for (let tier = 1; tier <= 4; tier += 1) {
    ctx.fillStyle =
      tier <= node.defenseTier ? COLORS.pipActive : COLORS.pipInactive;
    ctx.fillRect(pipStartX + (tier - 1) * (pipSize + pipGap), pipY, pipSize, pipSize);
  }
  ctx.restore();

  // Top status badge (WAVE IMPACT / FLIPPED / BATTLE SITE / INTERVENE + Chronal Scar).
  if (waveImpact) {
    const label = waveImpact.ownershipWillFlip
      ? `WAVE ${waveImpact.earliestEtaTurns}T → ${waveImpact.projectedOwner === 'player' ? 'PLAYER' : waveImpact.projectedOwner.toUpperCase()}`
      : `WAVE ${waveImpact.earliestEtaTurns}T (${waveImpact.projectedFleetCount > waveImpact.fleetCountNow ? '+' : ''}${waveImpact.projectedFleetCount - waveImpact.fleetCountNow}u)`;
    drawPillBadge(
      ctx,
      x,
      y - STRATEGIC_NODE_RADIUS - 20,
      label,
      '#38bdf8',
      '#7dd3fc',
    );
  } else if (isFlipped) {
    drawPillBadge(
      ctx,
      x,
      y - STRATEGIC_NODE_RADIUS - 20,
      'FLIPPED',
      COLORS.flippedRingOuter,
      COLORS.flippedRingOuter,
    );
  } else if (overlay.viewMode === 'past_mutable' && eligibleInfo) {
    const scarCount = overlay.scarCountsByNode?.get(node.id) ?? eligibleInfo.scarCount ?? 0;
    const scarSuffix = scarCount > 0 ? ` · ${scarCount + 1}x` : '';
    const baseTag = eligibleInfo.hasSameNodePresentUnits
      ? eligibleInfo.isFriendlyReinforce
        ? 'CHRONOPORT / EDIT'
        : '0-HOP STRIKE'
      : eligibleInfo.hasHistoricalBattle
        ? 'DEFENSE LOG / EDIT'
        : 'EDIT ORDERS';
    const label = `${baseTag}${scarSuffix}`;
    const color = eligibleInfo.hasSameNodePresentUnits
      ? eligibleInfo.hasHistoricalBattle
        ? COLORS.battleSiteRing
        : COLORS.eligibleRing
      : '#93c5fd';
    drawPillBadge(ctx, x, y - STRATEGIC_NODE_RADIUS - 20, label, color, color);
  }

  // Bottom labels: Node Name + Fleet Count + Production Queue + Tags.
  ctx.save();
  ctx.font = 'bold 12px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
  ctx.fillStyle = COLORS.textPrimary;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  const hqSuffix = node.isHomeworld ? ' [HQ]' : '';
  const relaySuffix = node.isChronoRelay ? ' [R]' : '';
  const anchorSuffix = node.isAnchored ? ' [A]' : '';
  const scopeSuffix = node.hasChronoscope ? ' [S]' : '';
  ctx.fillText(
    `${node.name}${hqSuffix}${relaySuffix}${anchorSuffix}${scopeSuffix}`,
    x,
    y + STRATEGIC_NODE_RADIUS + 9,
  );

  const ownerTag =
    node.owner === 'player'
      ? state.playerFaction === 'vanguard'
        ? 'Vanguard'
        : 'Hegemony'
      : node.owner === 'rival'
        ? 'Rival'
        : node.owner === 'minor'
          ? 'Minor'
          : 'Neutral';
  const queueTag =
    node.productionQueue.length > 0 ? ` | Q:${node.productionQueue.length}` : '';
  const unmooredTag = node.fleet.some((u) => u.unmoored) ? ' | !UNMOORED' : '';
  const driftTag = node.fleet.some((u) => (u.chronalDriftTurns ?? 0) > 0)
    ? ' | !DRIFT'
    : '';
  const stunTag = node.paradoxStunTurns > 0 ? ' | !STUN' : '';
  const fleetLabel = `${ownerTag} | Fleet: ${node.fleet.length}${queueTag}${unmooredTag}${driftTag}${stunTag}`;
  ctx.font = '11px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
  ctx.fillStyle = COLORS.textSecondary;
  ctx.fillText(fleetLabel, x, y + STRATEGIC_NODE_RADIUS + 25);
  ctx.restore();
}

function drawViewModeWatermark(
  ctx: CanvasRenderingContext2D,
  state: StrategicState,
  overlay: StrategicRenderOverlay,
): void {
  let text: string;
  let borderColor: string;
  let textColor: string;

  if (overlay.viewMode === 'present') {
    if (overlay.contestedCollapse) {
      text = `PRESENT — TURN ${state.turn} [CONTESTED COLLAPSE — HOLD FOR TIME WAVE!]`;
      borderColor = '#ef4444';
      textColor = '#fca5a5';
    } else {
      text = `PRESENT — TURN ${state.turn}`;
      borderColor = '#3b82f6';
      textColor = '#93c5fd';
    }
  } else if (overlay.viewMode === 'past_mutable') {
    const turnsBack = overlay.presentTurn - state.turn;
    const waveTag = overlay.isWaveProjection ? ' · WAVE PROJECTION' : '';
    text = `EDITABLE TIMELINE: TURN ${state.turn} (-${turnsBack}T${waveTag})`;
    borderColor = COLORS.eligibleRing;
    textColor = COLORS.eligibleRing;
  } else {
    text = `CRYSTALLIZED HISTORY: TURN ${state.turn} — PERMANENTLY LOCKED`;
    borderColor = '#a78bfa';
    textColor = '#c4b5fd';
  }

  ctx.save();
  ctx.font = 'bold 12px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
  const width = Math.ceil(ctx.measureText(text).width) + 18;
  ctx.fillStyle = 'rgba(2, 6, 23, 0.9)';
  ctx.strokeStyle = borderColor;
  ctx.lineWidth = 1.5;
  ctx.fillRect(14, 12, width, 24);
  ctx.strokeRect(14, 12, width, 24);

  ctx.fillStyle = textColor;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 23, 24.5);
  ctx.restore();
}

/**
 * Renders the 6-node greybox strategic graph onto an HTML5 Canvas.
 */
export function renderStrategicCanvas(
  canvas: HTMLCanvasElement,
  state: StrategicState,
  overlay: StrategicRenderOverlay,
): void {
  const ctx = resizeStrategicCanvas(canvas);
  drawBackground(ctx, overlay.viewMode);
  drawEdges(ctx, state, overlay.selectedNodeId);

  if (overlay.viewMode === 'present' || overlay.viewMode === 'past_mutable') {
    drawPendingAttacks(ctx, state);
  }

  const eligibleMap = new Map<string, EligibleInterventionTarget>();
  for (const target of overlay.eligibleTargets) {
    eligibleMap.set(target.nodeId, target);
  }

  for (const nodeId of state.nodeOrder) {
    const node = state.nodes[nodeId];
    const pos = STRATEGIC_NODE_LAYOUT[nodeId];
    if (!node || !pos) continue;
    drawNode(ctx, state, node, pos.x, pos.y, overlay, eligibleMap.get(nodeId));
  }

  drawViewModeWatermark(ctx, state, overlay);
}
