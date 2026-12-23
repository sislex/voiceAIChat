import { execSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { standCommand } from './standAgent.js'

it('the stand command fits the Windows command line and runs without shell quoting', () => {
  const command = standCommand({ op: 'list' })
  // cmd.exe cuts a command line at 8191 characters; the Windows agent goes through it.
  expect(command.length).toBeLessThan(7000)
  expect(command.split('\n')).toHaveLength(1)
  expect(command.match(/'/g)).toHaveLength(2)
  expect(command).not.toContain('"')
  const home = mkdtempSync(join(tmpdir(), 'stand-agent-'))
  const output = execSync(command, { env: { ...process.env, HOME: home }, encoding: 'utf8' })
  expect(JSON.parse(output)).toEqual({ stands: [] })
})

it('lists the minimal dev stand recorded by its launcher, wherever its workspace is', () => {
  const home = mkdtempSync(join(tmpdir(), 'stand-agent-'))
  const workspace = mkdtempSync(join(tmpdir(), 'stand-workspace-'))
  mkdirSync(join(home, '.sislexa', 'run'), { recursive: true })
  writeFileSync(join(home, '.sislexa', 'run', 'minimal-stand.json'), JSON.stringify({ workspace, corePort: 1, uiPort: 2 }))
  const run = (request: Record<string, unknown>) => JSON.parse(execSync(standCommand(request), { env: { ...process.env, HOME: home }, encoding: 'utf8' }))
  expect(run({ op: 'list', git: false })).toEqual({ stands: [{ name: 'minimal', folder: workspace, corePort: 1, uiPort: 2,
    coreAlive: false, coreVersion: null, coreCommit: null, uiAlive: false, repositories: [] }] })
  // The launcher is not a run.sh: control is refused, not guessed.
  expect(run({ op: 'control', stand: 'minimal', action: 'status' })).toEqual({ error: 'stand_launcher_missing' })
  writeFileSync(join(home, '.sislexa', 'run', 'minimal-stand.json'), JSON.stringify({ workspace: 'relative', corePort: 1, uiPort: 2 }))
  expect(run({ op: 'list' })).toEqual({ stands: [] })
})
