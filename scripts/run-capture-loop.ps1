# Keeps the Kalshi market-data capture running on Windows.
#
# Each capture run stops cleanly when it reaches CAPTURE_MAX_BYTES and a new
# run starts a new file. Configuration errors (exit code 2) stop the loop;
# other failures retry after a pause. Press Ctrl+C to stop.
#
#   powershell -ExecutionPolicy Bypass -File scripts\run-capture-loop.ps1

$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
Set-Location $repo

$envFile = Join-Path $repo '.env'
if (-not (Test-Path $envFile)) {
    Write-Host 'Missing .env. Copy .env.example to .env and fill in your Kalshi key ID.' -ForegroundColor Red
    exit 2
}
$envText = Get-Content $envFile -Raw
if ($envText -notmatch '(?m)^\s*KALSHI_API_KEY\s*=\s*(\S+)' -or $Matches[1] -eq 'your_api_key_here') {
    Write-Host 'Set KALSHI_API_KEY in .env to your Kalshi API key ID first.' -ForegroundColor Red
    exit 2
}
$keyPath = './kalshi_private_key.pem'
if ($envText -match '(?m)^\s*KALSHI_PRIVATE_KEY_PATH\s*=\s*(\S+)') { $keyPath = $Matches[1] }
if (-not (Test-Path (Join-Path $repo $keyPath)) -and -not (Test-Path $keyPath)) {
    Write-Host "Private key not found at $keyPath. Save the .pem file Kalshi gave you there." -ForegroundColor Red
    exit 2
}

# A terminal opened before Node.js was installed may not have it on PATH yet.
$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node -and (Test-Path "$env:ProgramFiles\nodejs\node.exe")) { $node = "$env:ProgramFiles\nodejs\node.exe" }
if (-not $node) {
    Write-Host 'Node.js not found. Install it with: winget install OpenJS.NodeJS.LTS' -ForegroundColor Red
    exit 2
}

$run = 0
while ($true) {
    $run++
    Write-Host "`n=== Capture run $run starting $(Get-Date -Format s) ===" -ForegroundColor Cyan
    & $node scripts/capture-kalshi-history.js
    $code = $LASTEXITCODE
    if ($code -eq 2) {
        Write-Host 'Capture reported a configuration problem (exit 2). Fix .env or the key file, then start again.' -ForegroundColor Red
        exit 2
    }
    if ($code -eq 0) {
        Write-Host 'Run finished (size limit or stop). Starting the next run in 5 seconds...'
        Start-Sleep -Seconds 5
    } else {
        Write-Host "Capture exited with code $code. Retrying in 60 seconds..." -ForegroundColor Yellow
        Start-Sleep -Seconds 60
    }
}
