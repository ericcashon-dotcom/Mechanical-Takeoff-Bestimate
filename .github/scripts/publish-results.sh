#!/usr/bin/env bash
# Publishes a folder of CI results (logs, JSON, screenshots) to the branch "ci-results", so
# that they can be read with a plain "git fetch" by people and agents who cannot download
# logs or artifacts from GitHub.
#
#   bash .github/scripts/publish-results.sh <folder with the results>
#
# The folder becomes   runs/<run number>-<attempt>/   on that branch, and the file LATEST
# at the top of the branch names the newest one.
#
# Needs these variables (all set by GitHub Actions except GH_TOKEN):
#   GH_TOKEN            the job's own GITHUB_TOKEN; the job needs "permissions: contents: write"
#   GITHUB_REPOSITORY, GITHUB_RUN_ID, GITHUB_RUN_NUMBER, GITHUB_RUN_ATTEMPT, GITHUB_SHA,
#   GITHUB_WORKFLOW, GITHUB_REF_NAME
# Optional:
#   PT_JOB_RESULTS      JSON with the results of the jobs this one waited for
#   PT_RESULTS_BRANCH   default "ci-results"
#
# The token is handed to git through the process environment only. It is never put on a
# command line, in a file or in the log. Nothing here is specific to Windows.
set -euo pipefail
src="$(cd "${1:?usage: publish-results.sh <folder>}" && pwd)"
: "${GH_TOKEN:?GH_TOKEN is not set}"
branch="${PT_RESULTS_BRANCH:-ci-results}"
dest="runs/${GITHUB_RUN_NUMBER}-${GITHUB_RUN_ATTEMPT}"

auth="$(printf 'x-access-token:%s' "$GH_TOKEN" | base64 | tr -d '\n')"
echo "::add-mask::${auth}"
export GIT_CONFIG_COUNT=1
export GIT_CONFIG_KEY_0="http.https://github.com/.extraheader"
export GIT_CONFIG_VALUE_0="AUTHORIZATION: basic ${auth}"
export GIT_TERMINAL_PROMPT=0

work="$(mktemp -d)"
cd "$work"
git init -q .
git config user.name 'github-actions[bot]'
git config user.email '41898282+github-actions[bot]@users.noreply.github.com'
# PT_RESULTS_REMOTE exists only so that this script can be tried out against a local repository.
git remote add origin "${PT_RESULTS_REMOTE:-https://github.com/${GITHUB_REPOSITORY}.git}"

for attempt in 1 2 3 4; do
  if git fetch -q --depth=1 origin "refs/heads/${branch}" 2>/dev/null; then
    git checkout -q -f -B "$branch" FETCH_HEAD
    git clean -q -fdx
  else
    echo "branch ${branch} does not exist yet: creating it"
    git checkout -q --orphan "$branch"
    git rm -rq --cached . 2>/dev/null || true
  fi
  if [ ! -f README.md ]; then
    cat > README.md <<'TEXT'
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
TEXT
  fi
  rm -rf "$dest"
  mkdir -p "$dest"
  cp -R "$src"/. "$dest"/
  cat > "$dest/run.json" <<JSON
{
  "workflow": "${GITHUB_WORKFLOW}",
  "runId": "${GITHUB_RUN_ID}",
  "runNumber": "${GITHUB_RUN_NUMBER}",
  "runAttempt": "${GITHUB_RUN_ATTEMPT}",
  "commit": "${GITHUB_SHA}",
  "branch": "${GITHUB_REF_NAME}",
  "runUrl": "https://github.com/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}",
  "publishedAt": "$(date -u +%Y-%m-%dT%H:%M:%SZ)",
  "jobs": ${PT_JOB_RESULTS:-null}
}
JSON
  printf '%s\n' "$dest" > LATEST
  git add -A
  git commit -q -m "Results of ${GITHUB_WORKFLOW} run ${GITHUB_RUN_NUMBER} (attempt ${GITHUB_RUN_ATTEMPT}, commit ${GITHUB_SHA:0:7})"
  if git push -q origin "HEAD:refs/heads/${branch}"; then
    echo "published ${dest} to the branch ${branch}: $(find "$dest" -type f | wc -l) files, $(du -sh "$dest" | cut -f1)"
    exit 0
  fi
  echo "push to ${branch} was rejected (attempt ${attempt}); fetching again and retrying"
  sleep $((attempt * 3))
done
echo "could not publish the results after 4 attempts" >&2
exit 1
