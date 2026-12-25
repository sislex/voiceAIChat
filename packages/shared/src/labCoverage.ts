import type { LabAssertion, LabCheck } from './lab'

export type LabCheckStatus = 'passed' | 'failed' | 'stale' | 'missing'
export type LabCoverageScope = 'item' | 'mode' | 'stage' | 'scenario'
export type LabFailureReason = 'tool_defect' | 'wrong_tool_choice' | 'false_trigger'
export type LabMcpServer = 'history' | 'remote' | 'console'

export type LabProbe =
  | { type: 'tool_schema'; schema: Record<string, unknown> }
  | { type: 'mcp'; server: LabMcpServer }
  | { type: 'permission'; agentId: string; expected: boolean }
  | { type: 'data'; maxBytes: number; maxAgeMs?: number }
  | { type: 'condition'; input: string; contains: string; expected: boolean }
  | { type: 'conflict'; first: LabRule; second: LabRule }

export interface LabRule { contains: string; action: string; effect: 'allow' | 'deny' }

export type LabStudioCheck = { itemId: string; dependencies?: string[] } & (
  | { kind: 'technical'; probe: LabProbe }
  | { kind: 'behavioral'; expected: LabAssertion | { kind: 'tool_parameters'; tool: string; parameters: Record<string, unknown> } }
)

export interface LabCheckOutcome {
  kind: string
  passed: boolean
  detail: string
  reason?: LabFailureReason
  index?: number
  /** Target and exact dependencies at evaluation time. */
  revisions?: Record<string, string>
}

export interface LabCoverageRow {
  itemId: string
  scope: LabCoverageScope
  revision: string
  status: LabCheckStatus
}
export interface LabCoverageCheck {
  experimentId: string
  taskId: string
  variantId: string
  runId: string
  itemId: string
  index: number
  expected: LabCheck
  last: LabCheckOutcome
  status: LabCheckStatus
}
export interface LabCoverageDetail extends LabCoverageRow { checks: LabCoverageCheck[] }
export type LabStatusCounts = Record<LabCheckStatus, number>
export interface LabCoverage {
  scope: LabCoverageScope
  counts: LabStatusCounts
  items: LabCoverageRow[]
  gaps: string[]
  trend: Array<{ runId: string; finishedAt: number; counts: LabStatusCounts }>
}
export interface LabAffectedRequest { itemId: string; fromRevision: string | number; toRevision: string | number }
export interface LabAffectedResponse { affected: LabCoverageCheck[] }
