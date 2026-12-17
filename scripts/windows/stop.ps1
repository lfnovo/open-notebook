$ErrorActionPreference = 'Stop'
$records = "$PSScriptRoot\..\..\logs\windows-pids.log"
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
