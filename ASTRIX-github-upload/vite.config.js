import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

// Player deep links (/join/CODE, /play/TOKEN) must load the player app's
// join.html, while every other route loads the creator app's index.html.
// The browser URL is untouched, so React Router still receives the real path.
function playerAppFallback() {
  const rewrite = (req, _res, next) => {
    const url = req.url || ''
    const questionIndex = url.indexOf('?')
    const pathname = questionIndex === -1 ? url : url.slice(0, questionIndex)
    const search = questionIndex === -1 ? '' : url.slice(questionIndex)
    if (pathname === '/join.html' || pathname === '/index.html') return next()
    if (/^\/(join|play)(\/|$)/.test(pathname)) {
      req.url = `/join.html${search}`
    }
    next()
  }
  return {
    name: 'player-app-fallback',
    configureServer(server) { server.middlewares.use(rewrite) },
    configurePreviewServer(server) { server.middlewares.use(rewrite) },
  }
}

export default defineConfig({
  root: path.join(__dirname, 'client'),
  plugins: [react(), playerAppFallback()],
  server: {
    host: '0.0.0.0',
    allowedHosts: true,
    port: 5173,
    proxy: {
      '/api': { target: 'http://localhost:3001', changeOrigin: true },
      '/socket.io': { target: 'http://localhost:3001', ws: true, changeOrigin: true },
    },
  },
  build: {
    outDir: path.join(__dirname, 'server', 'public'),
    emptyOutDir: true,
    rollupOptions: {
      input: {
        creator: path.join(__dirname, 'client', 'index.html'),
        player: path.join(__dirname, 'client', 'join.html'),
      },
    },
  },
})
