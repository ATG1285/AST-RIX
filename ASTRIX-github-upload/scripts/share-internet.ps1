param([int]$Port = 0, [switch]$NoWatchdog)

$ErrorActionPreference = 'Stop'
$root = Join-Path $PSScriptRoot '..'
$urlFile = Join-Path $root 'share-url.txt'
$logFile = Join-Path $root 'share-tunnel.log'
$toolsDir = Join-Path $root 'tools'
$cloudflared = Join-Path $toolsDir 'cloudflared.exe'
$appDataDir = Join-Path $env:APPDATA 'ast-rix'
$configFile = Join-Path $appDataDir 'tunnel-config.json'
$projectConfigFile = Join-Path $root 'tunnel-config.json'

function Get-TunnelConfig {
  foreach ($candidate in @($configFile, $projectConfigFile)) {
    if (Test-Path $candidate) {
      try { return (Get-Content $candidate -Raw | ConvertFrom-Json) }
      catch { throw "Invalid tunnel config at $candidate : $($_.Exception.Message)" }
    }
  }
  # Environment variables are useful for CI and for keeping the token out of a file.
  if ($env:CLOUDFLARE_TUNNEL_TOKEN -and $env:AST_RIX_PUBLIC_HOST) {
    return [pscustomobject]@{
      provider = 'cloudflare-named'
      tunnelToken = $env:CLOUDFLARE_TUNNEL_TOKEN
      hostname = $env:AST_RIX_PUBLIC_HOST
    }
  }
  return $null
}

function Test-PublicHealth([string]$url) {
  try {
    $response = Invoke-WebRequest -Uri "$url/api/health" -UseBasicParsing -TimeoutSec 3
    return ($response.StatusCode -eq 200)
  } catch {
    return $false
  }
}

function Find-Tailscale {
  $command = Get-Command tailscale -ErrorAction SilentlyContinue
  if ($command) { return $command.Source }
  foreach ($candidate in @(
    (Join-Path $env:ProgramFiles 'Tailscale\tailscale.exe'),
    (Join-Path ${env:ProgramFiles(x86)} 'Tailscale\tailscale.exe'),
    (Join-Path $env:LOCALAPPDATA 'Programs\Tailscale\tailscale.exe')
  )) {
    if ($candidate -and (Test-Path $candidate)) { return $candidate }
  }
  return $null
}

function Ensure-Tailscale {
  $exe = Find-Tailscale
  if (-not $exe) {
    Write-Output 'Tailscale not found. Installing Tailscale (one time)...'
    winget install --id Tailscale.Tailscale -e --silent --accept-package-agreements --accept-source-agreements | Out-Null
    $exe = Find-Tailscale
  }
  if (-not $exe) {
    throw 'Tailscale could not be installed. Install it from https://tailscale.com/download and rerun.'
  }
  $null = & $exe status --json 2>&1
  if ($LASTEXITCODE -ne 0) {
    Write-Output 'Opening Tailscale login. Sign in with Google, Microsoft, or GitHub.'
    Start-Process -FilePath $exe -ArgumentList 'login' -Wait | Out-Null
    $null = & $exe status --json 2>&1
    if ($LASTEXITCODE -ne 0) { throw 'Tailscale login was not completed.' }
  }
  return $exe
}

function Invoke-Tailscale([string]$exe, [string[]]$arguments, [int]$timeoutMs = 30000) {
  $startInfo = New-Object System.Diagnostics.ProcessStartInfo
  $startInfo.FileName = $exe
  $startInfo.Arguments = ($arguments -join ' ')
  $startInfo.RedirectStandardOutput = $true
  $startInfo.RedirectStandardError = $true
  $startInfo.UseShellExecute = $false
  $startInfo.CreateNoWindow = $true
  $process = New-Object System.Diagnostics.Process
  $process.StartInfo = $startInfo
  $null = $process.Start()
  $stdoutTask = $process.StandardOutput.ReadToEndAsync()
  $stderrTask = $process.StandardError.ReadToEndAsync()
  if (-not $process.WaitForExit($timeoutMs)) {
    $process.Kill()
    $process.WaitForExit()
    throw 'Tailscale command timed out.'
  }
  return [pscustomobject]@{
    ExitCode = $process.ExitCode
    Output = (($stdoutTask.Result + "`n" + $stderrTask.Result).Trim())
  }
}

function Assert-FunnelEnabled([string]$output) {
  $match = [regex]::Match($output, 'https://login\.tailscale\.com/f/funnel[^\s]*')
  if ($match.Success) {
    try { Start-Process $match.Value } catch { # Opening the browser is optional.
    }
    throw "Tailscale Funnel is not enabled on your tailnet. Enable it at $($match.Value), then rerun npm run share:desktop."
  }
}

function Get-TailscaleUrl([string]$exe) {
  $result = Invoke-Tailscale $exe @('funnel', 'status')
  $match = [regex]::Match($result.Output, 'https://[a-z0-9.-]+\.ts\.net')
  if ($match.Success) { return $match.Value }
  return $null
}

function Set-TailscaleFunnel([string]$exe, [int]$port) {
  $url = Get-TailscaleUrl $exe
  if ($url) { return $url }

  $result = Invoke-Tailscale $exe @('funnel', '--bg', "$port")
  Assert-FunnelEnabled $result.Output

  if ($result.ExitCode -ne 0) {
    # Configuring Funnel on Windows requires an administrator prompt.
    $outFile = Join-Path $env:TEMP 'ast-rix-tailscale-funnel.out'
    $errFile = Join-Path $env:TEMP 'ast-rix-tailscale-funnel.err'
    Remove-Item $outFile, $errFile -ErrorAction SilentlyContinue
    $elevated = Start-Process -FilePath $exe -ArgumentList @('funnel', '--bg', "$port") -Verb RunAs -PassThru -WindowStyle Hidden -RedirectStandardOutput $outFile -RedirectStandardError $errFile
    $waited = 0
    while (-not $elevated.HasExited -and $waited -lt 60) {
      Start-Sleep -Seconds 1
      $waited += 1
    }
    if (-not $elevated.HasExited) {
      $elevated.Kill()
      throw 'Administrator approval for Tailscale Funnel timed out. Approve the prompt and rerun.'
    }
    $elevatedOutput = ''
    foreach ($file in @($outFile, $errFile)) {
      if (Test-Path $file) { $elevatedOutput += (Get-Content $file -Raw) + "`n" }
    }
    Assert-FunnelEnabled $elevatedOutput
    if ($elevated.ExitCode -ne 0) {
      throw "Tailscale Funnel failed: $($elevatedOutput.Trim())"
    }
  }

  Start-Sleep -Seconds 3
  $url = Get-TailscaleUrl $exe
  if (-not $url) {
    throw 'Tailscale Funnel did not start. Approve Funnel in the Tailscale admin console, then rerun.'
  }
  return $url
}

if (-not $Port) {
  foreach ($candidate in 3001..3006) {
    try {
      $response = Invoke-WebRequest -Uri "http://127.0.0.1:$candidate/join.html" -UseBasicParsing -TimeoutSec 2
      if ($response.StatusCode -eq 200) { $Port = $candidate; break }
    } catch {
      # Port is not serving the Player App.
    }
  }
}
if (-not $Port) {
  throw 'No AST RIX server found on ports 3001-3006. Start the Creator App first.'
}

# Clear any previous tunnel before starting a new one.
Get-CimInstance Win32_Process -ErrorAction SilentlyContinue |
  Where-Object {
    ($_.Name -eq 'node.exe' -and ($_.CommandLine -like '*localtunnel*' -or $_.CommandLine -like '*lt.js*')) -or
    ($_.Name -eq 'cloudflared.exe') -or
    ($_.Name -eq 'cmd.exe' -and ($_.CommandLine -like '*localtunnel*' -or $_.CommandLine -like '*cloudflared*'))
  } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }

Remove-Item $logFile, $urlFile -ErrorAction SilentlyContinue

$url = $null
$provider = ''

# Permanent mode: Cloudflare Named Tunnel. The hostname is fixed forever, so
# players can keep the same link and QR code. Configure once by copying
# scripts/tunnel-config.example.json to the app-data folder and filling in the
# token and hostname (see README.md).
$config = Get-TunnelConfig

# Permanent mode without a domain: Tailscale Funnel. The PC running Creator
# stays the server; Funnel publishes its local port at a fixed https://*.ts.net
# URL. LAN players continue to use the local IP directly.
if ($config -and $config.provider -eq 'tailscale') {
  try {
    $tailscale = Ensure-Tailscale
    $url = Set-TailscaleFunnel $tailscale $Port
    $ready = $false
    for ($i = 0; $i -lt 45; $i++) {
      Start-Sleep -Seconds 1
      if (Test-PublicHealth $url) { $ready = $true; break }
    }
    if (-not $ready) { throw "Tailscale URL $url did not become healthy." }
    $provider = 'Tailscale Funnel (permanent, no domain)'
  } catch {
    throw "Tailscale Funnel failed: $($_.Exception.Message)"
  }
}

if (-not $url -and $config -and ($config.provider -eq 'cloudflare-named' -or $config.tunnelToken)) {
  $token = [string]$config.tunnelToken
  $hostname = ([string]$config.hostname).Trim().TrimEnd('/')
  $hostname = $hostname -replace '^https?://', ''
  if (-not $token -or -not $hostname) {
    throw 'Permanent Cloudflare tunnel requires both tunnelToken and hostname.'
  }
  $url = "https://$hostname"
  try {
    if (-not (Test-Path $cloudflared)) {
      New-Item -ItemType Directory -Path $toolsDir -Force | Out-Null
      $ProgressPreference = 'SilentlyContinue'
      Invoke-WebRequest -Uri 'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe' -OutFile $cloudflared -TimeoutSec 180
    }
    $escapedToken = $token.Replace('"', '\"')
    $cmdLine = '/c ""' + $cloudflared + '" tunnel run --token "' + $escapedToken + '" --no-autoupdate > "' + $logFile + '" 2>&1"'
    Start-Process -FilePath 'cmd.exe' -ArgumentList $cmdLine -WindowStyle Minimized | Out-Null
    $ready = $false
    for ($i = 0; $i -lt 45; $i++) {
      Start-Sleep -Seconds 1
      if (Test-PublicHealth $url) { $ready = $true; break }
    }
    if (-not $ready) { throw "Named tunnel did not become healthy. See $logFile" }
    $provider = 'Cloudflare Named Tunnel (permanent)'
  } catch {
    throw "Configured permanent tunnel failed: $($_.Exception.Message)"
  }
}

# Preferred: Cloudflare quick tunnel. No account required and far more stable
# than localtunnel. The binary is downloaded once on first use.
if (-not $url) {
  try {
    if (-not (Test-Path $cloudflared)) {
      New-Item -ItemType Directory -Path $toolsDir -Force | Out-Null
      $ProgressPreference = 'SilentlyContinue'
      Invoke-WebRequest -Uri 'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe' -OutFile $cloudflared -TimeoutSec 180
    }
    # The doubled outer quotes let cmd.exe handle a quoted executable path even
    # if the project lives under a folder with spaces. cloudflared logs to stderr,
    # so 2>&1 is required. A hidden window prevents cloudflared from starting, so
    # launch minimized instead.
    $cmdLine = '/c ""' + $cloudflared + '" tunnel --url http://127.0.0.1:' + $Port + ' --no-autoupdate > "' + $logFile + '" 2>&1"'
    Start-Process -FilePath 'cmd.exe' -ArgumentList $cmdLine -WindowStyle Minimized | Out-Null
    for ($i = 0; $i -lt 45; $i++) {
      Start-Sleep -Seconds 1
      if (Test-Path $logFile) {
        $text = [string](Get-Content $logFile -Raw -ErrorAction SilentlyContinue)
        $match = [regex]::Match($text, 'https://[a-z0-9-]+\.trycloudflare\.com')
        if ($match.Success) { $url = $match.Value; $provider = 'Cloudflare Tunnel'; break }
      }
    }
  } catch {
    $url = $null
  }
}

# Fallback: localtunnel, used if cloudflared could not be downloaded or started.
if (-not $url) {
  Remove-Item $logFile -ErrorAction SilentlyContinue
  $cmdLine = '/c npx -y localtunnel --port ' + $Port + ' > "' + $logFile + '" 2>&1'
  Start-Process -FilePath 'cmd.exe' -ArgumentList $cmdLine -WindowStyle Hidden | Out-Null
  for ($i = 0; $i -lt 60; $i++) {
    Start-Sleep -Seconds 1
    if (Test-Path $logFile) {
      $text = [string](Get-Content $logFile -Raw -ErrorAction SilentlyContinue)
      $match = [regex]::Match($text, 'https://[^\s]+\.loca\.lt')
      if ($match.Success) { $url = $match.Value; $provider = 'localtunnel'; break }
    }
  }
}

if (-not $url) { throw "Tunnel did not start. See $logFile" }
Set-Content -Path $urlFile -Value $url

# The installed Creator App reads the tunnel URL from its user-data folder.
$appDataFile = Join-Path $env:APPDATA 'ast-rix\share-url.txt'
New-Item -ItemType Directory -Path (Split-Path $appDataFile) -Force | Out-Null
Set-Content -Path $appDataFile -Value $url

# Keep a lightweight watchdog running so a dropped tunnel is restored.
if (-not $NoWatchdog) {
  Get-CimInstance Win32_Process -Filter "Name = 'powershell.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -like '*tunnel-watchdog.ps1*' } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
  $watch = Join-Path $PSScriptRoot 'tunnel-watchdog.ps1'
  Start-Process -FilePath 'powershell.exe' -ArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ('"' + $watch + '"'), '-Port', $Port) -WindowStyle Minimized | Out-Null
}

$ip = (Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
  Where-Object { $_.IPAddress -like '192.168.*' -or $_.IPAddress -like '10.*' } |
  Select-Object -First 1).IPAddress

Write-Output "Provider: $provider"
Write-Output "Detected port: $Port"
Write-Output "Public player: $url/join.html"
if ($ip) { Write-Output "LAN player: http://$ip`:$Port/join.html" }
Write-Output "URL saved to: $urlFile"
