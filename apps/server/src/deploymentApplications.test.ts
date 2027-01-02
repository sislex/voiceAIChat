import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import Fastify from 'fastify'
import { describe, expect, it } from 'vitest'
import { parseApplications, type SessionUser } from '@voicechat/shared'
import { loadConfig } from './config.js'
import { effectiveCapabilities, effectiveUser, enabledMcp, registerDeploymentApplications, readApplicationReleases, readApplicationRepositories } from './deploymentApplications.js'
import { registerApplicationTickets } from './routes/applicationTickets.js'
import { disabledMake, disabledPlaywrightReader } from './disabledApplications.js'

describe('deployment application matrix', () => {
  it('only admits the exact demo GET when Projects is disabled', async () => {
    for (const demoProjectList of [false, true]) {
      const app = Fastify()
      try {
        registerDeploymentApplications(app, { coreId: 'demo', applications: parseApplications('chat,identity') },
          {}, { demoProjectList })
        app.get('/api/projects', async () => [])
        expect((await app.inject('/api/projects')).statusCode).toBe(demoProjectList ? 200 : 404)
        for (const request of [{ method: 'POST' as const, url: '/api/projects' },
          { method: 'GET' as const, url: '/api/projects/demo' }])
          expect((await app.inject(request)).json()).toEqual({ error: 'application_disabled' })
      } finally { await app.close() }
    }
  })

  it('keeps separate chat and Core UI pins for the same repository', () => {
    const dir = mkdtempSync(join(tmpdir(), 'application-repositories-'))
    try {
      mkdirSync(join(dir, 'deploy'))
      mkdirSync(join(dir, 'vendor'))
      writeFileSync(join(dir, 'deploy/tools.lock.json'), JSON.stringify({ tools: { make: { repository: 'https://github.com/sislex/make', commit: 'make-sha' } } }))
      writeFileSync(join(dir, 'vendor/owner-artifacts.json'), JSON.stringify({ packages: [
        { name: '@voicechat/chat-app', repository: 'https://github.com/sislex/sislexa-core-ui', commit: 'rewritten-sha' },
        { name: '@sislexa/core-ui', repository: 'https://github.com/sislex/sislexa-core-ui.git', commit: 'core-ui-sha' },
      ] }))
      expect(readApplicationRepositories(pathToFileURL(dir + '/'))).toEqual({
        chat: { repository: 'sislex/sislexa-core-ui', commit: 'rewritten-sha' },
        make: { repository: 'sislex/make', commit: 'make-sha' },
        'core-ui': { repository: 'sislex/sislexa-core-ui', commit: 'core-ui-sha' },
      })
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  it('serves pinned public release fields without changing legacy application fields', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'application-releases-'))
    const root = pathToFileURL(dir + '/')
    const app = Fastify()
    try {
      mkdirSync(join(dir, 'deploy'))
      mkdirSync(join(dir, 'vendor'))
      writeFileSync(join(dir, 'deploy/tools.lock.json'), JSON.stringify({ tools: {
        make: { version: '2.0.0', commit: 'make-sha', releasedAt: '2026-12-01T00:00:00Z', token: 'secret', url: 'http://internal' },
        kanban: { version: '3.0.0', commit: 'kanban-sha' },
        'stt-runner': { version: '4.0.0', commit: 'voice-sha' },
      } }))
      writeFileSync(join(dir, 'vendor/owner-artifacts.json'), JSON.stringify({ packages: [
        { name: '@voicechat/chat-app', version: '1.0.0', commit: 'chat-sha' },
        { name: '@sislexa/make', version: 'old', commit: 'old-sha' },
        { name: '@sislexa/identity', version: '5.0.0', commit: 'identity-sha' },
      ] }))
      writeFileSync(join(dir, 'deploy/s3-provider-artifacts.json'), JSON.stringify({ providers: [
        { name: '@sislexa/billing', version: '6.0.0', commit: 'billing-sha' },
      ] }))
      const releases = readApplicationReleases(root)
      expect(releases.projects).toEqual({ version: '3.0.0', commit: 'kanban-sha' })
      expect(releases.voice).toEqual({ version: '4.0.0', commit: 'voice-sha' })
      expect(releases.billing).toEqual({ version: '6.0.0', commit: 'billing-sha' })
      const manifest = { coreId: 'core-a', applications: parseApplications('chat,make,identity,storage') }
      registerDeploymentApplications(app, manifest, releases)
      const response = await app.inject('/api/system/applications')
      expect(response.statusCode).toBe(200)
      expect(response.headers['cache-control']).toBe('no-store')
      const body = response.json()
      expect(body.applications.find((a: { id: string }) => a.id === 'make')).toEqual({
        id: 'make', enabled: true, location: 'local', version: '2.0.0', commit: 'make-sha', releasedAt: '2026-12-01T00:00:00Z',
      })
      expect(body.applications.find((a: { id: string }) => a.id === 'chat')).toMatchObject({ version: '1.0.0', commit: 'chat-sha' })
      expect(body.applications.find((a: { id: string }) => a.id === 'identity')).toMatchObject({ version: '5.0.0', commit: 'identity-sha' })
      expect(body.applications.find((a: { id: string }) => a.id === 'storage')).toEqual({ id: 'storage', enabled: true, location: 'local' })
      expect(body.applications.map(({ version, commit, releasedAt, ...legacy }: Record<string, unknown>) => legacy)).toEqual(manifest.applications)
      expect(JSON.stringify(body)).not.toMatch(/secret|internal/)
      expect(manifest.applications.every(a => !('version' in a))).toBe(true)
      writeFileSync(join(dir, 'deploy/tools.lock.json'), '{invalid')
      expect(readApplicationReleases(root).make).toEqual({ version: 'old', commit: 'old-sha' })
      writeFileSync(join(dir, 'vendor/owner-artifacts.json'), JSON.stringify({ packages: {} }))
      writeFileSync(join(dir, 'deploy/s3-provider-artifacts.json'), 'null')
      expect(Object.values(readApplicationReleases(root)).every(value => Object.keys(value).length === 0)).toBe(true)
    } finally { await app.close(); rmSync(dir, { recursive: true, force: true }) }
    expect(Object.values(readApplicationReleases(root)).every(value => Object.keys(value).length === 0)).toBe(true)
  })

  it.each([
    ['chat', 'off', 'off', 'off'],
    ['chat,make', 'embedded', 'off', 'off'],
    ['chat,make=https://make.example.org', 'off', 'off', 'off'],
    ['chat,web-reader,projects', 'off', 'embedded', 'remote'],
  ])('%s selects only local modules', (applications, make, reader, projects) => {
    const config = loadConfig({ VC_APPLICATIONS: applications, VC_CORE_ID: 'core-a', VC_KANBAN_MODE: 'remote' })
    expect(config.makeMode).toBe(make)
    expect(config.readerMode).toBe(reader)
    expect(config.kanbanMode).toBe(projects)
    expect(config.imageStudioMode).toBe('off')
    expect(config.playwrightReaderMode).toBe('off')
    expect(config.deployment).toEqual({ coreId: 'core-a', applications: parseApplications(applications) })
  })
  it('preserves legacy defaults and accepts explicit off modes', () => {
    expect(loadConfig({})).toMatchObject({ makeMode: 'embedded', readerMode: 'embedded', kanbanMode: 'off' })
    expect(loadConfig({ VC_MAKE_MODE: 'off', VC_READER_MODE: 'off', VC_IMAGE_STUDIO_MODE: 'off', VC_PLAYWRIGHT_READER_MODE: 'off' }))
      .toMatchObject({ makeMode: 'off', readerMode: 'off', imageStudioMode: 'off', playwrightReaderMode: 'off' })
    expect(() => loadConfig({ VC_CORE_ID: 'bad id' })).toThrow('invalid_core_id')
    expect(() => loadConfig({ VC_APPLICATIONS: 'unknown' })).toThrow('invalid_applications')
  })
  it('intersects capabilities without adding tenant permissions or mutating the account', () => {
    const manifest = { coreId: 'core-a', applications: parseApplications('chat,make=https://make.example.org') }
    const user: SessionUser = { name: 'alice', role: 'admin', account: {
      tenantId: 'tenant', tenantKind: 'personal', membershipRole: 'owner', tariffId: 'test', tariffRevision: 1,
      capabilities: ['chat.use', 'voice.stt', 'make.use', 'projects.use'],
    } }
    expect(effectiveUser(user, manifest).account?.capabilities).toEqual(['chat.use', 'voice.stt', 'make.use'])
    expect(user.account?.capabilities).toContain('projects.use')
    expect(effectiveCapabilities(['voice.stt', 'voice.tts', 'chat.use'], { ...manifest, applications: parseApplications('make') })).toEqual([])
    expect(enabledMcp('make', manifest)).toBe(false)
    expect(enabledMcp('browser', manifest)).toBe(false)
    expect(enabledMcp('history', manifest)).toBe(true)
  })
  it('returns disabled before authentication and preserves external ticket entry', async () => {
    const app = Fastify()
    const manifest = { coreId: 'core-a', applications: parseApplications('chat,make=https://make.example.org') }
    registerDeploymentApplications(app, manifest, {})
    app.addHook('preHandler', async req => { req.user = { name: 'alice', role: 'admin' } })
    registerApplicationTickets(app, { manifest, credentials: { make: 'service-secret' } })
    app.get('/api/make/files', async () => { throw new Error('must not proxy') })
    try {
      for (const url of ['/api/make/files', '/api/preview/make/test', '/api/projects/test', '/api/browser/status', '/api/image-studio', '/mcp/preview', '/make', '/applications/make/index.js']) {
        const response = await app.inject(url)
        expect(response.statusCode).toBe(404)
        expect(response.json()).toEqual({ error: 'application_disabled' })
      }
      expect((await app.inject('/api/system/applications')).json()).toEqual(manifest)
      const issued = await app.inject({ method: 'POST', url: '/api/applications/make/enter' })
      expect(issued.statusCode).toBe(200)
      expect(new URL(issued.json().url).origin).toBe('https://make.example.org')
    } finally { await app.close() }
  })
  it('keeps local Make preview independent of Web Reader', async () => {
    const app = Fastify()
    registerDeploymentApplications(app, { coreId: 'core-a', applications: parseApplications('chat,make') })
    app.get('/api/preview/make/:id', async () => ({ ok: true }))
    try { expect((await app.inject('/api/preview/make/test')).json()).toEqual({ ok: true }) }
    finally { await app.close() }
  })
  it('disabled adapters never provide MCP sources or execute browser work', async () => {
    const make = disabledMake().service
    expect(await make.promptContext('conversation')).toBe('')
    expect(await make.listFiles('conversation')).toEqual([])
    expect((await make.adminStats()).projects).toBe(0)
    await expect(disabledPlaywrightReader.screenshot('alice', 'conversation', {})).rejects.toThrow('application_disabled')
  })
})
