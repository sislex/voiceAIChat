import { describe, expect, it, vi } from 'vitest'
import type { TtsClient } from './client/types.js'
import { createTtsSession, splitFirstChunk } from './ttsSession.js'

/** Runner fake: each run resolves when the test calls `finish(text)`. */
function fakeClient() {
 const created: string[] = []
 const cancelled: string[] = []
 const waits = new Map<string, (audio: ArrayBuffer) => void>()
 const client = {
  create: vi.fn(async (req: { text: string }) => { created.push(req.text); return { version: 1, runId: req.text, status: 'queued' } }),
  audio: vi.fn((id: string) => new Promise<ArrayBuffer>((resolve) => waits.set(id, resolve))),
  cancel: vi.fn(async (id: string) => { cancelled.push(id) })
 } as unknown as TtsClient
 const finish = async (id: string) => { await vi.waitFor(() => expect(waits.has(id)).toBe(true)); waits.get(id)!(new TextEncoder().encode(id).buffer as ArrayBuffer) }
 return { client, created, cancelled, finish }
}
const decoded = (send: ReturnType<typeof vi.fn>) => send.mock.calls.map(([m]) => Buffer.from(m.audio, 'base64').toString())

describe('TTS session pipeline', () => {
 it('synthesizes the next sentences ahead and still delivers them in order', async () => {
  const { client, created, finish } = fakeClient()
  const send = vi.fn()
  const session = createTtsSession({ client, send, ahead: 3 })
  for (const s of ['Один.', 'Два.', 'Три.', 'Четыре.']) session.speak(s, 'v')
  await vi.waitFor(() => expect(created).toEqual(['Один.', 'Два.', 'Три.']))
  await finish('Три.'); await finish('Два.')
  expect(send).not.toHaveBeenCalled() // the first sentence is still being synthesized
  await finish('Один.')
  await vi.waitFor(() => expect(decoded(send)).toEqual(['Один.', 'Два.', 'Три.']))
  await vi.waitFor(() => expect(created).toContain('Четыре.'))
  await finish('Четыре.')
  await vi.waitFor(() => expect(decoded(send)).toEqual(['Один.', 'Два.', 'Три.', 'Четыре.']))
 })

 it('queues language changes inside later sentences and preserves delivery order', async () => {
  const { client, created, finish } = fakeClient()
  const send = vi.fn()
  const session = createTtsSession({ client, send, ahead: 6 })
  session.speak('Отлично!', 'v')
  session.speak('Тестируем **voice recognition** и audio waveform, нажми OK.', 'v')
  const expected = ['Отлично!', 'Тестируем', 'voice recognition', 'и', 'audio waveform,', 'нажми', 'OK.']
  expect(created).toEqual(expected.slice(0, 6))
  await finish('Отлично!')
  await vi.waitFor(() => expect(created).toEqual(expected))
  expect(client.create).toHaveBeenLastCalledWith(expect.objectContaining({ text: 'OK.', language: 'en' }))
  for (const id of expected.slice(1).reverse()) await finish(id)
  await vi.waitFor(() => expect(decoded(send)).toEqual(expected))
 })

 it('cancels every run in flight and drops late audio', async () => {
  const { client, cancelled, finish } = fakeClient()
  const send = vi.fn()
  const session = createTtsSession({ client, send })
  for (const s of ['А.', 'Б.', 'В.']) session.speak(s, 'v')
  await vi.waitFor(() => expect((client.audio as ReturnType<typeof vi.fn>).mock.calls).toHaveLength(3))
  session.cancel()
  expect(cancelled.sort()).toEqual(['А.', 'Б.', 'В.'])
  await finish('А.')
  await new Promise((r) => setTimeout(r, 20))
  expect(send).not.toHaveBeenCalled()
 })

 it('cuts only a long first sentence at a clause break', async () => {
  const long = 'Проверю ветку и состав изменений на стенде номер шесть, затем сделаю коммит, отправлю его и проверю результат слияния в ветку разработки.'
  expect(splitFirstChunk(long)).toEqual(['Проверю ветку и состав изменений на стенде номер шесть, затем сделаю коммит,', 'отправлю его и проверю результат слияния в ветку разработки.'])
  expect(splitFirstChunk('Короткая фраза, без разреза.')).toEqual(['Короткая фраза, без разреза.'])
  const { client, created } = fakeClient()
  const session = createTtsSession({ client, send: vi.fn() })
  session.speak(long, 'v'); session.speak(long, 'v')
  await vi.waitFor(() => expect(created).toHaveLength(3)) // first cut in two, second kept whole
  expect(created[2]).toBe(long)
 })
})
