#!/usr/bin/env bash
# Runs ONE build or test step so that its evidence can be brought back from the runner.
#
#   bash .github/scripts/ci-step.sh <step-id> <command> [arguments...]
#
# What it does:
#   - shows the command's output in the Actions log AND saves it to
#       $PT_RESULTS_DIR/logs/<step-id>.log
#   - appends one line to $PT_RESULTS_DIR/steps.tsv
#       <step-id> TAB <exit code> TAB <seconds> TAB <start time, UTC> TAB <command line>
#   - turns a failure into an "error" annotation on the run (annotations can be read
#     through the REST API without downloading any log)
#   - exits with the command's exit code, so the step is red exactly when the command failed.
#
# It never prints the environment. Do not pass secrets on the command line: the command line
# is written to the log and to steps.tsv.
set -u
if [ "$#" -lt 2 ]; then echo "usage: ci-step.sh <step-id> <command> [arguments...]" >&2; exit 2; fi
id="$1"; shift
: "${PT_RESULTS_DIR:?PT_RESULTS_DIR is not set}"
mkdir -p "$PT_RESULTS_DIR/logs"
log="$PT_RESULTS_DIR/logs/$id.log"
start_iso="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
start_ms="$(date +%s%3N)"
echo "=== step $id started $start_iso: $*" | tee "$log"
set +e
"$@" 2>&1 | tee -a "$log"
code="${PIPESTATUS[0]}"
set -e
end_ms="$(date +%s%3N)"
secs="$(awk -v a="$start_ms" -v b="$end_ms" 'BEGIN { printf "%.1f", (b - a) / 1000 }')"
printf '%s\t%s\t%s\t%s\t%s\n' "$id" "$code" "$secs" "$start_iso" "$*" >> "$PT_RESULTS_DIR/steps.tsv"
echo "=== step $id finished: exit code $code after ${secs} s" | tee -a "$log"
if [ "$code" != 0 ]; then
  # The last line of output that is not blank and not ours, shortened: enough to see what broke.
  last="$(grep -v -e '^[[:space:]]*$' -e '^=== step ' "$log" | tail -n 1 | tr -d '\r' | cut -c1-300)"
  echo "::error title=${id} failed (exit code ${code})::${last}"
fi
exit "$code"
