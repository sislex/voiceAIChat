export const DEFAULT_BLOCK_ORDER = [
  'rules', 'knowledge', 'project', 'task', 'board', 'personalization',
  'instructions', 'skills', 'environment', 'history', 'currentMessage'
] as const

export type BlockGroup = typeof DEFAULT_BLOCK_ORDER[number]
export type BlockOrder = readonly BlockGroup[]
export interface BlockOrderRevision {
  orderRevision: string
  blockOrder: BlockOrder | null
  at: number
}

export function blockOrderIssues(value: unknown): string[] {
  if (!Array.isArray(value)) return ['blockOrder must be an array of group names']
  const issues: string[] = []
  const seen = new Set<string>()
  for (const [index, group] of value.entries()) {
    if (!DEFAULT_BLOCK_ORDER.includes(group)) issues.push('Unknown group at index ' + index)
    else if (seen.has(group)) issues.push('Duplicate group: ' + group)
    else seen.add(group)
  }
  for (const group of DEFAULT_BLOCK_ORDER) if (!seen.has(group)) issues.push('Missing group: ' + group)
  if (value[0] !== 'rules') issues.push('Safety rules and system restrictions must be first (rules)')
  return issues
}
