param(
    [string]$Firefox = "C:\Home\Documents\Projects\Dockdragon\mozilla-source\firefox"
)
$ErrorActionPreference = "Stop"
$repo = Split-Path -Parent $PSScriptRoot
$dest = Join-Path $Firefox "browser\components\dockdragon"

function Get-Hashes($dir) {
    $map = @{}
    if (Test-Path $dir) {
        Get-ChildItem $dir -Recurse -File | ForEach-Object {
            $map[$_.FullName] = (Get-FileHash $_.FullName -Algorithm SHA1).Hash
        }
    }
    return $map
}

# 1. Copy the overlay (mirror, so deleted files disappear too)
$before = Get-Hashes $dest
robocopy (Join-Path $repo "src") $dest /MIR /NFL /NDL /NJH /NJS | Out-Null
if ($LASTEXITCODE -ge 8) { throw "robocopy failed ($LASTEXITCODE)" }

# 1b. Stamp new/changed files with the current time so the build notices them
$now = Get-Date
foreach ($f in Get-ChildItem $dest -Recurse -File) {
    $hash = (Get-FileHash $f.FullName -Algorithm SHA1).Hash
    if ($before[$f.FullName] -ne $hash) {
        $f.LastWriteTime = $now
        Write-Host "updated $($f.Name)"
    }
}

# 2. The ONLY edit to a Mozilla file: register the directory
$mb = Join-Path $Firefox "browser\components\moz.build"
$line = 'DIRS += ["dockdragon"]'
if (-not (Select-String -Path $mb -SimpleMatch $line -Quiet)) {
    Add-Content -Path $mb -Value "`n$line"
    Write-Host "Added hook to browser/components/moz.build"
}

# 3. Keep our copied files out of git status
$ex = Join-Path $Firefox ".git\info\exclude"
if (-not (Select-String -Path $ex -SimpleMatch "browser/components/dockdragon/" -Quiet -ErrorAction SilentlyContinue)) {
    Add-Content -Path $ex -Value "browser/components/dockdragon/"
}

Write-Host "Synced. If moz.build or the file list changed: ./mach build   Otherwise: ./mach build faster"
