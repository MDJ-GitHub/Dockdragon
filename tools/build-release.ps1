<#
  Sync, build, add tor and mailcore, and make the Dockdragon installer.
  Needs: your Firefox build tree, and Inno Setup 7 or 6 (for ISCC.exe).
  Example (from the tools folder's parent):
    .	oolsuild-release.ps1 -Version 1.0.0
#>
param(
  [Parameter(Mandatory)] [string]$Version,
  [string]$Src,                               # empty = the src folder beside tools\
  [string]$Tree = "C:\Home\Documents\Projects\Dockdragon\mozilla-source\firefox",
  [string]$OutDir = "C:\",                    # where the finished installer goes
  [string]$TreeDest,                          # where src lives in the tree; found if empty
  [string]$ObjDir = "C:\ddobj",              # dockdragon-hub and dockdragon-vpn are in dist\bin
  [string]$Iscc,                              # ISCC.exe; found if empty
  [string]$Icon                                # .ico file; found if empty
)
$ErrorActionPreference = "Stop"
# set here: Windows PowerShell has no $PSScriptRoot yet inside param()
if (-not $Src) { $Src = Join-Path $PSScriptRoot "..\src" }
if (-not $Iscc) {
  $Iscc = "$env:ProgramFiles\Inno Setup 7", "${env:ProgramFiles(x86)}\Inno Setup 7",
          "${env:ProgramFiles(x86)}\Inno Setup 6", "$env:ProgramFiles\Inno Setup 6" |
    ForEach-Object { "$_\ISCC.exe" } | Where-Object { Test-Path $_ } | Select-Object -First 1
  if (-not $Iscc) { throw "ISCC.exe not found. Pass -Iscc with its full path." }
}
function Step($text) { Write-Host "`n== $text" -ForegroundColor Cyan }
function Check($what) { if ($LASTEXITCODE -ne 0) { throw "$what failed ($LASTEXITCODE)" } }

$hub = "$ObjDir\dist\bin\dockdragon-hub"
$vpn = "$ObjDir\dist\bin\dockdragon-vpn"
foreach ($p in $Src, $Tree, "$hub\mailcore.exe", "$vpn\tor\tor.exe", $Iscc) {
  if (-not (Test-Path $p)) { throw "Not found: $p" }
}
# checked before the long build
$log = Join-Path $PSScriptRoot "..\CHANGELOG.md"
if (-not (Test-Path $log)) { throw "Not found: $log" }

if (-not $TreeDest) {
  Write-Host "Looking for your files in the Firefox tree..."
  $found = @(Get-ChildItem $Tree -Recurse -Filter Dock.sys.mjs -File -ErrorAction SilentlyContinue |
    Where-Object FullName -notmatch "\\obj-")
  if ($found.Count -ne 1) {
    $found.FullName | Write-Host
    throw "Expected one Dock.sys.mjs in the tree, found $($found.Count). Pass -TreeDest."
  }
  $TreeDest = $found[0].DirectoryName.Substring((Resolve-Path $Tree).Path.TrimEnd("\").Length + 1)
}
Write-Host "Source: $((Resolve-Path $Src).Path)`nTree folder: $TreeDest"

Step "Sync source"
# copies new and changed files; never deletes anything in the tree
robocopy $Src (Join-Path $Tree $TreeDest) /E /NFL /NDL /NJH /NJS
if ($LASTEXITCODE -ge 8) { throw "robocopy failed ($LASTEXITCODE)" }

# build with the project's own mozconfig unless one is already chosen
$mozconfig = Join-Path $PSScriptRoot "..\mozconfig"
if (-not $env:MOZCONFIG -and (Test-Path $mozconfig)) {
  $env:MOZCONFIG = (Resolve-Path $mozconfig).Path -replace "\\", "/"
}
Write-Host "mozconfig: $env:MOZCONFIG"

Push-Location $Tree
try {
  Step "Build"
  & .\mach build;   Check "mach build"
  Step "Package"
  Remove-Item "$ObjDir\dist\*.zip" -ErrorAction SilentlyContinue
  & .\mach package; Check "mach package"
} finally { Pop-Location }

Step "Stage"
$zip = Get-ChildItem "$ObjDir\dist\*.win64.zip" |
  Where-Object Name -notmatch "tests|symbols|crashreporter" | Select-Object -First 1
if (-not $zip) { throw "No package zip in $ObjDir\dist" }
$stage = "$ObjDir\release\stage"
$out = "$ObjDir\release\out"
Remove-Item $stage -Recurse -Force -ErrorAction SilentlyContinue
New-Item $stage, $out -ItemType Directory -Force | Out-Null
Expand-Archive $zip.FullName $stage
$app = (Get-ChildItem $stage -Directory | Select-Object -First 1).FullName
$exe = @("dockdragon.exe", "firefox.exe") | Where-Object { Test-Path "$app\$_" } | Select-Object -First 1
if (-not $exe) { throw "No browser exe in $app" }

Step "Add tor and mailcore"
# copied whole, so the files these programs need come along
foreach ($dir in $hub, $vpn) {
  robocopy $dir (Join-Path $app (Split-Path $dir -Leaf)) /E /NFL /NDL /NJH /NJS
  if ($LASTEXITCODE -ge 8) { throw "Copying $dir failed ($LASTEXITCODE)" }
}
foreach ($f in "$app\dockdragon-hub\mailcore.exe", "$app\dockdragon-vpn\tor\tor.exe") {
  if (-not (Test-Path $f)) { throw "Missing from the package: $f" }
}

Step "Installer"
$root = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
foreach ($name in "LICENSE.md", "TERMS_OF_SERVICE.md", "PRIVACY_POLICY.md") {
  $file = Join-Path $root $name
  if (-not (Test-Path $file)) { throw "Not found: $file" }
  Copy-Item $file $app -Force
  # the setup wizard shows plain text, so drop the Markdown marks for its pages
  (Get-Content $file -Encoding UTF8) -replace '^#+ ', '' -replace '\*\*|`', '' -replace '^(---|text)$', '' |
    Set-Content "$ObjDir\release\$($name -replace '\.md$', '.txt')" -Encoding UTF8
}
# dockdragon.ico is the browser's icon, dockdragon-setup.ico the installer's
# "What is New" shows the whole CHANGELOG.md
(Get-Content $log -Encoding UTF8) -replace '^#+ ', '' -replace '\*\*|`', '' |
  Set-Content "$ObjDir\release\changelog.txt" -Encoding UTF8
Copy-Item $log $app -Force
if (-not $Icon -and (Test-Path "$root\dockdragon.ico")) { $Icon = "$root\dockdragon.ico" }
$setupIcon = ""
if ($Icon) {
  Copy-Item $Icon "$app\dockdragon.ico" -Force
} else {
  Write-Warning "dockdragon.ico not found: shortcuts use the icon inside the exe. Use -Icon."
}
if (Test-Path "$root\dockdragon-setup.ico") {
  $setupIcon = "SetupIconFile=$root\dockdragon-setup.ico"
} else {
  Write-Warning "dockdragon-setup.ico not found: the installer gets the default icon."
}
$shortcutIcon = if ($Icon) { "{app}\dockdragon.ico" } else { "{app}\$exe" }
$iss = "$ObjDir\release\dockdragon.iss"
@"
[Setup]
AppId={{7C1E4B8A-3D2F-4C9B-9E51-DD0C6A2F8B47}
AppName=Dockdragon
AppVersion=$Version
; the name in the Windows programs list; the version is shown separately
UninstallDisplayName=Dockdragon
; asks "only me" or "everyone" (everyone needs administrator rights)
DefaultDirName={autopf}\Dockdragon
PrivilegesRequired=lowest
PrivilegesRequiredOverridesAllowed=dialog
LicenseFile=$ObjDir\release\TERMS_OF_SERVICE.txt
InfoBeforeFile=$ObjDir\release\LICENSE.txt
InfoAfterFile=$ObjDir\release\PRIVACY_POLICY.txt
$setupIcon
DisableProgramGroupPage=yes
CloseApplications=yes
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
OutputDir=$out
OutputBaseFilename=Dockdragon-Setup-$Version
UninstallDisplayIcon=$shortcutIcon
Compression=lzma2/max
SolidCompression=yes

[Tasks]
Name: desktopicon; Description: "Create a desktop shortcut"

[Files]
Source: "$app\*"; DestDir: "{app}"; Flags: recursesubdirs createallsubdirs ignoreversion
Source: "$ObjDir\release\changelog.txt"; Flags: dontcopy

[Icons]
Name: "{autoprograms}\Dockdragon"; Filename: "{app}\$exe"; IconFilename: "$shortcutIcon"
Name: "{autodesktop}\Dockdragon"; Filename: "{app}\$exe"; Tasks: desktopicon; IconFilename: "$shortcutIcon"

[Run]
Filename: "{app}\$exe"; Description: "Start Dockdragon"; Flags: nowait postinstall skipifsilent

[Code]
procedure InitializeWizard();
var
  Page: TOutputMsgMemoWizardPage;
  Lines: TArrayOfString;
  I: Integer;
begin
  Page := CreateOutputMsgMemoPage(wpInfoBefore, 'What is New', 'What is new in this release?',
    'Version $Version', '');
  ExtractTemporaryFile('changelog.txt');
  if LoadStringsFromFile(ExpandConstant('{tmp}\changelog.txt'), Lines) then
    for I := 0 to GetArrayLength(Lines) - 1 do
      Page.RichEditViewer.Lines.Add(Lines[I]);
  { adding lines leaves the view at the end: go back to the top (277 = WM_VSCROLL, 6 = SB_TOP) }
  Page.RichEditViewer.SelStart := 0;
  SendMessage(Page.RichEditViewer.Handle, 277, 6, 0);
end;

const
  UninstallKey = 'Software\Microsoft\Windows\CurrentVersion\Uninstall\{7C1E4B8A-3D2F-4C9B-9E51-DD0C6A2F8B47}_is1';

function InitializeSetup(): Boolean;
var
  Old, New, Scope, Text: String;
  OldPacked, NewPacked: Int64;
  Order: Integer;
begin
  Result := True;
  New := '$Version';
  if RegQueryStringValue(HKCU, UninstallKey, 'DisplayVersion', Old) then
    Scope := 'for you only'
  else if RegQueryStringValue(HKLM, UninstallKey, 'DisplayVersion', Old) then
    Scope := 'for everyone on this computer'
  else
    exit;

  if StrToVersion(Old, OldPacked) and StrToVersion(New, NewPacked) then
    Order := ComparePackedVersion(NewPacked, OldPacked)
  else
    Order := CompareText(New, Old);

  Text := 'Dockdragon version ' + Old + ' is already installed ' + Scope + '.' + #13#10#13#10;
  if Order = 0 then
    Text := Text + 'This is the same version. Do you want to reinstall it?'
  else if Order < 0 then
    Text := Text + 'This installer has an older version (' + New + ').' + #13#10 +
      'If you have a specific reason to install it, please post it in the GitHub issues:' + #13#10 +
      'https://github.com/MDJ-GitHub/Dockdragon/issues' + #13#10#13#10 +
      'Do you want to install the older version?'
  else
    Text := Text + 'You will be upgrading from version ' + Old + ' to ' + New + '. Continue?';

  { a silent install, such as an automatic update, goes ahead without asking }
  Result := SuppressibleMsgBox(Text, mbConfirmation, MB_YESNO, IDYES) = IDYES;
end;
"@ | Set-Content $iss -Encoding UTF8
& $Iscc /Q $iss; Check "Inno Setup"

$setup = "$out\Dockdragon-Setup-$Version.exe"
Step "Copy to $OutDir"
$final = Join-Path $OutDir (Split-Path $setup -Leaf)
try {
  Copy-Item $setup $final -Force
} catch [System.UnauthorizedAccessException] {
  # the root of C: needs administrator rights: Windows asks once, for this copy only
  $copy = "Copy-Item -LiteralPath '$setup' -Destination '$final' -Force"
  Start-Process powershell -Verb RunAs -Wait -ArgumentList "-NoProfile -Command `"$copy`""
}
if (-not (Test-Path $final) -or (Get-FileHash $final).Hash -ne (Get-FileHash $setup).Hash) {
  throw "Could not copy to $final. The installer is still at $setup"
}
$setup = $final
Write-Host "`nDone: $setup" -ForegroundColor Green
Write-Host "SHA256: $((Get-FileHash $setup).Hash)"
