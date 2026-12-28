import { StringDecoder } from 'node:string_decoder'
import { isSafeRepoRelativePath } from '@voicechat/shared'
import { PAGE_BYTES, planScript } from '../git/planScripts.js'
import { gitBaseEnv } from '../git/scripts.js'
import type { GitRuntime } from '../git/workspaceService.js'
import { buildShellCommand } from '../util/shell.js'

export type PlanRuntime = Pick<GitRuntime, 'exec' | 'isOnline' | 'platformOf'>
export interface PlanLocation {
  agentId: string
  cwd: string
  planId: string
}

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i

export class PlanWorkspace {
  constructor(private readonly runtime: PlanRuntime) {}

  async open({ agentId, cwd, planId }: PlanLocation) {
    if (!uuid.test(planId)) throw new Error('Invalid plan UUID')
    if (!cwd || cwd.includes('\0')) throw new Error('Invalid working directory')
    const { runtime } = this

    async function run(operation: Parameters<typeof planScript>[1], env: Record<string, string> = {}) {
      if (!runtime.isOnline(agentId)) throw new Error('Plan machine is offline')
      if (runtime.platformOf(agentId) === 'win32') throw new Error('Plan worktrees do not support Windows')
      const chunks: Buffer[] = []
      for (let page = 0; ; page++) {
        const script = planScript(planId, operation, env, page)
        const command = buildShellCommand(script.script, cwd, { ...gitBaseEnv(), ...script.env })
        const result = await runtime.exec(agentId, command, 120_000)
        if (result.timedOut) throw new Error('Plan worktree command timed out')
        if (result.exitCode !== 0) throw new Error(result.output.trim() || 'Plan worktree command failed')
        const payload = /==PLAN==\r?\n([\w+/=]*)\r?\n==END==/.exec(result.output)
        if (!payload) throw new Error('Incomplete plan worktree output')
        const chunk = Buffer.from(payload[1], 'base64')
        chunks.push(chunk)
        if (chunk.length < PAGE_BYTES || (operation === 'diff' && page === 1)) break
      }
      return Buffer.concat(chunks)
    }

    const [root, directory, base, initialHead] = (await run('open')).toString().split('\0')
    let head = initialHead
    return {
      root,
      cwd: directory.replace(/\/$/, ''),
      base,
      get head() { return head },
      async commitStage({ stageId, title }: { stageId: string; title: string }) {
        const data = await run('commit', { VC_GIT_STAGE: stageId, VC_GIT_TITLE: title })
        if (!data.length) return
        const [commit, files, additions, deletions] = data.toString().split(' ')
        head = commit
        return { commit, files: Number(files), additions: Number(additions), deletions: Number(deletions) }
      },
      async history() { return (await run('history')).toString().split('\n').filter(Boolean) },
      async paths() { return (await run('paths')).toString().split('\0').filter(Boolean) },
      async reset(target = head) {
        if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(target)) throw Error('Invalid plan commit')
        await run('reset', { VC_PLAN_TARGET: target })
        head = target
      },
      async summary() {
        const records = (await run('summary')).toString().split('\0')
        const files = []
        for (let i = 0; i + 1 < records.length && files.length < 300; i += 2) {
          const [added, deleted, ...path] = records[i + 1].split('\t')
          const binary = added === '-'
          files.push({
            path: path.join('\t'), status: records[i], binary,
            additions: binary ? 0 : Number(added), deletions: binary ? 0 : Number(deleted)
          })
        }
        return { files, truncated: records.length > 601 }
      },
      async diff(path: string) {
        // LF is filename data in this NUL-delimited protocol. Validate every other path constraint.
        if (!isSafeRepoRelativePath(path.replace(/\n/g, '_'))) throw new Error('Unsafe repository path')
        const data = await run('diff', { VC_GIT_PATH: path })
        // Drop a partial UTF-8 character at the 200 KiB boundary.
        return new StringDecoder('utf8').write(data)
      },
      async withPreview<T>(check: (preview: { url: string; commit: string }) => Promise<T>) {
        const commit = head
        try {
          const url = (await run('preview', { VC_PLAN_TARGET: commit })).toString().trim()
          if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(url)) throw Error('Invalid plan preview URL')
          return await check({ url, commit })
        } finally {
          await run('stopPreview')
        }
      },
      async close() { await run('close') }
    }
  }
}
