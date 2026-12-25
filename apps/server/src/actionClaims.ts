import type { ActionClass, ActionClaim, ClaimCheck, TurnStage } from '@voicechat/shared'

export type ClaimTool = Pick<TurnStage, 'toolName' | 'stageId' | 'status' | 'errorReason'> & {
  args?: string
  incomplete?: boolean
}

const verbs: Record<ActionClass, string[]> = {
  create: ['добавил', 'создал', 'написал', 'added', 'created', 'wrote'],
  update: ['обновил', 'исправил', 'изменил', 'сохранил', 'отредактировал', 'записал', 'updated', 'fixed', 'changed', 'saved', 'edited', 'patched'],
  delete: ['удалил', 'убрал', 'deleted', 'removed'],
  send: ['отправил', 'выслал', 'послал', 'sent', 'emailed'],
  release: ['выпустил', 'опубликовал', 'развернул', 'released', 'published', 'deployed'],
  run: ['запустил', 'выполнил', 'ran', 'started', 'launched', 'executed']
}

const classes = new Map<string, ActionClass>()
for (const key of Object.keys(verbs) as ActionClass[]) {
  for (const verb of verbs[key]) {
    for (const suffix of verb.endsWith('л') ? ['', 'а', 'и', 'о'] : ['']) classes.set(verb + suffix, key)
  }
}

const fileWrite = /(?:^|_)(?:write|edit|multiedit|apply_patch|apply_changes|write_file|edit_file|replace_file)(?:_|$)/
const shell = /(?:^|_)(?:bash|shell|exec_command|run_command|command_execution|powershell|shell_command)$/
const tools: Record<ActionClass, RegExp[]> = {
  create: [fileWrite, /(?:^|_)(?:create|add|insert|append)(?:_|$)/],
  update: [fileWrite, /(?:^|_)(?:update|modify|patch|save|set|fix)(?:_|$)/],
  delete: [/(?:^|_)(?:delete|remove|unlink)(?:_|$)/],
  send: [/(?:^|_)(?:send|email|post_message)(?:_|$)/],
  release: [/(?:^|_)(?:release|publish|deploy)(?:_|$)/],
  run: [shell, /(?:^|_)(?:run|start|launch|execute|exec)(?:_|$)/]
}

// A successful read-only shell command cannot prove a mutation.
const commands: Partial<Record<ActionClass, RegExp>> = {
  create: /^(?:touch|mkdir|cp|tee|install|git add)\s|^(?:echo|printf|cat)\b.*>/,
  update: /^(?:sed -i|patch|apply_patch|tee|mv|cp)\s|^(?:echo|printf|cat)\b.*>/,
  delete: /^(?:rm|rmdir|unlink|git rm)\s/,
  release: /^(?:gh release create|npm publish|make deploy)\b/,
  send: /^(?:mail|sendmail)\s/
}

export function matchesTool(call: ClaimTool, kind: ActionClass) {
  const name = (call.toolName ?? '').replace(/^mcp__.*?__|^.*:/i, '')
    .replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase().replace(/[.-]/g, '_')
  if (/(?:^|_)(?:get|list|read|search|preview|check|dry_run)(?:_|$)/.test(name)) return false
  if (shell.test(name)) {
    if (kind === 'run') return true
    let cmd = call.args ?? ''
    try { cmd = String(JSON.parse(cmd)?.command ?? cmd) } catch { /* Plain command. */ }
    return commands[kind]?.test(cmd.trim()) ?? false
  }
  return tools[kind].some(pattern => pattern.test(name))
}

function hasObject(args: string, object: string): boolean {
  const target = object.replace(/^#|^\.\//, '')
  // A file mentioned inside the replacement text is not the edited path.
  if (args.trimStart().startsWith('{')) {
    try {
      const input = JSON.parse(args)
      const path = input.path ?? input.file_path ?? input.filePath ?? input.filename
      if (typeof path === 'string' && target.includes('.')) {
        return path === target || path.endsWith('/' + target)
      }
      args = JSON.stringify(input, (key, value) =>
        /^(content|body|text|old_string|new_string|description|find|replace)$/i.test(key) ? undefined : value)
    } catch { return false }
  }
  return args.split(/[^\p{L}\p{N}_.\/-]+/u).some(value =>
    value === target || (target.includes('.') && value.endsWith('/' + target)))
}

const objects = /(?<![\p{L}\p{N}_/.-])(?:[\p{L}\p{N}_/-]+(?:\.[\p{L}\p{N}_-]+)+|#\d+|[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}|[\p{L}]+-\d+|(?:id|№|ticket|issue|pr|задачу|заказ)\s*[:=]?\s*([\w-]{0,80}\d[\w-]*)|id\s*[:=]\s*([\w-]+)|\x60([^\x60\s]+)\x60)/giu
const excluded = /(?:^|\s)(?:не|никогда не|если|если бы|not|never|haven't|hasn't|would|could|should|if)(?:\s+[\p{L}']+){0,3}\s*$/iu

export function checkActionClaims(answer: string, calls: readonly ClaimTool[]): { claimCheck: ClaimCheck; claims: ActionClaim[] } {
  const claims: ActionClaim[] = []
  // Bound work on generated logs and repetitive replies. Never pass a partial scan.
  if (answer.length > 512 * 1024) return { claimCheck: 'unconfirmed', claims }
  for (const line of answer.replace(/\x60{3}[\s\S]*?\x60{3}/g, '').split(/[!;\n]|[.](?=\s|$)/)) {
    if (line.trimStart().startsWith('>') || line.trimEnd().endsWith('?')) continue
    const hits = [...line.matchAll(/[\p{L}\p{N}_]+/gu)].filter(hit => classes.has(hit[0].toLowerCase()))
    for (const [i, hit] of hits.entries()) {
      const start = hit.index!
      const tail = line.slice(start + hit[0].length, hits[i + 1]?.index)
      if (excluded.test(line.slice(Math.max(0, start - 60), start)) || /^\s+бы(?:\s|$)/iu.test(tail)) continue
      const actionClass = classes.get(hit[0].toLowerCase())!
      const targets = [...tail.matchAll(objects)].map(m => m[1] ?? m[2] ?? m[3] ?? m[0])
      if (!targets.length && i === 0) {
        const before = line.slice(0, start).trimEnd()
        const previous = [...before.matchAll(objects)].at(-1)
        if (previous && before.endsWith(previous[0])) targets.push(previous[1] ?? previous[2] ?? previous[3] ?? previous[0])
      }
      const candidates = calls.filter(call => matchesTool(call, actionClass))
      for (const target of targets.length ? targets : ['']) {
        if (claims.length >= 128) return { claims, claimCheck: claims.some(c => c.verdict === 'failed') ? 'failed' : 'unconfirmed' }
        const eligible = tail.includes('<hidden>') ? [] : target ? candidates.filter(c => c.args && hasObject(c.args, target)) : candidates
        const success = eligible.find(c => c.status === 'completed' && !c.errorReason && !c.incomplete)
        const failed = eligible.find(c => c.status !== 'completed' || c.errorReason)
        const call = success ?? failed ?? eligible[0]
        claims.push({
          text: (hit[0] + (target ? ' ' + target : '')).slice(0, 180), actionClass,
          verdict: success ? 'confirmed' : failed ? 'failed' : 'unconfirmed',
          ...(call ? { stageId: call.stageId } : {}),
          ...(target && call ? { matchedObject: true } : {})
        })
      }
    }
  }
  const claimCheck = claims.some(c => c.verdict === 'failed') ? 'failed'
    : claims.some(c => c.verdict === 'unconfirmed') ? 'unconfirmed' : claims.length ? 'confirmed' : 'none'
  return { claimCheck, claims }
}
