import Fastify from 'fastify'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { VoiceChatDb } from '../db/database.js'
import { registerModePairRoutes } from './modePairs.js'

const session = vi.hoisted(() => ({ user: 'ann' }))
vi.mock('@sislexa/identity/server/users/auth', async original => ({
  ...await original<typeof import('@sislexa/identity/server/users/auth')>(), uid: () => session.user
}))

let db: VoiceChatDb
beforeEach(() => { db = new VoiceChatDb(':memory:') })
afterEach(() => db.close())

const variant = (mode: string, stand: string, costUsd: number) => ({ mode, stand, model: 'm', costUsd, durationMs: 10, files: 1, newErrors: 0,
  stages: [{ purpose: 'search', source: 'log', durationMs: 5, calls: 3 }] })

it('keeps a pair with the automatic verdict and the choice of its owner only', async () => {
  const app = Fastify()
  registerModePairRoutes(app, db)
  const pair = { task: 'Сделай меню', variants: [variant('normal', 'a', 1), variant('roles', 'b', 0.5)], judge: { winner: 'none', reason: 'равны' } }
  const saved = await app.inject({ method: 'POST', url: '/api/lab/pairs', payload: pair })
  expect(saved.statusCode).toBe(201)
  expect(saved.json()).toMatchObject({ auto: { winner: 'roles', by: 'rule' }, person: null })
  const id = saved.json().id as string
  for (const variants of [[variant('normal', 'a', 1), variant('normal', 'b', 1)], [variant('normal', 'a', 1), variant('roles', 'a', 1)]])
    expect((await app.inject({ method: 'POST', url: '/api/lab/pairs', payload: { ...pair, variants } })).statusCode).toBe(400)
  expect((await app.inject({ method: 'POST', url: '/api/lab/pairs', payload: { ...pair, conversationId: 'чужая' } })).statusCode).toBe(404)
  const choice = { method: 'POST' as const, url: `/api/lab/pairs/${id}/choice`, payload: { winner: 'normal' } }
  session.user = 'bob'
  expect((await app.inject(choice)).statusCode).toBe(404)
  expect((await app.inject('/api/lab/pairs')).json().pairs).toEqual([])
  session.user = 'ann'
  expect((await app.inject(choice)).statusCode).toBe(200)
  const list = (await app.inject('/api/lab/pairs')).json()
  expect(list.pairs[0]).toMatchObject({ id, task: 'Сделай меню', auto: { winner: 'roles' }, person: { winner: 'normal', by: 'person' } })
  expect(list.summary).toMatchObject({ pairs: 1, modes: { normal: { wins: 1 }, roles: { wins: 0 } }, agreement: { agreed: 0, compared: 1 } })
})
