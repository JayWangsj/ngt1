param(
  [Parameter(Mandatory = $true)][string]$BaselineManager,
  [Parameter(Mandatory = $true)][string]$CandidateManager,
  [string]$OutputDirectory = ".local/diagnostics-benchmark"
)
$ErrorActionPreference = "Stop"
$baseline = (Resolve-Path -LiteralPath $BaselineManager).Path
$candidate = (Resolve-Path -LiteralPath $CandidateManager).Path
$workspace = [IO.Path]::GetFullPath($OutputDirectory)
New-Item -ItemType Directory -Path $workspace -Force | Out-Null
$fixture = Join-Path $workspace ([guid]::NewGuid().ToString("N"))
$root = Join-Path $fixture "NGTManager"
$events = Join-Path $root "logs/diagnostics/events"
New-Item -ItemType Directory -Path $events -Force | Out-Null
$utf8 = [Text.UTF8Encoding]::new($false)
for ($segment = 0; $segment -lt 4; $segment++) {
  $file = Join-Path $events ("events-manager-db-1000-1-{0:D6}.jsonl" -f $segment)
  $writer = [IO.StreamWriter]::new($file, $false, $utf8)
  try {
    for ($index = 0; $index -lt 2000; $index++) {
      $id = $segment * 2000 + $index
      $writer.WriteLine((@{
        formatVersion = 1; diagnosticId = "1000-1-$id"; utcTime = [DateTime]::UtcNow.ToString("o")
        component = "manager"; severity = "error"; eventCode = "runtime.start.failed"
        operationId = "operation-$id"; processStartId = "1000-1"; processSequence = $id
        version = "2.0.28"; phase = "starting"; errorCode = "WIN32_5"
        detailRef = "details/install-migration-1000-1-$id"; detailsAvailable = $false
      } | ConvertTo-Json -Compress))
    }
  } finally { $writer.Dispose() }
}
$records = @()
# Alternate order, discard the first measurement per binary, then keep five warm samples.
for ($round = 0; $round -lt 6; $round++) {
  $versions = if ($round % 2 -eq 0) { @("baseline", "candidate") } else { @("candidate", "baseline") }
  foreach ($version in $versions) {
    $executable = if ($version -eq "baseline") { $baseline } else { $candidate }
    $report = Join-Path $fixture ("{0}-{1}.txt" -f $version, $round)
    $start = [Diagnostics.ProcessStartInfo]::new()
    $start.FileName = $executable
    $start.Arguments = 'diagnose-export "{0}"' -f $report
    $start.UseShellExecute = $false
    $start.CreateNoWindow = $true
    $start.EnvironmentVariables["LOCALAPPDATA"] = $fixture
    $process = [Diagnostics.Process]::new()
    $process.StartInfo = $start
    $clock = [Diagnostics.Stopwatch]::StartNew()
    $peakPrivate = 0L
    $process.Start() | Out-Null
    while (-not $process.WaitForExit(2)) {
      $process.Refresh()
      if (-not $process.HasExited) { $peakPrivate = [Math]::Max($peakPrivate, $process.PrivateMemorySize64) }
      if ($clock.Elapsed.TotalSeconds -gt 30) { $process.Kill(); throw "Diagnostic benchmark exceeded 30 seconds." }
    }
    $clock.Stop()
    try {
      if ($process.ExitCode -ne 0 -or -not (Test-Path -LiteralPath $report)) { throw "Diagnostic export failed." }
      $record = [pscustomobject]@{
        version = $version; round = $round; elapsedMs = $clock.Elapsed.TotalMilliseconds
        cpuMs = $process.TotalProcessorTime.TotalMilliseconds
        sampledPeakPrivateBytes = $peakPrivate; peakWorkingSetBytes = $process.PeakWorkingSet64
        reportBytes = (Get-Item -LiteralPath $report).Length
      }
      if ($round -gt 0) { $records += $record }
    } finally {
      $process.Dispose()
    }
  }
}
$output = Join-Path $workspace "measurements.json"
[IO.File]::WriteAllText($output, ($records | ConvertTo-Json -Depth 4), $utf8)
$records | Group-Object version | ForEach-Object {
  $times = @($_.Group.elapsedMs | Sort-Object)
  [pscustomobject]@{
    version = $_.Name; medianMs = [Math]::Round($times[2], 2); maxMs = [Math]::Round($times[4], 2)
    sampledPeakPrivateMiB = [Math]::Round(($_.Group.sampledPeakPrivateBytes | Measure-Object -Maximum).Maximum / 1MB, 2)
    reportBytes = $_.Group[0].reportBytes
  }
} | Format-Table -AutoSize
Write-Output "Measurements: $output"
