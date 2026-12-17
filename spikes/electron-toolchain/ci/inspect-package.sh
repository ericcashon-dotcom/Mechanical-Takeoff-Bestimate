#!/usr/bin/env bash
# Prints what electron-builder produced and checks it. Run from spikes/electron-toolchain
# after "npm run package:win". Exits non-zero when a check fails.
#
# Checked: the installer and the zip exist and are not the 145 KB stub a failed NSIS build
# leaves behind; the fuses read back from the packaged exe are the ones configured in
# electron-builder.yml; app.asar holds only the bundles; nothing of an auto-updater exists.
set -u
fail=0
check() { # check <description> <command...>
  local what="$1"; shift
  if "$@" >/dev/null 2>&1; then echo "  PASS  $what"; else echo "  FAIL  $what"; fail=1; fi
}
exe="release/win-unpacked/Pipe Takeoff.exe"

echo "--- release/"
ls -la release
echo "--- sizes in bytes and SHA-256"
for f in release/*.exe release/*.zip; do
  [ -f "$f" ] || continue
  printf '%12s  %s  %s\n' "$(stat -c %s "$f")" "$(sha256sum "$f" | cut -d' ' -f1)" "$f"
done
setup="$(ls release/Pipe-Takeoff-Setup-*-x64.exe 2>/dev/null | head -1)"
zip="$(ls release/Pipe-Takeoff-*-win-x64.zip 2>/dev/null | head -1)"
check "installer exists and is larger than 50 MB (a failed NSIS build leaves a 145 KB file)" test -n "$setup" -a "$(stat -c %s "${setup:-/nonexistent}" 2>/dev/null || echo 0)" -gt 50000000
check "zip exists and is larger than 50 MB" test -n "$zip" -a "$(stat -c %s "${zip:-/nonexistent}" 2>/dev/null || echo 0)" -gt 50000000

echo "--- win-unpacked: $(find release/win-unpacked -type f | wc -l) files, $(du -sb release/win-unpacked | cut -f1) bytes"
find release/win-unpacked -type f -printf '%12s  %P\n' | sort -k2

echo "--- fuses read back from the packaged exe"
fuses="$(npx electron-fuses read --app "$exe" 2>&1)"
echo "$fuses"
want() { check "fuse: $1" grep -q "^ *$1\$" <<<"$(tr -d '\r' <<<"$fuses")"; }
want "RunAsNode is Disabled"
want "EnableNodeOptionsEnvironmentVariable is Disabled"
want "EnableNodeCliInspectArguments is Enabled"
want "OnlyLoadAppFromAsar is Enabled"
want "GrantFileProtocolExtraPrivileges is Disabled"

echo "--- app.asar contents"
listing="$(npx asar list release/win-unpacked/resources/app.asar 2>&1 | tr -d '\r' | tr '\\' '/')"
echo "$listing"
check "app.asar holds the main bundle" grep -q '^/dist/main/main.cjs$' <<<"$listing"
check "app.asar holds the preload bundle" grep -q '^/dist/preload/preload.cjs$' <<<"$listing"
check "app.asar holds the page" grep -q '^/dist/renderer/index.html$' <<<"$listing"
check "app.asar holds no node_modules" bash -c '! grep -q node_modules <<<"$1"' _ "$listing"
check "app.asar holds no source maps" bash -c '! grep -q "\.map$" <<<"$1"' _ "$listing"

echo "--- auto-update leftovers (expected: none)"
leftovers="$(find release -maxdepth 2 \( -name 'app-update.yml' -o -name 'latest*.yml' -o -name '*.blockmap' -o -name 'elevate.exe' \) -print)"
echo "${leftovers:-  none}"
check "no app-update.yml, latest*.yml, *.blockmap or elevate.exe" test -z "$leftovers"

echo "--- download caches (the paths the workflow caches)"
for d in "${LOCALAPPDATA:-$HOME/.cache}/electron/Cache" "${LOCALAPPDATA:-$HOME/.cache}/electron-builder/Cache"; do
  if [ -d "$d" ]; then echo "  $d: $(du -sh "$d" | cut -f1)"; ls "$d" | sed 's/^/      /'; else echo "  $d: DOES NOT EXIST"; fi
done

if [ "$fail" = 0 ]; then echo "RESULT: all package checks passed"; else echo "RESULT: at least one package check FAILED"; fi
exit "$fail"
