import type { MachinesService } from '../machines/service.js'

/** `host/account` of a Git URL (`https://github.com/sislex/core.git` → `github.com/sislex`), or null. */
export function repositoryAccount(url: string | null | undefined): string | null {
  const match = /^(?:(?:https?|ssh|git):\/\/(?:[^@/\s]+@)?([^/:\s]+)(?::\d+)?\/|(?:[^@/\s]+@)([^/:\s]+):)([^/\s]+)\/[^/\s]+(?:\/[^\s]*)?$/i.exec(url?.trim() ?? '')
  return match ? `${match[1] ?? match[2]}/${match[3]}`.toLowerCase() : null
}

const quote = (text: string): string => `'${text.replace(/'/g, "'\\''")}'`

/**
 * True when an absolute path on the machine lies in a Git checkout whose `origin` belongs to `account`.
 * The machine answers, not the model: the nearest existing folder must be inside a work tree, so `.git`
 * itself is refused, and a symbolic link is refused because it may lead out of the checkout.
 */
export async function inProjectCheckout(
  registry: Pick<MachinesService, 'exec'>, agentId: string, path: string, account: string
): Promise<boolean> {
  const parts = path.split(/[\\/]+/)
  if (!/^(?:[A-Za-z]:[\\/]|\/)/.test(path) || /[\0\r\n]/.test(path) || parts.includes('..') ||
      parts.some(part => part.toLowerCase() === '.git')) return false
  const command = `p=${quote(path.replace(/\\/g, '/'))}; if [ -L "$p" ]; then exit 1; fi; ` +
    'while [ ! -d "$p" ]; do n=$(dirname "$p"); if [ "$n" = "$p" ]; then exit 1; fi; p=$n; done; ' +
    'cd "$p" && [ "$(git rev-parse --is-inside-work-tree)" = true ] && git config --get remote.origin.url'
  const result = await registry.exec(agentId, command, 15_000)
  if (result.exitCode !== 0 || result.timedOut) return false
  return repositoryAccount(result.output.trim().split(/\r?\n/).at(-1)) === account
}
