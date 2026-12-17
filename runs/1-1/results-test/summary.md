### test: 1 step(s) failed (unit); 0 expected step(s) did not run.

| Step | Result | Seconds | Command |
|---|---|---:|---|
| runner-info | ok | 13.1 | `node ../../.github/scripts/runner-info.mjs D:/a/Mechanical-Takeoff-Bestimate/Mechanical-Takeoff-Bestimate/_res` |
| line-endings | ok | 0.2 | `bash -c cd ../.. && git ls-files --eol \| cut -f1 \| tr -s " " \| sort \| uniq -c` |
| npm-ci | ok | 12.8 | `npm ci` |
| install-electron | ok | 5.1 | `npx install-electron` |
| typecheck | ok | 3.9 | `npm run typecheck` |
| lint | ok | 13.2 | `npm run lint` |
| unit | **FAILED (exit code 1)** | 59.9 | `npm test` |
| build | ok | 1.8 | `npm run build` |
| fixtures | ok | 2.5 | `npm run fixtures` |
| e2e | ok | 175.2 | `npm run test:e2e` |
