# Time Game

A greybox prototype of a **temporal grand-strategy / RTS hybrid**. On the strategic map you wage war across space *and* a rolling window of recent history. You can commit future forces to a past battle, then take direct command of the tactical fight and watch the rewritten outcome ripple forward to the present.

See [`docs/design_anchor.md`](docs/design_anchor.md) for the design source of truth.

> Status: early vertical slice. Visuals are deliberately simple shapes and solid colors; there are no assets, audio, or menus.

## Getting started

Requires [Node.js](https://nodejs.org/) 18+.

```bash
npm install
npm run dev      # start the Vite dev server
```

Other scripts:

```bash
npm test         # run the Vitest suite (headless simulation tests)
npm run build    # type-check (tsc) and produce a production build in dist/
```

## Tactical controls

| Input | Action |
| --- | --- |
| Left-click / drag box | Select units (Shift to add/toggle) |
| Right-click ground | Move |
| Right-click enemy | Focus attack |
| `A` + click, or Shift + right-click | Attack-move |

## Project layout

| Path | Contents |
| --- | --- |
| `src/sim/` | Headless, deterministic simulation (strategic timeline + tactical battles). No DOM, Canvas, or wall-clock dependencies; uses a seeded RNG. |
| `src/render/` | Canvas rendering |
| `src/input/` | Input handling |
| `src/ui/` | App wiring and HUD |
| `data/` | Static config: units, strategic layout, tactical scenarios |
| `tests/` | Vitest tests for the simulation and strategic/tactical bridge |
| `docs/` | Design documentation |

The simulation is strictly separated from rendering and input so it can be run and tested headlessly.

## License

No license has been specified yet. All rights reserved by the author until one is added.
