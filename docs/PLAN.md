# Build plan — Phase 1

How Phase 1 ("The canvas") gets built. Product scope is `SPEC.md`; design is
`ARCHITECTURE.md`. This file is the order of work and who owns which folder.

## Stage 0 — Evidence (running)

Four technical spikes (`docs/spikes/`) and, in parallel, the pure measurement
core (`src/core`) built contract-first with an independent black-box test
suite, three adversarial review lenses and a mutation check.

## Stage 1 — Walking skeleton (one engineer at a time)

A thin but real end-to-end slice before anything is deepened, so integration
is proven first and every later step can run the actual app.

1a. Tooling and shell: final version pins; Electron main / preload / React
    renderer; strict CSP; `Platform` interface with both backends stubbed to
    the minimum; shared UI primitives (button, dialog, notice, context menu);
    end-to-end harness that launches either backend hermetically; a test hook;
    scripts `typecheck`, `lint`, `test`, `e2e:browser`, `e2e:electron`,
    `verify`, `dist:win`. Build output folder and ports overridable by
    environment so two engineers can run tests at once.
1b. Vertical slice: create a project → import one PDF → see it on the canvas
    with pan/zoom → click two points → see a length → close → reopen. One
    smoke test passes on both backends.

## Stage 2 — Two tracks in parallel (disjoint folders)

| Track | Steps | Owns |
|---|---|---|
| Data | D1 main process and platform backends in full (library, atomic save, backups, sources, tile cache, settings, log, close flow) → D2 Home screen, project lifecycle, sheet rail (import, rename, reorder, delete) → D3 persistence tests | `src/main`, `src/preload`, `src/shared`, `src/platform`, `src/ui/home`, `src/ui/rail` |
| Canvas | C1 raster pipeline (PDF / image / TIFF → lazy tiles, off the UI thread) → C2 canvas engine (viewport, tile layer, geometry, overlay) → C3 tools and workspace UI (toolbar, calibrate dialog, lengths panel, status bar) → C4 ground-truth tests | `src/raster`, `src/engine`, `src/ui/workspace` |

Shared files (`package.json`, build config, `src/ui/App.tsx`, `src/ui/common`)
are edited sparingly, re-read before every edit, never overwritten whole.

## Stage 3 — Integration

Wire the tracks; full end-to-end suite on both backends across the fixture
matrix (skewed, sideways, half-size, rotate-flag, JPEG, multi-page, TIFF, the
large stress sheets); registration checks at several zooms and rotations;
performance run; packaged-build smoke test.

## Stage 4 — Adversarial review and fix loop

Independent reviewers, one lens each: measurement correctness end to end;
data safety; raster correctness, memory and races; spec and UI-brief
conformance (walking the acceptance list as the user, with screenshots);
Electron security and packaging; maintainability. Every verified finding gets
a failing test first, then the fix. Repeat until a round finds nothing new.

## Stage 5 — Package and hand over

Windows installer and zip; start-up check; screenshots; source archive;
plain-words install notes; an explicit list of what was and was not verified.
