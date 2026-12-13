param(
  [Parameter(Mandatory = $true)]
  [string]$InstallerPath,
  [Parameter(Mandatory = $true)]
  [string]$ExpectedVersion,
  [switch]$OnlineUpdateAcceptance,
  [switch]$ProductionUpdaterAcceptance,
  [string]$CandidateDirectory = "",
  [string]$AcceptanceUpdaterPath = "",
  [string]$AcceptanceProgressPath = "",
  [string]$BaselineVersion = "",
  [string]$BaselineInstallerPath = "",
  [string]$BaselineSha256 = "",
  [ValidateSet("missing", "interrupted", "unrecoverable")]
  [string]$BaselineRuntimeState = "missing",
  [switch]$UninstallBaselineFirst
)
$ErrorActionPreference = "Stop"

function Write-NgtAcceptanceProgress {
  param(
    [string]$Phase,
    [string]$Stage,
    [DateTime]$StageStartedAt,
    [string[]]$CompletedStages = @()
  )

  if ([string]::IsNullOrWhiteSpace($AcceptanceProgressPath)) { return }
  try {
    $record = [ordered]@{
      phase = $Phase
      stage = $Stage
      elapsedSeconds = [int][math]::Max(0, [math]::Floor(([DateTime]::UtcNow - $StageStartedAt).TotalSeconds))
      completedStages = @($CompletedStages)
      updatedAt = [DateTime]::UtcNow.ToString("o")
    }
    [System.IO.File]::WriteAllText($AcceptanceProgressPath, ($record | ConvertTo-Json -Depth 4 -Compress), [System.Text.UTF8Encoding]::new($false))
  } catch { }
}

function Wait-NgtInstallerProcess(
  [System.Diagnostics.Process]$Process,
  [string]$Description,
  [int]$TimeoutMinutes,
  [string[]]$ProgressPaths,
  [switch]$VerifyResponsiveWindow
) {
  $deadline = [DateTime]::UtcNow.AddMinutes($TimeoutMinutes)
  $lastProgress = @{}
  $responsiveSamples = 0
  $windowFailure = $null
  $pollMilliseconds = if ($VerifyResponsiveWindow) { 200 } else { 15000 }
  while (-not $Process.WaitForExit($pollMilliseconds)) {
    if ($VerifyResponsiveWindow -and -not $windowFailure) {
      foreach ($windowProcess in [Diagnostics.Process]::GetProcesses()) {
        try {
          if ($windowProcess.MainWindowHandle -eq [IntPtr]::Zero -or
              $windowProcess.SessionId -ne $Process.SessionId -or
              $windowProcess.MainWindowTitle -notlike '*NGTManager*' -or
              -not $windowProcess.MainModule.FileName.StartsWith($env:TEMP, [StringComparison]::OrdinalIgnoreCase)) { continue }
          $reply = [IntPtr]::Zero
          if ([NgtUninstallUiProbe]::SendMessageTimeout($windowProcess.MainWindowHandle, 0, [IntPtr]::Zero, [IntPtr]::Zero, 2, 2000, [ref]$reply) -eq [IntPtr]::Zero) {
            $windowError = [Runtime.InteropServices.Marshal]::GetLastWin32Error()
            if (-not [NgtUninstallUiProbe]::IsWindow($windowProcess.MainWindowHandle)) { continue }
            $windowFailure = "The uninstall window stopped responding for more than two seconds (process $($windowProcess.Id), title '$($windowProcess.MainWindowTitle)', Win32 error $windowError, prior responsive samples $responsiveSamples)."
            Write-Warning $windowFailure
            break
          }
          $responsiveSamples++
        } catch [System.ComponentModel.Win32Exception] { }
      }
    }
    foreach ($path in $ProgressPaths) {
      if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { continue }
      $lines = @(Get-Content -LiteralPath $path -Tail 3 -ErrorAction SilentlyContinue)
      $progress = [string]::Join(" | ", $lines)
      if (-not $progress -or $lastProgress[$path] -eq $progress) { continue }
      $lastProgress[$path] = $progress
      $progress = $progress `
        -replace '(?i)(password|secret|token|authorization)(\s*[:=]\s*)[^\s,;"]+', '$1$2[REDACTED]' `
        -replace '(?i)(postgres(?:ql)?://)[^:/\s]+:[^@\s]+@', '$1[REDACTED]@' `
        -replace '(?i)\bBearer\s+[A-Za-z0-9._~+/=-]+', 'Bearer [REDACTED]'
      Write-Output ("{0} progress ({1}): {2}" -f $Description, (Split-Path -Leaf $path), $progress)
    }
    if ($Process.HasExited) { break }
    if ([DateTime]::UtcNow -lt $deadline) { continue }

    Write-Output ("{0} exceeded its {1}-minute acceptance limit; stopping its process tree." -f $Description, $TimeoutMinutes)
    & (Join-Path $env:SystemRoot "System32\taskkill.exe") /PID $Process.Id /T /F | Out-Null
    if (-not $Process.WaitForExit(5000)) {
      Stop-Process -Id $Process.Id -Force -ErrorAction SilentlyContinue
      if (-not $Process.WaitForExit(5000)) {
        throw "$Description exceeded its acceptance limit and could not be stopped."
      }
    }
    throw "$Description exceeded its $TimeoutMinutes-minute acceptance limit."
  }
  $Process.Refresh()
  if ($windowFailure) { throw $windowFailure }
  if ($VerifyResponsiveWindow -and $responsiveSamples -eq 0) { throw 'No responsive uninstall progress window was observed.' }
}

function Invoke-NgtManagerCommand {
  param(
    [Parameter(Mandatory = $true)][string]$ManagerPath,
    [Parameter(Mandatory = $true)][string[]]$Arguments,
    [Parameter(Mandatory = $true)][string]$WorkingDirectory,
    [int]$TimeoutSeconds = 30
  )

  $startInfo = [System.Diagnostics.ProcessStartInfo]::new()
  $startInfo.FileName = $ManagerPath
  $startInfo.Arguments = [string]::Join(" ", $Arguments)
  $commandResultPath = $null
  if ($Arguments[0] -in @("reserve-update", "start-update", "clear-update-lock", "update-process", "diagnose-save", "diagnose-reveal")) {
    $commandResultPath = Join-Path ([System.IO.Path]::GetTempPath()) ("ngt-manager-command-" + [guid]::NewGuid().ToString() + ".txt")
    $startInfo.Arguments += ' --result-file "' + $commandResultPath + '"'
  }
  $startInfo.WorkingDirectory = $WorkingDirectory
  $startInfo.UseShellExecute = $false
  $startInfo.CreateNoWindow = $true
  $startInfo.RedirectStandardOutput = $true
  $startInfo.RedirectStandardError = $true
  $commandId = [guid]::NewGuid().ToString("N")
  $stdoutSource = "NgtManagerCommandStdout-$commandId"
  $stderrSource = "NgtManagerCommandStderr-$commandId"
  $stdoutLines = [System.Collections.Generic.List[string]]::new()
  $stderrLines = [System.Collections.Generic.List[string]]::new()
  $stdoutSubscription = $null
  $stderrSubscription = $null
  $process = [System.Diagnostics.Process]::new()
  $outputReadStarted = $false
  $errorReadStarted = $false
  try {
    $process.StartInfo = $startInfo
    $stdoutSubscription = Register-ObjectEvent -InputObject $process -EventName OutputDataReceived `
      -SourceIdentifier $stdoutSource
    $stderrSubscription = Register-ObjectEvent -InputObject $process -EventName ErrorDataReceived `
      -SourceIdentifier $stderrSource
    if (-not $process.Start()) { throw "NGTManager command did not start." }
    $process.BeginOutputReadLine()
    $outputReadStarted = $true
    $process.BeginErrorReadLine()
    $errorReadStarted = $true
    $commandStartedAt = [DateTime]::UtcNow
    if ($Arguments.Count -gt 0 -and $Arguments[0] -eq "start-update") {
      Write-NgtAcceptanceProgress -Phase "online-update" -Stage "starting-updater/waiting-for-manager" -StageStartedAt $commandStartedAt
    }
    $commandDeadline = $commandStartedAt.AddSeconds($TimeoutSeconds)
    while (-not $process.WaitForExit(100)) {
      $events = @(
        Get-Event -SourceIdentifier $stdoutSource -ErrorAction SilentlyContinue
        Get-Event -SourceIdentifier $stderrSource -ErrorAction SilentlyContinue
      )
      foreach ($eventRecord in $events) {
        if ($null -ne $eventRecord.SourceEventArgs.Data) {
          if ($eventRecord.SourceIdentifier -eq $stdoutSource) { $stdoutLines.Add($eventRecord.SourceEventArgs.Data) }
          else { $stderrLines.Add($eventRecord.SourceEventArgs.Data) }
        }
        Remove-Event -EventIdentifier $eventRecord.EventIdentifier -ErrorAction SilentlyContinue
      }
      if ([DateTime]::UtcNow -ge $commandDeadline -and -not $process.HasExited) {
        & (Join-Path $env:SystemRoot "System32\taskkill.exe") /PID $process.Id /T /F | Out-Null
        if (-not $process.WaitForExit(5000)) {
          Stop-Process -Id $process.Id -Force -ErrorAction SilentlyContinue
          if (-not $process.WaitForExit(5000)) {
            throw "NGTManager command '$($Arguments[0])' exceeded its ${TimeoutSeconds}-second timeout and could not be stopped."
          }
        }
        throw "NGTManager command '$($Arguments[0])' exceeded its ${TimeoutSeconds}-second timeout."
      }
    }
    $process.Refresh()
    if ($Arguments.Count -gt 0 -and $Arguments[0] -eq "start-update") {
      Write-NgtAcceptanceProgress -Phase "online-update" -Stage "starting-updater/reading-manager-result" -StageStartedAt ([DateTime]::UtcNow)
    }
    $drainDeadline = [DateTime]::UtcNow.AddMilliseconds(500)
    $stableSamples = 0
    while ([DateTime]::UtcNow -lt $drainDeadline -and $stableSamples -lt 3) {
      $events = @(
        Get-Event -SourceIdentifier $stdoutSource -ErrorAction SilentlyContinue
        Get-Event -SourceIdentifier $stderrSource -ErrorAction SilentlyContinue
      )
      if ($events.Count -eq 0) { $stableSamples++ }
      else {
        $stableSamples = 0
        foreach ($eventRecord in $events) {
          if ($null -ne $eventRecord.SourceEventArgs.Data) {
            if ($eventRecord.SourceIdentifier -eq $stdoutSource) { $stdoutLines.Add($eventRecord.SourceEventArgs.Data) }
            else { $stderrLines.Add($eventRecord.SourceEventArgs.Data) }
          }
          Remove-Event -EventIdentifier $eventRecord.EventIdentifier -ErrorAction SilentlyContinue
        }
      }
      Start-Sleep -Milliseconds 50
    }
    $stdout = [string]::Join([Environment]::NewLine, $stdoutLines)
    $stderr = [string]::Join([Environment]::NewLine, $stderrLines)
    $text = (@($stdout, $stderr) | Where-Object { -not [string]::IsNullOrWhiteSpace($_) }) -join [Environment]::NewLine
    if ($commandResultPath) {
      if (-not (Test-Path -LiteralPath $commandResultPath -PathType Leaf)) { throw "The native manager did not publish its command result." }
      $nativeResult = [System.IO.File]::ReadAllText($commandResultPath)
      if ($nativeResult.StartsWith("SUCCESS`n")) { $text = $nativeResult.Substring(8) }
      elseif ($nativeResult.StartsWith("ERROR`n")) { $text = $nativeResult.Substring(6) }
      else { throw "The native manager command result has an invalid protocol." }
    }
    return [pscustomobject]@{ ExitCode = [int]$process.ExitCode; Text = $text.Trim(); Stdout = $stdout; Stderr = $stderr }
  } finally {
    if ($commandResultPath) { Remove-Item -LiteralPath $commandResultPath -Force -ErrorAction SilentlyContinue }
    if ($outputReadStarted) { try { $process.CancelOutputRead() } catch { } }
    if ($errorReadStarted) { try { $process.CancelErrorRead() } catch { } }
    foreach ($sourceIdentifier in @($stdoutSource, $stderrSource)) {
      foreach ($eventRecord in @(Get-Event -SourceIdentifier $sourceIdentifier -ErrorAction SilentlyContinue)) {
        Remove-Event -EventIdentifier $eventRecord.EventIdentifier -ErrorAction SilentlyContinue
      }
    }
    if ($stdoutSubscription) { Unregister-Event -SourceIdentifier $stdoutSource -ErrorAction SilentlyContinue }
    if ($stderrSubscription) { Unregister-Event -SourceIdentifier $stderrSource -ErrorAction SilentlyContinue }
    $process.Dispose()
  }
}
function Invoke-NgtBusinessDataProbe([string]$ReleaseRoot, [string]$Action, [string]$Code, [string]$SnapshotPath) {
  $probePath = Join-Path $PSScriptRoot "windows-studio-business-probe.cjs"
  $node = Join-Path $ReleaseRoot "runtime\node.exe"
  $client = Join-Path $ReleaseRoot ".next\standalone\node_modules\@prisma\client"
  & $node $probePath $Action (Join-Path $installRoot "state\application.env") $client $Code $SnapshotPath
  if ($LASTEXITCODE -ne 0) { throw "Isolated business database $Action probe failed." }
}

if ($env:GITHUB_ACTIONS -ne "true" -or $env:RUNNER_ENVIRONMENT -ne "github-hosted") {
  throw "Installer acceptance is restricted to a disposable GitHub-hosted Windows runner."
}

$installerPath = [System.IO.Path]::GetFullPath($InstallerPath)
$checksumPath = "$installerPath.sha256"
if (-not (Test-Path -LiteralPath $installerPath -PathType Leaf) -or
    -not (Test-Path -LiteralPath $checksumPath -PathType Leaf)) {
  throw "The Windows installer or its SHA256 file is missing."
}
$checksum = (Get-Content -LiteralPath $checksumPath -Raw).Trim()
if ($checksum -notmatch '^([A-Fa-f0-9]{64})\s+(.+)$' -or
    $Matches[2] -ne (Split-Path -Leaf $installerPath) -or
    (Get-FileHash -LiteralPath $installerPath -Algorithm SHA256).Hash -ne $Matches[1]) {
  throw "The Windows installer checksum is invalid."
}

$installRoot = Join-Path $env:LOCALAPPDATA "NGTManager"

function Resolve-NgtUninstallerPath {
  param(
    [Parameter(Mandatory = $true)][string]$UninstallCommand,
    [Parameter(Mandatory = $true)][string]$ExpectedInstallRoot
  )

  $match = [regex]::Match($UninstallCommand, '^\s*"(?<path>[^"]+\.exe)"(?:\s|$)', [System.Text.RegularExpressions.RegexOptions]::IgnoreCase)
  if (-not $match.Success) {
    $match = [regex]::Match($UninstallCommand, '^\s*(?<path>.+?\.exe)(?:\s|$)', [System.Text.RegularExpressions.RegexOptions]::IgnoreCase)
  }
  if (-not $match.Success) {
    throw "The NGTManager uninstall registration does not contain a valid executable path."
  }

  $uninstallerPath = [System.IO.Path]::GetFullPath($match.Groups["path"].Value)
  $expectedUninstallDirectory = [System.IO.Path]::GetFullPath((Join-Path $ExpectedInstallRoot "uninstall"))
  $actualUninstallDirectory = [System.IO.Path]::GetDirectoryName($uninstallerPath)
  if (-not [string]::Equals($actualUninstallDirectory, $expectedUninstallDirectory, [System.StringComparison]::OrdinalIgnoreCase)) {
    throw "The registered NGTManager uninstaller resolves outside the expected install directory."
  }
  if (-not (Test-Path -LiteralPath $uninstallerPath -PathType Leaf)) {
    throw "The registered NGTManager uninstaller does not exist: $uninstallerPath"
  }

  return $uninstallerPath
}

function Get-NgtRegisteredUninstallerPath {
  param([Parameter(Mandatory = $true)][string]$ExpectedInstallRoot)

  # Keep this key in sync with AppId in installer/windows-studio.iss.
  $registrationPath = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\{E7B1C553-4F5A-4239-A4C2-7DCA1DC27121}_is1"
  $registration = Get-ItemProperty -LiteralPath $registrationPath -ErrorAction Stop
  if ([string]$registration.DisplayName -ne "NGTManager") {
    throw "The current NGTManager uninstall registration does not match the installed application."
  }

  return Resolve-NgtUninstallerPath -UninstallCommand ([string]$registration.UninstallString) -ExpectedInstallRoot $ExpectedInstallRoot
}

$startupNames = @("NGTManager", "NGT Management System")
$startupRegistryPaths = @(
  "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run",
  "HKCU:\Software\Microsoft\Windows\CurrentVersion\RunOnce",
  "HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run",
  "HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run32",
  "HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\StartupFolder"
)
$startupFolderPaths = @(
  [Environment]::GetFolderPath("Startup"),
  [Environment]::GetFolderPath("CommonStartup")
)

function Assert-NoNgtStartupRegistration {
  param([string]$Context)
  foreach ($startupName in $startupNames) {
    foreach ($registryPath in $startupRegistryPaths) {
      if (Get-ItemProperty -LiteralPath $registryPath -Name $startupName -ErrorAction SilentlyContinue) {
        throw "$Context left an NGTManager startup entry in ${registryPath}: $startupName."
      }
    }
    foreach ($folderPath in $startupFolderPaths) {
      if (-not [string]::IsNullOrWhiteSpace($folderPath) -and
          (Test-Path -LiteralPath (Join-Path $folderPath "$startupName.lnk") -PathType Leaf)) {
        throw "$Context left an NGTManager startup shortcut in ${folderPath}: $startupName."
      }
    }
  }
}

function Assert-NoLegacyNgtStartupTask {
  param([Parameter(Mandatory = $true)][string]$Context)

  $schtasksPath = Join-Path $env:SystemRoot "System32\schtasks.exe"
  if (-not (Test-Path -LiteralPath $schtasksPath -PathType Leaf)) {
    throw "Could not verify the legacy NGTManager startup task during $Context."
  }

  $startInfo = [System.Diagnostics.ProcessStartInfo]::new()
  $startInfo.FileName = $schtasksPath
  $startInfo.Arguments = '/Query /TN "NGT Management System"'
  $startInfo.UseShellExecute = $false
  $startInfo.CreateNoWindow = $true
  $startInfo.RedirectStandardOutput = $true
  $startInfo.RedirectStandardError = $true
  $process = [System.Diagnostics.Process]::new()
  try {
    $process.StartInfo = $startInfo
    if (-not $process.Start()) {
      throw "Could not query the legacy NGTManager startup task during $Context."
    }
    $stdoutTask = $process.StandardOutput.ReadToEndAsync()
    $stderrTask = $process.StandardError.ReadToEndAsync()
    $process.WaitForExit()
    $null = $stdoutTask.GetAwaiter().GetResult()
    $null = $stderrTask.GetAwaiter().GetResult()
    $exitCode = $process.ExitCode
  } finally {
    $process.Dispose()
  }

  if ($exitCode -eq 0) {
    throw "$Context has the legacy NGTManager startup task registered."
  }
}

if (Test-Path -LiteralPath $installRoot) {
  throw "The disposable user already has an NGTManager directory."
}
Assert-NoNgtStartupRegistration -Context "The disposable user already"
Assert-NoLegacyNgtStartupTask -Context "initial installer check"
foreach ($port in @(3000, 55432, 55433)) {
  if (Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue) {
    throw "Installer acceptance port $port is already in use."
  }
}

$installationAttempted = $false
$cleanupSafe = $true
$cleanupProblems = New-Object 'System.Collections.Generic.List[string]'
$installerLog = Join-Path $env:RUNNER_TEMP "installer.log"
$activeManagerInstallerLog = Join-Path $env:RUNNER_TEMP "active-manager-reinstall.log"
$managerLog = Join-Path $installRoot "logs\manager.log"
$managerPath = Join-Path $installRoot "tools\NGTManager.exe"
$managerRunStdout = Join-Path $installRoot "logs\acceptance-manager-run.stdout.log"
$managerRunStderr = Join-Path $installRoot "logs\acceptance-manager-run.stderr.log"
$webProbeStderr = Join-Path $installRoot "logs\acceptance-web-update.stderr.log"
$webProbeStdout = Join-Path $installRoot "logs\acceptance-web-update.stdout.log"
$managerRunProcess = $null
$managerRunExitCode = $null
$previousTestApiUrl = $env:NGT_TEST_RELEASE_API_URL
$updateServerProcess = $null
$managerUninstallFailure = $null
$businessSnapshotPath = Join-Path $env:RUNNER_TEMP "ngt-manager-online-update-business.json"
$acceptanceStageStartedAt = [DateTime]::UtcNow
$baselineControlBytes = $null
$baselineStateBytes = $null
Write-NgtAcceptanceProgress -Phase "candidate-installation" -Stage "preparing" -StageStartedAt $acceptanceStageStartedAt
try {
  if ($BaselineRuntimeState -ne "missing" -and ([string]::IsNullOrWhiteSpace($BaselineVersion) -or $UninstallBaselineFirst)) {
    throw "Runtime recovery acceptance requires an installed baseline."
  }
  if ($OnlineUpdateAcceptance -and $ProductionUpdaterAcceptance) {
    throw "Online-update and production-updater acceptance modes are mutually exclusive."
  }
  if ($OnlineUpdateAcceptance -or $ProductionUpdaterAcceptance) {
    if (-not $CandidateDirectory) {
      throw "Update acceptance requires the verified candidate directory."
    }
    if ($OnlineUpdateAcceptance -and -not (Test-Path -LiteralPath $AcceptanceUpdaterPath -PathType Leaf)) {
      throw "Online-update acceptance requires the acceptance updater."
    }
    $manifestPath = Join-Path $CandidateDirectory "release-manifest.json"
    if (-not (Test-Path -LiteralPath $manifestPath -PathType Leaf)) {
      throw "Online-update acceptance is missing the verified candidate manifest."
    }
    $candidateManifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
    if ($candidateManifest.version -ne $ExpectedVersion -or
        $candidateManifest.sha -ine $env:GITHUB_SHA -or
        $candidateManifest.tag -ne "v$ExpectedVersion") {
      throw "Online-update acceptance candidate does not match the expected version and commit."
    }
    foreach ($asset in $candidateManifest.assets) {
      $assetPath = Join-Path $CandidateDirectory ([string]$asset.name)
      if (-not (Test-Path -LiteralPath $assetPath -PathType Leaf) -or
          (Get-Item -LiteralPath $assetPath).Length -ne [long]$asset.size -or
          (Get-FileHash -LiteralPath $assetPath -Algorithm SHA256).Hash.ToLowerInvariant() -ne [string]$asset.sha256) {
        throw "Online-update candidate asset failed exact-SHA verification: $($asset.name)"
      }
    }
  }
  $installationAttempted = $true
  $baselineBusinessCode = $null
  $baselineBusinessSnapshot = Join-Path $env:RUNNER_TEMP "baseline-business.json"
  if ($BaselineVersion) {
    $publishedBaselines = @("2.0.26", "2.0.27")
    if ($BaselineVersion -ne "2.0.25" -and $BaselineVersion -notin $publishedBaselines) { throw "Unsupported published compatibility baseline." }
    $baselineDirectory = Join-Path $env:RUNNER_TEMP "baseline-assets"
    New-Item -ItemType Directory -Path $baselineDirectory -Force | Out-Null
    $baselineName = "ngt-studio-windows-setup-v$BaselineVersion.exe"
    $baselinePath = Join-Path $baselineDirectory $baselineName
    if ($BaselineInstallerPath) {
      if ($BaselineSha256 -notmatch '^[a-fA-F0-9]{64}$' -or (Get-FileHash -LiteralPath $BaselineInstallerPath -Algorithm SHA256).Hash -ine $BaselineSha256) {
        throw "Recorded local baseline checksum is invalid."
      }
      Copy-Item -LiteralPath $BaselineInstallerPath -Destination $baselinePath
    } else {
      if ($BaselineVersion -notin $publishedBaselines) { throw "v2.0.25 is a local candidate, not a public Release; supply its recorded installer and SHA256." }
      $baselineUrl = "https://github.com/JayWangsj/ngt1/releases/download/v$BaselineVersion/$baselineName"
      Invoke-WebRequest -Uri $baselineUrl -OutFile $baselinePath -UseBasicParsing
      $checksumPath = $baselinePath + ".sha256"
      Invoke-WebRequest -Uri ($baselineUrl + ".sha256") -OutFile $checksumPath -UseBasicParsing
      $checksum = (Get-Content -LiteralPath $checksumPath -Raw).Trim()
      $checksumMatch = [regex]::Match($checksum, '^([a-fA-F0-9]{64})\s+(.+)$')
      if (-not $checksumMatch.Success -or $checksumMatch.Groups[2].Value.Trim() -cne $baselineName -or
          (Get-FileHash -LiteralPath $baselinePath -Algorithm SHA256).Hash -ine $checksumMatch.Groups[1].Value) {
        throw "Published baseline checksum is invalid."
      }
    }
    $baselineLog = Join-Path $env:RUNNER_TEMP "baseline-installer.log"
    $baselineInstaller = Start-Process -FilePath $baselinePath -ArgumentList @("/VERYSILENT", "/SUPPRESSMSGBOXES", "/NORESTART", "/LOG=$baselineLog") -WindowStyle Hidden -PassThru
    Wait-NgtInstallerProcess -Process $baselineInstaller -Description "Published baseline installer" -TimeoutMinutes 15 -ProgressPaths @($baselineLog)
    if ($baselineInstaller.ExitCode -ne 0) { throw "Published baseline installation failed." }
    $baselineConfiguration = Get-Content -LiteralPath (Join-Path $installRoot "state\studio.json") -Raw | ConvertFrom-Json
    $baselineRegisteredUninstaller = Get-NgtRegisteredUninstallerPath -ExpectedInstallRoot $installRoot
    $baselineUninstallerHash = (Get-FileHash -LiteralPath $baselineRegisteredUninstaller -Algorithm SHA256).Hash
    if ($baselineConfiguration.version -cne $BaselineVersion) { throw "Published baseline version mismatch." }
    $baselineBusinessCode = "CI-BASELINE-" + [guid]::NewGuid().ToString("N")
    $baselineManager = Join-Path $installRoot "tools\NGTManager.exe"
    $env:NGT_MANAGER_ACCEPTANCE_HEADLESS = "1"
    $baselineProcess = Start-Process -FilePath $baselineManager -ArgumentList "run" -WorkingDirectory $installRoot -WindowStyle Hidden -PassThru
    $baselineReady = $false
    for ($attempt = 0; $attempt -lt 60; $attempt++) {
      try {
        $baselineHealth = Invoke-RestMethod -Uri "http://127.0.0.1:3000/api/health" -TimeoutSec 2
        if ($baselineHealth.status -eq "ok" -and $baselineHealth.currentVersion -eq $BaselineVersion) { $baselineReady = $true; break }
      } catch { }
      if ($baselineProcess.HasExited) { throw "Published baseline runtime exited before seeding." }
      Start-Sleep -Seconds 1
    }
    if (-not $baselineReady) { throw "Published baseline runtime did not become healthy." }
    Invoke-NgtBusinessDataProbe -ReleaseRoot $baselineConfiguration.activeRelease -Action "seed" -Code $baselineBusinessCode -SnapshotPath $baselineBusinessSnapshot
    $baselineStop = Invoke-NgtManagerCommand -ManagerPath $baselineManager -Arguments @("stop") -WorkingDirectory $installRoot
    if ($baselineStop.ExitCode -ne 0 -or -not $baselineProcess.WaitForExit(30000)) { throw "Published baseline runtime did not stop safely after seeding." }
    if ($UninstallBaselineFirst) {
      $baselineUninstaller = Get-NgtRegisteredUninstallerPath -ExpectedInstallRoot $installRoot
      $baselineUninstall = Start-Process -FilePath $baselineUninstaller -ArgumentList @("/VERYSILENT", "/SUPPRESSMSGBOXES", "/NORESTART") -WindowStyle Hidden -PassThru
      Wait-NgtInstallerProcess -Process $baselineUninstall -Description "Published baseline uninstall before reinstall" -TimeoutMinutes 10 -ProgressPaths @()
      if ($baselineUninstall.ExitCode -ne 0) { throw "Published baseline uninstall failed." }
      if (-not (Test-Path -LiteralPath (Join-Path $installRoot "data\postgres\PG_VERSION"))) { throw "Published baseline uninstall removed the business database." }
      if (Test-Path -LiteralPath $baselineConfiguration.activeRelease) { throw "Published baseline uninstall left the old active release." }
    }
    # Exercise the legacy path which previously spent the shutdown budget hashing files.
    $baselineRunState = Join-Path $installRoot "state\runtime\run-state.json"
    if ($BaselineRuntimeState -eq "missing") {
      if (Test-Path -LiteralPath $baselineRunState -PathType Leaf) { Remove-Item -LiteralPath $baselineRunState -Force }
    } else {
      $baselineStateBytes = [IO.File]::ReadAllBytes($baselineRunState)
      $databasePath = Join-Path $installRoot "data\postgres"
      $baselinePgCtl = Join-Path $baselineConfiguration.activeRelease "runtime\postgres\bin\pg_ctl.exe"
      if ($BaselineRuntimeState -eq "interrupted") {
        # A real immediate shutdown leaves crash recovery for the candidate backup verification.
        & $baselinePgCtl -D $databasePath -l (Join-Path $env:RUNNER_TEMP "baseline-crash.log") -w -t 60 start
        if ($LASTEXITCODE -ne 0) { throw "Unable to start the disposable crash-recovery baseline." }
        & $baselinePgCtl -D $databasePath -m immediate -w -t 30 stop
        if ($LASTEXITCODE -ne 0) { throw "Unable to interrupt the disposable baseline." }
        $baselineControlTool = Join-Path $baselineConfiguration.activeRelease "runtime\postgres\bin\pg_controldata.exe"
        $controlState = & $baselineControlTool -D $databasePath
        if ($LASTEXITCODE -ne 0 -or ($controlState -join "`n") -notmatch 'in production') {
          throw "The disposable interruption did not leave a real crash-recovery state."
        }
      } else {
        $baselineControlPath = Join-Path $databasePath "global\pg_control"
        $baselineControlBytes = [IO.File]::ReadAllBytes($baselineControlPath)
        [IO.File]::WriteAllBytes($baselineControlPath, [byte[]]::new($baselineControlBytes.Length))
        $corruptControlHash = (Get-FileHash -LiteralPath $baselineControlPath -Algorithm SHA256).Hash
        $originalDatabaseFiles = @{}
        Get-ChildItem -LiteralPath $databasePath -Recurse -File | ForEach-Object {
          $originalDatabaseFiles[$_.FullName] = (Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash
        }
      }
      $interruptedState = [Text.Encoding]::UTF8.GetString($baselineStateBytes) | ConvertFrom-Json
      $interruptedState.phase = "database-stop-unconfirmed"
      $interruptedState.databaseExitCode = 1
      $interruptedState.databaseElapsedMs = 30077
      [IO.File]::WriteAllText($baselineRunState, ($interruptedState | ConvertTo-Json -Depth 8), [Text.UTF8Encoding]::new($false))
    }
  }
  $acceptanceStageStartedAt = [DateTime]::UtcNow
  Write-NgtAcceptanceProgress -Phase "candidate-installation" -Stage "running-installer" -StageStartedAt $acceptanceStageStartedAt
  Write-Output "Starting the verified Windows installer; progress will be reported from its install logs."
  $installer = Start-Process -FilePath $installerPath `
    -ArgumentList @("/VERYSILENT", "/SUPPRESSMSGBOXES", "/NORESTART", "/LOG=$installerLog") `
    -WindowStyle Hidden -PassThru
  Wait-NgtInstallerProcess -Process $installer -Description "Windows installer" `
    -TimeoutMinutes 30 -ProgressPaths @($installerLog, $managerLog)
  if ($BaselineRuntimeState -eq "unrecoverable") {
    if ($installer.ExitCode -eq 0) { throw "The installer accepted an unrecoverable database." }
    $retainedUninstaller = Get-NgtRegisteredUninstallerPath -ExpectedInstallRoot $installRoot
    if ($retainedUninstaller -cne $baselineRegisteredUninstaller -or
        (Get-FileHash -LiteralPath $retainedUninstaller -Algorithm SHA256).Hash -cne $baselineUninstallerHash) {
      throw "Failed installation replaced the previous registered uninstaller."
    }
    $failedTransaction = Get-Content -LiteralPath (Join-Path $installRoot "state\transaction.json") -Raw | ConvertFrom-Json
    $retainedConfig = Get-Content -LiteralPath (Join-Path $installRoot "state\studio.json") -Raw | ConvertFrom-Json
    if ($failedTransaction.migrationStarted -or -not $failedTransaction.failure -or
        $retainedConfig.activeRelease -cne $baselineConfiguration.activeRelease -or
        (Get-FileHash -LiteralPath $baselineControlPath -Algorithm SHA256).Hash -cne $corruptControlHash) {
      throw "Backup verification failure changed the original database, lost its failure code, or activated the candidate."
    }
    $retainedDatabaseFiles = @(Get-ChildItem -LiteralPath $databasePath -Recurse -File)
    if ($retainedDatabaseFiles.Count -ne $originalDatabaseFiles.Count) { throw "Original database file inventory changed after failed verification." }
    foreach ($databaseFile in $retainedDatabaseFiles) {
      if ($originalDatabaseFiles[$databaseFile.FullName] -cne (Get-FileHash -LiteralPath $databaseFile.FullName -Algorithm SHA256).Hash) {
        throw "Original database bytes changed after failed backup verification."
      }
    }
    $backupControl = Join-Path $failedTransaction.backupRoot "database\global\pg_control"
    if ((Get-FileHash -LiteralPath $backupControl -Algorithm SHA256).Hash -cne $corruptControlHash) {
      throw "The original database backup was not preserved."
    }
    $verificationLog = Join-Path $failedTransaction.backupRoot "verification.log"
    if (-not (Test-Path -LiteralPath $verificationLog -PathType Leaf)) { throw "Database verification evidence is missing." }
    $failureManager = Join-Path $failedTransaction.candidateRelease "tools\NGTManager.exe"
    $failureReportPath = Join-Path $env:RUNNER_TEMP "expected-backup-failure-diagnostics.txt"
    $exportResult = Invoke-NgtManagerCommand -ManagerPath $failureManager -Arguments @("diagnose-export", $failureReportPath, $installerLog) -WorkingDirectory $installRoot
    if ($exportResult.ExitCode -ne 0) { throw "Cannot export the expected backup verification failure." }
    $failureReport = Get-Content -LiteralPath $failureReportPath -Raw
    if ($failureReport -notmatch '"failureRecorded":true' -or
        $failureReport -notmatch 'DATABASE_BACKUP_VERIFICATION_FAILED' -or
        $failureReport -notmatch '(?i)(checkpoint|control file|database files)') {
      throw "Unified diagnostics omitted the specific backup failure or its transaction result."
    }
    Write-Output "Unrecoverable database correctly blocked migration and activation; original data and raw backup retained."
    return
  }
  if ($installer.ExitCode -ne 0) {
    throw "The Windows installer exited with code $($installer.ExitCode)."
  }
  Write-NgtAcceptanceProgress -Phase "candidate-installation" -Stage "complete" -StageStartedAt $acceptanceStageStartedAt

  $configurationPath = Join-Path $installRoot "state\studio.json"
  if (-not (Test-Path -LiteralPath $configurationPath -PathType Leaf)) {
    throw "The installer did not write the stable Studio configuration."
  }
  $configuration = Get-Content -LiteralPath $configurationPath -Raw | ConvertFrom-Json
  if ($BaselineRuntimeState -eq "interrupted") {
    $recoveredState = Get-Content -LiteralPath (Join-Path $installRoot "state\runtime\run-state.json") -Raw | ConvertFrom-Json
    if ($recoveredState.recoveredFromPhase -cne "database-stop-unconfirmed" -or
        $recoveredState.recoveryReason -cne "STALE_RUNTIME_STATE_VERIFIED_STOPPED") {
      throw "Candidate did not verify and record the interrupted runtime recovery."
    }
  }
  $releaseRoot = [System.IO.Path]::GetFullPath([string]$configuration.activeRelease)
  $metadataPath = Join-Path $releaseRoot "studio-release.json"
  if (-not (Test-Path -LiteralPath $metadataPath -PathType Leaf)) {
    throw "The installer did not activate a complete Studio release."
  }
  $metadata = Get-Content -LiteralPath $metadataPath -Raw | ConvertFrom-Json
  if ([string]$metadata.version -ne $ExpectedVersion) {
    throw "Installed release version does not match the verified build artifact."
  }
  if ([System.IO.Path]::GetFullPath([string]$configuration.installRoot) -ne [System.IO.Path]::GetFullPath($installRoot) -or
      [System.IO.Path]::GetFullPath([string]$configuration.dataRoot) -ne [System.IO.Path]::GetFullPath((Join-Path $installRoot "data"))) {
    throw "The installed manager configuration points outside the per-user NGTManager directories."
  }
  if (-not (Test-Path -LiteralPath (Join-Path $releaseRoot "runtime\node.exe"))) {
    throw "The installed release is missing its verified Node runtime."
  }
  $statusCommand = Invoke-NgtManagerCommand -ManagerPath $managerPath -Arguments @("status") -WorkingDirectory $installRoot
  $statusResult = $statusCommand.Text
  $statusExitCode = $statusCommand.ExitCode
  if ($statusExitCode -ne 0) {
    throw "NGTManager status failed with exit code $statusExitCode."
  }
  if ([string]::IsNullOrWhiteSpace($statusResult)) {
    throw "NGTManager returned an empty status result."
  }
  $managerStatus = $statusResult | ConvertFrom-Json
  if (-not $managerStatus.installed -or
      $managerStatus.transactionStage -ne "Committed" -or
      [string]$managerStatus.version -ne [string]$metadata.version) {
    throw "NGTManager did not report a committed installation of the verified release."
  }
  Assert-NoNgtStartupRegistration -Context "NGTManager"
  Assert-NoLegacyNgtStartupTask -Context "installation"
  if (Get-NetTCPConnection -LocalPort 3000 -State Listen -ErrorAction SilentlyContinue) {
    throw "A silent first install unexpectedly started the application."
  }
  $activeUpgradeBaselineVersion = $null
  if (-not $OnlineUpdateAcceptance -and -not $ProductionUpdaterAcceptance) {
    $versionParts = $ExpectedVersion.Split(".")
    if ($versionParts.Count -ne 3 -or [int]$versionParts[2] -lt 1) {
      throw "Active-manager installer acceptance requires a three-part patch version above zero."
    }
    $activeUpgradeBaselineVersion = "{0}.{1}.{2}" -f $versionParts[0], $versionParts[1], ([int]$versionParts[2] - 1)
    $configuration.version = $activeUpgradeBaselineVersion
    $metadata.version = $activeUpgradeBaselineVersion
    [System.IO.File]::WriteAllText(
      $configurationPath,
      (($configuration | ConvertTo-Json -Depth 8) + [Environment]::NewLine),
      [System.Text.UTF8Encoding]::new($false)
    )
    [System.IO.File]::WriteAllText(
      $metadataPath,
      (($metadata | ConvertTo-Json -Depth 8) + [Environment]::NewLine),
      [System.Text.UTF8Encoding]::new($false)
    )
    Write-Output "Prepared the disposable installed version $activeUpgradeBaselineVersion for the active-manager overwrite acceptance."
  }
  $previousHeadlessAcceptance = $env:NGT_MANAGER_ACCEPTANCE_HEADLESS
  try {
    $env:NGT_MANAGER_ACCEPTANCE_HEADLESS = "1"
    $managerRunProcess = Start-Process -FilePath $managerPath -ArgumentList "run" `
      -WorkingDirectory $installRoot -RedirectStandardOutput $managerRunStdout `
      -RedirectStandardError $managerRunStderr -WindowStyle Hidden -PassThru
  } finally {
    if ($null -eq $previousHeadlessAcceptance) {
      Remove-Item Env:\NGT_MANAGER_ACCEPTANCE_HEADLESS -ErrorAction SilentlyContinue
    } else {
      $env:NGT_MANAGER_ACCEPTANCE_HEADLESS = $previousHeadlessAcceptance
    }
  }

  $health = $null
  for ($attempt = 0; $attempt -lt 180; $attempt++) {
    try {
      $health = Invoke-RestMethod -Uri "http://127.0.0.1:3000/api/health" -TimeoutSec 5
      if ([string]$health.status -eq "ok" -and
          [string]$health.currentVersion -eq [string]$metadata.version -and
          [string]$health.buildCommit -ieq $env:GITHUB_SHA) { break }
    } catch { }
    $managerRunProcess.Refresh()
    if ($managerRunProcess.HasExited) {
      $managerRunExitCode = $managerRunProcess.ExitCode
      break
    }
    Start-Sleep -Seconds 1
  }
  if (-not $health -or [string]$health.status -ne "ok" -or
      [string]$health.currentVersion -ne [string]$metadata.version -or
      [string]$health.buildCommit -ine $env:GITHUB_SHA) {
    $runState = if ($null -ne $managerRunExitCode) {
      "The NGTManager run process exited with code $managerRunExitCode before health was confirmed."
    } else {
      "The NGTManager run process remained active but health was not confirmed."
    }
    throw "The installed Studio did not report the exact candidate version and commit as healthy. $runState"
  }

  if ($baselineBusinessCode) {
    Invoke-NgtBusinessDataProbe -ReleaseRoot $releaseRoot -Action "verify" -Code $baselineBusinessCode -SnapshotPath $baselineBusinessSnapshot
    Write-Output "Published v$BaselineVersion compatibility and business-data preservation passed."
  }

  if ($activeUpgradeBaselineVersion) {
    $baselineRunStatePath = Join-Path $installRoot "state\runtime\run-state.json"
    $baselineRunState = Get-Content -LiteralPath $baselineRunStatePath -Raw | ConvertFrom-Json
    $baselineRunId = [string]$baselineRunState.runId
    $baselineRunProcessId = [int]$managerRunProcess.Id
    $baselineRunProcessStartTimeUtc = $managerRunProcess.StartTime.ToUniversalTime()
    $baselineRunProcessStartUnixNanoseconds = [decimal](
      $baselineRunProcessStartTimeUtc.Ticks - 621355968000000000
    ) * 100
    $activeManagerInstallerStartedAtUtc = [DateTime]::UtcNow
    $previousHeadlessAcceptance = $env:NGT_MANAGER_ACCEPTANCE_HEADLESS
    try {
      $env:NGT_MANAGER_ACCEPTANCE_HEADLESS = "1"
      $activeManagerInstaller = Start-Process -FilePath $installerPath `
        -ArgumentList @("/VERYSILENT", "/SUPPRESSMSGBOXES", "/NORESTART", "/LOG=$activeManagerInstallerLog") `
        -WindowStyle Hidden -PassThru
    } finally {
      if ($null -eq $previousHeadlessAcceptance) {
        Remove-Item Env:\NGT_MANAGER_ACCEPTANCE_HEADLESS -ErrorAction SilentlyContinue
      } else {
        $env:NGT_MANAGER_ACCEPTANCE_HEADLESS = $previousHeadlessAcceptance
      }
    }
    Wait-NgtInstallerProcess -Process $activeManagerInstaller `
      -Description "Installer over a running NGTManager" -TimeoutMinutes 30 `
      -ProgressPaths @($activeManagerInstallerLog, $managerLog)
    if ($activeManagerInstaller.ExitCode -ne 0) {
      throw "The installer over a running NGTManager exited with code $($activeManagerInstaller.ExitCode)."
    }
    if (-not $managerRunProcess.WaitForExit(30000)) {
      throw "The previously running NGTManager remained alive 30 seconds after the installer handoff."
    }
    $managerRunProcess.Refresh()
    $baselineRunProcessExitObservedAtUtc = [DateTime]::UtcNow
    $managerRunExitCode = $null
    try { $managerRunExitCode = $managerRunProcess.ExitCode } catch { }
    if ($null -eq $managerRunExitCode) {
      $managerRunOutput = if (Test-Path -LiteralPath $managerRunStdout -PathType Leaf) {
        Get-Content -LiteralPath $managerRunStdout -Raw
      } else {
        ""
      }
      $cleanStopConfirmed = @($managerRunOutput -split "`r?`n" | ForEach-Object { $_.Trim() }) -contains "NGTManager stopped."
      if (-not $cleanStopConfirmed) {
        throw "The previously running NGTManager exited, but its exit code was unavailable and the log did not confirm a clean stop."
      }
    } elseif ($managerRunExitCode -ne 0) {
      throw "The previously running NGTManager exited with code $managerRunExitCode during the installer handoff."
    }
    $eventsDirectory = Join-Path $installRoot "logs\diagnostics\events"
    $shutdownEvents = @(
      Get-ChildItem -LiteralPath $eventsDirectory -Filter "events-manager-db-*.jsonl" -File -ErrorAction Stop |
        ForEach-Object {
          foreach ($eventLine in Get-Content -LiteralPath $_.FullName) {
            $event = $null
            try { $event = $eventLine | ConvertFrom-Json -ErrorAction Stop } catch { continue }
            if ([string]$event.component -eq "manager") {
              $eventUtcMatch = [regex]::Match($eventLine, '"utcTime"\s*:\s*"(?<value>[^"]+)"')
              if (-not $eventUtcMatch.Success) {
                throw "A manager shutdown event did not contain a valid UTC timestamp."
              }
              $eventUtcTicks = [DateTimeOffset]::Parse(
                $eventUtcMatch.Groups["value"].Value,
                [Globalization.CultureInfo]::InvariantCulture
              ).UtcDateTime.Ticks
              $event | Add-Member -MemberType NoteProperty -Name "shutdownUtcTicks" -Value $eventUtcTicks -Force
              $event
            }
          }
        }
    )
    $applicationStop = @($shutdownEvents |
      Where-Object {
        if ($_.eventCode -ne "runtime.shutdown.phase.completed" -or $_.phase -ne "application") {
          return $false
        }
        $processStartIdentity = [regex]::Match(
          [string]$_.processStartId,
          '^(?<processId>\d+)-(?<unixNanoseconds>\d+)$'
        )
        if (-not $processStartIdentity.Success -or
            [int]$processStartIdentity.Groups["processId"].Value -ne $baselineRunProcessId) {
          return $false
        }
        $eventStartUnixNanoseconds = [decimal]::Parse(
          $processStartIdentity.Groups["unixNanoseconds"].Value,
          [Globalization.CultureInfo]::InvariantCulture
        )
        [Math]::Abs($eventStartUnixNanoseconds - $baselineRunProcessStartUnixNanoseconds) -le [decimal]30000000000 -and
          [long]$_.shutdownUtcTicks -ge $baselineRunProcessStartTimeUtc.Ticks -and
          [long]$_.shutdownUtcTicks -ge $activeManagerInstallerStartedAtUtc.Ticks -and
          [long]$_.shutdownUtcTicks -le $baselineRunProcessExitObservedAtUtc.Ticks
      } |
      Sort-Object { [long]$_.shutdownUtcTicks } |
      Select-Object -Last 1)
    if ($applicationStop.Count -ne 1) {
      throw "The active-manager installer handoff did not record application shutdown for the original manager process identity."
    }
    $applicationStoppedAt = [long]$applicationStop[0].shutdownUtcTicks
    $databaseStop = @($shutdownEvents |
      Where-Object {
        $_.eventCode -eq "runtime.shutdown.phase.completed" -and
        $_.phase -eq "database" -and
        [long]$_.shutdownUtcTicks -gt $applicationStoppedAt
      } |
      Sort-Object { [long]$_.shutdownUtcTicks } |
      Select-Object -First 1)
    if ($databaseStop.Count -ne 1) {
      throw "The active-manager installer handoff did not record database shutdown after application shutdown."
    }
    $databaseStoppedAt = [long]$databaseStop[0].shutdownUtcTicks
    $finalStop = @($shutdownEvents |
      Where-Object {
        $_.eventCode -eq "runtime.shutdown.completed" -and
        $_.phase -eq "final" -and
        [long]$_.shutdownUtcTicks -gt $databaseStoppedAt
      } |
      Sort-Object { [long]$_.shutdownUtcTicks } |
      Select-Object -First 1)
    if ($finalStop.Count -ne 1) {
      throw "The active-manager installer handoff did not record final shutdown after database shutdown."
    }
    foreach ($shutdownEvent in @($applicationStop[0], $databaseStop[0], $finalStop[0])) {
      if ([string]$shutdownEvent.severity -ne "info" -or [string]$shutdownEvent.errorCode -ne "none") {
        throw "The active-manager installer handoff recorded an unsuccessful shutdown phase."
      }
    }
    $configuration = Get-Content -LiteralPath $configurationPath -Raw | ConvertFrom-Json
    $releaseRoot = [System.IO.Path]::GetFullPath([string]$configuration.activeRelease)
    $metadataPath = Join-Path $releaseRoot "studio-release.json"
    $metadata = Get-Content -LiteralPath $metadataPath -Raw | ConvertFrom-Json
    if ([string]$metadata.version -ne $ExpectedVersion -or [string]$metadata.commit -ine $env:GITHUB_SHA) {
      throw "The active-manager overwrite did not commit the exact candidate release."
    }

    $health = $null
    $newRunState = $null
    for ($attempt = 0; $attempt -lt 180; $attempt++) {
      try {
        $health = Invoke-RestMethod -Uri "http://127.0.0.1:3000/api/health" -TimeoutSec 5
        $newRunState = Get-Content -LiteralPath $baselineRunStatePath -Raw | ConvertFrom-Json
        if ([string]$health.status -eq "ok" -and
            [string]$health.currentVersion -eq $ExpectedVersion -and
            [string]$health.buildCommit -ieq $env:GITHUB_SHA -and
            [string]$newRunState.runId -ne $baselineRunId -and
            [string]$newRunState.phase -eq "running") { break }
      } catch { }
      Start-Sleep -Seconds 1
    }
    if (-not $health -or [string]$health.status -ne "ok" -or
        [string]$health.currentVersion -ne $ExpectedVersion -or
        [string]$health.buildCommit -ine $env:GITHUB_SHA -or
        -not $newRunState -or [string]$newRunState.runId -eq $baselineRunId -or
        [string]$newRunState.phase -ne "running") {
      throw "The installer did not restart the previously active runtime on the exact candidate."
    }
    Write-Output "Installer safely stopped and restarted the active NGTManager on the exact candidate."
  }

  if ($OnlineUpdateAcceptance -or $ProductionUpdaterAcceptance) {
    if ($OnlineUpdateAcceptance) {
      $updateServer = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, 0)
      $updateServer.Start()
      $updatePort = [int]$updateServer.LocalEndpoint.Port
      $updateServer.Stop()
      $serverScript = Join-Path $PSScriptRoot "windows-studio-updater-acceptance-server.cjs"
      $serverLog = Join-Path $env:RUNNER_TEMP "ngt-candidate-api.log"
      $serverArguments = '"{0}" "{1}" {2}' -f $CandidateDirectory, $manifestPath, $updatePort
      $updateServerProcess = Start-Process -FilePath (Get-Command node.exe -ErrorAction Stop).Source `
        -ArgumentList ('"{0}" {1}' -f $serverScript, $serverArguments) `
        -WorkingDirectory $env:GITHUB_WORKSPACE -RedirectStandardOutput $serverLog `
        -RedirectStandardError ($serverLog + ".error") -WindowStyle Hidden -PassThru
      $env:NGT_TEST_RELEASE_API_URL = "http://127.0.0.1:$updatePort"
      $serverReady = $false
      $serverDeadline = [DateTime]::UtcNow.AddSeconds(15)
      do {
        try {
          Invoke-RestMethod -Uri ($env:NGT_TEST_RELEASE_API_URL + "/health") -TimeoutSec 1 | Out-Null
          $serverReady = $true
          break
        } catch { }
        if ($updateServerProcess.HasExited) { throw "The exact-SHA candidate API server exited during startup." }
        Start-Sleep -Milliseconds 200
      } while ([DateTime]::UtcNow -lt $serverDeadline)
      if (-not $serverReady) { throw "The exact-SHA candidate API server did not become ready." }
    } else {
      $releaseTag = "v$ExpectedVersion"
      $ghPath = (Get-Command gh.exe -ErrorAction Stop).Source
      $releaseOutput = & $ghPath release view $releaseTag --repo "JayWangsj/ngt1" --json tagName,isDraft,assets,body
      if ($LASTEXITCODE -ne 0) { throw "The exact candidate Draft Release is not readable through the isolated GitHub CLI credentials." }
      $release = ($releaseOutput | Out-String) | ConvertFrom-Json
      $expectedMarker = "<!-- ngt-release-build:v1 tag=$releaseTag sha=$env:GITHUB_SHA version=$ExpectedVersion identity=$($candidateManifest.buildIdentity) -->"
      if ($release.tagName -cne $releaseTag -or -not $release.isDraft -or
          -not ([string]$release.body).Contains($expectedMarker)) {
        throw "Production updater acceptance requires the exact candidate to remain a Draft Release."
      }
      $expectedAssets = @($candidateManifest.assets | ForEach-Object name | Sort-Object)
      $releaseAssets = @($release.assets | ForEach-Object name | Sort-Object)
      if (Compare-Object -ReferenceObject $expectedAssets -DifferenceObject $releaseAssets) {
        throw "The authenticated Draft Release asset inventory does not match the exact candidate."
      }
      foreach ($asset in $candidateManifest.assets) {
        $remote = @($release.assets | Where-Object name -eq $asset.name)
        if ($remote.Count -ne 1 -or [long]$remote[0].size -ne [long]$asset.size) {
          throw "The authenticated Draft Release asset size is incorrect: $($asset.name)"
        }
        if ($remote[0].digest -and [string]$remote[0].digest -ine "sha256:$($asset.sha256)") {
          throw "The authenticated Draft Release asset digest is incorrect: $($asset.name)"
        }
      }
    }
    if ($ProductionUpdaterAcceptance) {
      # Expose the exact Draft metadata to the real UI; NGTUpdater still reads the Draft from GitHub.
      $updateServer = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, 0)
      $updateServer.Start()
      $updatePort = [int]$updateServer.LocalEndpoint.Port
      $updateServer.Stop()
      $serverScript = Join-Path $PSScriptRoot "windows-studio-updater-acceptance-server.cjs"
      $serverLog = Join-Path $env:RUNNER_TEMP "ngt-candidate-api.log"
      $serverArguments = '"{0}" "{1}" {2}' -f $CandidateDirectory, $manifestPath, $updatePort
      $updateServerProcess = Start-Process -FilePath (Get-Command node.exe -ErrorAction Stop).Source `
        -ArgumentList ('"{0}" {1}' -f $serverScript, $serverArguments) `
        -WorkingDirectory $env:GITHUB_WORKSPACE -RedirectStandardOutput $serverLog `
        -RedirectStandardError ($serverLog + ".error") -WindowStyle Hidden -PassThru
      $env:NGT_TEST_RELEASE_API_URL = "http://127.0.0.1:$updatePort"
      $serverReady = $false
      $serverDeadline = [DateTime]::UtcNow.AddSeconds(15)
      do {
        try {
          Invoke-RestMethod -Uri ($env:NGT_TEST_RELEASE_API_URL + "/health") -TimeoutSec 1 | Out-Null
          $serverReady = $true
          break
        } catch { }
        if ($updateServerProcess.HasExited) { throw "The exact-SHA candidate API server exited during startup." }
        Start-Sleep -Milliseconds 200
      } while ([DateTime]::UtcNow -lt $serverDeadline)
      if (-not $serverReady) { throw "The exact-SHA candidate API server did not become ready." }
    }
  $managerPath = Join-Path $installRoot "tools\NGTManager.exe"
    $testBaselineVersion = "0.0.0-acceptance.0"
    $configuration.version = $testBaselineVersion
    [System.IO.File]::WriteAllText(
      $configurationPath,
      ($configuration | ConvertTo-Json -Depth 20) + "`n",
      [System.Text.UTF8Encoding]::new($false)
    )
    $metadata.version = $testBaselineVersion
    [System.IO.File]::WriteAllText(
      $metadataPath,
      ($metadata | ConvertTo-Json -Depth 100) + "`n",
      [System.Text.UTF8Encoding]::new($false)
    )
    if ($OnlineUpdateAcceptance) {
      Copy-Item -LiteralPath $AcceptanceUpdaterPath `
        -Destination (Join-Path $installRoot "tools\NGTUpdater.exe") -Force
    }

    $businessCode = "CI-UPDATE-" + [guid]::NewGuid().ToString("N")
    $acceptanceStageStartedAt = [DateTime]::UtcNow
    Write-NgtAcceptanceProgress -Phase "online-update" -Stage "seeding-business-data" -StageStartedAt $acceptanceStageStartedAt
    Invoke-NgtBusinessDataProbe -ReleaseRoot $releaseRoot -Action "seed" `
      -Code $businessCode -SnapshotPath $businessSnapshotPath

    if ($OnlineUpdateAcceptance -or $ProductionUpdaterAcceptance) {
      $beforeWebStop = Invoke-NgtManagerCommand -ManagerPath $managerPath -Arguments @("stop") -WorkingDirectory $installRoot
      if ($beforeWebStop.ExitCode -ne 0 -or -not $managerRunProcess.WaitForExit(30000)) {
        throw "The initial runtime did not stop before restarting the real web update fixture."
      }
    }

    $updateStatusPath = Join-Path $installRoot "state\update-status.json"
    if ($OnlineUpdateAcceptance -or $ProductionUpdaterAcceptance) {
      $previousHeadless = $env:NGT_MANAGER_ACCEPTANCE_HEADLESS
      try {
        $env:NGT_MANAGER_ACCEPTANCE_HEADLESS = "1"
        $webUpdateProcess = Start-Process -FilePath $managerPath -ArgumentList "run" -WorkingDirectory $installRoot -WindowStyle Hidden -PassThru
        $webDeadline = [DateTime]::UtcNow.AddSeconds(60)
        do {
          try {
            $webHealth = Invoke-RestMethod -Uri "http://127.0.0.1:3000/api/health" -TimeoutSec 2
            if ($webHealth.status -eq "ok" -and $webHealth.buildCommit -eq $env:GITHUB_SHA) { break }
          } catch { }
          if ($webUpdateProcess.HasExited) { throw "The installed runtime exited before the real web update probe." }
          Start-Sleep -Milliseconds 500
        } while ([DateTime]::UtcNow -lt $webDeadline)
        if (-not $webHealth -or $webHealth.status -ne "ok") { throw "The real web update probe runtime did not become ready." }
        $diagnosticSave = Invoke-NgtManagerCommand -ManagerPath $managerPath -Arguments @("diagnose-save", [guid]::NewGuid().ToString()) -WorkingDirectory $installRoot
        if ($diagnosticSave.ExitCode -ne 0) { throw "The installed manager could not save a diagnostic report through the web command protocol." }
        $savedDiagnostic = $diagnosticSave.Stdout | ConvertFrom-Json
        $savedDiagnosticPath = Join-Path ([Environment]::GetFolderPath("MyDocuments")) ("NGTManager\diagnostics\" + [string]$savedDiagnostic.reportId)
        if (-not (Test-Path -LiteralPath $savedDiagnosticPath -PathType Leaf) -or (Get-Item -LiteralPath $savedDiagnosticPath).Length -gt 15MB) {
          throw "The standard-user diagnostic report was not saved within its size limit."
        }
        # A used installation can contain image cache written by an older Next build.
        # Keep candidate-package verification strict; only the installed-release policy accepts these files.
        foreach ($cacheRoot in @(".next/cache/images/acceptance-cache", ".next/standalone/.local/device-button-production/cache/images/acceptance-cache")) {
          $cacheDirectory = Join-Path $releaseRoot $cacheRoot
          New-Item -ItemType Directory -Path $cacheDirectory -Force | Out-Null
          [IO.File]::WriteAllBytes((Join-Path $cacheDirectory "14400.1796271078982.hash.etag.png"), [Convert]::FromBase64String("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2Xb8AAAAASUVORK5CYII="))
        }
        Write-NgtAcceptanceProgress -Phase "online-update" -Stage "starting-updater/real-web-entry" -StageStartedAt ([DateTime]::UtcNow)
        $webProbe = Invoke-NgtManagerCommand -ManagerPath (Get-Command node).Source `
          -Arguments @(('"' + (Join-Path $env:GITHUB_WORKSPACE "tests\release\windows-studio-start-update-ui.mjs") + '"'), $ExpectedVersion) `
          -WorkingDirectory $env:GITHUB_WORKSPACE -TimeoutSeconds 1500
        [System.IO.File]::WriteAllText($webProbeStdout, $webProbe.Stdout)
        [System.IO.File]::WriteAllText($webProbeStderr, $webProbe.Stderr)
        if ($webProbe.ExitCode -ne 0) { throw "The real browser update-entry acceptance failed (exit $($webProbe.ExitCode))." }
        $startStatus = $webProbe.Stdout | ConvertFrom-Json
        $updateId = [string]$startStatus.updateId
      } finally {
        if ($null -eq $previousHeadless) { Remove-Item Env:\NGT_MANAGER_ACCEPTANCE_HEADLESS -ErrorAction SilentlyContinue }
        else { $env:NGT_MANAGER_ACCEPTANCE_HEADLESS = $previousHeadless }
      }
    }

    $updateDeadline = [DateTime]::UtcNow.AddMinutes(20)
    $updateStatus = $null
    $lastReportedUpdateStage = ""
    $nextProgressWriteAt = [DateTime]::UtcNow
    do {
      if (Test-Path -LiteralPath $updateStatusPath -PathType Leaf) {
        try { $updateStatus = Get-Content -LiteralPath $updateStatusPath -Raw | ConvertFrom-Json } catch { }
      }
      if ($updateStatus -and $updateStatus.updateId -eq $updateId) {
        $reportedUpdateStage = "{0}/{1}" -f [string]$updateStatus.status, [string]$updateStatus.stage
        if ($reportedUpdateStage -ne $lastReportedUpdateStage) {
          $lastReportedUpdateStage = $reportedUpdateStage
          $acceptanceStageStartedAt = [DateTime]::UtcNow
          $nextProgressWriteAt = [DateTime]::UtcNow
        }
        if ([DateTime]::UtcNow -ge $nextProgressWriteAt) {
          Write-NgtAcceptanceProgress -Phase "online-update" -Stage $reportedUpdateStage -StageStartedAt $acceptanceStageStartedAt -CompletedStages @($updateStatus.completedStages)
          $nextProgressWriteAt = [DateTime]::UtcNow.AddSeconds(10)
        }
        if ($updateStatus.status -eq "failed" -or $updateStatus.status -eq "interrupted") {
          throw "The Rust online updater failed at stage $($updateStatus.stage)."
        }
        if ($updateStatus.status -eq "complete") { break }
      }
      if ($updateServerProcess -and $updateServerProcess.HasExited) { throw "The exact-SHA candidate API server stopped during update acceptance." }
      Start-Sleep -Seconds 2
    } while ([DateTime]::UtcNow -lt $updateDeadline)
    if (-not $updateStatus -or $updateStatus.updateId -ne $updateId -or $updateStatus.status -ne "complete" -or
        $updateStatus.buildCommit -ine $env:GITHUB_SHA -or $updateStatus.actualVersion -ne $ExpectedVersion) {
      $lastStage = if ($lastReportedUpdateStage) { $lastReportedUpdateStage } else { "no matching update state" }
      throw "The Rust online updater did not complete within 20 minutes (last stage: $lastStage)."
    }
    $acceptanceStageStartedAt = [DateTime]::UtcNow
    Write-NgtAcceptanceProgress -Phase "online-update" -Stage "checking-updater-exit" -StageStartedAt $acceptanceStageStartedAt -CompletedStages @($updateStatus.completedStages)

    $processDeadline = [DateTime]::UtcNow.AddMinutes(2)
    do {
      $processCommand = Invoke-NgtManagerCommand -ManagerPath $managerPath -Arguments @("update-process", $updateId) -WorkingDirectory $installRoot
      $processExitCode = $processCommand.ExitCode
      $processText = $processCommand.Text
      $processResult = $null
      try { $processResult = $processText | ConvertFrom-Json } catch { }
      if ($processExitCode -ne 0 -or -not $processResult -or $null -eq $processResult.active) {
        throw "NGTManager could not inspect the online updater process lease."
      }
      $processActive = [bool]$processResult.active
      if (-not $processActive) { break }
      Start-Sleep -Seconds 1
    } while ([DateTime]::UtcNow -lt $processDeadline)
    if ($processActive) { throw "The Rust online updater did not release its process lease." }

    $acceptanceStageStartedAt = [DateTime]::UtcNow
    Write-NgtAcceptanceProgress -Phase "online-update" -Stage "verifying-business-data" -StageStartedAt $acceptanceStageStartedAt -CompletedStages @($updateStatus.completedStages)
    # The retained browser probe already confirmed completion through the web
    # status endpoint. Do not mask a web cleanup failure with a native command.
    if (Test-Path -LiteralPath (Join-Path $installRoot "state\update.lock")) {
      throw "NGTManager left the online update lock after successful completion."
    }

    $configuration = Get-Content -LiteralPath $configurationPath -Raw | ConvertFrom-Json
    $releaseRoot = [System.IO.Path]::GetFullPath([string]$configuration.activeRelease)
    $metadataPath = Join-Path $releaseRoot "studio-release.json"
    $metadata = Get-Content -LiteralPath $metadataPath -Raw | ConvertFrom-Json
    if ($configuration.version -ne $ExpectedVersion -or $metadata.version -ne $ExpectedVersion -or
        $metadata.commit -ine $env:GITHUB_SHA) {
      throw "The online updater activated a release with the wrong version or commit."
    }
    if (-not (Test-Path -LiteralPath (Join-Path $installRoot "data\postgres\PG_VERSION")) -or
        @(Get-ChildItem -LiteralPath (Join-Path $installRoot "backups") -Directory -ErrorAction SilentlyContinue).Count -eq 0) {
      throw "The online update did not preserve the database and create an operation backup."
    }
    Invoke-NgtBusinessDataProbe -ReleaseRoot $releaseRoot -Action "verify" `
      -Code $businessCode -SnapshotPath $businessSnapshotPath
    Write-NgtAcceptanceProgress -Phase "online-update" -Stage "complete" -StageStartedAt $acceptanceStageStartedAt -CompletedStages @($updateStatus.completedStages)
  } else {
    $releaseManagerPath = Join-Path $releaseRoot "tools\NGTManager.exe"
    $repairArguments = 'repair "{0}"' -f $releaseRoot
    $previousHeadlessAcceptance = $env:NGT_MANAGER_ACCEPTANCE_HEADLESS
    try {
      $env:NGT_MANAGER_ACCEPTANCE_HEADLESS = "1"
      $repair = Start-Process -FilePath $releaseManagerPath -ArgumentList $repairArguments `
        -WindowStyle Hidden -PassThru
    } finally {
      if ($null -eq $previousHeadlessAcceptance) {
        Remove-Item Env:\NGT_MANAGER_ACCEPTANCE_HEADLESS -ErrorAction SilentlyContinue
      } else {
        $env:NGT_MANAGER_ACCEPTANCE_HEADLESS = $previousHeadlessAcceptance
      }
    }
    Wait-NgtInstallerProcess -Process $repair -Description "NGTManager repair" `
      -TimeoutMinutes 30 -ProgressPaths @($managerLog)
    if ($repair.ExitCode -ne 0) {
      throw "NGTManager could not repair the verified candidate package."
    }
    if (-not (Test-Path -LiteralPath (Join-Path $installRoot "data\postgres\PG_VERSION")) -or
        @(Get-ChildItem -LiteralPath (Join-Path $installRoot "backups") -Directory -ErrorAction SilentlyContinue).Count -eq 0) {
      throw "NGTManager repair did not preserve the database and create a verified backup."
    }
  }

  & (Join-Path $PSScriptRoot "verify-windows-studio-runtime.ps1") `
    -ReleaseRoot $releaseRoot -ExpectedVersion ([string]$metadata.version) `
    -ExpectedCommit $env:GITHUB_SHA
  if ($businessCode) {
    $reinstallBusinessCode = $businessCode
    $reinstallSnapshot = $businessSnapshotPath
  } elseif ($baselineBusinessCode) {
    $reinstallBusinessCode = $baselineBusinessCode
    $reinstallSnapshot = $baselineBusinessSnapshot
  } else {
    $reinstallBusinessCode = "CI-REINSTALL-" + [guid]::NewGuid().ToString("N")
    $reinstallSnapshot = Join-Path $env:RUNNER_TEMP "reinstall-business.json"
    Invoke-NgtBusinessDataProbe -ReleaseRoot $releaseRoot -Action "seed" -Code $reinstallBusinessCode -SnapshotPath $reinstallSnapshot
  }
  # Native shutdown has a 90-second safety budget; the harness must allow its final result.
  $managerUninstall = Invoke-NgtManagerCommand -ManagerPath $managerPath -Arguments @("uninstall") -WorkingDirectory $installRoot -TimeoutSeconds 120
  if ($managerUninstall.ExitCode -ne 0) {
    $uninstallDetails = $managerUninstall.Text
    $uninstallDetails = Protect-NgtAcceptanceDiagnosticText -Text $uninstallDetails -Secrets $diagnosticSecrets
    $uninstallDetails = [regex]::Replace($uninstallDetails, "[`r`n]+", " ").Trim()
    if ($uninstallDetails.Length -gt 400) { $uninstallDetails = $uninstallDetails.Substring(0, 400) }
    if ($uninstallDetails) {
      $managerUninstallFailure = "exit code $($managerUninstall.ExitCode): $uninstallDetails"
      throw "NGTManager safe-uninstall command failed with $managerUninstallFailure"
    }
    $managerUninstallFailure = "exit code $($managerUninstall.ExitCode), no diagnostic text"
    throw "NGTManager safe-uninstall command failed with $managerUninstallFailure"
  }

  Write-Output "NGTManager safe-uninstall command passed."
  $uninstallResultPath = Join-Path $installRoot "state\uninstall-result.json"
  $preparedUninstallResult = Get-Content -LiteralPath $uninstallResultPath -Raw | ConvertFrom-Json
  if ($preparedUninstallResult.outcome -ne "pending" -or [string]::IsNullOrWhiteSpace([string]$preparedUninstallResult.operationId)) {
    throw "NGTManager safe-uninstall did not write a pending program-removal receipt."
  }
  $preparedUninstallId = [string]$preparedUninstallResult.operationId
  $roundTripUninstaller = Get-NgtRegisteredUninstallerPath -ExpectedInstallRoot $installRoot
  $roundTripLog = Join-Path $env:RUNNER_TEMP "roundtrip-uninstall.log"
  if (-not ('NgtUninstallUiProbe' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class NgtUninstallUiProbe {
  [DllImport("user32.dll")]
  [return: MarshalAs(UnmanagedType.Bool)]
  public static extern bool IsWindow(IntPtr hwnd);
  [DllImport("user32.dll", SetLastError=true)]
  public static extern IntPtr SendMessageTimeout(IntPtr hwnd, uint message, IntPtr wparam, IntPtr lparam, uint flags, uint timeout, out IntPtr result);
}
'@
  }
  $roundTrip = Start-Process -FilePath $roundTripUninstaller -ArgumentList @("/SILENT", "/SUPPRESSMSGBOXES", "/NORESTART", "/LOG=$roundTripLog") -WindowStyle Hidden -PassThru
  Wait-NgtInstallerProcess -Process $roundTrip -Description "Round-trip uninstaller" -TimeoutMinutes 10 -ProgressPaths @($roundTripLog) -VerifyResponsiveWindow
  if ($roundTrip.ExitCode -ne 0) { throw "Round-trip uninstall failed: $($roundTrip.ExitCode)." }
  $removalResult = $null
  $removalStatus = "receipt-missing"
  $removalDeadline = [DateTime]::UtcNow.AddSeconds(10)
  do {
    if (Test-Path -LiteralPath $uninstallResultPath -PathType Leaf) {
      try {
        $candidateRemovalResult = Get-Content -LiteralPath $uninstallResultPath -Raw | ConvertFrom-Json
        $removalStatus = "operation=$([string]$candidateRemovalResult.operationId); outcome=$([string]$candidateRemovalResult.outcome)"
        if ([string]$candidateRemovalResult.operationId -ne $preparedUninstallId -and
            [string]$candidateRemovalResult.outcome -eq "complete") {
          $removalResult = $candidateRemovalResult
          break
        }
      } catch {
        $removalStatus = "receipt-invalid"
      }
    }
    if ([DateTime]::UtcNow -ge $removalDeadline) { break }
    Start-Sleep -Milliseconds 100
  } while ($true)
  if ($null -eq $removalResult) {
    throw "Uninstall did not confirm program removal within 10 seconds (last receipt: $removalStatus)."
  }
  foreach ($programDirectory in @("releases", "tools", "assets")) {
    if (Test-Path -LiteralPath (Join-Path $installRoot $programDirectory)) { throw "Uninstall left program files: $programDirectory." }
  }
  if (-not (Test-Path -LiteralPath (Join-Path $installRoot "data\postgres\PG_VERSION"))) { throw "Uninstall removed the retained business database." }
  $roundTripInstallLog = Join-Path $env:RUNNER_TEMP "roundtrip-install.log"
  $roundTripInstall = Start-Process -FilePath $installerPath -ArgumentList @("/VERYSILENT", "/SUPPRESSMSGBOXES", "/NORESTART", "/LOG=$roundTripInstallLog") -WindowStyle Hidden -PassThru
  Wait-NgtInstallerProcess -Process $roundTripInstall -Description "Reinstall after program removal" -TimeoutMinutes 30 -ProgressPaths @($roundTripInstallLog)
  if ($roundTripInstall.ExitCode -ne 0) { throw "Reinstall after program removal failed: $($roundTripInstall.ExitCode)." }
  $configuration = Get-Content -LiteralPath $configurationPath -Raw | ConvertFrom-Json
  $releaseRoot = [string]$configuration.activeRelease
  $previousHeadlessAcceptance = $env:NGT_MANAGER_ACCEPTANCE_HEADLESS
  try {
    $env:NGT_MANAGER_ACCEPTANCE_HEADLESS = "1"
    $managerRunProcess = Start-Process -FilePath $managerPath -ArgumentList "run" -WorkingDirectory $installRoot -WindowStyle Hidden -PassThru
    $roundTripDeadline = [DateTime]::UtcNow.AddMinutes(3)
    $roundTripReady = $false
    do {
      try {
        $roundTripHealth = Invoke-RestMethod -Uri "http://127.0.0.1:3000/api/health" -TimeoutSec 2
        if ($roundTripHealth.status -eq "ok" -and $roundTripHealth.currentVersion -eq $ExpectedVersion -and $roundTripHealth.buildCommit -ieq $env:GITHUB_SHA) { $roundTripReady = $true; break }
      } catch { }
      if ($managerRunProcess.HasExited) { throw "Reinstalled runtime exited before health verification." }
      Start-Sleep -Milliseconds 500
    } while ([DateTime]::UtcNow -lt $roundTripDeadline)
    if (-not $roundTripReady) { throw "Reinstalled runtime failed exact-SHA health verification." }
    Invoke-NgtBusinessDataProbe -ReleaseRoot $releaseRoot -Action "verify" -Code $reinstallBusinessCode -SnapshotPath $reinstallSnapshot
  } finally {
    if ($null -eq $previousHeadlessAcceptance) { Remove-Item Env:\NGT_MANAGER_ACCEPTANCE_HEADLESS -ErrorAction SilentlyContinue }
    else { $env:NGT_MANAGER_ACCEPTANCE_HEADLESS = $previousHeadlessAcceptance }
  }
  Write-Output "Uninstall and same-version reinstall preserved the business snapshot."
  & (Join-Path $PSScriptRoot "test-windows-studio-runtime-recovery.ps1") -ExpectedVersion $ExpectedVersion
  Invoke-NgtBusinessDataProbe -ReleaseRoot $releaseRoot -Action "verify" -Code $reinstallBusinessCode -SnapshotPath $reinstallSnapshot
  Write-Output "Windows installer acceptance passed for v$($metadata.version)."
} catch {
  $primaryFailureMessage = Protect-NgtAcceptanceDiagnosticText -Text $_.Exception.Message -Secrets $diagnosticSecrets
  $primaryFailureMessage = [regex]::Replace([string]$primaryFailureMessage, '[\r\n]+', ' ').Trim()
  if ($primaryFailureMessage.Length -gt 400) { $primaryFailureMessage = $primaryFailureMessage.Substring(0, 400) }
  if ($primaryFailureMessage) { $cleanupProblems.Add("primary failure: $primaryFailureMessage") }
  try {
    $portDiagnosticsPath = Join-Path $env:RUNNER_TEMP "acceptance-ports.log"
    $listeners = @(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object { $_.LocalPort -in @(3000, 55432, 55433) })
    $portDetails = @($listeners | Select-Object LocalAddress, LocalPort, OwningProcess | ConvertTo-Json -Depth 3)
    foreach ($ownerId in @($listeners.OwningProcess | Sort-Object -Unique)) {
      $portDetails += Get-CimInstance Win32_Process -Filter "ProcessId=$ownerId" -ErrorAction SilentlyContinue | Select-Object ProcessId, Name, ExecutablePath | ConvertTo-Json -Depth 3
    }
    $portDetails += & netsh.exe interface ipv4 show excludedportrange protocol=tcp
    [System.IO.File]::WriteAllText($portDiagnosticsPath, ($portDetails -join "`n"), [System.Text.UTF8Encoding]::new($false))
    $runtimeDiagnosticsPath = Join-Path $env:RUNNER_TEMP "acceptance-runtime-diagnostics.log"
    if (Test-Path -LiteralPath $managerPath -PathType Leaf) {
      $installerLogForDiagnostics = if (Test-Path -LiteralPath $activeManagerInstallerLog -PathType Leaf) {
        $activeManagerInstallerLog
      } else {
        $installerLog
      }
      $runtimeDiagnostics = Invoke-NgtManagerCommand -ManagerPath $managerPath `
        -Arguments @("diagnose-export", $runtimeDiagnosticsPath, $installerLogForDiagnostics) `
        -WorkingDirectory $installRoot
      if ($runtimeDiagnostics.ExitCode -ne 0) {
        Write-Warning "The installed manager could not export its structured diagnostics."
      }
    }
    $diagnosticSources = @(
      $installerLog,
      $portDiagnosticsPath,
      (Join-Path $env:RUNNER_TEMP "roundtrip-uninstall.log"),
      (Join-Path $env:RUNNER_TEMP "roundtrip-install.log"),
      $activeManagerInstallerLog,
      $managerLog,
      $managerRunStdout,
      $managerRunStderr,
      $webProbeStderr,
      $webProbeStdout,
      $runtimeDiagnosticsPath,
      (Join-Path $installRoot "logs\database.log"),
      (Join-Path $installRoot "logs\application.log")
    )
    $diagnosticSources += Join-Path $installRoot "state\update-status.json"
    $diagnosticSources += Join-Path $installRoot "state\uninstall-result.json"
    $diagnosticSources += Join-Path $installRoot "state\runtime\candidate-run.json"
    $diagnosticSources += Join-Path $installRoot "state\runtime\run-state.json"
    $diagnosticSources += @(Get-ChildItem -LiteralPath (Join-Path $installRoot "logs") -File -Filter "update-*.log" -ErrorAction SilentlyContinue | Select-Object -ExpandProperty FullName)
    foreach ($logPath in @($installerLog, $activeManagerInstallerLog)) {
      if (-not (Test-Path -LiteralPath $logPath -PathType Leaf)) { continue }
      $attemptLog = Get-Content -LiteralPath $logPath -Raw -ErrorAction SilentlyContinue
      $attemptMatch = [regex]::Match($attemptLog, 'NGTManager install attempt ID: (?<id>[A-Za-z0-9-]{1,64})')
      if ($attemptMatch.Success) {
        $attemptId = $attemptMatch.Groups["id"].Value
        $setupResult = Join-Path ([System.IO.Path]::GetTempPath()) ("NGTManager-setup-result-" + $attemptId + ".txt")
        if (Test-Path -LiteralPath $setupResult -PathType Leaf) {
          $diagnosticSources += $setupResult
        }
        $documents = [Environment]::GetFolderPath([Environment+SpecialFolder]::MyDocuments)
        $attemptDiagnostics = Join-Path $documents ("NGTManager-diagnostics-" + $attemptId + ".txt")
        if (Test-Path -LiteralPath $attemptDiagnostics -PathType Leaf) {
          $diagnosticSources += $attemptDiagnostics
        }
      }
    }
    $diagnosticSources += @(Get-ChildItem -LiteralPath (Join-Path $installRoot "logs") -File -Filter "migration-*.log" -ErrorAction SilentlyContinue | Select-Object -ExpandProperty FullName)
    & (Join-Path $PSScriptRoot "write-windows-studio-diagnostics.ps1") `
      -Stage "installer-acceptance" -Tag ("v" + $ExpectedVersion) -Commit $env:GITHUB_SHA `
      -Version $ExpectedVersion -Message $_.Exception.Message -SourcePaths $diagnosticSources -EmitToConsole
  } catch {
    Write-Warning "Sanitized installer diagnostics could not be written."
  }
  throw
} finally {
  if ($null -ne $baselineControlBytes) {
    # Restore only this fixture's deliberate damage, after proving its database is stopped.
    & $baselinePgCtl -D $databasePath status
    if ($LASTEXITCODE -ne 3) { throw "Cannot safely restore the disposable corruption fixture." }
    # pg_ctl status=3 is the expected successful proof that this fixture is stopped.
    $global:LASTEXITCODE = 0
    [IO.File]::WriteAllBytes($baselineControlPath, $baselineControlBytes)
    [IO.File]::WriteAllBytes($baselineRunState, $baselineStateBytes)
  }
  if ($updateServerProcess) {
    try {
      $updateServerProcess.Refresh()
      if (-not $updateServerProcess.HasExited) {
        $updateServerProcess.Kill()
        if (-not $updateServerProcess.WaitForExit(5000)) {
          throw "The candidate API server did not exit after cleanup."
        }
      }
    } catch {
      $cleanupSafe = $false
      $cleanupProblems.Add("online-update-api")
      Write-Warning ("Online-update acceptance API cleanup failed: " + $_.Exception.Message)
    }
  }
  if ($null -eq $previousTestApiUrl) { Remove-Item Env:\NGT_TEST_RELEASE_API_URL -ErrorAction SilentlyContinue }
  else { $env:NGT_TEST_RELEASE_API_URL = $previousTestApiUrl }
  if ($installationAttempted) {
    $allowInnoUninstall = $true
    if ((Test-Path -LiteralPath $managerPath -PathType Leaf) -and
        (Test-Path -LiteralPath (Join-Path $installRoot "state\studio.json") -PathType Leaf)) {
      try {
        $runtimeStop = Invoke-NgtManagerCommand -ManagerPath $managerPath `
          -Arguments @("stop") -WorkingDirectory $installRoot -TimeoutSeconds 120
        if ($runtimeStop.ExitCode -ne 0) {
          throw "NGTManager did not confirm a safe runtime stop."
        }
      } catch {
        $allowInnoUninstall = $false
        $cleanupSafe = $false
        $cleanupProblems.Add("runtime-stop-unconfirmed")
        Write-Warning "Installer acceptance could not confirm a safe runtime stop; the installation was retained."
      }
    }
    $uninstaller = $null
    $uninstallerResolutionFailure = $null
    if ($allowInnoUninstall) {
      try {
        $uninstaller = Get-NgtRegisteredUninstallerPath -ExpectedInstallRoot $installRoot
      } catch {
        $uninstallerResolutionFailure = [regex]::Replace([string]$_.Exception.Message, "[\r\n]+", " ")
      }
    }
    if ($allowInnoUninstall -and $uninstaller) {
      try {
        $uninstallerLog = Join-Path $env:RUNNER_TEMP "uninstaller.log"
        $uninstallProcess = Start-Process -FilePath $uninstaller `
          -ArgumentList @("/VERYSILENT", "/SUPPRESSMSGBOXES", "/NORESTART", "/LOG=$uninstallerLog") `
          -WindowStyle Hidden -PassThru
        Wait-NgtInstallerProcess -Process $uninstallProcess `
          -Description "Windows installer acceptance uninstaller" `
          -TimeoutMinutes 5 -ProgressPaths @($uninstallerLog)
        if ($uninstallProcess.ExitCode -ne 0) {
          throw "The Windows installer acceptance uninstaller exited with code $($uninstallProcess.ExitCode)."
        }
        if (-not (Test-Path -LiteralPath (Join-Path $installRoot "data\postgres\PG_VERSION")) -or
            -not (Test-Path -LiteralPath (Join-Path $installRoot "state\studio.json"))) {
          throw "The uninstaller did not retain the business database and manager state."
        }
        Assert-NoNgtStartupRegistration -Context "The uninstaller"
        Assert-NoLegacyNgtStartupTask -Context "uninstallation"
      } catch {
        $cleanupSafe = $false
        $cleanupMessage = [regex]::Replace([string]$_.Exception.Message, "[\r\n]+", " ")
        if (-not [string]::IsNullOrWhiteSpace([string]$uninstallerLog) -and
            (Test-Path -LiteralPath $uninstallerLog -PathType Leaf)) {
          try {
            $uninstallerLogTail = @(Get-Content -LiteralPath $uninstallerLog -Tail 8 -ErrorAction Stop) -join " | "
            $uninstallerLogTail = [regex]::Replace($uninstallerLogTail, "[\r\n]+", " ")
            if ($uninstallerLogTail.Length -gt 250) { $uninstallerLogTail = $uninstallerLogTail.Substring($uninstallerLogTail.Length - 250) }
            if ($uninstallerLogTail) { $cleanupMessage += "; log tail: $uninstallerLogTail" }
          } catch { $cleanupMessage += "; uninstaller log could not be read" }
        }
        if ($cleanupMessage.Length -gt 600) { $cleanupMessage = $cleanupMessage.Substring(0, 600) }
        $cleanupProblems.Add("uninstaller: $cleanupMessage")
        Write-Warning ("Installer acceptance cleanup failed: " + $cleanupMessage)
        try {
          & (Join-Path $PSScriptRoot "write-windows-studio-diagnostics.ps1") `
            -Stage "installer-acceptance" -Tag ("v" + $ExpectedVersion) -Commit $env:GITHUB_SHA `
            -Version $ExpectedVersion -Message $primaryFailureMessage -SourcePaths @($uninstallerLog) -EmitToConsole
        } catch { Write-Warning "The uninstall cleanup log could not be retained." }
      }
    } elseif ($allowInnoUninstall -and (Test-Path -LiteralPath (Join-Path $installRoot "state\studio.json"))) {
      $cleanupSafe = $false
      $missingUninstallerReason = "missing-uninstaller"
      if ($uninstallerResolutionFailure) {
        if ($uninstallerResolutionFailure.Length -gt 400) { $uninstallerResolutionFailure = $uninstallerResolutionFailure.Substring(0, 400) }
        $missingUninstallerReason += ": $uninstallerResolutionFailure"
      }
      $cleanupProblems.Add($missingUninstallerReason)
      Write-Warning "Installer acceptance could not find its uninstaller; retained the isolated installation."
    }
  }
  if ($managerUninstallFailure) {
    $cleanupSafe = $false
    $cleanupProblems.Add("manager safe-uninstall: $managerUninstallFailure")
  }
  if ($cleanupSafe) {
    foreach ($port in @(3000, 55432, 55433)) {
      if (Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue) {
        $cleanupSafe = $false
        $cleanupProblems.Add("listener-port-$port")
        Write-Warning "Installer acceptance left port $port open; no process was stopped by the test cleanup."
      }
    }
  }
  if (-not $cleanupSafe) {
    $reason = if ($cleanupProblems.Count) { $cleanupProblems -join ", " } else { "unclassified" }
    throw "Windows installer acceptance cleanup could not be verified ($reason)."
  }
  if (Test-Path -LiteralPath $installRoot) {
    $expectedInstallRoot = [System.IO.Path]::GetFullPath((Join-Path $env:LOCALAPPDATA "NGTManager"))
    if ([System.IO.Path]::GetFullPath($installRoot) -ne $expectedInstallRoot) {
      throw "Refusing to remove an unexpected installer acceptance directory."
    }
    $cleanupDeadline = [DateTime]::UtcNow.AddSeconds(60)
    while (Test-Path -LiteralPath $installRoot) {
      try {
        Remove-Item -LiteralPath $installRoot -Recurse -Force -ErrorAction Stop
      } catch {
        if ([DateTime]::UtcNow -ge $cleanupDeadline) {
          throw "Unable to remove the isolated installer acceptance directory within 60 seconds."
        }
      }
      if (Test-Path -LiteralPath $installRoot) {
        if ([DateTime]::UtcNow -ge $cleanupDeadline) {
          throw "The isolated installer acceptance directory remains after cleanup."
        }
        Start-Sleep -Milliseconds 100
      }
    }
  }
}
