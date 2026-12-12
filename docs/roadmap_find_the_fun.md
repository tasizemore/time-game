# "Find the Fun" Roadmap (Greybox Validation)

This document records the locked Phase 1–4 plan and design calls grounded in `docs/design_anchor.md`.

## Phase 1: Present-Day Strategic Pressure (Current)
- **M1.1 — Fleet Movement Friction & Multi-Turn Production Queues:**
  - 1 graph hop per unit per turn (`movedThisTurn`).
  - 1 FIFO production queue per owned node (max 3 slots), paid upfront, 100% Alloy refund on cancel, queue cleared on node capture.
  - Baseline build durations: `militia` 1T, `frigate` 1T, `cruiser` 2T, `dreadnought` 3T.
- **M1.2 — Multi-Faction Combat, 9-Node Map & Win/Loss:**
  - `'rival'` faction added to `FactionId`; symmetrical 9-node strategic graph (`hegemony_home` vs. `rival_home`, contested `neutral_gamma` Chrono Nexus, frontier neutrals, and turtling Minor nodes).
  - Major Homeworlds (`isHomeworld: true`) are present-only targets (immune to past-turn temporal injections).
  - Match victory/defeat triggered on Homeworld capture or total faction elimination.
  - Universal **Auto-Resolve vs. Fight Tactically** prompt for all player-involved battles (including Player-as-Defender with static turrets).
- **M1.3 — Deterministic Aggressive Rival AI (`src/sim/strategic/rivalAi.ts`):**
  - Chronally blind Rival AI driven strictly by `StrategicState` + `SeededRng` so historical interventions naturally alter Rival downstream decisions on replay.
- **M1.4 — Strategic Pressure UI & Canvas Wiring:**
  - Rival orange diamond nodes, production queue UI, moved-unit tags, Pending Battle choice panel, and Victory/Defeat + New Match reset.

## Phase 2: Temporal Tension & Legibility
- **M2.1 — Downstream Causal Propagation & Conflict Rules:**
  - Replace all-or-nothing `CAUSAL_PARADOX` aborts with deterministic downstream command pruning (`CausalDisruption` events).
  - **Pre-jump Ripple Forecast:** Dry-run auto-resolve warning before committing an intervention if downstream player battles worsen.
  - **Pause on Altered Player Battles:** Unchanged downstream battles keep cached outcomes; AI-only battles auto-resolve; altered/new player battles pause propagation for **Auto-Resolve vs. Fight Tactically**.
  - **Grandfather Paradox ("Chronally Unmoored"):** Erasing a departing strike force's origin applies `-35%` stats/power and blocks re-jumping rather than blocking the jump or RNG-deleting units; cured by holding 1 turn at a controlled Chrono Relay.
  - **Chronal Scars:** Repeat interventions on the same `(turn, node)` escalate Chrono cost (`2x`, `3x`, ...).
- **M2.2 — Structured Turn-by-Turn Ripple Trace & Chrono Scarcity Tuning:**
  - Low homeworld Chrono income; central Chrono Relays become primary contest points (~1–2 major interventions per 8-turn horizon).
- **M2.3 — Ripple Summary Panel & Scrubber Causal Markers (UI/Render).**

## Phase 3: Asymmetry Validation — The Vanguard (Temporal Debt)
- **M3.1 — Faction Profiles & Vanguard Roster:** High-speed, lower-HP, high-burst strike craft in `data/units.json` & `data/strategicConfig.ts`.
- **M3.2 — Temporal Debt Ledger & Dual Time Engagement:**
  - Vanguard keeps baseline 8-turn scrubber access (steeper depth scaling favoring nimble `1–3T` tactical rewrites).
  - Vanguard **Borrow from Future** spawns elite units immediately into the Present on a strict **3-turn Repayment Timer**.
  - **Default Penalty:** Repossess borrowed unit, wipe Chrono-Charge to `0` (`-50%` Chrono income for 2 turns), and apply a 1-turn Paradox Stun halting production at the summoning node.
- **M3.3 — Faction Switcher & Vanguard Debt HUD:** Inline greybox `Hegemony | Vanguard` selector + Active Debt Ledger.

## Phase 4: Playtest Gate
- Tune stats, build times, Chrono economy, and AI aggression in `data/` across full matches before scaling up to The Syndicate or visual polish.
