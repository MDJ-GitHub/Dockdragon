# Installs the Tor Expert Bundle (tor.exe + geoip files) for the VPN feature.
#
#   powershell -ExecutionPolicy Bypass -File tools\build-vpn.ps1 -Version <x.y.z>
#
# <x.y.z> is a Tor Browser release (see https://www.torproject.org/download/tor/,
# "Tor Expert Bundle"). The bundle is downloaded from archive.torproject.org,
# unpacked under packages\vpn\download\ and copied next to firefox.exe in the
# build output, where Vpn.sys.mjs looks for it:
#
#   <Dest>\tor\tor.exe
#   <Dest>\data\geoip, geoip6
#
# Pass -Sha256 (from the Tor Project's signed sha256sums file) to have the
# download checked; without it the hash is only printed.
param(
    [Parameter(Mandatory = $true)][string]$Version,
    [string]$Sha256 = "",
    [string]$Dest = "C:\ddobj\dist\bin\dockdragon-vpn"
)
$ErrorActionPreference = "Stop"
$repo = Split-Path -Parent $PSScriptRoot
$work = Join-Path $repo "packages\vpn\download"
New-Item -ItemType Directory -Force $work | Out-Null

$name = "tor-expert-bundle-windows-x86_64-$Version.tar.gz"
$url = "https://archive.torproject.org/tor-package-archive/torbrowser/$Version/$name"
$archive = Join-Path $work $name
if (-not (Test-Path $archive)) {
    Write-Host "Downloading $url"
    Invoke-WebRequest -Uri $url -OutFile $archive
}

$hash = (Get-FileHash $archive -Algorithm SHA256).Hash.ToLower()
Write-Host "SHA256 $hash"
if ($Sha256 -and $hash -ne $Sha256.ToLower()) {
    Remove-Item $archive
    throw "SHA256 does not match the one you gave. The download was deleted."
}

$extract = Join-Path $work "extract"
if (Test-Path $extract) { Remove-Item $extract -Recurse -Force }
New-Item -ItemType Directory -Force $extract | Out-Null
tar -xzf $archive -C $extract
if ($LASTEXITCODE -ne 0) { throw "tar failed" }

foreach ($dir in "tor", "data") {
    $src = Join-Path $extract $dir
    if (-not (Test-Path $src)) { throw "The bundle has no '$dir' folder: layout changed?" }
    $to = Join-Path $Dest $dir
    if (Test-Path $to) { Remove-Item $to -Recurse -Force }
    New-Item -ItemType Directory -Force $Dest | Out-Null
    Copy-Item $src $to -Recurse
}
if (-not (Test-Path (Join-Path $Dest "tor\tor.exe"))) { throw "tor.exe is missing from the bundle" }

Write-Host "tor installed in $Dest"
Write-Host "To ship it, copy that folder next to firefox.exe in the package (it is not part of omni.ja)."
