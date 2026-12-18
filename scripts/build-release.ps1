$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

Write-Host "[1/3] Building frontend..." -ForegroundColor Cyan
npm run build
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host "[2/3] Running Rust tests & release build..." -ForegroundColor Cyan
Set-Location (Join-Path $root "src-tauri")
cargo test --lib
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
cargo build --release
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host "[3/3] Copying release binary..." -ForegroundColor Cyan
$outDir = Join-Path $root "release"
New-Item -ItemType Directory -Force -Path $outDir | Out-Null
Copy-Item -Force (Join-Path $root "src-tauri\target\release\moeclone.exe") (Join-Path $outDir "moeclone.exe")

$item = Get-Item (Join-Path $outDir "moeclone.exe")
Write-Host ("Done: {0} ({1:N2} MB)" -f $item.FullName, ($item.Length / 1MB)) -ForegroundColor Green
