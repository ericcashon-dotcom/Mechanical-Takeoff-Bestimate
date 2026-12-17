// Describes the machine a job runs on: exact Windows version, runner image, Node and npm,
// CPUs, memory, graphics adapter, display scaling, antivirus state, file-system facts.
//
//   node .github/scripts/runner-info.mjs [output.json]
//
// Prints a short summary followed by the full JSON, and writes the JSON to the given file.
// It reads a fixed list of facts. It never prints the environment: only the variables named
// in GITHUB_KEYS below are read, and none of them is a secret.
//
// No dependencies. On Windows the facts come from small PowerShell snippets (Windows
// PowerShell 5.1, which every Windows has); each snippet is isolated, so one that fails is
// reported as an error for that section and the rest still runs.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const GITHUB_KEYS = [
  'GITHUB_WORKFLOW', 'GITHUB_JOB', 'GITHUB_RUN_ID', 'GITHUB_RUN_NUMBER', 'GITHUB_RUN_ATTEMPT', 'GITHUB_SHA', 'GITHUB_REF_NAME',
  'RUNNER_OS', 'RUNNER_ARCH', 'RUNNER_ENVIRONMENT', 'ImageOS', 'ImageVersion',
];

const isWindows = process.platform === 'win32';

/** Runs a PowerShell snippet. -EncodedCommand avoids every quoting problem on the way there. */
function powershell(script, timeoutMs = 90_000) {
  const full = `$ProgressPreference = 'SilentlyContinue'\n$ErrorActionPreference = 'Stop'\n[Console]::OutputEncoding = [System.Text.Encoding]::UTF8\n${script}`;
  const encoded = Buffer.from(full, 'utf16le').toString('base64');
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded], {
    encoding: 'utf8',
    timeout: timeoutMs,
    windowsHide: true,
  });
  return { status: r.status, stdout: (r.stdout ?? '').trim(), stderr: (r.stderr ?? '').trim(), error: r.error ? String(r.error) : null };
}

/** Runs a snippet whose result is one object or a list; returns it parsed, or { error }. */
function psJson(script) {
  if (!isWindows) return { skipped: 'not Windows' };
  const r = powershell(`$result = & {\n${script}\n}\n$result | ConvertTo-Json -Depth 5 -Compress`);
  if (r.status !== 0 || r.error) return { error: (r.error ?? r.stderr ?? '').split('\n').slice(0, 3).join(' | ').slice(0, 400) || `exit code ${r.status}` };
  if (r.stdout === '') return null;
  try {
    return JSON.parse(r.stdout);
  } catch {
    return { unparsed: r.stdout.slice(0, 400) };
  }
}

function run(command, args) {
  // shell:true so that npm (npm.cmd on Windows) is found; the arguments here are constants.
  const r = spawnSync([command, ...args].join(' '), { encoding: 'utf8', shell: true, timeout: 60_000, windowsHide: true });
  return r.status === 0 ? (r.stdout ?? '').trim() : `error: ${((r.stderr ?? '') || String(r.error ?? `exit ${r.status}`)).trim().split('\n')[0]}`;
}

/** Every place a git setting is defined (system, global, repository), or '(not set)'. */
function gitConfig(key) {
  const r = spawnSync('git', ['config', '--show-origin', '--get-all', key], { encoding: 'utf8', timeout: 60_000, windowsHide: true });
  const text = (r.stdout ?? '').trim().replace(/\s*\n\s*/g, ' ; ').replace(/\t/g, ' ');
  return text || '(not set)';
}

const gb = (bytes) => Math.round((Number(bytes) / 1024 ** 3) * 10) / 10;
const list = (value) => (value == null ? [] : Array.isArray(value) ? value : [value]);

const info = {
  collectedAt: new Date().toISOString(),
  github: Object.fromEntries(GITHUB_KEYS.map((k) => [k, process.env[k] ?? null])),
  tools: {
    node: process.version,
    npm: run('npm', ['--version']),
    git: run('git', ['--version']),
    bash: run('bash', ['--version']).split('\n')[0],
  },
  os: { platform: process.platform, arch: process.arch, release: os.release(), version: os.version() },
  cpu: { logicalProcessors: os.cpus().length, availableParallelism: os.availableParallelism(), model: os.cpus()[0]?.model ?? null },
  memory: { totalGb: gb(os.totalmem()), freeGb: gb(os.freemem()) },
  paths: { cwd: process.cwd(), tmpdir: os.tmpdir(), tmpdirHasShortName: /~\d/.test(os.tmpdir()), homedir: os.homedir() },
  git: {
    // What Git does to line endings on checkout decides whether shell scripts survive.
    'core.autocrlf': gitConfig('core.autocrlf'),
    'core.symlinks': gitConfig('core.symlinks'),
    'core.longpaths': gitConfig('core.longpaths'),
  },
};

if (isWindows) {
  info.windows = psJson(`
    $os = Get-CimInstance Win32_OperatingSystem
    $cv = Get-ItemProperty 'HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion'
    [pscustomobject]@{
      Caption = $os.Caption; Version = $os.Version; BuildNumber = $os.BuildNumber; Architecture = $os.OSArchitecture
      ProductType = $os.ProductType   # 1 = workstation (Windows 10/11), 2 or 3 = server
      DisplayVersion = $cv.DisplayVersion; UpdateBuildRevision = $cv.UBR; EditionId = $cv.EditionID; InstallationType = $cv.InstallationType
    }`);
  info.processors = psJson(`Get-CimInstance Win32_Processor | Select-Object Name, NumberOfCores, NumberOfLogicalProcessors, MaxClockSpeed`);
  info.videoControllers = psJson(
    `Get-CimInstance Win32_VideoController | Select-Object Name, AdapterCompatibility, VideoProcessor, DriverVersion, AdapterRAM, CurrentHorizontalResolution, CurrentVerticalResolution, CurrentBitsPerPixel, CurrentRefreshRate, Status, PNPDeviceID`,
  );
  info.display = psJson(`
    Add-Type -AssemblyName System.Windows.Forms
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class PtDpi {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern IntPtr GetDC(IntPtr hwnd);
  [DllImport("user32.dll")] public static extern int ReleaseDC(IntPtr hwnd, IntPtr hdc);
  [DllImport("gdi32.dll")] public static extern int GetDeviceCaps(IntPtr hdc, int index);
}
'@
    [void][PtDpi]::SetProcessDPIAware()
    $dc = [PtDpi]::GetDC([IntPtr]::Zero)
    $dpiX = [PtDpi]::GetDeviceCaps($dc, 88)
    $dpiY = [PtDpi]::GetDeviceCaps($dc, 90)
    [void][PtDpi]::ReleaseDC([IntPtr]::Zero, $dc)
    $screens = @([System.Windows.Forms.Screen]::AllScreens | ForEach-Object {
      [pscustomobject]@{ Primary = $_.Primary; Width = $_.Bounds.Width; Height = $_.Bounds.Height; BitsPerPixel = $_.BitsPerPixel }
    })
    $applied = (Get-ItemProperty 'HKCU:\\Control Panel\\Desktop\\WindowMetrics' -ErrorAction SilentlyContinue).AppliedDPI
    [pscustomobject]@{
      DpiX = $dpiX; DpiY = $dpiY; ScalingPercent = [math]::Round($dpiX / 96 * 100); AppliedDpiInRegistry = $applied
      Screens = $screens; UserInteractive = [Environment]::UserInteractive; SessionId = (Get-Process -Id $PID).SessionId
    }`);
  info.security = psJson(`
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = New-Object Security.Principal.WindowsPrincipal($identity)
    $privileges = @(whoami /priv /fo csv | ConvertFrom-Csv | ForEach-Object { $_.'Privilege Name' + '=' + $_.State })
    [pscustomobject]@{
      UserName = $env:USERNAME
      IsAdministrator = $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
      UacEnabled = (Get-ItemProperty 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Policies\\System' -ErrorAction SilentlyContinue).EnableLUA
      DeveloperMode = (Get-ItemProperty 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\AppModelUnlock' -ErrorAction SilentlyContinue).AllowDevelopmentWithoutDevLicense
      CanCreateSymbolicLinks = [bool]($privileges | Where-Object { $_ -like 'SeCreateSymbolicLinkPrivilege=*' })
      Privileges = $privileges
      PowerShellVersion = $PSVersionTable.PSVersion.ToString()
      ExecutionPolicies = @(Get-ExecutionPolicy -List | ForEach-Object { $_.Scope.ToString() + '=' + $_.ExecutionPolicy.ToString() })
    }`);
  // Antivirus: this decides how to read every file-speed number measured on this machine.
  info.defenderStatus = psJson(
    `Get-MpComputerStatus | Select-Object AMServiceEnabled, AntivirusEnabled, AntispywareEnabled, RealTimeProtectionEnabled, OnAccessProtectionEnabled, IoavProtectionEnabled, BehaviorMonitorEnabled, IsTamperProtected, AMRunningMode, AMProductVersion, AntivirusSignatureVersion`,
  );
  info.defenderPreferences = psJson(
    `Get-MpPreference | Select-Object DisableRealtimeMonitoring, DisableBehaviorMonitoring, DisableIOAVProtection, DisableScriptScanning, DisableArchiveScanning, ExclusionPath, ExclusionProcess, ExclusionExtension`,
  );
  info.services = psJson(
    `@('WinDefend', 'WSearch', 'Sense', 'OneSyncSvc') | ForEach-Object { $s = Get-Service -Name $_ -ErrorAction SilentlyContinue; if ($s) { [pscustomobject]@{ Name = $s.Name; Status = $s.Status.ToString(); StartType = $s.StartType.ToString() } } else { [pscustomobject]@{ Name = $_; Status = 'not installed'; StartType = '' } } }`,
  );
  info.disks = psJson(`Get-CimInstance Win32_LogicalDisk | Select-Object DeviceID, DriveType, FileSystem, Size, FreeSpace`);
  info.fileSystem = psJson(`
    $drives = @(Get-CimInstance Win32_LogicalDisk | Where-Object { $_.DriveType -eq 3 } | ForEach-Object { $_.DeviceID })
    [pscustomobject]@{
      LongPathsEnabled = (Get-ItemProperty 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\FileSystem' -ErrorAction SilentlyContinue).LongPathsEnabled
      NtfsDisable8dot3NameCreation = (Get-ItemProperty 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\FileSystem' -ErrorAction SilentlyContinue).NtfsDisable8dot3NameCreation
      ShortNamesPerVolume = @($drives | ForEach-Object { $_ + ' ' + ((& fsutil 8dot3name query $_ | Out-String).Trim() -replace '\\s+', ' ') })
    }`);
  info.locale = psJson(`
    [pscustomobject]@{
      Culture = (Get-Culture).Name; UiCulture = (Get-UICulture).Name; SystemLocale = (Get-WinSystemLocale).Name
      UserLanguages = $(try { @(Get-WinUserLanguageList | ForEach-Object { $_.LanguageTag }) } catch { @('could not be read') })
      TimeZone = (Get-TimeZone).Id
    }`);
}

// ------------------------------------------------------------------ summary for humans
const lines = [];
const w = info.windows;
if (w && !w.error && !w.skipped) {
  const kind = w.ProductType === 1 ? 'client edition (Windows 10/11 family)' : 'SERVER edition, not Windows 10/11';
  lines.push(`Windows:        ${w.Caption}, version ${w.DisplayVersion}, build ${w.Version}.${w.UpdateBuildRevision} (${w.InstallationType}; ${kind})`);
} else {
  lines.push(`OS:             ${info.os.platform} ${info.os.release} ${info.os.version}`);
}
lines.push(`Runner image:   ${info.github.ImageOS ?? '?'} ${info.github.ImageVersion ?? '?'} (${info.github.RUNNER_ENVIRONMENT ?? '?'}, ${info.github.RUNNER_ARCH ?? info.os.arch})`);
lines.push(`Node / npm:     ${info.tools.node} / ${info.tools.npm}`);
lines.push(`CPUs:           ${info.cpu.logicalProcessors} logical processors (${info.cpu.model})`);
lines.push(`Memory:         ${info.memory.totalGb} GB total, ${info.memory.freeGb} GB free`);
for (const v of list(info.videoControllers)) {
  if (v && !v.error && !v.skipped) lines.push(`Graphics:       ${v.Name} (driver ${v.DriverVersion}, ${v.CurrentHorizontalResolution}x${v.CurrentVerticalResolution}, ${v.CurrentBitsPerPixel} bit, status ${v.Status})`);
}
if (info.videoControllers?.error) lines.push(`Graphics:       could not be read: ${info.videoControllers.error}`);
const d = info.display;
if (d && !d.error && !d.skipped) {
  lines.push(`Display:        ${list(d.Screens).map((s) => `${s.Width}x${s.Height}`).join(', ')}; ${d.DpiX} dpi = ${d.ScalingPercent} % scaling; interactive session: ${d.UserInteractive} (session ${d.SessionId})`);
} else if (d?.error) {
  lines.push(`Display:        could not be read: ${d.error}`);
}
const ds = info.defenderStatus;
const dp = info.defenderPreferences;
if (ds && !ds.error && !ds.skipped) {
  lines.push(`Antivirus:      Microsoft Defender real-time protection ${ds.RealTimeProtectionEnabled ? 'ON' : 'OFF'} (service enabled: ${ds.AMServiceEnabled}, mode: ${ds.AMRunningMode})`);
  if (dp && !dp.error) lines.push(`                excluded paths: ${list(dp.ExclusionPath).join(', ') || 'none'}`);
} else if (ds?.error) {
  lines.push(`Antivirus:      Defender status could not be read: ${ds.error}`);
}
const sec = info.security;
if (sec && !sec.error && !sec.skipped) lines.push(`Account:        administrator: ${sec.IsAdministrator}; may create symbolic links: ${sec.CanCreateSymbolicLinks}; developer mode: ${sec.DeveloperMode ?? 'not set'}`);
lines.push(`Git checkout:   core.autocrlf = ${info.git['core.autocrlf'] || '(not set)'}`);
lines.push(`Temp folder:    ${info.paths.tmpdir}${info.paths.tmpdirHasShortName ? '   <-- contains an 8.3 short name' : ''}`);

console.log(lines.join('\n'));
console.log('\n--- full details (JSON) ---');
console.log(JSON.stringify(info, null, 2));

const out = process.argv[2];
if (out) {
  fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
  fs.writeFileSync(out, `${JSON.stringify(info, null, 2)}\n`);
  fs.writeFileSync(out.replace(/\.json$/, '') + '.txt', `${lines.join('\n')}\n`);
}
