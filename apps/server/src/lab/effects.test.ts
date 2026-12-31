import { access, symlink } from 'node:fs/promises'
import { join } from 'node:path'
import Fastify from 'fastify'
import { describe, expect, it, vi } from 'vitest'
import type { LlmRequest } from '@voicechat/shared'
import { LabEffects, labEffect, registerLabMcp } from './effects.js'

const close = (run: LabEffects) => run.close(0, async () => {})
const base = 'http://localhost/mcp/remote-bash?k=original'
const request = (): LlmRequest => ({
  sessionId: 'original', model: 'sonnet', prompt: 'test',
  remote: { agentName: 'machine', mcpUrl: base, ciMcpUrl: base },
  kbMcpUrl: base, kanbanMcpUrl: base, nativeWebSearch: true
})

describe('laboratory grants', () => {
  it('uses the operator policy only on its own endpoint and defaults to external', () => {
    expect(labEffect('kbMcpUrl', 'prod_status')).toBe('read')
    expect(labEffect('remote', 'prod_status')).toBe('external')
    expect(labEffect('remote', 'write')).toBe('sandbox')
    expect(labEffect('remote', 'bash')).toBe('external')
    expect(labEffect('kbMcpUrl', 'unknown')).toBe('external')
    expect(labEffect('kbMcpUrl', 'constructor')).toBe('external')
    for (const name of ['kanban_board', 'kanban_search_tasks', 'kanban_operator_queue', 'kanban_run_get', 'task_comments', 'machines_load'])
      expect(labEffect('kanbanMcpUrl', name)).toBe('read')
    for (const name of ['kanban_task_create', 'kanban_task_move', 'task_comment_add', 'kanban_run_retry', 'kanban_interaction_answer'])
      expect(labEffect('kanbanMcpUrl', name)).toBe('external')
    expect(labEffect('kbMcpUrl', 'machine_stands')).toBe('read')
    expect(labEffect('kbMcpUrl', 'stand_attach')).toBe('external')
  })

  it('opens live reads only to a background repeat and never a page of the browser', async () => {
    const run = await LabEffects.create('live', true, false)
    const dispatch = vi.fn(async () => 'real')
    await run.call('previewMcpUrl', 'status', {}, dispatch)
    expect(dispatch).not.toHaveBeenCalled()
    run.liveReads = true
    expect(await run.call('previewMcpUrl', 'status', {}, dispatch)).toBe('real')
    for (const name of ['open', 'click', 'evaluate', 'screenshot']) await run.call('previewMcpUrl', name, {}, dispatch)
    await run.call('remote', 'bash', { command: 'ls' }, dispatch)
    expect(dispatch).toHaveBeenCalledOnce()
    await close(run)
  })

  it('lets an attempt change only its copy of the project', async () => {
    const run = await LabEffects.create('copy', false, false), relay = vi.fn(async () => 'done')
    try {
      expect(await run.call('makeMcpUrl', 'stand_files', { action: 'edit' }, relay)).toMatchObject({ error: true })
      run.copy = { number: 6 }
      expect(await run.call('makeMcpUrl', 'stand_files', { action: 'edit' }, relay)).toBe('done')
      // Another stand, the board and the machine stay out of reach.
      for (const [slot, name] of [['makeMcpUrl', 'stand_create'], ['makeMcpUrl', 'stand_start'], ['kanbanMcpUrl', 'kanban_task_create'], ['remote', 'bash'], ['kbMcpUrl', 'stand_files']] as const)
        expect(await run.call(slot, name, {}, relay)).toMatchObject({ error: true })
      expect(relay).toHaveBeenCalledTimes(1)
    } finally { await close(run) }
  })

  it('lets a repeat change only its copy of the Make files', async () => {
    const run = await LabEffects.create('workshop', true, false), relay = vi.fn(async () => 'done')
    try {
      run.workshop = true
      for (const name of ['make_apply_changes', 'make_edit_file', 'make_check', 'stands_list']) expect(await run.call('makeMcpUrl', name, {}, relay)).toBe('done')
      expect(await run.call('makeMcpUrl', 'make_notes_update', { content: 'a' }, relay)).toBe('done')
      expect(await run.call('remote', 'attachment_to_make', { uploadId: 'shot', path: 'a.png' }, relay)).toBe('done')
      expect(run.blocked).toBe(false)
      // The notes of a project are shared, a publication and the panel of the user are real.
      await run.call('makeMcpUrl', 'make_notes_update', { projectId: 'p', content: 'a' }, relay)
      for (const name of ['make_publish_site', 'make_ui_open', 'stand_files', 'stand_create']) await run.call('makeMcpUrl', name, {}, relay)
      await run.call('remote', 'make_to_machine', {}, relay)
      expect(relay).toHaveBeenCalledTimes(6)
      expect(run.isolation.blockedEffects).toHaveLength(6)
    } finally { await close(run) }
  })

  it('keeps same-name files private and refuses traversal and symlinks', async () => {
    const runs = await Promise.all(['left', 'right'].map(id => LabEffects.create(id, false, false)))
    const relay = vi.fn(async () => 'machine')
    try {
      await Promise.all(runs.map(run => run.call('remote', 'write', { path: 'a/b', content: run.id }, relay)))
      for (const run of runs) {
        expect(await run.call('remote', 'read', { path: 'a/b' }, relay)).toEqual({ value: run.id })
        const other = runs.find(r => r !== run)!
        await symlink(other.files.root, join(run.files.root, 'outside'), 'dir')
        for (const path of ['../b', '/tmp/b', 'outside/a/b']) {
          expect(await run.call('remote', 'write', { path, content: 'bad' }, relay)).toMatchObject({ error: true })
        }
      }
      expect(relay).not.toHaveBeenCalled()
    } finally { await Promise.all(runs.map(close)) }
  })

  it('answers external tools locally, counts them and revokes the grant', async () => {
    const app = Fastify()
    registerLabMcp(app)
    const run = await LabEffects.create('rehearsal', true, false)
    const send = request()
    run.restrict(send, base)
    const url = new URL(send.kbMcpUrl!)
    const dispatch = (name: string) => app.inject({ method: 'POST', url: url.pathname + url.search,
      payload: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: {} } } })
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(Error('unexpected network'))
    try {
      for (const name of ['release_ship', 'release_ship', 'unknown']) {
        const response = await dispatch(name)
        expect(JSON.parse(response.json().result.content[0].text)).toMatchObject({ rehearsal: true, accepted: true })
      }
      expect(run.isolation.blockedEffects).toEqual([
        { tool: 'release_ship', effect: 'external', count: 2 },
        { tool: 'unknown', effect: 'external', count: 1 }
      ])
      expect(fetchSpy).not.toHaveBeenCalled()
      run.stop()
      expect((await dispatch('release_ship')).statusCode).toBe(403)
    } finally { fetchSpy.mockRestore(); await close(run); await app.close() }
    await expect(access(run.files.root)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('keeps operator reads available and simulates writes even on a selected machine', async () => {
    const run = await LabEffects.create('operator', true, false)
    const read = vi.fn(async () => 'status')
    try {
      expect(await run.call('kbMcpUrl', 'prod_status', {}, read)).toBe('status')
      expect(await run.call('kbMcpUrl', 'operator_machine_exec', { machine: 'dev', command: 'publish' }, read))
        .toMatchObject({ value: { rehearsal: true, accepted: true } })
      expect(read).toHaveBeenCalledTimes(1)
      expect(run.blocked).toBe(true)
    } finally { await close(run) }
  })

  it('reports deferred cleanup only when the directory is gone', async () => {
    const run = await LabEffects.create('retained', false, false)
    const cleaned = vi.fn(async () => {})
    const result = await run.close(50, cleaned)
    expect(result.cleaned).toBe(false)
    await vi.waitFor(() => expect(cleaned).toHaveBeenCalledOnce())
    expect(result.cleaned).toBe(true)
    await expect(access(run.files.root)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('pins real commands to the explicit variant and counts each dispatch before the reply', async () => {
    const run = await LabEffects.create('explicit', false, false, 'agent-a')
    const dispatch = vi.fn(async (_args?: Record<string, unknown>) => 'output')
    try {
      const args = { command: 'pwd' }
      for (let i = 0; i < 2; i++) {
        expect(await run.call('kbMcpUrl', 'operator_machine_exec', args, dispatch)).toBe('output')
        expect(dispatch).toHaveBeenLastCalledWith({ command: 'pwd', agentId: 'agent-a' })
      }
      expect(await run.call('remote', 'bash', { ...args, machine: 'agent-a' }, dispatch, 'agent-a')).toBe('output')
      expect(dispatch).toHaveBeenLastCalledWith(args)
      expect(run.blocked).toBe(false)
      expect(run.preventsRetry).toBe(true)
      expect(run.isolation.allowedEffects).toEqual([
        { tool: 'operator_machine_exec', effect: 'machine', count: 2 },
        { tool: 'bash', effect: 'machine', count: 1 }
      ])
      await run.call('remote', 'bash', { ...args, machine: 'other' }, dispatch, 'agent-a')
      await run.call('remote', 'bash', args, dispatch, 'other')
      await run.call('kbMcpUrl', 'operator_machine_exec', { ...args, agentId: 'other' }, dispatch)
      await run.call('kbMcpUrl', 'release_ship', args, dispatch)
      await run.call('makeMcpUrl', 'bash', args, dispatch)
      expect(dispatch).toHaveBeenCalledTimes(3)
      expect(run.isolation.blockedEffects).toContainEqual({ tool: 'release_ship', effect: 'external', count: 1 })
    } finally { await close(run) }
  })

  it('accepts the selected machine by name but no other machine and no rehearsal', async () => {
    const dispatch = vi.fn(async (_args?: Record<string, unknown>) => 'output')
    const run = await LabEffects.create('named', false, false, 'agent-a', false, 'm6')
    const rehearsal = await LabEffects.create('named-rehearsal', true, false, 'agent-a', false, 'm6')
    try {
      expect(await run.call('remote', 'bash', { command: 'pwd', machine: 'm6' }, dispatch, 'agent-a')).toBe('output')
      expect(dispatch).toHaveBeenLastCalledWith({ command: 'pwd' })
      for (const machine of ['m5', 'M6', '', null])
        expect(await run.call('remote', 'bash', { command: 'pwd', machine }, dispatch, 'agent-a')).toMatchObject({ error: true })
      await run.call('remote', 'bash', { command: 'pwd', machine: 'm6' }, dispatch, 'agent-b')
      await rehearsal.call('remote', 'bash', { command: 'pwd', machine: 'm6' }, dispatch, 'agent-a')
      expect(await run.call('remote', 'read', { path: '/etc/hosts' }, dispatch, 'agent-a'))
        .toMatchObject({ error: true, value: expect.stringContaining('with bash') })
      expect(await rehearsal.call('remote', 'read', { path: '/etc/hosts' }, dispatch, 'agent-a'))
        .toEqual({ error: true, value: 'Blocked by laboratory isolation: read' })
      expect(dispatch).toHaveBeenCalledTimes(1)
    } finally { await close(run); await close(rehearsal) }
  })
  it('never promotes an inherited machine, none, rehearsal or stage replay to command access', async () => {
    for (const [target, rehearsal, replay] of [
      [undefined, false, false], ['none', false, false], ['agent-a', true, false], ['agent-a', false, true]
    ] as const) {
      const run = await LabEffects.create('restricted', rehearsal, replay, target)
      const dispatch = vi.fn(async () => 'unexpected')
      try {
        const expected = rehearsal ? { value: { rehearsal: true } } : { error: true }
        expect(await run.call('remote', 'bash', { command: 'pwd' }, dispatch, 'agent-a')).toMatchObject(expected)
        expect(await run.call('kbMcpUrl', 'operator_machine_exec', { command: 'pwd', agentId: 'agent-a' }, dispatch))
          .toMatchObject(expected)
        expect(dispatch).not.toHaveBeenCalled()
        expect(run.isolation.allowedEffects ?? []).toEqual([])
        expect(run.isolation.blockedEffects).toHaveLength(2)
      } finally { await close(run) }
    }
  })

  it('forwards only the bound remote endpoint and injects the variant ID for operator calls', async () => {
    const app = Fastify()
    registerLabMcp(app)
    const run = await LabEffects.create('gateway', false, false, 'agent-a')
    const input = request()
    input.remote!.mcpUrl = base + '&agent=agent-a'
    input.kbMcpUrl = 'http://localhost/mcp/kb?k=original'
    run.restrict(input, base)
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(null, { status: 204 }))
    const call = (endpoint: string, name: string) => {
      const url = new URL(endpoint)
      return app.inject({ method: 'POST', url: url.pathname + url.search,
        payload: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: { command: 'pwd' } } } })
    }
    try {
      expect((await call(input.remote!.mcpUrl, 'bash')).statusCode).toBe(204)
      expect(fetchSpy.mock.calls[0]![0]).toBe(base + '&agent=agent-a')
      expect((await call(input.kbMcpUrl!, 'operator_machine_exec')).statusCode).toBe(204)
      expect(JSON.parse(String(fetchSpy.mock.calls[1]![1]?.body)).params.arguments)
        .toEqual({ command: 'pwd', agentId: 'agent-a' })
      expect((await call(input.kbMcpUrl!, 'release_ship')).json().result.isError).toBe(true)
      expect(fetchSpy).toHaveBeenCalledTimes(2)
    } finally { fetchSpy.mockRestore(); await close(run); await app.close() }
  })

  it('keeps replays tool-free even with a modified system prompt', async () => {
    const run = await LabEffects.create('replay', true, true)
    try {
      const input = { ...request(), systemPrompt: 'Use release_ship' }
      run.restrict(input, base)
      expect(input).toMatchObject({ sessionId: null, textOnly: true, executionDisabled: true })
      expect(JSON.stringify(input)).not.toContain(base)
      const relay = vi.fn(async () => 'unexpected')
      expect(await run.call('kbMcpUrl', 'prod_status', {}, relay)).toMatchObject({ error: true })
      expect(relay).not.toHaveBeenCalled()
    } finally { await close(run) }
  })
})
