import {
  CONVERSATION_ASSISTANT_MODES, DEFAULT_BLOCK_ORDER, allowsRemoteScreen, instructionContextId,
  instructionText, sharedModeAvailable, sharedModeEditable, type DeploymentManifest, type McpServer, type RemoteScreenMethod, type SharedMode, type StudioItemSource
} from '@voicechat/shared'
import type { VoiceChatDb } from '../db/database.js'
import { effectiveCapabilities } from '../deploymentApplications.js'
import { Builtins } from '../prompt/builtinItems.js'
import { registry } from '../prompt/builtinRegistry.js'
import { turnMode } from '../prompt/capabilitySource.js'
import { operatorModeAllowed, sharedModeViewer } from '../sharedModes/access.js'
import { addTemplates } from './scenarioLibrary.js'
import { addTools } from './itemTools.js'
import { Catalog, itemId } from './items.js'

export interface CatalogOptions {
  studioCart?: import('./cartExecution.js').CartProvider
  searchProject?: string | null
  /** Optional local scorer. Scores correspond to the authorized descriptions in order. */
  semanticScores?: (q: string, descriptions: string[]) => Promise<number[]>
  runnerFs?: { listMcpServers(userId: string): Promise<McpServer[]> }
  deployment?: DeploymentManifest
  chatTextOnly?: boolean
  browserMcpEnabled?: boolean
  webEnabled?: boolean
  isAgentOnline?: (id: string) => boolean
}

export async function collectItems(db: VoiceChatDb, userId: string, tenantId: string | undefined,
  requested: string | undefined, opts: CatalogOptions, pinned?: SharedMode) {
  const viewer = await sharedModeViewer(db, userId)
  if (!viewer.active) return null
  if (opts.searchProject !== undefined) {
    if (opts.searchProject && !viewer.projectIds.has(opts.searchProject)) return null
    viewer.projectIds = new Set(opts.searchProject ? [opts.searchProject] : [])
  }
  const admin = viewer.systemAdmin
  const account = await db.identity.getAccountAccess(userId, tenantId)
  const grants = account?.capabilities ?? []
  const capabilities = new Set<string>(opts.deployment ? effectiveCapabilities(grants, opts.deployment) : grants)
  const modes: SharedMode[] = []
  for (const mode of await db.settings.listSharedModes()) {
    if (mode.archived || !sharedModeAvailable(mode, viewer)) continue
    if (mode.assistantMode === 'operator' && !await operatorModeAllowed(db, mode, viewer)) continue
    modes.push(pinned?.id === mode.id ? { ...pinned, grants: mode.grants } : mode)
  }
  const selected = modes.find(m => m.id === requested)
  const base = CONVERSATION_ASSISTANT_MODES.find(m => m.id === (requested ?? 'workspace'))
  const mode = selected?.assistantMode ?? base?.id
  if (!mode || mode === 'operator' && !selected && !admin) return null
  const catalog = new Catalog(requested)
  const heads = await db.chat.builtinRevisions()
  const builtins = new Builtins(heads)
  catalog.builtinText = builtins.text
  if (admin) {
    const versions = new Map(heads.map(row => [row.id, row]))
    for (const def of registry.values()) {
      const row = versions.get(def.id)
      const revision = row?.revision ?? 0
      catalog.add({ id: itemId('builtinText', def.id), type: 'builtinText', name: def.id,
        source: 'builtin', scope: 'admin', description: def.kind + ' · ' + def.file,
        text: builtins.item(def.id).text, usageId: def.id, author: row?.author ?? null,
        updatedAt: row?.createdAt ?? null, editSource: { builtin: def }, version: String(revision), versionCount: revision + 1 })
    }
  }

  for (const key of DEFAULT_BLOCK_ORDER) {
    const local = key === 'instructions' ? !!(selected?.instructions.trim() || selected?.capabilities?.instructions.length)
      : key === 'skills' && !!(selected?.capabilities?.skills.length || selected?.capabilities?.scenarios.length)
    catalog.add({ id: itemId('contextBlock', key), type: 'contextBlock', source: 'system',
      ...(key === 'project' ? { condition: { variable: 'hasProject', operator: 'eq', value: true, action: 'include' } as const } : {}),
      name: key, scope: 'system', inherited: !!selected && !local,
      dynamic: key !== 'rules' || !!selected?.capabilities?.instructions.some(rule => rule.required && rule.condition),
      immutable: key === 'rules' || key === 'currentMessage' || key === 'history' ||
        !selected || !sharedModeEditable(selected, viewer), description: 'Context block · ' + key,
      usageId: key === 'history' ? 'conversation-history' : key === 'currentMessage' ? 'current-message' :
        key === 'project' ? 'project-binding' : key === 'task' ? 'task-context' : key })
  }
  for (const entry of CONVERSATION_ASSISTANT_MODES) {
    if (entry.id === 'operator' && !admin) continue
    catalog.add({ id: itemId('mode', 'builtin', entry.id), type: 'mode', source: 'builtin',
      name: entry.label, description: entry.description, text: entry.description, scope: 'system' })
  }

  const settings = await db.settings.getSettings(userId)
  for (const rule of settings.chatInstructions) {
    const builtin = rule.kind && !rule.text?.trim() ? 'builtin.chat.' + rule.kind : undefined
    const id = catalog.add({ id: itemId('instruction', 'personal', userId, rule.id), type: 'instruction',
      source: 'personal', owner: userId, author: builtin ? null : userId, name: rule.title, description: rule.description,
      inherited: !!builtin, usageId: instructionContextId(rule.id),
      text: builtin && builtins.has(builtin) ? builtins.item(builtin).text : instructionText(rule) })
    if (builtin) catalog.uses(id, itemId('builtinText', builtin))
    if (rule.enabled) catalog.uses(itemId('contextBlock', 'instructions'), id)
  }

  const machines = new Set<string>()
  const machineTools = new Set<string>()
  if (capabilities.has('machines.use')) {
    for (const project of [null, ...viewer.projectIds]) {
      for (const agent of await db.machines.listUsableAgents(userId, project)) {
        if (machines.has(agent.id)) continue
        machines.add(agent.id)
        if (admin || agent.userId === userId) {
          const policy = agent.policy
          for (const method of ['browser.open', 'browser.screenshot', 'browser.click', 'browser.type',
            'browser.key', 'browser.axtree', 'screen.capture', 'screen.input'] as RemoteScreenMethod[]) {
            if (allowsRemoteScreen(policy.remoteScreen ?? 'off', method)) machineTools.add('machine_' + method.replace('.', '_'))
          }
          if (policy.remoteMedia?.camera) machineTools.add('machine_camera_snapshot')
          if (policy.remoteMedia?.microphone) machineTools.add('machine_microphone_record')
          if (policy.remoteMedia?.speaker) machineTools.add('machine_speaker_say')
        }
        for (const skill of agent.policy.skills ?? []) {
          catalog.add({ id: itemId('skill', 'machine', agent.id, skill.name), name: skill.name,
            type: 'skill', ...(project ? { projectIds: [project] } : {}), source: project ? 'project' : 'personal', scope: project ? 'project' : 'personal',
            description: skill.description ?? '', text: skill.description ?? '', owner: agent.userId,
            inherited: true, dynamic: true, usageId: 'skill-' + encodeURIComponent(skill.name) })
        }
      }
    }
  }
  const cli = mode !== 'chat' && !opts.chatTextOnly ? await opts.runnerFs?.listMcpServers(userId).catch(() => []) : []
  addTools(catalog, { mode, userId, tenantId, selected, sharedModeId: selected?.id,
    admin, operator: mode === 'operator' || (!requested && admin), projects: new Set(viewer.projectIds), capabilities,
    machines: machines.size > 0, machineTools, online: opts.isAgentOnline && [...machines].some(opts.isAgentOnline),
    textOnly: opts.chatTextOnly, browser: opts.browserMcpEnabled, web: opts.webEnabled, allModes: !requested
  }, builtins, cli ?? [])

  const toolIds = new Map<string, string[]>()
  for (const tool of catalog.tools()) {
    toolIds.set(tool.name, [...(toolIds.get(tool.name) ?? []), tool.id])
    toolIds.set('mcp__' + tool.tool!.server + '__' + tool.name, [tool.id])
  }
  for (const m of modes) {
    const own = m.createdBy === userId
    const direct = m.grants.some(g => g.kind === 'user' && g.userId === userId)
    const source: StudioItemSource = m.builtin ? 'system' : own ? 'personal' : direct ? 'shared' : 'project'
    const projectIds = m.grants.flatMap(g => g.kind === 'project' && viewer.projectIds.has(g.projectId) ? [g.projectId] : [])
    const meta = { source, ...(projectIds.length ? { projectIds } : {}), scope: own && m.grants.length ? 'shared' : source,
      owner: m.createdBy, author: m.createdBy, version: String(m.version), versionCount: Math.max(1, m.version),
      createdAt: m.createdAt || null, updatedAt: m.updatedAt || null, editSource: { modeEditable: sharedModeEditable(m, viewer) }, inherited: !own }
    const parent = catalog.add({ ...meta, id: itemId('mode', 'shared', m.id), type: 'mode', name: m.name,
      description: m.description, text: m.instructions })
    catalog.uses(parent, itemId('mode', 'builtin', m.assistantMode))
    for (const key of m.blockOrder ?? DEFAULT_BLOCK_ORDER) {
      if (!m.disabled.includes(key)) catalog.uses(parent, itemId('contextBlock', key))
    }
    if (m.instructions.trim()) {
      const rule = catalog.add({ ...meta, id: itemId('instruction', 'modeText', m.id),
        name: m.name, type: 'instruction', text: m.instructions, usageId: instructionContextId('shared-mode'), description: m.description })
      catalog.uses(parent, rule)
    }
    const set = turnMode({ id: '', assistantMode: m.assistantMode }, m, builtins)?.capabilities
    catalog.modeSources.set(m.id, { mode: m, set })
    if (own) {
      const order = catalog.add({ ...meta, type: 'contextBlock', id: itemId('contextBlock', 'order', m.id),
        inherited: !m.blockOrder, dynamic: false, immutable: !meta.editSource.modeEditable,
        name: m.name + ' · Block order', description: 'Prompt block order', version: m.orderRevision ?? 'legacy',
        versionCount: m.orderHistory?.length || 1, text: JSON.stringify(m.blockOrder ?? DEFAULT_BLOCK_ORDER) })
      catalog.uses(parent, order)
    }
    if (!set) continue
    const key = (type: string, id: string) => itemId(type, 'mode', m.id, id)
    for (const [type, entries] of [['instruction', set.instructions], ['skill', set.skills], ['scenario', set.scenarios]] as const) {
      const stored = type === 'skill' ? m.capabilities?.skills :
        type === 'instruction' ? m.capabilities?.instructions : m.capabilities?.scenarios
      const localIds = new Set(stored?.map(entry => entry.id))
      for (const entry of entries) {
        const inheritedCapability = !localIds.has(entry.id)
        const id = catalog.add({ ...meta, id: key(type, entry.id), type, name: entry.title,
          inherited: meta.inherited || inheritedCapability, editSource: { ...meta.editSource, inheritedCapability },
          ...(type === 'skill' ? { stageTemplate: 'stageTemplate' in entry && entry.stageTemplate === true } : {}),
          ...('condition' in entry && entry.condition ? { condition: entry.condition } : {}),
          description: 'when' in entry ? entry.when : entry.title,
          text: 'steps' in entry ? JSON.stringify(entry) : entry.text,
          usageId: instructionContextId('mode-' + type + '-' + entry.id) })
        catalog.uses(parent, id)
        if (m.assistantMode === 'operator' && inheritedCapability) {
          const prefix = type === 'instruction' ? 'operator' : type
          catalog.uses(id, itemId('builtinText', 'builtin.' + prefix + '.' + entry.id))
        }
        if ('skills' in entry) for (const skill of entry.skills) catalog.uses(id, key('skill', skill))
        if ('tools' in entry) for (const name of entry.tools) {
          const matches = toolIds.get(name)
          if (matches?.length === 1) catalog.uses(id, matches[0]!)
        }
      }
    }
  }
  if (!requested || opts.searchProject !== undefined) addTemplates(catalog)
  return catalog
}
