import { expect, it, vi } from 'vitest'
import Fastify from 'fastify'
import { desktopPreviewOnly, markDesktopPreview, registerDesktopPreviewPolicy, DESKTOP_HEADER } from './desktopPreview.js'

it('rejects the real window RPC before starting or preparing a headed browser', async () => {
  const { mkdtemp, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { VoiceChatDb } = await import('../db/database.js')
  const { buildServer } = await import('../server.js')
  const { loadConfig } = await import('../config.js')
  const directory = await mkdtemp(join(tmpdir(), 'desktop-policy-'))
  const db = new VoiceChatDb(':memory:')
  await db.ready
  await db.identity.createUser('desktop-owner', 'password', 'admin')
  const conversation = await db.chat.createConversation('desktop-owner', 'Native', 'make')
  await markDesktopPreview(db, 'desktop-owner', conversation.id)
  const start = vi.fn()
  const app = await buildServer({
    db, sessionSecret: 'desktop-test-secret', browserRunner: { start } as never,
    config: loadConfig({ VC_DATA_DIR: directory, VC_MODELS_DIR: join(directory, 'models'),
      VC_PIPER_VOICES_DIR: join(directory, 'voices'), VC_INTERNAL_TOKEN: 'desktop-internal',
      VC_MAKE_MODE: 'off', VC_READER_MODE: 'off', VC_PLAYWRIGHT_READER_MODE: 'off' }),
  })
  try {
    const reply = await app.inject({ method: 'POST', url: '/internal/make/core',
      headers: { authorization: 'Bearer desktop-internal' }, payload: {
        method: 'openStandWindow', args: ['desktop-owner', conversation.id, 'stand', 'http://localhost:5173/', null],
      } })
    expect(reply.statusCode).toBe(409)
    expect(reply.body).toContain('desktop_preview_only:')
    expect(start).not.toHaveBeenCalled()
  } finally { await app.close(); await db.close(); await rm(directory, { recursive: true, force: true }) }
}, 30000)

it('persists only an owned Make conversation and never grants another user a desktop policy', async () => {
  const settings = new Map<string, string>()
  const db = {
    settings: { getAppConfig: async (key: string) => settings.get(key), setAppConfig: async (key: string, value: string) => { settings.set(key, value) } },
    chat: { getConversation: async (user: string, id: string) => user === 'alice' && id === 'make'
      ? { assistantKind: 'make' } : id === 'reader' ? { assistantKind: 'web-recorder' } : null },
  } as any
  await markDesktopPreview(db, 'bob', 'make')
  await markDesktopPreview(db, 'alice', 'reader')
  expect(settings.size).toBe(0)
  const app = Fastify()
  app.addHook('preHandler', async request => { (request as any).user = { name: 'alice' } })
  registerDesktopPreviewPolicy(app, db)
  app.get('/api/make/:id/stands', async () => ({}))
  try {
    await app.inject('/api/make/make/stands')
    expect(await desktopPreviewOnly(db, 'alice', 'make')).toBe(false)
    await app.inject({ url: '/api/make/make/stands', headers: { [DESKTOP_HEADER]: '1' } })
    expect(await desktopPreviewOnly(db, 'alice', 'make')).toBe(true)
    await app.inject('/api/make/make/stands')
    expect(await desktopPreviewOnly(db, 'alice', 'make')).toBe(true)
    expect(await desktopPreviewOnly(db, 'bob', 'make')).toBe(false)
  } finally { await app.close() }
})
