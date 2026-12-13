# Time Game

A greybox prototype of a **temporal grand-strategy / 2D isometric RTS hybrid** (V2 "Find the Fun" release). On the turn-based galactic map you build up systems, manage fleets, and push through fog of war while also fighting across a rolling mutable window of past turns. Changes propagate forward as finite-speed **Time Waves**, and every player-involved clash resolves between turns—with an option to **Auto-Resolve** or **Fight Tactically** in real-time 2D isometric space combat.

See [`docs/design_anchor.md`](docs/design_anchor.md) for the design source of truth, [`docs/roadmap_find_the_fun.md`](docs/roadmap_find_the_fun.md) for milestone tracking, and [`AGENTS.md`](AGENTS.md) for architectural guardrails.

> **Greybox Status:** Procedural Canvas 2D geometry, isometric silhouettes, and layered vector damage VFX only; there are no external art assets, audio, or polished menus.

## Core V2 Systems

### Strategic Layer (Turn-Based Galactic Map)
- **Metal & Crystal Economy + Present-Baseline Chronium:** Owned systems generate **Metal** and **Crystal** for ships and infrastructure, while **Chronium** accrues at a steady Present-only empire baseline (`+5/turn`, boostable late-game via Chronium Resonators).
- **Unified 1-Slot FIFO Production Queue:** Each owned system builds ships or planetary structures (`Metal Extractor`, `Crystal Refinery`, `Orbital Defense Grid`, `Time Gate`, `Chronoscope`, `Chronium Resonator`) one job at a time—paid upfront, 100% refunded on cancel, and subject to capture rules.
- **1-Hop Strategic Fog of War & Historical Intel Snapshots:** Non-adjacent enemy systems mask their active fleets and queues (`? (T#)`), and scrubbing backward strictly displays what the player knew on `T-k`.
- **Persistent Attrition & Passive Repair:** Surviving ships retain `hpRatio` and orbital defenses track surviving turrets back to the strategic map, repairing passively (`+35%` hull / `+1` turret per turn) while stationed at uncontested friendly systems.
- **Civilization-Style Turn Prompts:** The primary turn button cycles through idle shipyards (`NEXT IDLE SYSTEM`) and unmoved fleets (`NEXT READY FLEET`) before ending the turn, with per-turn `Skip Production`, `Hold / Guard Fleet`, and `Force End Turn` options.
- **Between-Turn Resolution & Present-Anchored Capitals:** Double-blind combat + head-on hyperlane edge interceptions resolve between turns. Major Homeworlds can only be captured in the Present; losing your Present Homeworld while a Time Wave is already in flight enters **Contested Collapse** (`wave_grace`), giving that in-flight wave one chance to restore the capital.

### Time Travel, Time Gates & Time Sickness
- **Mutable Window & Finite-Speed Time Waves:** Inspect and edit history within your rolling **Temporal Reach** (`8` turns baseline, expandable to `12` via `Chronoscope`) using **Dual-Resource Costing** (local `T-k` Metal/Crystal/units + Present Chronium, scaled by depth, magnitude, and **Chronal Scars**). Past interventions spawn **Time Waves** advancing `+3` historical turns per round against `+1` Present turn (`+2` net catch-up).
- **Time-Gate Projection (`0`-Hop + Arrival Recovery):** Building a mid-game **Time Gate** unlocks projecting Present units strictly backward at their current node (`0` spatial hops, including friendly Homeworlds) with 1-turn **Jump Arrival Recovery** before marching across hyperlanes, as well as generalized **Forward Unit Recall** between past and future Time Gates.
- **Taxed Backward Resource Transfers:** Ship Metal and Crystal into past turns at a Chronium cost plus a `35%` transit tax to fund emergency historical builds without compounding economy exploits.
- **Coexisting Self-Copies & Non-Destructive Paradoxes:** Past and projected future copies of the same ship (`lineageRootId`, badged `TWIN`) fight side-by-side. Anachronistic ships suffer **Chronal Drift** (`-10%/turn` outside Time Gates, up to `-40%`), and Grandfather Paradoxes mark survivors **Chronally Unmoored** (`-35%` power + jump lock, curable at a controlled Time Gate) instead of deleting them.

### Factions
- **The Hegemony:** Angular wedge hulls, deep-time cost efficiency, and **Chronal Anchors** (`-25%` Chronium cost on anchored hubs).
- **The Vanguard:** Sail-inspired strike hulls, cheap `1–3` turn tactical rewrites, and **Temporal Debt** (borrow future elite ships on a strict `3`-turn repayment timer or suffer Chronium wipe + Paradox Stun).
- **The Directorate (Rival AI):** Expands between turns, constructs Metal/Crystal extractors and orbital defenses, and pushes Crystal-gated Cruiser/Dreadnought fleets.
- **Minor Factions:** Chronally blind worlds that fortify toward Tier 4 defenses if left unchecked.

### 2D Isometric Tactical Space Battles
- **60Hz Direct-Fire Combat & Multi-Hardpoints:** Real-time skirmishes on a **2:1 isometric** grid with zero mid-battle scrubbing. Cruisers and capitals carry destructible hardpoints (`Shields`, `Weapons`, `Engines`) and fight using three direct-fire weapon classes (`Laser`, `Plasma`, `Torpedo`).
- **Obstacle LOS Fog of War & Procedural Damage VFX:** Nebula/asteroid obstacles block line of sight (`sightRange` + brief muzzle reveal upon firing). Ships render shield ovals, hull scars (`<65%` HP), electrical arcs and venting plumes (`<35%` HP), engine-cripple drift markers, and broken hardpoint X-pips.
- **Full Player Agency:** Directly command all original, time-injected, and `TWIN` friendly units on the field.

## Getting Started

Requires [Node.js](https://nodejs.org/) 18+.

```bash
npm install
npm run dev      # start the Vite dev server
```

> **Windows PowerShell note:** If PowerShell execution policy blocks `npm.ps1`, invoke `npm.cmd` directly (with Node in `PATH`):
> ```powershell
> & "C:\Program Files\nodejs\npm.cmd" run dev
> ```

Other scripts:

```bash
npm test         # run the Vitest suite (headless strategic, tactical, and bridge tests)
npm run build    # type-check (tsc --noEmit) and produce a production bundle in dist/
```

## Controls

### Strategic Map
| Input / Control | Action |
| --- | --- |
| Click node | Inspect system (ship/structure build queue, garrison, intel, Time Gate & transfer actions) |
| Primary Turn Button | Cycle `NEXT IDLE SYSTEM` → `NEXT READY FLEET` → `END TURN` (`Force End Turn` available alongside) |
| Timeline Scrubber (`T#`) | Scrub between `Present`, `Mutable Past`, and `Crystallized` historical intel snapshots |
| Mutable Past Controls | Issue/cancel historical builds & moves, ship taxed Metal/Crystal backward, `0`-hop jump from a Present `Time Gate`, or forward-recall stationed fleets between `Time Gate`s |

### Tactical Battles (2:1 Isometric Canvas)
| Input | Action |
| --- | --- |
| Left-click / drag box | Select units in screen space (`Shift` to add/toggle) |
| Right-click space | Move selected fleet |
| Right-click visible enemy hull | Focus-fire target ship |
| Right-click enemy hardpoint pip (`[S]`/`[W]`/`[E]`) | Focus-fire specific subsystem (`Shields`, `Weapons`, `Engines`) |
| `A` + left-click, or `Shift` + right-click | Attack-move |
| `Esc` | Cancel Attack-Move mode or clear selection |

## Project Layout

| Path | Contents |
| --- | --- |
| [`src/sim/strategic/`](src/sim/strategic/engine.ts) | Headless deterministic strategic 4X engine, timeline wave propagation, fog/intel snapshots, Rival & Minor AI, strategic-tactical bridge |
| [`src/sim/tactical/`](src/sim/tactical/engine.ts) | Headless deterministic 60Hz tactical RTS simulation, destructible hardpoints, direct-fire projectiles, LOS visibility |
| [`src/sim/rng.ts`](src/sim/rng.ts) | Seeded PRNG + `(matchSeed, turn, scope)` spatial-temporal locality hashing |
| [`src/render/`](src/render/strategicCanvas.ts) | Canvas renderers ([`strategicCanvas.ts`](src/render/strategicCanvas.ts), [`tacticalCanvas.ts`](src/render/tacticalCanvas.ts)) and 2:1 isometric projection ([`isoProjection.ts`](src/render/isoProjection.ts)) |
| [`src/input/`](src/input/tacticalInput.ts) | Strategic node selection & isometric tactical unit/hardpoint input handling |
| [`src/ui/`](src/ui/gameApp.ts) | Main game HUD/prompts ([`gameApp.ts`](src/ui/gameApp.ts)) and standalone tactical debug harness ([`tacticalDebugApp.ts`](src/ui/tacticalDebugApp.ts)) |
| [`data/`](data/strategicConfig.ts) | Static stats, structures, ship/hardpoint definitions (`units.json`), strategic topology, and scenarios |
| [`tests/`](tests/v2_full_integration.test.ts) | 14 Vitest test files covering strategic timeline waves, V2 economy/structures/intel/attrition, hardpoints/LOS, and end-to-end integration |
| [`docs/`](docs/design_anchor.md) | V2 design source of truth ([`design_anchor.md`](docs/design_anchor.md)) and milestone tracker ([`roadmap_find_the_fun.md`](docs/roadmap_find_the_fun.md)) |

## License

No license has been specified yet. All rights reserved by the author until one is added.
