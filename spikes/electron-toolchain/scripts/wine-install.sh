#!/bin/bash
# Runs the NSIS installer inside the current X display under Wine and records what happens.
# Usage: xvfb-run -a -s "-screen 0 1280x1024x24" scripts/wine-install.sh <name> [installer args...]
set -u
here="$(cd "$(dirname "$0")/.." && pwd)"
name="$1"; shift
export WINEPREFIX="${WINEPREFIX:-$here/tmp/wineprefix}"
export WINEDEBUG="${WINEDEBUG:--all,err+all}"
export WINEDLLOVERRIDES="winemenubuilder.exe=d"
unset NODE_OPTIONS
out="$here/tmp/results"
wine "$here/release/Pipe-Takeoff-Setup-0.0.1-x64.exe" "$@" > "$out/wine-install-$name.log" 2>&1 &
pid=$!
for i in 1 2 3 4 5 6; do
  sleep 6
  import -window root "$out/wine-install-$name-$i.png" 2>/dev/null
  echo "t=$((i*6))s installer alive: $(kill -0 $pid 2>/dev/null && echo yes || echo no); screenshot stats: $(identify -format 'mean=%[fx:mean]' "$out/wine-install-$name-$i.png" 2>/dev/null)"
  xwininfo -root -tree 2>/dev/null | grep -E '"[^"]+": \(' | grep -v "Default IME" | sed 's/^ *//' | cut -c1-120
  kill -0 $pid 2>/dev/null || break
done
wait $pid 2>/dev/null; echo "installer exit code: $?"
ps -eo pid,stat,comm,args | grep -Ei "Pipe Takeoff|CrBrowser" | grep -v grep | cut -c1-150
wineserver -k 2>/dev/null
sleep 2
