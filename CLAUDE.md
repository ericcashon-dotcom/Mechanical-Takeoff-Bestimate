# Pipe Takeoff — notes for Claude sessions working in this repo

A Windows desktop program for doing piping takeoff by hand on scanned
drawings. Single user (an estimator at a mechanical contractor), local files,
no cloud. The product spec is `docs/SPEC.md`; read it before changing
behaviour. The architecture is `docs/ARCHITECTURE.md` (locked 2026-12-18);
the order of work is `docs/PLAN.md`; core contract changes that are decided
but not yet coded are at the end of `docs/core-notes.md`. Things the owner
has added to version 1 beyond the spec are in `docs/V1-ADDITIONS.md`; ideas
for a later version are in `docs/V2.md` and are not built until version 1 is
finished.

## This repository is public

It is pushed to a **public** GitHub repository. Anyone can read every file and
every commit message.

- `docs/SPEC.md` is in the repository with the names it contains: the owner
  approved publishing it (2026-12-17). The source of truth is still the
  owner's Claude doc "Piping takeoff software — build spec"; this copy is not
  edited to change scope.
- `docs/reviews/` is deliberately **not** in the repository: those working
  notes quote details of the owner's company documents. They exist only as
  local, untracked files (listed in `.git/info/exclude`). Never `git add -f`
  them without the owner saying so.
- Never commit personal names, e-mail addresses, company or customer details,
  real drawings, or real project files. Test sheets are synthetic
  (`tools/fixtures/`). A real scan the owner provides for testing stays out of
  git.
- Only the orchestrating session pushes. The default branch is `main`.

## Rules that do not bend

1. **Geometry is the source of truth; counts and lengths are derived.** Never
   store a length, a fitting count, or anything else that can be computed from
   the drawn geometry and the sheet's calibration.
2. **A quiet measuring bug costs real money.** Anything that touches scale,
   coordinates, units, rounding, or parsing of feet-and-inches needs a test
   against known ground truth. Never "fix" a failing accuracy test by
   loosening the tolerance without understanding why it failed.
3. **Never invent domain numbers.** Hanger spacings, labor units, fitting
   allowances and the like come from the user. If a table needs seeding and
   the spec gives no values, it ships empty.
4. **The app never talks to the network.** No telemetry, no update pings, no
   CDN assets. Everything it needs is bundled.
5. **Phase gating.** The spec builds in five phases and no phase starts until
   the previous one works on a real sheet. Do not add later-phase features
   early; do keep the architecture ready for them.
6. **The user does not edit code.** Deliverables are an installer and clear
   words, never "change line 40".

## Honest reporting

Say what you verified and how (command + result), separately from what you
assume. If something failed or was skipped, say so plainly. Do not claim a
thing works on Windows unless it was run on Windows.

## Working in the cloud build container (Linux, root)

- Outbound HTTPS goes through a proxy; see `/root/.ccr/README.md` when a
  download fails. Never disable TLS verification.
- Chromium and Playwright are preinstalled (`require('playwright')` works from
  any directory). Never run `playwright install`.
- Chromium/Electron must be launched with `--no-sandbox` (running as root).
  Electron needs a display: use `xvfb-run -a`.
- 4 CPUs, 15 GB RAM. Do not run several heavy browser benchmarks at once.
- Do **not** `git commit`; the orchestrating session commits at checkpoints.
- Pin exact dependency versions and keep the lockfile.
- Write temporary files under the repo's git-ignored `tmp/` or `spikes/`
  folders, not in `/tmp`.
