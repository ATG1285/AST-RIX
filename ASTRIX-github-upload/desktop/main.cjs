const { app, BrowserWindow, ipcMain, shell, dialog } = require('electron')
const { spawn } = require('node:child_process')
const http = require('node:http')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const net = require('node:net')

let PORT = Number(process.env.AST_RIX_PORT) || 3001
const HOST = '127.0.0.1'

let serverProcess = null
let mainWindow = null
let debugFile = ''

function debug(message) {
  if (!debugFile) return
  try {
    fs.appendFileSync(debugFile, `${new Date().toISOString()} ${message}\n`)
  } catch {
    /* logging must never break startup */
  }
}

function lanAddress() {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const item of list || []) {
      if ((item.family === 'IPv4' || item.family === 4) && !item.internal) return item.address
    }
  }
  return HOST
}

function findFreePort(start) {
  return new Promise((resolve, reject) => {
    let port = start
    const attempt = () => {
      const probe = net.createServer()
      probe.once('error', () => {
        port += 1
        if (port > start + 20) return reject(new Error('No free quiz server port found.'))
        attempt()
      })
      probe.once('listening', () => probe.close(() => resolve(port)))
      probe.listen(port, '0.0.0.0')
    }
    attempt()
  })
}

function loadConfig() {
  const file = path.join(app.getPath('userData'), 'desktop-config.json')
  fs.mkdirSync(app.getPath('userData'), { recursive: true })
  if (!fs.existsSync(file)) {
    // Empty means "detect automatically on every launch". A user can put an
    // explicit value here (for example a tunnel URL) to override detection.
    fs.writeFileSync(file, JSON.stringify({ publicOrigin: '' }, null, 2))
  }
  let config = {}
  try {
    config = JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    config = {}
  }
  return { ...config, publicOrigin: config.publicOrigin || `http://${lanAddress()}:${PORT}` }
}

function waitForServer(attempts = 60) {
  return new Promise((resolve, reject) => {
    const check = (left) => {
      const request = http.get(`http://${HOST}:${PORT}/api/health`, (res) => {
        res.resume()
        if (res.statusCode === 200) return resolve()
        retry(left)
      })
      request.on('error', () => retry(left))
      request.setTimeout(1000, () => request.destroy())
    }
    const retry = (left) => {
      if (left <= 0) return reject(new Error('The quiz server did not start in time.'))
      setTimeout(() => check(left - 1), 250)
    }
    check(attempts)
  })
}

function startServer(config) {
  const env = {
    ...process.env,
    ELECTRON_RUN_AS_NODE: '1',
    NODE_ENV: 'production',
    PORT: String(PORT),
    AST_RIX_DB_PATH: path.join(app.getPath('userData'), 'ast-rix.db'),
    PUBLIC_ORIGIN: config.publicOrigin || '',
  }
  const script = path.join(__dirname, '..', 'server', 'index.js')
  debug(`starting server from ${script} (${fs.existsSync(script) ? 'found' : 'MISSING'})`)
  serverProcess = spawn(process.execPath, [script], { env, stdio: ['ignore', 'pipe', 'pipe'] })
  serverProcess.on('error', (error) => debug(`server spawn failed: ${error.message}`))
  serverProcess.on('exit', (code, signal) => debug(`server exited code=${code} signal=${signal}`))
  serverProcess.stdout.on('data', (data) => debug(`server stdout: ${String(data).trim()}`))
  serverProcess.stderr.on('data', (data) => debug(`server stderr: ${String(data).trim()}`))
}

function createWindow(config) {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 700,
    title: 'AST RIX Creator',
    backgroundColor: '#0d1130',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  })

  mainWindow.webContents.on('console-message', (_event, level, message, line, source) => {
    debug(`renderer console [${level}] ${message} (${source}:${line})`)
  })
  mainWindow.webContents.on('did-fail-load', (_event, code, description, url) => {
    debug(`renderer failed to load ${url}: ${code} ${description}`)
  })
  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    debug(`renderer process gone: ${JSON.stringify(details)}`)
  })
  mainWindow.webContents.on('dom-ready', () => debug('renderer DOM ready'))

  mainWindow.loadURL(`http://${HOST}:${PORT}/`)
  mainWindow.on('closed', () => { mainWindow = null })
}

ipcMain.on('open-external', (_event, url) => {
  if (typeof url === 'string' && /^https?:\/\//i.test(url)) shell.openExternal(url)
})

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.whenReady().then(async () => {
    if (process.platform === 'win32') app.setAppUserModelId('com.ast-rix.creator')
    debugFile = path.join(app.getPath('userData'), 'desktop-debug.log')
    debug(`launching, requested port ${PORT}`)
    PORT = await findFreePort(PORT)
    debug(`using port ${PORT}`)
    const config = loadConfig()
    process.env.AST_RIX_SHARE_ORIGIN = config.publicOrigin || ''

    try {
      startServer(config)
      debug('waiting for server health')
      await waitForServer()
      debug('server healthy, creating window')
      createWindow(config)
    } catch (error) {
      debug(`startup failed: ${error.message}`)
      if (serverProcess && !serverProcess.killed) serverProcess.kill()
      dialog.showErrorBox('AST RIX could not start', error.message)
      app.quit()
    }
  })

  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.focus()
    }
  })

  app.on('window-all-closed', () => {
    if (serverProcess && !serverProcess.killed) serverProcess.kill()
    app.quit()
  })

  app.on('before-quit', () => {
    if (serverProcess && !serverProcess.killed) serverProcess.kill()
  })
}
