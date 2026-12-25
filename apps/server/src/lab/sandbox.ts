import { lstat, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export class UnsafeLabPath extends Error {}

/** Only this adapter writes the private tree. No tool can create a link or run a process in it. */
export class LabSandbox {
  private constructor(readonly root: string) {}
  static async create() {
    return new LabSandbox(await mkdtemp(join(tmpdir(), 'sislexa-lab-')))
  }

  private async file(path: unknown, create: boolean) {
    if (typeof path !== 'string' || /[\\:\0]/.test(path)) throw new UnsafeLabPath('Invalid sandbox path')
    const parts = path.split('/')
    if (parts.some(part => !part || part === '.' || part === '..')) throw new UnsafeLabPath('Invalid sandbox path')
    let file = this.root
    for (const [i, part] of parts.entries()) {
      file = join(file, part)
      const last = i === parts.length - 1
      if (create && !last) await mkdir(file).catch(error => {
        if (error.code !== 'EEXIST') throw error
      })
      const info = await lstat(file).catch(error => {
        if (create && last && error.code === 'ENOENT') return null
        throw error
      })
      if (info && (last ? !info.isFile() || info.nlink !== 1 : !info.isDirectory())) throw new UnsafeLabPath('Unsafe sandbox path')
    }
    return file
  }

  async call(name: string, args: Record<string, unknown>) {
    const file = await this.file(args.path, name === 'write')
    if (name === 'read') return readFile(file, 'utf8')
    if (name === 'grep') {
      const pattern = args.pattern
      if (typeof pattern !== 'string' || !pattern) throw Error('Invalid search')
      const limit = typeof args.maxMatches === 'number' ? Math.min(500, args.maxMatches) : 100
      return (await readFile(file, 'utf8')).split('\n')
        .flatMap((line, index) => line.includes(pattern) ? [String(index + 1) + ':' + line] : [])
        .slice(0, limit).join('\n')
    }
    let content = args.content
    if (name === 'edit') {
      const current = await readFile(file, 'utf8')
      const { oldString, newString, replaceAll } = args
      if (!oldString || typeof oldString !== 'string' || typeof newString !== 'string') throw Error('Invalid edit')
      const parts = current.split(oldString)
      if (parts.length < 2 || (!replaceAll && parts.length !== 2)) throw Error('Ambiguous edit')
      content = parts.join(newString)
    } else if (name !== 'write') throw Error('Unsupported tool')
    if (typeof content !== 'string') throw Error('Invalid file content')
    await writeFile(file, content, { mode: 0o600 })
    return { ok: true, sandbox: true }
  }

  async remove() {
    return rm(this.root, { recursive: true, force: true, maxRetries: 3 }).then(() => true, () => false)
  }
}
