import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { checkAgentInstallation } from './checkAgentInstallation.js'

it('reports a missing Windows installer before Core loads the Agent routes', () => {
  const root = mkdtempSync(join(tmpdir(), 'agent-installation-'))
  try {
    const dir = join(root, 'installers')
    mkdirSync(dir)
    const installer = join(dir, 'windowsInstall.ts')
    writeFileSync(installer, 'throw new Error("must never be imported")')
    expect(() => checkAgentInstallation(root)).not.toThrow()

    rmSync(installer)
    const check = () => checkAgentInstallation(root)
    expect(check).toThrow('@sislexa/agent')
    expect(check).toThrow(installer)
    expect(check).toThrow('карантина')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
