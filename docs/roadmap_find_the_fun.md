# "Find the Fun" Roadmap (Greybox Validation)

This document records the locked Phase 1–5 plan, completed V2 redesign, and playtest roadmap grounded in `docs/design_anchor.md`.

> Phases 1–4 established the original v1 causal foundation (`Alloy` / `Chrono-Charge` / static `Chrono Relay`s); **V2 Redesign (Completed)** below upgraded all layers to the current `docs/design_anchor.md` (v2) rules (`Metal` + `Crystal`, Present-baseline `Chronium`, buildable `Time Gate`s, Strategic/Tactical Fog of War, persistent attrition, and 2:1 isometric hardpoint combat).

## Phase 1: Present-Day Strategic Pressure (Completed)
- **M1.1 — Fleet Movement Friction & Multi-Turn Production Queues:** 1 graph hop/turn (`movedThisTurn`), 3-slot FIFO production queue per node, 100% refund on cancel, wiped on capture.
- **M1.2 — Multi-Faction Combat, 9-Node Map & Win/Loss:** `'rival'` Directorate faction, symmetric 9-node map, present-anchored Major Homeworlds, universal Auto-Resolve vs. Fight Tactically prompts, head-on hyperlane edge interceptions.
- **M1.3 — Deterministic Aggressive Rival AI (`src/sim/strategic/rivalAi.ts`).**
- **M1.4 — Strategic Pressure UI & Canvas Wiring.**

## Phase 2: Temporal Tension & Legibility (Completed)
- **M2.1 — Downstream Causal Propagation & Conflict Rules:** Deterministic command adaptation (`CausalDisruption`), pre-jump ripple forecasts, pause on altered player battles, **Chronally Unmoored** Grandfather Paradox debuff (`-35%`, Relay cure), and **Chronal Scars**.
- **M2.2 — Structured Turn-by-Turn Ripple Trace & Chrono Scarcity Tuning.**
- **M2.3 — Ripple Summary Panel & Scrubber Causal Markers.**

## Phase 3: Asymmetry Validation — The Vanguard (Completed)
- **M3.1 — Faction Profiles & Vanguard Diamond Roster.**
- **M3.2 — Temporal Debt Ledger (`borrowFromFuture` / `repayTemporalDebt`, 3-turn timer, default repossession + Chrono wipe + Paradox Stun).**
- **M3.3 — Faction Switcher & Vanguard Debt HUD.**

## Phase 4: Fluid Editable Timeline & Discrete-Turn Time Waves (Completed)
- **M4.1 — Spatial-Temporal RNG Locality & Upgradeable Horizon Reach:**
  - Hash RNG by `(matchSeed, turn, nodeId)` so untouched theaters stay causally isolated ("light-cone locality").
  - Split `maxCrystallizationHorizon` (snapshot retention cap) from `factionTemporalReach` (baseline `8T`, expandable via Relay Chronoscope upgrades).
- **M4.2 — Editable Mutable Past & Dual-Resource Costing:**
  - Unlock `produce_unit`, `cancel_production`, `dispatch_fleet`, `cancel_dispatch`, and `deploy_anchor` on any mutable past turn `T-k`, spending local `T-k` Alloy/units **plus** Present Chrono-Charge scaled by depth, action weight, and scars.
  - Optimistic wave-projected planning state (`getTurnPlanningState`) allows simultaneous multi-turn plotting (`T-5` + `T-3`) while validating downstream orders dynamically as waves sweep forward.
- **M4.3 — Discrete-Turn Time Waves, 0-Hop Vertical Chronoport, Jump Recovery, Chronal Drift & Temporal Last Stand:**
  - Physical backward jumps (`T-0 -> T-k`) enforce **Strict `0`-Hop Vertical Chronoporting (`originNode === targetNode`, including friendly Homeworlds while keeping enemy Homeworlds Present-only)** so time jumps never bypass spatial choke points.
  - Arriving jumpers enter **Jump Arrival Recovery (`movedThisTurn = true` on `T-k`)**: they defend or assault `targetNode` on `T-k` and can march outward across hyperlanes starting on `T-k+1`, naturally pushing offensive past maneuvers toward mid/late game while keeping defensive rewinds immediate.
  - Jumped ships vanish from `T-0` immediately and spawn a **Time Wave** (`+3` historical turns per End Turn vs. `+1` Present turn).
  - Anachronistic jumpers incur **Chronal Drift** (`-10%/turn` pre-origin outside Relays, capped `-40%`, buffered/cleared at Chrono Relays) and can **Recall Forward** to Present from a controlled past Chrono Relay (`T-k+1` onward).
  - Configurable `homeworldDefeatMode: 'wave_grace' | 'immediate'` (**Contested Collapse**: occupying a Present Homeworld locks out new time jumps/edits while granting already in-flight Time Waves one chance to reach Present and restore the capital).
- **M4.4 — Greybox Wave Crest & Editable-Past UI/Canvas Integration:**
  - Editable past node inspector, same-node `0`-hop chronoport filtering, Dual-Resource HUD indicators, Scrubber Wave Crest badges & ETAs, and Present ghost wave-impact markers.

## Phase 5: Playtest Gate & Future Temporal Rival AI
- Tune stats, wave speed, Chrono action weights, and Homeworld collapse mode across full matches.
- **Future — Temporal Rival AI & 4D Choke-Point Wards:** When Rival AI gains its own Chrono-Charge pool and Time Wave launches, pair it with active **Temporal Interdiction Wakes** (`+100%` Chrono Drag on Anchored/Warded front-line choke points) so both sides contest and harden choke points across time.

## V2 Redesign (Completed)
Aligned the greybox prototype with the v2 design anchor (`docs/design_anchor.md`) across Phases V2-1 through V2-6:
- **V2-1 — Dual Production Economy, Structures & Rival AI v2:** Replaced single-resource Alloy/node-Chrono with **Metal + Crystal** (`metalCost`/`crystalCost`), **Present-baseline Chronium** (`+5/turn` in Present), a unified 1-slot FIFO production queue per node for structures (`metal_extractor`, `crystal_refinery`, `orbital_defense`, `time_gate`, `chronoscope`, `chronium_spire`) and ships, capture-time stripping of fragile defenses/temporal structures while preserving extractors/refineries, and Rival AI v2 structure + Crystal-gated Cruiser/Dreadnought builds.
- **V2-2 — Chronium Action Suite v2 & Coexisting Self-Copies:** Gated `0`-hop backward unit jumps (`launchTemporalJump`) and forward unit recall (`projectUnitsForward`) behind built `time_gate` structures, added taxed backward resource transfers (`transferResourcesBackward`, 35% transit tax + Chronal Scars), and enabled **coexisting self-copies** (`getCoexistingTwinUnitIds`, `lineageRootId`) fighting side-by-side while preserving Chronally Unmoored survival on Grandfather Paradoxes.
- **V2-3 — Strategic Fog of War, Historical Intel & Persistent Attrition:** Added 1-hop Strategic Fog of War (`getNodeVisibility`, `getPlayerTurnView`) with per-turn historical `TurnIntelSnapshot` preservation when scrubbing past turns, plus persistent tactical `hpRatio` and `activeTurrets` attrition round-tripping with passive uncontested repair (`passiveShipRepairPerTurn: 0.35`, `+1` turret/turn).
- **V2-4 — Tactical Space Battles v2 (2:1 Isometric, Hardpoints, Direct-Fire & LOS Fog):** Added 2:1 isometric projection (`src/render/isoProjection.ts`), destructible capital-ship hardpoints (`hp_shields`, `hp_plasma`, `hp_torpedo`, `hp_laser`, `hp_engines`) with focus-fire (`targetHardpointId`), 3 direct-fire weapon classes (`laser`, `plasma`, `torpedo`), obstacle-occluded line-of-sight fog of war (`segmentIntersectsCircle` + shooter flash reveals), and full strategic-to-tactical bridging (`buildPresentTacticalBattleRecord`, `buildPresentTacticalOutcomeOverride`).
- **V2-5 — Greybox Silhouettes, Damage VFX & Civ-Style Turn Prompts:** Added procedural angular Hegemony & sail-inspired Vanguard greybox silhouettes and layered damage VFX (scarring, venting, arcing, fires, hardpoint breaks) in `src/render/tacticalCanvas.ts`, plus Civilization-style idle-system and ready-fleet per-turn prompts (`findNextTurnPrompt`, Skip Production / Hold Fleet) and Dual-Economy/Fog HUD wiring in `src/ui/gameApp.ts`.
- **V2-6 — Full V2 End-to-End Integration, Balance Audit & Doc Sync:** Added 10+ turn Hegemony & Vanguard campaign integration coverage on `DEFAULT_STRATEGIC_CONFIG` (`tests/v2_full_integration.test.ts`), verified `time_gate` Turn 4–6 timing and Chronium scarcity, and raised static `defense_turret` range (`210 -> 260` in `data/units.json`) so orbital fortresses always return fire against capital ships without tactical kiting stalls.

## Next Playtest Gate (Current)
- **Human Playtest Tuning (v2 Economy & Combat):** Playtest full matches to tune Metal/Crystal income curves, `time_gate` / `chronium_spire` pacing, 35% backward transfer tax, hardpoint TTK, and Civ-style turn prompt ergonomics before gating **Temporal Rival AI** (AI Chronium & Time Wave launches) and **The Syndicate** (3rd asymmetric faction).
