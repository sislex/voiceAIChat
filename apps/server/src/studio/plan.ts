import type { StudioPlan, StudioPlanRemark, StudioPlanSection } from '@voicechat/shared'

export interface PlanSnapshot {
  plan: StudioPlan
  retired: string[]
  remarks: Record<string, StudioPlanRemark[]>
}

export function readSnapshot(raw?: string): PlanSnapshot {
  return raw ? JSON.parse(raw) : {
    plan: { version: 0, author: null, updatedAt: null, sections: [] },
    retired: [],
    remarks: {}
  }
}

export function findTask(plan: StudioPlan, number: string) {
  return plan.sections.find(section => String(section.number) === number.split('.')[0])
    ?.tasks.find(task => task.number === number)
}

function numbers(sections: StudioPlanSection[]) {
  return sections.flatMap(section => section.tasks.map(task => task.number))
}

// Only an archived snapshot can revive a retired task under its original number.
export function replaceSections(current: PlanSnapshot, sections: StudioPlanSection[], restoring: boolean): PlanSnapshot | null {
  const sectionIds = new Set<number>()
  const active = new Set<string>()
  const retired = new Set(current.retired)
  for (const section of sections) {
    if (sectionIds.has(section.number)) return null
    sectionIds.add(section.number)
    for (const { number } of section.tasks) {
      if (!number.startsWith(section.number + '.') || active.has(number)) return null
      if (!restoring && retired.has(number)) return null
      active.add(number)
      retired.delete(number)
    }
  }
  for (const number of numbers(current.plan.sections)) {
    if (!active.has(number)) retired.add(number)
  }
  return { ...current, plan: { ...current.plan, sections }, retired: [...retired] }
}
