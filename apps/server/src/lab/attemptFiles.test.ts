import Fastify from 'fastify'
import { expect, it, vi } from 'vitest'
import { AttemptFiles } from './attemptFiles.js'

it('connects the copy with write access and removes it with the attempt', async () => {
  const app = Fastify(), calls: Array<{ ro: boolean; name: string; args: Record<string, unknown> }> = []
  let refuse = false
  app.post<{ Querystring: { ro?: string }; Body: { id: number; params: { name: string; arguments: Record<string, unknown> } } }>('/mcp', async req => {
    const { name, arguments: args } = req.body.params
    calls.push({ ro: req.query.ro === '1', name, args })
    return { jsonrpc: '2.0', id: req.body.id, result: { isError: refuse, content: [{ type: 'text', text: JSON.stringify({ id: 'stand-1' }) }] } }
  })
  const url = await app.listen({ port: 0, host: '127.0.0.1' }) + '/mcp?k=1'
  const code = vi.fn(async (_user: string, _stand: object, input: { op: string }) => input.op === 'copy' ? { folder: '/copy' }
    : input.op === 'changes' ? { changes: [{ path: 'a.ts', status: 'M', added: 1, removed: 0 }], text: '+a' } : {})
  const files = new AttemptFiles({ code: code as never, makeUrl: () => url })
  const stand = { machineId: 'm1', folder: '/work', number: 6, name: 'App' }
  try {
    const copy = await files.open('ann', 'c1', stand, 'turn-1')
    expect(calls.map(call => [call.name, call.ro])).toEqual([['stand_create', false], ['stand_roles', false]])
    expect(calls[0]!.args).toMatchObject({ folder: '/copy', machineId: 'm1' })
    expect(calls[1]!.args).toEqual({ stand: 'stand-1', develop: true })
    expect(await copy.close()).toEqual({ changes: [{ path: 'a.ts', status: 'M', added: 1, removed: 0 }], diff: '+a', cut: false })
    expect(code.mock.calls.map(call => call[2].op)).toEqual(['copy', 'changes', 'drop'])
    expect(code.mock.calls[1]![1]).toEqual({ machineId: 'm1', folder: '/copy' })
    // A copy that no conversation can use must not stay on the machine.
    refuse = true
    await expect(files.open('ann', 'c1', stand, 'turn-1')).rejects.toThrow()
    expect(code.mock.calls.at(-1)![2].op).toBe('drop')
  } finally { await app.close() }
})
