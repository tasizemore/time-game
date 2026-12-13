import {
  ORIGINAL_FIGHT_RECORD,
  TEMPORAL_REPLAY_RECORD,
} from '../../data/tacticalScenarios';
import { createTacticalInputController } from '../input/tacticalInput';
import { renderTacticalCanvas } from '../render/tacticalCanvas';
import {
  TACTICAL_FIXED_DT,
  initTacticalBattle,
  stepTacticalTick,
} from '../sim/tactical/engine';
import type { BattleRecord, TacticalState } from '../sim/tactical/types';

type ScenarioKey = 'original' | 'replay';

const SCENARIOS: Record<ScenarioKey, BattleRecord> = {
  original: ORIGINAL_FIGHT_RECORD,
  replay: TEMPORAL_REPLAY_RECORD,
};

function requireElement<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) {
    throw new Error(`Missing required DOM element: #${id}`);
  }
  return el as T;
}

export function mountTacticalDebugApp(): void {
  const canvas = requireElement<HTMLCanvasElement>('tactical-canvas');
  const btnOriginal = requireElement<HTMLButtonElement>('btn-original-fight');
  const btnReplay = requireElement<HTMLButtonElement>('btn-temporal-replay');
  const btnReset = requireElement<HTMLButtonElement>('btn-reset');
  const btnAttackMove = requireElement<HTMLButtonElement>('btn-attack-move');

  const statusScenario = requireElement<HTMLElement>('status-scenario');
  const statusTime = requireElement<HTMLElement>('status-time');
  const statusSelected = requireElement<HTMLElement>('status-selected');
  const statusCounts = requireElement<HTMLElement>('status-counts');
  const outcomeBanner = requireElement<HTMLElement>('outcome-banner');
  const outcomeWinner = requireElement<HTMLElement>('outcome-winner');
  const outcomeSurvivors = requireElement<HTMLElement>('outcome-survivors');

  let activeScenario: ScenarioKey = 'original';
  let state: TacticalState = initTacticalBattle(SCENARIOS[activeScenario]);
  let accumulator = 0;
  let lastFrameMs: number | null = null;

  const input = createTacticalInputController(canvas, {
    getState: () => state,
    onUiStateChange: () => updateHud(),
  });

  function updateHud(): void {
    const selectedIds = input.getSelectedUnitIds();
    let playerAlive = 0;
    let enemyAlive = 0;
    let injectedSelected = 0;

    for (const unit of state.units) {
      if (!unit.alive) continue;
      if (unit.team === 'player') {
        playerAlive += 1;
        if (unit.origin === 'injected' && selectedIds.has(unit.id)) {
          injectedSelected += 1;
        }
      } else {
        enemyAlive += 1;
      }
    }

    const elapsedSec = (state.tick / state.tickRate).toFixed(1);
    statusScenario.textContent = state.label;
    statusTime.textContent = `t = ${elapsedSec}s (tick ${state.tick})`;
    statusSelected.textContent =
      injectedSelected > 0
        ? `Selected: ${selectedIds.size} (${injectedSelected} injected)`
        : `Selected: ${selectedIds.size}`;
    statusCounts.textContent = `Player: ${playerAlive} | Enemy: ${enemyAlive}`;

    btnOriginal.dataset.active = String(activeScenario === 'original');
    btnReplay.dataset.active = String(activeScenario === 'replay');
    btnAttackMove.dataset.active = String(input.isAttackMoveMode());

    if (state.status === 'finished' && state.outcome) {
      outcomeBanner.hidden = false;
      outcomeBanner.dataset.winner = state.outcome.winner;
      outcomeWinner.textContent =
        state.outcome.winner === 'player'
          ? `PLAYER VICTORY (${(state.outcome.durationTicks / state.tickRate).toFixed(1)}s)`
          : `ENEMY VICTORY — DEFEAT (${(state.outcome.durationTicks / state.tickRate).toFixed(1)}s)`;
      outcomeSurvivors.textContent =
        state.outcome.survivingUnitIds.length > 0
          ? `Surviving unit IDs: ${state.outcome.survivingUnitIds.join(', ')}`
          : 'Surviving unit IDs: none';
    } else {
      outcomeBanner.hidden = true;
      outcomeBanner.dataset.winner = '';
      outcomeWinner.textContent = '';
      outcomeSurvivors.textContent = '';
    }
  }

  function launchScenario(key: ScenarioKey): void {
    activeScenario = key;
    state = initTacticalBattle(SCENARIOS[key]);
    accumulator = 0;
    lastFrameMs = null;
    input.clearSelection();
    updateHud();
    render();
  }

  function render(): void {
    renderTacticalCanvas(canvas, state, {
      selectedUnitIds: input.getSelectedUnitIds(),
      dragBox: input.getDragBox(),
      attackMoveMode: input.isAttackMoveMode(),
      hoveredHardpoint: input.getHoveredHardpoint(),
    });
  }

  btnOriginal.addEventListener('click', () => launchScenario('original'));
  btnReplay.addEventListener('click', () => launchScenario('replay'));
  btnReset.addEventListener('click', () => launchScenario(activeScenario));
  btnAttackMove.addEventListener('click', () => {
    input.pruneDeadSelections();
    if (input.getSelectedUnitIds().size > 0) {
      input.setAttackMoveMode(!input.isAttackMoveMode());
    }
  });

  function frame(nowMs: number): void {
    if (lastFrameMs !== null) {
      // Clamp frame delta to prevent spiral of death after tab backgrounding.
      const frameDeltaSec = Math.min(0.1, Math.max(0, (nowMs - lastFrameMs) / 1000));
      accumulator += frameDeltaSec;

      let stepped = false;
      while (accumulator >= TACTICAL_FIXED_DT) {
        accumulator -= TACTICAL_FIXED_DT;
        if (state.status === 'running') {
          stepTacticalTick(state);
          stepped = true;
        }
      }

      if (stepped) {
        input.pruneDeadSelections();
        updateHud();
      }
    }

    lastFrameMs = nowMs;
    render();
    window.requestAnimationFrame(frame);
  }

  updateHud();
  render();
  window.requestAnimationFrame(frame);
}
