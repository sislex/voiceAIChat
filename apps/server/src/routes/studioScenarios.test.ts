import { randomUUID } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import { signToken } from '@sislexa/identity/server/users/accounts'
import { builtinOperatorMode, dispatcherPrompt, EMPTY_CAPABILITIES, executeStudioCart, type ScenarioLibrary,
  type StudioCartSession, type StudioItem, type StudioItemsPage } from '@voicechat/shared'
import { cartId, reviewId, templates } from '../studio/scenarios.js'
import { setupRestHarness } from './restHarness.js'

const h = setupRestHarness({ newId: randomUUID })
const items = '/api/studio/items'
const url = (id: string) => '/api/studio/scenarios/' + encodeURIComponent(id)
const post = (id: string, payload: object) => h.inj({ method: 'POST', url: url(id), payload })
async function get(id: string): Promise<ScenarioLibrary> {
  const response = await h.inj({ method: 'GET', url: url(id) })
  expect(response.statusCode).toBe(200)
  return response.json()
}
async function card(id: string) {
  const response = await h.inj({ method: 'GET', url: items + '/' + encodeURIComponent(id) })
  expect(response.statusCode).toBe(200)
  return (response.json() as StudioItem).scenario!
}

it('persists review favorites across requests, filters before pagination and isolates viewers', async () => {
  await h.db.identity.createUser('reader', 'password', 'developer')
  const headers = { authorization: 'Bearer ' + signToken({ name: 'reader', role: 'developer' }, h.SECRET) }
  const favorite = (value: boolean) => post(reviewId, { action: 'favorite', favorite: value })
  expect((await favorite(true)).statusCode).toBe(200)
  expect((await card(reviewId)).favorite).toBe(true)
  const list = async (other: boolean) => (await h.inj({ method: 'GET',
    url: items + '?scenarioView=favorites&pageSize=1', headers: other ? headers : {} })).json() as StudioItemsPage
  expect((await list(false)).items[0]?.id).toBe(reviewId)
  expect((await list(true)).total).toBe(0)
  expect((await favorite(false)).statusCode).toBe(200)
  expect((await list(false)).total).toBe(0)
})

it('protects drafts and links examples, recorded messages, checks and personal variants', async () => {
  const example = (await get(reviewId)).examples[0]!
  const { revision, id: exampleId } = example
  const draft = (currentDraft: string) => post(reviewId, { action: 'draft', exampleId, currentDraft })
  expect((await draft('unsent')).statusCode).toBe(409)
  expect((await draft('')).json()).toEqual({ draft: example.input })
  const marker = 'studio' + randomUUID().replaceAll('-', '')
  const chat = await h.db.chat.createConversation(h.U, marker)
  await h.db.chat.addMessage(h.U, chat.id, 'u0', example.input, '10:00')
  const answer = await h.db.chat.addMessage(h.U, chat.id, 'ai', 'Expected 2500', '10:01')
  const run = { action: 'run', mode: 'check', revision, exampleId, evidence: { conversationId: chat.id, marker } }
  const result = await post(reviewId, run)
  expect(result.json()).toMatchObject({ passed: true, messageId: answer.id, exampleId })
  const fromRunId = result.json().id
  const saved = await post(reviewId, { action: 'save', fromRunId, revision, input: 'Another example' })
  expect(saved.json()).toMatchObject({ source: 'personal', expected: example.expected, fromRunId })
  expect((await post(reviewId, { ...run, exampleId: saved.json().id })).statusCode).toBe(409)
  const history = await get(reviewId)
  expect(history.examples[1]).toEqual(saved.json())
  expect(history.runs[0]).toMatchObject({ example, id: fromRunId })
  expect((await card(reviewId)).mine).toBe(true)
  await h.db.identity.createUser('reader', 'password', 'developer')
  const headers = { authorization: 'Bearer ' + signToken({ name: 'reader', role: 'developer' }, h.SECRET) }
  expect((await h.inj({ method: 'POST', url: url(reviewId), headers, payload: run })).statusCode).toBe(404)
})

it('checks mode access before private data and rejects obsolete revisions', async () => {
  const mode = { ...builtinOperatorMode(100), builtin: false, id: 'private', createdBy: h.U,
    assistantMode: 'workspace' as const, grants: [], capabilities: { ...EMPTY_CAPABILITIES,
      scenarios: [templates[reviewId]!] } }
  await h.db.settings.saveSharedMode(mode, null)
  const id = 'scenario:mode:private:review'
  const prompt = async () => dispatcherPrompt((await h.db.settings.getSharedMode(mode.id))!.capabilities!, 'Review the code')
  const baseline = await prompt()
  const { revision } = await card(id)
  const saved = await post(id, { action: 'save', revision, checks: [{ kind: 'contains', values: ['2500'] }] })
  const marker = 'studio' + randomUUID().replaceAll('-', '')
  const chat = await h.db.chat.createConversation(h.U, marker)
  await h.db.chat.addMessage(h.U, chat.id, 'u0', saved.json().input, '10:00')
  await h.db.chat.addMessage(h.U, chat.id, 'ai', '2500', '10:01')
  const run = await post(id, { action: 'run', mode: 'check', revision, exampleId: saved.json().id,
    evidence: { conversationId: chat.id, marker } })
  expect(run.json().passed).toBe(true)
  expect((await card(id)).latest?.id).toBe(run.json().id)
  expect(await prompt()).toEqual(baseline)
  await h.db.identity.createUser('reader', 'password', 'developer')
  const headers = { authorization: 'Bearer ' + signToken({ name: 'reader', role: 'developer' }, h.SECRET) }
  expect((await h.inj({ method: 'GET', url: url(id), headers })).statusCode).toBe(404)
  await h.db.settings.saveSharedMode({ ...mode, version: mode.version + 1 }, mode.version)
  expect((await post(id, { action: 'save', revision })).statusCode).toBe(409)
  expect((await card(id)).latest).toBeNull()
  expect((await get(id)).runs[0]?.id).toBe(run.json().id)
})

function cart(broken: boolean, dispose: () => Promise<void>): StudioCartSession {
  let quantities: Record<string, number> = {}
  let storage = '{}'
  const prices: Record<string, number> = {}
  return {
    async perform({ action, product, quantity, unitCents }) {
      if (action === 'add') {
        prices[product!] = unitCents!
        quantities[product!] = 1
      }
      if (action === 'quantity') quantities[product!] = quantity!
      if (action === 'remove') delete quantities[product!]
      if (action === 'clear') quantities = {}
      if (action === 'reload') quantities = JSON.parse(storage)
      storage = JSON.stringify(quantities)
    },
    async read() {
      const total = Object.entries(quantities).reduce((sum, [key, count]) => sum + prices[key]! * count, 0)
      return { quantities, totalCents: broken && total === 2675 ? 2674 : total }
    },
    dispose
  }
}

it.each(['show', 'check'])('runs isolated cart actions and catches a one-cent defect in %s', async mode => {
  const data = await get(cartId)
  const example = data.examples[0]!
  const dispose = vi.fn(async () => {})
  const present = vi.fn(async () => {})
  for (const broken of [false, true]) {
    const observations = await executeStudioCart(data.cart!, async () => cart(broken, dispose),
      mode === 'show' ? present : undefined)
    const result = await post(cartId, { action: 'run', exampleId: example.id, revision: example.revision,
      mode, evidence: { observations } })
    expect(result.json().passed).toBe(!broken)
    expect(result.json().results.map((r: { kind: string }) => r.kind))
      .toEqual(['add', 'quantity', 'add', 'reload', 'remove', 'clear', 'reload'])
    expect(result.json().results[3].detail).toBe(broken ? 'totalCents' : '')
    expect((await card(cartId)).latest?.id).toBe(result.json().id)
  }
  expect((await card(cartId)).warning).toBe('failed_check')
  expect(dispose).toHaveBeenCalledTimes(2)
  expect(present).toHaveBeenCalledTimes(mode === 'show' ? 14 : 0)
  await expect(executeStudioCart(data.cart!, async () => cart(false, dispose),
    async () => { throw Error('stop') })).rejects.toThrow('stop')
  expect(dispose).toHaveBeenCalledTimes(3)
})
