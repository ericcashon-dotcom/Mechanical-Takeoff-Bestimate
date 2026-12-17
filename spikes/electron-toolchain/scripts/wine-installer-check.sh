#!/bin/bash
# Installs the NSIS installer silently under Wine, lists what it created, uninstalls it
# silently and lists what is left.
#
#   scripts/wine-installer-check.sh [path/to/Pipe-Takeoff-Setup-<version>-x64.exe]
#
# Linux-only convenience check of the INSTALLER SCRIPT (files, shortcuts, registry key,
# clean-up). It is NOT evidence that anything works on Windows, and it does not start the
# app: Electron 45 does not run under Wine 9.0 (see docs/spikes/electron-toolchain.md).
#
# Needs: wine + wine32:i386 (the installer is a 32-bit program), xvfb-run, and the folder
# /run/user/<uid> (Ubuntu's Wine 9.0 aborts with "free(): invalid pointer" without it).
set -u
here="$(cd "$(dirname "$0")/.." && pwd)"
setup="${1:-$(ls "$here"/release/Pipe-Takeoff-Setup-*-x64.exe 2>/dev/null | head -1)}"
if [ -z "$setup" ] || [ ! -f "$setup" ]; then echo "installer not found; run 'npm run package:win' first" >&2; exit 2; fi
if [ ! -d "/run/user/$(id -u)" ]; then echo "missing /run/user/$(id -u): run  mkdir -p /run/user/$(id -u) && chmod 700 /run/user/$(id -u)" >&2; exit 2; fi

export WINEPREFIX="${WINEPREFIX:-$here/tmp/wineprefix}"
export WINEDEBUG="${WINEDEBUG:--all,err+all}"
# winemenubuilder.exe=d : do not write Linux desktop entries for the shortcuts.
# powershell.exe=d      : Wine's powershell.exe stand-in exits 0 whatever it is asked, and the
#                         installer's "is the app still running?" check reads exit code 0 as
#                         "yes, it is running". With the stand-in disabled the installer falls
#                         back to its other check. Real Windows has a real PowerShell.
export WINEDLLOVERRIDES="winemenubuilder.exe=d;powershell.exe=d"
unset NODE_OPTIONS

name="$(node -p "require('$here/package.json').name")"
users="$WINEPREFIX/drive_c/users/$(id -un)"
inst="$users/AppData/Local/Programs/$name"
stored="$users/AppData/Local/$name-updater"
fail=0
check() { # check <description> <command...>
  local what="$1"; shift
  if "$@" >/dev/null 2>&1; then echo "  PASS  $what"; else echo "  FAIL  $what"; fail=1; fi
}
# Reads the registry through the running Wine server (the .reg files on disk are only
# written when the server exits).
hkcu_uninstall() { wine reg query 'HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall' /s 2>/dev/null | tr -d '\r'; }
hklm_uninstall() { wine reg query 'HKLM\Software\Microsoft\Windows\CurrentVersion\Uninstall' /s 2>/dev/null | tr -d '\r'; }
uninstall_keys() { hkcu_uninstall | grep -c '^HKEY_CURRENT_USER\\.*\\Uninstall\\'; }

echo "installer: $setup ($(stat -c %s "$setup") bytes)"
echo "wine: $(wine --version 2>/dev/null)   prefix: $WINEPREFIX"

echo "--- silent install (/S)"
SECONDS=0
xvfb-run -a timeout 240 wine "$setup" /S > "$here/tmp/results/wine-installer-check-install.log" 2>&1
rc=$?
echo "  exit code $rc after ${SECONDS}s"
[ "$rc" = 0 ] || fail=1
sleep 3
check "app executable installed in AppData/Local/Programs/$name" test -f "$inst/Pipe Takeoff.exe"
check "uninstaller present" test -f "$inst/Uninstall Pipe Takeoff.exe"
check "desktop shortcut 'Pipe Takeoff.lnk'" test -f "$users/Desktop/Pipe Takeoff.lnk"
check "Start Menu shortcut 'Pipe Takeoff.lnk'" test -f "$users/AppData/Roaming/Microsoft/Windows/Start Menu/Programs/Pipe Takeoff.lnk"
check "no stored copy of the installer ($name-updater)" test ! -e "$stored"
check "one per-user uninstall registry key" test "$(uninstall_keys)" -ge 1
echo "  installed files: $(find "$inst" -type f 2>/dev/null | wc -l), $(du -sb "$inst" 2>/dev/null | cut -f1) bytes"
echo "  shortcuts:"; find "$users" -iname '*.lnk' 2>/dev/null | sed "s#^$users/#    #"
echo "  registry, HKCU\\...\\Uninstall:"
hkcu_uninstall | grep -E '^HKEY_|(DisplayName|DisplayVersion|Publisher|UninstallString|QuietUninstallString|InstallLocation|EstimatedSize|NoModify|NoRepair) ' | sed 's/^ */    /'
echo "  registry, HKLM\\...\\Uninstall lines naming the app (expected 0: a per-user install writes nothing machine-wide): $(hklm_uninstall | grep -ci 'pipe.takeoff')"

echo "--- silent uninstall (/currentuser /S)"
SECONDS=0
xvfb-run -a timeout 120 wine "$inst/Uninstall Pipe Takeoff.exe" /currentuser /S > "$here/tmp/results/wine-installer-check-uninstall.log" 2>&1
rc=$?
echo "  exit code $rc after ${SECONDS}s"
[ "$rc" = 0 ] || fail=1
sleep 6
check "install folder removed" test ! -e "$inst"
check "desktop shortcut removed" test ! -e "$users/Desktop/Pipe Takeoff.lnk"
check "Start Menu shortcut removed" test ! -e "$users/AppData/Roaming/Microsoft/Windows/Start Menu/Programs/Pipe Takeoff.lnk"
check "no stored copy of the installer left behind" test ! -e "$stored"
check "uninstall registry key removed" test "$(uninstall_keys)" = 0
echo "  left in AppData/Local: $(ls "$users/AppData/Local" 2>/dev/null | tr '\n' ' ')"
echo "  left in AppData/Roaming: $(ls "$users/AppData/Roaming" 2>/dev/null | tr '\n' ' ')"

wineserver -k 2>/dev/null
sleep 2
if [ "$fail" = 0 ]; then echo "RESULT: all checks passed (under Wine; says nothing about real Windows)"; else echo "RESULT: at least one check FAILED"; fi
exit "$fail"
