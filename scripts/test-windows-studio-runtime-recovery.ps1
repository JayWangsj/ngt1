param([Parameter(Mandatory = $true)][string]$ExpectedVersion)
$ErrorActionPreference = "Stop"
if ($env:GITHUB_ACTIONS -ne "true" -or $env:RUNNER_ENVIRONMENT -ne "github-hosted") {
  throw "Runtime fault injection is restricted to disposable GitHub-hosted Windows acceptance."
}
$principal = [Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
if ($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw "Runtime recovery acceptance requires a standard user." }
$root = Join-Path $env:LOCALAPPDATA "NGTManager"
$config = Get-Content -LiteralPath (Join-Path $root "state\studio.json") -Raw | ConvertFrom-Json
if ([IO.Path]::GetFullPath([string]$config.installRoot) -ine [IO.Path]::GetFullPath($root) -or $config.maintenance) { throw "Unexpected acceptance installation owner." }
$release = [IO.Path]::GetFullPath([string]$config.activeRelease)
$metadata = Get-Content -LiteralPath (Join-Path $release "studio-release.json") -Raw | ConvertFrom-Json
if ($metadata.version -ne $ExpectedVersion -or $metadata.commit -ine $env:GITHUB_SHA) { throw "Runtime fault injection requires the exact candidate." }
function Get-RecoveryDatabasePid {
  $lines = @(Get-Content -LiteralPath (Join-Path $root "data\postgres\postmaster.pid"))
  if ($lines.Count -lt 2 -or [IO.Path]::GetFullPath([string]$lines[1]) -ine [IO.Path]::GetFullPath((Join-Path $root "data\postgres"))) { throw "Database process ownership is not confirmed." }
  $owner = Get-CimInstance Win32_Process -Filter ("ProcessId=" + [int]$lines[0])
  if (-not $owner -or [IO.Path]::GetFileName([string]$owner.ExecutablePath) -ine "postgres.exe") { throw "Unexpected database process." }
  return [int]$owner.ProcessId
}
function Wait-RecoveredRuntime([string]$OldRun, [int]$OldApplication, [bool]$DatabaseRestart) {
  $deadline = [DateTime]::UtcNow.AddMinutes(4)
  while ([DateTime]::UtcNow -lt $deadline) {
    try {
      $health = Invoke-RestMethod -Uri "http://127.0.0.1:3000/api/health" -TimeoutSec 2
      $state = Get-Content -LiteralPath (Join-Path $root "state\runtime\health.json") -Raw | ConvertFrom-Json
      $identityChanged = if ($DatabaseRestart) { [string]$health.runtimeRunId -ne $OldRun } else { [int]$health.runtimePid -ne $OldApplication -and [string]$health.runtimeRunId -eq $OldRun }
      if ($health.status -eq "ok" -and $health.currentVersion -eq $ExpectedVersion -and $health.buildCommit -ieq $env:GITHUB_SHA -and $identityChanged -and $state.status -eq "healthy" -and $state.runId -eq $health.runtimeRunId -and -not (Test-Path -LiteralPath (Join-Path $root "state\runtime\recovery-gate.json"))) { return $health }
    } catch { }
    Start-Sleep -Milliseconds 500
  }
  throw "The exact candidate did not recover its owned runtime after fault injection."
}
$before = Invoke-RestMethod -Uri "http://127.0.0.1:3000/api/health" -TimeoutSec 5
if ($before.status -ne "ok" -or $before.currentVersion -ne $ExpectedVersion -or $before.buildCommit -ine $env:GITHUB_SHA -or -not $before.runtimeRunId) { throw "Candidate health identity is not verified." }
$databaseOwner = Get-RecoveryDatabasePid
$appOwner = Get-CimInstance Win32_Process -Filter ("ProcessId=" + [int]$before.runtimePid)
if (-not $appOwner -or [IO.Path]::GetFullPath([string]$appOwner.ExecutablePath) -ine [IO.Path]::GetFullPath((Join-Path $release "runtime\node.exe"))) { throw "Application process ownership is not verified." }
Stop-Process -Id ([int]$appOwner.ProcessId) -Force
$afterApplication = Wait-RecoveredRuntime ([string]$before.runtimeRunId) ([int]$before.runtimePid) $false
if ((Get-RecoveryDatabasePid) -ne $databaseOwner) { throw "Application-only recovery unnecessarily restarted PostgreSQL." }
# The PID file and data directory must still prove ownership immediately before termination.
$databaseOwner = Get-RecoveryDatabasePid
Stop-Process -Id $databaseOwner -Force
$afterDatabase = Wait-RecoveredRuntime ([string]$afterApplication.runtimeRunId) ([int]$afterApplication.runtimePid) $true
if ((Get-RecoveryDatabasePid) -eq $databaseOwner) { throw "PostgreSQL recovery did not replace the failed process." }
Write-Output "Exact-candidate application-only and database runtime recovery passed."
