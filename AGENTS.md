# Project Rules
- Source of truth: read `docs/design_anchor.md` before proposing gameplay changes.
- Architecture: strictly separate headless simulation (`src/sim/`), rendering (`src/render/`), input (`src/input/`), UI (`src/ui/`), and static config (`data/`).
- Simulation code in `src/sim/` must have zero DOM, Canvas, or wall-clock dependencies (`Date.now()`, `Math.random()`). Use seeded deterministic RNG.
- Greybox only: use simple geometric shapes and solid colors. Do not build asset pipelines, audio, menus, or visual polish.
- Verification: run `npm test` and `npm run build` before finishing any task.