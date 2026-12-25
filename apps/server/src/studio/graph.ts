import { setImmediate } from 'node:timers/promises'
import { Ajv } from 'ajv'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import {
  STUDIO_GRAPH_PROGRAMS, type StudioGraphNode, type StudioGraphRequest,
  type StudioGraphRun, type StudioGraphStep
} from '@voicechat/shared'

const key = z.string().regex(/^[A-Za-z][\w-]{0,63}$/).refine(k => !(k in Object.prototype))
const keys = z.array(key).max(32).refine(a => new Set(a).size === a.length)
const text = z.string().trim().min(1).max(4000)
const property = z.object({ type: z.enum(['string', 'number', 'integer', 'boolean', 'object', 'array']) }).strict()
const schema = z.object({
  type: z.literal('object'), properties: z.record(key, property),
  required: keys, additionalProperties: z.literal(false)
}).strict().refine(s => Object.keys(s.properties).length <= 32 && s.required.every(k => k in s.properties))
const source = z.union([
  z.object({ value: z.unknown() }).strict().refine(v => v.value !== undefined),
  z.object({ from: key, field: key.optional() }).strict()
])
const node = z.object({
  id: key, goal: text, parent: key.optional(), dependsOn: keys,
  executor: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('program'), tool: z.enum(STUDIO_GRAPH_PROGRAMS) }).strict(),
    z.object({ kind: z.literal('model'), provider: z.enum(['claude', 'codex']), model: text }).strict()
  ]),
  items: z.array(z.object({ id: text, version: text }).strict()).max(16).optional(),
  systemMessage: text.optional(), done: text, inputSchema: schema, outputSchema: schema,
  inputs: z.record(key, source), writes: keys,
  budget: z.object({ maxBytes: z.number().int().min(1).max(65536), timeoutMs: z.number().int().min(1).max(60000) }).strict()
}).strict()

export const graphRequest = z.object({
  parallelism: z.number().int().min(1).max(8), nodes: z.array(node).min(1).max(32)
}).strict()

export function planError({ nodes }: StudioGraphRequest) {
  const byId = new Map(nodes.map(n => [n.id, n]))
  if (byId.size !== nodes.length) return 'duplicate_node'
  const visiting = new Set<string>()
  const visited = new Set<string>()
  function visit(id: string): boolean {
    if (visited.has(id)) return true
    const n = byId.get(id)
    if (!n || visiting.has(id)) return false
    visiting.add(id)
    if (n.parent && !visit(n.parent) || !n.dependsOn.every(visit)) return false
    visiting.delete(id)
    visited.add(id)
    return true
  }
  for (const n of nodes) {
    if (!visit(n.id)) return 'invalid_dependency'
    if (n.outputSchema.required.some(k => !n.writes.includes(k))) return 'write_denied'
    for (const [name, binding] of Object.entries(n.inputs)) {
      if (!(name in n.inputSchema.properties)) return 'unknown_parameter'
      if ('from' in binding && (!n.dependsOn.includes(binding.from) ||
          binding.field && !(binding.field in byId.get(binding.from)!.outputSchema.properties))) return 'invalid_source'
    }
    if (n.executor.kind === 'program' && n.executor.tool === 'merge') {
      const sources = Object.values(n.inputs)
      if (sources.length < 2 || !n.dependsOn.every(id =>
        sources.some(b => 'from' in b && b.from === id && !b.field)) ||
        sources.length !== n.dependsOn.length) return 'invalid_merge'
    }
  }
}

type Data = Record<string, unknown>
type ModelCall = (node: StudioGraphNode, input: Data, signal: AbortSignal) => Promise<unknown>

function merge(n: StudioGraphNode, input: Data, step: StudioGraphStep) {
  const output: Data = Object.create(null)
  const writers = new Map<string, string[]>()
  const conflicts = new Set<string>()
  for (const [name, source] of Object.entries(n.inputs)) {
    if (!('from' in source)) throw Error('invalid_merge')
    for (const [field, value] of Object.entries(input[name] as Data)) {
      const ids = writers.get(field) ?? []
      if (ids.length && !isDeepStrictEqual(output[field], value)) conflicts.add(field)
      ids.push(source.from)
      writers.set(field, ids)
      output[field] = value
    }
  }
  if (conflicts.size) {
    step.conflicts = [...conflicts].map(key => ({ key, writers: writers.get(key)! }))
    throw Error('merge_conflict')
  }
  return output
}

const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value))

export async function runGraph(plan: StudioGraphRequest, call: ModelCall): Promise<StudioGraphRun> {
  // Compile only the closed schema subset, with a request-local cache.
  const ajv = new Ajv({ ownProperties: true })
  const results = new Map<string, StudioGraphStep>()
  const running = new Map<string, Promise<void>>()
  const pending = new Set(plan.nodes)
  let sequence = 0
  let peakParallelism = 0

  async function execute(n: StudioGraphNode, step: StudioGraphStep) {
    const input: Data = {}
    for (const [name, source] of Object.entries(n.inputs)) {
      if ('value' in source) input[name] = source.value
      else {
        const output = results.get(source.from)!.output!
        if (source.field && !Object.hasOwn(output, source.field)) throw Error('missing_field')
        input[name] = source.field ? output[source.field] : output
      }
    }
    const { maxBytes, timeoutMs } = n.budget
    if (bytes(input) > maxBytes) throw Error('budget_exceeded')
    if (!ajv.validate(n.inputSchema, input)) throw Error('invalid_input')
    const validate = ajv.compile<Data>(n.outputSchema)
    step.start = ++sequence
    const signal = AbortSignal.timeout(timeoutMs)
    let output: unknown
    if (n.executor.kind === 'model') {
      output = await call(n, structuredClone(input), signal).catch(() => {
        throw Error(signal.aborted ? 'timeout' : 'model_failed')
      })
    } else {
      await setImmediate()
      switch (n.executor.tool) {
        case 'copy': output = input; break
        case 'merge': output = merge(n, input, step); break
        case 'check': output = { ok: true }; break
      }
    }
    if (signal.aborted) throw Error('timeout')
    if (!validate(output)) throw Error('invalid_output')
    if (Object.keys(output).some(k => !n.writes.includes(k))) throw Error('write_denied')
    if (bytes(output) > maxBytes) throw Error('budget_exceeded')
    step.output = output
    step.status = 'completed'
  }

  for (const n of plan.nodes) results.set(n.id, { id: n.id, status: 'blocked' })
  while (pending.size || running.size) {
    for (const n of pending) {
      if (running.size >= plan.parallelism) break
      if (!n.dependsOn.every(id => results.get(id)?.status === 'completed' && !running.has(id))) continue
      pending.delete(n)
      const step = results.get(n.id)!
      running.set(n.id, execute(n, step).catch(error => {
        step.status = 'failed'
        step.error = error.message
      }).finally(() => {
        step.finish = ++sequence
        running.delete(n.id)
      }))
      peakParallelism = Math.max(peakParallelism, running.size)
    }
    if (!running.size) break
    await Promise.race(running.values())
  }
  return { plan, steps: [...results.values()], peakParallelism }
}
