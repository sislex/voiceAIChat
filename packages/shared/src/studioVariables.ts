export const STUDIO_VARIABLE_SCOPES = ['personal', 'project', 'mode', 'system'] as const
export type StudioVariableScope = typeof STUDIO_VARIABLE_SCOPES[number]
export const STUDIO_VARIABLE_NAME = /^[A-Z][A-Z0-9_]{1,47}$/
export const STUDIO_VARIABLES = '/api/studio/variables'

export interface StudioVariableContext {
  scope: StudioVariableScope
  projectId?: string
  modeId?: string
}

export type StudioVariable = StudioVariableContext & {
  id: string
  name: string
  hasValue: boolean
  description: string
  updatedBy: string
  updatedAt: number
  version: number
} & ({ kind: 'variable', value?: string } | { kind: 'secret', value?: never })

export interface StudioVariableWrite extends StudioVariableContext {
  name: string
  kind: StudioVariable['kind']
  value: string
  description?: string
  expectedVersion: number
}
