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

# 1c. Branding: Firefox's "unofficial" set, with the files in branding\ on top
$brandDest = Join-Path $Firefox "browser\branding\dockdragon"
$files = @{}
foreach ($root in (Join-Path $Firefox "browser\branding\unofficial"), (Join-Path $repo "branding")) {
    Get-ChildItem $root -Recurse -File | ForEach-Object {
        $files[$_.FullName.Substring($root.Length + 1)] = $_.FullName
    }
}
foreach ($rel in $files.Keys) {
    $target = Join-Path $brandDest $rel
    if ((Test-Path $target) -and (Get-FileHash $target).Hash -eq (Get-FileHash $files[$rel]).Hash) { continue }
    New-Item -ItemType Directory -Force (Split-Path $target) | Out-Null
    Copy-Item $files[$rel] $target -Force
    (Get-Item $target).LastWriteTime = Get-Date
}

# 2. The ONLY edit to a Mozilla file: register the directory
$mb = Join-Path $Firefox "browser\components\moz.build"
$line = 'DIRS += ["dockdragon"]'
if (-not (Select-String -Path $mb -SimpleMatch $line -Quiet)) {
    Add-Content -Path $mb -Value "`n$line"
    Write-Host "Added hook to browser/components/moz.build"
}

# 2b. Profile folder and user agent name can only be set from browser/moz.configure,
#     before it includes toolkit's
$mc = Join-Path $Firefox "browser\moz.configure"
$text = [IO.File]::ReadAllText($mc)
if (-not $text.Contains('imply_option("MOZ_APP_UA_NAME"')) {
    $anchor = 'include("../toolkit/moz.configure")'
    if (-not $text.Contains($anchor)) { throw "browser/moz.configure changed: include line not found" }
    $hook = "imply_option(`"MOZ_APP_PROFILE`", `"Dockdragon`")`nimply_option(`"MOZ_APP_UA_NAME`", `"Firefox`")`n"
    [IO.File]::WriteAllText($mc, $text.Replace($anchor, $hook + $anchor))
    Write-Host "Added hook to browser/moz.configure"
}

# 3. Keep our copied files out of git status
$ex = Join-Path $Firefox ".git\info\exclude"
if (-not (Select-String -Path $ex -SimpleMatch "browser/components/dockdragon/" -Quiet -ErrorAction SilentlyContinue)) {
    Add-Content -Path $ex -Value "browser/components/dockdragon/"
}

Write-Host "Synced. If moz.build or the file list changed: ./mach build   Otherwise: ./mach build faster"

if (-not (Select-String -Path $ex -SimpleMatch "browser/branding/dockdragon/" -Quiet)) {
    Add-Content -Path $ex -Value "browser/branding/dockdragon/"
}
