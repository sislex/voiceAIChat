import { readFileSync } from 'node:fs'
import { gunzipSync, gzipSync } from 'node:zlib'
import { z } from 'zod'

/** One command on the machine of a stand; `task` limits the search to the repositories it names. */
export type StandCodeInput =
  | { op: 'map'; task: string }
  | { op: 'look'; task: string; files: string[]; patterns: string[] }
  | { op: 'cut'; task: string; places: Array<{ path: string; from: number; to: number }>; texts: string[]; missing: string[] }
  | { op: 'fetch'; task: string; asks: string[] }
  /** `code` is the text the edit replaced. */
  | { op: 'tests'; task: string; files: string[]; code: string }
  /** Remembers the files of a change under a key; `since` returns what others changed in them after that. */
  | { op: 'mark'; key: string; files: string[] }
  | { op: 'since'; key: string }
  /** Remembers the files of every repository as they are now, so the request of this turn can be repeated on them. */
  | { op: 'keep'; turn: string }
  /** A separate folder with the files of a turn, named by `id`; `drop` removes it. */
  | { op: 'copy'; turn: string; id: string }
  | { op: 'drop'; id: string }
  /** What changed since the files of `turn`, up to those of `until` or up to now. */
  | { op: 'changes'; turn: string; until?: string }
  | { op: 'errors'; task: string; errors: Array<{ path: string; line?: number }> }
  | { op: 'apply'; edits: CodeEdit[] }
export interface CodeEdit { path: string; find: string; put: string
  /** Replaces every occurrence; without it a fragment found twice is refused. */
  all?: boolean }

const editSchema = z.object({ path: z.string(), find: z.string(), put: z.string(), all: z.boolean().optional() })
const resultSchema = z.object({
  error: z.string().optional(), hits: z.string().optional(), tree: z.string().optional(), text: z.string().optional(),
  files: z.array(z.string()).optional(), dropped: z.array(z.string()).optional(),
  folder: z.string().optional(), cut: z.boolean().optional(),
  changes: z.array(z.object({ path: z.string(), status: z.string(), added: z.number(), removed: z.number() })).optional(),
  done: z.array(z.string()).optional(), created: z.array(z.string()).optional(), bad: z.array(editSchema.extend({ why: z.string() })).optional()
}).strict()
export type StandCodeResult = z.infer<typeof resultSchema>

export const STAND_CODE_EXEC_MS = 60_000
const PROGRAM = gzipSync(readFileSync(new URL('./standCode.cjs', import.meta.url))).toString('base64')

export function standCodeScript(input: StandCodeInput): { script: string; env: Record<string, string> } {
  return {
    env: { VC_CODE_PROGRAM: PROGRAM, VC_CODE_INPUT: gzipSync(JSON.stringify(input)).toString('base64') },
    script: `command -v node >/dev/null || exit 78\nnode -e 'eval(require("node:zlib").gunzipSync(Buffer.from(process.env.VC_CODE_PROGRAM, "base64")).toString())'`
  }
}

export function parseStandCode(output: string): StandCodeResult | null {
  const body = /==VC:code==\r?\n([A-Za-z0-9+/=]+)\r?\n==VC:done==/.exec(output)?.[1]
  if (!body) return null
  try { return resultSchema.parse(JSON.parse(gunzipSync(Buffer.from(body, 'base64')).toString('utf8'))) } catch { return null }
}
