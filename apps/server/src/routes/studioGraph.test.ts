import { expect, it, vi } from 'vitest'
import {
  STUDIO_GRAPH_RUN, type STUDIO_GRAPH_PROGRAMS, type LlmClient,
  type StudioGraphSchema, type StudioGraphRequest, type StudioGraphNode
} from '@voicechat/shared'
import { setupRestHarness } from './restHarness.js'

const send = vi.fn<LlmClient['send']>((_, handlers) => {
  handlers.onDone('{"catalog":"Tea"}')
  return { cancel() {} }
})
const harness = setupRestHarness({ claude: { send } })
const run = (payload: object) => harness.inj({ method: 'POST', url: STUDIO_GRAPH_RUN, payload })
type Fields = Record<string, StudioGraphSchema['properties'][string]['type']>
const schema = (fields: Fields): StudioGraphSchema => ({
  type: 'object', additionalProperties: false, required: Object.keys(fields),
  properties: Object.fromEntries(Object.entries(fields).map(([k, type]) => [k, { type }]))
})
const node = (id: string, tool: typeof STUDIO_GRAPH_PROGRAMS[number], dependsOn: string[],
  inputs: StudioGraphNode['inputs'], fields: Fields, out = fields): StudioGraphNode => ({
  id, goal: id, done: 'All fields present', dependsOn, executor: { kind: 'program', tool },
  inputs, inputSchema: schema(fields), outputSchema: schema(out), writes: Object.keys(out),
  budget: { maxBytes: 4096, timeoutMs: 5000 }
})
const shop: Fields = { catalog: 'string', cart: 'number' }
const plan: StudioGraphRequest = { parallelism: 2, nodes: [
  node('products', 'copy', [], { catalog: { value: 'Tea' } }, { catalog: 'string' }),
  node('basket', 'copy', [], { cart: { value: 2 } }, { cart: 'number' }),
  node('build', 'merge', ['products', 'basket'], { a: { from: 'products' }, b: { from: 'basket' } },
    { a: 'object', b: 'object' }, shop),
  node('verify', 'check', ['build'], {
    cart: { from: 'build', field: 'cart' }, catalog: { from: 'build', field: 'catalog' }
  }, shop, { ok: 'boolean' })
] }
const model = { kind: 'model', provider: 'claude', model: 'haiku' } as const

it('rejects unknown programs, cycles and inaccessible pins before any model call', async () => {
  const request = structuredClone(plan)
  const [a, b] = request.nodes
  a!.executor = model
  b!.dependsOn = ['verify']
  expect((await run(request)).statusCode).toBe(422)
  b!.dependsOn = []
  b!.parent = 'build'
  expect((await run(request)).statusCode).toBe(422)
  delete b!.parent
  expect((await run({ ...request, nodes: [a, { ...b, executor: { kind: 'program', tool: 'unknown' } }] })).statusCode).toBe(422)
  b!.items = [{ id: 'missing', version: 'v1' }]
  expect((await run(request)).statusCode).toBe(409)
  expect(send).not.toHaveBeenCalled()
})

it.each(['claude-haiku-5-5', 'haiku'])('dispatches %s as the pinned catalog ID', async name => {
  const request = structuredClone(plan)
  request.nodes[0]!.executor = { ...model, model: name }
  const response = await run(request)
  expect(response.statusCode).toBe(200)
  expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ model: 'claude-haiku-5-5' }), expect.anything())
  expect(response.json().steps[3].output).toEqual({ ok: true })
})

it.each([
  ['claude', 'haiku-invalid', 'unknown_model'],
  ['codex', 'gpt-6', 'ambiguous_model']
] as const)('rejects %s name %s before starting either branch', async (provider, name, error) => {
  send.mockClear()
  const request = structuredClone(plan)
  request.nodes[0]!.executor = model
  request.nodes[1]!.executor = { kind: 'model', provider, model: name }
  const response = await run(request)
  expect(response.statusCode).toBe(422)
  expect(response.json()).toMatchObject({ error, nodeId: 'basket', model: name, choices: expect.any(Array) })
  expect(send).not.toHaveBeenCalled()
})

it.each([['haiku', 'claude-haiku-5-5'], ['claude-haiku-5-5', 'haiku']])(
  'enforces a denial of %s when requesting %s', async (modelId, name) => {
    send.mockClear()
    vi.spyOn(harness.db.identity, 'getUserLlmAccess').mockResolvedValueOnce([{ provider: 'claude', modelId }])
    const request = structuredClone(plan)
    request.nodes[0]!.executor = { ...model, model: name }
    const response = await run(request)
    expect(response.statusCode).toBe(403)
    expect(response.json()).toEqual({ error: 'model_unavailable' })
    expect(send).not.toHaveBeenCalled()
  })

it('blocks descendants on malformed results, missing input, denied writes and exhausted budgets', async () => {
  const request = structuredClone(plan)
  const first = request.nodes[0]!
  first.outputSchema = schema({ catalog: 'number' })
  const failed = (await run(request)).json()
  expect(failed.steps[0].error).toBe('invalid_output')
  expect(failed.steps[1].status).toBe('completed')
  expect(failed.steps.slice(2)).toEqual([{ id: 'build', status: 'blocked' }, { id: 'verify', status: 'blocked' }])
  first.outputSchema = first.inputSchema
  first.writes = []
  expect((await run(request)).statusCode).toBe(422)
  first.writes = ['catalog']
  first.budget.maxBytes = 2
  expect((await run(request)).json().steps[0].error).toBe('budget_exceeded')
  first.inputs = {}
  expect((await run(request)).json().steps[0].error).toBe('invalid_input')
})

it('joins both branches before checking the assembled shop and respects the cap', async () => {
  const response = await run(plan)
  expect(response.statusCode).toBe(200)
  const { steps, peakParallelism } = response.json()
  expect(peakParallelism).toBe(2)
  expect(steps[1].start).toBeLessThan(steps[0].finish)
  expect(steps[2].start).toBeGreaterThan(Math.max(steps[0].finish, steps[1].finish))
  expect(steps[2].output).toEqual({ catalog: 'Tea', cart: 2 })
  expect(steps[3].start).toBeGreaterThan(steps[2].finish)
  expect(steps[3].output).toEqual({ ok: true })
  expect((await run({ ...plan, parallelism: 1 })).json().peakParallelism).toBe(1)
})

it('keeps conflicting writes isolated and withholds the merged result', async () => {
  const request = structuredClone(plan)
  request.nodes[1] = node('basket', 'copy', [], { catalog: { value: 'Coffee' } }, { catalog: 'string' })
  const { steps } = (await run(request)).json()
  expect(steps[0].output.catalog).toBe('Tea')
  expect(steps[1].output.catalog).toBe('Coffee')
  expect(steps[2]).toMatchObject({ error: 'merge_conflict', conflicts: [{ key: 'catalog', writers: ['products', 'basket'] }] })
  expect(steps[2].output).toBeUndefined()
  expect(steps[3].start).toBeUndefined()
})

it('cancels a stalled model and lets an independent branch finish', async () => {
  const request = structuredClone(plan)
  request.nodes[0]!.executor = model
  request.nodes[0]!.budget.timeoutMs = 20
  const cancel = vi.fn()
  send.mockImplementationOnce(() => ({ cancel }))
  const { steps } = (await run(request)).json()
  expect(cancel).toHaveBeenCalledOnce()
  expect(steps[0].error).toBe('timeout')
  expect(steps[1].status).toBe('completed')
  expect(steps[2].status).toBe('blocked')
})

it('validates model output before handing it to a program', async () => {
  const request = structuredClone(plan)
  request.nodes[0]!.executor = model
  send.mockImplementationOnce((_, handlers) => {
    handlers.onDone('{}')
    return { cancel() {} }
  })
  expect((await run(request)).json().steps[0].error).toBe('invalid_output')
  expect((await run(request)).json().steps[3].output).toEqual({ ok: true })
  expect(send).toHaveBeenCalledWith(expect.objectContaining({ textOnly: true, executionDisabled: true }), expect.anything())
})
