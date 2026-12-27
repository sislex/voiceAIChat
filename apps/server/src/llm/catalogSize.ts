// Only Core-issued turn URLs. Never log the URL, headers or returned definitions.
import { createHash } from 'node:crypto'

export function sourceRevision(value: unknown): string {
  const json = JSON.stringify(value, (_, item) => item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item)
  return createHash('sha256').update(json).digest('hex')
}

async function list(url: string, signal: AbortSignal, transport: typeof fetch) {
  const response = await transport(url, {
    method: 'POST', redirect: 'error', signal,
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} })
  })
  if (!response.ok || !response.body) {
    await response.body?.cancel()
    throw Error('unavailable')
  }
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let raw = '', bytes = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      bytes += value.byteLength
      if (bytes > 1024 * 1024) throw Error('large catalog')
      raw += decoder.decode(value, { stream: true })
    }
  } finally { await reader.cancel() }
  raw += decoder.decode()
  const events = response.headers.get('content-type')?.includes('text/event-stream')
    ? raw.split(/\r?\n\r?\n/).map(event => event.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5)).join('\n')).filter(Boolean)
    : [raw]
  const result = events.map(line => JSON.parse(line)).find(item => item?.id === 1)?.result
  if (!Array.isArray(result?.tools)) throw Error('missing list')
  const methods: string[] = [], outputs: string[] = []
  let chars = 0, definitionBytes = 0
  for (const tool of result.tools) {
    if (typeof tool?.name !== 'string' || !tool.inputSchema) throw Error('invalid definition')
    methods.push(sourceRevision([tool.name, tool.description, tool.inputSchema]))
    if (tool.outputSchema) outputs.push(sourceRevision([tool.name, tool.outputSchema]))
    const definition = JSON.stringify({ name: tool.name, description: tool.description, inputSchema: tool.inputSchema })
    chars += definition.length
    definitionBytes += Buffer.byteLength(definition)
  }
  const schemas = result.tools.map((tool: { name: string; inputSchema: unknown; outputSchema?: unknown }) =>
    ({ name: tool.name, inputSchema: tool.inputSchema, outputSchema: tool.outputSchema }))
  return { definitions: result.tools as Array<{ name: string; inputSchema: unknown; description?: unknown }>, schemas, methods: methods.sort(), outputs: outputs.sort(), chars, definitionBytes, count: result.tools.length as number, complete: !result.nextCursor }
}

export async function catalogSize(urls: string[], transport: typeof fetch = fetch,
  observe?: (schemas: import('@voicechat/shared').SnapshotToolSchema[]) => void,
  inspect?: (index: number, definitions?: Array<{ name: string; inputSchema: unknown; description?: unknown }>) => void) {
  const signal = AbortSignal.timeout(2500)
  const unique = [...new Set(urls)]
  const pages = await Promise.allSettled(unique.map(url => list(url, signal, transport)))
  if (inspect) {
    for (const [index, page] of pages.entries()) {
      if (page.status === 'fulfilled' && !page.value.complete) continue
      try { inspect(urls.indexOf(unique[index]!), page.status === 'fulfilled' ? page.value.definitions : undefined) }
      catch { /* Optional metadata must never interrupt a turn. */ }
    }
  }
  let chars = 0, count = 0, complete = true, received = false
  const bytesByEndpoint: { index: number; bytes: number }[] = []
  let bytes = 0
  for (const [index, page] of pages.entries()) {
    if (page.status === 'rejected') { complete = false; continue }
    received = true
    bytes += page.value.definitionBytes
    bytesByEndpoint.push({ index: urls.indexOf(unique[index]!), bytes: page.value.definitionBytes })
    chars += page.value.chars
    count += page.value.count
    complete &&= page.value.complete
  }
  if (!received) return undefined
  const size = { chars, count, complete, bytes, bytesByEndpoint }
  if (!complete) return { ...size, methods: undefined, outputs: undefined }
  const catalogs = pages.flatMap(page => page.status === 'fulfilled' ? [page.value] : [])
  observe?.(catalogs.flatMap(page => page.schemas))
  return { ...size,
    methods: sourceRevision(catalogs.map(page => page.methods)),
    outputs: sourceRevision(catalogs.map(page => page.outputs))
  }
}
