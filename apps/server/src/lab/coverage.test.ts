import { describe, expect, it, vi } from 'vitest'
import type { LabCheck, LabExperimentSpec } from '@voicechat/shared'
import { setupRestHarness } from '../routes/restHarness.js'
import { createLab } from './runner.js'
import { behavioralOutcome, toolEvidence } from './behavioral.js'
import { revisionsFor } from './checkCatalog.js'
import { checkStatus } from './checkStatus.js'

const rule = 'builtin.dispatch.rules'
const role = 'builtin.dispatch.role'
const format = 'builtin.dispatch.format'
const technical: LabCheck = { kind: 'technical', itemId: role, dependencies: [rule],
  probe: { type: 'condition', input: 'run', contains: 'run', expected: true } }
const behavior: LabCheck = { kind: 'behavioral', itemId: role, expected: { kind: 'contains', values: ['ok'] } }
const spec = (checks: LabCheck[]): LabExperimentSpec => ({
  name: 'Coverage', projectId: null,
  tasks: [{ id: 'task', title: 'Test', prompt: 'Test', checks }],
  variants: [{ id: 'v', assistantMode: 'chat', model: 'gpt-6-luna', provider: 'codex' }]
})

describe('lab coverage', () => {
  const h = setupRestHarness()
  const url = '/api/lab/coverage'
  const get = async (path: string) => (await h.inj({ method: 'GET', url: url + path })).json()
  const post = (payload: LabExperimentSpec) => h.inj({ method: 'POST', url: '/api/lab/experiments', payload })

  it('only invalidates the dependent check and keeps other owners out of every view', async () => {
    const input = spec([technical, { ...technical, itemId: format, dependencies: [] }])
    const created = await post(input)
    expect(created.statusCode).toBe(201)
    expect(created.json().runs[0]).toMatchObject({ status: 'passed', conversationId: null, result: { costUsd: 0 } })
    const turns = { start: vi.fn(), cancel: vi.fn() }
    await h.db.identity.createUser('other', '', 'developer')
    await createLab({ db: h.db, turns }).start('other', spec([technical, { ...technical, itemId: rule }]))
    expect(turns.start).toHaveBeenCalledTimes(0)
    expect((await get('/' + role)).status).toBe('passed')
    await h.db.chat.appendBuiltinRevision({ id: rule, revision: 1, createdAt: Date.now(),
      text: null, hash: 'reset', comment: 'reset', author: h.U })
    const summary = await get('?scope=item&limit=2')
    expect(summary.counts).toMatchObject({ passed: 1, stale: 1, failed: 0 })
    expect(summary.gaps).toContain(rule)
    expect(summary.trend).toHaveLength(1)
    expect((await get('/' + format)).status).toBe('passed')
    const detail = await get('/' + role)
    expect(detail.checks).toHaveLength(1)
    expect(detail.checks[0]).toMatchObject({ expected: technical, status: 'stale', last: { passed: true } })
    const affected = await h.inj({ method: 'POST', url: url + '/affected',
      payload: { itemId: rule, fromRevision: 0, toRevision: 1 } })
    expect(affected.json().affected).toEqual(detail.checks)
    expect((await get('?scope=stage')).gaps).toContain('stage:model')
    expect((await get('?scope=scenario')).gaps.length).toBeGreaterThan(0)
  })

  it('finishes technical-only tasks without a model and checks limits, permissions and rule conflicts', async () => {
    const turns = { start: vi.fn(), cancel: vi.fn() }
    const lab = createLab({ db: h.db, turns })
    const first = { action: 'edit', contains: 'file', effect: 'allow' as const }
    const experiment = await lab.start(h.U, spec([
      { ...technical, probe: { type: 'data', maxBytes: 0 } },
      { ...technical, probe: { type: 'data', maxBytes: 100000 } },
      { ...technical, probe: { type: 'permission', agentId: 'absent', expected: false } },
      { ...technical, probe: { type: 'conflict', first, second: { ...first, effect: 'deny' } } }
    ]))
    expect(experiment.status).toBe('finished')
    expect(turns.start).toHaveBeenCalledTimes(0)
    expect(await h.db.chat.listLabRuns(experiment.id)).toMatchObject([{ status: 'failed',
      result: { checks: [{ passed: false }, { passed: true }, { passed: true }, { passed: false }] } }])
    expect((await get('/' + role)).status).toBe('failed')
  })

  it('executes free probes immediately, even before a budget skip', async () => {
    const turns = { start: vi.fn(), cancel: vi.fn() }
    const lab = createLab({ db: h.db, turns })
    const experiment = await lab.start(h.U, { ...spec([technical, behavior]), budgetUsd: 0 })
    await lab.idle()
    expect(turns.start).not.toHaveBeenCalled()
    expect(await h.db.chat.listLabRuns(experiment.id)).toMatchObject([{ status: 'skipped',
      result: { checks: [{ passed: true }], reason: 'budget_exhausted' } }])
    expect((await post(spec([behavior]))).statusCode).toBe(409)
  })

  it('probes local MCP and distinguishes invalid schema and false activation', async () => {
    const created = await post(spec([
      { ...technical, probe: { type: 'mcp', server: 'history' } },
      { ...technical, probe: { type: 'tool_schema', schema: { type: 'object', properties: { x: { type: 'bad' } } } } },
      { ...technical, probe: { type: 'condition', input: 'abc', contains: 'b', expected: false } }
    ]))
    expect(created.json().runs[0].result.checks).toMatchObject([
      { passed: true }, { passed: false, reason: 'tool_defect' }, { passed: false, reason: 'false_trigger' }
    ])
  })

  it('runs mixed checks through one model turn and persists the original order', async () => {
    const start = vi.fn(async ({ conversationId }: { conversationId: string }) => {
      await h.db.chat.addMessage(h.U, conversationId, 'ai', 'ok', '00:00', 'codex', { durationMs: 1 })
    })
    const lab = createLab({ db: h.db, turns: { start, cancel: vi.fn() }, pollMs: 1 })
    const experiment = await lab.start(h.U, spec([behavior, technical]))
    await lab.idle()
    expect(start).toHaveBeenCalledOnce()
    const [run] = await h.db.chat.listLabRuns(experiment.id)
    expect(run).toMatchObject({ status: 'passed', result: { checks: [
      { index: 0, passed: true }, { index: 1, passed: true }
    ] } })
  })
})

it('compares saved snapshot revisions, including removed dependencies', () => {
  const catalog = new Map([role, rule].map(id => [id, { scope: 'item' as const, revision: '2' }]))
  const revisions = revisionsFor(behavior, catalog, null, {
    items: [{ id: rule, source: 'builtin', text: '', hash: '', revision: '1' }]
  } as import('@voicechat/shared').TurnSnapshotBefore)
  const current = new Map([[role, '2'], [rule, '2']])
  expect(checkStatus({ kind: 'contains', passed: true, detail: '', revisions }, current)).toBe('stale')
  current.delete(rule)
  expect(checkStatus({ kind: 'contains', passed: false, detail: '', revisions }, current)).toBe('stale')
})

it('correlates parallel results by id and distinguishes selection from tool failure', () => {
  const { calls, parameters } = toolEvidence([
    { kind: 'tool_use', tool: 'remote:read', summary: '', toolUseId: 'a', detail: '{"path":"x"}' },
    { kind: 'tool_use', tool: 'remote:list', summary: '', toolUseId: 'b' },
    { kind: 'tool_result', summary: '✗', toolUseId: 'a' }
  ])
  const check: LabCheck = { kind: 'tools_called', values: ['read'] }
  expect(behavioralOutcome(check, '', calls, parameters).reason).toBe('tool_defect')
  expect(behavioralOutcome(check, '', calls.slice(1), parameters).reason).toBe('wrong_tool_choice')
  expect(behavioralOutcome(check, '', [...calls, { tool: 'remote:read', summary: '' }], parameters)).toMatchObject({ passed: true })
  expect(behavioralOutcome({ ...behavior, expected: { kind: 'tool_parameters', tool: 'read', parameters: { path: 'x' } } },
    '', calls, parameters).reason).toBe('tool_defect')
})
