import { issuePlayerOrder } from '../sim/tactical/engine';
import type { TacticalState, TacticalUnit, Vec2 } from '../sim/tactical/types';
import type { SelectionBoxRect } from '../render/tacticalCanvas';

export interface TacticalInputCallbacks {
  getState: () => TacticalState;
  onUiStateChange?: () => void;
}

export interface TacticalInputController {
  getSelectedUnitIds: () => ReadonlySet<string>;
  getDragBox: () => SelectionBoxRect | null;
  isAttackMoveMode: () => boolean;
  setAttackMoveMode: (enabled: boolean) => void;
  clearSelection: () => void;
  selectAllPlayerUnits: () => void;
  pruneDeadSelections: () => void;
  destroy: () => void;
}

const DRAG_THRESHOLD_PX = 6;
const CLICK_HIT_PADDING = 10;

function toWorldCoords(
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

function hitTestUnit(
  units: readonly TacticalUnit[],
  point: Vec2,
  team: 'player' | 'enemy',
): TacticalUnit | null {
  let best: TacticalUnit | null = null;
  let bestDistSq = Number.POSITIVE_INFINITY;

  for (const unit of units) {
    if (!unit.alive || unit.team !== team) continue;
    if (team === 'player' && unit.isStatic) continue;
    const hitRadius = unit.radius + CLICK_HIT_PADDING;
    const dx = unit.x - point.x;
    const dy = unit.y - point.y;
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

  const notify = (): void => {
    callbacks.onUiStateChange?.();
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
    const worldPos = toWorldCoords(canvas, state, event.clientX, event.clientY);

    if (event.button === 0) {
      // Left click: if attack-move is armed and player units are selected, execute attack-move.
      pruneDeadSelections();
      if (attackMoveMode && selectedUnitIds.size > 0) {
        issuePlayerOrder(state, {
          type: 'attack_move',
          unitIds: [...selectedUnitIds],
          target: worldPos,
        });
        attackMoveMode = false;
        notify();
        return;
      }

      dragStart = worldPos;
      dragCurrent = worldPos;
      activePointerId = event.pointerId;
      try {
        canvas.setPointerCapture(event.pointerId);
      } catch {
        // Synthetic pointer events in tests may not support capture.
      }
      return;
    }

    if (event.button === 2) {
      // Right click: attack enemy, attack-move (Shift or Attack-Move mode), or move.
      event.preventDefault();
      pruneDeadSelections();
      if (selectedUnitIds.size === 0) {
        return;
      }

      const unitIds = [...selectedUnitIds];
      const clickedEnemy = hitTestUnit(state.units, worldPos, 'enemy');

      if (clickedEnemy) {
        issuePlayerOrder(state, {
          type: 'attack_target',
          unitIds,
          targetUnitId: clickedEnemy.id,
        });
      } else if (event.shiftKey || attackMoveMode) {
        issuePlayerOrder(state, {
          type: 'attack_move',
          unitIds,
          target: worldPos,
        });
      } else {
        issuePlayerOrder(state, {
          type: 'move',
          unitIds,
          target: worldPos,
        });
      }

      if (attackMoveMode) {
        attackMoveMode = false;
      }
      notify();
    }
  };

  const handlePointerMove = (event: PointerEvent): void => {
    if (!dragStart || (activePointerId !== null && event.pointerId !== activePointerId)) {
      return;
    }
    const state = callbacks.getState();
    dragCurrent = toWorldCoords(canvas, state, event.clientX, event.clientY);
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
    const endPos = toWorldCoords(canvas, state, event.clientX, event.clientY);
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
      // Box-select all alive player units (both original and injected).
      const rect = normalizeRect(startPos, endPos);
      if (!event.shiftKey) {
        selectedUnitIds.clear();
      }
      for (const unit of state.units) {
        if (!unit.alive || unit.team !== 'player' || unit.isStatic) continue;
        if (
          unit.x >= rect.x &&
          unit.x <= rect.x + rect.width &&
          unit.y >= rect.y &&
          unit.y <= rect.y + rect.height
        ) {
          selectedUnitIds.add(unit.id);
        }
      }
    } else {
      // Click-select single player unit.
      const clickedFriendly = hitTestUnit(state.units, endPos, 'player');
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
    isAttackMoveMode: () => attackMoveMode,
    setAttackMoveMode: (enabled: boolean) => {
      attackMoveMode = enabled;
      notify();
    },
    clearSelection: () => {
      selectedUnitIds.clear();
      attackMoveMode = false;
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
      canvas.removeEventListener('contextmenu', handleContextMenu);
      canvas.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('keydown', handleKeyDown);
    },
  };
}
