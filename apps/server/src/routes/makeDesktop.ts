import type { FastifyInstance, FastifyReply } from 'fastify'
import { Readable } from 'node:stream'
import { MAKE_DESKTOP_API, type MakeDesktopPlatform, type MakeDesktopRelease } from '@voicechat/shared'

const REPO = 'https://api.github.com/repos/sislex/make-desktop'
const VERSION = /^\d+\.\d+\.\d+$/
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,200}$/
interface Asset { id: number; name: string; size: number; digest: string }
interface Release { tag_name: string; published_at: string; draft: boolean; prerelease: boolean; assets: Asset[] }
class ReleaseError extends Error {
  constructor(readonly status: number) { super('make_desktop_unavailable') }
}
export interface MakeDesktopOptions {
  fetch?: typeof fetch; token?: () => string | undefined; now?: () => number
  headerTimeoutMs?: number; idleTimeoutMs?: number
}

/** Time only pending upstream reads, never downstream backpressure. */
async function* assetChunks(body: ReadableStream<Uint8Array>, controller: AbortController, idleMs: number) {
  const reader = body.getReader()
  const cancel = () => { void reader.cancel().catch(() => {}) }
  controller.signal.addEventListener('abort', cancel, { once: true })
  try {
    while (true) {
      controller.signal.throwIfAborted()
      const timer = setTimeout(() => controller.abort(new ReleaseError(503)), idleMs)
      let chunk: Awaited<ReturnType<typeof reader.read>>
      try {
        chunk = await reader.read()
        controller.signal.throwIfAborted()
      } finally { clearTimeout(timer) }
      if (chunk.done) return
      yield chunk.value
    }
  } finally {
    controller.signal.removeEventListener('abort', cancel)
    await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}

export function desktopPlatform(name: string): MakeDesktopPlatform | undefined {
  const match = /^Sislexa-Make-\d+\.\d+\.\d+-(mac|win|linux)-(arm64|x64)\.(dmg|exe|AppImage|deb)$/.exec(name)
  if (!match) return
  const [, os, arch, ext] = match
  if (os === 'mac' && ext === 'dmg') return ('mac-' + arch) as MakeDesktopPlatform
  if (os === 'win' && ext === 'exe') return ('win-' + arch) as MakeDesktopPlatform
  if (os === 'linux' && arch === 'x64' && ['AppImage', 'deb'].includes(ext)) return ext === 'deb' ? 'linux-x64-deb' : 'linux-x64-appimage'
}

/** All upstream URLs are constructed here; credentials never follow a redirect. */
export class MakeDesktopReleases {
  private cache = new Map<string, { until: number; release: Release }>()
  private pending = new Map<string, Promise<Release>>()
  private fetcher: typeof fetch
  private now: () => number
  constructor(private options: MakeDesktopOptions = {}) {
    this.fetcher = options.fetch ?? fetch
    this.now = options.now ?? Date.now
  }
  private async assetHeaders(input: string | URL, init: RequestInit, controller: AbortController) {
    controller.signal.throwIfAborted()
    const timer = setTimeout(() => controller.abort(new ReleaseError(503)), this.options.headerTimeoutMs ?? 15000)
    try { return await this.fetcher(input, { ...init, signal: controller.signal }) }
    finally { clearTimeout(timer) }
  }
  private async github(path: string, binary = false, range?: string, controller?: AbortController): Promise<Response> {
    const token = (this.options.token ?? (() => process.env.VC_GITHUB_TOKEN))()
    if (!token) throw new ReleaseError(503)
    const request = (input: string | URL, init: RequestInit) => controller
      ? this.assetHeaders(input, init, controller)
      : this.fetcher(input, { ...init, signal: AbortSignal.timeout(15000) })
    let response = await request(REPO + path, {
      headers: { authorization: 'Bearer ' + token, accept: binary ? 'application/octet-stream' : 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28', ...(range ? { range } : {}) },
      redirect: 'manual'
    })
    if (binary && [301, 302, 307, 308].includes(response.status)) {
      const url = new URL(response.headers.get('location') ?? '')
      if (url.protocol !== 'https:' || !['release-assets.githubusercontent.com', 'objects.githubusercontent.com'].includes(url.hostname) || url.username || url.password) throw new ReleaseError(503)
      await response.body?.cancel()
      response = await request(url, { headers: range ? { range } : {}, redirect: 'error' })
    }
    if (!response.ok) {
      await response.body?.cancel()
      throw new ReleaseError(response.status === 404 ? 404 : 503)
    }
    return response
  }
  async release(version?: string): Promise<Release> {
    if (version !== undefined && !VERSION.test(version)) throw new ReleaseError(400)
    const key = version ?? 'latest'
    const hit = this.cache.get(key)
    if (hit && hit.until > this.now()) return hit.release
    const pending = this.pending.get(key)
    if (pending) return pending
    const request = (async () => {
      const response = await this.github(version ? '/releases/tags/v' + version : '/releases/latest')
      const release = await response.json() as Release
      if (!release || release.draft || release.prerelease || !VERSION.test(release.tag_name?.replace(/^v/, '')) ||
          (version && release.tag_name !== 'v' + version) || !Number.isFinite(Date.parse(release.published_at)) ||
          !Array.isArray(release.assets) || release.assets.some(a => !NAME.test(a.name) || !Number.isSafeInteger(a.id) ||
            a.id <= 0 || !Number.isSafeInteger(a.size) || a.size < 0)) throw new ReleaseError(503)
      if (this.cache.size >= 32) this.cache.delete(this.cache.keys().next().value!)
      this.cache.set(key, { until: this.now() + 300000, release })
      return release
    })()
    this.pending.set(key, request)
    try { return await request } finally { this.pending.delete(key) }
  }
  async latest(): Promise<MakeDesktopRelease> {
    const release = await this.release()
    const assets: MakeDesktopRelease['assets'] = []
    for (const asset of release.assets) {
      const platform = desktopPlatform(asset.name)
      if (!platform) continue
      if (!/^sha256:[a-f0-9]{64}$/i.test(asset.digest) || assets.some(a => a.platform === platform)) throw new ReleaseError(503)
      assets.push({ platform, name: asset.name, size: asset.size, sha256: asset.digest.slice(7).toLowerCase() })
    }
    if (!assets.length) throw new ReleaseError(503)
    return { version: release.tag_name.replace(/^v/, ''), publishedAt: release.published_at, assets }
  }
  async send(reply: FastifyReply, release: Release, name: string, range?: string) {
    const asset = release.assets.find(a => a.name === name)
    if (!asset || !NAME.test(name)) throw new ReleaseError(404)
    if (range && !/^bytes=\d+-\d*$/.test(range)) throw new ReleaseError(416)
    const controller = new AbortController()
    const disconnect = () => controller.abort(new ReleaseError(503))
    reply.raw.once('close', disconnect)
    let stream: Readable | undefined
    try {
      if (reply.raw.destroyed) disconnect()
      const response = await this.github('/releases/assets/' + asset.id, true, range, controller)
      if (!response.body) throw new ReleaseError(503)
      stream = Readable.from(assetChunks(response.body, controller, this.options.idleTimeoutMs ?? 60000))
      if (name.endsWith('.yml')) {
        if (asset.size > 1024 * 1024) { await response.body?.cancel(); throw new ReleaseError(503) }
        // The owner release script emits JSON-compatible YAML for electron-updater.
        const feed = JSON.parse(await new Response(Readable.toWeb(stream) as ReadableStream<Uint8Array>).text()) as { version: string; files: { url: string }[]; path?: string; packages?: unknown }
        if (!feed || feed.version !== release.tag_name.replace(/^v/, '') || !Array.isArray(feed.files) || !feed.files.length || feed.packages) throw new ReleaseError(503)
        const pinned = (name: string) => {
          if (typeof name !== 'string' || !NAME.test(name) || !release.assets.some(a => a.name === name)) throw new ReleaseError(503)
          return release.tag_name + '/' + name
        }
        feed.files = feed.files.map(file => ({ ...file, url: pinned(file.url) }))
        if (feed.path) feed.path = pinned(feed.path)
        return await reply.type('application/yaml').send(JSON.stringify(feed))
      }
      reply.code(response.status).type('application/octet-stream')
        .header('content-disposition', 'attachment; filename="' + name + '"')
      for (const header of ['content-length', 'content-range', 'accept-ranges']) {
        const value = response.headers.get(header)
        if (value) reply.header(header, value)
      }
      return await reply.send(stream)
    } finally {
      reply.raw.removeListener('close', disconnect)
      controller.abort()
      stream?.destroy()
    }
  }
}

export function registerMakeDesktopRoutes(app: FastifyInstance, options: MakeDesktopOptions = {}) {
  const releases = new MakeDesktopReleases(options)
  // Defense in depth; the Core auth guard validates the actual session/token.
  const protectedRoute = async (req: { user?: unknown }, reply: FastifyReply) => {
    reply.header('cache-control', 'private, no-store')
    if (!req.user) return reply.code(401).send({ error: 'unauthorized' })
  }
  const routeOptions = { preHandler: protectedRoute }
  const run = async (reply: FastifyReply, fn: () => Promise<unknown>) => {
    try { return await fn() } catch (error) {
      return reply.code(error instanceof ReleaseError ? error.status : 503).send({ error: 'make_desktop_unavailable' })
    }
  }
  app.get(MAKE_DESKTOP_API + '/latest', routeOptions, (_req, reply) => run(reply, () => releases.latest()))
  app.get<{ Params: { platform: string }; Querystring: { version?: string } }>(MAKE_DESKTOP_API + '/download/:platform', routeOptions, (req, reply) => run(reply, async () => {
    const release = await releases.release(req.query.version)
    const asset = release.assets.find(a => desktopPlatform(a.name) === req.params.platform)
    if (!asset) throw new ReleaseError(404)
    return releases.send(reply, release, asset.name, req.headers.range)
  }))
  const update = async (req: { params: { channel: string; file: string; version?: string }; headers: { range?: string } }, reply: FastifyReply) => run(reply, async () => {
    if (req.params.channel !== 'stable' || !NAME.test(req.params.file)) throw new ReleaseError(404)
    const version = req.params.version
    if (version && !/^v\d+\.\d+\.\d+$/.test(version)) throw new ReleaseError(404)
    return releases.send(reply, await releases.release(version?.slice(1)), req.params.file, req.headers.range)
  })
  app.get<{ Params: { channel: string; file: string } }>(MAKE_DESKTOP_API + '/update/:channel/:file', routeOptions, update)
  app.get<{ Params: { channel: string; version: string; file: string } }>(MAKE_DESKTOP_API + '/update/:channel/:version/:file', routeOptions, update)
}
