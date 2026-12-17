import { REST } from '@voicechat/shared'
import { expect, it, vi } from 'vitest'
import { setupRestHarness } from './restHarness.js'

const loadInstallers = vi.hoisted(() => vi.fn(() => {
  throw new Error('Cannot find /private/node_modules/@sislexa/agent/installers/windowsInstall.ts')
}))
vi.mock('@sislexa/agent/installers', loadInstallers)

const harness = setupRestHarness()

it('keeps Core healthy and confines installer import errors to public downloads', async () => {
  const { app } = harness
  expect((await app.inject(REST.health)).statusCode).toBe(200)
  expect(loadInstallers).not.toHaveBeenCalled()

  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    for (const url of [
      REST.agentInstallWindowsCmd, REST.agentInstallWindows, REST.agentInstallAndroid,
      REST.agentInstallLinux, REST.agentInstallMacos
    ]) {
      const response = await app.inject(url)
      expect(response.statusCode).toBe(503)
      expect(response.json()).toEqual({ error: 'Agent installer unavailable' })
      expect(log).toHaveBeenCalledWith(expect.any(String), url, expect.any(Error))
    }
    expect(loadInstallers).toHaveBeenCalled()
    expect((await app.inject(REST.health)).statusCode).toBe(200)
  } finally {
    log.mockRestore()
  }
})
