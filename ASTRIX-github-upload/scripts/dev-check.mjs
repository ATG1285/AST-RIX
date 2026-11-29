import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const db = path.join(process.cwd(), 'data', 'dev-check.db')
for (const suffix of ['', '-wal', '-shm']) fs.rmSync(`${db}${suffix}`, { force: true })
const api = spawn(process.execPath, ['server/index.js'], {
  env: { ...process.env, PORT: '3001', AST_RIX_DB_PATH: db },
  stdio: 'ignore',
})
const web = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--port', '5173'], {
  stdio: 'ignore',
})
await new Promise((resolve) => setTimeout(resolve, 3500))
try {
  const page = await fetch('http://localhost:5173/')
  const html = await page.text()
  const health = await (await fetch('http://localhost:5173/api/health')).json()
  console.log(`VITE_STATUS=${page.status} HAS_APP=${html.includes('/src/main.jsx')}`)
  console.log(`PROXY_HEALTH=${health.ok} SERVICE=${health.service}`)
} finally {
  web.kill('SIGTERM')
  api.kill('SIGTERM')
}
