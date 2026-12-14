import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'

// Avoid cmd.exe parsing and preserve arguments when npm lives under Program Files.
export function launchArgs(cmd, args, {
  platform = process.platform, execPath = process.execPath, npmExecPath = process.env.npm_execpath
} = {}) {
  if (platform !== 'win32') return [cmd, args]
  if (cmd === 'node') return [execPath, args]
  if (cmd !== 'npm' && cmd !== 'npx') return [cmd, args]
  const npmBin = npmExecPath ? dirname(npmExecPath) : join(dirname(execPath), 'node_modules/npm/bin')
  const cli = join(npmBin, cmd + '-cli.js')
  if (!existsSync(cli)) throw Error('npm CLI not found: ' + cli)
  return [execPath, [cli, ...args]]
}
