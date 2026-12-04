# ==============================================================================
# Script: Get-VMHostEvents.ps1
# Purpose: Query Windows Hyper-V Event Logs (VMMS-Admin & Worker-Admin)
#          filtered for a specific VM to capture crashes, unexpected stops,
#          VHDX errors, and hypervisor-level lifecycle events.
# ==============================================================================

param (
    [Parameter(Mandatory=$false)][string]$VMName = "",
    [Parameter(Mandatory=$false)][int]$Hours = 24,
    [Parameter(Mandatory=$false)][int]$MaxEvents = 100
)

$ErrorActionPreference = "SilentlyContinue"

try {
    $StartTime = (Get-Date).AddHours(-1 * [Math]::Max(1, [Math]::Min($Hours, 168)))
    $Channels = @(
        "Microsoft-Windows-Hyper-V-VMMS-Admin",
        "Microsoft-Windows-Hyper-V-Worker-Admin"
    )

    $Collected = @()
    foreach ($Channel in $Channels) {
        $Events = Get-WinEvent -FilterHashtable @{
            LogName   = $Channel
            StartTime = $StartTime
        } -MaxEvents 400 -ErrorAction SilentlyContinue

        if (-not $Events) { continue }

        foreach ($Ev in $Events) {
            $Msg = if ($Ev.Message) { $Ev.Message } else { "" }
            if ($VMName -and ($Msg -notmatch [regex]::Escape($VMName))) {
                continue
            }

            $LevelStr = switch ($Ev.Level) {
                1 { "CRITICAL" }
                2 { "ERROR" }
                3 { "WARN" }
                default { "INFO" }
            }

            $Collected += [PSCustomObject]@{
                timestamp = $Ev.TimeCreated.ToUniversalTime().ToString("o")
                channel   = $Channel
                eventId   = $Ev.Id
                level     = $LevelStr
                vmName    = if ($VMName) { $VMName } else { $null }
                message   = if ($Msg.Length -gt 1000) { $Msg.Substring(0, 1000) + "..." } else { $Msg }
            }
        }
    }

    $Sorted = $Collected | Sort-Object -Property timestamp -Descending | Select-Object -First ([Math]::Max(1, [Math]::Min($MaxEvents, 250)))
    $Output = @{
        status    = "SUCCESS"
        vmName    = $VMName
        hours     = $Hours
        total     = @($Sorted).Count
        events    = @($Sorted)
        timestamp = (Get-Date).ToUniversalTime().ToString("o")
    }

    Write-Output ($Output | ConvertTo-Json -Depth 5 -Compress)
    exit 0
}
catch {
    $ErrOut = @{
        status = "ERROR"
        error  = $_.Exception.Message
        events = @()
    }
    Write-Output ($ErrOut | ConvertTo-Json -Compress)
    exit 0
}
