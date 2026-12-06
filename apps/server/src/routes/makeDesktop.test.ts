import Fastify, { type FastifyReply } from 'fastify'
import { EventEmitter } from 'node:events'
import type { Readable } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { registerAuth } from '@sislexa/identity/server/users/auth'
import { signToken } from '@sislexa/identity/server/users/accounts'
import { VoiceChatDb } from '../db/database.js'
import { MAKE_DESKTOP_PLATFORMS, REST } from '@voicechat/shared'
import { desktopPlatform, MakeDesktopReleases, registerMakeDesktopRoutes } from './makeDesktop.js'

const names = ['mac-arm64.dmg', 'mac-x64.dmg', 'win-x64.exe', 'win-arm64.exe', 'linux-x64.AppImage', 'linux-x64.deb']
const release = {
  tag_name: 'v1.2.3', published_at: '2026-12-06T00:00:00Z', draft: false, prerelease: false,
  assets: [...names.map((name, i) => ({ id: i + 1, name: 'Sislexa-Make-1.2.3-' + name, size: 3, digest: 'sha256:' + 'a'.repeat(64) })),
    { id: 7, name: 'latest.yml', size: 120, digest: 'sha256:' + 'b'.repeat(64) }]
}
const cleanup: (() => Promise<unknown>)[] = []
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close() })
async function fixture() {
  let now = 0
  const fetcher = vi.fn<typeof fetch>(async input => {
    const url = String(input)
    if (url.endsWith('/releases/assets/7')) return Response.json({ version: '1.2.3', files: [{ url: 'Sislexa-Make-1.2.3-win-x64.exe', sha512: 'hash' }], path: 'Sislexa-Make-1.2.3-win-x64.exe' })
    if (url.includes('/releases/assets/')) return new Response('bin', { headers: { 'content-length': '3' } })
    return Response.json(release)
  })
  const db = new VoiceChatDb(':memory:')
  await db.ready
  await db.identity.createUser('tester', '', 'developer')
  cleanup.push(() => db.close())
  const app = Fastify()
  cleanup.push(() => app.close())
  await registerAuth(app, db, 'test-secret')
  registerMakeDesktopRoutes(app, { fetch: fetcher, token: () => 'private-token', now: () => now })
  const headers = { authorization: 'Bearer ' + signToken({ name: 'tester', role: 'developer' }, 'test-secret') }
  return { app, fetcher, headers, advance: () => { now += 300001 } }
}
describe('Make Desktop asset lifetime', () => {
  afterEach(() => vi.useRealTimers())

  function transfer(redirect: boolean, waitingHeaders = false) {
    vi.useFakeTimers()
    let upstream!: ReadableStreamDefaultController<Uint8Array>
    let signal!: AbortSignal
    const cancel = vi.fn()
    const body = new ReadableStream<Uint8Array>({ start(c) { upstream = c }, cancel })
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      signal = init!.signal!
      if (redirect && String(url).includes('/releases/assets/')) {
        return new Response(null, { status: 302, headers: { location: 'https://release-assets.githubusercontent.com/file' } })
      }
      if (waitingHeaders) return new Promise<Response>((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      })
      return new Response(body, { status: 206, headers: { 'content-range': 'bytes 0-2/3', 'accept-ranges': 'bytes' } })
    })
    const raw = new EventEmitter()
    const chunks: Buffer[] = []
    const reply = {
      raw, code: vi.fn().mockReturnThis(), type: vi.fn().mockReturnThis(), header: vi.fn().mockReturnThis(),
      send: async (stream: Readable) => { for await (const chunk of stream) chunks.push(Buffer.from(chunk)) }
    }
    const releases = new MakeDesktopReleases({ fetch: fetcher, token: () => 'secret', headerTimeoutMs: 100, idleTimeoutMs: 60 })
    const done = releases.send(reply as unknown as FastifyReply, release, release.assets[0].name, 'bytes=0-2')
      .then(() => undefined, error => error)
    return { upstream, get signal() { return signal }, cancel, fetcher, raw, chunks, reply, done }
  }

  it.each([false, true])('completes a progressing stream beyond the header timeout (redirect=%s)', async redirect => {
    const t = transfer(redirect)
    await vi.advanceTimersByTimeAsync(0)
    for (const byte of ['a', 'b', 'c']) {
      await vi.advanceTimersByTimeAsync(50)
      expect(t.signal.aborted).toBe(false)
      t.upstream.enqueue(Buffer.from(byte))
      await vi.advanceTimersByTimeAsync(0)
    }
    t.upstream.close()
    expect(await t.done).toBeUndefined()
    expect(Buffer.concat(t.chunks).toString()).toBe('abc')
    expect(t.reply.code).toHaveBeenCalledWith(206)
    expect(t.reply.header).toHaveBeenCalledWith('content-range', 'bytes 0-2/3')
    expect(t.fetcher.mock.lastCall?.[1]?.headers).toMatchObject({ range: 'bytes=0-2' })
    if (redirect) expect(t.fetcher.mock.lastCall?.[1]?.headers).not.toHaveProperty('authorization')
    expect(t.raw.listenerCount('close')).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('aborts and cancels an idle body', async () => {
    const t = transfer(true)
    await vi.advanceTimersByTimeAsync(60)
    expect(await t.done).toBeInstanceOf(Error)
    expect(t.signal.aborted).toBe(true)
    expect(t.cancel).toHaveBeenCalledOnce()
    expect(t.raw.listenerCount('close')).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  it.each([false, true])('aborts upstream on client disconnect (waiting headers=%s)', async waitingHeaders => {
    const t = transfer(true, waitingHeaders)
    await vi.advanceTimersByTimeAsync(0)
    t.raw.emit('close')
    expect(await t.done).toBeInstanceOf(Error)
    expect(t.signal.aborted).toBe(true)
    expect(t.raw.listenerCount('close')).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('still bounds the wait for upstream headers', async () => {
    const t = transfer(true, true)
    await vi.advanceTimersByTimeAsync(100)
    expect(await t.done).toBeInstanceOf(Error)
    expect(t.signal.aborted).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('Make Desktop distribution', () => {
  it('maps all six platform artifacts, excluding update sidecars', () => {
    expect(release.assets.slice(0, 6).map(a => desktopPlatform(a.name))).toEqual(MAKE_DESKTOP_PLATFORMS)
    expect(desktopPlatform('latest.yml')).toBeUndefined()
    expect(REST.makeDesktopDownload('mac-arm64', '1.2.3')).toBe('/api/make-desktop/download/mac-arm64?version=1.2.3')
  })
  it('requires real authentication on metadata, installers and feeds before fetching GitHub', async () => {
    const { app, fetcher } = await fixture()
    for (const url of [REST.makeDesktopLatest, REST.makeDesktopDownload('win-x64'), REST.makeDesktopUpdate('latest.yml'), '/api/make-desktop/update/stable/v1.2.3/latest.yml']) {
      expect((await app.inject({ url })).statusCode).toBe(401)
      expect((await app.inject({ url, headers: { authorization: 'Bearer invalid' } })).statusCode).toBe(401)
    }
    expect(fetcher).not.toHaveBeenCalled()
  })
  it('returns only public metadata and coalesces/cache expires after five minutes', async () => {
    const { app, fetcher, headers, advance } = await fixture()
    const [a, b] = await Promise.all([app.inject({ url: REST.makeDesktopLatest, headers }), app.inject({ url: REST.makeDesktopLatest, headers })])
    expect(a.statusCode).toBe(200)
    expect(a.json()).toEqual({ version: '1.2.3', publishedAt: release.published_at, assets: release.assets.slice(0, 6).map((a, i) => ({ platform: MAKE_DESKTOP_PLATFORMS[i], name: a.name, size: 3, sha256: 'a'.repeat(64) })) })
    expect(b.body).toBe(a.body)
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(a.body).not.toContain('private-token')
    advance()
    await app.inject({ url: REST.makeDesktopLatest, headers })
    expect(fetcher).toHaveBeenCalledTimes(2)
  })
  it('streams assets, pins feed links, serves explicit rollback versions and ranges', async () => {
    const { app, fetcher, headers } = await fixture()
    const feed = await app.inject({ url: REST.makeDesktopUpdate('latest.yml'), headers })
    expect(feed.statusCode).toBe(200)
    expect(JSON.parse(feed.body).files[0].url).toBe('v1.2.3/Sislexa-Make-1.2.3-win-x64.exe')
    const download = await app.inject({ url: REST.makeDesktopDownload('win-x64', '1.2.3'), headers: { ...headers, range: 'bytes=0-2' } })
    expect(download.body).toBe('bin')
    expect(fetcher.mock.calls.some(([url]) => String(url).endsWith('/releases/tags/v1.2.3'))).toBe(true)
    expect(fetcher.mock.lastCall?.[1]?.headers).toMatchObject({ range: 'bytes=0-2', authorization: 'Bearer private-token' })
    expect((await app.inject({ url: '/api/make-desktop/update/stable/v1.2.3/Sislexa-Make-1.2.3-win-x64.exe', headers })).body).toBe('bin')
    for (const url of ['/api/make-desktop/download/nope', '/api/make-desktop/update/beta/latest.yml', '/api/make-desktop/update/stable/absent.exe']) {
      expect((await app.inject({ url, headers })).statusCode).toBe(404)
    }
    expect((await app.inject({ url: REST.makeDesktopDownload('win-x64', '../bad'), headers })).statusCode).toBe(400)
  })
  it('never forwards the GitHub token to signed asset URLs or clients', async () => {
    const { app, fetcher, headers } = await fixture()
    fetcher.mockImplementation(async (input) => {
      if (String(input).includes('/releases/assets/')) return new Response(null, { status: 302, headers: { location: 'https://release-assets.githubusercontent.com/private?sig=secret' } })
      if (String(input).startsWith('https://release-assets.')) return new Response('bin')
      return Response.json(release)
    })
    const response = await app.inject({ url: REST.makeDesktopDownload('mac-x64'), headers })
    expect(response.statusCode).toBe(200)
    expect(response.headers.location).toBeUndefined()
    expect(fetcher.mock.lastCall?.[1]?.headers).toEqual({})
  })
  it('rejects unsafe redirects and sanitizes upstream failures without caching failures', async () => {
    const { app, fetcher, headers } = await fixture()
    fetcher.mockRejectedValueOnce(Error('private-token'))
    const fail = await app.inject({ url: REST.makeDesktopLatest, headers })
    expect(fail.statusCode).toBe(503)
    expect(fail.body).not.toContain('private-token')
    expect((await app.inject({ url: REST.makeDesktopLatest, headers })).statusCode).toBe(200)
    fetcher.mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: 'https://attacker.example/file' } }))
    expect((await app.inject({ url: REST.makeDesktopDownload('win-x64'), headers })).statusCode).toBe(503)
  })
  it('rejects mismatched and external update feed paths', async () => {
    const { app, fetcher, headers } = await fixture()
    await app.inject({ url: REST.makeDesktopLatest, headers })
    for (const feed of [
      { version: '9.9.9', files: [{ url: release.assets[0].name }] },
      { version: '1.2.3', files: [{ url: 'https://attacker.example/file.exe' }] }
    ]) {
      fetcher.mockResolvedValueOnce(Response.json(feed))
      expect((await app.inject({ url: REST.makeDesktopUpdate('latest.yml'), headers })).statusCode).toBe(503)
    }
  })
  it('preserves partial responses and maps missing releases without leaking upstream errors', async () => {
    const { app, fetcher, headers } = await fixture()
    await app.inject({ url: REST.makeDesktopLatest, headers })
    fetcher.mockResolvedValueOnce(new Response('bi', { status: 206, headers: { 'content-range': 'bytes 0-1/3', 'content-length': '2' } }))
    const partial = await app.inject({ url: REST.makeDesktopDownload('win-x64'), headers: { ...headers, range: 'bytes=0-1' } })
    expect(partial.statusCode).toBe(206)
    expect(partial.body).toBe('bi')
    expect(partial.headers['content-range']).toBe('bytes 0-1/3')
    fetcher.mockResolvedValueOnce(new Response('private-token', { status: 404 }))
    const missing = await app.inject({ url: REST.makeDesktopDownload('win-x64', '0.0.1'), headers })
    expect(missing.statusCode).toBe(404)
    expect(missing.body).not.toContain('private-token')
  })
  it('rejects releases without verifiable SHA256', async () => {
    const { app, fetcher, headers } = await fixture()
    fetcher.mockResolvedValueOnce(Response.json({ ...release, assets: [{ ...release.assets[0], digest: null }] }))
    expect((await app.inject({ url: REST.makeDesktopLatest, headers })).statusCode).toBe(503)
  })
})

