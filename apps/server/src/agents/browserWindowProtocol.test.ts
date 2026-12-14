import { describe, expect, it, vi } from 'vitest'
import { AgentRegistry } from './registry.js'
import { parseWindowStatus } from './browserWindowProtocol.js'

describe('browser window agent transport', () => {
  it('validates progress and clamps percentages', () => {
    expect(parseWindowStatus({ state: 'installing', phase: 'browser', percent: 120 })).toEqual({ state: 'installing', phase: 'browser', percent: 100 })
    expect(parseWindowStatus({ state: 'installing', phase: 'unknown', percent: 5 })).toBeNull()
    expect(parseWindowStatus({ state: 'installing', phase: 'browser', percent: NaN })).toBeNull()
  })
  it('correlates status with both request and machine, completing only on ready', async () => {
    const registry = new AgentRegistry({ newId: () => 'req' })
    const send = vi.fn()
    registry.register('a', 'A', { send, close() {} }, undefined, '0.26.0')
    const publish = vi.fn()
    registry.onBrowserWindowStatus(publish)
    const result = registry.ensureBrowserWindow('a', { version: '1.0.0', url: 'https://example.test/runner.tgz' })
    expect(send.mock.calls.map(([wire]) => JSON.parse(wire))).toContainEqual({
      t: 'browserWindow.ensure', requestId: 'req', version: '1.0.0', url: 'https://example.test/runner.tgz',
    })
    await registry.handleMessage('other', { t: 'browserWindow.status', requestId: 'req', state: 'ready' })
    await registry.handleMessage('a', { t: 'browserWindow.status', requestId: 'unknown', state: 'ready' })
    expect(publish).not.toHaveBeenCalled()
    await registry.handleMessage('a', { t: 'browserWindow.status', requestId: 'req', state: 'installing', phase: 'browser', percent: 40 })
    expect(publish).toHaveBeenLastCalledWith('a', { state: 'installing', phase: 'browser', percent: 40 })
    await registry.handleMessage('a', { t: 'browserWindow.status', requestId: 'req', state: 'ready' })
    await expect(result).resolves.toEqual({ state: 'ready' })
    registry.unregister('a')
  })
  it('settles pending preparation on disconnect', async () => {
    const registry = new AgentRegistry()
    registry.register('a', 'A', { send() {}, close() {} }, undefined, '0.26.0')
    const result = registry.ensureBrowserWindow('a', { version: '1.0.0', url: 'https://example.test/runner.tgz' })
    registry.unregister('a')
    await expect(result).resolves.toEqual({ state: 'error', message: 'machine_disconnected' })
  })
})
