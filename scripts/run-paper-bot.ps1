# Keeps the paper-trading server running on Windows.
#
# If the server crashes or exits, it starts again after a pause. The paper
# account is saved in data\paper\, so a restart picks up where it left off,
# and PAPER_AUTOSTART=true in .env starts trading without the dashboard.
# Paper mode only: this script refuses to run in demo or live mode, which
# must always be started by hand. Press Ctrl+C to stop.
#
#   powershell -ExecutionPolicy Bypass -File scripts\run-paper-bot.ps1

$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
Set-Location $repo

$envFile = Join-Path $repo '.env'
if (-not (Test-Path $envFile)) {
    Write-Host 'Missing .env. Copy .env.example to .env and fill in your Kalshi key ID.' -ForegroundColor Red
    exit 2
}
$envText = Get-Content $envFile -Raw
$mode = 'paper'
if ($envText -match '(?m)^\s*TRADING_MODE\s*=\s*([A-Za-z]+)') { $mode = $Matches[1].ToLower() }
if ($mode -ne 'paper') {
    Write-Host "TRADING_MODE is '$mode'. This auto-restart script only runs paper mode; start demo or live trading by hand." -ForegroundColor Red
    exit 2
}
if ($envText -notmatch '(?m)^\s*KALSHI_API_KEY\s*=\s*(\S+)' -or $Matches[1] -eq 'your_api_key_here') {
    Write-Host 'Set KALSHI_API_KEY in .env to your Kalshi API key ID first.' -ForegroundColor Red
    exit 2
}
if ($envText -notmatch '(?m)^\s*PAPER_AUTOSTART\s*=\s*(1|true|yes)\b') {
    Write-Host 'Note: PAPER_AUTOSTART is not true, so after each restart the bot waits for the dashboard toggle.' -ForegroundColor Yellow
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
    Write-Host "`n=== Paper bot run $run starting $(Get-Date -Format s) ===" -ForegroundColor Cyan
    $started = Get-Date
    & $node server.js
    $code = $LASTEXITCODE
    $ranFor = (Get-Date) - $started
    # A crash right after starting is usually a setup problem (port in use, bad
    # .env, unreadable account file): wait longer so it doesn't spin.
    $wait = if ($ranFor.TotalSeconds -lt 30) { 60 } else { 10 }
    Write-Host "Server exited with code $code after $([int]$ranFor.TotalMinutes) min. Restarting in $wait seconds (Ctrl+C to stop)..." -ForegroundColor Yellow
    Start-Sleep -Seconds $wait
}
