import type { StudioAttempt, StudioLearningSummary, StudioOrigin, TurnSnapshot } from '@voicechat/shared'

function webOrigins(args: string, result: string) {
  const origins = new Set<string>()
  for (const match of (args + ' ' + result).matchAll(/https?:\/\/[^\s"'<>\\]+/gi)) {
    try { origins.add(new URL(match[0]).origin) } catch { /* Partial URL in a clipped log. */ }
  }
  return origins
}

// Keep the full input lineage even when only a short extract is displayed.
// No text in this projection can select a permission, instruction or draft.
export function learningSummary(ref: StudioAttempt, snapshot: TurnSnapshot): StudioLearningSummary {
  const { before, after } = snapshot
  const sources: StudioOrigin[] = before.files.map(({ id, hash }) => ({ kind: 'file', id, hash }))
  if (before.knowledgeRevision) sources.push({ kind: 'knowledge', revision: before.knowledgeRevision })
  if (before.history.count) sources.push({ kind: 'history', hash: before.history.hash })
  for (const { stageId, tool, hash, arguments: args, result } of after?.calls ?? []) {
    sources.push({ kind: 'tool', stageId, name: tool, hash })
    const origins = webOrigins(args, result)
    for (const origin of origins) sources.push({ kind: 'website', stageId, origin })
    if (!origins.size && /web[_-]?(search|fetch)|browser/i.test(tool ?? '')) {
      sources.push({ kind: 'website', stageId, origin: null })
    }
  }
  const model = after?.events.find(event => event.kind === 'model')
  if (model) sources.push({ kind: 'model', stageId: model.stageId })
  const summary = (after?.response ?? '').trim().replace(/\s+/gu, ' ').slice(0, 1000)
  return { ...ref, sources, summary, trust: 'reference', canPromoteToSystem: false }
}
