#Requires -RunAsAdministrator
<#
.SYNOPSIS
  Remove the normal Windows escape hatches for a lab exam account.

.DESCRIPTION
  Machine-wide policy (Task Manager, Windows keys, Run, Control Panel, sign-out)
  is written under HKLM. Per-user policy (accessibility shortcuts, screen saver)
  is written into the account's registry hive, so sign that account out first.
  If the profile hive is already loaded, the script uses the loaded hive.

  Run kiosk-policy.ps1 -User examcenter -Remove to undo.

.EXAMPLE
  .\kiosk-policy.ps1 -User examcenter
#>
[CmdletBinding(SupportsShouldProcess = $true)]
param(
  [Parameter(Mandatory = $true)]
  [string]$User,

  [switch]$Remove
)

$ErrorActionPreference = 'Stop'
$mountedHive = $null

function Resolve-UserSid {
  param([string]$Name)
  try {
    $account = New-Object System.Security.Principal.NTAccount($env:COMPUTERNAME, $Name)
    return $account.Translate([System.Security.Principal.SecurityIdentifier]).Value
  } catch {
    throw "Could not resolve local account '$Name'."
  }
}

function Set-PolicyValue {
  param(
    [string]$Path,
    [string]$Name,
    [object]$Value,
    [string]$Type = 'DWord'
  )
  $full = "Registry::$Path"
  if ($Remove) {
    if (Test-Path -Path $full) {
      Remove-ItemProperty -Path $full -Name $Name -ErrorAction SilentlyContinue
    }
    return
  }
  if (-not (Test-Path -Path $full)) {
    New-Item -Path $full -Force | Out-Null
  }
  New-ItemProperty -Path $full -Name $Name -PropertyType $Type -Value $Value -Force | Out-Null
}

$sid = Resolve-UserSid -Name $User
$profile = Get-CimInstance Win32_UserProfile -Filter "SID='$sid'" -ErrorAction SilentlyContinue
if (-not $profile) {
  throw "No local profile exists for '$User'. Sign in once to create it, then run this again."
}

# --- Machine-wide policy ----------------------------------------------------
$systemPolicy = 'HKEY_LOCAL_MACHINE\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System'
$explorerPolicy = 'HKEY_LOCAL_MACHINE\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\Explorer'

Set-PolicyValue $systemPolicy 'DisableTaskMgr' 1
Set-PolicyValue $systemPolicy 'DisableLockWorkstation' 1
Set-PolicyValue $systemPolicy 'DisableChangePassword' 1
Set-PolicyValue $systemPolicy 'HideFastUserSwitching' 1
Set-PolicyValue $systemPolicy 'InactivityTimeoutSecs' 0

Set-PolicyValue $explorerPolicy 'NoWinKeys' 1
Set-PolicyValue $explorerPolicy 'NoRun' 1
Set-PolicyValue $explorerPolicy 'NoFind' 1
Set-PolicyValue $explorerPolicy 'NoViewContextMenu' 1
Set-PolicyValue $explorerPolicy 'NoTrayContextMenu' 1
Set-PolicyValue $explorerPolicy 'NoControlPanel' 1
Set-PolicyValue $explorerPolicy 'NoLogoff' 1
Set-PolicyValue $explorerPolicy 'NoClose' 1

# --- Per-user policy --------------------------------------------------------
$hivePath = "Registry::HKEY_USERS\$sid"
$temporaryHive = $false
if (-not (Test-Path -Path $hivePath)) {
  $ntUser = Join-Path $profile.LocalPath 'NTUSER.DAT'
  if (-not (Test-Path -LiteralPath $ntUser)) {
    throw "Profile hive not found: $ntUser"
  }
  $mountName = 'ExamKioskPolicy'
  & reg.exe load "HKU\$mountName" $ntUser | Out-Null
  if ($LASTEXITCODE -ne 0) {
    throw "Could not load the profile hive. Sign '$User' out and run this again."
  }
  $mountedHive = $mountName
  $temporaryHive = $true
  $hivePath = "Registry::HKEY_USERS\$mountName"
}

try {
  $accessibility = "$hivePath\Control Panel\Accessibility"
  $desktop = "$hivePath\Control Panel\Desktop"
  Set-PolicyValue "$accessibility\StickyKeys" 'Flags' '506' 'String'
  Set-PolicyValue "$accessibility\FilterKeys" 'Flags' '122' 'String'
  Set-PolicyValue "$accessibility\ToggleKeys" 'Flags' '62' 'String'
  Set-PolicyValue $desktop 'ScreenSaveActive' '0' 'String'
  Set-PolicyValue $desktop 'ScreenSaveTimeOut' '0' 'String'
} finally {
  if ($temporaryHive) {
    [gc]::Collect()
    [gc]::WaitForPendingFinalizers()
    & reg.exe unload "HKU\$mountedHive" | Out-Null
  }
}

if (-not $Remove) {
  & gpupdate.exe /force | Out-Null
}

Write-Host ("{0} policy for {1} ({2}). Reboot or sign out to apply." -f `
  ($(if ($Remove) { 'Removed' } else { 'Applied' })), $User, $sid)
Write-Host 'Ctrl+Alt+Del cannot be blocked, but Task Manager and lock/sign-out are now unavailable.'
