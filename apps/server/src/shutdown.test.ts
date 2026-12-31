import Fastify from 'fastify'
import { expect, it, vi } from 'vitest'
import { stopServer } from './shutdown.js'

it('saves unfinished answers before a close that never ends', async () => {
  const order: string[] = [], log = vi.fn()
  await stopServer({ hasDecorator: () => true, getDecorator: <T>() => (async () => { order.push('save') }) as T,
    close: () => { order.push('close'); return new Promise(() => {}) } }, 20, log)
  expect(order).toEqual(['save', 'close'])
  expect(log).toHaveBeenCalledWith('[server] still closing after 20 ms, exiting')
})

it('closes the server even when the save fails, and works without the decorator', async () => {
  const app = Fastify(), closed = vi.fn(), log = vi.fn()
  app.decorate('saveInterruptedTurns', async () => { throw new Error('database is gone') })
  app.addHook('onClose', async () => closed())
  await stopServer(app, 1_000, log)
  expect(closed).toHaveBeenCalledOnce()
  expect(log).toHaveBeenCalledWith('[server] unfinished answers were not saved: database is gone')
  await expect(stopServer(Fastify(), 1_000, log)).resolves.toBeUndefined()
})
