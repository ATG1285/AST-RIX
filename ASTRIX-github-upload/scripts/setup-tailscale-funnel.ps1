$ErrorActionPreference = 'Stop'

$root = Join-Path $PSScriptRoot '..'
$appDataDir = Join-Path $env:APPDATA 'ast-rix'
$configFile = Join-Path $appDataDir 'tunnel-config.json'
$shareScript = Join-Path $PSScriptRoot 'share-internet.ps1'
$creatorExe = Join-Path $root '..\..\AST RIX Creator.exe'

Write-Host ''
Write-Host 'AST RIX - Permanent Internet Link Setup' -ForegroundColor Cyan
Write-Host 'This will configure Tailscale Funnel so players can join over the internet.' -ForegroundColor Gray
Write-Host ''

New-Item -ItemType Directory -Path $appDataDir -Force | Out-Null
@{
  provider = 'tailscale'
} | ConvertTo-Json | Set-Content -Path $configFile -Encoding UTF8
Write-Host "Saved tunnel config: $configFile" -ForegroundColor Green

# Make sure the Creator app/server is running before configuring Funnel.
$healthy = $false
for ($port = 3001; $port -le 3006; $port += 1) {
  try {
    $response = Invoke-WebRequest -Uri "http://127.0.0.1:$port/api/health" -UseBasicParsing -TimeoutSec 2
    if ($response.StatusCode -eq 200) { $healthy = $true; break }
  } catch {}
}

if (-not $healthy) {
  $resolvedExe = Resolve-Path -LiteralPath $creatorExe -ErrorAction SilentlyContinue
  if ($resolvedExe) {
    Write-Host 'Starting AST RIX Creator...' -ForegroundColor Yellow
    Start-Process -FilePath $resolvedExe.Path | Out-Null
    for ($i = 0; $i -lt 60; $i += 1) {
      Start-Sleep -Milliseconds 500
      for ($port = 3001; $port -le 3006; $port += 1) {
        try {
          $response = Invoke-WebRequest -Uri "http://127.0.0.1:$port/api/health" -UseBasicParsing -TimeoutSec 2
          if ($response.StatusCode -eq 200) { $healthy = $true; break }
        } catch {}
      }
      if ($healthy) { break }
    }
  }
}

if (-not $healthy) {
  throw 'AST RIX Creator is not running. Start the app, then run this setup again.'
}

if (-not (Test-Path -LiteralPath $shareScript)) {
  throw "Share script not found: $shareScript"
}

Write-Host 'Configuring Tailscale Funnel...' -ForegroundColor Yellow
Write-Host 'You may be asked to sign in to Tailscale and approve an administrator prompt.' -ForegroundColor Yellow
& powershell -ExecutionPolicy Bypass -File $shareScript
if ($LASTEXITCODE -ne 0) {
  throw 'Tailscale Funnel setup did not complete successfully.'
}

Write-Host ''
Write-Host 'Setup complete. The public join link will be shown by the share script above.' -ForegroundColor Green
Write-Host 'Keep AST RIX Creator running on this PC to keep the public link active.' -ForegroundColor Gray
