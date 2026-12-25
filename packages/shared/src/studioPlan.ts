export const STUDIO_PLAN_STATUSES = ['Готово', 'Частично', 'Запланировано', 'В работе', 'Отложено'] as const
export type StudioPlanStatus = typeof STUDIO_PLAN_STATUSES[number]

export interface StudioPlanTask {
  number: string
  title: string
  status: StudioPlanStatus
  server: string
  ui: string
  check: string
  evidence: string
}

export interface StudioPlanSection {
  number: number
  title: string
  tasks: StudioPlanTask[]
}

export interface StudioPlan {
  sections: StudioPlanSection[]
  version: number
  author: string | null
  updatedAt: number | null
}

export interface StudioPlanVersions {
  versions: StudioPlan[]
}

export type StudioPlanImport =
  | { sections: StudioPlanSection[]; expectedVersion?: number }
  | { restoreVersion: number; expectedVersion: number }

export interface StudioPlanTaskUpdate {
  expectedVersion: number
  status?: StudioPlanStatus
  evidence?: string
}

export const STUDIO_REMARK_STATUSES = ['open', 'resolved'] as const
export interface StudioPlanRemark {
  id: string
  author: string
  text: string
  status: typeof STUDIO_REMARK_STATUSES[number]
  createdAt: number
  updatedAt: number
  updatedBy: string
}

export type StudioPlanRemarkCreate = Pick<StudioPlanRemark, 'text'>
export type StudioPlanRemarkUpdate = Partial<Pick<StudioPlanRemark, 'text' | 'status'>>
export interface StudioPlanRemarks {
  remarks: StudioPlanRemark[]
}
