import { expect, it, vi } from 'vitest'
import type { ChatModel } from '@voicechat/shared'
import { ModelAvailability } from './modelAvailability.js'

const qwen: ChatModel = { kind: 'claude', id: 'qwen-4-35b-a3b-direct', label: 'Qwen' }
const inkling: ChatModel = { kind: 'claude', id: 'inkling-2-mini-direct', label: 'Inkling' }

it('coalesces requests to another Core and fails open when refresh fails', async () => {
  let now = 0
  const upstream = vi.fn().mockResolvedValueOnce([{ ...qwen, available: false }]).mockRejectedValueOnce(Error('timeout'))
  const status = new ModelAvailability(() => now, 'https://core/', upstream)
  const list = () => status.catalog([inkling])
  const [first, second] = await Promise.all([list(), list()])
  expect(first).toEqual([{ ...inkling, available: false }])
  expect(second).toEqual(first)
  expect(status.begin('claude', inkling.id)).toBe(false)
  expect(status.blocked('claude', inkling.id, 'https://other')).toBe(false)
  now = 29_999
  expect(await list()).toEqual(first)
  expect(upstream).toHaveBeenCalledTimes(1)
  now++
  expect(await list()).toEqual([inkling])
  expect(upstream).toHaveBeenCalledTimes(2)
  expect(status.begin('claude', inkling.id)).toBeTypeOf('function')
})

it('releases the recovery slot after cancellation without recording another outage', () => {
  let now = 0
  const status = new ModelAvailability(() => now)
  const initial = status.begin('claude', qwen.id)
  if (!initial) throw Error('Expected initial run')
  initial('model_unavailable')
  now += 60_000
  const probe = status.begin('claude', inkling.id)
  if (!probe) throw Error('Expected a recovery attempt')
  expect(status.begin('claude', qwen.id)).toBe(false)
  probe('unknown')
  expect(status.begin('claude', qwen.id)).toBeTypeOf('function')
})

it('isolates runners and allows an in-flight success to clear a failure', async () => {
  const status = new ModelAvailability()
  const first = status.begin('claude', qwen.id, 'https://a/')
  const second = status.begin('claude', inkling.id, 'https://a')
  if (!first || !second) throw Error('Expected two initial runs')
  first('model_unavailable')
  expect(status.begin('claude', inkling.id, 'https://a')).toBe(false)
  expect(status.begin('claude', qwen.id, 'https://b')).toBeTypeOf('function')
  expect(status.begin('claude', 'claude-sonnet-4-6', 'https://a')).toBeUndefined()
  expect(status.begin('codex', 'gpt-6-sol', 'https://a')).toBeUndefined()
  second('success')
  expect(await status.catalog([qwen, inkling], 'https://a')).toEqual([qwen, inkling])
})
