import {
  type ConversationAssistantMode as Mode, type SharedMode, type StudioMcpServerInfo,
  type McpServer, toolNameForContextId
} from '@voicechat/shared'
import { labEffect } from '../lab/effects.js'
import { redact } from '../operator/operatorMcp.js'
import { toolDefaults } from '../prompt/builtinTools.js'
import type { Builtins } from '../prompt/builtinItems.js'
import { toolItemId } from '../studioUsage.js'
import { sourceRevision } from '../llm/catalogSize.js'
import { channels, cleanText, observations, publicSchema, safeIdentifier, type Channel, type DiscoveryContext } from './itemDiscovery.js'
import { registeredSchema } from './itemSchemas.js'
import { Catalog, itemId } from './items.js'

const slots = { remote: 'remote', kb: 'kbMcpUrl', history: 'historyMcpUrl', web: 'webMcpUrl',
  browser: 'previewMcpUrl', console: 'consoleMcpUrl', make: 'makeMcpUrl', images: 'imageStudioMcpUrl', kanban: 'kanbanMcpUrl' } as const
const workspace: Mode[] = ['workspace', 'make', 'console', 'operator']
const modes: Record<Channel, Mode[]> = {
  remote: workspace, kb: workspace, history: [...workspace, 'chat'], web: [...workspace, 'chat'],
  browser: workspace, console: ['console'], make: ['make'], images: workspace, kanban: workspace
}

const defaults = new Map<string, Record<string, unknown> | null>()
function offlineSchema(name: string, attached: boolean) {
  const key = name + (attached ? '.attached' : '')
  if (!defaults.has(key)) defaults.set(key, publicSchema(registeredSchema(name, attached)))
  return defaults.get(key) ?? null
}

export interface ToolAccess extends DiscoveryContext {
  projects: Set<string>
  allModes?: boolean
  admin: boolean
  operator: boolean
  capabilities: Set<string>
  machines: boolean
  online: boolean | undefined
  machineTools: Set<string>
  selected?: SharedMode
  textOnly?: boolean
  browser?: boolean
  web?: boolean
}

export function addTools(catalog: Catalog, access: ToolAccess, builtins: Builtins, cli: McpServer[]) {
  const { mode, admin, operator, userId, selected, capabilities } = access
  const seen = observations(access, access.projects)
  if (access.allModes) {
    for (const other of workspace) {
      if (other === 'operator' && !admin || other === 'make' && !capabilities.has('make.use') ||
          other === 'console' && !capabilities.has('machines.use')) continue
      for (const [server, row] of observations({ ...access, mode: other }, access.projects)) {
        if (!modes[server].includes(other)) continue
        if ((seen.get(server)?.checkedAt ?? -1) < row.checkedAt) seen.set(server, row)
      }
    }
  }
  const disabled = new Set(selected?.disabled)
  const can = (key: string) => capabilities.has(key + '.use')
  const allow = (server: Channel) => {
    if ((!access.allModes && !modes[server].includes(mode)) || (access.textOnly && server !== 'web')) return false
    if (disabled.has('mcp-web') && server === 'web') return false
    if ([...disabled].some(id => toolNameForContextId(id) === 'mcp__' + server + '__*')) return false
    if (server === 'web') return access.web !== false
    if (server === 'browser') return access.browser !== false && (can('web-reader') || can('playwright-reader') || mode === 'make' && can('make'))
    if (server === 'remote' || server === 'console') return can('machines')
    if (server === 'make') return can('make')
    if (server === 'images') return can('image-studio')
    if (server === 'kanban') return can('projects') && access.projects.size > 0
    return true
  }
  for (const server of channels) {
    if (!allow(server)) continue
    const observed = seen.get(server)
    const status = observed?.status ?? 'unknown'
    const requiresMachine = server === 'remote' || server === 'console' || !!selected?.options.requireMachine
    const reason = status === 'disconnected' ? 'server_disconnected' :
      requiresMachine && !access.machines ? 'machine_required' :
      requiresMachine && access.online === false ? 'machine_offline' : undefined
    const info: StudioMcpServerInfo = { server, status, checkedAt: observed?.checkedAt ?? null,
      available: !reason, reason, roles: ['admin', 'developer', 'tester', 'observer'], modes: modes[server], requiresMachine }
    const serverId = catalog.add({ id: itemId('mcpServer', server), type: 'mcpServer', name: server,
      source: 'system', scope: 'account', description: 'MCP · ' + server, dynamic: true, mcpServer: info })
    const known = new Set<string>()
    function operation(name: string, builtinId?: string, file = '') {
      const qualified = 'mcp__' + server + '__' + name
      if ([...disabled].some(id => {
        const pattern = toolNameForContextId(id)
        return pattern?.endsWith('*') ? qualified.startsWith(pattern.slice(0, -1)) : pattern === qualified
      })) return
      const isOperator = file.endsWith('/operatorMcp.ts')
      const privileged = name === 'deploy_prod' || name.startsWith('studio_') || file.endsWith('/releaseMcp.ts')
      if (privileged && !admin || isOperator && !operator) return
      if (server === 'history') {
        if (mode === 'chat' && !name.startsWith('chat_')) return
        if (name === 'chat_image_generate' && !can('image-studio')) return
      }
      if (server === 'remote') {
        if (name.endsWith('_to_make') || name === 'make_to_machine') {
          if ((!access.allModes && mode !== 'make') || !can('make')) return
        }
        if (/^machine_(browser|screen|camera|microphone|speaker)_/.test(name) && !access.machineTools.has(name)) return
      }
      const machine = requiresMachine || file.endsWith('/machineStands.ts') || name === 'operator_machine_exec'
      if (machine && !can('machines')) return
      const live = observed?.tools.get(name)
      const attached = !!builtinId?.endsWith('.attached')
      const schema = live?.schema ?? (builtinId ? offlineSchema(name, attached) : null)
      const description = builtinId ? cleanText(redact(builtins.item(builtinId).text)) : redact(live?.description || name)
      const blocked = reason ?? (machine && !access.machines ? 'machine_required' :
        status === 'connected' && !live ? 'not_advertised' : undefined)
      const id = catalog.add({ id: itemId('tool', server, name), type: 'tool', source: builtinId ? 'builtin' : 'system',
        scope: 'account', name, description, dynamic: true, usageId: toolItemId(qualified),
        version: sourceRevision([description, schema]),
        tool: { ...info, inputSchema: schema, available: !blocked, reason: blocked, requiresMachine: machine,
          effect: labEffect(slots[server], name), roles: privileged ? ['admin'] : isOperator ? ['admin', 'operatorGrant'] : info.roles,
          modes: isOperator ? ['operator'] : server === 'history' && !name.startsWith('chat_') ? workspace :
            server === 'remote' && name.includes('make') ? ['make'] : modes[server] } })
      catalog.uses(id, serverId)
      if (builtinId) catalog.uses(id, itemId('builtinText', builtinId))
    }
    for (const [id, name, file] of toolDefaults) {
      if (id.split('.')[2] !== server) continue
      known.add(name)
      if ((name === 'make_stands' || name === 'stand_sync_dev') && id.endsWith('.attached') === operator) continue
      operation(name, id, file)
    }
    for (const name of observed?.tools.keys() ?? []) {
      if (!known.has(name) && ['browser', 'make', 'images', 'kanban'].includes(server)) operation(name)
    }
  }

  if (mode === 'chat' || access.textOnly) return
  for (const { name, status, connected } of cli) {
    if (!safeIdentifier(name) || redact(name) !== name) continue
    const state = /disconnected|failed|✗|offline/i.test(status) ? 'disconnected' :
      connected || /\bconnected\b|✓/i.test(status) ? 'connected' : 'unknown'
    catalog.add({ id: itemId('mcpServer', 'cli', userId, name), type: 'mcpServer', name, owner: userId,
      source: 'personal', description: 'CLI MCP · ' + name, dynamic: true,
      mcpServer: { server: name, status: state, checkedAt: Date.now(), modes: workspace, roles: ['admin', 'developer', 'tester', 'observer'],
        requiresMachine: false, available: state === 'connected', reason: state === 'connected' ? undefined : 'server_' + state } })
  }
}
