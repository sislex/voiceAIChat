import { describe, expect, it } from 'vitest'
import Fastify from 'fastify'
import { installationTracker, nextInstallations, INSTALLATIONS_KEY } from './applicationInstallations.js'
import { registerDeploymentApplications } from './deploymentApplications.js'

const memory = () => { const map = new Map<string, string>(); return { map, getAppConfig: async (k: string) => map.get(k) ?? null, setAppConfig: async (k: string, v: string) => { map.set(k, v) } } }

describe('application installations', () => {
  it('dates a changed release, keeps an unchanged one and leaves a first observation unknown', () => {
    const first = nextInstallations({}, { make: { version: '1.0.0', commit: 'a' }, core: { version: '0.1.1' } }, 'T1', ['core'])
    expect(first).toEqual({ make: { version: '1.0.0', commit: 'a' }, core: { version: '0.1.1', updatedAt: 'T1' } })
    const same = nextInstallations(first, { make: { version: '1.0.0', commit: 'a' }, core: { version: '0.1.1' } }, 'T2', ['core'])
    expect(same).toEqual(first)
    expect(nextInstallations(first, { make: { version: '1.0.1', commit: 'b' } }, 'T3').make).toEqual({ version: '1.0.1', commit: 'b', updatedAt: 'T3' })
  })

  it('persists through the store and survives a failing store', async () => {
    const store = memory()
    const tracker = installationTracker(store, () => new Date('2026-12-15T10:00:00Z'))
    await tracker.observe({ core: { version: '0.1.2' } }, ['core'])
    expect(JSON.parse(store.map.get(INSTALLATIONS_KEY)!)).toEqual({ core: { version: '0.1.2', updatedAt: '2026-12-15T10:00:00.000Z' } })
    const broken = installationTracker({ getAppConfig: async () => { throw new Error('down') }, setAppConfig: async () => {} })
    expect(await broken.observe({ core: { version: '1' } })).toEqual({})
  })

  it('reports the running Storage release and installation dates in the applications list', async () => {
    const app = Fastify()
    const store = memory()
    store.map.set(INSTALLATIONS_KEY, JSON.stringify({ make: { version: '1.0.0', commit: 'm' }, storage: { version: '0.1.3', commit: 'old' } }))
    const fetchStub = (async () => new Response(JSON.stringify({ ok: true, version: '0.1.4', commit: 'new' }))) as typeof fetch
    const versions = registerDeploymentApplications(app, { coreId: 'core', applications: [
      { id: 'make', enabled: true, location: 'local' }, { id: 'storage', enabled: true, location: 'local' },
    ] }, { make: { version: '1.0.0', commit: 'm' } }, { storageUrl: 'http://storage:8799', installations: store, core: { version: '0.1.9' }, fetch: fetchStub })
    const body = (await app.inject('/api/system/applications')).json()
    const byId = Object.fromEntries(body.applications.map((a: { id: string }) => [a.id, a]))
    expect(byId.make).toEqual({ id: 'make', enabled: true, location: 'local', version: '1.0.0', commit: 'm' })
    expect(byId.storage).toMatchObject({ version: '0.1.4', commit: 'new' })
    expect(typeof byId.storage.updatedAt).toBe('string')
    expect((await versions.installedCore())?.updatedAt).toEqual(expect.any(String))
    await app.close()
  })
})
