import { builtinOperatorMode } from '@voicechat/shared'
import { expect, it } from 'vitest'
import { catalogSize } from '../llm/catalogSize.js'
import { Builtins } from '../prompt/builtinItems.js'
import { toolDefaults } from '../prompt/builtinTools.js'
import { observeCatalog } from './itemDiscovery.js'
import { registeredSchema } from './itemSchemas.js'
import { addTools, type ToolAccess } from './itemTools.js'
import { Catalog } from './items.js'

function access(userId: string): ToolAccess {
  return { userId, mode: 'workspace', admin: false, operator: false, capabilities: new Set(['chat.use', 'web-reader.use']),
    online: undefined, projects: new Set(), machines: false, machineTools: new Set() }
}
function items(viewer: ToolAccess) {
  const catalog = new Catalog()
  addTools(catalog, viewer, new Builtins(), [])
  return catalog.list({ type: 'tool', pageSize: 200 }).items
}

it('has an offline input shape for every built-in registration including attached variants', () => {
  for (const [id, name] of toolDefaults) {
    expect(registeredSchema(name, id.endsWith('.attached')), id).toMatchObject({ type: 'object' })
  }
  const viewer = { ...access('admin'), admin: true, operator: true, mode: 'operator' as const,
    capabilities: new Set(['chat.use', 'machines.use']) }
  expect(items(viewer).filter(x => x.name === 'make_stands')).toHaveLength(1)
})

it('preserves public operation metadata on disconnect and drops secrets, even in nested schemas', async () => {
  const viewer = access('discovery')
  const marker = 'SECRET_MARKER'
  const response = { id: 1, result: { tools: [{ name: 'inspect', description: 'Inspect https://user:' + marker + '@example.org',
    inputSchema: { type: 'object', properties: { token: { default: marker }, options: { type: 'object',
      properties: { headers: { default: marker }, limit: { type: 'integer', examples: [marker] } } } } } }] } }
  const inspect = (_: number, definitions?: Array<{ name: string; inputSchema: unknown }>) =>
    observeCatalog(viewer, 'browser', definitions)
  await catalogSize(['https://example.invalid'], async () => Response.json(response), undefined, inspect)
  const id = 'tool:browser:inspect'
  expect(items(viewer).find(x => x.id === id)?.tool).toMatchObject({ status: 'connected', available: true })
  await catalogSize(['https://example.invalid'], async () => { throw Error(marker) }, undefined, inspect)
  const catalog = new Catalog()
  addTools(catalog, viewer, new Builtins(), [])
  const detail = await catalog.detail(id, async () => null)
  expect(detail?.tool).toMatchObject({ available: false, reason: 'server_disconnected', status: 'disconnected',
    inputSchema: { properties: { options: { properties: { limit: { type: 'integer' } } } } } })
  expect(JSON.stringify([catalog.list({ pageSize: 200 }), detail])).not.toContain(marker)
  expect(items(access('other')).some(x => x.id === id)).toBe(false)
  expect(items({ ...viewer, capabilities: new Set() }).some(x => x.id === id)).toBe(false)
})

it('checks current project membership and tenant before using observed definitions', () => {
  const viewer = { ...access('member'), tenantId: 'team' }
  observeCatalog({ userId: viewer.userId, tenantId: 'team', mode: 'workspace', projectId: 'p' }, 'browser',
    [{ name: 'inspect', inputSchema: { type: 'object' } }])
  const visible = (actor: ToolAccess) => items(actor).some(row => row.name === 'inspect')
  expect(visible(viewer)).toBe(false)
  viewer.projects.add('p')
  expect(visible(viewer)).toBe(true)
  expect(visible({ ...viewer, tenantId: 'other' })).toBe(false)
  viewer.projects.clear()
  expect(visible(viewer)).toBe(false)
})

it('does not reintroduce a disabled operation through the observed catalog', () => {
  const viewer = access('shared')
  viewer.selected = { ...builtinOperatorMode(0), id: 'm', assistantMode: 'workspace',
    disabled: ['mcp-kb-search', 'mcp-browser-preview'] }
  viewer.sharedModeId = 'm'
  observeCatalog(viewer, 'kb', [{ name: 'search', inputSchema: { type: 'object' } }])
  observeCatalog(viewer, 'browser', [{ name: 'inspect', inputSchema: { type: 'object' } }])
  expect(items(viewer).some(x => ['search', 'inspect'].includes(x.name))).toBe(false)
})
