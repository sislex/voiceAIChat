import { execSync } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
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
