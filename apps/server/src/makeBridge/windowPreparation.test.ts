import { describe, expect, it, vi } from 'vitest'
import type { MachinesService } from '../machines/service.js'
import type { AgentWindowStatus } from '../agents/browserWindowProtocol.js'
import { selectWindowMachine, WindowPreparation } from './windowPreparation.js'

const release = { version: '1.0.0', url: 'https://example.test/runner.tgz' }
const desktops = [
  { id: 'a', online: true, platform: 'darwin' },
  { id: 'b', online: true, platform: 'win32' },
  { id: 'phone', online: true, platform: 'android' },
  { id: 'offline', online: false, platform: 'linux' },
]
describe('window machine selection', () => {
  it('prefers the owned stand, then default, then a single online desktop', () => {
    expect(selectWindowMachine(desktops, 'a', 'b')).toBe('a')
    expect(selectWindowMachine(desktops, null, 'b')).toBe('b')
    expect(selectWindowMachine(desktops)).toBeNull()
    expect(selectWindowMachine(desktops.slice(1))).toBe('b')
    expect(selectWindowMachine(desktops.slice(2))).toBeNull()
  })
  it('does not redirect a foreign or offline explicit target to another desktop', () => {
    expect(selectWindowMachine(desktops, 'foreign', 'b')).toBeNull()
    expect(selectWindowMachine(desktops, 'offline', 'b')).toBeNull()
    expect(selectWindowMachine(desktops, null, 'foreign')).toBeNull()
  })
})
function setup(overrides: Partial<MachinesService> = {}) {
  let listener: (id: string, status: AgentWindowStatus) => void = () => {}
  let resolve!: (status: AgentWindowStatus) => void
  let reject!: (error: Error) => void
  const ensure = vi.fn(() => new Promise<AgentWindowStatus>((yes, no) => { resolve = yes; reject = no }))
  const unsubscribe = vi.fn()
  const publish = vi.fn()
  const machines = {
    isOnline: () => true, platformOf: () => 'darwin', versionOf: () => '0.26.0',
    policyOf: () => undefined, nameOf: () => 'My Mac', ensureBrowserWindow: ensure,
    onBrowserWindowStatus: (cb: typeof listener) => { listener = cb; return unsubscribe },
    ...overrides,
  } as unknown as MachinesService
  const preparation = new WindowPreparation({
    machines, owned: async () => ['a'], defaultId: async () => null, release, publish,
  })
  return { preparation, ensure, publish, unsubscribe,
    emit: (status: AgentWindowStatus) => listener('a', status),
    finish: (status: AgentWindowStatus) => resolve(status), fail: () => reject(new Error('offline')) }
}
describe('WindowPreparation', () => {
  it('deduplicates concurrent starts and exposes progress only to the owner', async () => {
    const s = setup()
    const [first, second] = await Promise.all([s.preparation.prepare('ann'), s.preparation.prepare('ann')])
    expect(first?.status).toMatchObject({ status: 'preparing', machineId: 'a', machineName: 'My Mac', percent: 0 })
    expect(second?.completion).toBe(first?.completion)
    expect(s.ensure).toHaveBeenCalledOnce()
    expect(s.ensure).toHaveBeenCalledWith('a', release)
    s.emit({ state: 'installing', phase: 'browser', percent: 65 })
    expect(s.preparation.status('ann', 'a')).toMatchObject({ phase: 'browser', percent: 65 })
    expect(s.preparation.status('bob', 'a')).toBeNull()
    expect(await s.preparation.prepare('bob')).toBeNull()
    s.emit({ state: 'starting' })
    s.finish({ state: 'ready' })
    expect(await first!.completion).toBe(true)
    expect(s.preparation.status('ann', 'a')).toMatchObject({ status: 'ready', percent: 100 })
    s.emit({ state: 'installing', phase: 'download', percent: 0 })
    expect(s.preparation.status('ann', 'a')?.status).toBe('ready')
    expect(s.publish.mock.calls.every(([user]) => user === 'ann')).toBe(true)
    s.preparation.close()
    expect(s.unsubscribe).toHaveBeenCalledOnce()
  })
  it.each(['error', 'disconnect'] as const)('leaves the legacy path available after %s', async mode => {
    const s = setup()
    const pending = await s.preparation.prepare('ann')
    if (mode === 'error') s.finish({ state: 'error', message: 'unsupported' })
    else s.fail()
    expect(await pending!.completion).toBe(false)
    expect(s.preparation.status('ann', 'a')).toMatchObject({ status: 'error' })
    expect(await s.preparation.prepare('ann')).toBeNull()
    s.preparation.close()
  })
  it.each([
    { versionOf: () => '0.25.0' },
    { platformOf: () => 'android' },
    { policyOf: () => ({ browserWindows: 'off' }) },
    { ensureBrowserWindow: undefined },
  ])('falls back without sending ensure for unsupported agents: %j', async overrides => {
    const s = setup(overrides as Partial<MachinesService>)
    expect(await s.preparation.prepare('ann', 'a')).toBeNull()
    expect(s.ensure).not.toHaveBeenCalled()
    s.preparation.close()
  })
})
