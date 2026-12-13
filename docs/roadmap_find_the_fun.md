# "Find the Fun" Roadmap (Greybox Validation)

This document records the locked Phase 1–5 plan and design calls grounded in `docs/design_anchor.md`.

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

## Phase 4: Fluid Editable Timeline & Discrete-Turn Time Waves (Current)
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
