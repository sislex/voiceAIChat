import { DEFAULT_BLOCK_ORDER, instructionContextId, isContextDisabled, toolNameForContextId,
  type TurnSnapshotBefore, type StudioConflict, type StudioDependency, type StudioDependencyStatus } from '@voicechat/shared'
import { snapshotItems } from '../turnSnapshots.js'
import { toolDefaults } from '../prompt/builtinTools.js'
import { type Catalog, itemId } from './items.js'
import { sourceOf } from './itemVersions.js'

export function composition(catalog: Catalog, root: string, user: string, scoped = catalog, before?: TurnSnapshotBefore) {
  const dependencies: StudioDependency[] = []
  const conflicts: StudioConflict[] = []
  const cycles: string[][] = []
  const active = new Map<string, number>(), visited = new Set<string>()
  const path: string[] = []
  const source = sourceOf(catalog, root)
  const expected = new Map(before?.items.map(item => [item.id, item.hash]))
  const current = before && source.mode && before.parameters.sharedModeId === source.mode.id
    ? snapshotItems([], source.set) : undefined
  // Most leaf candidates have no tool references. Avoid scanning the catalog per leaf.
  let tools: Map<string, import('@voicechat/shared').StudioItem> | undefined
  const matches = (name: string, server: string, method: string) =>
    name === method || name === 'mcp__' + server + '__' + method || name === itemId('tool', server, method)

  function visit(from: string) {
    const loop = active.get(from)
    if (loop !== undefined) { cycles.push([...path.slice(loop), from]); return }
    if (visited.has(from)) return
    visited.add(from)
    active.set(from, path.length)
    path.push(from)
    const { mode, set, child, type, group } = sourceOf(catalog, from)
    const owner = catalog.item(from)?.owner === user
    const processed = new Set<string>()
    function edge(id: string, ref: Pick<StudioDependency, 'type' | 'name'>, required: boolean,
      status?: StudioDependencyStatus, expectedRevision?: string) {
      if (processed.has(id)) return
      processed.add(id)
      const row = catalog.item(id) ?? scoped.item(id)
      status ??= !row ? 'missing' : expectedRevision && row.version !== expectedRevision ? 'version_mismatch' : 'ok'
      const key = catalog.body(id)?.usageId
      const previous = key && expected.get(key)
      const now = key && current?.get(key)
      if (status === 'ok' && previous && now && now.hash !== previous) {
        expectedRevision = previous
        status = 'version_mismatch'
      }
      const unresolved = status === 'missing' || status === 'no_access'
      dependencies.push({ from, ...ref, required, id: row?.id ?? null,
        ...(row ? { revision: row.version } : {}),
        status: unresolved && !owner ? 'missing' : status,
        expectedRevision: unresolved && !owner ? undefined : expectedRevision })
      if (row && !unresolved && status !== 'disabled') visit(id)
    }
    if (mode && group === 'shared') {
      const keys = new Set<string>()
      for (const instruction of set?.instructions ?? []) {
        const key = instruction.id
        if (keys.has(key)) conflicts.push({ kind: 'duplicate_instruction', from, key })
        keys.add(key)
        const disabled = !instruction.required && isContextDisabled(mode.disabled, instructionContextId('mode-instruction-' + key))
        edge(itemId('instruction', 'mode', mode.id, key), { type: 'instruction', name: key }, instruction.required,
          disabled ? 'disabled' : undefined, String(mode.version))
      }
      for (const key of mode.blockOrder ?? DEFAULT_BLOCK_ORDER) {
        edge(itemId('contextBlock', key), { type: 'contextBlock', name: key }, key === 'rules', key !== 'rules' && mode.disabled.includes(key) ? 'disabled' : undefined)
      }
      for (const [kind, entries] of [['skill', set?.skills], ['scenario', set?.scenarios]] as const) {
        for (const entry of entries ?? []) {
          const key = instructionContextId('mode-' + kind + '-' + entry.id)
          edge(itemId(kind, 'mode', mode.id, entry.id), { type: kind, name: entry.id }, false,
            isContextDisabled(mode.disabled, key) ? 'disabled' : undefined, String(mode.version))
        }
      }
    }
    const entry = type === 'skill' ? set?.skills.find(x => x.id === child) :
      type === 'scenario' ? set?.scenarios.find(x => x.id === child) : undefined
    if (entry && mode) {
      if ('skills' in entry) for (const skill of entry.skills) {
        const disabled = isContextDisabled(mode.disabled, instructionContextId('mode-skill-' + skill))
        const id = itemId('skill', 'mode', mode.id, skill)
        edge(id, { type: 'skill', name: skill }, true, catalog.item(id) && disabled ? 'disabled' : undefined, String(mode.version))
      }
      const required = type === 'scenario'
      for (const name of new Set(entry.tools)) {
        tools ??= new Map([...catalog.tools(), ...scoped.tools()].map(t => [t.id, t]))
        const found = [...tools.values()].filter(t => matches(name, t.tool!.server, t.name))
        if (found.length !== 1) {
          // A built-in description alone does not install an operator tool on this Core.
          const denied = owner && !found.length && toolDefaults.some(([id, method, file]) =>
            matches(name, id.split('.')[2]!, method) &&
            !(mode.assistantMode === 'operator' && file.endsWith('/operatorMcp.ts')))
          if (found.length > 1) conflicts.push({ kind: 'ambiguous_tool', from, key: name })
          dependencies.push({ from, type: 'tool', name, required, id: null,
            status: denied ? 'no_access' : 'missing',
            reason: !found.length && !denied ? 'not_installed' : undefined })
          continue
        }
        const t = found[0]!, info = t.tool!
        if (processed.has(t.id)) continue
        const qualified = 'mcp__' + info.server + '__' + t.name
        const forbidden = !info.modes.includes(mode.assistantMode) || mode.disabled.some(key => {
          if (key === 'mcp-web' && info.server === 'web') return true
          const pattern = toolNameForContextId(key)
          return pattern?.endsWith('*') ? qualified.startsWith(pattern.slice(0, -1)) : pattern === qualified
        })
        if (forbidden) conflicts.push({ kind: 'forbidden_tool', from, key: name })
        edge(t.id, { type: 'tool', name }, required, forbidden || !info.available ? 'disabled' : !scoped.item(t.id) ? 'no_access' : 'ok')
      }
    }
    for (const id of catalog.links(from)) {
      const row = catalog.item(id)
      if (row) edge(id, { type: row.type, name: row.name }, id.startsWith('instruction:modeText:') || id.startsWith('mcpServer:'))
    }
    path.pop()
    active.delete(from)
  }
  visit(root)
  return { id: root, dependencies, cycles, conflicts }
}
