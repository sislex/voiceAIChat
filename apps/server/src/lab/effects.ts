import { demoSource } from './demoSource.js'
import { randomUUID } from 'node:crypto'
import { Readable } from 'node:stream'
import type { FastifyInstance } from 'fastify'
import { CAPABILITY_LOAD_TOOL, operatorToolLevel, type LabIsolation, type LabToolEffect, type LlmRequest } from '@voicechat/shared'
import { redact } from '../operator/operatorMcp.js'
import { recordLabCall, rehearsalResult } from './rehearsal.js'
import { LabSandbox, UnsafeLabPath } from './sandbox.js'

const slots = ['kbMcpUrl', 'historyMcpUrl', 'webMcpUrl', 'previewMcpUrl', 'consoleMcpUrl',
  'makeMcpUrl', 'imageStudioMcpUrl', 'kanbanMcpUrl'] as const
type Slot = typeof slots[number] | 'remote'
const reads: Partial<Record<Slot, string[]>> = {
  kbMcpUrl: ['search', 'document', 'topics', 'usage', 'machines', 'projects', 'runtime_context', 'user_settings', 'machine_stands', 'page_check', 'research', CAPABILITY_LOAD_TOOL],
  historyMcpUrl: ['history_search', 'history_get', 'attachments_list', 'attachment_read'],
  kanbanMcpUrl: ['kanban_context', 'kanban_board', 'kanban_columns', 'kanban_task_get', 'kanban_search_tasks', 'kanban_find_similar',
    'kanban_operator_queue', 'kanban_run_get', 'kanban_run_log', 'task_comments', 'machines_load', 'project_api_get'],
  makeMcpUrl: ['make_list_files', 'make_read_file', 'make_current_context', 'make_attachments_list'],
  webMcpUrl: ['search', 'web_search'],
  remote: ['machines', 'historical_evidence_verify', 'read', 'grep']
}

/**
 * Reads a background repeat may do for real, as the turn of the user did. Its browser has no page of the user, so
 * only the questions about the browser itself are here; opening or reading a page stays external.
 */
const liveReadTools: Partial<Record<Slot, string[]>> = {
  remote: ['read', 'grep', 'image'],
  previewMcpUrl: ['status', 'browser_capabilities'],
  webMcpUrl: ['web_fetch', 'web_open']
}

/** Tools that reach only the stands of the conversation; an attempt with files has one stand, its own copy. */
const copyTools = ['stands_list', 'stand_files', 'stand_check', 'stand_git']

/** Changes of the files Make keeps for the conversation itself, and checks of them. */
const workshopTools = ['make_apply_changes', 'make_edit_file', 'make_write_file', 'make_import_file', 'make_delete_file', 'make_rename_file',
  'make_check', 'make_remember', 'make_notes_read', 'make_notes_update', 'make_read_binary', 'make_ui_catalog', 'stands_list']

export function labEffect(slot: Slot, name: string): LabToolEffect {
  if (slot === 'kbMcpUrl' && operatorToolLevel(name) === 'read') return 'read'
  if (slot === 'remote' && (name === 'write' || name === 'edit')) return 'sandbox'
  return reads[slot]?.includes(name) ? 'read' : 'external'
}

const grants = new Map<string, { run: LabEffects; slot: Slot; url: string | null }>()
const active = new Map<string, LabEffects>()
export const labEffects = (id: string) => active.get(id)

export class LabEffects {
  readonly isolation: LabIsolation = { sandbox: true, blockedEffects: [], cleaned: false }
  readonly abort = new AbortController()
  get blocked() { return this.isolation.blockedEffects.length > 0 }
  get preventsRetry() { return this.blocked || !!this.isolation.allowedEffects?.length }
  /** The only stand of the conversation is a disposable copy: its files may be changed. */
  copy: { number: number } | null = null
  /** The conversation has its own disposable copy of the project files of Make. */
  workshop = false
  /** A background repeat reads the files of the machine as the turn of the user did; it still changes nothing. */
  liveReads = false
  private pending = new Set<Promise<unknown>>()
  private constructor(readonly id: string, readonly files: LabSandbox, readonly rehearsal: boolean, readonly replay: boolean, readonly machine?: string, readonly demo = false, readonly machineName?: string) {}

  static async create(id: string, rehearsal: boolean, replay: boolean, execTarget?: string, demo = false, machineName?: string) {
    // An implicit operator default must never grant command access.
    const machine = !replay && !rehearsal && execTarget?.trim() && execTarget !== 'none' && execTarget === execTarget.trim()
      ? execTarget : undefined
    const run = new LabEffects(id, await LabSandbox.create(), rehearsal, replay, machine, demo, machine ? machineName : undefined)
    active.set(id, run)
    return run
  }

  /** Replace the original grants, including those for independently hosted MCP services. */
  restrict(request: LlmRequest, base?: string) {
    if (this.abort.signal.aborted) throw Error('Lab run stopped')
    request.cwd = this.files.root
    request.sessionId = null
    request.executionDisabled = true
    delete request.webConversationId
    delete request.nativeWebSearch
    delete request.makeSources
    const wrap = (slot: Slot, url: string | null) => {
      if (!base) throw Error('Lab MCP unavailable')
      const key = randomUUID()
      const endpoint = new URL(base)
      endpoint.pathname = endpoint.pathname.replace(/\/[^/]+$/, '/lab')
      endpoint.search = '?grant=' + key
      grants.set(key, { run: this, slot, url })
      return endpoint.href
    }
    if (this.replay) {
      delete request.attachments
      delete request.toolOnly
      request.textOnly = true
      delete request.remote
      for (const slot of slots) delete request[slot]
      return
    }
    if (this.demo) {
      for (const slot of slots) delete request[slot]
      delete request.textOnly
      request.toolOnly = true
      request.systemPrompt = 'Use only the supplied read tool for the isolated demo file.'
      request.remote = { agentName: 'studio-demo', mcpUrl: wrap('remote', null) }
      return
    }
    if (!request.textOnly) request.toolOnly = true
    if (request.remote) {
      request.remote = { ...request.remote, mcpUrl: wrap('remote', request.remote.mcpUrl) }
      delete request.remote.ciMcpUrl
    }
    for (const slot of slots) {
      const url = request[slot]
      if (url) request[slot] = wrap(slot, url)
    }
  }

  async call(slot: Slot, name: string, args: Record<string, unknown>, dispatch: (pinned?: Record<string, unknown>) => Promise<unknown>, remoteAgent?: string) {
    if (this.abort.signal.aborted) throw Error('Lab run stopped')
    // This decision precedes dispatch, even if the runner has not emitted tool activity yet.
    const machine = this.machine
    const remote = slot === 'remote' && name === 'bash' && remoteAgent === machine
    const operator = slot === 'kbMcpUrl' && name === 'operator_machine_exec'
    // The tool schema offers a machine name or id. Both only confirm the selected machine: dispatch is pinned to it.
    const selected = args.machine === undefined || args.machine === machine ||
      (!!this.machineName && args.machine === this.machineName)
    if (machine && (remote || operator) && selected &&
        (args.agentId === undefined || args.agentId === machine)) {
      // Count before forwarding: a lost response must not trigger another command.
      this.isolation.allowedEffects ??= []
      const allowed = this.isolation.allowedEffects
      const previous = allowed.find(entry => entry.tool === name)
      if (previous) previous.count++
      else allowed.push({ tool: name, effect: 'machine', count: 1 })
      const pinned = { ...args }
      if (operator) pinned.agentId = machine
      else delete pinned.machine
      return dispatch(pinned)
    }
    if (this.copy && slot === 'makeMcpUrl' && copyTools.includes(name)) return dispatch()
    // With a project the notes are those of the project, not of the copy.
    if (this.workshop && slot === 'makeMcpUrl' && workshopTools.includes(name) && args.projectId === undefined) return dispatch()
    if (this.workshop && slot === 'remote' && (name === 'attachment_to_make' || name === 'machine_to_make')) return dispatch()
    if (this.liveReads && liveReadTools[slot]?.includes(name)) return dispatch()
    let effect = labEffect(slot, name)
    const file = slot === 'remote' && ['read', 'grep', 'write', 'edit'].includes(name)
    if (!this.replay && file) {
      const task = this.files.call(name, args)
      this.pending.add(task)
      try { return { value: await task } }
      catch (error) {
        if (error instanceof UnsafeLabPath) effect = 'external'
        else return { error: true, value: 'File unavailable or invalid edit in the lab sandbox' }
      }
      finally { this.pending.delete(task) }
    } else if (!this.replay && effect === 'read') return dispatch()

    const tool = redact(name)
    const blocked = this.isolation.blockedEffects
    const previous = blocked.find(entry => entry.tool === tool && entry.effect === effect)
    if (previous) previous.count++
    else blocked.push({ tool, effect, count: 1 })
    const summary = typeof args.command === 'string' ? redact(args.command) : tool
    if (this.rehearsal && !this.replay && name !== 'read' && name !== 'grep') {
      recordLabCall(this.id, tool, summary)
      return { value: rehearsalResult(tool, redact(args), summary) }
    }
    // File tools see only the sandbox even when shell access to the selected machine is granted.
    const hint = machine && file && remoteAgent === machine
      ? '. File tools see only the sandbox in this run; read files of the selected machine with bash' : ''
    return { error: true, value: 'Blocked by laboratory isolation: ' + tool + hint }
  }

  stop() {
    this.abort.abort()
    for (const [key, grant] of grants) if (grant.run === this) grants.delete(key)
  }

  async close(retention: number, onClean: () => Promise<void>) {
    this.stop()
    active.delete(this.id)
    await Promise.allSettled(this.pending)
    const clean = async () => { this.isolation.cleaned = await this.files.remove() }
    if (retention > 0) {
      setTimeout(() => { void clean().then(onClean).catch(() => undefined) }, Math.min(retention, 2147483647)).unref()
    } else await clean()
    return this.isolation
  }
}

/** Stateless streamable HTTP. Never relay arbitrary JSON-RPC batches, headers or destinations. */
export function registerLabMcp(app: FastifyInstance) {
  app.post<{ Querystring: { grant?: string } }>('/mcp/lab', async (req, reply) => {
    const grant = grants.get(req.query.grant ?? '')
    if (!grant) return reply.code(403).send()
    const { run, url, slot } = grant
    const body = req.body as { method?: string; id?: unknown; params?: { name?: string; arguments?: Record<string, unknown> } }
    if (!body || Array.isArray(body) || typeof body.method !== 'string') return reply.code(400).send()
    if (url === null) return demoSource(body, reply)
    const relay = async (pinned?: Record<string, unknown>) => {
      const response = await fetch(url, {
        method: 'POST', redirect: 'error', signal: run.abort.signal,
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
        body: JSON.stringify(pinned ? { ...body, params: { ...body.params, arguments: pinned } } : body)
      })
      reply.code(response.status).type(response.headers.get('content-type') ?? 'application/json')
      return response.body ? Readable.from(response.body as unknown as AsyncIterable<Uint8Array>) : null
    }
    try {
      if (['initialize', 'notifications/initialized', 'ping', 'tools/list'].includes(body.method)) return await relay()
      const name = body.params?.name
      if (body.method !== 'tools/call' || typeof name !== 'string') return reply.code(400).send()
      const remoteAgent = slot === 'remote' ? new URL(url).searchParams.get('agent') ?? undefined : undefined
      const out = await run.call(slot, name, body.params?.arguments ?? {}, relay, remoteAgent)
      if (out === null || out instanceof Readable) return out
      const result = out as { value: unknown; error?: boolean }
      return { jsonrpc: '2.0', id: body.id, result: { isError: !!result.error,
        content: [{ type: 'text', text: typeof result.value === 'string' ? result.value : JSON.stringify(result.value) }] } }
    } catch { return reply.code(502).send({ error: 'Lab tool unavailable' }) }
  })
}
