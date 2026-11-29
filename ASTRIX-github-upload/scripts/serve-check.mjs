import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const db = path.join(process.cwd(), 'data', 'serve-check.db')
for (const suffix of ['', '-wal', '-shm']) fs.rmSync(`${db}${suffix}`, { force: true })
const child = spawn(process.execPath, ['server/index.js'], {
  env: { ...process.env, PORT: '3102', AST_RIX_DB_PATH: db },
  stdio: 'ignore',
})
await new Promise((resolve) => setTimeout(resolve, 1200))
try {
  const htmlResponse = await fetch('http://localhost:3102/')
  const html = await htmlResponse.text()
  const deepLink = await fetch('http://localhost:3102/join/ABC123')
  const dashboard = await (await fetch('http://localhost:3102/api/dashboard')).json()
  console.log(`INDEX_STATUS=${htmlResponse.status} HAS_ROOT=${html.includes('id="root"')}`)
  console.log(`DEEP_LINK_STATUS=${deepLink.status}`)
  console.log(`DASHBOARD=${JSON.stringify(dashboard.counts)}`)
} finally {
  child.kill('SIGTERM')
}
