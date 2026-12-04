$ErrorActionPreference = "Stop"
$projectRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$tokens = $null
$errors = $null
$ast = [Management.Automation.Language.Parser]::ParseFile((Join-Path $projectRoot "scripts/build-windows-studio-package.ps1"), [ref]$tokens, [ref]$errors)
if ($errors.Count) { throw "Package script does not parse." }
$guard = $ast.Find({ param($node) $node -is [Management.Automation.Language.ForEachStatementAst] -and $node.Variable.VariablePath.UserPath -eq "stageFile" }, $true)
if (-not $guard) { throw "Generated cache package guard was not found." }
$check = [scriptblock]::Create($guard.Extent.Text)
$fixture = Join-Path ([IO.Path]::GetTempPath()) ("ngt-package-cache-" + [guid]::NewGuid().ToString("N"))
$stage = Join-Path $fixture "stage"
New-Item -ItemType Directory -Path $stage -Force | Out-Null
try {
  $good = Join-Path $stage "application.js"
  [IO.File]::WriteAllText($good, "verified source")
  $stageFiles = @(Get-Item -LiteralPath $good)
  & $check
  foreach ($relative in @(".local/device-button-production/cache/images/a.png", ".next/cache/images/a.png", ".next/standalone/.local/device-button-production/cache/images/a.png")) {
    $file = Join-Path $stage $relative
    New-Item -ItemType Directory -Path (Split-Path -Parent $file) -Force | Out-Null
    [IO.File]::WriteAllText($file, "generated")
    $stageFiles = @(Get-Item -LiteralPath $file)
    $rejected = $false
    try { & $check } catch {
      if ($_.Exception.Message -notlike "The release contains local build files or generated image cache:*") { throw }
      $rejected = $true
    }
    if (-not $rejected) { throw "Generated package file was accepted: $relative" }
  }
  Write-Output "PASS: production source accepted; local builds and image caches rejected in three locations."
} finally {
  $resolvedFixture = [IO.Path]::GetFullPath($fixture)
  $tempRoot = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\') + '\'
  if (-not $resolvedFixture.StartsWith($tempRoot, [StringComparison]::OrdinalIgnoreCase) -or (Split-Path -Leaf $resolvedFixture) -notmatch '^ngt-package-cache-[a-f0-9]{32}$') { throw "Unsafe test cleanup path." }
  Remove-Item -LiteralPath $resolvedFixture -Recurse -Force
}
