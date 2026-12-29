<#
.SYNOPSIS
  Creates a Local Project Hub shortcut that starts launch-hub.vbs without a console window.

.DESCRIPTION
  The shortcut targets wscript.exe with the full path to launch-hub.vbs in the app
  folder, so a machine that associates .vbs with cscript does not flash a CMD window.
  The app folder is the parent of this script's folder (scripts\ lives inside the
  app folder), so the shortcut follows the folder when it is copied or moved.
  The icon is public\logo.ico in the app folder.

.PARAMETER Destination
  Folder that receives the .lnk file. Defaults to the current user's Desktop.

.PARAMETER Name
  File name of the shortcut. A missing .lnk extension is added.

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File scripts\create-shortcut.ps1

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File scripts\create-shortcut.ps1 -Destination C:\temp\shortcut-test
#>
[CmdletBinding()]
param(
  [string]$Destination = [Environment]::GetFolderPath('Desktop'),
  [string]$Name = 'Local Project Hub.lnk'
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

if ([string]::IsNullOrWhiteSpace($Destination)) {
  throw 'Could not resolve the destination folder. Pass -Destination explicitly.'
}
if ([string]::IsNullOrWhiteSpace($Name)) {
  throw 'The shortcut name must not be empty.'
}
# The name is joined to the destination folder, so it must stay a single file name.
if ([IO.Path]::GetFileName($Name) -ne $Name) {
  throw "The shortcut name must be a file name, not a path: $Name"
}
if (-not $Name.EndsWith('.lnk', [StringComparison]::OrdinalIgnoreCase)) {
  $Name = "$Name.lnk"
}

# scripts\ sits inside the app folder, so its parent is the app folder no matter
# where the repo was copied. Resolve it so the .lnk stores a full path.
$appDir = Split-Path -Parent $PSScriptRoot
if (-not (Test-Path -LiteralPath $appDir -PathType Container)) {
  throw "App folder not found: $appDir"
}
$appDir = (Resolve-Path -LiteralPath $appDir).ProviderPath

$launcher = Join-Path $appDir 'launch-hub.vbs'
$icon = Join-Path (Join-Path $appDir 'public') 'logo.ico'
foreach ($required in @($launcher, $icon)) {
  if (-not (Test-Path -LiteralPath $required -PathType Leaf)) {
    throw "Required file not found: $required"
  }
}

$wscript = Join-Path $env:WINDIR 'System32\wscript.exe'
if (-not (Test-Path -LiteralPath $wscript -PathType Leaf)) {
  throw "wscript.exe not found: $wscript"
}

if (-not (Test-Path -LiteralPath $Destination -PathType Container)) {
  New-Item -ItemType Directory -Path $Destination -Force | Out-Null
}
$destinationDir = (Resolve-Path -LiteralPath $Destination).ProviderPath
$lnkPath = Join-Path $destinationDir $Name

# WScript.Shell writes the shortcut in the Explorer .lnk format. The launcher
# path is quoted because the app folder may contain spaces or ampersands.
$shell = New-Object -ComObject WScript.Shell
try {
  $shortcut = $shell.CreateShortcut($lnkPath)
  $shortcut.TargetPath = $wscript
  $shortcut.Arguments = '"' + $launcher + '"'
  $shortcut.WorkingDirectory = $appDir
  $shortcut.IconLocation = $icon + ',0'
  $shortcut.Description = 'Open Local Project Hub'
  $shortcut.WindowStyle = 1
  $shortcut.Save()
} finally {
  [void][Runtime.InteropServices.Marshal]::ReleaseComObject($shell)
}

Write-Output "Shortcut created: $lnkPath"
Write-Output "Target: $wscript"
Write-Output "Arguments: `"$launcher`""
Write-Output "WorkingDirectory: $appDir"
Write-Output "IconLocation: $icon,0"
