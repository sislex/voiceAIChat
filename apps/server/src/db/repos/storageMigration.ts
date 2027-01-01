import type { Sql } from '@sislexa/identity/storage-sql/types'

export async function machineHasActiveRuns(sql: Sql, id: string): Promise<boolean> {
  const active = await sql.get(`SELECT 1 FROM ci_runs r JOIN projects p ON p.id=r.project_id
    WHERE COALESCE(r.agent_id,p.default_agent_id)=? AND r.status IN ('queued','running','awaiting_input')
    UNION ALL SELECT 1 FROM merge_runs WHERE agent_id=?
      AND status IN ('queued','checking','fetching','merging','resolving_conflicts','kb_update','testing','pushing')
    UNION ALL SELECT 1 FROM task_preparation_runs WHERE machine_id=? AND status IN ('queued','running','awaiting_input','waiting_for_answer','validating')
    UNION ALL SELECT 1 FROM ci_test_runs WHERE agent_id=? AND status IN ('queued','running','awaiting_input')
    LIMIT 1`, [id,id,id,id])
  return Boolean(active)
}

export async function machineBusy(sql: Sql, id: string, postgres: boolean): Promise<boolean> {
  if (await machineHasActiveRuns(sql, id)) return true
  // Kanban adds this table to the shared database. Standalone Core may not have it.
  const stands = await sql.get(postgres
    ? "SELECT 1 FROM information_schema.tables WHERE table_schema=current_schema() AND table_name='dev_stands'"
    : "SELECT 1 FROM sqlite_master WHERE type='table' AND name='dev_stands'")
  if (stands && await sql.get('SELECT 1 FROM dev_stands WHERE machine_id=? AND deleted_at IS NULL LIMIT 1', [id])) return true
  const changing = await sql.all<{ machines_json: string }>("SELECT machines_json FROM environments WHERE state IN ('provisioning','removing')")
  return changing.some(row => JSON.parse(row.machines_json).includes(id))
}

export interface StorageMove {
  machineId: string
  storageId: string
  from: string
  to: string
  postgres: boolean
}

export async function commitStorageMove(sql: Sql, move: StorageMove): Promise<void> {
  const { machineId: id, storageId, from, to, postgres } = move
  const windows = from.includes('\\')
  const key = (path: string) => windows ? path.replaceAll('\\', '/').toLowerCase() : path
  const prefix = key(from)
  await sql.transaction(async () => {
    if (await machineBusy(sql, id, postgres)) throw new Error('Machine busy')
    const roots = await sql.all<{ id: string; root_path: string }>('SELECT id,root_path FROM machine_storages WHERE machine_id=?', [id])
    if (!roots.some(row => row.id === storageId && row.root_path === from)) throw new Error('Storage changed')
    const production = await sql.all<{ production_checkout_path: string }>(
      'SELECT production_checkout_path FROM projects WHERE production_agent_id=?', [id])
    const environments = await sql.all<{ project_id: string; id: string; checkout_path: string; machines_json: string; storage_id: string | null }>(
      'SELECT project_id,id,checkout_path,machines_json,storage_id FROM environments')
    const owned = environments.filter(row => row.storage_id
      ? roots.some(root => root.id === row.storage_id)
      : JSON.parse(row.machines_json)[0] === id)
    const protectedPaths = [...production.map(row => row.production_checkout_path),
      ...owned.filter(row => row.id === 'production').map(row => row.checkout_path), process.env.VC_REPO_DIR]
      .filter((path): path is string => !!path).map(path => key(path).replace(/\/+$/, ''))
    const replace = (path: string) => {
      const value = key(path)
      if (value !== prefix && !value.startsWith(prefix + '/')) return path
      if (protectedPaths.some(root => value === root || value.startsWith(root + '/'))) return path
      return to + path.slice(from.length)
    }
    for (const row of roots) {
      const next = replace(row.root_path)
      if (next !== row.root_path) await sql.run('UPDATE machine_storages SET root_path=?,updated_at=? WHERE id=? AND machine_id=?', [next,Date.now(),row.id,id])
    }
    const projects = await sql.all<{ project_id: string; path: string; repos_root: string; directories_json: string }>(
      'SELECT project_id,path,repos_root,directories_json FROM project_machines WHERE agent_id=?', [id])
    for (const row of projects) {
      const dirs = row.directories_json && JSON.stringify(JSON.parse(row.directories_json,
        (_, value: unknown) => typeof value === 'string' ? replace(value) : value))
      await sql.run('UPDATE project_machines SET path=?,repos_root=?,directories_json=? WHERE project_id=? AND agent_id=?',
        [replace(row.path),replace(row.repos_root),dirs,row.project_id,id])
    }
    for (const row of owned) {
      const next = replace(row.checkout_path)
      if (row.id !== 'production' && next !== row.checkout_path) await sql.run(
        'UPDATE environments SET checkout_path=? WHERE project_id=? AND id=?', [next,row.project_id,row.id])
    }
    const conversations = await sql.all<{ id: string; workdir: string }>(`SELECT id,workdir FROM conversations
      WHERE workdir IS NOT NULL AND (exec_target=? OR (exec_target IS NULL AND id IN (
        SELECT conversation_id FROM conversation_workspaces WHERE machine_id=?
        UNION SELECT conversation_id FROM chat_storage_bindings WHERE machine_id=?)))`, [id,id,id])
    for (const row of conversations) {
      const next = replace(row.workdir)
      if (next !== row.workdir) await sql.run('UPDATE conversations SET workdir=? WHERE id=? AND workdir=?', [next,row.id,row.workdir])
    }
    const workspaces = await sql.all<{ conversation_id: string; repository_path: string }>(
      'SELECT conversation_id,repository_path FROM conversation_workspaces WHERE machine_id=?', [id])
    for (const row of workspaces) {
      const next = replace(row.repository_path)
      if (next !== row.repository_path) await sql.run('UPDATE conversation_workspaces SET repository_path=? WHERE conversation_id=? AND machine_id=?', [next,row.conversation_id,id])
    }
    await sql.run('DELETE FROM pending_storage_moves WHERE machine_id=?', [id])
  })
}
