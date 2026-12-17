# CI results

This branch is written by the GitHub Actions workflows of this repository. It is not source
code. Each folder under `runs/` holds what one workflow run left behind: the output of
every step (`<job>/logs/*.log`), a table of exit codes and times (`<job>/steps.json`), a
description of the machine (`<job>/runner-info.txt`), result files written by the tests
and screenshots. `LATEST` names the newest folder.

Read it with:

    git fetch origin ci-results
    git show origin/ci-results:LATEST
    git archive origin/ci-results "$(git show origin/ci-results:LATEST)" | tar -x -C <some folder>
