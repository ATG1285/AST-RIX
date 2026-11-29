import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { pipeline } from 'node:stream/promises'
import { Readable } from 'node:stream'
import { createWriteStream } from 'node:fs'
import { fileURLToPath } from 'node:url'

// Cross-platform public tunnel launcher used on macOS/Linux. The Windows app
// keeps the equivalent PowerShell script; both write the same URL files.
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const toolsDir = path.join(root, 'tools')
const urlFile = path.join(root, 'share-url.txt')
const logFile = path.join(root, 'share-tunnel.log')
const pidFile = path.join(toolsDir, 'cloudflared.pid')
const watchdogPidFile = path.join(toolsDir, 'watchdog.pid')
const watchdogScript = path.join(root, 'scripts', 'tunnel-watchdog.mjs')

const args = process.argv.slice(2)
const noWatchdog = args.includes('--no-watchdog')
const portIndex = args.indexOf('--port')
const requestedPort = portIndex >= 0 ? Number(args[portIndex + 1]) : 0

function log(message) {
  console.log(message)
}

async function detectPort() {
  if (requestedPort) return requestedPort
  for (let candidate = 3001; candidate <= 3006; candidate += 1) {
    try {
      const response = await fetch(`http://127.0.0.1:${candidate}/join.html`, { signal: AbortSignal.timeout(1500) })
      if (response.ok) return candidate
    } catch {
      // Not the running Creator App.
    }
  }
  throw new Error('No AST RIX server found on ports 3001-3006. Start the Creator App first.')
}

/** Electron's userData location, where the server reads share-url.txt from. */
function appDataDir() {
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support', 'AST RIX Creator')
  if (process.platform === 'win32') return path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'ast-rix')
  return path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'AST RIX Creator')
}

/** Optional permanent tunnel config. Kept in userData so it survives kit updates. */
function readTunnelConfig() {
  const candidates = [
    path.join(appDataDir(), 'tunnel-config.json'),
    path.join(root, 'tunnel-config.json'),
  ]
  for (const file of candidates) {
    if (!fs.existsSync(file)) continue
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8'))
    } catch (error) {
      throw new Error(`Invalid tunnel config at ${file}: ${error.message}`)
    }
  }
  if (process.env.CLOUDFLARE_TUNNEL_TOKEN && process.env.AST_RIX_PUBLIC_HOST) {
    return {
      provider: 'cloudflare-named',
      tunnelToken: process.env.CLOUDFLARE_TUNNEL_TOKEN,
      hostname: process.env.AST_RIX_PUBLIC_HOST,
    }
  }
  return null
}

function normalizeHostname(value) {
  return String(value || '').trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '')
}

const tailscaleEnv = () => ({ ...process.env, TAILSCALE_BE_CLI: '1' })

function findTailscale() {
  const candidates = [
    'tailscale',
    '/Applications/Tailscale.app/Contents/MacOS/Tailscale',
    '/usr/local/bin/tailscale',
    '/opt/homebrew/bin/tailscale',
  ]
  for (const candidate of candidates) {
    try {
      const result = spawnSync(candidate, ['version'], { env: tailscaleEnv(), stdio: 'ignore', timeout: 10_000 })
      if (result.status === 0) return candidate
    } catch {
      // Not installed at this path.
    }
  }
  return null
}

function runTailscale(executable, args, extra = {}) {
  return spawnSync(executable, args, {
    env: tailscaleEnv(),
    encoding: 'utf8',
    timeout: 30_000,
    ...extra,
  })
}

function ensureTailscale() {
  const executable = findTailscale()
  if (!executable) {
    throw new Error('Tailscale is not installed. Install it from https://tailscale.com/download, sign in, then rerun npm run share:desktop.')
  }
  const status = runTailscale(executable, ['status', '--json'])
  if (status.status !== 0) {
    log('Opening Tailscale login. Sign in with Google, Microsoft, or GitHub.')
    const login = runTailscale(executable, ['login'], { stdio: 'inherit', timeout: 180_000 })
    if (login.status !== 0) throw new Error('Tailscale login was not completed.')
  }
  return executable
}

function tailscaleOutput(result) {
  return `${result.stdout || ''}\n${result.stderr || ''}`
}

function assertFunnelEnabled(output) {
  const match = output.match(/https:\/\/login\.tailscale\.com\/f\/funnel[^\s]*/)
  if (!match) return
  const url = match[0]
  try {
    const opener = process.platform === 'darwin' ? 'open' : 'xdg-open'
    spawn(opener, [url], { stdio: 'ignore' })
  } catch {
    // Opening the browser is optional; the URL is in the error message.
  }
  throw new Error(`Tailscale Funnel is not enabled on your tailnet. Enable it at ${url}, then rerun npm run share:desktop.`)
}

function getTailscaleUrl(executable) {
  const result = runTailscale(executable, ['funnel', 'status'])
  const match = tailscaleOutput(result).match(/https:\/\/[a-z0-9.-]+\.ts\.net/i)
  return match ? match[0] : null
}

async function setTailscaleFunnel(executable, port) {
  let url = getTailscaleUrl(executable)
  if (url) return url
  let result = runTailscale(executable, ['funnel', '--bg', String(port)])
  assertFunnelEnabled(tailscaleOutput(result))
  if (result.status !== 0) {
    result = runTailscale('sudo', ['-n', executable, 'funnel', '--bg', String(port)])
    assertFunnelEnabled(tailscaleOutput(result))
  }
  if (result.status !== 0) {
    throw new Error(`Tailscale Funnel did not start: ${tailscaleOutput(result).trim()}`)
  }
  await new Promise((resolve) => setTimeout(resolve, 3000))
  url = getTailscaleUrl(executable)
  if (!url) throw new Error('Tailscale Funnel did not report a public URL.')
  return url
}

function cloudflareAsset() {
  if (process.platform === 'darwin') {
    return process.arch === 'arm64' ? 'cloudflared-darwin-arm64.tgz' : 'cloudflared-darwin-amd64.tgz'
  }
  if (process.platform === 'linux') {
    return process.arch === 'arm64' ? 'cloudflared-linux-arm64' : 'cloudflared-linux-amd64'
  }
  throw new Error(`Unsupported platform for cloudflared: ${process.platform} ${process.arch}`)
}

async function download(url, destination) {
  const response = await fetch(url, { redirect: 'follow' })
  if (!response.ok || !response.body) throw new Error(`Download failed (${response.status}): ${url}`)
  await pipeline(Readable.fromWeb(response.body), createWriteStream(destination))
}

function findBinary(directory) {
  const candidates = []
  const visit = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name)
      if (entry.isDirectory()) visit(full)
      else if (entry.name === 'cloudflared' || entry.name === 'cloudflared.exe') candidates.unshift(full)
      else if (entry.name.startsWith('cloudflared') && !entry.name.endsWith('.tgz')) candidates.push(full)
    }
  }
  visit(directory)
  return candidates[0] || null
}

async function ensureCloudflared() {
  const binary = path.join(toolsDir, process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared')
  if (fs.existsSync(binary)) return binary

  fs.mkdirSync(toolsDir, { recursive: true })
  const asset = cloudflareAsset()
  const url = `https://github.com/cloudflare/cloudflared/releases/latest/download/${asset}`
  log(`Downloading ${asset} (first run only)…`)

  if (asset.endsWith('.tgz')) {
    const archive = path.join(toolsDir, asset)
    const extractDir = path.join(toolsDir, 'cloudflared-extract')
    fs.rmSync(archive, { force: true })
    fs.rmSync(extractDir, { recursive: true, force: true })
    fs.mkdirSync(extractDir, { recursive: true })
    await download(url, archive)
    const untar = spawnSync('tar', ['-xzf', archive, '-C', extractDir], { stdio: 'inherit' })
    if (untar.status !== 0) throw new Error('Could not extract cloudflared')
    const extracted = findBinary(extractDir)
    if (!extracted) throw new Error('cloudflared binary not found in downloaded archive')
    fs.copyFileSync(extracted, binary)
    fs.rmSync(extractDir, { recursive: true, force: true })
    fs.rmSync(archive, { force: true })
  } else {
    await download(url, binary)
  }

  if (process.platform !== 'win32') fs.chmodSync(binary, 0o755)
  return binary
}

function stopPidFromFile(file) {
  try {
    const pid = Number(fs.readFileSync(file, 'utf8').trim())
    if (!pid) return
    // Detached Unix children lead their own process group.
    try { process.kill(process.platform === 'win32' ? pid : -pid, 'SIGTERM') } catch { /* already gone */ }
  } catch {
    /* no previous process */
  } finally {
    fs.rmSync(file, { force: true })
  }
}

function spawnDetached(executable, argsForProcess, cwd, logPath) {
  fs.mkdirSync(path.dirname(logPath), { recursive: true })
  const output = fs.openSync(logPath, 'w')
  const child = spawn(executable, argsForProcess, {
    cwd,
    detached: true,
    stdio: ['ignore', output, output],
    windowsHide: false,
  })
  child.on('error', (error) => log(`tunnel process error: ${error.message}`))
  child.unref()
  fs.closeSync(output)
  return child.pid
}

async function waitForUrl(regex, seconds) {
  for (let elapsed = 0; elapsed < seconds; elapsed += 1) {
    await new Promise((resolve) => setTimeout(resolve, 1000))
    try {
      const text = fs.readFileSync(logFile, 'utf8')
      const match = text.match(regex)
      if (match) return match[0]
    } catch {
      /* log not written yet */
    }
  }
  return null
}

async function waitForHealth(url, seconds) {
  for (let elapsed = 0; elapsed < seconds; elapsed += 1) {
    await new Promise((resolve) => setTimeout(resolve, 1000))
    try {
      const response = await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(3000) })
      if (response.ok) return true
    } catch {
      /* tunnel still starting */
    }
  }
  return false
}

async function main() {
  const port = await detectPort()
  log(`Detected port: ${port}`)

  stopPidFromFile(pidFile)
  if (!noWatchdog) stopPidFromFile(watchdogPidFile)
  fs.rmSync(logFile, { force: true })
  fs.rmSync(urlFile, { force: true })

  let url = null
  let provider = ''

  const config = readTunnelConfig()

  // Permanent mode without a domain: Tailscale Funnel. The Creator PC remains
  // the server; Funnel publishes its local port at a fixed https://*.ts.net URL.
  if (config && config.provider === 'tailscale') {
    try {
      const executable = ensureTailscale()
      url = await setTailscaleFunnel(executable, port)
      const ready = await waitForHealth(url, 45)
      if (!ready) throw new Error(`Tailscale URL ${url} did not become healthy.`)
      provider = 'Tailscale Funnel (permanent, no domain)'
    } catch (error) {
      throw new Error(`Tailscale Funnel failed: ${error.message}`)
    }
  }

  // Permanent mode: Cloudflare Named Tunnel. The hostname is fixed, so the
  // player link and QR code never expire or change.
  if (!url && config && (config.provider === 'cloudflare-named' || config.tunnelToken)) {
    const token = config.tunnelToken
    const hostname = normalizeHostname(config.hostname)
    if (!token || !hostname) throw new Error('Permanent Cloudflare tunnel requires both tunnelToken and hostname.')
    url = `https://${hostname}`
    try {
      const binary = await ensureCloudflared()
      const cloudflaredPid = spawnDetached(binary, ['tunnel', 'run', '--token', token, '--no-autoupdate'], toolsDir, logFile)
      const ready = await waitForHealth(url, 45)
      if (!ready) throw new Error(`Named tunnel did not become healthy. See ${logFile}`)
      provider = 'Cloudflare Named Tunnel (permanent)'
      fs.writeFileSync(pidFile, String(cloudflaredPid))
    } catch (error) {
      throw new Error(`Configured permanent tunnel failed: ${error.message}`)
    }
  }

  if (!url) {
    try {
      const binary = await ensureCloudflared()
      const cloudflaredPid = spawnDetached(binary, ['tunnel', '--url', `http://127.0.0.1:${port}`, '--no-autoupdate'], toolsDir, logFile)
      url = await waitForUrl(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/, 45)
      if (url) {
        provider = 'Cloudflare Tunnel'
        fs.writeFileSync(pidFile, String(cloudflaredPid))
      }
    } catch (error) {
      log(`Cloudflare Tunnel unavailable: ${error.message}`)
    }
  }

  // localtunnel fallback if cloudflared could not start.
  if (!url) {
    log('Falling back to localtunnel…')
    fs.rmSync(logFile, { force: true })
    spawnDetached('npx', ['-y', 'localtunnel', '--port', String(port)], root, logFile)
    url = await waitForUrl(/https:\/\/[^\s]+\.loca\.lt/, 60)
    if (url) provider = 'localtunnel'
  }
  if (!url) throw new Error(`Tunnel did not start. See ${logFile}`)

  fs.writeFileSync(urlFile, `${url}\n`)
  const dataDir = appDataDir()
  fs.mkdirSync(dataDir, { recursive: true })
  fs.writeFileSync(path.join(dataDir, 'share-url.txt'), `${url}\n`)

  if (!noWatchdog) {
    const watchdogLog = path.join(root, 'watchdog.log')
    const pid = spawnDetached(process.execPath, [watchdogScript, '--port', String(port)], root, watchdogLog)
    fs.writeFileSync(watchdogPidFile, String(pid))
  }

  const lan = Object.values(os.networkInterfaces())
    .flat()
    .find((item) => item && item.family === 'IPv4' && !item.internal)
  log(`Provider: ${provider}`)
  log(`Public player: ${url}/join.html`)
  if (lan) log(`LAN player: http://${lan.address}:${port}/join.html`)
  log(`URL saved to: ${urlFile}`)
}

main().catch((error) => {
  console.error(error.message)
  process.exit(1)
})
