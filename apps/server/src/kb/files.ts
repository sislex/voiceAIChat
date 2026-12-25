import { existsSync, lstatSync, readFileSync, readdirSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import type { KbFiles } from '../../../../packages/knowledge/src/ports.js'
export function listMarkdown(root: string): string[] {
  if (!existsSync(root)) return []
  const out: string[] = []
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory() && !['log', 'fragments', 'reviews'].includes(entry.name)) walk(path)
      else if (entry.isFile() && entry.name.endsWith('.md') && entry.name !== 'README.md') out.push(path)
    }
  }
  walk(root); return out.sort()
}

// Keep the topic ID and source path stable before and after the integrator folds fragments.
function read(path: string): string {
  let text = readFileSync(path, 'utf8')
  const root = join(dirname(path), 'fragments')
  const dir = join(root, basename(path))
  if (!lstatSync(root, { throwIfNoEntry: false })?.isDirectory() ||
      !lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) return text
  const names = readdirSync(dir, { withFileTypes: true })
    .filter(entry => entry.isFile() && entry.name.endsWith('.md')).map(entry => entry.name).sort()
  for (const name of names) {
    const body = readFileSync(join(dir, name), 'utf8')
    text += (text.endsWith('\n') ? '\n' : '\n\n') + body + (body.endsWith('\n') ? '' : '\n')
  }
  return text
}

export const kbFiles: KbFiles = { exists: existsSync, read, listMarkdown }
