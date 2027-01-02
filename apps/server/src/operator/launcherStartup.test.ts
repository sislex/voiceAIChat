import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'

const reads = vi.hoisted(() => [] as string[])
vi.mock('node:fs', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs')>()
  return {
    ...fs,
    readFileSync(path: Parameters<typeof fs.readFileSync>[0], ...args: unknown[]) {
      if (String(path).includes('/scripts/operator/')) {
        reads.push(String(path))
        throw Object.assign(new Error('Missing launcher source'), { code: 'ENOENT' })
      }
      return Reflect.apply(fs.readFileSync, fs, [path, ...args])
    }
  }
})

it('loads chat without operator tools and starts Core without launcher sources', async () => {
  vi.resetModules()
  vi.doMock('./operatorMcp.js', () => { throw new Error('Chat imported operator tools') })
  try {
    await import('../db/repos/chat.js')
    await import('../conversationSummary.js')
    await import('../db/planStageResults.js')
    const { redact } = await import('../util/redact.js')
    expect(redact({ token: 'ghp_' + 'a'.repeat(24) })).toEqual({ token: '<hidden>' })
  } finally { vi.doUnmock('./operatorMcp.js') }

  const { buildServer } = await import('../server.js')
  const { loadConfig } = await import('../config.js')
  const { releaseLauncher } = await import('./releaseLauncher.js')
  const data = mkdtempSync(join(tmpdir(), 'launcher-startup-'))
  try {
    const app = await buildServer({ config: loadConfig({ PORT: '0', VC_DATA_DIR: data }) })
    try {
      await app.ready()
      expect(reads).toEqual([])
      expect(releaseLauncher()).toBeNull()
      expect(reads).toHaveLength(1)
      expect((await app.inject('/api/health')).statusCode).toBe(200)
    } finally { await app.close() }
  } finally { rmSync(data, { recursive: true, force: true }) }
}, 30_000)
