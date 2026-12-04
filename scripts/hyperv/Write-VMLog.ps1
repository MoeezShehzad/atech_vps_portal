# ==============================================================================
# Script: Write-VMLog.ps1
# Purpose: Reusable structured JSONL logger for Hyper-V PowerShell scripts.
#          Writes directly to D:\CUSTOMER-VMS\<VMName>\Logs\<Category>.jsonl
# ==============================================================================

param (
    [Parameter(Mandatory=$true)][string]$VMName,
    [Parameter(Mandatory=$false)][ValidateSet("provisioning", "lifecycle", "console-sessions", "anomalies", "activity")][string]$Category = "provisioning",
    [Parameter(Mandatory=$false)][ValidateSet("INFO", "WARN", "ERROR", "CRITICAL")][string]$Level = "INFO",
    [Parameter(Mandatory=$true)][string]$Action,
    [Parameter(Mandatory=$false)][string]$Status = "SUCCESS",
    [Parameter(Mandatory=$false)][string]$Message = "",
    [Parameter(Mandatory=$false)][string]$CustomerVMsRoot = "D:\CUSTOMER-VMS"
)

try {
    $SafeVMName = $VMName -replace '[^a-zA-Z0-9._-]', ''
    if (-not $SafeVMName) { exit 0 }

    $VMDir = Join-Path -Path $CustomerVMsRoot -ChildPath $SafeVMName
    $LogsDir = Join-Path -Path $VMDir -ChildPath "Logs"

    if (-not (Test-Path $LogsDir)) {
        New-Item -Path $LogsDir -ItemType Directory -Force | Out-Null
    }

    $LogFile = Join-Path -Path $LogsDir -ChildPath "$Category.jsonl"

    # Strip potential inline passwords/tokens before writing
    $SanitizedMessage = $Message -replace '(?i)(password|passwd|pwd|secret|token)\s*[:=]\s*[^\s,;]+', '$1=[REDACTED]'

    $Entry = @{
        timestamp = (Get-Date).ToUniversalTime().ToString("o")
        vmName    = $SafeVMName
        category  = $Category
        level     = $Level
        action    = $Action
        status    = $Status
        source    = "hyperv-powershell"
        details   = @{ message = $SanitizedMessage }
    } | ConvertTo-Json -Compress

    Add-Content -Path $LogFile -Value $Entry -Encoding UTF8
}
catch {
    # Logging must never break Hyper-V provisioning
}
