import WebSocket from 'ws'
import { STT_RUNNER, type SttClientControl, type SttRunnerEvent, type SttRunnerHealth } from '@voicechat/voice-contracts/stt'
import { type WhisperModel, type WhisperModelInfo } from '@voicechat/shared'
import type { SttClient, SttRun, SttClientEvent } from './client.js'
export interface RemoteSttClientOptions { baseUrl: string; token: string; connectTimeoutMs?: number; fetchImpl?: typeof fetch; connection?: () => Promise<{ url: string; token: string }> }
export class RemoteSttClient implements SttClient {
  constructor(private readonly opts: RemoteSttClientOptions) {}
  private url(path: string): URL { return new URL(path.replace(/^\/+/, ''), this.opts.baseUrl.replace(/\/+$/, '') + '/') }
  private async json<T>(path: string, init?: RequestInit): Promise<T> {
    const response = await (this.opts.fetchImpl ?? fetch)(this.url(path), { ...init, headers: { authorization: `Bearer ${this.opts.token}`, ...init?.headers }, signal: AbortSignal.timeout(Math.min(this.opts.connectTimeoutMs ?? 3000, 3000)) })
    if (!response.ok) throw new Error(`STT Runner HTTP ${response.status}`)
    return response.json() as Promise<T>
  }
  health(): Promise<SttRunnerHealth> { return this.json(STT_RUNNER.health) }
  models(): Promise<WhisperModelInfo[]> { return this.json(STT_RUNNER.models) }
  async deleteModel(model: WhisperModel): Promise<void> { await this.json(`${STT_RUNNER.models}/${encodeURIComponent(model)}`, { method: 'DELETE' }) }
  async downloadModel(model: WhisperModel, onProgress: (percent: number) => void): Promise<void> { onProgress(0); await this.json(`${STT_RUNNER.models}/${encodeURIComponent(model)}/download`, { method: 'POST' }); onProgress(100) }
  start(input: { runId: string; model: WhisperModel; language: string; diarization: boolean }, onEvent: (event: SttClientEvent) => void): SttRun {
    let ws: WebSocket | undefined
    const pending: Array<Buffer | string> = []
    let closed = false
    const send = (value: Buffer | string) => { if (closed) return; if (ws?.readyState === WebSocket.OPEN) ws.send(value); else pending.push(value) }
    const unavailable = () => {
      if (closed) return
      closed = true
      clearTimeout(deadline)
      pending.length = 0
      onEvent({ t: 'error', runId: input.runId, code: 'runner_unavailable', message: 'Распознавание речи пока недоступно', retryable: true })
      ws?.terminate()
    }
    const deadline = setTimeout(unavailable, Math.min(this.opts.connectTimeoutMs ?? 3000, 3000))
    const connect = async () => {
      try {
        const credentials = this.opts.connection ? await this.opts.connection() : { url: this.opts.baseUrl, token: this.opts.token }
        if (closed) return
        const target = new URL(STT_RUNNER.transcribe.replace(/^\/+/, ''), credentials.url.replace(/\/+$/, '') + '/')
        target.protocol = target.protocol === 'https:' ? 'wss:' : 'ws:'
        const socket = new WebSocket(target, { headers: { authorization: `Bearer ${credentials.token}` }, handshakeTimeout: Math.min(this.opts.connectTimeoutMs ?? 3000, 3000) })
        ws = socket
        socket.on('open', () => {
      clearTimeout(deadline)
      const start: SttClientControl = { t: 'start', schemaVersion: 1, runId: input.runId, format: { encoding: 'pcm_s16le', sampleRate: 16000, channels: 1 }, model: input.model, language: input.language, diarization: input.diarization }
      if (closed) { socket.close(); return }
      socket.send(JSON.stringify(start)); for (const value of pending.splice(0)) socket.send(value)
    })
    socket.on('close', unavailable)
    socket.on('message', (data) => { try { const event = JSON.parse(data.toString()) as SttRunnerEvent; if (event.t === 'completed' || event.t === 'cancelled' || event.t === 'error') { closed = true; pending.length = 0 }; onEvent(event) } catch { /* malformed runner event */ } })
    socket.on('error', () => { unavailable() })
      } catch {
        unavailable()
      }
    }
    void connect()
    return {
      write: (pcm) => send(Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength)),
      end: () => send(JSON.stringify({ t: 'end', runId: input.runId } satisfies SttClientControl)),
      cancel: () => { send(JSON.stringify({ t: 'cancel', runId: input.runId } satisfies SttClientControl)); closed = true; clearTimeout(deadline); pending.length = 0; setTimeout(() => ws?.close(), 0) }
    }
  }
}
