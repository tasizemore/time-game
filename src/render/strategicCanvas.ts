import {
  STRATEGIC_MAP_HEIGHT,
  STRATEGIC_MAP_WIDTH,
  STRATEGIC_NODE_LAYOUT,
  STRATEGIC_NODE_RADIUS,
} from '../../data/strategicLayout';
import { getCoexistingTwinUnitIds } from '../sim/strategic/index';
import type {
  EligibleInterventionTarget,
  FactionId,
  StrategicNodeState,
  StrategicState,
  TurnIntelSnapshot,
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
  intelByNode?: TurnIntelSnapshot;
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

function traceFactionNodePath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  radius: number,
  owner: FactionId,
): void {
  if (owner === 'player') {
    drawRegularPolygon(ctx, x, y, radius, 6, -Math.PI / 6);
  } else if (owner === 'rival') {
    drawRegularPolygon(ctx, x, y, radius, 4, 0);
  } else if (owner === 'minor') {
    drawRegularPolygon(ctx, x, y, radius, 8, Math.PI / 8);
  } else {
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
  }
}

function getFoggedStrokeColor(owner: FactionId): string {
  if (owner === 'player') return '#64748b';
  if (owner === 'rival') return '#9a705a';
  if (owner === 'minor') return '#8c5e5e';
  return '#64748b';
}

function drawFactionNodeShape(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  radius: number,
  owner: FactionId,
  isFogged: boolean,
): void {
  if (isFogged) {
    ctx.save();
    traceFactionNodePath(ctx, x, y, radius, owner);
    ctx.fillStyle = '#1e293b';
    ctx.fill();

    // Crosshatch fill inside fogged node silhouette
    ctx.save();
    traceFactionNodePath(ctx, x, y, radius, owner);
    ctx.clip();
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.25)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let d = -radius * 2; d <= radius * 2; d += 7) {
      ctx.moveTo(x + d - radius, y + radius);
      ctx.lineTo(x + d + radius, y - radius);
    }
    ctx.stroke();
    ctx.restore();

    traceFactionNodePath(ctx, x, y, radius, owner);
    ctx.setLineDash([4, 3]);
    ctx.strokeStyle = getFoggedStrokeColor(owner);
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.restore();
    return;
  }

  traceFactionNodePath(ctx, x, y, radius, owner);
  if (owner === 'player') {
    ctx.fillStyle = COLORS.playerFill;
    ctx.strokeStyle = COLORS.playerStroke;
  } else if (owner === 'rival') {
    ctx.fillStyle = COLORS.rivalFill;
    ctx.strokeStyle = COLORS.rivalStroke;
  } else if (owner === 'minor') {
    ctx.fillStyle = COLORS.minorFill;
    ctx.strokeStyle = COLORS.minorStroke;
  } else {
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
  compact = false,
): void {
  ctx.save();
  ctx.font = compact
    ? 'bold 9px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace'
    : 'bold 10px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
  const paddingX = compact ? 5 : 6;
  const width = Math.ceil(ctx.measureText(text).width) + paddingX * 2;
  const height = compact ? 14 : 16;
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

interface StructurePip {
  label: string;
  borderColor: string;
  textColor: string;
}

function collectNodeStructurePips(node: StrategicNodeState): StructurePip[] {
  const counts = new Map<string, number>();
  for (const s of node.structures) {
    counts.set(s, (counts.get(s) ?? 0) + 1);
  }
  const pips: StructurePip[] = [];
  if ((counts.get('time_gate') ?? 0) > 0 || node.isChronoRelay) {
    pips.push({ label: 'GATE', borderColor: '#22d3ee', textColor: '#67e8f9' });
  }
  const extCount = counts.get('metal_extractor') ?? 0;
  if (extCount > 0) {
    pips.push({
      label: extCount > 1 ? `EXT×${extCount}` : 'EXT',
      borderColor: '#94a3b8',
      textColor: '#e2e8f0',
    });
  }
  const refCount = counts.get('crystal_refinery') ?? 0;
  if (refCount > 0) {
    pips.push({
      label: refCount > 1 ? `REF×${refCount}` : 'REF',
      borderColor: '#38bdf8',
      textColor: '#bae6fd',
    });
  }
  if ((counts.get('chronoscope') ?? 0) > 0 || node.hasChronoscope) {
    pips.push({ label: 'SCP', borderColor: '#a78bfa', textColor: '#ddd6fe' });
  }
  if ((counts.get('chronium_spire') ?? 0) > 0) {
    pips.push({ label: 'SPR', borderColor: '#2dd4bf', textColor: '#99f6e4' });
  }
  return pips;
}

function drawStructureBadges(
  ctx: CanvasRenderingContext2D,
  pips: readonly StructurePip[],
  centerX: number,
  centerY: number,
): void {
  if (pips.length === 0) return;
  ctx.save();
  ctx.font = 'bold 9px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
  const paddingX = 4;
  const gap = 3;
  const height = 14;
  const widths = pips.map((p) => Math.ceil(ctx.measureText(p.label).width) + paddingX * 2);
  const totalWidth =
    widths.reduce((acc, w) => acc + w, 0) + gap * Math.max(0, pips.length - 1);
  let cursorX = centerX - totalWidth / 2;

  for (let i = 0; i < pips.length; i += 1) {
    const pip = pips[i]!;
    const w = widths[i]!;
    const top = centerY - height / 2;
    ctx.fillStyle = COLORS.badgeBg;
    ctx.strokeStyle = pip.borderColor;
    ctx.lineWidth = 1.25;
    ctx.fillRect(cursorX, top, w, height);
    ctx.strokeRect(cursorX, top, w, height);

    ctx.fillStyle = pip.textColor;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(pip.label, cursorX + w / 2, centerY + 0.5);
    cursorX += w + gap;
  }
  ctx.restore();
}

function drawOrbitalTurretPips(
  ctx: CanvasRenderingContext2D,
  node: StrategicNodeState,
  x: number,
  y: number,
): void {
  const totalTurrets = node.defenseTier;
  const activeTurrets = Math.max(
    0,
    Math.min(totalTurrets, node.activeTurrets ?? node.defenseTier),
  );
  const pipSize = 7;
  const pipGap = 3;
  const startX = x + STRATEGIC_NODE_RADIUS + 6;
  const startY = y - STRATEGIC_NODE_RADIUS + 1;

  ctx.save();
  for (let i = 0; i < totalTurrets; i += 1) {
    const px = startX;
    const py = startY + i * (pipSize + pipGap);
    if (i < activeTurrets) {
      ctx.fillStyle = '#f8fafc';
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 1.25;
      ctx.fillRect(px, py, pipSize, pipSize);
      ctx.strokeRect(px, py, pipSize, pipSize);
    } else {
      ctx.fillStyle = '#0f172a';
      ctx.strokeStyle = '#ef4444';
      ctx.lineWidth = 1.25;
      ctx.fillRect(px, py, pipSize, pipSize);
      ctx.strokeRect(px, py, pipSize, pipSize);
      ctx.beginPath();
      ctx.moveTo(px + 1.5, py + 1.5);
      ctx.lineTo(px + pipSize - 1.5, py + pipSize - 1.5);
      ctx.moveTo(px + pipSize - 1.5, py + 1.5);
      ctx.lineTo(px + 1.5, py + pipSize - 1.5);
      ctx.stroke();
    }
  }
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
  intelByNode?: TurnIntelSnapshot,
): void {
  for (const attack of state.pendingAttacks) {
    if (intelByNode && attack.attackerOwner !== 'player') {
      const fromVisible = intelByNode[attack.fromNodeId]?.visibility === 'visible';
      const toVisible = intelByNode[attack.targetNodeId]?.visibility === 'visible';
      if (!fromVisible && !toVisible) continue;
    }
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
  const nodeIntel = overlay.intelByNode?.[node.id];
  const isFogged =
    nodeIntel?.visibility === 'fogged' || Boolean(node.maskedFleet);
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
  drawFactionNodeShape(ctx, x, y, STRATEGIC_NODE_RADIUS, node.owner, isFogged);

  // Time Gate subtle cyan inner ring (visible nodes).
  if (!isFogged && (node.structures.includes('time_gate') || node.isChronoRelay)) {
    ctx.save();
    ctx.strokeStyle = '#22d3ee';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(x, y, STRATEGIC_NODE_RADIUS - 5, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  // Chronal Anchor gold corner ticks.
  if (!isFogged && node.isAnchored) {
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
  ctx.fillStyle = isFogged ? COLORS.textMuted : COLORS.textPrimary;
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
      tier <= node.defenseTier
        ? isFogged
          ? COLORS.textMuted
          : COLORS.pipActive
        : COLORS.pipInactive;
    ctx.fillRect(pipStartX + (tier - 1) * (pipSize + pipGap), pipY, pipSize, pipSize);
  }
  ctx.restore();

  // Visible-node structure pips, turret pips, attrition DMG, and TWIN badges.
  const structurePips = isFogged ? [] : collectNodeStructurePips(node);
  if (!isFogged) {
    drawStructureBadges(ctx, structurePips, x, y - STRATEGIC_NODE_RADIUS - 11);
    drawOrbitalTurretPips(ctx, node, x, y);

    const hasDamaged = node.fleet.some((u) => (u.hpRatio ?? 1) < 1);
    if (hasDamaged) {
      drawPillBadge(
        ctx,
        x - STRATEGIC_NODE_RADIUS - 18,
        y + 10,
        'DMG',
        '#f59e0b',
        '#fcd34d',
        true,
      );
    }

    if (getCoexistingTwinUnitIds(node.fleet).size > 0) {
      drawPillBadge(
        ctx,
        x + STRATEGIC_NODE_RADIUS + 20,
        y + 10,
        'TWIN',
        '#facc15',
        '#fef08a',
        true,
      );
    }
  }

  // Top status badge (WAVE IMPACT / FLIPPED / BATTLE SITE / INTERVENE + Chronal Scar).
  const topBadgeY =
    structurePips.length > 0
      ? y - STRATEGIC_NODE_RADIUS - 27
      : y - STRATEGIC_NODE_RADIUS - 20;
  if (waveImpact) {
    const label = waveImpact.ownershipWillFlip
      ? `WAVE ${waveImpact.earliestEtaTurns}T → ${waveImpact.projectedOwner === 'player' ? 'PLAYER' : waveImpact.projectedOwner.toUpperCase()}`
      : `WAVE ${waveImpact.earliestEtaTurns}T (${waveImpact.projectedFleetCount > waveImpact.fleetCountNow ? '+' : ''}${waveImpact.projectedFleetCount - waveImpact.fleetCountNow}u)`;
    drawPillBadge(
      ctx,
      x,
      topBadgeY,
      label,
      '#38bdf8',
      '#7dd3fc',
    );
  } else if (isFlipped) {
    drawPillBadge(
      ctx,
      x,
      topBadgeY,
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
    drawPillBadge(ctx, x, topBadgeY, label, color, color);
  }

  // Bottom labels: Node Name + Fleet Count (or Fog of War badge).
  ctx.save();
  ctx.font = 'bold 12px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
  ctx.fillStyle = isFogged ? COLORS.textSecondary : COLORS.textPrimary;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  const hqSuffix = node.isHomeworld ? ' [HQ]' : '';
  const anchorSuffix = !isFogged && node.isAnchored ? ' [A]' : '';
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

  if (isFogged) {
    ctx.fillText(
      `${node.name}${hqSuffix} (${ownerTag})`,
      x,
      y + STRATEGIC_NODE_RADIUS + 8,
    );
    ctx.restore();
    const lastSeen = nodeIntel?.lastSeenTurn ?? 0;
    drawPillBadge(
      ctx,
      x,
      y + STRATEGIC_NODE_RADIUS + 28,
      `? (T${lastSeen})`,
      '#64748b',
      '#cbd5e1',
      true,
    );
    return;
  }

  ctx.fillText(
    `${node.name}${hqSuffix}${anchorSuffix}`,
    x,
    y + STRATEGIC_NODE_RADIUS + 9,
  );

  const queueTag =
    node.productionQueue.length > 0 ? ` | Q:${node.productionQueue.length}` : '';
  const unmooredTag = node.fleet.some((u) => u.unmoored) ? ' | !UNMOORED' : '';
  const driftTag = node.fleet.some((u) => (u.chronalDriftTurns ?? 0) > 0)
    ? ' | !SICK'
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
    drawPendingAttacks(ctx, state, overlay.intelByNode);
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
