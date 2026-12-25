import type { LabRunQuery } from '@voicechat/shared'

/** Apply all filters before pagination, including to runs created before the journal existed. */
export function labPageFilter(pg: boolean, userId: string, query: LabRunQuery) {
  const params: (number | string)[] = [userId]
  const conditions = ['e.user_id = ?']
  const queued = pg ? "CAST(r.result_json::jsonb->>'queuedAt' AS bigint)" : "json_extract(r.result_json, '$.queuedAt')"
  const time = `COALESCE(${queued}, e.created_at)`
  function filter(condition: string, value?: number | string) {
    if (value === undefined) return
    conditions.push(condition)
    params.push(value)
  }
  filter('e.id = ?', query.experimentId)
  filter('r.status = ?', query.status)
  filter(time + ' >= ?', query.from)
  filter(time + ' <= ?', query.to)
  if (query.lane) {
    const variants = pg ? "jsonb_array_elements(e.spec_json::jsonb->'variants')" : "json_each(e.spec_json, '$.variants')"
    const field = (key: string) => pg ? `v.value->>'${key}'` : `json_extract(v.value, '$.${key}')`
    const model = `LOWER(${field('model')})`
    // Keep in sync with labLane in Shared.
    filter(`EXISTS (SELECT 1 FROM ${variants} AS v WHERE ${field('id')} = r.variant_id AND
      CASE WHEN ${model} LIKE '%gemma%' OR ${model} LIKE '%-direct' THEN 'gemma' ELSE ${field('provider')} END = ?)`, query.lane)
  }
  return { params, time, from: `FROM lab_runs r JOIN lab_experiments e ON e.id = r.experiment_id WHERE ${conditions.join(' AND ')}` }
}
