export type BuiltinKind = 'instruction' | 'toolDescription' | 'modeText' | 'dispatcherPrompt'

export interface BuiltinItem {
  id: string
  kind: BuiltinKind
  file: string
  editable: boolean
  reason?: string
  markers: string[]
  toolName?: string
  revision: number
  hash: string
  overridden: boolean
}

export interface BuiltinRevision {
  id: string
  revision: number
  author: string
  createdAt: number
  hash: string
  comment: string
  text: string | null
}

export interface BuiltinOverride {
  text: string
  comment?: string
  expectedRevision: number
}

export interface BuiltinItemDetail extends BuiltinItem {
  defaultText: string
  text: string
  history: BuiltinRevision[]
}
