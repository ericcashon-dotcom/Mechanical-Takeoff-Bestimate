#!/bin/bash
# Smoke-runs the unpacked Windows build under Wine inside the current X display.
# Usage: xvfb-run -a -s "-screen 0 1280x1024x24" scripts/wine-smoke.sh <seconds> <screenshot.png> [extra app args...]
# Linux-only convenience check. It is NOT evidence that the app works on Windows.
set -u
here="$(cd "$(dirname "$0")/.." && pwd)"
seconds="${1:-25}"
shot="${2:-$here/tmp/results/wine-app.png}"
shift 2 || true
export WINEPREFIX="${WINEPREFIX:-$here/tmp/wineprefix}"
export WINEDEBUG="${WINEDEBUG:--all,err+all}"
export WINEDLLOVERRIDES="winemenubuilder.exe=d"
exe="$here/release/win-unpacked/Pipe Takeoff.exe"
log="$here/tmp/results/wine-app.log"
echo "DISPLAY=$DISPLAY WINEPREFIX=$WINEPREFIX" > "$log"
wine "$exe" --no-sandbox --disable-gpu "$@" >> "$log" 2>&1 &
pid=$!
sleep "$seconds"
if command -v xwininfo > /dev/null; then xwininfo -root -tree > "$here/tmp/results/wine-app-windows.txt" 2>&1; fi
import -window root "$shot" 2>> "$log"
echo "screenshot: $shot"
echo "wine wrapper pid $pid alive: $(kill -0 $pid 2>/dev/null && echo yes || echo no)"
ps -eo pid,ppid,etimes,rss,args | grep -i "Pipe Takeoff.exe" | grep -v grep | cut -c1-200
wineserver -k 2>/dev/null
sleep 2
kill $pid 2>/dev/null
exit 0
