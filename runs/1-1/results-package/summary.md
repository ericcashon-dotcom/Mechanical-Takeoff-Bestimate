### package: 1 step(s) failed (draft-smoke); 0 expected step(s) did not run.

| Step | Result | Seconds | Command |
|---|---|---:|---|
| runner-info | ok | 22.5 | `node ../../.github/scripts/runner-info.mjs D:/a/Mechanical-Takeoff-Bestimate/Mechanical-Takeoff-Bestimate/_res` |
| npm-ci | ok | 15.2 | `npm ci` |
| install-electron | ok | 5.0 | `npx install-electron` |
| build | ok | 2.4 | `npm run build` |
| icon | ok | 0.7 | `npm run icon` |
| package | ok | 207.7 | `npm run package:win` |
| inspect-package | ok | 4.7 | `bash ci/inspect-package.sh` |
| draft-smoke | **FAILED (exit code 1)** | 8.7 | `npx playwright test tests/e2e/app.spec.ts -g loaded via "app"` |
| draft-install-check | ok | 26.6 | `pwsh -NoProfile -File ci/draft-install-check.ps1` |
