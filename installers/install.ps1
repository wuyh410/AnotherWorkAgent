param(
  [string]$Source = $(if ($env:AWA_INSTALL_SOURCE) { $env:AWA_INSTALL_SOURCE } else { "" }),
  [string]$DataDir = $(if ($env:AWA_DATA_DIR) { $env:AWA_DATA_DIR } else { Join-Path $HOME ".another-work-agent" }),
  [switch]$NoSetup,
  [switch]$Yes
)

$ErrorActionPreference = "Stop"
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$DataDir = [System.IO.Path]::GetFullPath($DataDir)
$AppDir = Join-Path $DataDir "app"

function Resolve-SystemNode {
  $sysNode = Get-Command node.exe -ErrorAction SilentlyContinue
  if (-not $sysNode) { $sysNode = Get-Command node -ErrorAction SilentlyContinue }
  if (-not $sysNode) {
    Write-Host "[AnotherWorkAgent] Node.js (>= 20) is required but not found." -ForegroundColor Red
    Write-Host "Please install Node.js LTS first, for example:"
    Write-Host "  winget install OpenJS.NodeJS.LTS"
    exit 1
  }
  $major = [int](& $sysNode.Source -p "parseInt(process.versions.node.split('.')[0], 10)")
  if ($LASTEXITCODE -ne 0 -or $major -lt 20) {
    $ver = (& $sysNode.Source -v).Trim()
    Write-Host "[AnotherWorkAgent] Node.js >= 20 is required (found $ver). Please upgrade Node.js first:" -ForegroundColor Red
    Write-Host "  winget install OpenJS.NodeJS.LTS"
    exit 1
  }
  return $sysNode.Source
}

function Resolve-BundleRoot {
  param([string]$SearchDir)
  $candidates = @(
    @{ Bundle = (Join-Path $SearchDir "awa.mjs"); Plugins = (Join-Path $SearchDir "plugins") },
    @{ Bundle = (Join-Path $SearchDir "dist\awa.mjs"); Plugins = (Join-Path $SearchDir "plugins") },
    @{ Bundle = (Join-Path $SearchDir "runtime\awa.mjs"); Plugins = (Join-Path $SearchDir "runtime\plugins") }
  )
  foreach ($c in $candidates) {
    if ((Test-Path $c.Bundle) -and (Test-Path $c.Plugins)) {
      return $c
    }
  }
  foreach ($sub in (Get-ChildItem -Path $SearchDir -Directory -ErrorAction SilentlyContinue)) {
    foreach ($pair in @(
      @{ Bundle = (Join-Path $sub.FullName "awa.mjs"); Plugins = (Join-Path $sub.FullName "plugins") },
      @{ Bundle = (Join-Path $sub.FullName "dist\awa.mjs"); Plugins = (Join-Path $sub.FullName "plugins") }
    )) {
      if ((Test-Path $pair.Bundle) -and (Test-Path $pair.Plugins)) {
        return $pair
      }
    }
  }
  return $null
}

$nodeExe = Resolve-SystemNode

$scriptParent = if ($PSScriptRoot) { Split-Path -Parent $PSScriptRoot } else { (Get-Location).Path }
if (-not $Source) {
  $Source = if ($PSScriptRoot -and (Test-Path -LiteralPath (Join-Path $PSScriptRoot "awa.mjs"))) { $PSScriptRoot } else { $scriptParent }
}

$tmpSourceDir = $null
try {
  $resolved = $null
  if ($Source -match "^https?://") {
    $tmpSourceDir = Join-Path ([System.IO.Path]::GetTempPath()) ("awa-src-" + [guid]::NewGuid().ToString("N"))
    New-Item -ItemType Directory -Path $tmpSourceDir -Force | Out-Null
    $dlZip = Join-Path $tmpSourceDir "bundle.zip"
    $extractDir = Join-Path $tmpSourceDir "extracted"
    Write-Host "[AnotherWorkAgent] Downloading portable bundle from: $Source" -ForegroundColor Cyan
    Invoke-WebRequest -Uri $Source -OutFile $dlZip -UseBasicParsing
    Expand-Archive -Path $dlZip -DestinationPath $extractDir -Force
    $resolved = Resolve-BundleRoot $extractDir
  } elseif ((Test-Path $Source) -and -not (Get-Item $Source).PSIsContainer -and $Source -match "\.zip$") {
    $tmpSourceDir = Join-Path ([System.IO.Path]::GetTempPath()) ("awa-src-" + [guid]::NewGuid().ToString("N"))
    New-Item -ItemType Directory -Path $tmpSourceDir -Force | Out-Null
    Expand-Archive -Path $Source -DestinationPath $tmpSourceDir -Force
    $resolved = Resolve-BundleRoot $tmpSourceDir
  } elseif (Test-Path $Source) {
    $resolved = Resolve-BundleRoot (Resolve-Path $Source).Path
  } else {
    throw "Install source not found: $Source"
  }

  if (-not $resolved) {
    throw "Could not find awa.mjs and plugins/ in source: $Source. Run 'npm run build' first if installing from source repo."
  }

  # v0.6.0 verifies daemon identity. Never signal a PID read from disk.
  $oldCli = Join-Path $AppDir "awa.mjs"
  if (Test-Path -LiteralPath (Join-Path $DataDir "ui-daemon.json")) {
    if (-not (Test-Path -LiteralPath $oldCli -PathType Leaf)) {
      throw "Legacy monitor state found without its runtime. Check the old installation first."
    }
    $oldVersion = & $nodeExe $oldCli --version
    if ($LASTEXITCODE -ne 0 -or $oldVersion -ne "0.6.0") {
      throw "Cannot verify the legacy monitor. Close it and check its state before upgrading."
    }
    & $nodeExe $oldCli stop --json --data-dir $DataDir
    if ($LASTEXITCODE -ne 0 -or (Test-Path -LiteralPath (Join-Path $DataDir "ui-daemon.json"))) {
      throw "Legacy monitor shutdown failed. Runtime left intact."
    }
  }

  # Deploy self-contained bundle to ~/.another-work-agent/app (zero npm, PATH untouched)
  New-Item -ItemType Directory -Path $AppDir -Force | Out-Null
  Copy-Item -Path $resolved.Bundle -Destination (Join-Path $AppDir "awa.mjs") -Force
  $dstPlugins = Join-Path $AppDir "plugins"
  if (Test-Path $dstPlugins) {
    Remove-Item -Recurse -Force $dstPlugins
  }
  Copy-Item -LiteralPath $resolved.Plugins -Destination $dstPlugins -Recurse -Force

  $deployedCli = Join-Path $AppDir "awa.mjs"
  & $nodeExe $deployedCli sync --data-dir $DataDir
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

  $ver = (& $nodeExe $deployedCli --version).Trim()
  Write-Host "[AnotherWorkAgent] Deployed standalone bundle v$ver to $AppDir (zero npm, PATH untouched)." -ForegroundColor Green

  if (-not $NoSetup) {
    $setupArgs = @($deployedCli, "setup", "--data-dir", $DataDir)
    if ($Yes) { $setupArgs += "--yes" }
    & $nodeExe @setupArgs
    exit $LASTEXITCODE
  }
} finally {
  if ($tmpSourceDir -and (Test-Path $tmpSourceDir)) {
    Remove-Item -Recurse -Force $tmpSourceDir -ErrorAction SilentlyContinue
  }
}
