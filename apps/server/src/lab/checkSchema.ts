import { z } from 'zod'

export const targetId = z.string().trim().min(1).max(240)
const word = z.string().min(1).max(400)
const rule = z.object({ contains: word, action: word, effect: z.enum(['allow', 'deny']) }).strict()
const record = z.record(z.string(), z.unknown())
const size = z.number().int().nonnegative()
const target = { itemId: targetId, dependencies: z.array(targetId).max(100).optional() }
const probe = z.discriminatedUnion('type', [
  z.object({ type: z.literal('tool_schema'), schema: record }).strict(),
  z.object({ type: z.literal('mcp'), server: z.enum(['history', 'remote', 'console']) }).strict(),
  z.object({ type: z.literal('permission'), agentId: word, expected: z.boolean() }).strict(),
  z.object({ type: z.literal('data'), maxBytes: size, maxAgeMs: size.optional() }).strict(),
  z.object({ type: z.literal('condition'), input: z.string().max(20000), contains: word, expected: z.boolean() }).strict(),
  z.object({ type: z.literal('conflict'), first: rule, second: rule }).strict()
])

export function studioChecks<T extends z.ZodType>(assertion: T) {
  return z.union([assertion,
    z.object({ kind: z.literal('technical'), ...target, probe }).strict(),
    z.object({ kind: z.literal('behavioral'), ...target, expected: z.union([assertion,
      z.object({ kind: z.literal('tool_parameters'), tool: word, parameters: record }).strict()
    ]) }).strict()
  ])
}
