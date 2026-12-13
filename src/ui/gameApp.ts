import { DEFAULT_STRUCTURES } from '../../data/strategicConfig';
import { createStrategicInputController } from '../input/strategicInput';
import {
  createTacticalInputController,
  type TacticalInputController,
} from '../input/tacticalInput';
import {
  renderStrategicCanvas,
  type StrategicViewMode,
} from '../render/strategicCanvas';
import { renderTacticalCanvas } from '../render/tacticalCanvas';
import {
  buildPresentTacticalBattleRecord,
  buildPresentTacticalOutcomeOverride,
  buildTacticalBattleRecord,
  buildTacticalOutcomeOverride,
  createStrategicGame,
  getCoexistingTwinUnitIds,
  type EligibleInterventionTarget,
  type FactionProfileConfig,
  type MajorFactionId,
  type NodeIntelRecord,
  type PendingCascadeBattle,
  type PendingTurnBattle,
  type PreparedIntervention,
  type ProductionJob,
  type StrategicConfig,
  type StrategicNodeState,
  type StrategicState,
  type StrategicTimelineEngine,
  type StructureDefinitionConfig,
  type StructureTypeId,
  type TimelineRippleSummary,
  type TurnIntelSnapshot,
  type UnitArchetypeId,
  type UnitInstance,
  type WaveNodeImpactPreview,
} from '../sim/strategic/index';
import {
  TACTICAL_FIXED_DT,
  initTacticalBattle,
  stepTacticalTick,
  type TacticalState,
} from '../sim/tactical/index';

type AppMode = 'strategic' | 'tactical';

type ActiveTacticalSession =
  | {
      kind: 'intervention';
      prepared: PreparedIntervention;
      state: TacticalState;
      committed: boolean;
      waveSummaryText: string | null;
      commitError: string | null;
    }
  | {
      kind: 'present';
      pendingBattle: PendingTurnBattle;
      state: TacticalState;
      committed: boolean;
      summaryText: string | null;
      commitError: string | null;
    }
  | {
      kind: 'cascade';
      pendingBattle: PendingCascadeBattle;
      state: TacticalState;
      committed: boolean;
      ripple: TimelineRippleSummary | null;
      summaryText: string | null;
      commitError: string | null;
    };

function requireElement<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) {
    throw new Error(`Missing required DOM element: #${id}`);
  }
  return el as T;
}

function clearElement(el: HTMLElement): void {
  while (el.firstChild) {
    el.removeChild(el.firstChild);
  }
}

function formatOwner(
  owner: StrategicNodeState['owner'],
  playerFaction: MajorFactionId = 'hegemony',
): string {
  if (owner === 'player') {
    return playerFaction === 'vanguard'
      ? 'Vanguard (Player)'
      : 'Hegemony (Player)';
  }
  if (owner === 'rival') return 'Directorate (Rival)';
  if (owner === 'minor') return 'Minor Faction';
  return 'Neutral';
}

function formatArchetypeShort(archetype: UnitArchetypeId): string {
  switch (archetype) {
    case 'militia':
      return 'Militia';
    case 'frigate':
      return 'Frigate';
    case 'cruiser':
      return 'Heavy Cruiser';
    case 'dreadnought':
      return 'Dreadnought';
    case 'raider':
      return 'Raider';
    case 'interceptor':
      return 'Interceptor';
    case 'phase_cruiser':
      return 'Phase Cruiser';
  }
}

function formatProductionJobLabel(
  job: ProductionJob,
  config: StrategicConfig,
): string {
  if (job.kind === 'structure' && job.structureId) {
    return config.structureDefinitions?.[job.structureId]?.name ?? job.structureId;
  }
  return job.archetype ? formatArchetypeShort(job.archetype) : 'Unknown';
}

const STRUCTURE_DISPLAY_ORDER: readonly StructureTypeId[] = [
  'metal_extractor',
  'crystal_refinery',
  'orbital_defense',
  'time_gate',
  'chronoscope',
  'chronium_spire',
];

function getStructureDefs(
  config: StrategicConfig,
): Record<StructureTypeId, StructureDefinitionConfig> {
  return config.structureDefinitions ?? DEFAULT_STRUCTURES;
}

function hasActiveTimeGate(node: StrategicNodeState): boolean {
  return node.structures.includes('time_gate') || node.isChronoRelay;
}

function formatStructureList(
  structures: readonly StructureTypeId[],
  config: StrategicConfig,
): string {
  if (structures.length === 0) return 'None';
  const defs = getStructureDefs(config);
  const counts = new Map<StructureTypeId, number>();
  for (const s of structures) {
    counts.set(s, (counts.get(s) ?? 0) + 1);
  }
  const parts: string[] = [];
  for (const [id, count] of counts) {
    const name = defs[id]?.name ?? id;
    parts.push(count > 1 ? `${name} ×${count}` : name);
  }
  return parts.join(', ');
}

function formatSigned(n: number): string {
  return n > 0 ? `+${n}` : String(n);
}

function sumIncome(
  state: StrategicState,
  config: StrategicConfig,
): { metal: number; crystal: number; chronium: number } {
  const defs = getStructureDefs(config);
  let metal = 0;
  let crystal = 0;
  let chronium = config.baseChroniumIncome ?? 0;
  for (const nodeId of state.nodeOrder) {
    const node = state.nodes[nodeId];
    if (node && node.owner === 'player') {
      metal += node.metalIncome;
      crystal += node.crystalIncome;
      const spireBonus = node.structures.reduce(
        (sum, sId) => sum + (defs[sId]?.chroniumIncomeBonus ?? 0),
        0,
      );
      chronium += node.chronoIncome + spireBonus;
    }
  }
  return { metal, crystal, chronium };
}

function formatUnitStatusTags(unit: UnitInstance, driftPerStackPct = 10): string {
  const parts: string[] = [];
  if (unit.projectedFromTurn !== undefined) {
    parts.push(`from T${unit.projectedFromTurn}`);
  }
  if ((unit.chronalDriftTurns ?? 0) > 0) {
    parts.push(
      `Time Sickness -${(unit.chronalDriftTurns ?? 0) * driftPerStackPct}%`,
    );
  }
  if (unit.isBorrowed) {
    parts.push('BORROWED');
  }
  if (unit.movedThisTurn) {
    parts.push('MOVED');
  }
  if (unit.unmoored) {
    parts.push('UNMOORED -35%');
  }
  return parts.length > 0 ? ` [${parts.join(' · ')}]` : '';
}

function createUnitRowElement(options: {
  unit: UnitInstance;
  driftPct: number;
  isTwin: boolean;
  isHeld?: boolean;
  checkbox?: {
    checked: boolean;
    disabled: boolean;
    onChange: (checked: boolean) => void;
    datasetUnitId?: string;
  };
}): HTMLLabelElement {
  const { unit, driftPct, isTwin, isHeld, checkbox } = options;
  const row = document.createElement('label');
  row.className = 'unit-row';

  if (checkbox) {
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    if (checkbox.datasetUnitId) {
      cb.dataset.unitId = checkbox.datasetUnitId;
    }
    cb.disabled = checkbox.disabled;
    cb.checked = checkbox.checked;
    cb.addEventListener('change', () => checkbox.onChange(cb.checked));
    row.appendChild(cb);
  }

  const hpPct = Math.round((unit.hpRatio ?? 1) * 100);
  const heldTag = isHeld ? ' [HELD]' : '';
  const span = document.createElement('span');
  span.textContent = `${formatArchetypeShort(unit.archetype)} (${unit.id}) — Pwr ${unit.power}, M${unit.mass}, ${hpPct}% HP${formatUnitStatusTags(unit, driftPct)}${heldTag}`;
  row.appendChild(span);

  if (hpPct < 100) {
    const dmgBadge = document.createElement('span');
    dmgBadge.className = 'dmg-badge';
    dmgBadge.textContent = 'DMG';
    row.appendChild(dmgBadge);
  }

  if (isTwin) {
    const twinBadge = document.createElement('span');
    twinBadge.className = 'twin-badge';
    twinBadge.textContent = 'TWIN';
    row.appendChild(twinBadge);
  }

  return row;
}

export function mountGameApp(seed?: number): {
  engine: StrategicTimelineEngine;
  destroy: () => void;
} {
  let currentSeed = seed;
  let selectedFaction: MajorFactionId = 'hegemony';
  let engine = createStrategicGame({
    ...(currentSeed !== undefined ? { seed: currentSeed } : {}),
    playerFaction: selectedFaction,
  });

  // Views
  const strategicView = requireElement<HTMLElement>('strategic-view');
  const tacticalView = requireElement<HTMLElement>('tactical-view');

  // Strategic HUD
  const hudEra = requireElement<HTMLElement>('hud-era');
  const hudMetal = requireElement<HTMLElement>('hud-metal');
  const hudCrystal = requireElement<HTMLElement>('hud-crystal');
  const hudChronium = requireElement<HTMLElement>('hud-chronium');
  const selectFaction = requireElement<HTMLSelectElement>('select-faction');
  const btnReturnPresent = requireElement<HTMLButtonElement>('btn-return-present');
  const btnEndTurn = requireElement<HTMLButtonElement>('btn-end-turn');
  const btnForceEndTurn = requireElement<HTMLButtonElement>('btn-force-end-turn');
  const btnNewMatch = requireElement<HTMLButtonElement>('btn-new-match');

  // Vanguard Debt Ledger & Active Time Waves HUD
  const debtLedgerPanel = requireElement<HTMLElement>('debt-ledger-panel');
  const debtLedgerTitle = requireElement<HTMLElement>('debt-ledger-title');
  const debtLedgerList = requireElement<HTMLElement>('debt-ledger-list');
  const timeWavesPanel = requireElement<HTMLElement>('time-waves-panel');
  const timeWavesTitle = requireElement<HTMLElement>('time-waves-title');
  const timeWavesList = requireElement<HTMLElement>('time-waves-list');

  // Match Outcome Banner
  const matchBanner = requireElement<HTMLElement>('match-banner');
  const matchBannerText = requireElement<HTMLElement>('match-banner-text');
  const btnMatchNew = requireElement<HTMLButtonElement>('btn-match-new');

  // Pending Turn / Wave / Cascade Battle Prompt
  const pendingBattlePanel = requireElement<HTMLElement>('pending-battle-panel');
  const pendingBattleTitle = requireElement<HTMLElement>('pending-battle-title');
  const pendingBattleDetail = requireElement<HTMLElement>('pending-battle-detail');
  const btnBattleAutoresolve = requireElement<HTMLButtonElement>(
    'btn-battle-autoresolve',
  );
  const btnBattleFight = requireElement<HTMLButtonElement>('btn-battle-fight');

  // Ripple banner
  const rippleBanner = requireElement<HTMLElement>('ripple-banner');
  const rippleText = requireElement<HTMLElement>('ripple-text');
  const rippleDetails = requireElement<HTMLElement>('ripple-details');
  const btnToggleRippleDetails = requireElement<HTMLButtonElement>(
    'btn-toggle-ripple-details',
  );
  const btnDismissRipple = requireElement<HTMLButtonElement>('btn-dismiss-ripple');

  // Strategic Map & Inspector
  const strategicCanvas = requireElement<HTMLCanvasElement>('strategic-canvas');
  const nodeQuickStrip = requireElement<HTMLElement>('node-quick-strip');
  const inspectorContent = requireElement<HTMLElement>('inspector-content');

  // Timeline Scrubber
  const timelineSummary = requireElement<HTMLElement>('timeline-summary');
  const timelineSlider = requireElement<HTMLInputElement>('timeline-slider');
  const timelineTurns = requireElement<HTMLElement>('timeline-turns');

  // Tactical View
  const tacticalCanvas = requireElement<HTMLCanvasElement>('tactical-canvas');
  const tacticalTitle = requireElement<HTMLElement>('tactical-title');
  const tacticalTime = requireElement<HTMLElement>('tactical-time');
  const tacticalSelected = requireElement<HTMLElement>('tactical-selected');
  const tacticalCounts = requireElement<HTMLElement>('tactical-counts');
  const btnTacticalSelectAll = requireElement<HTMLButtonElement>(
    'btn-tactical-select-all',
  );
  const btnTacticalAttackMove = requireElement<HTMLButtonElement>(
    'btn-tactical-attack-move',
  );
  const btnTacticalAbort = requireElement<HTMLButtonElement>('btn-tactical-abort');
  const tacticalOutcomeBanner = requireElement<HTMLElement>(
    'tactical-outcome-banner',
  );
  const tacticalOutcomeWinner = requireElement<HTMLElement>(
    'tactical-outcome-winner',
  );
  const tacticalOutcomeSurvivors = requireElement<HTMLElement>(
    'tactical-outcome-survivors',
  );
  const tacticalOutcomeRipple = requireElement<HTMLElement>(
    'tactical-outcome-ripple',
  );
  const btnReturnStrategic = requireElement<HTMLButtonElement>(
    'btn-return-strategic',
  );

  // UI state
  let mode: AppMode = 'strategic';
  let viewedTurn = engine.getCurrentTurn();
  let lastSeenPresentTurn = engine.getCurrentTurn();
  let selectedNodeId: string | null = 'hegemony_home';
  let hoveredNodeId: string | null = null;
  let dispatchSelection = new Set<string>();
  let interventionUnitSelection = new Set<string>();
  const skippedNodeIds = new Set<string>();
  const heldUnitIds = new Set<string>();
  let transferMetalAmount = 20;
  let transferCrystalAmount = 0;
  let selectedForwardTargetTurn: number | null = null;
  let lastActionFeedback: string | null = null;
  let lastRipple: TimelineRippleSummary | null = null;
  let rippleDetailsExpanded = false;

  // Tactical runtime state
  let activeBattle: ActiveTacticalSession | null = null;
  let tacticalInput: TacticalInputController | null = null;
  let rafId: number | null = null;
  let accumulator = 0;
  let lastFrameMs: number | null = null;

  function getViewMode(): StrategicViewMode {
    const currentTurn = engine.getCurrentTurn();
    if (viewedTurn >= currentTurn) {
      return 'present';
    }
    if (engine.isTurnMutable(viewedTurn)) {
      return 'past_mutable';
    }
    return 'past_crystallized';
  }

  function syncPerTurnPromptState(presentTurn: number): void {
    if (presentTurn !== lastSeenPresentTurn) {
      skippedNodeIds.clear();
      heldUnitIds.clear();
      lastSeenPresentTurn = presentTurn;
    }
  }

  function canNodeBuildAnything(
    node: StrategicNodeState,
    presentState: StrategicState,
    config: StrategicConfig,
    profile: FactionProfileConfig | null | undefined,
  ): boolean {
    if (node.productionQueue.length >= config.maxProductionQueuePerNode) {
      return false;
    }
    const buildable: UnitArchetypeId[] =
      profile?.buildableArchetypes ?? ['frigate', 'cruiser', 'dreadnought'];
    for (const archId of buildable) {
      const arch = config.unitArchetypes[archId];
      const metalCost = arch.metalCost ?? arch.alloyCost;
      const crystalCost = arch.crystalCost ?? 0;
      if (
        presentState.metal >= metalCost &&
        presentState.crystal >= crystalCost
      ) {
        return true;
      }
    }
    const defs = getStructureDefs(config);
    for (const sId of STRUCTURE_DISPLAY_ORDER) {
      const def = defs[sId];
      if (!def) continue;
      if (def.requiresTimeGate && !hasActiveTimeGate(node)) continue;
      const builtCount = node.structures.filter((s) => s === def.id).length;
      const queuedCount = node.productionQueue.filter(
        (j) => j.kind === 'structure' && j.structureId === def.id,
      ).length;
      if (builtCount + queuedCount >= def.maxPerNode) continue;
      if (
        presentState.metal >= def.metalCost &&
        presentState.crystal >= def.crystalCost
      ) {
        return true;
      }
    }
    return false;
  }

  function findNextTurnPrompt(presentState: StrategicState): {
    nextIdleSystem: StrategicNodeState | null;
    nextReadyFleetNode: StrategicNodeState | null;
  } {
    const config = engine.getConfig();
    const profile = engine.getFactionProfile();
    let nextIdleSystem: StrategicNodeState | null = null;
    for (const nodeId of presentState.nodeOrder) {
      const node = presentState.nodes[nodeId];
      if (!node || node.owner !== 'player') continue;
      if (
        node.productionQueue.length === 0 &&
        node.paradoxStunTurns === 0 &&
        !skippedNodeIds.has(node.id) &&
        canNodeBuildAnything(node, presentState, config, profile)
      ) {
        nextIdleSystem = node;
        break;
      }
    }

    let nextReadyFleetNode: StrategicNodeState | null = null;
    if (!nextIdleSystem) {
      for (const nodeId of presentState.nodeOrder) {
        const node = presentState.nodes[nodeId];
        if (!node || node.owner !== 'player') continue;
        const hasReady = node.fleet.some(
          (u) =>
            u.owner === 'player' &&
            !u.movedThisTurn &&
            !heldUnitIds.has(u.id),
        );
        if (hasReady) {
          nextReadyFleetNode = node;
          break;
        }
      }
    }

    return { nextIdleSystem, nextReadyFleetNode };
  }

  function getDisplayedPlayerView(): {
    state: StrategicState;
    intel: TurnIntelSnapshot;
  } {
    return engine.getPlayerTurnView(viewedTurn);
  }

  function getDisplayedStrategicState(): StrategicState {
    return getDisplayedPlayerView().state;
  }

  function computeEstimatedWaveEta(targetTurn: number): number {
    const gap = Math.max(1, engine.getCurrentTurn() - targetTurn);
    const netCatchup = Math.max(1, engine.getWaveSpeedTurnsPerRound() - 1);
    return Math.max(1, Math.ceil(gap / netCatchup));
  }

  function getPresentPlayerUnitsByNode(): Array<{
    nodeId: string;
    nodeName: string;
    isAnchored: boolean;
    hasTimeGate: boolean;
    units: UnitInstance[];
  }> {
    const present = engine.getPresentState();
    const groups: Array<{
      nodeId: string;
      nodeName: string;
      isAnchored: boolean;
      hasTimeGate: boolean;
      units: UnitInstance[];
    }> = [];
    for (const nodeId of present.nodeOrder) {
      const node = present.nodes[nodeId];
      if (!node || node.owner !== 'player') continue;
      const units = node.fleet.filter((u) => u.owner === 'player');
      if (units.length > 0) {
        groups.push({
          nodeId: node.id,
          nodeName: node.name,
          isAnchored: node.isAnchored,
          hasTimeGate: hasActiveTimeGate(node),
          units,
        });
      }
    }
    return groups;
  }

  function pruneSelections(): void {
    const present = engine.getPresentState();
    const availableJumpIds = new Set<string>();
    const sameNodeOnlyId =
      getViewMode() === 'past_mutable' ? selectedNodeId : null;

    for (const nodeId of present.nodeOrder) {
      if (sameNodeOnlyId && nodeId !== sameNodeOnlyId) continue;
      const node = present.nodes[nodeId];
      if (!node || node.owner !== 'player') continue;
      for (const unit of node.fleet) {
        if (unit.owner === 'player' && !unit.movedThisTurn && !unit.unmoored) {
          availableJumpIds.add(unit.id);
        }
      }
    }
    for (const id of [...interventionUnitSelection]) {
      if (!availableJumpIds.has(id)) {
        interventionUnitSelection.delete(id);
      }
    }

    const displayed = getDisplayedStrategicState();
    const selectedNode = selectedNodeId
      ? displayed.nodes[selectedNodeId]
      : undefined;
    const nodeUnitIds = new Set(
      selectedNode && selectedNode.owner === 'player'
        ? selectedNode.fleet
            .filter((u) => !u.movedThisTurn)
            .map((u) => u.id)
        : [],
    );
    for (const id of [...dispatchSelection]) {
      if (!nodeUnitIds.has(id)) {
        dispatchSelection.delete(id);
      }
    }
  }

  function formatRippleText(ripple: TimelineRippleSummary): string {
    const pf = engine.getPlayerFaction();
    const flippedNames = ripple.nodeDiffs
      .filter((d) => d.ownershipFlipped)
      .map(
        (d) =>
          `${d.nodeName} (${formatOwner(d.ownerBefore, pf)} T${d.tierBefore} → ${formatOwner(d.ownerAfter, pf)} T${d.tierAfter})`,
      );
    const flipSummary =
      flippedNames.length > 0
        ? `Flipped: ${flippedNames.join(', ')}`
        : 'No node ownership flipped';
    const paradoxTag =
      ripple.paradoxEvents.length > 0
        ? ` | ${ripple.paradoxEvents.length} Paradox(es)`
        : '';
    return `Time Wave Impact (T${ripple.targetTurn} → T${ripple.presentTurn}): ${flipSummary} | Metal ${formatSigned(ripple.alloyDelta)} | Chronium ${formatSigned(ripple.chronoDelta)}${paradoxTag}`;
  }

  function setLatestRipple(ripple: TimelineRippleSummary | null): void {
    lastRipple = ripple;
    if (!ripple) {
      rippleDetailsExpanded = false;
      return;
    }
    const hasNotableCascade =
      ripple.paradoxEvents.length > 0 ||
      ripple.turnTraces.some(
        (tr) =>
          tr.disruptedCommands.length > 0 ||
          tr.battleChanges.some(
            (b) => b.kind === 'altered_battle' || b.kind === 'new_battle',
          ),
      );
    rippleDetailsExpanded = hasNotableCascade;
  }

  function renderRippleDetails(ripple: TimelineRippleSummary): void {
    clearElement(rippleDetails);
    const lines: string[] = [];

    for (const p of ripple.paradoxEvents) {
      lines.push(
        `[GRANDFATHER PARADOX] ${p.reason} (${p.survivedInPresent ? 'Active in Present' : 'Lost in timeline'})`,
      );
    }

    for (const trace of ripple.turnTraces) {
      for (const bc of trace.battleChanges) {
        const prev = bc.previousWinner ? formatOwner(bc.previousWinner) : 'none';
        const next = bc.newWinner ? formatOwner(bc.newWinner) : 'none';
        const modeTag = bc.foughtTactically ? ' [Tactical]' : '';
        lines.push(
          `Turn ${trace.turn} [${bc.kind.toUpperCase()}] ${bc.nodeName}: ${prev} → ${next}${modeTag}`,
        );
      }
      for (const dc of trace.disruptedCommands) {
        lines.push(
          `Turn ${trace.turn} [${dc.status.toUpperCase()} ${dc.commandType}]: ${dc.reason}`,
        );
      }
    }

    const econ = ripple.economyBreakdown;
    lines.push(
      `Economy Δ — Metal: ${formatSigned(econ.netAlloyDelta)}M | Chronium: ${formatSigned(econ.netChronoDelta)}`,
    );

    for (const text of lines) {
      const div = document.createElement('div');
      div.textContent = text;
      rippleDetails.appendChild(div);
    }
  }

  function renderStrategicMapOnly(): void {
    const { state: displayed, intel } = getDisplayedPlayerView();
    const viewMode = getViewMode();
    const eligibleTargets: EligibleInterventionTarget[] =
      viewMode === 'past_mutable'
        ? engine.getEligibleInterventionTargets(viewedTurn, {
            includeFriendlyNodes: true,
            zeroHopOnly: true,
          })
        : [];
    const scarCountsByNode = new Map<string, number>();
    for (const t of eligibleTargets) {
      if (t.scarCount && t.scarCount > 0) {
        scarCountsByNode.set(t.nodeId, t.scarCount);
      }
    }
    const flippedNodeIds = new Set<string>(
      viewMode === 'present' && lastRipple ? lastRipple.flippedNodeIds : [],
    );

    const waveImpactsByNode = new Map<string, WaveNodeImpactPreview>();
    if (viewMode === 'present') {
      for (const impact of engine.getWaveImpactPreview()) {
        waveImpactsByNode.set(impact.nodeId, impact);
      }
    }

    renderStrategicCanvas(strategicCanvas, displayed, {
      viewMode,
      presentTurn: engine.getCurrentTurn(),
      selectedNodeId,
      hoveredNodeId,
      eligibleTargets,
      flippedNodeIds,
      scarCountsByNode,
      isWaveProjection:
        viewMode === 'past_mutable' &&
        engine.isTurnUnderWaveProjection(viewedTurn),
      contestedCollapse: engine.isInContestedCollapse(),
      waveImpactsByNode,
      intelByNode: intel,
    });
  }

  function renderTimeWavesPanel(present: StrategicState): void {
    const waves = engine.getActiveTimeWaves();
    const collapse = engine.isInContestedCollapse();
    if (waves.length === 0 && !collapse) {
      timeWavesPanel.hidden = true;
      timeWavesPanel.dataset.collapse = 'false';
      return;
    }

    timeWavesPanel.hidden = false;
    timeWavesPanel.dataset.collapse = String(collapse);
    timeWavesTitle.textContent = collapse
      ? `TEMPORAL LAST STAND — Active Time Waves (${waves.length})`
      : `Active Time Waves (${waves.length} in Flight · Advances +${engine.getWaveSpeedTurnsPerRound()}T per End Turn)`;
    clearElement(timeWavesList);

    if (collapse) {
      const alert = document.createElement('div');
      alert.className = 'collapse-alert';
      alert.textContent =
        'Homeworld occupied in Present! Temporal Core is offline (no new time edits/jumps). Hold out until active Time Wave(s) impact Present to restore your capital!';
      timeWavesList.appendChild(alert);
    }

    for (const wave of waves) {
      const row = document.createElement('div');
      row.className = 'wave-row';

      const desc = document.createElement('span');
      desc.textContent = `[${wave.id}] Crest @ Turn ${wave.currentCrestTurn} → Present T${present.turn} (ETA ${wave.etaTurns}T) — ${wave.summary}`;
      row.appendChild(desc);

      if (wave.currentCrestTurn < present.turn) {
        const scrubBtn = document.createElement('button');
        scrubBtn.type = 'button';
        scrubBtn.className = 'btn-small';
        scrubBtn.textContent = `View Crest (T${wave.currentCrestTurn})`;
        scrubBtn.addEventListener('click', () => {
          setViewedTurn(wave.currentCrestTurn);
        });
        row.appendChild(scrubBtn);
      }

      timeWavesList.appendChild(row);
    }

    const impacts = engine.getWaveImpactPreview();
    if (impacts.length > 0) {
      const pf = present.playerFaction;
      const summaryLine = document.createElement('div');
      summaryLine.className = 'muted';
      const chunks = impacts.map((imp) => {
        if (imp.ownershipWillFlip) {
          return `${imp.nodeName}: ${formatOwner(imp.ownerNow, pf)} → ${formatOwner(imp.projectedOwner, pf)}`;
        }
        const delta = imp.projectedFleetCount - imp.fleetCountNow;
        return `${imp.nodeName}: ${formatSigned(delta)} ship(s)`;
      });
      summaryLine.textContent = `Projected Present Wave Impact: ${chunks.join(' | ')}`;
      timeWavesList.appendChild(summaryLine);
    }
  }

  function renderDebtLedger(present: StrategicState): void {
    const profile = engine.getFactionProfile();
    if (!profile?.canBorrowFromFuture || getViewMode() !== 'present') {
      debtLedgerPanel.hidden = true;
      return;
    }

    const activeDebts = present.temporalDebts.filter(
      (d) => d.status === 'active',
    );
    const maxDebts = engine.getConfig().maxActiveTemporalDebts ?? 3;
    debtLedgerPanel.hidden = false;
    debtLedgerTitle.textContent = `Vanguard Temporal Debt Ledger (${activeDebts.length}/${maxDebts} Active)`;
    clearElement(debtLedgerList);

    if (activeDebts.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'muted';
      empty.textContent =
        'No active temporal debts. Borrow elite units from the future inside any Vanguard node inspector.';
      debtLedgerList.appendChild(empty);
      return;
    }

    const commandsBlocked =
      present.matchStatus !== 'ongoing' ||
      engine.getPendingTurnBattle() !== null ||
      engine.getPendingCascadeBattle() !== null;

    for (const debt of activeDebts) {
      const row = document.createElement('div');
      row.className = 'debt-row';

      const turnsLeft = debt.dueTurn - present.turn;
      const originName =
        present.nodes[debt.originNodeId]?.name ?? debt.originNodeId;
      const info = document.createElement('span');
      if (turnsLeft <= 0) {
        info.className = 'debt-urgent';
      }
      const dueLabel =
        turnsLeft <= 0
          ? `DUE THIS TURN (T${debt.dueTurn})`
          : `${turnsLeft}T left (Due T${debt.dueTurn})`;
      info.textContent = `${formatArchetypeShort(debt.archetype)} (${debt.borrowedUnitId}) @ ${originName} — ${dueLabel}`;
      row.appendChild(info);

      let matchingUnit: { unitId: string; nodeName: string } | null = null;
      for (const nodeId of present.nodeOrder) {
        const n = present.nodes[nodeId];
        if (!n || n.owner !== 'player') continue;
        const candidate = n.fleet.find(
          (u) =>
            u.owner === 'player' &&
            u.archetype === debt.archetype &&
            !u.isBorrowed &&
            !u.movedThisTurn &&
            !u.unmoored,
        );
        if (candidate) {
          matchingUnit = { unitId: candidate.id, nodeName: n.name };
          break;
        }
      }

      const repayBtn = document.createElement('button');
      repayBtn.type = 'button';
      repayBtn.className = 'btn-small';
      repayBtn.disabled = commandsBlocked || matchingUnit === null;
      repayBtn.textContent = matchingUnit
        ? `Repay with ${matchingUnit.unitId} (${matchingUnit.nodeName})`
        : `Need built ${formatArchetypeShort(debt.archetype)} to repay`;
      repayBtn.addEventListener('click', () => {
        if (!matchingUnit) return;
        const res = engine.repayTemporalDebt(debt.id, matchingUnit.unitId);
        lastActionFeedback = res.ok
          ? `Settled Temporal Debt (${formatArchetypeShort(debt.archetype)}) using ${matchingUnit.unitId}.`
          : res.message;
        renderStrategicUi();
      });
      row.appendChild(repayBtn);
      debtLedgerList.appendChild(row);
    }
  }

  function renderTopHud(): void {
    const present = engine.getPresentState();
    syncPerTurnPromptState(present.turn);
    const config = engine.getConfig();
    const displayed = getDisplayedStrategicState();
    const income = sumIncome(present, config);
    const viewMode = getViewMode();
    const pendingTurnBattle = engine.getPendingTurnBattle();
    const pendingCascadeBattle = engine.getPendingCascadeBattle();
    const anyPendingBattle = pendingCascadeBattle ?? pendingTurnBattle;
    const matchOngoing = present.matchStatus === 'ongoing';
    const collapse = engine.isInContestedCollapse();
    const pf = present.playerFaction;
    const reach = engine.getPlayerTemporalReach();
    const maxCap = engine.getMaxCrystallizationHorizon();
    selectFaction.value = pf;

    if (viewMode === 'present') {
      hudEra.textContent = collapse
        ? `PRESENT — TURN ${present.turn} [CONTESTED COLLAPSE]`
        : `PRESENT — TURN ${present.turn}`;
      hudEra.dataset.mode = 'present';
      btnReturnPresent.hidden = true;
      const canAdvance = matchOngoing && anyPendingBattle === null;
      btnEndTurn.disabled = !canAdvance;
      btnForceEndTurn.disabled = !canAdvance;

      if (canAdvance) {
        const { nextIdleSystem, nextReadyFleetNode } = findNextTurnPrompt(present);
        if (nextIdleSystem) {
          btnEndTurn.textContent = `NEXT IDLE SYSTEM (${nextIdleSystem.name})`;
        } else if (nextReadyFleetNode) {
          btnEndTurn.textContent = `NEXT READY FLEET (${nextReadyFleetNode.name})`;
        } else {
          btnEndTurn.textContent = `END TURN (T${present.turn})`;
        }
      } else {
        btnEndTurn.textContent = `END TURN (T${present.turn})`;
      }
    } else if (viewMode === 'past_mutable') {
      const turnsBack = present.turn - viewedTurn;
      const projTag = engine.isTurnUnderWaveProjection(viewedTurn)
        ? ' · WAVE PROJECTION'
        : '';
      hudEra.textContent = `EDITABLE PAST: TURN ${viewedTurn} (-${turnsBack}T${projTag})`;
      hudEra.dataset.mode = 'past_mutable';
      btnReturnPresent.hidden = false;
      btnEndTurn.disabled = true;
      btnEndTurn.textContent = `END TURN (T${present.turn})`;
      btnForceEndTurn.disabled = true;
    } else {
      hudEra.textContent = `CRYSTALLIZED: TURN ${viewedTurn} (LOCKED)`;
      hudEra.dataset.mode = 'past_crystallized';
      btnReturnPresent.hidden = false;
      btnEndTurn.disabled = true;
      btnEndTurn.textContent = `END TURN (T${present.turn})`;
      btnForceEndTurn.disabled = true;
    }

    if (viewMode === 'past_mutable') {
      hudMetal.textContent = `T${viewedTurn} Metal: ${displayed.metal} (Present: ${present.metal} +${income.metal})`;
      hudCrystal.textContent = `T${viewedTurn} Crystal: ${displayed.crystal} (Present: ${present.crystal} +${income.crystal})`;
    } else {
      hudMetal.textContent = `Metal: ${present.metal} (+${income.metal})`;
      hudCrystal.textContent = `Crystal: ${present.crystal} (+${income.crystal})`;
    }

    const coreSuffix = collapse ? ' · [CORE OFFLINE]' : '';
    if (present.chronoIncomePenaltyTurns > 0) {
      const effectiveChrono = Math.floor(income.chronium * 0.5);
      hudChronium.textContent = `Chronium: ${present.chronium} (+${effectiveChrono} Present · -50% PARADOX ${present.chronoIncomePenaltyTurns}T · Reach ${reach}T/${maxCap}T)${coreSuffix}`;
    } else {
      hudChronium.textContent = `Chronium: ${present.chronium} (+${income.chronium} Present · Reach ${reach}T/${maxCap}T)${coreSuffix}`;
    }

    renderDebtLedger(present);
    renderTimeWavesPanel(present);

    if (!matchOngoing) {
      const homeName =
        engine.getFactionProfile()?.homeworldName ?? 'Homeworld';
      matchBanner.hidden = false;
      matchBanner.dataset.status = present.matchStatus;
      matchBannerText.textContent =
        present.matchStatus === 'player_victory'
          ? `VICTORY ON TURN ${present.turn - 1} — Directorate Core captured!`
          : `DEFEAT ON TURN ${present.turn - 1} — ${homeName} has fallen.`;
    } else {
      matchBanner.hidden = true;
      matchBanner.dataset.status = '';
    }

    if (pendingCascadeBattle) {
      pendingBattlePanel.hidden = false;
      pendingBattlePanel.dataset.cascade = 'true';
      const atkCount =
        pendingCascadeBattle.attackerUnits.length +
        pendingCascadeBattle.injectedUnits.length;
      const forecast = formatOwner(
        pendingCascadeBattle.autoResolvePreview.winner,
        pf,
      );
      if (pendingCascadeBattle.isIntercept) {
        pendingBattleTitle.textContent = `RIPPLE CONFLICT — Turn ${pendingCascadeBattle.turn} Deep Space Intercept: ${pendingCascadeBattle.nodeName}`;
        pendingBattleDetail.textContent = `Head-on Fleet Clash (No Turrets): ${atkCount} ${formatOwner(pendingCascadeBattle.attackerOwner, pf)} ship(s) vs. ${pendingCascadeBattle.defenderUnits.length} ${formatOwner(pendingCascadeBattle.defenderOwner, pf)} ship(s) | Auto-Resolve Forecast: ${forecast}`;
      } else {
        const role =
          pendingCascadeBattle.attackerOwner === 'player'
            ? 'Player Assault'
            : 'Player Defense';
        const prevTxt = pendingCascadeBattle.previousWinner
          ? `Previous: ${formatOwner(pendingCascadeBattle.previousWinner, pf)}`
          : 'New Engagement';
        pendingBattleTitle.textContent = `RIPPLE CONFLICT — Turn ${pendingCascadeBattle.turn} Battle at ${pendingCascadeBattle.nodeName} (${role})`;
        pendingBattleDetail.textContent = `${prevTxt} | Attackers: ${atkCount} ship(s) vs. Tier ${pendingCascadeBattle.defenderTier} Turrets + ${pendingCascadeBattle.defenderUnits.length} garrison | New Forecast: ${forecast}`;
      }
      btnBattleAutoresolve.textContent = 'Accept Auto-Resolve';
    } else if (pendingTurnBattle) {
      const isWave = Boolean(pendingTurnBattle.isWaveBattle);
      pendingBattlePanel.hidden = false;
      pendingBattlePanel.dataset.cascade = String(isWave);
      const atkCount =
        pendingTurnBattle.attackerUnits.length +
        pendingTurnBattle.injectedUnits.length;
      const forecast = formatOwner(pendingTurnBattle.autoResolvePreview.winner, pf);
      const prefix = isWave ? 'TIME WAVE CONFLICT — ' : '';
      if (pendingTurnBattle.isIntercept) {
        pendingBattleTitle.textContent = `${prefix}Turn ${pendingTurnBattle.turn} Deep Space Intercept: ${pendingTurnBattle.nodeName}`;
        pendingBattleDetail.textContent = `Head-on Fleet Clash (No Turrets): ${atkCount} ${formatOwner(pendingTurnBattle.attackerOwner, pf)} ship(s) vs. ${pendingTurnBattle.defenderUnits.length} ${formatOwner(pendingTurnBattle.defenderOwner, pf)} ship(s) | Auto-Resolve Forecast: ${forecast}`;
      } else {
        const role =
          pendingTurnBattle.attackerOwner === 'player'
            ? 'Player Assault'
            : 'Player Defense';
        const prevTxt =
          isWave && pendingTurnBattle.previousWinner
            ? `Previous: ${formatOwner(pendingTurnBattle.previousWinner, pf)} | `
            : '';
        pendingBattleTitle.textContent = `${prefix}Turn ${pendingTurnBattle.turn} Battle at ${pendingTurnBattle.nodeName} (${role})`;
        pendingBattleDetail.textContent = `${prevTxt}Attackers: ${atkCount} ship(s) vs. Tier ${pendingTurnBattle.defenderTier} Turrets + ${pendingTurnBattle.defenderUnits.length} garrison ship(s) | Auto-Resolve Forecast: ${forecast}`;
      }
      btnBattleAutoresolve.textContent = isWave
        ? 'Auto-Resolve Wave Battle'
        : 'Auto-Resolve';
    } else {
      pendingBattlePanel.hidden = true;
      pendingBattlePanel.dataset.cascade = 'false';
    }

    if (lastRipple && viewMode === 'present') {
      rippleBanner.hidden = false;
      rippleText.textContent = formatRippleText(lastRipple);
      btnToggleRippleDetails.textContent = rippleDetailsExpanded
        ? 'Hide Details'
        : 'Details';
      rippleDetails.hidden = !rippleDetailsExpanded;
      if (rippleDetailsExpanded) {
        renderRippleDetails(lastRipple);
      }
    } else {
      rippleBanner.hidden = true;
    }
  }

  function renderNodeQuickStrip(): void {
    const { state: displayed, intel } = getDisplayedPlayerView();
    const viewMode = getViewMode();
    const eligibleMap = new Map<string, EligibleInterventionTarget>();
    if (viewMode === 'past_mutable') {
      for (const t of engine.getEligibleInterventionTargets(viewedTurn, {
        includeFriendlyNodes: true,
        zeroHopOnly: true,
      })) {
        eligibleMap.set(t.nodeId, t);
      }
    }
    const flippedSet = new Set<string>(
      viewMode === 'present' && lastRipple ? lastRipple.flippedNodeIds : [],
    );

    clearElement(nodeQuickStrip);
    for (const nodeId of displayed.nodeOrder) {
      const node = displayed.nodes[nodeId];
      if (!node) continue;

      const nodeIntel = intel[nodeId];
      const isFogged =
        nodeIntel?.visibility === 'fogged' || Boolean(node.maskedFleet);

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'node-chip';
      btn.dataset.nodeId = node.id;
      btn.dataset.owner = node.owner;
      btn.dataset.active = String(selectedNodeId === node.id);
      if (isFogged) {
        btn.dataset.fogged = 'true';
      }

      const tags: string[] = isFogged
        ? [`T${node.defenseTier}`, `? (T${nodeIntel?.lastSeenTurn ?? 0})`]
        : [`T${node.defenseTier}`, `${node.fleet.length}u`];
      if (!isFogged) {
        if (node.productionQueue.length > 0) {
          tags.push(`Q${node.productionQueue.length}`);
        }
        if (hasActiveTimeGate(node)) tags.push('GATE');
        if (node.isAnchored) tags.push('ANCHOR');
        if (node.structures.includes('chronoscope') || node.hasChronoscope) {
          tags.push('SCOPE');
        }
      }
      if (flippedSet.has(node.id)) {
        btn.dataset.flipped = 'true';
        tags.push('FLIPPED');
      } else if (eligibleMap.has(node.id)) {
        btn.dataset.eligible = 'true';
        const elig = eligibleMap.get(node.id)!;
        const scarSuffix =
          elig.scarCount && elig.scarCount > 0 ? ` ${elig.scarCount + 1}x` : '';
        const roleLabel = elig.hasSameNodePresentUnits
          ? elig.isFriendlyReinforce
            ? 'CHRONOPORT'
            : '0-HOP STRIKE'
          : 'EDIT';
        tags.push(`${roleLabel}${scarSuffix}`);
      }

      const hq = node.isHomeworld ? ' [HQ]' : '';
      btn.textContent = `${node.name}${hq} (${tags.join(' · ')})`;
      btn.addEventListener('click', () => {
        selectedNodeId = node.id;
        dispatchSelection.clear();
        lastActionFeedback = null;
        renderStrategicUi();
      });
      nodeQuickStrip.appendChild(btn);
    }
  }

  function renderTimelineScrubber(): void {
    const currentTurn = engine.getCurrentTurn();
    const reach = engine.getPlayerTemporalReach();
    const maxCap = engine.getMaxCrystallizationHorizon();
    const records = engine.getAllTurnRecords();
    const waves = engine.getActiveTimeWaves();
    const waveCrestTurns = new Set<number>(
      waves.map((w) => w.currentCrestTurn),
    );
    const rippledTurns = new Set<number>(
      lastRipple ? lastRipple.turnTraces.map((tr) => tr.turn) : [],
    );

    const crystallizedTurns = records
      .filter((r) => r.crystallized || currentTurn - r.turn > reach)
      .filter((r) => r.turn < currentTurn)
      .map((r) => r.turn);
    const mutableTurns = records
      .filter((r) => engine.isTurnMutable(r.turn))
      .map((r) => r.turn);

    const mutableLabel =
      mutableTurns.length > 0
        ? `T${mutableTurns[0]}–T${mutableTurns[mutableTurns.length - 1]}`
        : 'none yet';
    const crystLabel =
      crystallizedTurns.length > 0
        ? `T${crystallizedTurns[0]}–T${crystallizedTurns[crystallizedTurns.length - 1]}`
        : 'none';
    const waveLabel =
      waves.length > 0 ? ` | Waves: ${waves.length} active` : '';
    timelineSummary.textContent = `Reach (${reach}T / ${maxCap}T Cap): Editable [${mutableLabel}] | Locked [${crystLabel}]${waveLabel} | Present [T${currentTurn}]`;

    timelineSlider.min = '1';
    timelineSlider.max = String(currentTurn);
    timelineSlider.value = String(viewedTurn);
    timelineSlider.disabled = currentTurn <= 1;

    clearElement(timelineTurns);
    for (const rec of records) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'turn-pill';
      btn.dataset.turn = String(rec.turn);
      btn.dataset.active = String(rec.turn === viewedTurn);
      if (rippledTurns.has(rec.turn)) {
        btn.dataset.rippled = 'true';
      }
      const isCrest = waveCrestTurns.has(rec.turn);
      if (isCrest) {
        btn.dataset.waveCrest = 'true';
      } else if (engine.isTurnUnderWaveProjection(rec.turn)) {
        btn.dataset.postWave = 'true';
      }

      const isMutable = engine.isTurnMutable(rec.turn);
      const zone =
        rec.turn === currentTurn
          ? 'present'
          : isMutable
            ? 'mutable'
            : 'crystallized';
      btn.dataset.zone = zone;

      let marker = '';
      if (rec.interventions.length > 0) {
        marker = ' *';
      } else if (rec.battles.length > 0) {
        marker = ' !';
      }
      if (rippledTurns.has(rec.turn)) {
        marker += '~';
      }

      const crestPrefix = isCrest ? '>> ' : '';
      btn.textContent =
        rec.turn === currentTurn
          ? `T${rec.turn} NOW`
          : `${crestPrefix}T${rec.turn}${marker}`;
      btn.title =
        zone === 'present'
          ? `Turn ${rec.turn} (Present)`
          : zone === 'crystallized'
            ? `Turn ${rec.turn} (Locked — outside ${reach}-turn reach or crystallized)`
            : `Turn ${rec.turn} (${currentTurn - rec.turn} turns back — editable${isCrest ? ', Time Wave Crest' : ''})`;

      btn.addEventListener('click', () => {
        setViewedTurn(rec.turn);
      });
      timelineTurns.appendChild(btn);
    }
  }

  function renderFoggedNodeSummary(
    node: StrategicNodeState,
    nodeIntel: NodeIntelRecord | undefined,
    pf: MajorFactionId,
  ): void {
    const lastOwner = nodeIntel?.lastKnownOwner ?? node.owner;
    const lastTier = nodeIntel?.lastKnownDefenseTier ?? node.defenseTier;
    const lastSeen = nodeIntel?.lastSeenTurn ?? 0;
    const lastStructures = nodeIntel?.lastKnownStructures ?? node.structures;
    const config = engine.getConfig();

    const box = document.createElement('div');
    box.className = 'callout callout-locked';

    const title = document.createElement('strong');
    title.textContent = 'Fog of War — Out of Sensor Range';
    box.appendChild(title);

    const lines = [
      `Last Known Owner: ${formatOwner(lastOwner, pf)}`,
      `Last Known Defense: Tier ${lastTier} (${lastTier} Turret${lastTier === 1 ? '' : 's'})`,
      `Last Seen Turn: T${lastSeen}`,
      `Fleet Intel: Masked by Fog of War`,
    ];
    if (lastStructures.length > 0) {
      lines.push(
        `Last Known Structures: ${formatStructureList(lastStructures, config)}`,
      );
    }

    for (const text of lines) {
      const p = document.createElement('div');
      p.textContent = text;
      box.appendChild(p);
    }
    inspectorContent.appendChild(box);
  }

  function renderProductionControls(options: {
    node: StrategicNodeState;
    displayedState: StrategicState;
    presentState: StrategicState;
    isPastMutable: boolean;
    blocked: boolean;
  }): void {
    const { node, displayedState, presentState, isPastMutable, blocked } = options;
    const config = engine.getConfig();
    const profile = engine.getFactionProfile();
    const defs = getStructureDefs(config);
    const queueFull =
      node.productionQueue.length >= config.maxProductionQueuePerNode;

    // 1. FIFO Production Queue
    const queueHeader = document.createElement('h3');
    queueHeader.textContent = isPastMutable
      ? `Turn ${viewedTurn} Production Queue (${node.productionQueue.length}/${config.maxProductionQueuePerNode})`
      : `Production Queue (${node.productionQueue.length}/${config.maxProductionQueuePerNode})`;
    inspectorContent.appendChild(queueHeader);

    if (node.productionQueue.length > 0) {
      const qList = document.createElement('div');
      qList.className = 'unit-list';
      node.productionQueue.forEach((job, idx) => {
        const row = document.createElement('div');
        row.className = 'unit-row';
        row.style.justifyContent = 'space-between';
        const label = document.createElement('span');
        const status =
          idx === 0
            ? `${job.turnsRemaining}T left`
            : `queued (${job.turnsRemaining}T)`;
        label.textContent = `${formatProductionJobLabel(job, config)} — ${status}`;
        row.appendChild(label);

        const metalRefund = job.metalCostPaid ?? job.costPaid;
        const crystalRefund = job.crystalCostPaid ?? 0;
        const refundParts = [`+${metalRefund}M`];
        if (crystalRefund > 0) {
          refundParts.push(`+${crystalRefund}C`);
        }

        if (isPastMutable) {
          const cancelCostRes = engine.calculateHistoricalCommandCost(
            viewedTurn,
            {
              type: 'cancel_production',
              nodeId: node.id,
              jobId: job.id,
            },
          );
          const cancelChronium = cancelCostRes.ok
            ? cancelCostRes.chronoCost
            : 0;
          const cancelBtn = document.createElement('button');
          cancelBtn.type = 'button';
          cancelBtn.className = 'btn-small';
          cancelBtn.disabled =
            blocked ||
            !cancelCostRes.ok ||
            presentState.chronium < cancelChronium;
          cancelBtn.textContent = `Cancel (100% Refund: ${refundParts.join(' / ')} @ T${viewedTurn} · -${cancelChronium} Chronium)`;
          cancelBtn.addEventListener('click', () => {
            const res = engine.issueHistoricalCommand(viewedTurn, {
              type: 'cancel_production',
              nodeId: node.id,
              jobId: job.id,
            });
            lastActionFeedback = res.ok
              ? `Cancelled ${formatProductionJobLabel(job, config)} on Turn ${viewedTurn} (${refundParts.join(' / ')} T${viewedTurn}, -${res.chronoCost} Chronium).`
              : res.message;
            renderStrategicUi();
          });
          row.appendChild(cancelBtn);
        } else {
          const cancelBtn = document.createElement('button');
          cancelBtn.type = 'button';
          cancelBtn.className = 'btn-small';
          cancelBtn.disabled = blocked;
          cancelBtn.textContent = `Cancel (100% Refund: ${refundParts.join(' / ')})`;
          cancelBtn.addEventListener('click', () => {
            const res = engine.cancelProduction(node.id, job.id);
            lastActionFeedback = res.ok
              ? `Cancelled ${formatProductionJobLabel(job, config)} (${refundParts.join(' / ')} refunded).`
              : res.message;
            renderStrategicUi();
          });
          row.appendChild(cancelBtn);
        }
        qList.appendChild(row);
      });
      inspectorContent.appendChild(qList);
    }

    // 2. Build Ships
    const shipHeader = document.createElement('h3');
    shipHeader.textContent = isPastMutable
      ? `Build Ships @ T${viewedTurn} (Spends T${viewedTurn} Metal/Crystal + Present Chronium)`
      : 'Build Ships';
    inspectorContent.appendChild(shipHeader);

    const shipRow = document.createElement('div');
    shipRow.className = 'action-row';
    const buildable: UnitArchetypeId[] =
      profile?.buildableArchetypes ?? ['frigate', 'cruiser', 'dreadnought'];
    const turnsBack = presentState.turn - viewedTurn;

    for (const archetypeId of buildable) {
      const arch = config.unitArchetypes[archetypeId];
      const metalCost = arch.metalCost ?? arch.alloyCost;
      const crystalCost = arch.crystalCost ?? 0;
      const btn = document.createElement('button');
      btn.type = 'button';

      if (isPastMutable) {
        btn.dataset.producePast = archetypeId;
        const costRes = engine.calculateHistoricalCommandCost(viewedTurn, {
          type: 'produce_unit',
          nodeId: node.id,
          archetype: archetypeId,
        });
        const chroniumNeed = costRes.ok
          ? costRes.chronoCost
          : Math.max(
              1,
              Math.ceil(
                arch.mass *
                  turnsBack *
                  (config.historicalProduceChronoPerMass ?? 2),
              ),
            );
        btn.disabled =
          blocked ||
          !costRes.ok ||
          presentState.chronium < chroniumNeed;
        btn.textContent = `+ ${formatArchetypeShort(archetypeId)} (${metalCost}M / ${crystalCost}C / ${arch.buildTurns}T + ${chroniumNeed} Chronium)`;
        btn.addEventListener('click', () => {
          const res = engine.issueHistoricalCommand(viewedTurn, {
            type: 'produce_unit',
            nodeId: node.id,
            archetype: archetypeId,
          });
          if (res.ok) {
            const finishTurn = viewedTurn + arch.buildTurns;
            lastActionFeedback = `Queued ${arch.name} at ${node.name} on Turn ${viewedTurn} (finishes T${finishTurn}; -${metalCost}M / -${crystalCost}C @ T${viewedTurn}, -${res.chronoCost} Chronium). Wave ETA ${res.wave.etaTurns}T.`;
          } else {
            lastActionFeedback = res.message;
          }
          renderStrategicUi();
        });
      } else {
        btn.dataset.produce = archetypeId;
        btn.disabled =
          blocked ||
          queueFull ||
          displayedState.metal < metalCost ||
          displayedState.crystal < crystalCost;
        btn.textContent = `+ ${formatArchetypeShort(archetypeId)} (${metalCost}M / ${crystalCost}C / ${arch.buildTurns}T · M${arch.mass})`;
        btn.addEventListener('click', () => {
          const res = engine.produceUnit(node.id, archetypeId);
          if (res.ok) {
            lastActionFeedback = res.unit
              ? `Built ${arch.name} (${res.unit.id}) at ${node.name}.`
              : `Queued ${arch.name} at ${node.name} (${arch.buildTurns}T).`;
          } else {
            lastActionFeedback = res.message;
          }
          renderStrategicUi();
        });
      }
      shipRow.appendChild(btn);
    }
    inspectorContent.appendChild(shipRow);

    // 3. Build Structures
    const structHeader = document.createElement('h3');
    structHeader.textContent = isPastMutable
      ? `Build Structures @ T${viewedTurn}`
      : 'Build Structures';
    inspectorContent.appendChild(structHeader);

    const structRow = document.createElement('div');
    structRow.className = 'action-row';
    for (const sId of STRUCTURE_DISPLAY_ORDER) {
      const def = defs[sId];
      if (!def) continue;
      const builtCount = node.structures.filter((s) => s === def.id).length;
      const queuedCount = node.productionQueue.filter(
        (j) => j.kind === 'structure' && j.structureId === def.id,
      ).length;
      const totalCount = builtCount + queuedCount;
      const atMax = totalCount >= def.maxPerNode;
      const missingGate = Boolean(def.requiresTimeGate && !hasActiveTimeGate(node));
      const statusTag = atMax
        ? ' [Max Built]'
        : missingGate
          ? ' [Requires Time Gate]'
          : '';

      const btn = document.createElement('button');
      btn.type = 'button';

      if (isPastMutable) {
        btn.dataset.producePastStructure = def.id;
        const costRes = engine.calculateHistoricalCommandCost(viewedTurn, {
          type: 'produce_structure',
          nodeId: node.id,
          structureId: def.id,
        });
        const approxMass = Math.max(
          1,
          Math.ceil((def.metalCost + def.crystalCost) / 30),
        );
        const chroniumNeed = costRes.ok
          ? costRes.chronoCost
          : Math.max(
              1,
              Math.ceil(
                approxMass *
                  turnsBack *
                  (config.historicalProduceChronoPerMass ?? 2),
              ),
            );
        btn.disabled =
          blocked ||
          !costRes.ok ||
          presentState.chronium < chroniumNeed;
        btn.textContent = `+ ${def.name} (${def.metalCost}M / ${def.crystalCost}C / ${def.buildTurns}T + ${chroniumNeed} Chronium) [${totalCount}/${def.maxPerNode}]${statusTag}`;
        btn.addEventListener('click', () => {
          const res = engine.issueHistoricalCommand(viewedTurn, {
            type: 'produce_structure',
            nodeId: node.id,
            structureId: def.id,
          });
          if (res.ok) {
            const finishTurn = viewedTurn + def.buildTurns;
            lastActionFeedback = `Queued ${def.name} at ${node.name} on Turn ${viewedTurn} (finishes T${finishTurn}; -${def.metalCost}M / -${def.crystalCost}C @ T${viewedTurn}, -${res.chronoCost} Chronium). Wave ETA ${res.wave.etaTurns}T.`;
          } else {
            lastActionFeedback = res.message;
          }
          renderStrategicUi();
        });
      } else {
        btn.dataset.produceStructure = def.id;
        const insufficientRes =
          displayedState.metal < def.metalCost ||
          displayedState.crystal < def.crystalCost;
        btn.disabled =
          blocked || queueFull || atMax || missingGate || insufficientRes;
        btn.textContent = `+ ${def.name} (${def.metalCost}M / ${def.crystalCost}C / ${def.buildTurns}T) [${totalCount}/${def.maxPerNode}]${statusTag}`;
        btn.addEventListener('click', () => {
          const res = engine.queueStructureProduction(node.id, def.id);
          if (res.ok) {
            lastActionFeedback = `Queued ${def.name} at ${node.name} (${def.buildTurns}T).`;
          } else {
            lastActionFeedback = res.message;
          }
          renderStrategicUi();
        });
      }
      structRow.appendChild(btn);
    }
    inspectorContent.appendChild(structRow);
  }

  function renderBackwardTransferBox(
    present: StrategicState,
    temporalBlocked: boolean,
  ): void {
    transferMetalAmount = Math.max(
      0,
      Math.min(present.metal, Math.floor(transferMetalAmount)),
    );
    transferCrystalAmount = Math.max(
      0,
      Math.min(present.crystal, Math.floor(transferCrystalAmount)),
    );

    const box = document.createElement('section');
    box.className = 'transfer-box';
    box.setAttribute('aria-label', 'Backward Resource Transfer');

    const title = document.createElement('h3');
    title.textContent = `Backward Resource Transfer (Present → Turn ${viewedTurn})`;
    box.appendChild(title);

    // Metal controls
    const metalRow = document.createElement('div');
    metalRow.className = 'transfer-row';
    const metalLabel = document.createElement('span');
    metalLabel.textContent = `Metal (Avail ${present.metal}):`;
    metalRow.appendChild(metalLabel);

    const metalInput = document.createElement('input');
    metalInput.type = 'number';
    metalInput.id = 'input-transfer-metal';
    metalInput.className = 'transfer-input';
    metalInput.min = '0';
    metalInput.max = String(present.metal);
    metalInput.step = '5';
    metalInput.value = String(transferMetalAmount);
    metalInput.disabled = temporalBlocked;
    metalInput.addEventListener('change', () => {
      const val = Number.parseInt(metalInput.value, 10);
      transferMetalAmount = Number.isFinite(val)
        ? Math.max(0, Math.min(present.metal, val))
        : 0;
      renderInspector();
    });
    metalRow.appendChild(metalInput);

    for (const delta of [-10, 10]) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn-small';
      btn.disabled = temporalBlocked;
      btn.textContent = delta > 0 ? `+${delta}` : String(delta);
      btn.addEventListener('click', () => {
        transferMetalAmount = Math.max(
          0,
          Math.min(present.metal, transferMetalAmount + delta),
        );
        renderInspector();
      });
      metalRow.appendChild(btn);
    }
    for (const preset of [0, 20, 40]) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn-small';
      btn.disabled = temporalBlocked || (preset > 0 && present.metal < preset);
      btn.textContent = `${preset}M`;
      btn.addEventListener('click', () => {
        transferMetalAmount = Math.min(present.metal, preset);
        renderInspector();
      });
      metalRow.appendChild(btn);
    }
    box.appendChild(metalRow);

    // Crystal controls
    const crystalRow = document.createElement('div');
    crystalRow.className = 'transfer-row';
    const crystalLabel = document.createElement('span');
    crystalLabel.textContent = `Crystal (Avail ${present.crystal}):`;
    crystalRow.appendChild(crystalLabel);

    const crystalInput = document.createElement('input');
    crystalInput.type = 'number';
    crystalInput.id = 'input-transfer-crystal';
    crystalInput.className = 'transfer-input';
    crystalInput.min = '0';
    crystalInput.max = String(present.crystal);
    crystalInput.step = '5';
    crystalInput.value = String(transferCrystalAmount);
    crystalInput.disabled = temporalBlocked;
    crystalInput.addEventListener('change', () => {
      const val = Number.parseInt(crystalInput.value, 10);
      transferCrystalAmount = Number.isFinite(val)
        ? Math.max(0, Math.min(present.crystal, val))
        : 0;
      renderInspector();
    });
    crystalRow.appendChild(crystalInput);

    for (const delta of [-5, 5]) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn-small';
      btn.disabled = temporalBlocked;
      btn.textContent = delta > 0 ? `+${delta}` : String(delta);
      btn.addEventListener('click', () => {
        transferCrystalAmount = Math.max(
          0,
          Math.min(present.crystal, transferCrystalAmount + delta),
        );
        renderInspector();
      });
      crystalRow.appendChild(btn);
    }
    for (const preset of [0, 10, 20]) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn-small';
      btn.disabled = temporalBlocked || (preset > 0 && present.crystal < preset);
      btn.textContent = `${preset}C`;
      btn.addEventListener('click', () => {
        transferCrystalAmount = Math.min(present.crystal, preset);
        renderInspector();
      });
      crystalRow.appendChild(btn);
    }
    box.appendChild(crystalRow);

    const preview = document.createElement('div');
    preview.className = 'cost-preview';
    let canTransfer = false;

    const costCheck = engine.calculateBackwardTransferCost(
      viewedTurn,
      transferMetalAmount,
      transferCrystalAmount,
    );
    if (!costCheck.ok) {
      preview.textContent = costCheck.message;
    } else {
      const taxPct = Math.round(costCheck.taxRate * 100);
      const affordable =
        present.metal >= costCheck.metalSent &&
        present.crystal >= costCheck.crystalSent &&
        present.chronium >= costCheck.chronoCost;
      const scarTag =
        costCheck.scarMultiplier > 1 ? ` [${costCheck.scarMultiplier}x Scar]` : '';
      preview.textContent = `Present Cost: ${costCheck.metalSent}M / ${costCheck.crystalSent}C · Chronium Cost: ${costCheck.chronoCost}${scarTag} (Avail ${present.chronium}) | ${taxPct}% Transit Tax → +${costCheck.metalReceived}M / +${costCheck.crystalReceived}C arrive on T${viewedTurn}`;
      if (!affordable) {
        preview.classList.add('error-text');
      } else {
        canTransfer = !temporalBlocked;
      }
    }
    box.appendChild(preview);

    const xferBtn = document.createElement('button');
    xferBtn.type = 'button';
    xferBtn.id = 'btn-transfer-resources-backward';
    xferBtn.className = 'btn-primary';
    xferBtn.disabled = !canTransfer;
    xferBtn.textContent = `Transfer to T${viewedTurn}`;
    xferBtn.addEventListener('click', () => {
      const res = engine.transferResourcesBackward({
        targetTurn: viewedTurn,
        metal: transferMetalAmount,
        crystal: transferCrystalAmount,
      });
      if (res.ok) {
        lastActionFeedback = `Transferred resources to Turn ${viewedTurn}: +${res.metalReceived}M / +${res.crystalReceived}C arrived (-${res.chronoCost} Chronium). Wave (${res.wave.id}) ETA ${res.wave.etaTurns}T.`;
      } else {
        lastActionFeedback = res.message;
      }
      renderStrategicUi();
    });
    box.appendChild(xferBtn);

    inspectorContent.appendChild(box);
  }

  function renderPresentInspector(
    node: StrategicNodeState,
    presentState: StrategicState,
    nodeIntel: NodeIntelRecord | undefined,
  ): void {
    const config = engine.getConfig();
    const profile = engine.getFactionProfile();
    const pf = presentState.playerFaction;
    const isFogged =
      nodeIntel?.visibility === 'fogged' || Boolean(node.maskedFleet);

    if (isFogged) {
      renderFoggedNodeSummary(node, nodeIntel, pf);
      return;
    }

    const defs = getStructureDefs(config);
    const staticPower = config.defenseTierPower[node.defenseTier];
    const activeTurrets = node.activeTurrets ?? node.defenseTier;
    const spireBonus = node.structures.reduce(
      (sum, sId) => sum + (defs[sId]?.chroniumIncomeBonus ?? 0),
      0,
    );
    const totalChroniumIncome = node.chronoIncome + spireBonus;
    const collapse = engine.isInContestedCollapse();
    const commandsBlocked =
      presentState.matchStatus !== 'ongoing' ||
      engine.getPendingTurnBattle() !== null ||
      engine.getPendingCascadeBattle() !== null;

    const stats = document.createElement('div');
    stats.className = 'inspector-meta';
    const tags: string[] = [];
    if (node.isHomeworld) tags.push('Homeworld');
    if (hasActiveTimeGate(node)) tags.push('Time Gate');
    if (node.isAnchored) tags.push('Chronal Anchor (-25% Jump)');
    if (node.structures.includes('chronoscope') || node.hasChronoscope) {
      tags.push('Deep-Time Chronoscope');
    }
    if (node.paradoxStunTurns > 0) tags.push(`STUNNED ${node.paradoxStunTurns}T`);
    const tagStr = tags.length > 0 ? ` [${tags.join(' · ')}]` : '';
    const chroniumIncomeStr =
      totalChroniumIncome > 0 ? ` / +${totalChroniumIncome} Chronium` : '';
    stats.textContent = `Owner: ${formatOwner(node.owner, pf)}${tagStr} | Defense Tier ${node.defenseTier} (Turrets: ${activeTurrets}/${node.defenseTier} · Power ${staticPower}) | Income: +${node.metalIncome}M / +${node.crystalIncome}C${chroniumIncomeStr} | Structures: ${formatStructureList(node.structures, config)}`;
    inspectorContent.appendChild(stats);

    if (node.paradoxStunTurns > 0) {
      const stunNote = document.createElement('p');
      stunNote.className = 'callout';
      stunNote.textContent = `PARADOX STUNNED (${node.paradoxStunTurns}T): Production queue progression at ${node.name} is halted for ${node.paradoxStunTurns} turn(s) due to an unpaid Temporal Debt default.`;
      inspectorContent.appendChild(stunNote);
    }

    if (hasActiveTimeGate(node) && node.owner === 'player') {
      const gateNote = document.createElement('p');
      gateNote.className = 'muted';
      gateNote.textContent =
        'Time Gate Active: Unlocks backward/forward jumps, Chronoscope (+4T Reach), and Chronium Spire (+2 Chronium/t).';
      inspectorContent.appendChild(gateNote);
    }

    // Stationed fleet list
    const fleetHeader = document.createElement('h3');
    fleetHeader.textContent = `Stationed Fleet (${node.fleet.length})`;
    inspectorContent.appendChild(fleetHeader);

    const driftPct = Math.round((config.chronalDriftPenaltyPerTurn ?? 0.1) * 100);
    const twinIds = getCoexistingTwinUnitIds(node.fleet);
    if (node.fleet.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'muted';
      empty.textContent = 'No ships stationed at this node.';
      inspectorContent.appendChild(empty);
    } else {
      const list = document.createElement('div');
      list.className = 'unit-list';
      for (const unit of node.fleet) {
        list.appendChild(
          createUnitRowElement({
            unit,
            driftPct,
            isTwin: twinIds.has(unit.id),
            isHeld: heldUnitIds.has(unit.id),
            ...(node.owner === 'player'
              ? {
                  checkbox: {
                    disabled: unit.movedThisTurn || commandsBlocked,
                    checked: dispatchSelection.has(unit.id),
                    onChange: (checked) => {
                      if (checked) {
                        dispatchSelection.add(unit.id);
                      } else {
                        dispatchSelection.delete(unit.id);
                      }
                      renderInspector();
                    },
                  },
                }
              : {}),
          }),
        );
      }
      inspectorContent.appendChild(list);
    }

    if (node.owner === 'player') {
      // Civilization-style per-turn prompt controls (Skip Production / Hold Fleet)
      const unmovedNonHeld = node.fleet.filter(
        (u) => u.owner === 'player' && !u.movedThisTurn && !heldUnitIds.has(u.id),
      );
      const unmovedHeld = node.fleet.filter(
        (u) => u.owner === 'player' && !u.movedThisTurn && heldUnitIds.has(u.id),
      );
      if (
        node.productionQueue.length === 0 ||
        unmovedNonHeld.length > 0 ||
        unmovedHeld.length > 0
      ) {
        const promptRow = document.createElement('div');
        promptRow.className = 'action-row';

        if (node.productionQueue.length === 0) {
          if (!skippedNodeIds.has(node.id)) {
            const skipBtn = document.createElement('button');
            skipBtn.type = 'button';
            skipBtn.id = 'btn-skip-production';
            skipBtn.className = 'btn-small';
            skipBtn.disabled = commandsBlocked;
            skipBtn.textContent = 'Skip Production This Turn';
            skipBtn.addEventListener('click', () => {
              skippedNodeIds.add(node.id);
              lastActionFeedback = `Skipped production prompts at ${node.name} for Turn ${presentState.turn}.`;
              renderStrategicUi();
            });
            promptRow.appendChild(skipBtn);
          } else {
            const resumeBtn = document.createElement('button');
            resumeBtn.type = 'button';
            resumeBtn.className = 'btn-small';
            resumeBtn.disabled = commandsBlocked;
            resumeBtn.textContent = 'Resume Production Prompts';
            resumeBtn.addEventListener('click', () => {
              skippedNodeIds.delete(node.id);
              renderStrategicUi();
            });
            promptRow.appendChild(resumeBtn);
          }
        }

        if (unmovedNonHeld.length > 0) {
          const holdBtn = document.createElement('button');
          holdBtn.type = 'button';
          holdBtn.id = 'btn-hold-fleet';
          holdBtn.className = 'btn-small';
          holdBtn.disabled = commandsBlocked;
          holdBtn.textContent = `Hold / Guard Fleet (${unmovedNonHeld.length})`;
          holdBtn.addEventListener('click', () => {
            for (const u of unmovedNonHeld) {
              heldUnitIds.add(u.id);
            }
            lastActionFeedback = `Holding ${unmovedNonHeld.length} ship(s) at ${node.name} for Turn ${presentState.turn}.`;
            renderStrategicUi();
          });
          promptRow.appendChild(holdBtn);
        }

        if (unmovedHeld.length > 0) {
          const releaseBtn = document.createElement('button');
          releaseBtn.type = 'button';
          releaseBtn.className = 'btn-small';
          releaseBtn.disabled = commandsBlocked;
          releaseBtn.textContent = `Release Held Fleet (${unmovedHeld.length})`;
          releaseBtn.addEventListener('click', () => {
            for (const u of unmovedHeld) {
              heldUnitIds.delete(u.id);
            }
            renderStrategicUi();
          });
          promptRow.appendChild(releaseBtn);
        }

        inspectorContent.appendChild(promptRow);
      }

      if (!profile || profile.canDeployChronalAnchor) {
        const anchorMetal = config.anchorAlloyCost ?? 25;
        const anchorChronium = config.anchorChronoCost ?? 10;
        const anchorHeader = document.createElement('h3');
        anchorHeader.textContent = 'Chronal Anchor (Hegemony Hub)';
        inspectorContent.appendChild(anchorHeader);

        if (node.isAnchored) {
          const activeTag = document.createElement('p');
          activeTag.className = 'feedback-line';
          activeTag.textContent =
            'Chronal Anchor Active — Temporal actions from this node cost 25% less Chronium.';
          inspectorContent.appendChild(activeTag);
        } else {
          const anchorBtn = document.createElement('button');
          anchorBtn.type = 'button';
          anchorBtn.disabled =
            commandsBlocked ||
            presentState.metal < anchorMetal ||
            presentState.chronium < anchorChronium;
          anchorBtn.textContent = `Deploy Chronal Anchor (${anchorMetal}M · ${anchorChronium} Chronium — -25% Chronium Cost)`;
          anchorBtn.addEventListener('click', () => {
            const res = engine.deployChronalAnchor(node.id);
            lastActionFeedback = res.ok
              ? `Deployed Chronal Anchor at ${node.name}.`
              : res.message;
            renderStrategicUi();
          });
          inspectorContent.appendChild(anchorBtn);
        }
      }

      if (profile?.canBorrowFromFuture) {
        const repayTurns = config.debtRepaymentTurns ?? 3;
        const maxDebts = config.maxActiveTemporalDebts ?? 3;
        const activeDebts = presentState.temporalDebts.filter(
          (d) => d.status === 'active',
        ).length;
        const borrowHeader = document.createElement('h3');
        borrowHeader.textContent = `Temporal Debt — Borrow from Future (${repayTurns}T Timer · ${activeDebts}/${maxDebts})`;
        inspectorContent.appendChild(borrowHeader);

        const borrowRow = document.createElement('div');
        borrowRow.className = 'action-row';
        for (const archetypeId of profile.borrowableArchetypes) {
          const arch = config.unitArchetypes[archetypeId];
          const cost = arch.borrowChronoCost ?? Math.max(4, arch.mass * 4);
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.dataset.borrow = archetypeId;
          btn.disabled =
            commandsBlocked ||
            collapse ||
            activeDebts >= maxDebts ||
            presentState.chronium < cost;
          btn.textContent = `Borrow ${formatArchetypeShort(archetypeId)} (${cost} Chronium · Pwr ${arch.power})`;
          btn.addEventListener('click', () => {
            const res = engine.borrowFromFuture(node.id, archetypeId);
            lastActionFeedback = res.ok
              ? `Borrowed ${arch.name} (${res.unit.id}) at ${node.name}. Repay a built ${formatArchetypeShort(archetypeId)} by Turn ${res.debt.dueTurn}!`
              : res.message;
            renderStrategicUi();
          });
          borrowRow.appendChild(btn);
        }
        inspectorContent.appendChild(borrowRow);
      }

      // Unified FIFO Queue + Build Ships + Build Structures
      renderProductionControls({
        node,
        displayedState: presentState,
        presentState,
        isPastMutable: false,
        blocked: commandsBlocked,
      });

      // Conventional fleet dispatch
      const dispatchHeader = document.createElement('h3');
      dispatchHeader.textContent = 'Dispatch Selected Fleet (1 Hop / Turn)';
      inspectorContent.appendChild(dispatchHeader);

      const dispatchRow = document.createElement('div');
      dispatchRow.className = 'action-row';
      for (const neighborId of node.neighbors) {
        const neighbor = presentState.nodes[neighborId];
        if (!neighbor) continue;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.disabled = commandsBlocked || dispatchSelection.size === 0;
        const verb = neighbor.owner === 'player' ? 'Move' : 'Attack';
        btn.textContent = `${verb} → ${neighbor.name} (T${neighbor.defenseTier})`;
        btn.addEventListener('click', () => {
          const res = engine.dispatchFleet(node.id, neighbor.id, [
            ...dispatchSelection,
          ]);
          if (res.ok) {
            dispatchSelection.clear();
            lastActionFeedback = `Dispatched fleet from ${node.name} to ${neighbor.name}.`;
          } else {
            lastActionFeedback = res.message;
          }
          renderStrategicUi();
        });
        dispatchRow.appendChild(btn);
      }
      inspectorContent.appendChild(dispatchRow);

      if (presentState.pendingAttacks.length > 0) {
        const pendingHeader = document.createElement('h3');
        pendingHeader.textContent = 'Pending Attacks (Resolves on End Turn)';
        inspectorContent.appendChild(pendingHeader);
        for (const atk of presentState.pendingAttacks) {
          const toName =
            presentState.nodes[atk.targetNodeId]?.name ?? atk.targetNodeId;
          const p = document.createElement('p');
          p.className = 'muted';
          p.textContent = `${formatOwner(atk.attackerOwner)}: ${atk.units.length} ship(s) → ${toName}`;
          inspectorContent.appendChild(p);
        }
      }
    } else if (node.owner === 'minor') {
      const note = document.createElement('p');
      note.className = 'callout';
      note.textContent =
        'Chronally blind Minor Faction: upgrades +1 Defense Tier every 2 turns (up to Tier 4). Scrub the timeline bar below to edit or strike an earlier turn!';
      inspectorContent.appendChild(note);
    } else if (node.owner === 'rival') {
      const note = document.createElement('p');
      note.className = 'callout';
      note.textContent = node.isHomeworld
        ? 'Directorate Core [Homeworld]: Present-only target (immune to past temporal jumps). Capture it in the Present to win the match!'
        : 'Rival Directorate node: expands and builds fleets each turn. Strike its frontier in the Present or rewrite its past expansion.';
      inspectorContent.appendChild(note);
    }
  }

  function renderPastJumpBox(
    node: StrategicNodeState,
    present: StrategicState,
    temporalBlocked: boolean,
    isFogged: boolean,
  ): void {
    if (node.isHomeworld && node.owner !== 'player') {
      const anchored = document.createElement('p');
      anchored.className = 'callout callout-locked';
      anchored.textContent = `${node.name} is an anchored Enemy Homeworld and is immune to past-turn temporal jumps. Assault it in the Present.`;
      inspectorContent.appendChild(anchored);
      return;
    }

    const config = engine.getConfig();
    const requireGate = config.requireTimeGateForJump !== false;
    const presentNode = present.nodes[node.id];
    const sameNodePresentUnits =
      presentNode && presentNode.owner === 'player'
        ? presentNode.fleet.filter((u) => u.owner === 'player')
        : [];
    const eligibleSameNodeIds = sameNodePresentUnits
      .filter((u) => !u.movedThisTurn && !u.unmoored)
      .map((u) => u.id);
    const presentHasGate =
      !requireGate ||
      Boolean(presentNode && presentNode.structures.includes('time_gate'));

    if (
      !presentNode ||
      presentNode.owner !== 'player' ||
      sameNodePresentUnits.length === 0 ||
      !presentHasGate
    ) {
      const box = document.createElement('section');
      box.className = 'intervention-box';
      box.setAttribute('aria-label', '0-Hop Chronoport Restriction');

      const title = document.createElement('h3');
      title.textContent = `0-Hop Chronoport — ${node.name} (Turn ${viewedTurn})`;
      box.appendChild(title);

      const note = document.createElement('p');
      if (presentNode && presentNode.owner === 'player' && !presentHasGate) {
        note.className = 'callout';
        note.textContent = `Requires an active Time Gate at ${node.name} in the Present to project ships backward.`;
      } else {
        note.className = 'muted';
        note.textContent =
          presentNode?.owner !== 'player'
            ? `0-Hop Chronoport Rule: Ships travel strictly through time at their current spatial node (Δspace = 0). You do not hold ${node.name} in the Present (Turn ${present.turn}). Chronoport units at a node with an active Time Gate you occupy in the Present, recover for 1 turn, and march across hyperlanes.`
            : `No player ships are currently stationed at ${node.name} in the Present (Turn ${present.turn}) to chronoport down this node's timeline.`;
      }
      box.appendChild(note);

      const readyColumns = getPresentPlayerUnitsByNode().filter(
        (g) =>
          (!requireGate || g.hasTimeGate) &&
          g.units.some((u) => !u.movedThisTurn && !u.unmoored),
      );
      if (readyColumns.length > 0) {
        const jumpRow = document.createElement('div');
        jumpRow.className = 'action-row';
        for (const col of readyColumns) {
          const readyCount = col.units.filter(
            (u) => !u.movedThisTurn && !u.unmoored,
          ).length;
          const chip = document.createElement('button');
          chip.type = 'button';
          chip.className = 'btn-small';
          chip.textContent = `Inspect ${col.nodeName} (${readyCount} ready @ Time Gate)`;
          chip.addEventListener('click', () => {
            selectedNodeId = col.nodeId;
            dispatchSelection.clear();
            interventionUnitSelection.clear();
            renderStrategicUi();
          });
          jumpRow.appendChild(chip);
        }
        box.appendChild(jumpRow);
      } else if (presentNode && presentNode.owner === 'player' && !presentHasGate) {
        const hint = document.createElement('p');
        hint.className = 'muted';
        hint.textContent =
          'No Present player node currently has both an active Time Gate and jump-ready ships.';
        box.appendChild(hint);
      }

      inspectorContent.appendChild(box);
      return;
    }

    const record = engine.getTurnRecord(viewedTurn);
    const turnsBack = present.turn - viewedTurn;
    const isFriendly = !isFogged && node.owner === 'player';
    const eta = computeEstimatedWaveEta(viewedTurn);
    const scarCount =
      record?.interventions.filter((i) => i.targetNodeId === node.id).length ??
      0;

    const box = document.createElement('section');
    box.className = 'intervention-box';
    box.setAttribute(
      'aria-label',
      isFriendly ? '0-Hop Chronoport Reinforce' : '0-Hop Chronoport Strike',
    );

    const title = document.createElement('h3');
    title.textContent = isFriendly
      ? `0-Hop Chronoport Reinforce — ${node.name} (Turn ${viewedTurn} · Wave ETA ${eta}T)`
      : `0-Hop Chronoport Strike — ${node.name} (Turn ${viewedTurn} · Wave ETA ${eta}T)`;
    box.appendChild(title);

    const explain = document.createElement('p');
    explain.className = 'muted';
    const pastGarrisonLabel = isFogged
      ? `Tier ${node.defenseTier} + ? garrison`
      : `Tier ${node.defenseTier} + ${node.fleet.length}u`;
    explain.textContent = isFriendly
      ? `Same-Node Chronoport + Jump Recovery: Ships at ${node.name} (Turn ${present.turn}) depart immediately, arrive at ${node.name} on Turn ${viewedTurn} in Jump Recovery (defend here on Turn ${viewedTurn}; ready to march outward on Turn ${viewedTurn + 1}), and propagate forward at +${engine.getWaveSpeedTurnsPerRound()}T/round.`
      : `Same-Node Chronoport Strike + Jump Recovery: Ships currently holding ${node.name} in Turn ${present.turn} drop down ${node.name}'s timeline to assault its Turn ${viewedTurn} garrison (${pastGarrisonLabel}), recover on Turn ${viewedTurn}, and can march outward on Turn ${viewedTurn + 1}.`;
    box.appendChild(explain);

    const fleetHeader = document.createElement('div');
    fleetHeader.className = 'intervention-fleet-header';
    const anchorTag = presentNode.isAnchored ? ' [ANCHORED -25%]' : '';
    const fleetLabel = document.createElement('strong');
    fleetLabel.textContent = `${node.name} Present Fleet (Turn ${present.turn})${anchorTag}:`;
    fleetHeader.appendChild(fleetLabel);

    const selectAllBtn = document.createElement('button');
    selectAllBtn.type = 'button';
    selectAllBtn.id = 'btn-intervention-select-all';
    selectAllBtn.className = 'btn-small';
    selectAllBtn.disabled =
      temporalBlocked || eligibleSameNodeIds.length === 0;
    selectAllBtn.textContent =
      interventionUnitSelection.size === eligibleSameNodeIds.length &&
      eligibleSameNodeIds.length > 0
        ? 'Clear'
        : 'Select All';
    selectAllBtn.addEventListener('click', () => {
      if (
        interventionUnitSelection.size === eligibleSameNodeIds.length &&
        eligibleSameNodeIds.length > 0
      ) {
        interventionUnitSelection.clear();
      } else {
        interventionUnitSelection = new Set(eligibleSameNodeIds);
      }
      renderInspector();
    });
    fleetHeader.appendChild(selectAllBtn);
    box.appendChild(fleetHeader);

    const driftPct = Math.round((config.chronalDriftPenaltyPerTurn ?? 0.1) * 100);
    const presentTwinIds = getCoexistingTwinUnitIds(sameNodePresentUnits);
    const list = document.createElement('div');
    list.className = 'unit-list';
    for (const unit of sameNodePresentUnits) {
      list.appendChild(
        createUnitRowElement({
          unit,
          driftPct,
          isTwin: presentTwinIds.has(unit.id),
          checkbox: {
            datasetUnitId: unit.id,
            disabled:
              unit.movedThisTurn || Boolean(unit.unmoored) || temporalBlocked,
            checked: interventionUnitSelection.has(unit.id),
            onChange: (checked) => {
              if (checked) {
                interventionUnitSelection.add(unit.id);
              } else {
                interventionUnitSelection.delete(unit.id);
              }
              renderInspector();
            },
          },
        }),
      );
    }
    box.appendChild(list);

    const selectedIds = [...interventionUnitSelection];
    const costPreview = document.createElement('div');
    costPreview.id = 'intervention-cost-preview';
    costPreview.className = 'cost-preview';

    let canLaunch = false;
    if (selectedIds.length === 0) {
      const scarInfo = scarCount > 0 ? ` | Chronal Scar: ${scarCount + 1}x` : '';
      costPreview.textContent = `Chronoport Cost: select idle Present ships at ${node.name} (Rate: ${config.chronoCostPerMassPerTurn} × mass × ${turnsBack}T${scarInfo})`;
    } else {
      const costRes = engine.calculateTemporalJumpCost(
        viewedTurn,
        selectedIds,
        node.id,
      );
      if (!costRes.ok) {
        costPreview.classList.add('error-text');
        costPreview.textContent = costRes.message;
      } else {
        const affordable = present.chronium >= costRes.chronoCost;
        const modifiers: string[] = [];
        if (costRes.depthMultiplier > 1) {
          modifiers.push(`${costRes.depthMultiplier}x Depth`);
        }
        if (costRes.scarMultiplier > 1) {
          modifiers.push(`${costRes.scarMultiplier}x Scar`);
        }
        if (costRes.anchorDiscountApplied) {
          modifiers.push('-25% Anchor');
        }
        const modText =
          modifiers.length > 0 ? ` [${modifiers.join(', ')}]` : '';
        costPreview.textContent = `Chronoport Cost: ${costRes.chronoCost} Chronium${modText} (Base ${costRes.baseChronoCost}) | Present Available: ${present.chronium}`;
        if (!affordable) {
          costPreview.classList.add('error-text');
        } else {
          canLaunch = !temporalBlocked;
        }
      }
    }
    box.appendChild(costPreview);

    if (!isFriendly && canLaunch && selectedIds.length > 0) {
      const preview = engine.previewTemporalJumpRipple({
        targetTurn: viewedTurn,
        targetNodeId: node.id,
        unitIds: selectedIds,
      });
      if (preview.ok) {
        const fBox = document.createElement('div');
        fBox.className = 'forecast-box';

        const head = document.createElement('strong');
        head.textContent = `Wave Impact Forecast (ETA ${eta}T): T${viewedTurn} Projected ${formatOwner(preview.targetBattlePreview.winner)} | Net Δ ${formatSigned(preview.projectedAlloyDelta)}M, ${formatSigned(preview.projectedChronoDelta)} Chronium`;
        fBox.appendChild(head);

        for (const shift of preview.unfavorableBattleShifts) {
          const w = document.createElement('div');
          w.className = 'forecast-warning';
          w.textContent = `Warning: Turn ${shift.turn} ${shift.nodeName} shifts to projected ${formatOwner(shift.newWinner ?? 'rival')} victory.`;
          fBox.appendChild(w);
        }

        if (preview.paradoxRiskUnitIds.length > 0) {
          const pw = document.createElement('div');
          pw.className = 'forecast-warning';
          pw.textContent = `Paradox Warning: ${preview.paradoxRiskUnitIds.join(', ')} origin erased → becomes Chronally Unmoored (-35% power).`;
          fBox.appendChild(pw);
        }

        box.appendChild(fBox);
      }
    }

    const actionRow = document.createElement('div');
    actionRow.className = 'action-row';

    if (isFriendly) {
      const reinforceBtn = document.createElement('button');
      reinforceBtn.type = 'button';
      reinforceBtn.id = 'btn-reinforce-past-node';
      reinforceBtn.className = 'btn-primary';
      reinforceBtn.disabled = !canLaunch;
      reinforceBtn.textContent = `Chronoport to ${node.name} @ T${viewedTurn} (Wave ETA ${eta}T)`;
      reinforceBtn.addEventListener('click', () => {
        const res = engine.launchTemporalJump({
          targetTurn: viewedTurn,
          targetNodeId: node.id,
          unitIds: [...interventionUnitSelection],
        });
        if (!res.ok) {
          lastActionFeedback = res.message;
        } else {
          interventionUnitSelection.clear();
          lastActionFeedback = `Chronoported ${res.intervention.injectedUnits.length} ship(s) to ${node.name} on Turn ${viewedTurn} (Jump Recovery active on T${viewedTurn}; mobile on T${viewedTurn + 1}). Wave (${res.wave.id}) ETA ${res.wave.etaTurns}T.`;
        }
        renderStrategicUi();
      });
      actionRow.appendChild(reinforceBtn);
    } else {
      const autoBtn = document.createElement('button');
      autoBtn.type = 'button';
      autoBtn.id = 'btn-autoresolve-intervention';
      autoBtn.disabled = !canLaunch;
      autoBtn.textContent = `0-Hop Wave Strike (Auto T${viewedTurn})`;
      autoBtn.addEventListener('click', () => {
        const res = engine.launchTemporalJump({
          targetTurn: viewedTurn,
          targetNodeId: node.id,
          unitIds: [...interventionUnitSelection],
        });
        if (!res.ok) {
          lastActionFeedback = res.message;
        } else {
          interventionUnitSelection.clear();
          lastActionFeedback = `Launched 0-Hop Time Wave strike on ${node.name} (Turn ${viewedTurn})! Ships departed Present; Wave (${res.wave.id}) ETA ${res.wave.etaTurns}T.`;
        }
        renderStrategicUi();
      });
      actionRow.appendChild(autoBtn);

      const launchBtn = document.createElement('button');
      launchBtn.type = 'button';
      launchBtn.id = 'btn-launch-intervention';
      launchBtn.className = 'btn-primary';
      launchBtn.disabled = !canLaunch;
      launchBtn.textContent = `Fight Tactically Now (Turn ${viewedTurn})`;
      launchBtn.addEventListener('click', () => {
        launchInterventionBattle(
          viewedTurn,
          node.id,
          [...interventionUnitSelection],
        );
      });
      actionRow.appendChild(launchBtn);
    }

    box.appendChild(actionRow);
    inspectorContent.appendChild(box);
  }

  function renderPastInspector(
    node: StrategicNodeState,
    displayedPastState: StrategicState,
    nodeIntel: NodeIntelRecord | undefined,
  ): void {
    const present = engine.getPresentState();
    const presentNode = present.nodes[node.id];
    const config = engine.getConfig();
    const profile = engine.getFactionProfile();
    const record = engine.getTurnRecord(viewedTurn);
    const viewMode = getViewMode();
    const turnsBack = present.turn - viewedTurn;
    const pf = present.playerFaction;
    const isProjected = engine.isTurnUnderWaveProjection(viewedTurn);
    const isFogged =
      nodeIntel?.visibility === 'fogged' || Boolean(node.maskedFleet);
    const temporalBlocked =
      present.matchStatus !== 'ongoing' ||
      engine.isInContestedCollapse() ||
      engine.getPendingTurnBattle() !== null ||
      engine.getPendingCascadeBattle() !== null;

    if (isFogged) {
      renderFoggedNodeSummary(node, nodeIntel, pf);
      if (viewMode === 'past_mutable') {
        renderPastJumpBox(node, present, temporalBlocked, true);
        renderBackwardTransferBox(present, temporalBlocked);
      }
      return;
    }

    const staticPower = config.defenseTierPower[node.defenseTier];
    const activeTurrets = node.activeTurrets ?? node.defenseTier;
    const meta = document.createElement('div');
    meta.className = 'inspector-meta';
    const stateLabel =
      viewMode === 'past_mutable'
        ? isProjected
          ? `Turn ${viewedTurn} Editable Wave Projection`
          : `Turn ${viewedTurn} Editable State`
        : `Turn ${viewedTurn} Locked Snapshot`;
    meta.textContent = `${stateLabel}: ${formatOwner(node.owner, pf)} | Tier ${node.defenseTier} (Turrets: ${activeTurrets}/${node.defenseTier} · Power ${staticPower}) | Garrison: ${node.fleet.length} | T${viewedTurn} Local: ${displayedPastState.metal}M / ${displayedPastState.crystal}C | Structures: ${formatStructureList(node.structures, config)}`;
    inspectorContent.appendChild(meta);

    if (presentNode) {
      const compare = document.createElement('p');
      compare.className = 'muted';
      compare.textContent = `In Present (Turn ${present.turn}): ${formatOwner(presentNode.owner, pf)}, Tier ${presentNode.defenseTier}, Fleet ${presentNode.fleet.length}.`;
      inspectorContent.appendChild(compare);
    }

    const nodeBattles =
      record?.battles.filter((b) => b.nodeId === node.id) ?? [];
    if (nodeBattles.length > 0) {
      const bh = document.createElement('h3');
      bh.textContent = `Recorded Turn ${viewedTurn} Battle Log`;
      inspectorContent.appendChild(bh);
      for (const b of nodeBattles) {
        const bp = document.createElement('p');
        bp.className = 'muted';
        bp.textContent = `${formatOwner(b.attackerOwner, pf)} vs ${formatOwner(b.defenderOwner, pf)} → Winner: ${formatOwner(b.winner, pf)} (${b.attackerUnits.length} orig + ${b.injectedUnits.length} injected vs. T${b.defenderTierBefore} + ${b.defenderUnits.length} garrison)`;
        inspectorContent.appendChild(bp);
      }
    }

    if (viewMode === 'past_crystallized') {
      const reach = engine.getPlayerTemporalReach();
      const locked = document.createElement('p');
      locked.className = 'callout callout-locked';
      locked.textContent = engine.isTurnCrystallized(viewedTurn)
        ? `Turn ${viewedTurn} is ${turnsBack} turns in the past and has permanently crystallized.`
        : `Turn ${viewedTurn} is ${turnsBack} turns back, outside your current ${reach}-turn Temporal Reach (build a Chronoscope at a Time Gate to reach deeper).`;
      inspectorContent.appendChild(locked);
      return;
    }

    if (engine.isInContestedCollapse()) {
      const offline = document.createElement('p');
      offline.className = 'callout';
      offline.textContent =
        'Homeworld Temporal Core is occupied! New past edits and backward jumps are offline until active Time Waves impact the Present.';
      inspectorContent.appendChild(offline);
    }

    const driftPct = Math.round((config.chronalDriftPenaltyPerTurn ?? 0.1) * 100);

    // Editable Historical Controls on Player-Owned Past Nodes!
    if (node.owner === 'player') {
      const fleetHeader = document.createElement('h3');
      fleetHeader.textContent = `Turn ${viewedTurn} Stationed Fleet (${node.fleet.length})`;
      inspectorContent.appendChild(fleetHeader);

      const pastTwinIds = getCoexistingTwinUnitIds(node.fleet);
      if (node.fleet.length === 0) {
        const empty = document.createElement('p');
        empty.className = 'muted';
        empty.textContent = `No ships stationed at ${node.name} on Turn ${viewedTurn}.`;
        inspectorContent.appendChild(empty);
      } else {
        const list = document.createElement('div');
        list.className = 'unit-list';
        for (const unit of node.fleet) {
          list.appendChild(
            createUnitRowElement({
              unit,
              driftPct,
              isTwin: pastTwinIds.has(unit.id),
              checkbox: {
                disabled: unit.movedThisTurn || temporalBlocked,
                checked: dispatchSelection.has(unit.id),
                onChange: (checked) => {
                  if (checked) {
                    dispatchSelection.add(unit.id);
                  } else {
                    dispatchSelection.delete(unit.id);
                  }
                  renderInspector();
                },
              },
            }),
          );
        }
        inspectorContent.appendChild(list);
      }

      // Time Gate Generalized Forward Projection (sourceTurn -> targetTurn)
      if (hasActiveTimeGate(node) && node.fleet.some((u) => u.owner === 'player')) {
        const forwardHeader = document.createElement('h3');
        forwardHeader.textContent = 'Time Gate — Project Units Forward';
        inspectorContent.appendChild(forwardHeader);

        const eligibleTargetTurns: number[] = [];
        for (let t = viewedTurn + 1; t <= present.turn; t += 1) {
          const tState =
            t === present.turn ? present : engine.getTurnPlanningState(t);
          const tNode = tState.nodes[node.id];
          const gateOk =
            tNode &&
            tNode.owner === 'player' &&
            ((t === present.turn && config.requireTimeGateForJump === false) ||
              hasActiveTimeGate(tNode));
          if (gateOk) {
            eligibleTargetTurns.push(t);
          }
        }

        const selectedForwardUnits = node.fleet.filter(
          (u) =>
            dispatchSelection.has(u.id) &&
            u.owner === 'player' &&
            !u.movedThisTurn &&
            !u.unmoored,
        );

        if (eligibleTargetTurns.length === 0) {
          const noTarget = document.createElement('p');
          noTarget.className = 'muted';
          noTarget.textContent = `No eligible future turn (T${viewedTurn + 1}..T${present.turn}) has an active player Time Gate at ${node.name}.`;
          inspectorContent.appendChild(noTarget);
        } else {
          if (
            selectedForwardTargetTurn === null ||
            !eligibleTargetTurns.includes(selectedForwardTargetTurn)
          ) {
            selectedForwardTargetTurn =
              eligibleTargetTurns[eligibleTargetTurns.length - 1]!;
          }
          const targetTurn = selectedForwardTargetTurn;

          const forwardRow = document.createElement('div');
          forwardRow.className = 'action-row';

          const targetSelect = document.createElement('select');
          targetSelect.id = 'select-forward-target-turn';
          targetSelect.setAttribute('aria-label', 'Forward Projection Target Turn');
          targetSelect.disabled = temporalBlocked;
          for (const t of eligibleTargetTurns) {
            const opt = document.createElement('option');
            opt.value = String(t);
            opt.textContent =
              t === present.turn
                ? `Present (T${t} · +${t - viewedTurn}T)`
                : `Turn ${t} (+${t - viewedTurn}T)`;
            if (t === targetTurn) {
              opt.selected = true;
            }
            targetSelect.appendChild(opt);
          }
          targetSelect.addEventListener('change', () => {
            const parsed = Number.parseInt(targetSelect.value, 10);
            if (Number.isInteger(parsed)) {
              selectedForwardTargetTurn = parsed;
              renderInspector();
            }
          });
          forwardRow.appendChild(targetSelect);

          const forwardMass = selectedForwardUnits.reduce(
            (s, u) => s + u.mass,
            0,
          );
          const recallRate = config.recallChronoPerMassPerTurn ?? 1;
          const turnsForward = targetTurn - viewedTurn;
          const forwardCost =
            selectedForwardUnits.length > 0
              ? Math.max(1, Math.ceil(forwardMass * turnsForward * recallRate))
              : 0;

          const forwardBtn = document.createElement('button');
          forwardBtn.type = 'button';
          forwardBtn.id = 'btn-project-forward';
          forwardBtn.className = 'btn-primary';
          forwardBtn.disabled =
            temporalBlocked ||
            selectedForwardUnits.length === 0 ||
            present.chronium < forwardCost;
          const destLabel =
            targetTurn === present.turn ? 'Present' : `T${targetTurn}`;
          forwardBtn.textContent =
            selectedForwardUnits.length > 0
              ? `Project Forward (${selectedForwardUnits.length}u → ${destLabel} · -${forwardCost} Chronium)`
              : 'Select idle unit(s) above to Project Forward';
          forwardBtn.addEventListener('click', () => {
            const res = engine.projectUnitsForward({
              sourceTurn: viewedTurn,
              targetTurn,
              nodeId: node.id,
              unitIds: selectedForwardUnits.map((u) => u.id),
            });
            if (res.ok) {
              dispatchSelection.clear();
              lastActionFeedback = `Projected ${res.recalledUnits.length} ship(s) forward from Turn ${viewedTurn} to ${destLabel} (-${res.chronoCost} Chronium). Wave ETA ${res.wave.etaTurns}T.`;
            } else {
              lastActionFeedback = res.message;
            }
            renderStrategicUi();
          });
          forwardRow.appendChild(forwardBtn);
          inspectorContent.appendChild(forwardRow);
        }
      }

      // Retroactive Fleet Dispatch on viewedTurn
      const dispatchHeader = document.createElement('h3');
      dispatchHeader.textContent = `Retroactive Fleet Dispatch (Turn ${viewedTurn})`;
      inspectorContent.appendChild(dispatchHeader);

      const selectedUnitIds = [...dispatchSelection];
      const dispatchRow = document.createElement('div');
      dispatchRow.className = 'action-row';
      for (const neighborId of node.neighbors) {
        const neighbor = displayedPastState.nodes[neighborId];
        if (!neighbor) continue;
        const enemyHomeBlocked =
          neighbor.isHomeworld && neighbor.owner !== 'player';
        const costCheck =
          selectedUnitIds.length > 0 && !enemyHomeBlocked
            ? engine.calculateHistoricalCommandCost(viewedTurn, {
                type: 'dispatch_fleet',
                fromNodeId: node.id,
                toNodeId: neighbor.id,
                unitIds: selectedUnitIds,
              })
            : null;
        const chronoCost = costCheck && costCheck.ok ? costCheck.chronoCost : null;
        const verb = neighbor.owner === 'player' ? 'Move' : 'Attack';
        const costSuffix =
          chronoCost !== null
            ? ` · -${chronoCost} Chronium`
            : enemyHomeBlocked
              ? ' · [HQ Anchored]'
              : '';

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.disabled =
          temporalBlocked ||
          enemyHomeBlocked ||
          !costCheck ||
          !costCheck.ok ||
          present.chronium < (chronoCost ?? 0);
        btn.textContent = `${verb} → ${neighbor.name} (T${neighbor.defenseTier}${costSuffix})`;
        btn.addEventListener('click', () => {
          const res = engine.issueHistoricalCommand(viewedTurn, {
            type: 'dispatch_fleet',
            fromNodeId: node.id,
            toNodeId: neighbor.id,
            unitIds: selectedUnitIds,
          });
          if (res.ok) {
            dispatchSelection.clear();
            lastActionFeedback = `Issued Turn ${viewedTurn} dispatch to ${neighbor.name} (-${res.chronoCost} Chronium). Time Wave (${res.wave.id}) ETA ${res.wave.etaTurns}T.`;
          } else {
            lastActionFeedback = res.message;
          }
          renderStrategicUi();
        });
        dispatchRow.appendChild(btn);
      }
      inspectorContent.appendChild(dispatchRow);

      // Outgoing dispatches recorded on viewedTurn (with Cancel option)
      const recordedDispatches: Array<{ idx: number; toNodeId: string; count: number }> = [];
      record?.commands.forEach((cmd, idx) => {
        if (cmd.type === 'dispatch_fleet' && cmd.fromNodeId === node.id) {
          recordedDispatches.push({
            idx,
            toNodeId: cmd.toNodeId,
            count: cmd.unitIds.length,
          });
        }
      });
      if (recordedDispatches.length > 0) {
        const outHeader = document.createElement('h3');
        outHeader.textContent = `Turn ${viewedTurn} Outgoing Fleet Orders`;
        inspectorContent.appendChild(outHeader);

        const outList = document.createElement('div');
        outList.className = 'unit-list';
        for (const entry of recordedDispatches) {
          const row = document.createElement('div');
          row.className = 'unit-row';
          row.style.justifyContent = 'space-between';
          const toName =
            displayedPastState.nodes[entry.toNodeId]?.name ?? entry.toNodeId;
          const label = document.createElement('span');
          label.textContent = `${entry.count} ship(s) → ${toName}`;
          row.appendChild(label);

          const cancelCostRes = engine.calculateHistoricalCommandCost(
            viewedTurn,
            {
              type: 'cancel_dispatch',
              fromNodeId: node.id,
              toNodeId: entry.toNodeId,
              commandIndex: entry.idx,
            },
          );
          const cancelCost = cancelCostRes.ok ? cancelCostRes.chronoCost : 0;

          const cancelBtn = document.createElement('button');
          cancelBtn.type = 'button';
          cancelBtn.className = 'btn-small';
          cancelBtn.disabled =
            temporalBlocked ||
            !cancelCostRes.ok ||
            present.chronium < cancelCost;
          cancelBtn.textContent = `Cancel (-${cancelCost} Chronium)`;
          cancelBtn.addEventListener('click', () => {
            const res = engine.issueHistoricalCommand(viewedTurn, {
              type: 'cancel_dispatch',
              fromNodeId: node.id,
              toNodeId: entry.toNodeId,
              commandIndex: entry.idx,
            });
            lastActionFeedback = res.ok
              ? `Cancelled Turn ${viewedTurn} fleet order to ${toName} (-${res.chronoCost} Chronium).`
              : res.message;
            renderStrategicUi();
          });
          row.appendChild(cancelBtn);
          outList.appendChild(row);
        }
        inspectorContent.appendChild(outList);
      }

      // Unified FIFO Queue + Build Ships + Build Structures (Mutable Past)
      renderProductionControls({
        node,
        displayedState: displayedPastState,
        presentState: present,
        isPastMutable: true,
        blocked: temporalBlocked,
      });

      // Retroactive Chronal Anchor (Hegemony)
      if ((!profile || profile.canDeployChronalAnchor) && !node.isAnchored) {
        const anchorCostRes = engine.calculateHistoricalCommandCost(viewedTurn, {
          type: 'deploy_anchor',
          nodeId: node.id,
        });
        const anchorMetal = config.anchorAlloyCost ?? 25;
        const anchorChronium = anchorCostRes.ok
          ? anchorCostRes.chronoCost
          : (config.anchorChronoCost ?? 10) + turnsBack * 2;
        const anchorBtn = document.createElement('button');
        anchorBtn.type = 'button';
        anchorBtn.disabled =
          temporalBlocked ||
          !anchorCostRes.ok ||
          present.chronium < anchorChronium;
        anchorBtn.textContent = `Deploy Retroactive Chronal Anchor (${anchorMetal}M @ T${viewedTurn} + ${anchorChronium} Chronium)`;
        anchorBtn.addEventListener('click', () => {
          const res = engine.issueHistoricalCommand(viewedTurn, {
            type: 'deploy_anchor',
            nodeId: node.id,
          });
          lastActionFeedback = res.ok
            ? `Deployed Chronal Anchor at ${node.name} on Turn ${viewedTurn} (-${res.chronoCost} Chronium).`
            : res.message;
          renderStrategicUi();
        });
        inspectorContent.appendChild(anchorBtn);
      }
    }

    // Backward Fleet Jump Box (Friendly Reinforce OR Enemy Strike)
    renderPastJumpBox(node, present, temporalBlocked, false);
    // Backward Resource Transfer Panel (Always visible on mutable past turn)
    renderBackwardTransferBox(present, temporalBlocked);
  }

  function renderInspector(): void {
    pruneSelections();
    const { state: displayed, intel } = getDisplayedPlayerView();
    clearElement(inspectorContent);

    const node = selectedNodeId ? displayed.nodes[selectedNodeId] : undefined;
    if (!node) {
      const empty = document.createElement('p');
      empty.className = 'muted';
      empty.textContent = 'Click a node on the strategic graph to inspect it.';
      inspectorContent.appendChild(empty);
      return;
    }

    const heading = document.createElement('h2');
    heading.textContent = node.name;
    inspectorContent.appendChild(heading);

    const nodeIntel = intel[node.id];
    if (getViewMode() === 'present') {
      renderPresentInspector(node, displayed, nodeIntel);
    } else {
      renderPastInspector(node, displayed, nodeIntel);
    }

    if (lastActionFeedback) {
      const fb = document.createElement('p');
      fb.className = 'feedback-line';
      fb.textContent = lastActionFeedback;
      inspectorContent.appendChild(fb);
    }
  }

  function renderStrategicUi(): void {
    renderTopHud();
    renderStrategicMapOnly();
    renderNodeQuickStrip();
    renderInspector();
    renderTimelineScrubber();
  }

  function setViewedTurn(turn: number): void {
    const clamped = Math.max(1, Math.min(engine.getCurrentTurn(), turn));
    viewedTurn = clamped;
    dispatchSelection.clear();
    lastActionFeedback = null;
    renderStrategicUi();
  }

  // --- Tactical Skirmish Lifecycle ---

  function stopTacticalLoop(): void {
    if (rafId !== null) {
      window.cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (tacticalInput) {
      tacticalInput.destroy();
      tacticalInput = null;
    }
    lastFrameMs = null;
    accumulator = 0;
  }

  function commitFinishedBattle(session: ActiveTacticalSession): void {
    if (session.committed || !session.state.outcome) {
      return;
    }
    session.committed = true;

    if (session.kind === 'intervention') {
      const override = buildTacticalOutcomeOverride(
        session.prepared,
        session.state.outcome,
      );

      const res = engine.launchTemporalJump({
        targetTurn: session.prepared.targetTurn,
        targetNodeId: session.prepared.targetNodeId,
        unitIds: session.prepared.consumedUnitIds,
        tacticalOutcome: override,
      });

      if (!res.ok) {
        session.commitError = res.message;
        return;
      }

      interventionUnitSelection.clear();
      session.waveSummaryText = `Time Wave (${res.wave.id}) spawned at Turn ${res.wave.currentCrestTurn} — Present strike force departed; Wave arrives at Present in ${res.wave.etaTurns} turn(s)!`;
    } else if (session.kind === 'present') {
      const override = buildPresentTacticalOutcomeOverride(
        session.pendingBattle,
        session.state.outcome,
      );
      const res = engine.resolvePendingTurnBattle(override);
      if (!res.ok) {
        session.commitError = res.message;
        return;
      }
      if (res.status === 'awaiting_battle') {
        const nextKind = res.battle.isWaveBattle ? 'Time Wave battle' : 'Battle';
        session.summaryText = `Resolved ${session.pendingBattle.nodeName}. Next ${nextKind} awaiting decision at Turn ${res.battle.turn} (${res.battle.nodeName}).`;
      } else {
        const waveImpact = engine.getLastWaveImpactRipple();
        if (waveImpact) {
          setLatestRipple(waveImpact);
          session.summaryText = `Turn resolved — ${formatRippleText(waveImpact)}`;
        } else {
          session.summaryText = `Turn resolved — now on Turn ${res.state.turn}.`;
        }
      }
    } else {
      const override = buildPresentTacticalOutcomeOverride(
        session.pendingBattle,
        session.state.outcome,
      );
      const res = engine.resolvePendingCascadeBattle(override);
      if (!res.ok) {
        session.commitError = res.message;
        return;
      }
      if (res.status === 'awaiting_cascade_battle') {
        session.summaryText = `Resolved ${session.pendingBattle.nodeName}. Next ripple conflict awaiting decision at Turn ${res.battle.turn} (${res.battle.nodeName}).`;
      } else {
        session.ripple = res.ripple;
        setLatestRipple(res.ripple);
        session.summaryText = formatRippleText(res.ripple);
      }
    }
  }

  function updateTacticalHud(): void {
    if (!activeBattle || !tacticalInput) return;
    const { state } = activeBattle;
    const selectedIds = tacticalInput.getSelectedUnitIds();

    let playerAlive = 0;
    let enemyAlive = 0;
    let injectedSelected = 0;
    let twinSelected = 0;
    let twinAlive = 0;
    let timeSicknessAlive = 0;
    for (const unit of state.units) {
      if (!unit.alive) continue;
      if (unit.team === 'player') {
        playerAlive += 1;
        if (unit.isTwin) twinAlive += 1;
        if (unit.unmoored || unit.chronalDriftStacks > 0) timeSicknessAlive += 1;
        if (selectedIds.has(unit.id)) {
          if (unit.origin === 'injected') injectedSelected += 1;
          if (unit.isTwin) twinSelected += 1;
        }
      } else {
        enemyAlive += 1;
      }
    }

    if (activeBattle.kind === 'intervention') {
      tacticalTitle.textContent = `${state.label} | Projected from Turn ${activeBattle.prepared.executedAtTurn} (-${activeBattle.prepared.chronoCost} Chronium)`;
    } else if (activeBattle.kind === 'cascade') {
      tacticalTitle.textContent = `${state.label} | Downstream Ripple Conflict`;
    } else if (activeBattle.pendingBattle.isWaveBattle) {
      tacticalTitle.textContent = `${state.label} | Time Wave Conflict`;
    } else {
      tacticalTitle.textContent = `${state.label} | Present Engagement`;
    }

    tacticalTime.textContent = `t = ${(state.tick / state.tickRate).toFixed(1)}s (tick ${state.tick})`;
    const selTags: string[] = [];
    if (injectedSelected > 0) selTags.push(`${injectedSelected} injected`);
    if (twinSelected > 0) selTags.push(`${twinSelected} Twin`);
    tacticalSelected.textContent =
      selTags.length > 0
        ? `Selected: ${selectedIds.size} (${selTags.join(', ')})`
        : `Selected: ${selectedIds.size}`;
    const statusTags: string[] = [];
    if (twinAlive > 0) statusTags.push(`${twinAlive} Twin`);
    if (timeSicknessAlive > 0) statusTags.push(`${timeSicknessAlive} Time Sickness`);
    tacticalCounts.textContent =
      statusTags.length > 0
        ? `Player: ${playerAlive} (${statusTags.join(' · ')}) | Enemy: ${enemyAlive}`
        : `Player: ${playerAlive} | Enemy: ${enemyAlive}`;
    btnTacticalAttackMove.dataset.active = String(
      tacticalInput.isAttackMoveMode(),
    );

    if (state.status === 'finished' && state.outcome) {
      btnTacticalAbort.hidden = true;
      tacticalOutcomeBanner.hidden = false;
      tacticalOutcomeBanner.dataset.winner = state.outcome.winner;
      const secs = (state.outcome.durationTicks / state.tickRate).toFixed(1);
      if (activeBattle.kind === 'intervention') {
        tacticalOutcomeWinner.textContent =
          state.outcome.winner === 'player'
            ? `PLAYER VICTORY (${secs}s) — TIME WAVE LAUNCHED`
            : `ENEMY VICTORY — STRIKE REPULSED (${secs}s)`;
      } else {
        tacticalOutcomeWinner.textContent =
          state.outcome.winner === 'player'
            ? `PLAYER VICTORY (${secs}s)`
            : `ENEMY VICTORY (${secs}s)`;
      }

      const survivors = state.outcome.survivingUnitIds;
      tacticalOutcomeSurvivors.textContent =
        survivors.length > 0
          ? `Surviving units: ${survivors.join(', ')}`
          : 'Surviving units: none';

      if (activeBattle.commitError) {
        tacticalOutcomeRipple.textContent = `Propagation error: ${activeBattle.commitError}`;
      } else if (activeBattle.kind === 'intervention' && activeBattle.waveSummaryText) {
        tacticalOutcomeRipple.textContent = activeBattle.waveSummaryText;
      } else if (activeBattle.kind === 'cascade' && activeBattle.ripple) {
        tacticalOutcomeRipple.textContent = formatRippleText(activeBattle.ripple);
      } else if (
        (activeBattle.kind === 'present' || activeBattle.kind === 'cascade') &&
        activeBattle.summaryText
      ) {
        tacticalOutcomeRipple.textContent = activeBattle.summaryText;
      } else {
        tacticalOutcomeRipple.textContent = '';
      }
    } else {
      btnTacticalAbort.hidden = false;
      tacticalOutcomeBanner.hidden = true;
      tacticalOutcomeBanner.dataset.winner = '';
      tacticalOutcomeWinner.textContent = '';
      tacticalOutcomeSurvivors.textContent = '';
      tacticalOutcomeRipple.textContent = '';
    }
  }

  function renderTacticalFrame(): void {
    if (!activeBattle || !tacticalInput) return;
    renderTacticalCanvas(tacticalCanvas, activeBattle.state, {
      selectedUnitIds: tacticalInput.getSelectedUnitIds(),
      dragBox: tacticalInput.getDragBox(),
      attackMoveMode: tacticalInput.isAttackMoveMode(),
      hoveredHardpoint: tacticalInput.getHoveredHardpoint(),
    });
  }

  function tacticalFrame(nowMs: number): void {
    if (mode !== 'tactical' || !activeBattle || !tacticalInput) {
      return;
    }

    if (lastFrameMs !== null) {
      const frameDeltaSec = Math.min(
        0.1,
        Math.max(0, (nowMs - lastFrameMs) / 1000),
      );
      accumulator += frameDeltaSec;

      let stepped = false;
      while (accumulator >= TACTICAL_FIXED_DT) {
        accumulator -= TACTICAL_FIXED_DT;
        if (activeBattle.state.status === 'running') {
          const updated = stepTacticalTick(activeBattle.state);
          stepped = true;
          if (updated.outcome !== null) {
            commitFinishedBattle(activeBattle);
            break;
          }
        }
      }

      if (stepped) {
        tacticalInput.pruneDeadSelections();
        updateTacticalHud();
      }
    }

    lastFrameMs = nowMs;
    renderTacticalFrame();
    rafId = window.requestAnimationFrame(tacticalFrame);
  }

  function startTacticalSession(session: ActiveTacticalSession): void {
    stopTacticalLoop();
    activeBattle = session;

    if (session.state.status === 'finished') {
      commitFinishedBattle(activeBattle);
    }

    tacticalInput = createTacticalInputController(tacticalCanvas, {
      getState: () => activeBattle!.state,
      onUiStateChange: () => updateTacticalHud(),
    });
    tacticalInput.selectAllPlayerUnits();

    mode = 'tactical';
    strategicView.hidden = true;
    tacticalView.hidden = false;
    accumulator = 0;
    lastFrameMs = null;

    updateTacticalHud();
    renderTacticalFrame();
    rafId = window.requestAnimationFrame(tacticalFrame);
  }

  function launchInterventionBattle(
    targetTurn: number,
    targetNodeId: string,
    unitIds: string[],
  ): void {
    const prep = engine.prepareTemporalJump({
      targetTurn,
      targetNodeId,
      unitIds,
    });
    if (!prep.ok) {
      lastActionFeedback = prep.message;
      renderStrategicUi();
      return;
    }

    const battleRecord = buildTacticalBattleRecord(prep);
    const tacticalState = initTacticalBattle(battleRecord);

    startTacticalSession({
      kind: 'intervention',
      prepared: prep,
      state: tacticalState,
      committed: false,
      waveSummaryText: null,
      commitError: null,
    });
  }

  function launchPresentOrCascadeBattle(
    pendingBattle: PendingTurnBattle | PendingCascadeBattle,
    kind: 'present' | 'cascade',
  ): void {
    const battleRecord = buildPresentTacticalBattleRecord(pendingBattle);
    const tacticalState = initTacticalBattle(battleRecord);

    if (kind === 'cascade') {
      startTacticalSession({
        kind: 'cascade',
        pendingBattle: pendingBattle as PendingCascadeBattle,
        state: tacticalState,
        committed: false,
        ripple: null,
        summaryText: null,
        commitError: null,
      });
    } else {
      startTacticalSession({
        kind: 'present',
        pendingBattle,
        state: tacticalState,
        committed: false,
        summaryText: null,
        commitError: null,
      });
    }
  }

  function getBattleFocusNodeId(battle: PendingTurnBattle): string {
    return battle.isIntercept && battle.interceptEdge
      ? battle.interceptEdge[0]
      : battle.nodeId;
  }

  function exitTacticalToPresent(focusNodeId?: string, extraNote?: string | null): void {
    stopTacticalLoop();
    activeBattle = null;
    mode = 'strategic';
    tacticalView.hidden = true;
    strategicView.hidden = false;
    viewedTurn = engine.getCurrentTurn();
    const pendingCascade = engine.getPendingCascadeBattle();
    if (pendingCascade) {
      selectedNodeId = getBattleFocusNodeId(pendingCascade);
      lastActionFeedback = `Downstream conflict at Turn ${pendingCascade.turn} (${pendingCascade.nodeName}) awaits your decision.`;
    } else {
      const pendingTurn = engine.getPendingTurnBattle();
      if (pendingTurn) {
        selectedNodeId = getBattleFocusNodeId(pendingTurn);
        lastActionFeedback = pendingTurn.isWaveBattle
          ? `Time Wave conflict at Turn ${pendingTurn.turn} (${pendingTurn.nodeName}) awaits your decision.`
          : `Present battle at ${pendingTurn.nodeName} awaits your decision.`;
      } else {
        if (focusNodeId) {
          selectedNodeId = focusNodeId;
        }
        lastActionFeedback = extraNote ?? null;
      }
    }
    renderStrategicUi();
  }

  function handleTurnResolutionCompleted(turn: number): void {
    viewedTurn = turn;
    dispatchSelection.clear();
    const waveImpact = engine.getLastWaveImpactRipple();
    if (waveImpact) {
      setLatestRipple(waveImpact);
      lastActionFeedback = `Advanced to Turn ${viewedTurn} — Time Wave impacted the Present!`;
    } else {
      setLatestRipple(null);
      const activeCount = engine.getActiveTimeWaves().length;
      lastActionFeedback =
        activeCount > 0
          ? `Advanced to Turn ${viewedTurn} (${activeCount} active Time Wave${activeCount === 1 ? '' : 's'} surged forward).`
          : `Advanced to Turn ${viewedTurn}.`;
    }
    renderStrategicUi();
  }

  function resetMatch(factionOverride?: MajorFactionId): void {
    stopTacticalLoop();
    activeBattle = null;
    mode = 'strategic';
    tacticalView.hidden = true;
    strategicView.hidden = false;
    if (factionOverride) {
      selectedFaction = factionOverride;
    }
    if (currentSeed !== undefined) {
      currentSeed += 1;
    }
    engine = createStrategicGame({
      ...(currentSeed !== undefined ? { seed: currentSeed } : {}),
      playerFaction: selectedFaction,
    });
    viewedTurn = engine.getCurrentTurn();
    lastSeenPresentTurn = viewedTurn;
    selectedNodeId = 'hegemony_home';
    hoveredNodeId = null;
    dispatchSelection.clear();
    interventionUnitSelection.clear();
    skippedNodeIds.clear();
    heldUnitIds.clear();
    selectedForwardTargetTurn = null;
    setLatestRipple(null);
    const factionName = engine.getFactionProfile()?.name ?? selectedFaction;
    lastActionFeedback = `Started a new ${factionName} match.`;
    renderStrategicUi();
  }

  function triggerEndTurn(): void {
    if (getViewMode() !== 'present') return;
    const res = engine.beginTurnResolution();
    if (!res.ok) {
      lastActionFeedback = res.message;
      renderStrategicUi();
      return;
    }
    if (res.status === 'awaiting_battle') {
      selectedNodeId = getBattleFocusNodeId(res.battle);
      lastActionFeedback = res.battle.isWaveBattle
        ? `Time Wave conflict at Turn ${res.battle.turn} (${res.battle.nodeName}) awaiting decision.`
        : `Turn ${res.battle.turn} battle awaiting decision at ${res.battle.nodeName}.`;
      renderStrategicUi();
      return;
    }
    handleTurnResolutionCompleted(res.state.turn);
  }

  // --- Event Wiring ---

  const strategicInput = createStrategicInputController(strategicCanvas, {
    getNodeOrder: () => getDisplayedStrategicState().nodeOrder,
    onSelectNode: (nodeId) => {
      selectedNodeId = nodeId;
      dispatchSelection.clear();
      lastActionFeedback = null;
      renderStrategicUi();
    },
    onHoverNode: (nodeId) => {
      hoveredNodeId = nodeId;
      renderStrategicMapOnly();
    },
  });

  btnEndTurn.addEventListener('click', () => {
    if (getViewMode() !== 'present') return;
    const present = engine.getPresentState();
    const { nextIdleSystem, nextReadyFleetNode } = findNextTurnPrompt(present);
    if (nextIdleSystem) {
      selectedNodeId = nextIdleSystem.id;
      dispatchSelection.clear();
      lastActionFeedback = `Idle system prompt: ${nextIdleSystem.name} has an open production slot.`;
      renderStrategicUi();
      return;
    }
    if (nextReadyFleetNode) {
      selectedNodeId = nextReadyFleetNode.id;
      dispatchSelection.clear();
      lastActionFeedback = `Ready fleet prompt: ${nextReadyFleetNode.name} has unmoved ships.`;
      renderStrategicUi();
      return;
    }
    triggerEndTurn();
  });

  btnForceEndTurn.addEventListener('click', () => {
    triggerEndTurn();
  });

  btnBattleAutoresolve.addEventListener('click', () => {
    const cascadePending = engine.getPendingCascadeBattle();
    if (cascadePending) {
      const res = engine.resolvePendingCascadeBattle();
      if (!res.ok) {
        lastActionFeedback = res.message;
        renderStrategicUi();
        return;
      }
      if (res.status === 'awaiting_cascade_battle') {
        selectedNodeId = getBattleFocusNodeId(res.battle);
        lastActionFeedback = `Next ripple conflict at Turn ${res.battle.turn} (${res.battle.nodeName}).`;
        renderStrategicUi();
        return;
      }
      setLatestRipple(res.ripple);
      viewedTurn = engine.getCurrentTurn();
      selectedNodeId = res.result.intervention.targetNodeId;
      lastActionFeedback = 'Timeline ripple propagation completed.';
      renderStrategicUi();
      return;
    }

    const res = engine.resolvePendingTurnBattle();
    if (!res.ok) {
      lastActionFeedback = res.message;
      renderStrategicUi();
      return;
    }
    if (res.status === 'awaiting_battle') {
      selectedNodeId = getBattleFocusNodeId(res.battle);
      lastActionFeedback = res.battle.isWaveBattle
        ? `Next Time Wave conflict awaiting decision at Turn ${res.battle.turn} (${res.battle.nodeName}).`
        : `Next battle awaiting decision at ${res.battle.nodeName}.`;
      renderStrategicUi();
      return;
    }
    handleTurnResolutionCompleted(res.state.turn);
  });

  btnBattleFight.addEventListener('click', () => {
    const cascadePending = engine.getPendingCascadeBattle();
    if (cascadePending) {
      launchPresentOrCascadeBattle(cascadePending, 'cascade');
      return;
    }
    const pending = engine.getPendingTurnBattle();
    if (!pending) return;
    launchPresentOrCascadeBattle(pending, 'present');
  });

  selectFaction.addEventListener('change', () => {
    const val = selectFaction.value === 'vanguard' ? 'vanguard' : 'hegemony';
    resetMatch(val);
  });

  btnNewMatch.addEventListener('click', () => resetMatch());
  btnMatchNew.addEventListener('click', () => resetMatch());

  btnReturnPresent.addEventListener('click', () => {
    setViewedTurn(engine.getCurrentTurn());
  });

  btnToggleRippleDetails.addEventListener('click', () => {
    rippleDetailsExpanded = !rippleDetailsExpanded;
    renderTopHud();
  });

  btnDismissRipple.addEventListener('click', () => {
    engine.clearLastWaveImpactRipple();
    setLatestRipple(null);
    renderStrategicUi();
  });

  timelineSlider.addEventListener('input', () => {
    const parsed = Number.parseInt(timelineSlider.value, 10);
    if (Number.isInteger(parsed)) {
      setViewedTurn(parsed);
    }
  });

  btnTacticalSelectAll.addEventListener('click', () => {
    tacticalInput?.selectAllPlayerUnits();
  });

  btnTacticalAttackMove.addEventListener('click', () => {
    if (!tacticalInput) return;
    tacticalInput.pruneDeadSelections();
    if (tacticalInput.getSelectedUnitIds().size > 0) {
      tacticalInput.setAttackMoveMode(!tacticalInput.isAttackMoveMode());
    }
  });

  btnTacticalAbort.addEventListener('click', () => {
    const focusId =
      activeBattle?.kind === 'intervention'
        ? activeBattle.prepared.targetNodeId
        : activeBattle
          ? getBattleFocusNodeId(activeBattle.pendingBattle)
          : undefined;
    exitTacticalToPresent(focusId);
  });

  btnReturnStrategic.addEventListener('click', () => {
    const focusId =
      activeBattle?.kind === 'intervention'
        ? activeBattle.prepared.targetNodeId
        : activeBattle
          ? getBattleFocusNodeId(activeBattle.pendingBattle)
          : undefined;
    const note =
      activeBattle?.kind === 'intervention'
        ? activeBattle.waveSummaryText
        : null;
    exitTacticalToPresent(focusId, note);
  });

  renderStrategicUi();

  return {
    engine,
    destroy: () => {
      stopTacticalLoop();
      strategicInput.destroy();
    },
  };
}
