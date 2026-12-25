import { expect, it } from 'vitest'
import { signToken } from '@sislexa/identity/server/users/accounts'
import { DEFAULT_BLOCK_ORDER, EMPTY_CAPABILITIES, builtinOperatorMode, type SharedMode, type StudioItemVersions } from '@voicechat/shared'
import { setupRestHarness } from '../routes/restHarness.js'
import { createTurnManager } from '../turns.js'
import type { LlmClient, LlmStreamHandlers } from '../claude/types.js'
import { Catalog, itemId } from './items.js'
import { composition } from './itemComposition.js'
import { OPERATOR_CAPABILITY_SET } from '../operator/operatorCapabilities.js'
import { digest } from '../turnSnapshots.js'

const h = setupRestHarness()
const root = '/api/studio/items/'
const builtin = 'builtinText:builtin.no-tools-answer'
const url = (id: string, suffix: string) => root + encodeURIComponent(id) + '/' + suffix
const get = (id: string, suffix = 'versions') => h.inj({ method: 'GET', url: url(id, suffix) })
const save = (id: string, text: string) => h.inj({ method: 'PUT', url: url(id, 'draft'), payload: { text } })
const publish = (id: string, expectedRevision: string | number) =>
  h.inj({ method: 'POST', url: url(id, 'publish'), payload: { expectedRevision } })
const rollback = (id: string, revision: string | number) =>
  h.inj({ method: 'POST', url: url(id, 'rollback'), payload: { revision } })

function makeMode(): SharedMode {
  return { ...builtinOperatorMode(100), builtin: false, id: 'shared:card', createdBy: h.U,
    name: 'Review', instructions: 'Original', disabled: ['mcp-kb-search'], assistantMode: 'workspace',
    capabilities: { ...EMPTY_CAPABILITIES, skills: [{ id: 'review', title: 'Review', text: 'Read',
      when: 'On request', tools: ['mcp__kb__search', 'missing_tool'] }] } }
}

it('reports missing dependencies, disabled tools and conflicting instruction keys before deduplication', async () => {
  const mode = makeMode()
  const rule = { id: 'unique', title: 'First', text: 'First', required: true }
  mode.capabilities!.instructions = [rule, { ...rule, text: 'Second' }]
  await h.db.settings.saveSharedMode(mode, null)
  const result = await get(itemId('mode', 'shared', mode.id), 'composition')
  expect(result.statusCode).toBe(200)
  expect(result.json().dependencies).toEqual(expect.arrayContaining([
    expect.objectContaining({ type: 'tool', name: 'missing_tool', id: null, status: 'missing', required: false, reason: 'not_installed' }),
    expect.objectContaining({ type: 'tool', name: 'mcp__kb__search', status: 'disabled', id: 'tool:kb:search' })
  ]))
  expect(result.json().conflicts).toEqual(expect.arrayContaining([
    expect.objectContaining({ kind: 'forbidden_tool' }), expect.objectContaining({ kind: 'duplicate_instruction' })
  ]))
})

it('keeps distinct prod-ops references and only requires explicit scenario tools', () => {
  const c = new Catalog()
  const mode = builtinOperatorMode(100)
  const ops = OPERATOR_CAPABILITY_SET.skills.find(s => s.id === 'prod-ops')!
  const skill = { ...ops, tools: [...ops.tools, 'prod_status'] }
  const scenario = { ...OPERATOR_CAPABILITY_SET.scenarios[0]!, skills: [skill.id], tools: ['prod_status', 'prod_status'] }
  const set = { ...EMPTY_CAPABILITIES, skills: [skill], scenarios: [scenario] }
  c.modeSources.set(mode.id, { mode, set })
  const rootId = itemId('mode', 'shared', mode.id)
  c.add({ id: rootId, name: mode.name, owner: 'system', type: 'mode', source: 'system' })
  for (const [type, entry] of [['skill', skill], ['scenario', scenario]] as const) {
    c.add({ id: itemId(type, 'mode', mode.id, entry.id), name: entry.title, owner: 'system',
      type, source: 'system', version: String(mode.version) })
  }
  const { dependencies } = composition(c, rootId, h.U)
  const from = itemId('skill', 'mode', mode.id, skill.id)
  const hints = dependencies.filter(d => d.from === from)
  expect(hints).toEqual([...new Set(ops.tools)].map(name => ({
    from, type: 'tool', name, required: false, id: null, status: 'missing', reason: 'not_installed'
  })))
  expect(dependencies.filter(d => d.name === 'prod_status')).toHaveLength(2)
  expect(dependencies).toContainEqual(expect.objectContaining({
    from: itemId('scenario', 'mode', mode.id, scenario.id), type: 'tool', name: 'prod_status',
    required: true, id: null, status: 'missing', reason: 'not_installed'
  }))
  expect(dependencies).toContainEqual(expect.objectContaining({
    from: rootId, type: 'skill', name: 'prod-ops', id: from
  }))
})

it('closes the cycle path and does not report a shared subtree twice', () => {
  const c = new Catalog()
  for (const id of ['a','b','c','d']) c.add({ id, name: id, type: 'contextBlock', source: 'system' })
  c.uses('a', 'b')
  c.uses('b', 'c')
  c.uses('c', 'b')
  c.uses('a', 'd')
  c.uses('d', 'c')
  expect(composition(c, 'a', h.U).cycles).toEqual([['b', 'c', 'b']])
})

it('isolates drafts from real turns and compares published text to the exact attempt', async () => {
  const requests: string[] = [], handlers: LlmStreamHandlers[] = []
  const claude: LlmClient = { send(request, stream) {
    requests.push(request.systemPrompt ?? '')
    handlers.push(stream)
    return { cancel() {} }
  } }
  const manager = createTurnManager({ db: h.db, claude, chatTextOnly: true })
  const conv = await h.db.chat.createConversation(h.U, 'Card')
  async function run(n: number) {
    const msg = await h.db.chat.addMessage(h.U, conv.id, `u${n}`, 'Hello', '10:00')
    await manager.start({ userId: h.U, conversationId: conv.id, messageId: msg.id,
      segments: [{ speakerId: 1, text: msg.text }] })
    await handlers[n]!.onDone('Answer')
    await manager.idle()
    return (await h.db.chat.turnStages(h.U, conv.id))!.turnId!
  }
  const text = 'Review the résumé.'
  expect((await save(builtin, text)).statusCode).toBe(200)
  const before = await run(0)
  expect(requests[0]).not.toContain(text)
  expect((await publish(builtin, 0)).statusCode).toBe(200)
  const after = await run(1)
  expect(requests[1]).toContain(text)
  const compare = async (turnId: string, attempt = 1) =>
    (await get(builtin, 'composition?conversationId=' + conv.id + '&turnId=' + turnId + '&attempt=' + attempt)).json().preview
  expect(await compare(before)).toMatchObject({ comparison: 'changed' })
  expect(await compare(after)).toMatchObject({ text, hash: digest(text), bytes: Buffer.byteLength(text), comparison: 'same' })
  expect(await compare(after, 99)).toMatchObject({ comparison: 'not_recorded' })
})

it('serializes competing publications and retains earlier revisions on rollback', async () => {
  await save(builtin, 'Keep a concise answer.')
  const pair = await Promise.all([publish(builtin, 0), publish(builtin, 0)])
  expect(pair.map(r => r.statusCode).sort()).toEqual([200, 409])
  expect((await rollback(builtin, 0)).json().revision).toBe('2')
  const history = (await get(builtin)).json() as StudioItemVersions
  expect(history.versions.map(v => v.revision)).toEqual(['2', '1', '0'])
  expect(history.draft).toBeNull()
  expect((await get(builtin, 'versions/diff?from=0&to=2')).json().changed).toBe(false)
  expect((await get(builtin, 'versions/diff?from=0&to=1')).json().added).toContain('Keep a concise answer.')
})

it('archives legacy PUT edits, rejects a stale draft and restores content without restoring grants', async () => {
  const mode = makeMode()
  await h.db.settings.saveSharedMode(mode, null)
  const id = itemId('mode', 'shared', mode.id)
  await save(id, 'Stale')
  const result = await h.inj({ method: 'PUT', url: '/api/shared-modes/' + mode.id,
    payload: { name: 'New', instructions: 'Updated', version: 1, assistantMode: 'workspace' } })
  expect(result.statusCode).toBe(200)
  expect((await publish(id, 2)).statusCode).toBe(409)
  expect((await get(id, 'versions/1')).json().text).toContain('Original')
  expect((await rollback(id, 1)).statusCode).toBe(200)
  expect(await h.db.settings.getSharedMode(mode.id)).toMatchObject({ version: 3, instructions: 'Original', grants: [] })
  expect((await get(id)).json().versions).toHaveLength(3)
})

it('shares the order history with the legacy endpoint and keeps rules pinned', async () => {
  const mode = makeMode()
  await h.db.settings.saveSharedMode(mode, null)
  const id = itemId('contextBlock', 'order', mode.id)
  expect((await save(id, '[]')).statusCode).toBe(422)
  const order = ['rules', ...DEFAULT_BLOCK_ORDER.slice(1).reverse()]
  await save(id, JSON.stringify(order))
  expect((await publish(id, 'legacy')).statusCode).toBe(200)
  expect((await rollback(id, 'legacy')).statusCode).toBe(200)
  const result = await h.inj({ method: 'GET', url: '/api/shared-modes/' + mode.id + '/block-order/history' })
  expect(result.json().history).toHaveLength(3)
  expect(result.json().history[1].blockOrder).toEqual(order)
})

const card = (id: string, headers?: { authorization: string }) =>
  h.inj({ method: 'GET', url: root + encodeURIComponent(id), headers })

it('denies inherited operator capabilities until the mode stores a local override', async () => {
  const mode = makeMode()
  mode.assistantMode = 'operator'
  await h.db.settings.saveSharedMode(mode, null)
  const id = itemId('instruction', 'mode', mode.id, 'browser')
  const access = { editable: false, reason: 'inherited_capability' }
  expect((await card(id)).json()).toMatchObject({ ...access, inherited: true })
  expect((await get(id)).json()).toMatchObject({ ...access, draft: null })
  const list = await h.inj({ method: 'GET', url: root.slice(0, -1) + '?type=instruction&editable=false&pageSize=200' })
  expect(list.json().items).toContainEqual(expect.objectContaining({ id, ...access }))
  for (const result of [await save(id, 'Change'), await publish(id, 1), await rollback(id, 1)]) {
    expect(result.statusCode).toBe(403)
    expect(result.json()).toEqual({ ...access, error: access.reason })
  }

  mode.capabilities!.instructions = [{ id: 'browser', title: 'Browser', text: 'Local', required: false }]
  await h.db.settings.saveSharedMode({ ...mode, version: 2 }, 1)
  expect((await card(id)).json()).toMatchObject({ editable: true, inherited: false })
  expect((await get(id)).json()).toMatchObject({ editable: true })
  expect((await save(id, 'Change')).json()).toMatchObject({ editable: true, baseRevision: '2' })
})

it('returns a single read-only revision for a source without history', async () => {
  const id = 'contextBlock:history'
  const access = { editable: false, reason: 'no_version_store' }
  expect((await card(id)).json()).toMatchObject(access)
  expect((await get(id)).json()).toMatchObject(access)
  expect((await get(id)).json().versions).toHaveLength(1)
  const denied = await save(id, 'Edit')
  expect(denied.statusCode).toBe(403)
  expect(denied.json()).toMatchObject(access)
})

it('does not disclose private cards, drafts or revisions through any subroute', async () => {
  const mode = makeMode()
  await h.db.settings.saveSharedMode(mode, null)
  const id = itemId('mode', 'shared', mode.id)
  await save(id, 'Private')
  await h.db.identity.createUser('outsider', 'password', 'developer')
  const headers = { authorization: 'Bearer ' + signToken({ name: 'outsider', role: 'developer' }, h.SECRET) }
  for (const suffix of ['composition','versions','versions/1','versions/diff?from=1&to=1','draft','publish','rollback']) {
    const method = suffix === 'draft' ? 'PUT' : ['publish','rollback'].includes(suffix) ? 'POST' : 'GET'
    const result = await h.inj({ method, url: url(id, suffix), headers })
    expect(result.statusCode).toBe(404)
    expect(result.body).not.toContain('Private')
  }
})

it('hides target existence for unresolved links for a grantee and keeps drafts private', async () => {
  await h.db.identity.createUser('reader', 'password', 'developer')
  const mode = makeMode()
  mode.grants = [{ kind: 'user', userId: 'reader' }]
  mode.capabilities!.skills[0]!.tools = ['mcp__kb__prod_status', 'unknown_method']
  await h.db.settings.saveSharedMode(mode, null)
  const id = itemId('skill', 'mode', mode.id, 'review')
  expect((await save(id, 'Private replacement')).statusCode).toBe(200)
  const headers = { authorization: 'Bearer ' + signToken({ name: 'reader', role: 'developer' }, h.SECRET) }
  const history = await h.inj({ method: 'GET', url: url(id, 'versions'), headers })
  const access = { editable: false, reason: 'read_only' }
  expect((await card(id, headers)).json()).toMatchObject(access)
  expect(history.json()).toMatchObject({ ...access, draft: null })
  const denied = await h.inj({ method: 'PUT', url: url(id, 'draft'), headers, payload: { text: 'Change' } })
  expect(denied.statusCode).toBe(403)
  expect(denied.json()).toMatchObject(access)
  expect(history.body).not.toContain('Private replacement')
  const result = await h.inj({ method: 'GET', url: url(id, 'composition'), headers })
  expect(result.json().dependencies).toEqual([
    { from: id, type: 'tool', name: 'mcp__kb__prod_status', required: false, id: null, status: 'missing', reason: 'not_installed' },
    { from: id, type: 'tool', name: 'unknown_method', required: false, id: null, status: 'missing', reason: 'not_installed' }
  ])
  expect((await h.inj({ method: 'POST', url: url(id, 'publish'), headers, payload: { expectedRevision: 1 } })).statusCode).toBe(403)
})

it('publishes a child through its parent version and preserves unrelated fields', async () => {
  const mode = makeMode()
  await h.db.settings.saveSharedMode(mode, null)
  const id = itemId('skill', 'mode', mode.id, 'review')
  expect((await card(id)).json()).toMatchObject({ editable: true })
  const saved = await save(id, 'New skill body')
  expect(saved.statusCode).toBe(200)
  expect(saved.json()).toMatchObject({ editable: true })
  expect((await get(id)).json()).toMatchObject({ editable: true, draft: saved.json() })
  expect((await publish(id, 1)).json()).toMatchObject({ editable: true, revision: '2' })
  expect((await get(id, 'versions/1')).json().text).toBe('Read')
  const updated = await h.db.settings.getSharedMode(mode.id)
  expect(updated?.capabilities?.skills[0]?.text).toBe('New skill body')
  expect(updated?.disabled).toEqual(mode.disabled)
  expect(updated?.instructions).toBe(mode.instructions)
  expect((await rollback(id, 1)).json().revision).toBe('3')
  expect((await get(id, 'versions/3')).json().text).toBe('Read')
})

it('detects an incompatible dependency revision', () => {
  const c = new Catalog()
  const mode = makeMode()
  const rootId = itemId('mode', 'shared', mode.id)
  const skill = itemId('skill', 'mode', mode.id, 'review')
  c.modeSources.set(mode.id, { mode, set: mode.capabilities })
  c.add({ id: rootId, name: mode.name, owner: h.U, type: 'mode', source: 'personal' })
  c.add({ id: skill, name: 'Review', type: 'skill', source: 'personal', version: '2' })
  expect(composition(c, rootId, h.U).dependencies).toContainEqual(
    expect.objectContaining({ id: skill, status: 'version_mismatch', expectedRevision: '1' }))
})
