import {
  STRATEGIC_MAP_HEIGHT,
  STRATEGIC_MAP_WIDTH,
  STRATEGIC_NODE_LAYOUT,
  STRATEGIC_NODE_RADIUS,
} from '../../data/strategicLayout';

export interface StrategicInputCallbacks {
  getNodeOrder: () => readonly string[];
  onSelectNode: (nodeId: string | null) => void;
  onHoverNode: (nodeId: string | null) => void;
}

export interface StrategicInputController {
  destroy: () => void;
}

const NODE_HIT_PADDING = 10;

function toLogicalCoords(
  canvas: HTMLCanvasElement,
  clientX: number,
  clientY: number,
): { x: number; y: number } {
  const rect = canvas.getBoundingClientRect();
  const scaleX = rect.width > 0 ? STRATEGIC_MAP_WIDTH / rect.width : 1;
  const scaleY = rect.height > 0 ? STRATEGIC_MAP_HEIGHT / rect.height : 1;
  return {
    x: (clientX - rect.left) * scaleX,
    y: (clientY - rect.top) * scaleY,
  };
}

function hitTestNode(
  nodeOrder: readonly string[],
  x: number,
  y: number,
): string | null {
  const maxDist = STRATEGIC_NODE_RADIUS + NODE_HIT_PADDING;
  const maxDistSq = maxDist * maxDist;
  let closestId: string | null = null;
  let closestDistSq = Number.POSITIVE_INFINITY;

  for (const nodeId of nodeOrder) {
    const pos = STRATEGIC_NODE_LAYOUT[nodeId];
    if (!pos) continue;
    const dx = pos.x - x;
    const dy = pos.y - y;
    const d2 = dx * dx + dy * dy;
    if (d2 <= maxDistSq && d2 < closestDistSq) {
      closestId = nodeId;
      closestDistSq = d2;
    }
  }

  return closestId;
}

export function createStrategicInputController(
  canvas: HTMLCanvasElement,
  callbacks: StrategicInputCallbacks,
): StrategicInputController {
  let hoveredNodeId: string | null = null;

  const handlePointerMove = (event: PointerEvent): void => {
    const pt = toLogicalCoords(canvas, event.clientX, event.clientY);
    const hit = hitTestNode(callbacks.getNodeOrder(), pt.x, pt.y);
    if (hit !== hoveredNodeId) {
      hoveredNodeId = hit;
      canvas.style.cursor = hit ? 'pointer' : 'default';
      callbacks.onHoverNode(hit);
    }
  };

  const handlePointerLeave = (): void => {
    if (hoveredNodeId !== null) {
      hoveredNodeId = null;
      canvas.style.cursor = 'default';
      callbacks.onHoverNode(null);
    }
  };

  const handlePointerDown = (event: PointerEvent): void => {
    if (event.button !== 0) return;
    const pt = toLogicalCoords(canvas, event.clientX, event.clientY);
    const hit = hitTestNode(callbacks.getNodeOrder(), pt.x, pt.y);
    callbacks.onSelectNode(hit);
  };

  canvas.addEventListener('pointermove', handlePointerMove);
  canvas.addEventListener('pointerleave', handlePointerLeave);
  canvas.addEventListener('pointerdown', handlePointerDown);

  return {
    destroy: () => {
      canvas.removeEventListener('pointermove', handlePointerMove);
      canvas.removeEventListener('pointerleave', handlePointerLeave);
      canvas.removeEventListener('pointerdown', handlePointerDown);
    },
  };
}
