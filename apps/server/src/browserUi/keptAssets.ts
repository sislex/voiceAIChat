import { copyFile, mkdir, readdir, rename, rm, stat, utimes } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { dirname, join, relative } from 'node:path'

export const KEPT_ASSET_DAYS = 14

/**
 * Keeps the bundled lazy chunks of recent releases. A server update replaces the image and its `/assets`, while a tab
 * opened before it still asks for the former file names. Names carry a content hash, so releases share one directory;
 * a file is dropped two weeks after the last release that contained it.
 */
export async function keepBundledAssets(bundledDirectory: string, directory: string, now = Date.now()): Promise<void> {
  const source = join(bundledDirectory, 'assets')
  const files = async (root: string) => (await readdir(root, { withFileTypes: true, recursive: true }))
    .filter(entry => entry.isFile()).map(entry => relative(root, join(entry.parentPath, entry.name)))
  await mkdir(directory, { recursive: true })
  const time = new Date(now)
  for (const file of await files(source)) {
    const target = join(directory, file)
    if (!await stat(target).catch(() => null)) {
      await mkdir(dirname(target), { recursive: true })
      const temporary = `${target}.${randomUUID()}.tmp`
      await copyFile(join(source, file), temporary)
      await rename(temporary, target)
    }
    await utimes(target, time, time)
  }
  for (const file of await files(directory)) {
    const path = join(directory, file)
    if (now - (await stat(path)).mtimeMs > KEPT_ASSET_DAYS * 86_400_000) await rm(path, { force: true })
  }
}
