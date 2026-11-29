import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

// Cross-platform companion to share-internet.mjs: checks the public URL and
// starts a fresh tunnel if it stops responding. Two consecutive failures are
// required so a brief Creator App restart does not change the public URL.
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const urlFile = path.join(root, 'share-url.txt')
const logFile = path.join(root, 'watchdog.log')
const shareScript = path.join(root, 'scripts', 'share-internet.mjs')

const portIndex = process.argv.indexOf('--port')
const port = portIndex >= 0 ? Number(process.argv[portIndex + 1]) : 3001

function log(message) {
  try { fs.appendFileSync(logFile, `${new Date().toISOString()}  ${message}\n`) } catch { /* logging must not break the loop */ }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
let failures = 0
log(`Watchdog started (port ${port}).`)

while (true) {
  await sleep(30_000)

  let healthy = false
  try {
    const url = fs.readFileSync(urlFile, 'utf8').trim()
    if (/^https?:\/\//i.test(url)) {
      const response = await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(15_000) })
      healthy = response.ok
    }
  } catch {
    healthy = false
  }
  if (healthy) { failures = 0; continue }

  failures += 1
  if (failures < 2) {
    log(`Health check failed (${failures}/2); waiting to confirm.`)
    continue
  }

  log(`Tunnel is unreachable; restarting (port ${port}).`)
  try {
    const result = spawnSync(process.execPath, [shareScript, '--port', String(port), '--no-watchdog'], {
      cwd: root,
      stdio: 'ignore',
      timeout: 180_000,
    })
    log(`Restart finished (exit ${result.status}).`)
  } catch (error) {
    log(`Restart failed: ${error.message}`)
  }
  failures = 0
}
