#Requires -RunAsAdministrator
<#
.SYNOPSIS
  Run Exam Center as the Windows shell for one lab account (Shell Launcher v2).

.DESCRIPTION
  Shell Launcher is available on Windows Enterprise, Education and IoT
  Enterprise. On Pro/Home the WESL_UserSetting class is absent; use Assigned
  Access or kiosk-policy.ps1 instead.

.EXAMPLE
  .\shell-launcher.ps1 -User examcenter -Executable 'C:\Program Files\Exam Center\Exam Center.exe'

.EXAMPLE
  .\shell-launcher.ps1 -User examcenter -Remove
#>
[CmdletBinding(SupportsShouldProcess = $true)]
param(
  [Parameter(Mandatory = $true)]
  [string]$User,

  [string]$Executable = 'C:\Program Files\Exam Center\Exam Center.exe',

  [switch]$Remove
)

$ErrorActionPreference = 'Stop'
$namespace = 'root/standardcimv2/embedded'

function Resolve-UserSid {
  param([string]$Name)
  try {
    $account = New-Object System.Security.Principal.NTAccount($env:COMPUTERNAME, $Name)
    return $account.Translate([System.Security.Principal.SecurityIdentifier]).Value
  } catch {
    try {
      $account = New-Object System.Security.Principal.NTAccount($Name)
      return $account.Translate([System.Security.Principal.SecurityIdentifier]).Value
    } catch {
      throw "Could not resolve local account '$Name'."
    }
  }
}

$sid = Resolve-UserSid -Name $User

try {
  $null = Get-CimClass -Namespace $namespace -ClassName WESL_UserSetting -ErrorAction Stop
} catch {
  throw 'Shell Launcher (WESL_UserSetting) is not available on this Windows edition. Use Assigned Access or kiosk-policy.ps1.'
}

$shellLauncher = [wmiclass]"\\localhost\$($namespace):WESL_UserSetting"

if ($Remove) {
  if ($PSCmdlet.ShouldProcess($User, 'Remove custom shell')) {
    $result = $shellLauncher.RemoveShell($sid)
    if ($result -ne 0) { throw "RemoveShell failed with code $result." }

    # Rollback is usually done on one recovery machine, not a live lab, so turn
    # the feature off globally. Re-run without -Remove for the remaining exam
    # accounts after rollback.
    $null = $shellLauncher.SetEnabled($false)
    Write-Host "Removed the shell for $User ($sid) and disabled Shell Launcher. Reboot to return to Explorer."
  }
  return
}

if (-not (Test-Path -LiteralPath $Executable)) {
  throw "Executable not found: $Executable"
}

if ($PSCmdlet.ShouldProcess($User, "Use '$Executable' as the shell")) {
  # 0 = restart the shell when the app exits, instead of rebooting or shutting
  # down. A forced exit is recorded by the app's own marker on the next launch.
  $result = $shellLauncher.SetShell($sid, $Executable, 0)
  if ($result -ne 0) { throw "SetShell failed with code $result." }

  $result = $shellLauncher.SetEnabled($true)
  if ($result -ne 0) { throw "SetEnabled failed with code $result." }

  Write-Host "Exam Center will be the shell for $User ($sid). Reboot to apply."
  Write-Host 'Keep a local administrator account without a custom shell for recovery.'
}
