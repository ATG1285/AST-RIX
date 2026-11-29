param([int]$Port = 0)

$ErrorActionPreference = 'Stop'
$root = Join-Path $PSScriptRoot '..'
$urlFile = Join-Path $root 'share-url.txt'
$logFile = Join-Path $root 'watchdog.log'
$shareScript = Join-Path $PSScriptRoot 'share-internet.ps1'

function Log($message) {
  try { Add-Content -Path $logFile -Value "$(Get-Date -Format o)  $message" } catch { }
}

Log "Watchdog started (port $Port)."

$failures = 0
while ($true) {
  Start-Sleep -Seconds 30

  $healthy = $false
  try {
    $url = (Get-Content $urlFile -Raw -ErrorAction Stop).Trim()
    if ($url -match '^https?://') {
      $response = Invoke-WebRequest -Uri "$url/api/health" -UseBasicParsing -TimeoutSec 15
      $healthy = ($response.StatusCode -eq 200)
    }
  } catch {
    $healthy = $false
  }
  if ($healthy) { $failures = 0; continue }

  # Require two consecutive failed checks so a brief Creator App restart does
  # not churn the public URL.
  $failures += 1
  if ($failures -lt 2) {
    Log "Health check failed ($failures/2); waiting to confirm."
    continue
  }

  # The public URL is unreachable — start a fresh tunnel and rewrite the URL
  # file. The Creator App reads that file on every /config request, so the QR
  # code and player links update automatically without restarting the app.
  Log "Tunnel is unreachable; restarting (port $Port)."
  try {
    & $shareScript -Port $Port -NoWatchdog | Out-Null
    Log "Restart finished."
  } catch {
    Log "Restart failed: $($_.Exception.Message)"
  }
  $failures = 0
}
