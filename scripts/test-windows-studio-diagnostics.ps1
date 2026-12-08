$ErrorActionPreference = "Stop"
$testRoot = Join-Path ([System.IO.Path]::GetTempPath()) ("ngt-diagnostics-test-" + [guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $testRoot -Force | Out-Null
$logPath = Join-Path $testRoot "application.log"
$statusPath = Join-Path $testRoot "update-status.json"
$runStatePath = Join-Path $testRoot "run-state.json"
$candidateRunPath = Join-Path $testRoot "candidate-run.json"
$runtimeDiagnosticsPath = Join-Path $testRoot "acceptance-runtime-diagnostics.log"
$activeManagerInstallerPath = Join-Path $testRoot "active-manager-reinstall.log"
$managerRunOutputPath = Join-Path $testRoot "acceptance-manager-run.stdout.log"
$setupResultId = "00000000-0000-4000-8000-000000000001"
$setupResultPath = Join-Path $testRoot ("NGTManager-setup-result-" + $setupResultId + ".txt")
$managerLogPath = Join-Path $testRoot "manager.log"
$updateLogPath = Join-Path $testRoot "update-1234567890abcdef.log"
$outputPath = Join-Path $testRoot "sanitized"
$acceptanceOutputPath = Join-Path $testRoot "installer-acceptance-sanitized"
$writer = $null
try {
  $writer = [System.IO.File]::Open($logPath, [System.IO.FileMode]::CreateNew, [System.IO.FileAccess]::Write, [System.IO.FileShare]::ReadWrite)
  $bytes = [System.Text.Encoding]::UTF8.GetBytes("first failure: token=private-value`n")
  $writer.Write($bytes, 0, $bytes.Length)
  $writer.Flush()
  [System.IO.File]::WriteAllText($updateLogPath, "FAILED validating: manager startup failed for C:\Users\private-user\AppData\Local\NGTManager token=private-value`n")
  & (Join-Path $PSScriptRoot "write-windows-studio-diagnostics.ps1") `
    -Stage online-update -Tag v2.0.16 -Commit ("a" * 40) -Version 2.0.16 `
    -Message "failed at database: token=private-value" -SourcePaths @($logPath, $updateLogPath) -OutputDirectory $outputPath
  $sanitized = Get-Content -LiteralPath (Join-Path $outputPath "application.log") -Raw
  $sanitizedUpdate = Get-Content -LiteralPath (Join-Path $outputPath "update-1234567890abcdef.log") -Raw
  $summary = Get-Content -LiteralPath (Join-Path $outputPath "summary.json") -Raw | ConvertFrom-Json
  if ($sanitized -notmatch "first failure" -or $sanitized -match "private-value" -or
      $sanitizedUpdate -notmatch "manager startup failed" -or $sanitizedUpdate -match "private-value|private-user" -or
      $summary.message -match "private-value" -or $summary.commit -ne ("a" * 40)) {
    throw "A unified updater diagnostic log was not retained and sanitized correctly."
  }
  [System.IO.File]::WriteAllText($managerLogPath, "updated manager startup error: C:\Users\private-user\AppData\Local\NGTManager token=private-value`n")
  [System.IO.File]::WriteAllText($statusPath, '{"status":"failed","message":"token=private-value"}')
  & (Join-Path $PSScriptRoot "write-windows-studio-diagnostics.ps1") `
    -Stage installer-acceptance -Tag v2.0.16 -Commit ("a" * 40) -Version 2.0.16 `
    -SourcePaths @($statusPath, $managerLogPath, $updateLogPath) -OutputDirectory $acceptanceOutputPath
  $sanitizedStatus = Get-Content -LiteralPath (Join-Path $acceptanceOutputPath "update-status.json") -Raw
  $sanitizedManagerLog = Get-Content -LiteralPath (Join-Path $acceptanceOutputPath "manager.log") -Raw
  if ($sanitizedStatus -notmatch '"status":"failed"' -or $sanitizedStatus -match "private-value" -or
      $sanitizedManagerLog -notmatch "updated manager startup error" -or $sanitizedManagerLog -match "private-value|private-user" -or
      -not (Test-Path -LiteralPath (Join-Path $acceptanceOutputPath "update-1234567890abcdef.log") -PathType Leaf)) {
    throw "The installer acceptance did not retain and sanitize the unified update diagnostics."
  }
  [System.IO.File]::WriteAllText($runStatePath, '{"phase":"startup-failed"}')
  [System.IO.File]::WriteAllText($candidateRunPath, '{"phase":"completed"}')
  [System.IO.File]::WriteAllText($runtimeDiagnosticsPath, "runtime startup failure: token=private-value`n")
  [System.IO.File]::WriteAllText($activeManagerInstallerPath, "Error: active installer failure: token=private-value`n")
  [System.IO.File]::WriteAllText($managerRunOutputPath, "manager run failed: token=private-value`n")
  [System.IO.File]::WriteAllText($setupResultPath, "ERROR`nUnable to open release file node_modules/example.js: The system cannot find the file specified. token=private-value C:\Users\private-user\AppData\Local\NGTManager`n")
  $runtimeAcceptanceOutputPath = Join-Path $testRoot "runtime-acceptance-sanitized"
  & (Join-Path $PSScriptRoot "write-windows-studio-diagnostics.ps1") `
    -Stage installer-acceptance -Tag v2.0.16 -Commit ("a" * 40) -Version 2.0.16 `
    -SourcePaths @($runStatePath, $candidateRunPath, $runtimeDiagnosticsPath, $activeManagerInstallerPath, $managerRunOutputPath, $setupResultPath) `
    -OutputDirectory $runtimeAcceptanceOutputPath
  foreach ($fileName in @("run-state.json", "candidate-run.json", "acceptance-runtime-diagnostics.log", "active-manager-reinstall.log", "acceptance-manager-run.stdout.log", "setup-result-$setupResultId.txt")) {
    $captured = Get-Content -LiteralPath (Join-Path $runtimeAcceptanceOutputPath $fileName) -Raw
    if ($captured -match "private-value") {
      throw "Installer acceptance diagnostics exposed a protected token in $fileName."
    }
  }
  $capturedSetupResult = Get-Content -LiteralPath (Join-Path $runtimeAcceptanceOutputPath ("setup-result-" + $setupResultId + ".txt")) -Raw
  if ($capturedSetupResult -notmatch "node_modules/example\.js" -or $capturedSetupResult -match "private-user") {
    throw "Installer acceptance did not preserve the safe package failure detail."
  }
  if ((Get-Content -LiteralPath (Join-Path $runtimeAcceptanceOutputPath "acceptance-runtime-diagnostics.log") -Raw) -notmatch "runtime startup failure") {
    throw "The installer acceptance did not retain the manager diagnostic export."
  }
  $lifecycleNames = @("roundtrip-uninstall.log", "roundtrip-install.log", "baseline-uninstall.log", "uninstaller.log", "uninstall-result.json", "update-test.inno.log", "acceptance-ports.log")
  $lifecyclePaths = @()
  foreach ($name in $lifecycleNames) {
    $path = Join-Path $testRoot $name
    [System.IO.File]::WriteAllText($path, "failure step=remove error=5 recovery=retained password=fixture-secret")
    $lifecyclePaths += $path
  }
  $privatePath = Join-Path $testRoot "studio.json"
  [System.IO.File]::WriteAllText($privatePath, '{"password":"must-not-export"}')
  & (Join-Path $PSScriptRoot "write-windows-studio-diagnostics.ps1") -Stage installer-acceptance -Tag v2.0.16 -Commit ("a" * 40) -SourcePaths ($lifecyclePaths + $privatePath) -OutputDirectory $acceptanceOutputPath
  foreach ($name in $lifecycleNames) {
    $text = Get-Content -LiteralPath (Join-Path $acceptanceOutputPath $name) -Raw
    if ($text -notmatch "step=remove error=5 recovery=retained" -or $text -match "fixture-secret") { throw "Lifecycle diagnostic retention or redaction failed: $name" }
  }
  if (Test-Path -LiteralPath (Join-Path $acceptanceOutputPath "studio.json")) { throw "Private installation configuration was exported." }
  Write-Output "Shared-open diagnostic capture and sanitization passed, including uninstall and online Inno logs."
} finally {
  if ($writer) { $writer.Dispose() }
  if ((Split-Path -Leaf $testRoot) -notmatch '^ngt-diagnostics-test-[a-f0-9]{32}$' -or
      (Resolve-Path -LiteralPath $testRoot).Path -ne [System.IO.Path]::GetFullPath($testRoot)) { throw "Unexpected diagnostic fixture cleanup path." }
  Remove-Item -LiteralPath $testRoot -Recurse -Force
}
