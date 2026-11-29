import path from 'node:path'
import fs from 'node:fs'
import http from 'node:http'
import { fileURLToPath } from 'node:url'
import express from 'express'
import { Server } from 'socket.io'
import { api } from './routes/api.js'
import { registerRealtime } from './engine.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const publicDir = path.join(__dirname, 'public')
const PORT = Number(process.env.PORT) || 3001

const app = express()
app.disable('x-powered-by')
app.use(express.json({ limit: '2mb' }))

app.use('/api', api)

app.get('/api', (_req, res) => res.json({ ok: true, service: 'AST RIX API' }))

if (fs.existsSync(publicDir)) {
  app.use(express.static(publicDir, { index: false }))
  app.use((req, res, next) => {
    if (req.method !== 'GET' || req.path.startsWith('/api') || req.path.startsWith('/socket.io')) return next()
    if (req.path.startsWith('/join') || req.path.startsWith('/play')) {
      return res.sendFile(path.join(publicDir, 'join.html'))
    }
    res.sendFile(path.join(publicDir, 'index.html'))
  })
} else {
  app.get('/', (_req, res) => {
    res.type('html').send(
      '<h1>AST RIX API is running</h1><p>Frontend assets are missing. Run <code>npm run build</code> or <code>npm run dev</code>.</p>',
    )
  })
}

app.use((error, _req, res, _next) => {
  console.error('[http]', error)
  res.status(error.status || 500).json({ error: error.message || 'Internal server error.' })
})

const server = http.createServer(app)
const io = new Server(server, {
  cors: {
    origin: true,
    methods: ['GET', 'POST'],
    credentials: true,
  },
  transports: ['websocket', 'polling'],
})

registerRealtime(io)

server.listen(PORT, '0.0.0.0', () => {
  console.log(`AST RIX server listening on http://localhost:${PORT}`)
})

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    server.close(() => process.exit(0))
  })
}
