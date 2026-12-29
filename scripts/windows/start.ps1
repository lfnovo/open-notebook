param([string]$DataDir = "$env:USERPROFILE\Projects\open-notebook-data\surrealdb")
$ErrorActionPreference = 'Stop'
$root = (Get-Item -LiteralPath "$PSScriptRoot\..\..").FullName
$logs = "$root\logs"
$records = "$logs\windows-pids.log"
$standalone = "$root\frontend\.next\standalone"

function ConvertTo-QuotedArgument([string]$value) {
    # Double backslashes before embedded quotes and the closing quote.
    $escaped = $value -replace '(\\*)"', '$1$1\"' -replace '(\\+)$', '$1$1'
    return '"' + $escaped + '"'
}

function Start-BackgroundService($name, $exe, $arguments, $directory = $root) {
    $process = Start-Process -FilePath $exe -ArgumentList $arguments -WorkingDirectory $directory `
        -WindowStyle Hidden -PassThru -RedirectStandardOutput "$logs\$name.log" `
        -RedirectStandardError "$logs\$name.err.log"
    try {
        if ($process.HasExited) { throw "$name exited. Check $logs\$name.err.log" }
        Add-Content -LiteralPath $records -Value "$($process.Id) $($process.StartTime.ToFileTimeUtc())"
    } catch {
        if (!$process.HasExited) { taskkill.exe /PID $process.Id /T /F }
        throw
    }
    return $process
}

[IO.Directory]::CreateDirectory($logs) | Out-Null
# Serialize starts even before the first PID is recorded.
$saved = @{}
try {
    $lock = [IO.FileStream]::new("$logs\windows-start.log", 'OpenOrCreate', [IO.FileAccess]::Write, 'None', 4096, [IO.FileOptions]::DeleteOnClose)
} catch { throw "Cannot lock $logs for startup. Another start may be running. $_" }
try {
    if (Test-Path -LiteralPath $records) {
        foreach ($line in (Get-Content -LiteralPath $records)) {
            $number, $started = $line -split ' '
            $live = Get-Process -Id $number -ErrorAction Ignore
            if (!$live) { continue }
            # A stale PID may now belong to a protected process.
            try { $startTime = $live.StartTime } catch [System.ComponentModel.Win32Exception] { continue }
            if (!$startTime -or $startTime.ToFileTimeUtc() -ne $started) { continue }
            throw 'Already running. Run stop.ps1 first.'
        }
    }
    foreach ($key in 'PYTHONPATH', 'PYTHONUTF8', 'HOSTNAME', 'PORT', 'SURREAL_PASS', 'INTERNAL_API_URL', 'API_PORT', 'API_URL') {
        $saved[$key] = [Environment]::GetEnvironmentVariable($key)
    }
    foreach ($line in (Get-Content -LiteralPath "$root\.env" -Encoding UTF8)) {
        if ($line -match '^\s*(\w+)\s*=(.*)$') {
            $key, $value = $Matches[1], $Matches[2].Trim()
            # Quoted values keep everything inside the quotes; unquoted values drop a trailing # comment.
            if ($value -match '^(["''])(.*?)\1') { $value = $Matches[2] } else { $value = $value -replace '\s+#.*$', '' }
            if (!$saved.ContainsKey($key)) { $saved[$key] = [Environment]::GetEnvironmentVariable($key) }
            [Environment]::SetEnvironmentVariable($key, $value)
        }
    }
    $apiPort = 5055
    # A blank API_PORT would crash the API, so treat it as unset and use the 5055 default.
    if ($null -ne $env:API_PORT -and !$env:API_PORT.Trim()) { Remove-Item Env:API_PORT }
    if ($env:API_PORT -and (!([int]::TryParse($env:API_PORT, [ref]$apiPort)) -or $apiPort -lt 1 -or $apiPort -gt 65535)) {
        throw "API_PORT must be a whole number from 1 to 65535, got '$env:API_PORT'."
    }
    # SurrealDB and the frontend always bind 8000 and 8502.
    if ($apiPort -in 8000, 8502) { throw "API_PORT $apiPort is used by SurrealDB or the frontend. Pick another port." }
    $ports = [Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners().Port
    foreach ($port in $apiPort, 8000, 8502) {
        if ($ports -contains $port) { throw "Port $port is in use. Stop existing services first." }
    }
    if (!(Test-Path -LiteralPath "$standalone\server.js" -PathType Leaf)) { throw 'Run npm run build in frontend first.' }
    foreach ($asset in '.next\static', 'public') {
        if (!(Test-Path -LiteralPath "$standalone\$asset")) {
            Copy-Item -LiteralPath "$root\frontend\$asset" -Destination "$standalone\$asset" -Recurse
        }
    }
    [IO.File]::WriteAllText($records, '')
    try {
        # SurrealDB reads SURREAL_USER and SURREAL_PASS from the environment,
        # which keeps the password off the process command line.
        if ($env:SURREAL_PASSWORD) { $env:SURREAL_PASS = $env:SURREAL_PASSWORD }
        # Windows PowerShell joins ArgumentList elements with spaces.
        $argsDb = 'start', '--bind', '127.0.0.1:8000', (ConvertTo-QuotedArgument "rocksdb:$DataDir")
        $db = Start-BackgroundService surrealdb surreal $argsDb
        $healthy = $false
        for ($i = 0; $i -lt 20 -and !$db.HasExited; $i++) {
            try {
                Invoke-WebRequest 'http://127.0.0.1:8000/health' -UseBasicParsing -TimeoutSec 1 | Out-Null
                $healthy = $true
                break
            } catch { Start-Sleep -Milliseconds 500 }
        }
        if (!$healthy -or $db.HasExited) { throw "SurrealDB failed to start. Check $logs\surrealdb.err.log" }
        $env:PYTHONPATH = $root
        # Logs are files, and the worker prints characters Windows code pages lack.
        $env:PYTHONUTF8 = '1'
        Start-BackgroundService api uv 'run run_api.py' | Out-Null
        Start-BackgroundService worker uv 'run python -m surreal_commands.cli.worker --import-modules commands' | Out-Null
        $env:HOSTNAME = '127.0.0.1'
        $env:PORT = '8502'
        if (!$env:INTERNAL_API_URL) { $env:INTERNAL_API_URL = "http://127.0.0.1:$apiPort" }
        # Without API_URL the frontend sends the browser to port 5055.
        if ($apiPort -ne 5055 -and !$env:API_URL -and !$env:NEXT_PUBLIC_API_URL) { $env:API_URL = "http://127.0.0.1:$apiPort" }
        Start-BackgroundService frontend node 'server.js' $standalone | Out-Null
        Write-Host "Services launched. Open http://127.0.0.1:8502 (logs in $logs)"
    } catch {
        # This script already holds the startup lock.
        & "$PSScriptRoot\stop.ps1" -SkipLock
        throw
    }
} finally {
    $lock.Dispose()
    foreach ($key in $saved.Keys) { [Environment]::SetEnvironmentVariable($key, $saved[$key]) }
}
