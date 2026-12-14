import { describe, expect, it, vi } from 'vitest'
import { AGENT_VERSION } from '@sislexa/agent-contracts'
import { AgentRegistry } from './registry.js'

const secret = 'opaque-test-secret'
const input = { cwd: '/projects/demo', args: ['push', 'origin', 'main'], timeoutMs: 1000,
  credential: { host: 'github.com' as const, username: 'x-access-token' as const, password: secret } }
describe('git.run relay', () => {
  it('correlates agent and request, redacts output and emits no command log', async () => {
    const registry = new AgentRegistry(), send = vi.fn(), audit = vi.fn()
    registry.onCommand(audit)
    registry.register('m1', 'M1', { send, close: vi.fn() }, undefined, AGENT_VERSION)
    const result = registry.gitRun('m1', input)
    const request = JSON.parse(send.mock.calls[0][0])
    expect(request).toMatchObject({ t: 'git.run', ...input })
    await registry.handleMessage('other', { t: 'git.run.result', requestId: request.requestId, result: { exitCode: 0, stdout: 'wrong', stderr: '' } })
    await registry.handleMessage('m1', { t: 'git.run.result', requestId: request.requestId, result: { exitCode: 1, stdout: secret, stderr: 'https://x-access-token:' + secret + '@github.com' } })
    expect(await result).toEqual({ exitCode: 1, stdout: '[REDACTED]', stderr: 'https://[REDACTED]@github.com' })
    expect(audit).not.toHaveBeenCalled()
    registry.unregister('m1')
  })
  it('sanitizes errors, rejects credential arguments and disconnects pending operations', async () => {
    const registry = new AgentRegistry(), send = vi.fn()
    registry.register('m1', 'M1', { send, close: vi.fn() }, undefined, AGENT_VERSION)
    await expect(registry.gitRun('m1', { ...input, args: [secret] })).rejects.toThrow('invalid_git_request')
    const result = registry.gitRun('m1', input)
    const request = JSON.parse(send.mock.calls[0][0])
    await registry.handleMessage('m1', { t: 'git.run.error', requestId: request.requestId, code: 'agent_git_missing', message: secret })
    await expect(result).rejects.toThrow(/^agent_git_missing$/)
    const pending = registry.gitRun('m1', input)
    registry.unregister('m1')
    await expect(pending).rejects.toThrow('agent_offline')
    await expect(registry.gitRun('m1', input)).rejects.toThrow('agent_offline')
  })
  it('accepts the agent owner git.result reply and maps its errors', async () => {
    const registry = new AgentRegistry(), send = vi.fn()
    registry.register('m1', 'M1', { send, close: vi.fn() }, undefined, AGENT_VERSION)
    const ok = registry.gitRun('m1', input)
    const first = JSON.parse(send.mock.calls[0][0])
    await registry.handleMessage('m1', { t: 'git.result', requestId: first.requestId, exitCode: 0, stdout: 'pushed ' + secret, stderr: '' })
    expect(await ok).toEqual({ exitCode: 0, stdout: 'pushed [REDACTED]', stderr: '' })
    const forbidden = registry.gitRun('m1', input)
    const second = JSON.parse(send.mock.calls[1][0])
    await registry.handleMessage('m1', { t: 'git.result', requestId: second.requestId, exitCode: null, stdout: '', stderr: '', error: 'cwd_forbidden' })
    await expect(forbidden).rejects.toThrow(/^cwd_forbidden$/)
    registry.unregister('m1')
  })
  it('times out without retaining a pending credential', async () => {
    vi.useFakeTimers()
    try {
      const registry = new AgentRegistry()
      registry.register('m1', 'M1', { send: vi.fn(), close: vi.fn() }, undefined, AGENT_VERSION)
      const pending = expect(registry.gitRun('m1', input)).rejects.toThrow('agent_offline')
      await vi.advanceTimersByTimeAsync(6000)
      await pending
      registry.unregister('m1')
    } finally { vi.useRealTimers() }
  })
})

