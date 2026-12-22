# Builds packages\mailcore and puts mailcore.exe where DockdragonHub.sys.mjs
# looks for it (next to firefox.exe, in dockdragon-hub\).
# DOCKIUM_GOOGLE_CLIENT_ID / _SECRET and DOCKIUM_MS_CLIENT_ID, if set, are compiled in.
param([string]$Dest = "C:\ddobj\dist\bin\dockdragon-hub")
$ErrorActionPreference = "Stop"
$crate = Join-Path (Split-Path -Parent $PSScriptRoot) "packages\mailcore"
cargo build --release --locked --manifest-path (Join-Path $crate "Cargo.toml") --target-dir (Join-Path $crate "target")
if ($LASTEXITCODE -ne 0) { throw "cargo build failed" }
New-Item -ItemType Directory -Force $Dest | Out-Null
Copy-Item (Join-Path $crate "target\release\mailcore.exe") $Dest -Force
Write-Host "mailcore.exe installed in $Dest (ship this folder next to firefox.exe)"
