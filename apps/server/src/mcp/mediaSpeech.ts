import { randomUUID } from 'node:crypto'
import WebSocket from 'ws'
import { transcribe, type SpeechPorts } from './machineSound.js'

export interface Cue { startMs: number; endMs: number; text: string; speaker?: number | null }

function sources(runner: NonNullable<SpeechPorts['translate']>, pcm: Buffer, language: string, signal: AbortSignal) {
  return new Promise<Cue[]>((resolve, reject) => {
    const url = new URL('v1/translate', runner.url!.replace(/\/?$/, '/'))
    if (url.protocol === 'https:') url.protocol = 'wss:'
    if (url.protocol === 'http:') url.protocol = 'ws:'
    const ws = new WebSocket(url, { headers: { authorization: 'Bearer ' + runner.token }, maxPayload: 256 * 1024 })
    const runId = randomUUID()
    const cues: Cue[] = []
    let done = false, ready = false, size = 0
    const finish = (success = false) => {
      if (done) return
      done = true
      clearTimeout(timer)
      signal.removeEventListener('abort', fail)
      ws.terminate()
      if (success) resolve(cues.sort((a, b) => a.startMs - b.startMs))
      else reject(Error('translate_unavailable'))
    }
    const fail = () => finish()
    const timer = setTimeout(fail, 30_000)
    signal.addEventListener('abort', fail)
    ws.on('error', fail).on('close', fail)
    ws.on('open', () => ws.send(JSON.stringify({ t: 'start', runId, schemaVersion: 1,
      format: { encoding: 'pcm_s16le', sampleRate: 16000, channels: 1 },
      sourceLanguage: language, targetLanguage: language === 'en' ? 'ru' : 'en', speech: false })))
    ws.on('message', (data, binary) => {
      if (binary || done) return
      try {
        const event = JSON.parse(data.toString())
        if (event.runId !== runId) return fail()
        if (event.t === 'ready' && !ready) {
          ready = true
          for (let i = 0; i < pcm.length; i += 32000) ws.send(pcm.subarray(i, i + 32000))
          ws.send(JSON.stringify({ t: 'end', runId }))
        } else if (event.t === 'source') {
          const { startMs, endMs, text } = event
          if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || typeof text !== 'string' ||
              (size += text.length) > 50000 || cues.length >= 1000) return fail()
          cues.push({ startMs, endMs, text })
        } else if (event.t === 'completed') finish(ready)
        else if (['error', 'cancelled', 'utterance_error'].includes(event.t)) fail()
      } catch { fail() }
    })
  })
}

export async function recognize(speech: SpeechPorts, pcm: Buffer, language: string, speakers: boolean, signal: AbortSignal) {
  signal.throwIfAborted()
  const runner = speech.translate
  const first = runner?.url && runner.token ? await sources(runner, pcm, language, signal).catch(() => undefined) : undefined
  signal.throwIfAborted()
  if (first?.length && !speakers) return first
  try {
    const client = speech.stt?.()
    if (!client) return first
    let cues: Cue[] = []
    const text = await transcribe(client, await speech.sttModel?.() ?? 'small', language,
      new Int16Array(pcm.buffer, pcm.byteOffset, pcm.length / 2), speech.transcribeTimeoutMs ?? 60_000,
      { signal, speakers, segments: items => { cues = items ?? [] } })
    if (cues.length) return cues
    return text ? [{ startMs: 0, endMs: pcm.length / 32, text }] : first ?? []
  } catch {
    signal.throwIfAborted()
    return first
  }
}

function timestamp(ms: number, srt: boolean) {
  const part = (n: number) => String(Math.floor(n)).padStart(2, '0')
  return part(ms / 3600000) + ':' + part(ms / 60000 % 60) + ':' + part(ms / 1000 % 60)
    + (srt ? ',' : '.') + String(ms % 1000).padStart(3, '0')
}

export function subtitles(cues: Cue[], format: 'txt' | 'srt' | 'vtt') {
  return (format === 'vtt' ? 'WEBVTT\n\n' : '') + cues.map((cue, i) => {
    const start = timestamp(cue.startMs, format === 'srt')
    const line = (cue.speaker != null ? 'Спикер ' + cue.speaker + ': ' : '') + cue.text.replace(/\s+/g, ' ').trim()
    if (format === 'txt') return '[' + start + '] ' + line
    return (format === 'srt' ? (i + 1) + '\n' : '') + start + ' --> ' + timestamp(cue.endMs, format === 'srt')
      + '\n' + line.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;') + '\n'
  }).join('\n') + '\n'
}
