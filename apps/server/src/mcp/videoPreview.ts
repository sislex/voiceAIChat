import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import sharp from 'sharp'
import type { RemoteMediaRpc } from '@voicechat/shared'

const run = promisify(execFile)
export async function mediaProcess(program: 'ffmpeg' | 'ffprobe', args: string[], maxBuffer: number, signal?: AbortSignal) {
  const { stdout } = await run(program, ['-v', 'error', '-protocol_whitelist', 'file', '-max_streams', '8',
    '-threads', '2', ...args], { encoding: 'buffer', timeout: 15_000, killSignal: 'SIGKILL', maxBuffer, signal })
  return stdout
}

const width = 448, height = 252, frameBytes = width * height * 3

/** A seekable input also handles MP4 with the index at the end. Decode audio separately so a bad track cannot discard frames. */
export async function videoPreview(video: RemoteMediaRpc['media.recordVideo'][1], audio: boolean): Promise<{
  frames: Buffer[]; pcm: Int16Array | undefined; ffmpegMissing?: boolean
}> {
  const dir = await mkdtemp(join(tmpdir(), 'camera-'))
  try {
    const file = join(dir, 'clip')
    await writeFile(file, video.data, 'base64')
    let ffmpegMissing = false
    const onDecodeError = (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') {
        ffmpegMissing = true
        console.error('videoPreview: cannot extract frames or audio because ffmpeg was not found on the server (ENOENT)')
      }
      return Buffer.alloc(0)
    }
    const decode = async (args: string[], maxBuffer: number) => {
      return mediaProcess('ffmpeg', ['-nostdin',
        '-f', video.mimeType === 'video/mp4' ? 'mov' : 'matroska', '-i', file, ...args, 'pipe:1'
      ], maxBuffer)
    }
    const fps = 6000 / Math.min(30000, Math.max(1000, video.durationMs))
    const raw = await decode(['-an', '-vf', `fps=${fps}:start_time=0:round=up,scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2`,
      '-frames:v', '6', '-pix_fmt', 'rgb24', '-f', 'rawvideo'], 6 * frameBytes).catch(onDecodeError)
    const frames: Buffer[] = []
    for (let at = 0; at + frameBytes <= raw.length; at += frameBytes) {
      frames.push(await sharp(raw.subarray(at, at + frameBytes), { raw: { width, height, channels: 3 } }).jpeg({ quality: 70 }).toBuffer())
    }
    const samples = audio && !ffmpegMissing ? await decode(['-vn', '-t', '30', '-ac', '1', '-ar', '16000', '-f', 's16le'], 960000).catch(onDecodeError) : undefined
    return { frames, ffmpegMissing, pcm: samples?.length ? new Int16Array(samples.buffer, samples.byteOffset, samples.length / 2) : undefined }
  } finally { await rm(dir, { recursive: true, force: true }) }
}
