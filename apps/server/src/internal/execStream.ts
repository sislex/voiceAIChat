// Потоковый exec машины между процессами: сервер пишет NDJSON (`{ chunk }`… и одна `{ result }` или
// `{ error }`), клиент читает его через `node:http` — у undici таймаут тела по умолчанию 5 минут, а шаг CI
// может работать дольше; лимит времени задаёт сама команда (`timeoutMs`), обрыв по `signal` рвёт
// соединение, и сервер отменяет команду. Используется ядром ↔ канбаном и ядром ↔ процессом машин.
import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import type { FastifyReply } from 'fastify'
import type { ExecMeta, ExecResult, MachinesService } from '../machines/service.js'

export interface ExecStreamRequest {
  agentId: string
  command: string
  timeoutMs: number
  /** false — обычный `exec` с журналом команд (meta), вывод приходит одним `result.output`. */
  stream: boolean
  meta?: ExecMeta
}
export type ExecStreamLine = { chunk: string } | { result: ExecResult } | { error: string }

export const EXEC_STREAM_HIGH_WATER = 8 * 1024 * 1024
export const EXEC_STREAM_LOW_WATER = 1024 * 1024
// A normal exec result is capped at 200 KiB; allow worst-case JSON escaping.
export const EXEC_STREAM_MAX_RECORD_BYTES = 2 * 1024 * 1024
const EXEC_STREAM_CHUNK_CHARS = 64 * 1024
// Fetch-based clients (undici) drop a response body after 5 minutes without data, so a silent command
// such as a production snapshot ended with `terminated`. An empty line keeps the body alive; both
// clients skip blank lines.
export const EXEC_STREAM_KEEPALIVE_MS = 30_000

/** Сторона сервера: выполняет команду и пишет поток в ответ; обрыв соединения клиентом отменяет команду. */
export async function serveExecStream(reply: FastifyReply, body: ExecStreamRequest, machines: Pick<MachinesService, 'exec' | 'execStream'>, keepaliveMs = EXEC_STREAM_KEEPALIVE_MS): Promise<void> {
  const controller = new AbortController()
  reply.hijack()
  const raw = reply.raw
  raw.on('close', () => { if (!raw.writableFinished) controller.abort() })
  raw.writeHead(200, { 'content-type': 'application/x-ndjson', 'cache-control': 'no-cache', 'x-accel-buffering': 'no' })
  raw.flushHeaders()
  const writable = (): boolean => !raw.writableEnded && !raw.destroyed
  const write = (line: ExecStreamLine): void => { if (writable()) raw.write(`${JSON.stringify(line)}\n`) }
  let dropped = 0
  const flushDropped = (): void => {
    if (!dropped || raw.writableLength >= EXEC_STREAM_LOW_WATER || !writable()) return
    write({ chunk: `\n…[stream output dropped: ${dropped} bytes, consumer too slow]\n` })
    dropped = 0
  }
  raw.on('drain', flushDropped)
  const onChunk = (chunk: string): void => {
    if (!writable()) return
    flushDropped()
    // Split before serialization: one oversized agent chunk must not bypass the queue limit.
    for (let offset = 0; offset < chunk.length;) {
      if (dropped || raw.writableLength >= EXEC_STREAM_HIGH_WATER) {
        dropped += Buffer.byteLength(chunk.slice(offset))
        return
      }
      let end = Math.min(chunk.length, offset + EXEC_STREAM_CHUNK_CHARS)
      const last = chunk.charCodeAt(end - 1)
      if (end < chunk.length && last >= 0xd800 && last <= 0xdbff) end--
      write({ chunk: chunk.slice(offset, end) })
      offset = end
    }
  }
  // Keep terminal records without retaining output or destroying the socket.
  const waitForCapacity = async (): Promise<void> => {
    if (!writable() || raw.writableLength < EXEC_STREAM_LOW_WATER) return
    await new Promise<void>((resolve) => {
      const done = (): void => {
        raw.off('drain', done)
        raw.off('close', done)
        resolve()
      }
      raw.once('drain', done)
      raw.once('close', done)
    })
  }
  let final: ExecStreamLine
  const keepalive = setInterval(() => { if (writable() && raw.writableLength < EXEC_STREAM_LOW_WATER) raw.write('\n') }, keepaliveMs)
  try {
    const result = body.stream
      ? await machines.execStream(body.agentId, body.command, body.timeoutMs, onChunk, controller.signal)
      : await machines.exec(body.agentId, body.command, body.timeoutMs, controller.signal, body.meta)
    final = { result }
  } catch (error) {
    final = { error: error instanceof Error ? error.message : String(error) }
  } finally {
    clearInterval(keepalive)
  }
  await waitForCapacity()
  flushDropped()
  write(final)
  raw.off('drain', flushDropped)
  raw.end()
}

export interface ExecStreamClientOptions {
  baseUrl: string
  token: string
  path: string
}

/** Сторона клиента: чанки — в `onChunk`, `result` завершает вызов, `error` — исключение. */
export function execOverHttp(opts: ExecStreamClientOptions, body: ExecStreamRequest, onChunk?: (data: string) => void, signal?: AbortSignal): Promise<ExecResult> {
  return new Promise<ExecResult>((resolve, reject) => {
    const url = new URL(opts.path.replace(/^\//, ''), `${opts.baseUrl.replace(/\/+$/, '')}/`)
    const payload = JSON.stringify(body)
    const req = (url.protocol === 'https:' ? httpsRequest : httpRequest)(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload), authorization: `Bearer ${opts.token}` }
    })
    let settled = false
    const finish = (fn: () => void): void => { if (settled) return; settled = true; signal?.removeEventListener('abort', onAbort); fn() }
    const onAbort = (): void => { req.destroy(new Error('aborted')); finish(() => reject(new Error('exec aborted'))) }
    if (signal?.aborted) { onAbort(); return }
    signal?.addEventListener('abort', onAbort, { once: true })
    req.on('error', (error) => finish(() => reject(error)))
    req.on('response', (res) => {
      const fail = (error: unknown): void => { finish(() => reject(error)); res.destroy(); req.destroy() }
      res.on('error', fail)
      if (res.statusCode !== 200) {
        let text = ''
        res.setEncoding('utf8')
        res.on('data', (d: string) => {
          text += d.slice(0, Math.max(0, 200 - text.length))
          if (text.length >= 200) fail(new Error(`exec-stream: HTTP ${res.statusCode} ${text}`))
        })
        res.on('end', () => finish(() => reject(new Error(`exec-stream: HTTP ${res.statusCode} ${text.slice(0, 200)}`))))
        return
      }
      let buffer = ''
      res.setEncoding('utf8')
      const handle = (raw: string): void => {
        if (!raw.trim()) return
        const line = JSON.parse(raw) as ExecStreamLine
        if ('chunk' in line) onChunk?.(line.chunk)
        else if ('result' in line) finish(() => resolve(line.result))
        else finish(() => reject(new Error(line.error)))
      }
      let bufferBytes = 0
      res.on('data', (data: string) => {
        if (settled) return
        let offset = 0
        while (offset < data.length) {
          const nl = data.indexOf('\n', offset)
          const part = data.slice(offset, nl < 0 ? data.length : nl)
          bufferBytes += Buffer.byteLength(part)
          if (bufferBytes > EXEC_STREAM_MAX_RECORD_BYTES) {
            buffer = ''
            fail(new Error('exec-stream: record exceeds memory limit'))
            return
          }
          buffer += part
          if (nl < 0) return
          const raw = buffer
          buffer = ''; bufferBytes = 0
          try { handle(raw) } catch (error) { fail(error); return }
          if (settled) { res.destroy(); req.destroy(); return }
          offset = nl + 1
        }
      })
      res.on('end', () => {
        if (buffer.trim()) { try { handle(buffer) } catch (error) { finish(() => reject(error)) } }
        finish(() => reject(new Error('exec-stream: поток оборвался без результата')))
      })
      res.on('error', (error) => finish(() => reject(error)))
    })
    req.end(payload)
  })
}
