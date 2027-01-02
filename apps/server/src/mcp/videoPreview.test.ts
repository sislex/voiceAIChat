import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import sharp from 'sharp'
import { videoPreview } from './videoPreview.js'

const probe = spawnSync('ffmpeg', ['-version'])
const missing = (probe.error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT'

it.skipIf(missing).each(['mp4', 'webm'] as const)('extracts JPEG frames and mono PCM from a real %s', async format => {
  const dir = await mkdtemp(join(tmpdir(), 'preview-test-'))
  try {
    const file = join(dir, 'clip.' + format)
    execFileSync('ffmpeg', [
      '-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'color=red:size=160x90:rate=12',
      '-f', 'lavfi', '-i', 'sine=frequency=440', '-t', '1',
      '-c:v', format === 'mp4' ? 'mpeg4' : 'libvpx', '-c:a', format === 'mp4' ? 'aac' : 'libopus', file
    ])
    const { frames, pcm } = await videoPreview({
      mimeType: format === 'mp4' ? 'video/mp4' : 'video/webm',
      data: (await readFile(file)).toString('base64'), width: 160, height: 90, durationMs: 1000
    }, true)
    expect(frames).toHaveLength(6)
    expect(await sharp(frames[0]).metadata()).toMatchObject({ format: 'jpeg', width: 448, height: 252 })
    expect(pcm?.length).toBeGreaterThan(15000)
    expect(pcm?.length).toBeLessThan(17000)
    expect(pcm?.some(sample => sample !== 0)).toBe(true)
  } finally { await rm(dir, { recursive: true, force: true }) }
})
