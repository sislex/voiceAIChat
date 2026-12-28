import { readFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
import { z } from 'zod'
import type { UserStandCheckResult } from '@voicechat/shared'

/** The whole check: types and tests run at the same time and share this limit; the exec limit leaves time to answer. */
export const STAND_CHECK_LIMIT_MS = 150_000
export const STAND_CHECK_EXEC_MS = 170_000

/** The program travels in a variable, so nothing is installed on the machine; compressed for the Windows limit of 32 KB. */
const PROGRAM = gzipSync(readFileSync(new URL('./standCheck.cjs', import.meta.url))).toString('base64')

export const standCheckResultSchema = z.object({
  ok: z.boolean(), error: z.string().max(1000).optional(),
  files: z.array(z.string()).optional(), skipped: z.array(z.string()).optional(),
  runs: z.array(z.object({ check: z.enum(['types', 'tests']), dir: z.string(), status: z.enum(['ok', 'failed', 'none', 'no_tests', 'timeout']),
    seconds: z.number().optional(), total: z.number().int().optional(), failed: z.number().int().optional() }).strict()).optional(),
  errors: z.array(z.object({ path: z.string(), line: z.number().int(), column: z.number().int(), code: z.string(), message: z.string(), changed: z.boolean() }).strict()).optional(),
  failures: z.array(z.object({ path: z.string(), line: z.number().int().optional(), test: z.string(), message: z.string() }).strict()).optional(),
  more: z.number().int().optional()
}).strict()

export function standCheckScript(input: { checks?: string[]; files?: string[] }): { script: string; env: Record<string, string> } {
  return {
    env: { VC_CHECK_PROGRAM: PROGRAM, VC_CHECK_INPUT: JSON.stringify({ ...input, limitMs: STAND_CHECK_LIMIT_MS }) },
    script: `command -v node >/dev/null || exit 78\nnode -e 'eval(require("node:zlib").gunzipSync(Buffer.from(process.env.VC_CHECK_PROGRAM, "base64")).toString())'`
  }
}

/** The answer is encoded: output of the checked project cannot be taken for it. */
export function parseStandCheck(output: string): UserStandCheckResult | null {
  const body = /==VC:check==\r?\n([A-Za-z0-9+/=]+)\r?\n==VC:done==/.exec(output)?.[1]
  if (!body) return null
  try { return standCheckResultSchema.parse(JSON.parse(Buffer.from(body, 'base64').toString('utf8'))) } catch { return null }
}
