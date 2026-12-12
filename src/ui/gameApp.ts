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
  buildTacticalBattleRecord,
  buildTacticalOutcomeOverride,
  computeTimelineRipple,
  createStrategicGame,
  type EligibleInterventionTarget,
  type PreparedIntervention,
  type StrategicNodeState,
  type StrategicState,
  type StrategicTimelineEngine,
  type TimelineRippleSummary,
  type UnitArchetypeId,
  type UnitInstance,
} from '../sim/strategic/index';
import {
  TACTICAL_FIXED_DT,
  initTacticalBattle,
  stepTacticalTick,
  type TacticalState,
} from '../sim/tactical/index';

type AppMode = 'strategic' | 'tactical';

interface ActiveTacticalSession {
  prepared: PreparedIntervention;
  state: TacticalState;
  committed: boolean;
  ripple: TimelineRippleSummary | null;
  commitError: string | null;
}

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

function formatOwner(owner: StrategicNodeState['owner']): string {
  if (owner === 'player') return 'Hegemony (Player)';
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
  }
}

function formatSigned(n: number): string {
  return n > 0 ? `+${n}` : String(n);
}

function sumIncome(state: StrategicState): { alloy: number; chrono: number } {
  let alloy = 0;
  let chrono = 0;
  for (const nodeId of state.nodeOrder) {
    const node = state.nodes[nodeId];
    if (node && node.owner === 'player') {
      alloy += node.alloyIncome;
      chrono += node.chronoIncome;
    }
  }
  return { alloy, chrono };
}

export function mountGameApp(seed?: number): {
  engine: StrategicTimelineEngine;
  destroy: () => void;
} {
  const engine = createStrategicGame(seed !== undefined ? { seed } : undefined);

  // Views
  const strategicView = requireElement<HTMLElement>('strategic-view');
  const tacticalView = requireElement<HTMLElement>('tactical-view');

  // Strategic HUD
  const hudEra = requireElement<HTMLElement>('hud-era');
  const hudAlloy = requireElement<HTMLElement>('hud-alloy');
  const hudChrono = requireElement<HTMLElement>('hud-chrono');
  const btnReturnPresent = requireElement<HTMLButtonElement>('btn-return-present');
  const btnEndTurn = requireElement<HTMLButtonElement>('btn-end-turn');

  // Ripple banner
  const rippleBanner = requireElement<HTMLElement>('ripple-banner');
  const rippleText = requireElement<HTMLElement>('ripple-text');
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
  let selectedNodeId: string | null = 'hegemony_home';
  let hoveredNodeId: string | null = null;
  let dispatchSelection = new Set<string>();
  let interventionUnitSelection = new Set<string>();
  let lastActionFeedback: string | null = null;
  let lastRipple: TimelineRippleSummary | null = null;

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

  function getDisplayedStrategicState(): StrategicState {
    const currentTurn = engine.getCurrentTurn();
    if (viewedTurn >= currentTurn) {
      return engine.getPresentState();
    }
    const rec = engine.getTurnRecord(viewedTurn);
    return rec ? rec.startSnapshot : engine.getPresentState();
  }

  function getPresentPlayerUnitsByNode(): Array<{
    nodeId: string;
    nodeName: string;
    units: UnitInstance[];
  }> {
    const present = engine.getPresentState();
    const groups: Array<{
      nodeId: string;
      nodeName: string;
      units: UnitInstance[];
    }> = [];
    for (const nodeId of present.nodeOrder) {
      const node = present.nodes[nodeId];
      if (!node || node.owner !== 'player') continue;
      const units = node.fleet.filter((u) => u.owner === 'player');
      if (units.length > 0) {
        groups.push({ nodeId: node.id, nodeName: node.name, units });
      }
    }
    return groups;
  }

  function pruneSelections(): void {
    const present = engine.getPresentState();
    const presentUnitIds = new Set<string>();
    for (const nodeId of present.nodeOrder) {
      const node = present.nodes[nodeId];
      if (!node || node.owner !== 'player') continue;
      for (const unit of node.fleet) {
        if (unit.owner === 'player') {
          presentUnitIds.add(unit.id);
        }
      }
    }
    for (const id of [...interventionUnitSelection]) {
      if (!presentUnitIds.has(id)) {
        interventionUnitSelection.delete(id);
      }
    }

    const selectedNode = selectedNodeId ? present.nodes[selectedNodeId] : undefined;
    const nodeUnitIds = new Set(
      selectedNode && selectedNode.owner === 'player'
        ? selectedNode.fleet.map((u) => u.id)
        : [],
    );
    for (const id of [...dispatchSelection]) {
      if (!nodeUnitIds.has(id)) {
        dispatchSelection.delete(id);
      }
    }
  }

  function formatRippleText(ripple: TimelineRippleSummary): string {
    const flippedNames = ripple.nodeDiffs
      .filter((d) => d.ownershipFlipped)
      .map(
        (d) =>
          `${d.nodeName} (${formatOwner(d.ownerBefore)} T${d.tierBefore} → ${formatOwner(d.ownerAfter)} T${d.tierAfter})`,
      );
    const flipSummary =
      flippedNames.length > 0
        ? `Flipped: ${flippedNames.join(', ')}`
        : 'No node ownership flipped';
    return `Timeline Rewritten (Turn ${ripple.targetTurn} → Turn ${ripple.presentTurn}): ${flipSummary} | Alloy ${formatSigned(ripple.alloyDelta)} | Chrono ${formatSigned(ripple.chronoDelta)}`;
  }

  function renderStrategicMapOnly(): void {
    const displayed = getDisplayedStrategicState();
    const viewMode = getViewMode();
    const eligibleTargets: EligibleInterventionTarget[] =
      viewMode === 'past_mutable'
        ? engine.getEligibleInterventionTargets(viewedTurn)
        : [];
    const flippedNodeIds = new Set<string>(
      viewMode === 'present' && lastRipple ? lastRipple.flippedNodeIds : [],
    );

    renderStrategicCanvas(strategicCanvas, displayed, {
      viewMode,
      presentTurn: engine.getCurrentTurn(),
      selectedNodeId,
      hoveredNodeId,
      eligibleTargets,
      flippedNodeIds,
    });
  }

  function renderTopHud(): void {
    const present = engine.getPresentState();
    const income = sumIncome(present);
    const viewMode = getViewMode();

    if (viewMode === 'present') {
      hudEra.textContent = `PRESENT — TURN ${present.turn}`;
      hudEra.dataset.mode = 'present';
      btnReturnPresent.hidden = true;
      btnEndTurn.disabled = false;
    } else if (viewMode === 'past_mutable') {
      const turnsBack = present.turn - viewedTurn;
      hudEra.textContent = `PAST: TURN ${viewedTurn} (-${turnsBack}T, READ-ONLY)`;
      hudEra.dataset.mode = 'past_mutable';
      btnReturnPresent.hidden = false;
      btnEndTurn.disabled = true;
    } else {
      hudEra.textContent = `CRYSTALLIZED: TURN ${viewedTurn} (LOCKED)`;
      hudEra.dataset.mode = 'past_crystallized';
      btnReturnPresent.hidden = false;
      btnEndTurn.disabled = true;
    }

    hudAlloy.textContent = `Alloy: ${present.alloy} (+${income.alloy}/t)`;
    hudChrono.textContent = `Chrono-Charge: ${present.chronoCharge} (+${income.chrono}/t)`;

    if (lastRipple && viewMode === 'present') {
      rippleBanner.hidden = false;
      rippleText.textContent = formatRippleText(lastRipple);
    } else {
      rippleBanner.hidden = true;
    }
  }

  function renderNodeQuickStrip(): void {
    const displayed = getDisplayedStrategicState();
    const viewMode = getViewMode();
    const eligibleMap = new Map<string, EligibleInterventionTarget>();
    if (viewMode === 'past_mutable') {
      for (const t of engine.getEligibleInterventionTargets(viewedTurn)) {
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

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'node-chip';
      btn.dataset.nodeId = node.id;
      btn.dataset.owner = node.owner;
      btn.dataset.active = String(selectedNodeId === node.id);

      const tags: string[] = [`T${node.defenseTier}`, `${node.fleet.length}u`];
      if (flippedSet.has(node.id)) {
        btn.dataset.flipped = 'true';
        tags.push('FLIPPED');
      } else if (eligibleMap.has(node.id)) {
        btn.dataset.eligible = 'true';
        tags.push(
          eligibleMap.get(node.id)!.hasHistoricalBattle ? 'BATTLE' : 'TARGET',
        );
      }

      btn.textContent = `${node.name} (${tags.join(' · ')})`;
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
    const horizon = engine.getConfig().eventHorizonTurns;
    const records = engine.getAllTurnRecords();

    const crystallizedTurns = records
      .filter((r) => r.crystallized)
      .map((r) => r.turn);
    const mutableTurns = records
      .filter((r) => r.turn < currentTurn && !r.crystallized)
      .map((r) => r.turn);

    const mutableLabel =
      mutableTurns.length > 0
        ? `T${mutableTurns[0]}–T${mutableTurns[mutableTurns.length - 1]}`
        : 'none yet';
    const crystLabel =
      crystallizedTurns.length > 0
        ? `T${crystallizedTurns[0]}–T${crystallizedTurns[crystallizedTurns.length - 1]}`
        : 'none';
    timelineSummary.textContent = `Horizon (${horizon}T): Mutable [${mutableLabel}] | Crystallized [${crystLabel}] | Present [T${currentTurn}]`;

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

      const zone =
        rec.turn === currentTurn
          ? 'present'
          : rec.crystallized
            ? 'crystallized'
            : 'mutable';
      btn.dataset.zone = zone;

      let marker = '';
      if (rec.interventions.length > 0) {
        marker = ' *';
      } else if (rec.battles.length > 0) {
        marker = ' !';
      }
      btn.textContent =
        rec.turn === currentTurn ? `T${rec.turn} NOW` : `T${rec.turn}${marker}`;
      btn.title =
        zone === 'present'
          ? `Turn ${rec.turn} (Present)`
          : zone === 'crystallized'
            ? `Turn ${rec.turn} (Crystallized — permanently locked)`
            : `Turn ${rec.turn} (${currentTurn - rec.turn} turns back — mutable)`;

      btn.addEventListener('click', () => {
        setViewedTurn(rec.turn);
      });
      timelineTurns.appendChild(btn);
    }
  }

  function renderPresentInspector(
    node: StrategicNodeState,
    presentState: StrategicState,
  ): void {
    const config = engine.getConfig();
    const staticPower = config.defenseTierPower[node.defenseTier];

    const stats = document.createElement('div');
    stats.className = 'inspector-meta';
    stats.textContent = `Owner: ${formatOwner(node.owner)} | Defense Tier ${node.defenseTier} (Static Power ${staticPower}) | Income: +${node.alloyIncome}A / +${node.chronoIncome}C`;
    inspectorContent.appendChild(stats);

    // Stationed fleet list
    const fleetHeader = document.createElement('h3');
    fleetHeader.textContent = `Stationed Fleet (${node.fleet.length})`;
    inspectorContent.appendChild(fleetHeader);

    if (node.fleet.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'muted';
      empty.textContent = 'No ships stationed at this node.';
      inspectorContent.appendChild(empty);
    } else {
      const list = document.createElement('div');
      list.className = 'unit-list';
      for (const unit of node.fleet) {
        const row = document.createElement('label');
        row.className = 'unit-row';
        if (node.owner === 'player') {
          const cb = document.createElement('input');
          cb.type = 'checkbox';
          cb.checked = dispatchSelection.has(unit.id);
          cb.addEventListener('change', () => {
            if (cb.checked) {
              dispatchSelection.add(unit.id);
            } else {
              dispatchSelection.delete(unit.id);
            }
            renderInspector();
          });
          row.appendChild(cb);
        }
        const span = document.createElement('span');
        const projTag =
          unit.projectedFromTurn !== undefined
            ? ` [from T${unit.projectedFromTurn}]`
            : '';
        span.textContent = `${formatArchetypeShort(unit.archetype)} (${unit.id}) — Pwr ${unit.power}, Mass ${unit.mass}${projTag}`;
        row.appendChild(span);
        list.appendChild(row);
      }
      inspectorContent.appendChild(list);
    }

    if (node.owner === 'player') {
      // Production buttons
      const prodHeader = document.createElement('h3');
      prodHeader.textContent = 'Produce Units (Present)';
      inspectorContent.appendChild(prodHeader);

      const prodRow = document.createElement('div');
      prodRow.className = 'action-row';
      const buildable: UnitArchetypeId[] = ['frigate', 'cruiser', 'dreadnought'];
      for (const archetypeId of buildable) {
        const arch = config.unitArchetypes[archetypeId];
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.dataset.produce = archetypeId;
        btn.disabled = presentState.alloy < arch.alloyCost;
        btn.textContent = `+ ${formatArchetypeShort(archetypeId)} (${arch.alloyCost}A · M${arch.mass})`;
        btn.addEventListener('click', () => {
          const res = engine.produceUnit(node.id, archetypeId);
          lastActionFeedback = res.ok
            ? `Built ${arch.name} (${res.unit.id}) at ${node.name}.`
            : res.message;
          renderStrategicUi();
        });
        prodRow.appendChild(btn);
      }
      inspectorContent.appendChild(prodRow);

      // Conventional fleet dispatch
      const dispatchHeader = document.createElement('h3');
      dispatchHeader.textContent = 'Dispatch Selected Fleet (Adjacent)';
      inspectorContent.appendChild(dispatchHeader);

      const dispatchRow = document.createElement('div');
      dispatchRow.className = 'action-row';
      for (const neighborId of node.neighbors) {
        const neighbor = presentState.nodes[neighborId];
        if (!neighbor) continue;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.disabled = dispatchSelection.size === 0;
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

      // Show pending attacks if any
      if (presentState.pendingAttacks.length > 0) {
        const pendingHeader = document.createElement('h3');
        pendingHeader.textContent = 'Pending Attacks (Resolves on End Turn)';
        inspectorContent.appendChild(pendingHeader);
        for (const atk of presentState.pendingAttacks) {
          const toName =
            presentState.nodes[atk.targetNodeId]?.name ?? atk.targetNodeId;
          const p = document.createElement('p');
          p.className = 'muted';
          p.textContent = `${atk.units.length} unit(s) attacking ${toName}`;
          inspectorContent.appendChild(p);
        }
      }
    } else if (node.owner === 'minor') {
      const note = document.createElement('p');
      note.className = 'callout';
      note.textContent =
        'Chronally blind Minor Faction: upgrades +1 Defense Tier every 2 turns (up to Tier 4). Scrub the timeline bar below to strike an earlier, weaker turn!';
      inspectorContent.appendChild(note);
    }
  }

  function renderPastInspector(node: StrategicNodeState): void {
    const present = engine.getPresentState();
    const presentNode = present.nodes[node.id];
    const config = engine.getConfig();
    const record = engine.getTurnRecord(viewedTurn);
    const viewMode = getViewMode();
    const turnsBack = present.turn - viewedTurn;

    const meta = document.createElement('div');
    meta.className = 'inspector-meta';
    meta.textContent = `Turn ${viewedTurn} Snapshot (Read-Only): ${formatOwner(node.owner)} | Tier ${node.defenseTier} (Static Power ${config.defenseTierPower[node.defenseTier]}) | Garrison: ${node.fleet.length}`;
    inspectorContent.appendChild(meta);

    if (presentNode) {
      const compare = document.createElement('p');
      compare.className = 'muted';
      compare.textContent = `In Present (Turn ${present.turn}): ${formatOwner(presentNode.owner)}, Defense Tier ${presentNode.defenseTier}, Fleet ${presentNode.fleet.length}.`;
      inspectorContent.appendChild(compare);
    }

    // Historical battle records at this node on viewedTurn
    const nodeBattles =
      record?.battles.filter((b) => b.nodeId === node.id) ?? [];
    if (nodeBattles.length > 0) {
      const bh = document.createElement('h3');
      bh.textContent = `Historical Battle Log (Turn ${viewedTurn})`;
      inspectorContent.appendChild(bh);
      for (const b of nodeBattles) {
        const bp = document.createElement('p');
        bp.className = 'muted';
        bp.textContent = `Winner: ${formatOwner(b.winner)} | Attackers: ${b.attackerUnits.length} orig + ${b.injectedUnits.length} injected vs. T${b.defenderTierBefore} + ${b.defenderUnits.length} garrison`;
        inspectorContent.appendChild(bp);
      }
    }

    if (viewMode === 'past_crystallized') {
      const locked = document.createElement('p');
      locked.className = 'callout callout-locked';
      locked.textContent = `Turn ${viewedTurn} is ${turnsBack} turns in the past (beyond the ${config.eventHorizonTurns}-turn event horizon) and has permanently crystallized.`;
      inspectorContent.appendChild(locked);
      return;
    }

    // Mutable past turn
    const eligibleTargets = engine.getEligibleInterventionTargets(viewedTurn);
    const eligibleInfo = eligibleTargets.find((t) => t.nodeId === node.id);

    if (!eligibleInfo) {
      const msg = document.createElement('p');
      msg.className = 'muted';
      msg.textContent =
        'This node was already player-owned on this turn. Select a highlighted Minor Faction, Neutral, or Battle Site node to intervene.';
      inspectorContent.appendChild(msg);
      return;
    }

    // Intervene in Past flow
    const box = document.createElement('section');
    box.className = 'intervention-box';
    box.setAttribute('aria-label', 'Intervene in Past');

    const title = document.createElement('h3');
    title.textContent = `Intervene in Past — ${node.name} (Turn ${viewedTurn})`;
    box.appendChild(title);

    const deploymentSummary = document.createElement('p');
    deploymentSummary.className = 'muted';
    const origAttackersCount =
      record?.commands
        .filter(
          (c) => c.type === 'dispatch_fleet' && c.toNodeId === node.id,
        )
        .reduce((acc, c) => acc + (c.type === 'dispatch_fleet' ? c.unitIds.length : 0), 0) ?? 0;
    deploymentSummary.textContent = `Locked Turn ${viewedTurn} Forces: ${origAttackersCount} original attacker(s) vs. ${node.defenseTier} Turret(s) + ${node.fleet.length} garrison ship(s).`;
    box.appendChild(deploymentSummary);

    // Select Present Fleet units
    const fleetHeader = document.createElement('div');
    fleetHeader.className = 'intervention-fleet-header';
    const fleetLabel = document.createElement('strong');
    fleetLabel.textContent = `Select Present Strike Force (Turn ${present.turn}):`;
    fleetHeader.appendChild(fleetLabel);

    const presentGroups = getPresentPlayerUnitsByNode();
    const allPresentUnitIds = presentGroups.flatMap((g) =>
      g.units.map((u) => u.id),
    );

    const selectAllBtn = document.createElement('button');
    selectAllBtn.type = 'button';
    selectAllBtn.id = 'btn-intervention-select-all';
    selectAllBtn.className = 'btn-small';
    selectAllBtn.textContent =
      interventionUnitSelection.size === allPresentUnitIds.length &&
      allPresentUnitIds.length > 0
        ? 'Clear'
        : 'Select All';
    selectAllBtn.addEventListener('click', () => {
      if (
        interventionUnitSelection.size === allPresentUnitIds.length &&
        allPresentUnitIds.length > 0
      ) {
        interventionUnitSelection.clear();
      } else {
        interventionUnitSelection = new Set(allPresentUnitIds);
      }
      renderInspector();
    });
    fleetHeader.appendChild(selectAllBtn);
    box.appendChild(fleetHeader);

    if (presentGroups.length === 0) {
      const none = document.createElement('p');
      none.className = 'error-text';
      none.textContent =
        'No player units available in the Present. Return to Present to produce units.';
      box.appendChild(none);
    } else {
      const list = document.createElement('div');
      list.className = 'unit-list';
      for (const group of presentGroups) {
        const groupTitle = document.createElement('div');
        groupTitle.className = 'unit-group-title';
        groupTitle.textContent = `${group.nodeName} (Present)`;
        list.appendChild(groupTitle);

        for (const unit of group.units) {
          const row = document.createElement('label');
          row.className = 'unit-row';
          const cb = document.createElement('input');
          cb.type = 'checkbox';
          cb.dataset.unitId = unit.id;
          cb.checked = interventionUnitSelection.has(unit.id);
          cb.addEventListener('change', () => {
            if (cb.checked) {
              interventionUnitSelection.add(unit.id);
            } else {
              interventionUnitSelection.delete(unit.id);
            }
            renderInspector();
          });
          row.appendChild(cb);

          const text = document.createElement('span');
          text.textContent = `${formatArchetypeShort(unit.archetype)} (${unit.id}) — Mass ${unit.mass}, Pwr ${unit.power}`;
          row.appendChild(text);
          list.appendChild(row);
        }
      }
      box.appendChild(list);
    }

    // Chrono-Charge Cost Preview
    const selectedIds = [...interventionUnitSelection];
    const costPreview = document.createElement('div');
    costPreview.id = 'intervention-cost-preview';
    costPreview.className = 'cost-preview';

    let canLaunch = false;
    if (selectedIds.length === 0) {
      costPreview.textContent = `Chrono-Charge Cost: select present units (Rate: ${config.chronoCostPerMassPerTurn} × mass × ${turnsBack} turns back)`;
    } else {
      const costRes = engine.calculateInterventionCost(viewedTurn, selectedIds);
      if (!costRes.ok) {
        costPreview.classList.add('error-text');
        costPreview.textContent = costRes.message;
      } else {
        const affordable = present.chronoCharge >= costRes.chronoCost;
        costPreview.textContent = `Chrono-Charge Cost: ${costRes.chronoCost} (Mass ${costRes.totalMass} × ${costRes.turnsBack} turns × ${config.chronoCostPerMassPerTurn}) | Available: ${present.chronoCharge}`;
        if (!affordable) {
          costPreview.classList.add('error-text');
        } else {
          canLaunch = true;
        }
      }
    }
    box.appendChild(costPreview);

    const launchBtn = document.createElement('button');
    launchBtn.type = 'button';
    launchBtn.id = 'btn-launch-intervention';
    launchBtn.className = 'btn-primary';
    launchBtn.disabled = !canLaunch;
    launchBtn.textContent = `Launch Intervention Battle (Turn ${viewedTurn})`;
    launchBtn.addEventListener('click', () => {
      launchInterventionBattle(viewedTurn, node.id, [...interventionUnitSelection]);
    });
    box.appendChild(launchBtn);

    inspectorContent.appendChild(box);
  }

  function renderInspector(): void {
    pruneSelections();
    const displayed = getDisplayedStrategicState();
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

    if (getViewMode() === 'present') {
      renderPresentInspector(node, displayed);
    } else {
      renderPastInspector(node);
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
    lastActionFeedback = null;
    // When scrubbing into the mutable past, if the currently selected node is player-owned,
    // auto-focus the first eligible minor/battle node so the Intervene flow is immediately visible.
    if (getViewMode() === 'past_mutable') {
      const eligible = engine.getEligibleInterventionTargets(viewedTurn);
      if (
        eligible.length > 0 &&
        (!selectedNodeId || !eligible.some((e) => e.nodeId === selectedNodeId))
      ) {
        const preferred =
          eligible.find((e) => e.hasHistoricalBattle) ??
          eligible.find((e) => e.owner === 'minor') ??
          eligible[0]!;
        selectedNodeId = preferred.nodeId;
      }
    }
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

    const beforePresent = engine.getPresentState();
    const override = buildTacticalOutcomeOverride(
      session.prepared,
      session.state.outcome,
    );

    const res = engine.intervene({
      targetTurn: session.prepared.targetTurn,
      targetNodeId: session.prepared.targetNodeId,
      unitIds: session.prepared.consumedUnitIds,
      tacticalOutcome: override,
    });

    if (!res.ok) {
      session.commitError = res.message;
      return;
    }

    const ripple = computeTimelineRipple(
      beforePresent,
      res.presentState,
      session.prepared.targetTurn,
      session.prepared.targetNodeId,
    );
    session.ripple = ripple;
    lastRipple = ripple;
    interventionUnitSelection.clear();
  }

  function updateTacticalHud(): void {
    if (!activeBattle || !tacticalInput) return;
    const { state, prepared } = activeBattle;
    const selectedIds = tacticalInput.getSelectedUnitIds();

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

    tacticalTitle.textContent = `${state.label} | Projected from Turn ${prepared.executedAtTurn} (-${prepared.chronoCost} Chrono)`;
    tacticalTime.textContent = `t = ${(state.tick / state.tickRate).toFixed(1)}s (tick ${state.tick})`;
    tacticalSelected.textContent =
      injectedSelected > 0
        ? `Selected: ${selectedIds.size} (${injectedSelected} injected)`
        : `Selected: ${selectedIds.size}`;
    tacticalCounts.textContent = `Player: ${playerAlive} | Enemy: ${enemyAlive}`;
    btnTacticalAttackMove.dataset.active = String(
      tacticalInput.isAttackMoveMode(),
    );

    if (state.status === 'finished' && state.outcome) {
      btnTacticalAbort.hidden = true;
      tacticalOutcomeBanner.hidden = false;
      tacticalOutcomeBanner.dataset.winner = state.outcome.winner;
      const secs = (state.outcome.durationTicks / state.tickRate).toFixed(1);
      tacticalOutcomeWinner.textContent =
        state.outcome.winner === 'player'
          ? `PLAYER VICTORY (${secs}s) — TIMELINE REWRITTEN`
          : `ENEMY VICTORY — INTERVENTION FAILED (${secs}s)`;

      const survivors = state.outcome.survivingUnitIds;
      tacticalOutcomeSurvivors.textContent =
        survivors.length > 0
          ? `Surviving units: ${survivors.join(', ')}`
          : 'Surviving units: none';

      if (activeBattle.commitError) {
        tacticalOutcomeRipple.textContent = `Propagation error: ${activeBattle.commitError}`;
      } else if (activeBattle.ripple) {
        tacticalOutcomeRipple.textContent = formatRippleText(activeBattle.ripple);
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

  function launchInterventionBattle(
    targetTurn: number,
    targetNodeId: string,
    unitIds: string[],
  ): void {
    const prep = engine.prepareIntervention({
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

    stopTacticalLoop();
    activeBattle = {
      prepared: prep,
      state: tacticalState,
      committed: false,
      ripple: null,
      commitError: null,
    };

    if (tacticalState.status === 'finished') {
      commitFinishedBattle(activeBattle);
    }

    tacticalInput = createTacticalInputController(tacticalCanvas, {
      getState: () => activeBattle!.state,
      onUiStateChange: () => updateTacticalHud(),
    });
    // Pre-select all friendly units (original + injected) for immediate RTS command.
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

  function exitTacticalToPresent(focusNodeId?: string): void {
    stopTacticalLoop();
    activeBattle = null;
    mode = 'strategic';
    tacticalView.hidden = true;
    strategicView.hidden = false;
    viewedTurn = engine.getCurrentTurn();
    if (focusNodeId) {
      selectedNodeId = focusNodeId;
    }
    lastActionFeedback = null;
    renderStrategicUi();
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
    engine.advanceTurn();
    viewedTurn = engine.getCurrentTurn();
    dispatchSelection.clear();
    lastRipple = null;
    lastActionFeedback = `Advanced to Turn ${viewedTurn}.`;
    renderStrategicUi();
  });

  btnReturnPresent.addEventListener('click', () => {
    setViewedTurn(engine.getCurrentTurn());
  });

  btnDismissRipple.addEventListener('click', () => {
    lastRipple = null;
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
    exitTacticalToPresent();
  });

  btnReturnStrategic.addEventListener('click', () => {
    const focusId = activeBattle?.prepared.targetNodeId;
    exitTacticalToPresent(focusId);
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
