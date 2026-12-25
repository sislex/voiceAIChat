export const STUDIO_GRAPH_RUN = '/api/studio/graphs/run'
export const STUDIO_GRAPH_PROGRAMS = ['copy', 'merge', 'check'] as const

/** Closed objects with a bounded JSON Schema vocabulary. */
export interface StudioGraphSchema {
  type: 'object'
  properties: Record<string, { type: 'string' | 'number' | 'integer' | 'boolean' | 'object' | 'array' }>
  required: string[]
  additionalProperties: false
}

export interface StudioGraphNode {
  id: string
  goal: string
  parent?: string
  dependsOn: string[]
  executor: { kind: 'program'; tool: typeof STUDIO_GRAPH_PROGRAMS[number] }
    | { kind: 'model'; provider: 'claude' | 'codex'; model: string }
  items?: { id: string; version: string }[]
  systemMessage?: string
  done: string
  inputSchema: StudioGraphSchema
  outputSchema: StudioGraphSchema
  inputs: Record<string, { value: unknown } | { from: string; field?: string }>
  writes: string[]
  budget: { maxBytes: number; timeoutMs: number }
}

export interface StudioGraphRequest {
  parallelism: number
  nodes: StudioGraphNode[]
}

export interface StudioGraphStep {
  id: string
  status: 'blocked' | 'failed' | 'completed'
  start?: number
  finish?: number
  output?: Record<string, unknown>
  error?: string
  conflicts?: { key: string; writers: string[] }[]
}

export interface StudioGraphRun {
  plan: StudioGraphRequest
  steps: StudioGraphStep[]
  peakParallelism: number
}
