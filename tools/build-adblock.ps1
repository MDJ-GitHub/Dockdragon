# Rebuilds src/adblock_engine.wasm (Brave's adblock-rust) from packages/adblock/.
# Only needed when you change the Rust code or want a newer adblock-rust: the
# built file is committed. Needs Rust (rustup) -- the Firefox build already
# uses it.
$ErrorActionPreference = "Stop"
$repo = Split-Path -Parent $PSScriptRoot
Push-Location (Join-Path $repo "packages\adblock")
try {
    rustup target add wasm32-unknown-unknown
    cargo build --release --target wasm32-unknown-unknown --locked
    if ($LASTEXITCODE -ne 0) { throw "cargo build failed" }
    Copy-Item "target\wasm32-unknown-unknown\release\dockdragon_adblock.wasm" `
        (Join-Path $repo "src\adblock_engine.wasm") -Force
    Write-Host "Built src\adblock_engine.wasm"
} finally {
    Pop-Location
}
# Optional check (needs Node):  node packages\adblock\test.mjs
