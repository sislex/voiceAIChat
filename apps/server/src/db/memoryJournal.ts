import { randomUUID } from 'node:crypto'
import { constants, open, readFile, writeFile } from 'node:fs/promises'
import { z } from 'zod'

const deletion = z.object({ owner: z.string().min(1), id: z.string().min(1) })

/** The journal must survive replacement of the database by an older backup. */
export class MemoryJournal {
  constructor(private readonly path?: string, private readonly required = false) {}

  async append(owner: string, id: string) {
    if (!this.path) return
    const file = await open(this.path, constants.O_WRONLY | constants.O_APPEND)
    try {
      await file.writeFile(JSON.stringify({ owner, id }) + '\n')
      await file.sync()
    } finally {
      await file.close()
    }
  }

  async entries(expected: string | null) {
    if (!this.path) {
      if (expected) throw Error('Memory deletion journal required')
      return null
    }
    if (!expected && !this.required) {
      try {
        await writeFile(this.path, randomUUID() + '\n', { flag: 'wx', mode: 0o600, flush: true })
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      }
    }
    const data = await readFile(this.path, 'utf8')
    const [header, ...lines] = data.split('\n')
    const key = z.string().uuid().parse(header)
    if (expected && key !== expected) throw Error('Memory deletion journal mismatch')
    if (lines.pop() !== '') throw Error('Incomplete memory deletion journal')
    return { key, deletions: lines.map(line => deletion.parse(JSON.parse(line))) }
  }
}
