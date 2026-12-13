import { issuePlayerOrder } from '../sim/tactical/engine';
import type {
  HardpointState,
  TacticalState,
  TacticalUnit,
  Vec2,
} from '../sim/tactical/types';
import {
  getHardpointScreenPos,
  isoScreenToWorld,
  worldToIsoScreen,
} from '../render/isoProjection';
import type { SelectionBoxRect } from '../render/tacticalCanvas';

export interface HoveredHardpointInfo {
  unitId: string;
  hardpointId: string;
  label: string;
  hp: number;
  maxHp: number;
}

export interface TacticalInputCallbacks {
  getState: () => TacticalState;
  onUiStateChange?: () => void;
}

export interface TacticalInputController {
  getSelectedUnitIds: () => ReadonlySet<string>;
  getDragBox: () => SelectionBoxRect | null;
  getHoveredHardpoint: () => HoveredHardpointInfo | null;
  isAttackMoveMode: () => boolean;
  setAttackMoveMode: (enabled: boolean) => void;
  clearSelection: () => void;
  selectAllPlayerUnits: () => void;
  pruneDeadSelections: () => void;
  destroy: () => void;
}

const DRAG_THRESHOLD_PX = 6;
const CLICK_HIT_PADDING = 10;
const HARDPOINT_HIT_RADIUS_PX = 9;

function toScreenCoords(
  canvas: HTMLCanvasElement,
  state: TacticalState,
  clientX: number,
  clientY: number,
): Vec2 {
  const rect = canvas.getBoundingClientRect();
  const scaleX = rect.width > 0 ? state.mapWidth / rect.width : 1;
  const scaleY = rect.height > 0 ? state.mapHeight / rect.height : 1;
  return {
    x: (clientX - rect.left) * scaleX,
    y: (clientY - rect.top) * scaleY,
  };
}

function clampWorldTarget(point: Vec2, state: TacticalState): Vec2 {
  return {
    x: Math.max(4, Math.min(state.mapWidth - 4, point.x)),
    y: Math.max(4, Math.min(state.mapHeight - 4, point.y)),
  };
}

function screenToWorld(state: TacticalState, screenPoint: Vec2): Vec2 {
  return isoScreenToWorld(
    screenPoint.x,
    screenPoint.y,
    state.mapWidth,
    state.mapHeight,
    state.mapWidth,
    state.mapHeight,
  );
}

function hitTestHardpoint(
  state: TacticalState,
  screenPoint: Vec2,
  visibleEnemyIds: ReadonlySet<string>,
): { unit: TacticalUnit; hardpoint: HardpointState } | null {
  let best: { unit: TacticalUnit; hardpoint: HardpointState } | null = null;
  let bestDistSq = Number.POSITIVE_INFINITY;
  const maxDistSq = HARDPOINT_HIT_RADIUS_PX * HARDPOINT_HIT_RADIUS_PX;

  for (const unit of state.units) {
    if (!unit.alive || unit.team !== 'enemy' || !visibleEnemyIds.has(unit.id)) {
      continue;
    }
    for (const hp of unit.hardpoints) {
      if (!hp.alive) continue;
      const hpPos = getHardpointScreenPos(
        unit,
        hp,
        state.mapWidth,
        state.mapHeight,
        state.mapWidth,
        state.mapHeight,
      );
      const dx = hpPos.x - screenPoint.x;
      const dy = hpPos.y - screenPoint.y;
      const d2 = dx * dx + dy * dy;
      if (d2 <= maxDistSq && d2 < bestDistSq) {
        best = { unit, hardpoint: hp };
        bestDistSq = d2;
      }
    }
  }

  return best;
}

function hitTestUnit(
  state: TacticalState,
  screenPoint: Vec2,
  team: 'player' | 'enemy',
  visibleEnemyIds?: ReadonlySet<string>,
): TacticalUnit | null {
  let best: TacticalUnit | null = null;
  let bestDistSq = Number.POSITIVE_INFINITY;

  for (const unit of state.units) {
    if (!unit.alive || unit.team !== team) continue;
    if (team === 'player' && unit.isStatic) continue;
    if (team === 'enemy' && visibleEnemyIds && !visibleEnemyIds.has(unit.id)) {
      continue;
    }
    const unitScreen = worldToIsoScreen(
      unit.x,
      unit.y,
      state.mapWidth,
      state.mapHeight,
      state.mapWidth,
      state.mapHeight,
    );
    const hitRadius = unit.radius + CLICK_HIT_PADDING;
    const dx = unitScreen.x - screenPoint.x;
    const dy = unitScreen.y - screenPoint.y;
    const d2 = dx * dx + dy * dy;
    if (d2 <= hitRadius * hitRadius && d2 < bestDistSq) {
      best = unit;
      bestDistSq = d2;
    }
  }

  return best;
}

function normalizeRect(a: Vec2, b: Vec2): SelectionBoxRect {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return {
    x,
    y,
    width: Math.abs(b.x - a.x),
    height: Math.abs(b.y - a.y),
  };
}

export function createTacticalInputController(
  canvas: HTMLCanvasElement,
  callbacks: TacticalInputCallbacks,
): TacticalInputController {
  const selectedUnitIds = new Set<string>();
  let attackMoveMode = false;
  let dragStart: Vec2 | null = null;
  let dragCurrent: Vec2 | null = null;
  let activePointerId: number | null = null;
  let hoveredHardpoint: HoveredHardpointInfo | null = null;

  const notify = (): void => {
    callbacks.onUiStateChange?.();
  };

  const updateHoveredHardpoint = (state: TacticalState, screenPos: Vec2): void => {
    const visibleSet = new Set(state.visibleToPlayerIds);
    const hit = hitTestHardpoint(state, screenPos, visibleSet);
    const next: HoveredHardpointInfo | null = hit
      ? {
          unitId: hit.unit.id,
          hardpointId: hit.hardpoint.id,
          label: hit.hardpoint.label,
          hp: hit.hardpoint.hp,
          maxHp: hit.hardpoint.maxHp,
        }
      : null;

    const changed =
      (hoveredHardpoint?.unitId ?? null) !== (next?.unitId ?? null) ||
      (hoveredHardpoint?.hardpointId ?? null) !== (next?.hardpointId ?? null);

    hoveredHardpoint = next;
    if (changed) {
      notify();
    }
  };

  const pruneDeadSelections = (): void => {
    const state = callbacks.getState();
    const alivePlayerIds = new Set(
      state.units.filter((u) => u.alive && u.team === 'player').map((u) => u.id),
    );
    let changed = false;
    for (const id of [...selectedUnitIds]) {
      if (!alivePlayerIds.has(id)) {
        selectedUnitIds.delete(id);
        changed = true;
      }
    }

    if (hoveredHardpoint) {
      const visibleSet = new Set(state.visibleToPlayerIds);
      const target = state.units.find(
        (u) => u.id === hoveredHardpoint?.unitId && u.alive && visibleSet.has(u.id),
      );
      const hp = target?.hardpoints.find(
        (h) => h.id === hoveredHardpoint?.hardpointId && h.alive,
      );
      if (!target || !hp) {
        hoveredHardpoint = null;
        changed = true;
      } else {
        hoveredHardpoint = {
          unitId: target.id,
          hardpointId: hp.id,
          label: hp.label,
          hp: hp.hp,
          maxHp: hp.maxHp,
        };
      }
    }

    if (changed) {
      notify();
    }
  };

  const getDragBox = (): SelectionBoxRect | null => {
    if (!dragStart || !dragCurrent) return null;
    if (Math.hypot(dragCurrent.x - dragStart.x, dragCurrent.y - dragStart.y) < DRAG_THRESHOLD_PX) {
      return null;
    }
    return normalizeRect(dragStart, dragCurrent);
  };

  const handleContextMenu = (event: MouseEvent): void => {
    event.preventDefault();
  };

  const handlePointerDown = (event: PointerEvent): void => {
    const state = callbacks.getState();
    const screenPos = toScreenCoords(canvas, state, event.clientX, event.clientY);

    if (event.button === 0) {
      // Left click: if attack-move is armed and player units are selected, execute attack-move.
      pruneDeadSelections();
      if (attackMoveMode && selectedUnitIds.size > 0) {
        const worldTarget = clampWorldTarget(screenToWorld(state, screenPos), state);
        issuePlayerOrder(state, {
          type: 'attack_move',
          unitIds: [...selectedUnitIds],
          target: worldTarget,
        });
        attackMoveMode = false;
        notify();
        return;
      }

      dragStart = screenPos;
      dragCurrent = screenPos;
      activePointerId = event.pointerId;
      try {
        canvas.setPointerCapture(event.pointerId);
      } catch {
        // Synthetic pointer events in tests may not support capture.
      }
      return;
    }

    if (event.button === 2) {
      // Right click: attack visible enemy hardpoint/hull, attack-move, or move.
      event.preventDefault();
      pruneDeadSelections();
      if (selectedUnitIds.size === 0) {
        return;
      }

      const unitIds = [...selectedUnitIds];
      const visibleEnemyIds = new Set(state.visibleToPlayerIds);
      const clickedHardpoint = hitTestHardpoint(state, screenPos, visibleEnemyIds);

      if (clickedHardpoint) {
        issuePlayerOrder(state, {
          type: 'attack_target',
          unitIds,
          targetUnitId: clickedHardpoint.unit.id,
          targetHardpointId: clickedHardpoint.hardpoint.id,
        });
      } else {
        const clickedEnemy = hitTestUnit(state, screenPos, 'enemy', visibleEnemyIds);
        if (clickedEnemy) {
          issuePlayerOrder(state, {
            type: 'attack_target',
            unitIds,
            targetUnitId: clickedEnemy.id,
          });
        } else {
          const worldTarget = clampWorldTarget(screenToWorld(state, screenPos), state);
          if (event.shiftKey || attackMoveMode) {
            issuePlayerOrder(state, {
              type: 'attack_move',
              unitIds,
              target: worldTarget,
            });
          } else {
            issuePlayerOrder(state, {
              type: 'move',
              unitIds,
              target: worldTarget,
            });
          }
        }
      }

      if (attackMoveMode) {
        attackMoveMode = false;
      }
      notify();
    }
  };

  const handlePointerMove = (event: PointerEvent): void => {
    const state = callbacks.getState();
    const screenPos = toScreenCoords(canvas, state, event.clientX, event.clientY);

    if (dragStart && (activePointerId === null || event.pointerId === activePointerId)) {
      dragCurrent = screenPos;
    }

    updateHoveredHardpoint(state, screenPos);
  };

  const handlePointerUp = (event: PointerEvent): void => {
    if (
      event.button !== 0 ||
      !dragStart ||
      (activePointerId !== null && event.pointerId !== activePointerId)
    ) {
      return;
    }

    const state = callbacks.getState();
    const endPos = toScreenCoords(canvas, state, event.clientX, event.clientY);
    const startPos = dragStart;
    dragStart = null;
    dragCurrent = null;
    activePointerId = null;

    try {
      if (canvas.hasPointerCapture(event.pointerId)) {
        canvas.releasePointerCapture(event.pointerId);
      }
    } catch {
      // Ignore synthetic pointer capture release errors.
    }

    const dragDist = Math.hypot(endPos.x - startPos.x, endPos.y - startPos.y);

    if (dragDist >= DRAG_THRESHOLD_PX) {
      // Box-select all alive player units whose projected iso center falls inside rect.
      const rect = normalizeRect(startPos, endPos);
      if (!event.shiftKey) {
        selectedUnitIds.clear();
      }
      for (const unit of state.units) {
        if (!unit.alive || unit.team !== 'player' || unit.isStatic) continue;
        const unitScreen = worldToIsoScreen(
          unit.x,
          unit.y,
          state.mapWidth,
          state.mapHeight,
          state.mapWidth,
          state.mapHeight,
        );
        if (
          unitScreen.x >= rect.x &&
          unitScreen.x <= rect.x + rect.width &&
          unitScreen.y >= rect.y &&
          unitScreen.y <= rect.y + rect.height
        ) {
          selectedUnitIds.add(unit.id);
        }
      }
    } else {
      // Click-select single player unit in iso screen space.
      const clickedFriendly = hitTestUnit(state, endPos, 'player');
      if (clickedFriendly) {
        if (event.shiftKey) {
          if (selectedUnitIds.has(clickedFriendly.id)) {
            selectedUnitIds.delete(clickedFriendly.id);
          } else {
            selectedUnitIds.add(clickedFriendly.id);
          }
        } else {
          selectedUnitIds.clear();
          selectedUnitIds.add(clickedFriendly.id);
        }
      } else if (!event.shiftKey) {
        selectedUnitIds.clear();
      }
    }

    notify();
  };

  const handleKeyDown = (event: KeyboardEvent): void => {
    if (event.code === 'KeyA' && !event.ctrlKey && !event.metaKey && !event.altKey) {
      pruneDeadSelections();
      if (selectedUnitIds.size > 0) {
        attackMoveMode = !attackMoveMode;
        notify();
      }
    } else if (event.code === 'Escape') {
      if (attackMoveMode) {
        attackMoveMode = false;
      } else {
        selectedUnitIds.clear();
      }
      notify();
    }
  };

  canvas.addEventListener('contextmenu', handleContextMenu);
  canvas.addEventListener('pointerdown', handlePointerDown);
  window.addEventListener('pointermove', handlePointerMove);
  window.addEventListener('pointerup', handlePointerUp);
  window.addEventListener('keydown', handleKeyDown);

  return {
    getSelectedUnitIds: () => selectedUnitIds,
    getDragBox,
    getHoveredHardpoint: () => hoveredHardpoint,
    isAttackMoveMode: () => attackMoveMode,
    setAttackMoveMode: (enabled: boolean) => {
      attackMoveMode = enabled;
      notify();
    },
    clearSelection: () => {
      selectedUnitIds.clear();
      attackMoveMode = false;
      hoveredHardpoint = null;
      notify();
    },
    selectAllPlayerUnits: () => {
      const state = callbacks.getState();
      selectedUnitIds.clear();
      for (const unit of state.units) {
        if (unit.alive && unit.team === 'player' && !unit.isStatic) {
          selectedUnitIds.add(unit.id);
        }
      }
      notify();
    },
    pruneDeadSelections,
    destroy: () => {
      hoveredHardpoint = null;
      canvas.removeEventListener('contextmenu', handleContextMenu);
      canvas.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('keydown', handleKeyDown);
    },
  };
}
