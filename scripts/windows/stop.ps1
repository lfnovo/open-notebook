# -SkipLock is for start.ps1, which calls this script while it holds the startup lock.
param([switch]$SkipLock)
$ErrorActionPreference = 'Stop'
$logs = "$PSScriptRoot\..\..\logs"
$records = "$logs\windows-pids.log"
$lock = $null
if (!$SkipLock -and (Test-Path -LiteralPath $logs)) {
    # Refuse to run while start.ps1 is still launching services and recording PIDs.
    try {
        $lock = [IO.FileStream]::new("$logs\windows-start.log", 'OpenOrCreate', [IO.FileAccess]::Write, 'None', 4096, [IO.FileOptions]::DeleteOnClose)
    } catch { throw "A start is in progress. Retry stop.ps1 when it finishes. $_" }
}
try {
    if (!(Test-Path -LiteralPath $records)) { return }
    $lines = @(Get-Content -LiteralPath $records)
    [array]::Reverse($lines)
    $failed = @()
    foreach ($line in $lines) {
        $number, $started = $line -split ' '
        $live = Get-Process -Id $number -ErrorAction Ignore
        if (!$live) { continue }
        # A stale PID may now belong to a protected process.
        try { $startTime = $live.StartTime } catch [System.ComponentModel.Win32Exception] { continue }
        if (!$startTime -or $startTime.ToFileTimeUtc() -ne $started) { continue }
        try {
            taskkill.exe /PID $number /T /F
            if ($LASTEXITCODE -ne 0) { $failed = @($line) + $failed }
        } catch {
            Write-Warning $_
            $failed = @($line) + $failed
        }
    }
    if ($failed.Count) {
        Set-Content -LiteralPath $records -Value $failed
        throw "Some processes could not be stopped. Retry stop.ps1. See $records"
    }
    Remove-Item -LiteralPath $records
} finally {
    if ($lock) { $lock.Dispose() }
}
