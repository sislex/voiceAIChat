import { lstat, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { instructionContextId, instructionText, skillText, capabilityText,
  type ChatInstruction, type ModeCapabilities, type SnapshotItem, type SnapshotFile,
  type TurnSnapshotBefore, type TurnSnapshotAfter, type TurnSnapshotDiff, type TurnStage,
  type TurnStageSnapshot, type TurnMeta, type SnapshotToolSchema } from '@voicechat/shared'
import { sourceRevision } from './llm/catalogSize.js'
import { redact } from './operator/operatorMcp.js'
import { stageSnapshotLimits } from './config.js'
import { buildStageSnapshot, type SnapshotDraft } from './turnStageSnapshots.js'

export const digest = (data: string | Buffer) => createHash('sha256').update(data).digest('hex')

export function snapshotItems(instructions: readonly ChatInstruction[], capabilities?: ModeCapabilities | null,
  skills: readonly { name: string; command: string; description?: string | null }[] = []) {
  const items = new Map<string, SnapshotItem>()
  function add(id: string, text: string, source: SnapshotItem['source']) {
    const hash = digest(redact(text))
    items.set(id, { id, source, text, revision: hash, hash })
  }
  for (const item of instructions) add(instructionContextId(item.id), instructionText(item), 'instruction')
  if (capabilities) {
    for (const item of capabilities.skills) add(instructionContextId('mode-skill-' + item.id), skillText(item), 'skill')
    for (const item of capabilities.scenarios) add(instructionContextId('mode-scenario-' + item.id),
      capabilityText({ ...capabilities, skills: [] }, item.id)!, 'scenario')
    for (const item of capabilities.instructions ?? []) add(instructionContextId('mode-instruction-' + item.id), item.text, 'instruction')
  }
  for (const item of skills) add('skill-' + encodeURIComponent(item.name),
    JSON.stringify([item.name, item.command, item.description ?? '']), 'skill')
  return items
}

export function fileInfo(id: string, bytes: Buffer | null): SnapshotFile {
  return bytes ? { id, size: bytes.length, hash: digest(bytes) } : { id, size: null, hash: null, unavailable: true }
}

export interface AttemptInput {
  before: TurnSnapshotBefore
  request?: { system: string; prompt: string; composite: boolean }
}

export function prepareAttempt(data: Omit<TurnSnapshotBefore, 'items' | 'redacted' | 'truncated'>,
  items: Map<string, SnapshotItem>, draft: SnapshotDraft, inline: boolean): AttemptInput {
  const selected = new Map<string, SnapshotItem>()
  const max = stageSnapshotLimits().fieldBytes
  const system = draft.system ?? '', prompt = draft.input ?? ''
  const fields = { system: Buffer.from(system), prompt: Buffer.from(prompt) }
  for (const id of data.attachedItemIds) {
    const item = items.get(id)
    if (item) selected.set(id, item)
  }
  for (const block of data.blocks) {
    for (const id of block.itemIds) {
      if (selected.has(id)) continue
      const item = items.get(id)
      if (item) { selected.set(id, item); continue }
      if (inline || !block.revision) continue
      const text = fields[block.field].subarray(block.offset, block.offset + block.bytes).toString()
      selected.set(id, { id, text, revision: block.revision, hash: digest(redact(text)), source: 'block' })
    }
  }
  const raw = { ...data, items: [...selected.values()] }
  const clean = redact(raw)
  const redacted = JSON.stringify(raw) !== JSON.stringify(clean) || redact(system) !== system || redact(prompt) !== prompt
  let truncated = fields.system.length > max || fields.prompt.length > max
  for (const item of clean.items) {
    if (Buffer.byteLength(item.text) > max) {
      item.text = Buffer.from(item.text).subarray(0, max).toString()
      truncated = true
    }
  }
  if (Buffer.byteLength(JSON.stringify(clean.tools)) > max) {
    clean.tools = []
    clean.parameters.catalogComplete = false
    truncated = true
  }
  return { before: { ...clean, redacted, truncated },
    ...(!inline && !redacted && !truncated && draft.input !== undefined
      ? { request: { system, prompt, composite: !!draft.composite } } : {}) }
}

export function requestPieces(value: string, field: 'system' | 'prompt', blocks: TurnSnapshotBefore['blocks'],
  ref: (value: string) => string) {
  const data = Buffer.from(value)
  const parts: string[] = []
  let start = 0
  for (const block of blocks.filter(b => b.field === field)) {
    if (block.offset < start || block.offset + block.bytes > data.length) throw Error('Invalid snapshot block')
    if (start < block.offset) parts.push(ref(data.subarray(start, block.offset).toString()))
    start = block.offset + block.bytes
    parts.push(ref(data.subarray(block.offset, start).toString()))
  }
  if (start < data.length) parts.push(ref(data.subarray(start).toString()))
  return parts
}

// The private replay recipe stores references, never a second assembled prompt.
export function packAttempt(input: AttemptInput) {
  const blobs = new Map<string, string>()
  function ref(text: string) {
    const hash = digest(text)
    blobs.set(hash, text)
    return hash
  }
  const { before, request } = redact(input)
  const items = before.items.map(({ text, ...item }) => ({ ...item, ref: ref(text) }))
  const pieces = (field: 'system' | 'prompt') => requestPieces(request![field], field, before.blocks, ref)
  const json = JSON.stringify({ before: { ...before, items, tools: ref(JSON.stringify(before.tools)) },
    request: request && { system: pieces('system'), prompt: pieces('prompt'), composite: request.composite } })
  let size = Buffer.byteLength(json)
  for (const content of blobs.values()) size += Buffer.byteLength(content)
  return { json, blobs, size }
}

export function unpackAttempt(json: string, blobs: Map<string | null, string | null>): AttemptInput {
  const { before, request } = JSON.parse(json)
  const read = (hash: string) => {
    const content = blobs.get(hash)
    if (content == null || digest(content) !== hash) throw Error('Missing snapshot content')
    return content
  }
  return { before: { ...before, tools: before.tools == null ? undefined : JSON.parse(read(before.tools)),
    items: before.items?.map(({ ref, ...item }: Omit<SnapshotItem, 'text'> & { ref: string }) => ({ ...item, text: read(ref) })) },
    request: request && { system: request.system.map(read).join(''), prompt: request.prompt.map(read).join(''), composite: request.composite } }
}

export function attemptStage(conversationId: string, turnId: string, saved: AttemptInput & {
  after: TurnSnapshotAfter | null; attempt: number; createdAt: number; expiresAt: number
}): TurnStageSnapshot | null {
  const { before, after, request } = saved
  const row = after?.events.find(event => event.kind === 'model')
  if (!row || !after || !request) return null
  const stage = buildStageSnapshot({ ...row, conversationId, turnId, stageId: 'model', attempt: saved.attempt },
    { system: request.system, input: request.prompt, composite: request.composite,
      blocks: before.blocks, blockOrder: before.blockOrder, orderRevision: before.orderRevision,
      output: after.response, tools: after.reportedTools ?? undefined }, stageSnapshotLimits(), saved.createdAt)
  if (!stage) return null
  stage.expiresAt = saved.expiresAt
  stage.redacted ||= before.redacted || after.redacted
  stage.truncated ||= before.truncated || after.truncated
  stage.replayable &&= !stage.redacted && !stage.truncated
  return stage
}

// These readers exist only while the matching turn grants are live.
type CatalogReader = () => Promise<SnapshotToolSchema[] | undefined>
const live = new Map<string, CatalogReader>()
export function registerSnapshotCatalog(owner: string, id: string, reader: CatalogReader) {
  const key = JSON.stringify([owner, id])
  live.set(key, reader)
  return () => { if (live.get(key) === reader) live.delete(key) }
}
export async function activeSchemas(owner: string, id: string) {
  return live.get(JSON.stringify([owner, id]))?.()
}

export function sandboxInventory(root: string) {
  return inventory(root, async path => {
    const names = await readdir(path, { withFileTypes: true })
    const entries = []
    for (const entry of names) {
      if (entry.isSymbolicLink()) continue
      const info = await lstat(join(path, entry.name))
      if (info.isFile() || info.isDirectory()) entries.push({
        name: entry.name, kind: info.isDirectory() ? 'dir' : 'file', size: info.size, mtime: info.mtimeMs
      })
    }
    return { entries }
  })
}

type Listing = { entries?: Array<{ name: string; kind: string; size: number; mtime: number }> }
type Inventory = Map<string, { size: number; mtime: number }>
export async function inventory(root: string, list: (path: string) => Promise<Listing>): Promise<Inventory | null> {
  const files: Inventory = new Map()
  const queue = ['']
  const deadline = Date.now() + 1500
  try {
    for (let i = 0; i < queue.length; i++) {
      if (queue.length > 128 || files.size > 10000 || Date.now() >= deadline) return null
      const dir = queue[i]!
      let timer: ReturnType<typeof setTimeout> | undefined
      const page = await Promise.race([list(dir ? root.replace(/[\\/]$/, '') + '/' + dir : root),
        new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), deadline - Date.now()) })
      ]).finally(() => clearTimeout(timer))
      if (!page?.entries) return null
      for (const entry of page.entries) {
        if (!entry.name || /[\\/]/.test(entry.name) || ['.', '..'].includes(entry.name)) continue
        const path = dir ? dir + '/' + entry.name : entry.name
        if (entry.kind === 'dir') queue.push(path)
        if (entry.kind === 'file') files.set(path, { size: entry.size, mtime: entry.mtime })
      }
    }
    return files
  } catch { return null }
}

export function workspaceChanges(start: Inventory | null, end: Inventory | null) {
  const changes: TurnSnapshotAfter['changes'] = []
  if (start && end) {
    for (const [path, file] of start) {
      const current = end.get(path)
      if (!current) changes.push({ path, kind: 'deleted', size: file.size })
      else if (file.mtime !== current.mtime || file.size !== current.size) changes.push({ path, kind: 'modified', size: current.size })
    }
    for (const [path, file] of end) if (!start.has(path)) changes.push({ path, kind: 'created', size: file.size })
  }
  return { changes, workspaceComplete: !!start && !!end }
}

export class AttemptEvents {
  private events: TurnStage[] = []
  private calls: TurnSnapshotAfter['calls'] = []
  private response = ''
  private tools: string[] | null = null
  private redacted = false
  private truncated = false
  private terminal?: TurnStage

  record(row: TurnStage, draft: SnapshotDraft) {
    this.events.push(row)
    if (row.kind === 'tool') {
      const result = redact(draft.output ?? '')
      const args = redact(draft.input ?? '')
      this.redacted ||= result !== (draft.output ?? '') || args !== (draft.input ?? '')
      this.calls.push({ stageId: row.stageId, tool: row.toolName, arguments: args.slice(0, 512),
        result: result.slice(0, 1024), hash: digest(result), truncated: args.length > 512 || result.length > 1024 })
    }
    if (row.kind !== 'tool' && row.kind !== 'summary') this.terminal = row
    if (row.kind === 'model' || draft.answer !== undefined) {
      const max = stageSnapshotLimits().fieldBytes
      const output = draft.answer ?? draft.output ?? ''
      const value = redact(output)
      this.redacted ||= value !== output
      this.truncated = Buffer.byteLength(value) > max
      this.response = this.truncated ? Buffer.from(value).subarray(0, max).toString() : value
      this.tools = draft.tools ?? null
    }
  }

  finish(usage: TurnMeta | undefined, workspace: ReturnType<typeof workspaceChanges>): TurnSnapshotAfter {
    const row = this.terminal
    const { inputTokens, outputTokens, cacheReadTokens, cacheCreationTokens, costUsd, durationMs } = usage ?? {}
    const data = { ...workspace, events: this.events.slice().sort((a,b) => a.ordinal - b.ordinal),
      calls: this.calls, response: this.response, reportedTools: this.tools, resolvedModel: row?.model ?? null,
      metrics: { inputTokens, outputTokens, cacheReadTokens, cacheCreationTokens, costUsd, durationMs },
      status: row?.status ?? 'error', reason: row ? row.errorReason : 'unknown' as const }
    const clean = redact(data)
    return { ...clean, redacted: this.redacted || JSON.stringify(data) !== JSON.stringify(clean), truncated: this.truncated }
  }
}

export function diffAttempt(attempt: number, before: TurnSnapshotBefore, current: {
  items: Map<string, SnapshotItem>; files: Map<string, SnapshotFile | null>
  provider: string; model: string; tools?: SnapshotToolSchema[]
  blockOrder?: TurnSnapshotBefore['blockOrder']; orderRevision: string
}): TurnSnapshotDiff {
  const items: TurnSnapshotDiff['items'] = []
  const files: TurnSnapshotDiff['files'] = []
  const unavailable: string[] = []
  for (const item of before.items) {
    const next = current.items.get(item.id)
    if (!next && item.source === 'block') { unavailable.push(item.id); continue }
    if (next?.revision !== item.revision || next?.hash !== item.hash)
      items.push({ id: item.id, before: item.revision, current: next?.revision ?? null })
  }
  for (const file of before.files) {
    const next = current.files.get(file.id)
    if (next === null) files.push({ id: file.id, kind: 'deleted' })
    else if (!next?.hash || !file.hash) files.push({ id: file.id, kind: 'unavailable' })
    else if (next.hash !== file.hash || next.size !== file.size) files.push({ id: file.id, kind: 'modified' })
  }
  const schemas = (tools: SnapshotToolSchema[]) => sourceRevision(tools.map(tool => sourceRevision(tool)).sort())
  return { attempt, items, files, unavailable,
    blockOrderChanged: before.orderRevision !== current.orderRevision ||
      sourceRevision(before.blockOrder ?? null) !== sourceRevision(current.blockOrder ?? null),
    modelChanged: before.provider !== current.provider || before.model !== current.model,
    toolsChanged: current.tools ? schemas(before.tools) !== schemas(current.tools) : null }
}
