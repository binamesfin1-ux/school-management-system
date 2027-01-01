# Share EduOS publicly for a limited time through a Cloudflare quick tunnel.
#
#   powershell -ExecutionPolicy Bypass -File tools\start-public.ps1
#
# What it does:
#   1. Builds the client (production, same-origin gateway via client/.env.production).
#   2. Starts the API server on port 8082 (billing scheduler off, so it can run
#      alongside a local `npm run dev` on 8080 without double-billing).
#   3. Starts a Cloudflare quick tunnel to :8082 and prints the public URL.
#
# The URL is different every run. The app does NOT need rebuilding when it
# changes: in production the client calls /api and wss:// on its own host, so any
# tunnel URL works. Share the new URL, and stop the shared session (limited time)
# by killing the cloudflared process (or taskkill /F /IM cloudflared.exe).

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$temp = Join-Path $env:TEMP "opencode"
New-Item -ItemType Directory -Force -Path $temp | Out-Null

Write-Host "==> Building client (production)" -ForegroundColor Cyan
Push-Location $root
npm.cmd run build
if ($LASTEXITCODE -ne 0) { throw "Client build failed" }
Pop-Location

Write-Host "==> Starting API server on :8082" -ForegroundColor Cyan
$env:PORT = "8082"
$env:NODE_ENV = "production"
$env:DISABLE_BILLING_SCHEDULER = "1"
$serverLog = Join-Path $temp "eduos-prod-8082.log"
$serverErr = Join-Path $temp "eduos-prod-8082.err.log"
$null = Start-Process -FilePath "npm.cmd" -ArgumentList "start" `
  -WorkingDirectory (Join-Path $root "server") `
  -RedirectStandardOutput $serverLog -RedirectStandardError $serverErr `
  -WindowStyle Hidden
Start-Sleep -Seconds 10
$up = $false
for ($i = 0; $i -lt 12; $i++) {
  try {
    $h = Invoke-WebRequest -Uri "http://localhost:8082/api/health" -UseBasicParsing -TimeoutSec 5
    if ($h.StatusCode -eq 200) { $up = $true; break }
  } catch { }
  Start-Sleep -Seconds 2
}
if (-not $up) {
  Write-Host "Server did not come up. Check:" -ForegroundColor Red
  Get-Content $serverLog,$serverErr -ErrorAction SilentlyContinue | Select-Object -Last 25
  throw "API server failed to start"
}
Write-Host "API server is up on :8082" -ForegroundColor Green

Write-Host "==> Starting Cloudflare quick tunnel" -ForegroundColor Cyan
$cf = "C:\Program Files (x86)\cloudflared\cloudflared.exe"
if (-not (Test-Path $cf)) { $cf = (Get-Command cloudflared -ErrorAction SilentlyContinue).Source }
if (-not $cf) { throw "cloudflared not found. Install: winget install Cloudflare.cloudflared" }
$cfLog = Join-Path $temp "cloudflared.log"
$cfErr = Join-Path $temp "cloudflared.log.err"
$null = Start-Process -FilePath $cf -ArgumentList "tunnel","--url","http://localhost:8082" `
  -RedirectStandardOutput $cfLog -RedirectStandardError $cfErr -WindowStyle Hidden

$url = $null
for ($i = 0; $i -lt 30; $i++) {
  Start-Sleep -Seconds 2
  $url = Get-Content $cfLog,$cfErr -ErrorAction SilentlyContinue |
    Select-String -Pattern "https://[a-z0-9-]+\.trycloudflare\.com" |
    ForEach-Object { $_.Matches[0].Value } | Select-Object -First 1
  if ($url) { break }
}
if (-not $url) { throw "Could not obtain tunnel URL. Check $cfErr" }

Write-Host ""
Write-Host "=======================================================" -ForegroundColor Green
Write-Host "  PUBLIC URL:  $url" -ForegroundColor Yellow
Write-Host "=======================================================" -ForegroundColor Green
Write-Host "Share this link. It lasts until cloudflared is stopped."
Write-Host "Stop the shared session (limited time):"
Write-Host "   taskkill /F /IM cloudflared.exe"
Write-Host "New link each run - no rebuild needed. The server keeps"
Write-Host "running on :8082 until you stop it (see task manager)."