# Rebuilds src/adblock_resources.json: the redirect stand-ins (noop.js, 1x1.gif,
# google-analytics stubs...) and scriptlets (aopr, set-constant, json-prune...)
# that the ad blocker uses, from a pinned uBlock Origin release. The built file
# is committed: only needed to change the pinned release or the assembler.
# Needs Node 18+ and Rust.
$ErrorActionPreference = "Stop"
$repo = Split-Path -Parent $PSScriptRoot
$res = Join-Path $repo "packages\adblock\resources"
Push-Location $res
try {
    node fetch-ubo.mjs
    if ($LASTEXITCODE -ne 0) { throw "download failed" }
    Push-Location assemble
    try {
        cargo run --release -- ..\ubo (Join-Path $repo "src\adblock_resources.json")
        if ($LASTEXITCODE -ne 0) { throw "assembling failed" }
    } finally { Pop-Location }
} finally {
    Pop-Location
}
