#Requires -Version 5.1
$ErrorActionPreference = 'Stop'

$RepoUrl = if ($env:AGY_MEMORY_REPO_URL) { $env:AGY_MEMORY_REPO_URL } else { 'https://github.com/BigFier/agy-auto-memory.git' }
$TmpDir = Join-Path ([System.IO.Path]::GetTempPath()) ("agy-auto-memory-" + [System.Guid]::NewGuid().ToString('N'))

try {
  if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    throw 'Node.js >= 20 is required.'
  }
  if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
    throw 'git is required.'
  }

  New-Item -ItemType Directory -Path $TmpDir -Force | Out-Null
  $CloneDir = Join-Path $TmpDir 'agy-auto-memory'
  Write-Host "Cloning $RepoUrl..."
  git clone --depth 1 $RepoUrl $CloneDir | Out-Null
  node (Join-Path $CloneDir 'scripts/install.mjs') @args
}
finally {
  if (Test-Path $TmpDir) {
    Remove-Item -Path $TmpDir -Recurse -Force -ErrorAction SilentlyContinue
  }
}
