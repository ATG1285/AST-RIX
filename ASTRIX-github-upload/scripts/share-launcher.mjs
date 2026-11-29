import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// One npm command for every platform. Windows keeps its verified PowerShell
// implementation; macOS and Linux use the cross-platform Node implementation.
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const extraArgs = process.argv.slice(2)

// Accept the same GNU-style flags on every platform and translate them for
// PowerShell on Windows.
const windowsArgs = []
for (let index = 0; index < extraArgs.length; index += 1) {
  const value = extraArgs[index]
  if (value === '--port' && extraArgs[index + 1] !== undefined) {
    windowsArgs.push('-Port', extraArgs[index + 1])
    index += 1
  } else if (value === '--no-watchdog') {
    windowsArgs.push('-NoWatchdog')
  } else {
    windowsArgs.push(value)
  }
}

let command
if (process.platform === 'win32') {
  command = {
    executable: 'powershell',
    args: ['-ExecutionPolicy', 'Bypass', '-File', path.join(root, 'scripts', 'share-internet.ps1'), ...windowsArgs],
    shell: true,
  }
} else {
  command = {
    executable: process.execPath,
    args: [path.join(root, 'scripts', 'share-internet.mjs'), ...extraArgs],
    shell: false,
  }
}

const result = spawnSync(command.executable, command.args, {
  cwd: root,
  stdio: 'inherit',
  shell: command.shell,
})
if (result.error) {
  console.error(result.error.message)
  process.exit(1)
}
process.exit(result.status ?? 1)
