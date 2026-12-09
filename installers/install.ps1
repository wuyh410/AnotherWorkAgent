param(
  [string]$Source = $(if ($env:AWA_INSTALL_SOURCE) { $env:AWA_INSTALL_SOURCE } else { "" }),
  [string]$DataDir = $(if ($env:AWA_DATA_DIR) { $env:AWA_DATA_DIR } else { Join-Path $HOME ".another-work-agent" }),
  [string]$NodeVersion = "v22.15.0",
  [string]$NodeMirror = $(if ($env:AWA_NODE_MIRROR) { $env:AWA_NODE_MIRROR } else { "https://nodejs.org/dist" }),
  [string]$NodeArchive = $(if ($env:AWA_NODE_ARCHIVE) { $env:AWA_NODE_ARCHIVE } else { "" }),
  [switch]$NoSetup,
  [switch]$Yes
)

$ErrorActionPreference = "Stop"
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$DataDir = [System.IO.Path]::GetFullPath($DataDir)
$AppDir = Join-Path $DataDir "app"
$RuntimeDir = Join-Path $DataDir "runtime"

function Test-NodeBinary {
  param([string]$Candidate)
  if (-not $Candidate -or -not (Test-Path $Candidate)) { return $false }
  try {
    $major = [int](& $Candidate -p "parseInt(process.versions.node.split('.')[0], 10)")
    return ($LASTEXITCODE -eq 0 -and $major -ge 20)
  } catch {
    return $false
  }
}

function Resolve-OrBootstrapNode {
  # 1. Reuse existing global Node >= 20 if present
  $sysNode = Get-Command node.exe -ErrorAction SilentlyContinue
  if (-not $sysNode) { $sysNode = Get-Command node -ErrorAction SilentlyContinue }
  if ($sysNode -and (Test-NodeBinary $sysNode.Source)) {
    Write-Host "[AnotherWorkAgent] Using system Node.js: $($sysNode.Source)" -ForegroundColor Cyan
    return $sysNode.Source
  }

  # 2. Reuse already-bootstrapped portable Node under ~/.another-work-agent/runtime
  $arch = if ($env:PROCESSOR_ARCHITECTURE -match "ARM64") { "arm64" } else { "x64" }
  $distName = "node-$NodeVersion-win-$arch"
  $portableDir = Join-Path $RuntimeDir $distName
  $portableNode = Join-Path $portableDir "node.exe"
  if (Test-NodeBinary $portableNode) {
    Write-Host "[AnotherWorkAgent] Using portable Node.js: $portableNode" -ForegroundColor Cyan
    return $portableNode
  }

  # 3. Bootstrap portable Node 22 LTS into isolated runtime dir (never modifies system PATH)
  New-Item -ItemType Directory -Path $RuntimeDir -Force | Out-Null
  $tmpDir = Join-Path ([System.IO.Path]::GetTempPath()) ("awa-node-" + [guid]::NewGuid().ToString("N"))
  New-Item -ItemType Directory -Path $tmpDir -Force | Out-Null

  try {
    $zipName = "$distName.zip"
    $zipPath = Join-Path $tmpDir $zipName

    if ($NodeArchive) {
      if (-not (Test-Path $NodeArchive)) {
        throw "Offline Node archive not found: $NodeArchive"
      }
      Write-Host "[AnotherWorkAgent] Extracting offline portable Node archive: $NodeArchive" -ForegroundColor Cyan
      Copy-Item -Path $NodeArchive -Destination $zipPath -Force
    } else {
      $mirrorBase = $NodeMirror.TrimEnd("/")
      $zipUrl = "$mirrorBase/$NodeVersion/$zipName"
      $shasumsUrl = "$mirrorBase/$NodeVersion/SHASUMS256.txt"
      $shasumsPath = Join-Path $tmpDir "SHASUMS256.txt"

      Write-Host "[AnotherWorkAgent] No global Node >= 20 found. Bootstrapping portable Node $NodeVersion ($arch)..." -ForegroundColor Yellow
      Write-Host "  Mirror: $zipUrl" -ForegroundColor DarkGray
      Invoke-WebRequest -Uri $zipUrl -OutFile $zipPath -UseBasicParsing
      Invoke-WebRequest -Uri $shasumsUrl -OutFile $shasumsPath -UseBasicParsing

      $expectedLine = Get-Content $shasumsPath | Where-Object { $_ -match ("\s+" + [regex]::Escape($zipName) + "$") } | Select-Object -First 1
      if (-not $expectedLine) {
        throw "Failed to find SHA-256 checksum for $zipName in SHASUMS256.txt"
      }
      $expectedHash = ($expectedLine -split "\s+")[0].Trim().ToLowerInvariant()
      $actualHash = (Get-FileHash -Path $zipPath -Algorithm SHA256).Hash.ToLowerInvariant()
      if ($actualHash -ne $expectedHash) {
        throw "SHA-256 verification failed for $zipName (expected $expectedHash, got $actualHash)"
      }
      Write-Host "[AnotherWorkAgent] SHA-256 verified." -ForegroundColor Green
    }

    if (Test-Path $portableDir) {
      Remove-Item -Recurse -Force $portableDir
    }
    Expand-Archive -Path $zipPath -DestinationPath $RuntimeDir -Force

    if (-not (Test-NodeBinary $portableNode)) {
      $found = Get-ChildItem -Path $RuntimeDir -Filter "node.exe" -Recurse | Select-Object -First 1
      if ($found -and (Test-NodeBinary $found.FullName)) {
        return $found.FullName
      }
      throw "Portable Node extraction completed, but node.exe was not found under $RuntimeDir"
    }
    return $portableNode
  } finally {
    Remove-Item -Recurse -Force $tmpDir -ErrorAction SilentlyContinue
  }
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
  # Check one subdirectory deep (common when extracting a release zip)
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

$scriptParent = if ($PSScriptRoot) { Split-Path -Parent $PSScriptRoot } else { (Get-Location).Path }
if (-not $Source) {
  $Source = $scriptParent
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

  $nodeExe = Resolve-OrBootstrapNode

  # Deploy self-contained bundle to ~/.another-work-agent/app (zero npm, zero PATH changes)
  New-Item -ItemType Directory -Path $AppDir -Force | Out-Null
  Copy-Item -Path $resolved.Bundle -Destination (Join-Path $AppDir "awa.mjs") -Force
  $dstPlugins = Join-Path $AppDir "plugins"
  if (Test-Path $dstPlugins) {
    Remove-Item -Recurse -Force $dstPlugins
  }
  Copy-Item -Path $resolved.Plugins -Destination $dstPlugins -Recurse -Force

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
