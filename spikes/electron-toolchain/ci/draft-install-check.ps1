# The install check exactly as the never-run draft workflow had it (ci/windows-build.yml).
# Kept for one run only, to record what the draft does on real Windows. It is replaced by
# .github/scripts/windows-install-check.mjs.
$ErrorActionPreference = 'Stop'
$setup = Get-ChildItem release\Pipe-Takeoff-Setup-*-x64.exe | Select-Object -First 1
$name = (Get-Content package.json | ConvertFrom-Json).name
$dir = Join-Path $env:LOCALAPPDATA "Programs\$name"
Write-Host "installer: $($setup.FullName)"
Write-Host "expected install folder: $dir"
Start-Process -FilePath $setup.FullName -ArgumentList '/S' -Wait
if (-not (Test-Path (Join-Path $dir 'Pipe Takeoff.exe'))) { throw "app not installed in $dir" }
Write-Host "installed: $(Join-Path $dir 'Pipe Takeoff.exe')"
if (-not (Test-Path (Join-Path ([Environment]::GetFolderPath('Desktop')) 'Pipe Takeoff.lnk'))) { throw 'desktop shortcut missing' }
if (-not (Test-Path (Join-Path ([Environment]::GetFolderPath('Programs')) 'Pipe Takeoff.lnk'))) { throw 'Start Menu shortcut missing' }
if (Test-Path (Join-Path $env:LOCALAPPDATA "$name-updater")) { throw 'installer copy was left behind' }
Write-Host 'shortcuts present, no stored installer copy'
Start-Process -FilePath (Join-Path $dir 'Uninstall Pipe Takeoff.exe') -ArgumentList '/currentuser', '/S' -Wait
Start-Sleep -Seconds 5
if (Test-Path (Join-Path $dir 'Pipe Takeoff.exe')) { throw 'uninstall left the app behind' }
Write-Host 'uninstalled'
