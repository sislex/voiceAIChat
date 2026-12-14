import { describe, it, expect } from 'vitest'
import { parseCodexLine, parseCodexActivity } from './codexStream'

describe('parseCodexLine', () => {
  it('thread.started → session', () => {
    expect(parseCodexLine(JSON.stringify({ type: 'thread.started', thread_id: 't1' }))).toEqual({
      kind: 'session',
      sessionId: 't1'
    })
  })

  it('item.completed agent_message → message с текстом', () => {
    const line = JSON.stringify({
      type: 'item.completed',
      item: { id: 'item_0', type: 'agent_message', text: 'Привет' }
    })
    expect(parseCodexLine(line)).toEqual({ kind: 'message', text: 'Привет' })
  })

  it('turn.completed → result с токенами', () => {
    const line = JSON.stringify({
      type: 'turn.completed',
      usage: { input_tokens: 100, output_tokens: 5 }
    })
    const ev = parseCodexLine(line)
    expect(ev).toMatchObject({ kind: 'result', isError: false })
    expect(ev && ev.kind === 'result' && ev.meta).toMatchObject({ inputTokens: 100, outputTokens: 5 })
  })

  it('turn.completed keeps the raw thread totals in codexThreadUsage', () => {
    // Codex reports the cumulative totals of the thread here; the server needs
    // them untouched to subtract the previous turn later.
    const line = JSON.stringify({
      type: 'turn.completed',
      usage: { input_tokens: 1_000, cached_input_tokens: 800, cache_write_input_tokens: 50, output_tokens: 20 }
    })
    const ev = parseCodexLine(line)
    expect(ev && ev.kind === 'result' && ev.meta).toEqual({
      inputTokens: 1_000,
      cacheReadTokens: 800,
      cacheCreationTokens: 50,
      outputTokens: 20,
      codexThreadUsage: { inputTokens: 1_000, cacheReadTokens: 800, cacheCreationTokens: 50, outputTokens: 20 }
    })
  })

  it('extracts last_token_usage separately from cumulative thread totals', () => {
    const ev = parseCodexLine(JSON.stringify({ type: 'turn.completed', usage: {
      total_token_usage: { input_tokens: 1000, output_tokens: 20 },
      last_token_usage: { input_tokens: 125, output_tokens: 5 }
    } }))
    expect(ev && ev.kind === 'result' && ev.meta).toMatchObject({
      inputTokens: 1000,
      contextInputTokens: 125,
      codexThreadUsage: { inputTokens: 1000, outputTokens: 20 }
    })
  })

  it('turn.completed without usage leaves meta empty', () => {
    const ev = parseCodexLine(JSON.stringify({ type: 'turn.completed' }))
    expect(ev && ev.kind === 'result' && ev.meta).toEqual({})
  })

  it('turn.completed с model → meta.model', () => {
    const line = JSON.stringify({
      type: 'turn.completed',
      model: 'gpt-5-codex',
      usage: { input_tokens: 10, output_tokens: 2 }
    })
    const ev = parseCodexLine(line)
    expect(ev && ev.kind === 'result' && ev.meta.model).toBe('gpt-5-codex')
  })

  it('error / turn.failed → error с сообщением', () => {
    expect(parseCodexLine(JSON.stringify({ type: 'error', message: 'oops' }))).toEqual({
      kind: 'error',
      message: 'oops'
    })
    expect(
      parseCodexLine(JSON.stringify({ type: 'turn.failed', error: { message: 'boom' } }))
    ).toEqual({ kind: 'error', message: 'boom' })
  })

  it('мусор / незначимое → null или ignore', () => {
    expect(parseCodexLine('не json')).toBeNull()
    expect(parseCodexLine(JSON.stringify({ type: 'turn.started' }))).toEqual({ kind: 'ignore' })
  })
})

describe('parseCodexActivity', () => {
  it('agent_message → null (ответ не дублируем)', () => {
    const line = JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'x' } })
    expect(parseCodexActivity(line)).toBeNull()
  })

  it('command_execution → tool_use с командой', () => {
    const line = JSON.stringify({
      type: 'item.completed',
      item: { type: 'command_execution', command: 'ls -la', aggregated_output: 'a\nb' }
    })
    const e = parseCodexActivity(line)!
    expect(e.kind).toBe('tool_use')
    expect(e.summary).toContain('ls -la')
    // Собственный запуск команды codex — та же роль, что у встроенного Bash.
    expect(e.tool).toBe('shell')
  })

  it('mcp_tool_call → сырое имя инструмента в tool (для счётчика вызовов)', () => {
    const line = JSON.stringify({
      type: 'item.completed',
      item: { type: 'mcp_tool_call', server: 'remote', tool: 'read', arguments: { path: 'a.ts' } }
    })
    const e = parseCodexActivity(line)!
    expect(e.kind).toBe('tool_use')
    expect(e.tool).toBe('remote:read')
  })

  it('reasoning → thinking', () => {
    const line = JSON.stringify({ type: 'item.completed', item: { type: 'reasoning', text: 'думаю' } })
    expect(parseCodexActivity(line)!.kind).toBe('thinking')
  })

  it('turn.completed → result', () => {
    expect(parseCodexActivity(JSON.stringify({ type: 'turn.completed' }))!.kind).toBe('result')
  })
})

describe('Codex command lifecycle telemetry', () => {
  it('preserves a correlated start without double-counting tool calls', () => {
    const item = { id: 'item_7', type: 'command_execution', command: 'pwd' }
    expect(parseCodexActivity(JSON.stringify({ type: 'item.started', item }))).toMatchObject({
      kind: 'other', toolUseId: 'item_7', summary: '$ pwd'
    })
    expect(parseCodexActivity(JSON.stringify({ type: 'item.completed', item }))).toMatchObject({
      kind: 'tool_use', tool: 'shell'
    })
  })
  it('preserves MCP starts but ignores message starts', () => {
    expect(parseCodexActivity(JSON.stringify({ type: 'item.started', item: { id: 'm1', type: 'mcp_tool_call', server: 'remote', tool: 'read' } }))).toMatchObject({ kind: 'other', toolUseId: 'm1' })
    expect(parseCodexActivity(JSON.stringify({ type: 'item.started', item: { id: 'a1', type: 'agent_message' } }))).toBeNull()
  })
})
