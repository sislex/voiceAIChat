import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Sql } from '@sislexa/identity/storage-sql/types'
import { VoiceChatDb } from '../db/database.js'
import { migrateMachineStorage } from './storageMigration.js'

describe('machine storage migration', () => {
  let db: VoiceChatDb
  let sql: Sql
  let id: string
  let project: string
  let storage: string
  const from = '/home/me/ChatAI'
  const to = '/home/me/.sislexa/storage'
  const production = from + '/projects/p/environments/production'
  let moved = false
  let linked = false
  const registry = {
    platformOf: () => 'linux',
    isOnline: vi.fn(() => true),
    telemetryOf: () => ({ os: { homePath: '/home/me' } }),
    fsMkdir: vi.fn(async () => ({})),
    fsRead: async () => ({ dataBase64: Buffer.from(JSON.stringify({ id: storage })).toString('base64') }),
    fsList: async (_id: string, dir: string) => ({
      entries: dir.endsWith('.sislexa')
        ? moved ? [{ name: 'storage', kind: 'dir' }] : []
        : moved && !linked ? [] : [{ name: 'ChatAI', kind: linked ? 'symlink' : 'dir' }]
    }),
    fsRename: vi.fn(async () => { moved = true }),
    exec: vi.fn(async () => { linked = true; return { exitCode: 0, timedOut: false } })
  }
  const migrate = () => migrateMachineStorage(db, registry, id)

  beforeEach(async () => {
    vi.clearAllMocks()
    moved = linked = false
    db = new VoiceChatDb(':memory:')
    sql = (db as unknown as { sql: Sql }).sql
    id = (await db.machines.createAgent('alice', 'm')).id
    project = (await db.projects.createProject('alice', { name: 'p' })).id
    storage = (await db.machines.saveMachineStorage('alice', id, from, 1)).id
  })
  afterEach(async () => { await db.close() })

  async function insertMerge(status: string, column = 'merge') {
    await sql.run(`INSERT INTO kanban_columns(id,project_id,name,semantic_type,position,created_at)
      VALUES ('col',?,?,?,0,1)`, [project,column,column])
    await sql.run(`INSERT INTO tasks(id,project_id,column_id,title,position,created_at,updated_at,done_at)
      VALUES ('t',?,'col','Task',0,1,2,?)`, [project,column === 'done' ? 2 : null])
    await sql.run(`INSERT INTO merge_runs(id,project_id,task_id,agent_id,status,triggered_by,source_branch,created_at)
      VALUES ('r',?,'t',?,?,'alice','feature',1)`, [project,id,status])
  }

  it('migrates despite an old decision_required merge on a completed task', async () => {
    await insertMerge('decision_required', 'done')
    expect(await migrate()).toBe('migrated')
    expect(registry.fsRename).toHaveBeenCalledTimes(1)
  })

  it.each(['queued','checking','fetching','merging','resolving_conflicts','kb_update','testing','pushing'])(
    'blocks migration before touching disk during a %s merge', async status => {
      await insertMerge(status)
      expect(await migrate()).toBe('busy')
      expect(registry.fsMkdir).not.toHaveBeenCalled()
      expect(registry.fsRename).not.toHaveBeenCalled()
    }
  )

  it('refuses active runs before touching disk', async () => {
    await sql.run("INSERT INTO ci_runs(id,project_id,task_id,agent_id,status,triggered_by,created_at) VALUES ('r',?,'t',?,'running','alice',1)", [project,id])
    expect(await migrate()).toBe('busy')
    expect(registry.fsMkdir).not.toHaveBeenCalled()
  })

  it('queues offline work, preserves production and scopes every prefix to the machine', async () => {
    registry.isOnline.mockReturnValueOnce(false)
    expect(await migrate()).toBe('offline')
    expect(await db.machines.storageMovePending(id)).toBe(true)
    await sql.run('UPDATE projects SET production_agent_id=?,production_checkout_path=? WHERE id=?', [id,production,project])
    await sql.run(`INSERT INTO project_machines(project_id,agent_id,path,repos_root,directories_json,added_at,added_by)
      VALUES (?,?,?,?,?,1,'alice')`, [project,id,from+'/tree',from+'/repos',JSON.stringify({ paths: [from+'/a',from+'2'] })])
    for (const env of ['test','production']) {
      await sql.run(`INSERT INTO environments(project_id,id,name,machines_json,checkout_path,created_by,created_at,updated_at)
        VALUES (?,?,?,?,?,'alice',1,1)`, [project,env,env,JSON.stringify([id]),env === 'test' ? from+'/test' : production])
    }
    for (const [chat,agent] of [['c',id],['other','elsewhere']]) {
      await sql.run("INSERT INTO conversations(id,title,created_at,updated_at,exec_target,workdir) VALUES (?,'title',1,1,?,?)", [chat,agent,from+'/work'])
    }
    await sql.run(`INSERT INTO conversation_workspaces(conversation_id,project_id,machine_id,storage_id,mode,base_sha,branch,repository_path,state,updated_at)
      VALUES ('c',?,?,?,'legacy','','',?,'ready',1)`, [project,id,storage,from+'/repository'])
    expect(await migrate()).toBe('migrated')
    expect(await migrate()).toBe('unchanged')
    expect(await db.machines.storageMovePending(id)).toBe(false)
    expect(registry.fsRename).toHaveBeenCalledTimes(1)
    expect(registry.exec).toHaveBeenCalledTimes(1)
    expect(registry.fsRename).toHaveBeenCalledWith(id,from,to)
    expect(registry.exec).toHaveBeenCalledWith(id, `ln -s '${to}' '${from}'`, 30000)
    expect(await sql.get('SELECT root_path FROM machine_storages WHERE id=?',[storage])).toEqual({ root_path: to })
    expect(await sql.get('SELECT path,repos_root,directories_json FROM project_machines WHERE agent_id=?',[id])).toEqual({
      path: to+'/tree', repos_root: to+'/repos', directories_json: JSON.stringify({ paths: [to+'/a',from+'2'] })
    })
    expect(await sql.get('SELECT production_checkout_path FROM projects WHERE id=?',[project])).toEqual({ production_checkout_path: production })
    expect(await sql.get("SELECT checkout_path FROM environments WHERE id='production'")).toEqual({ checkout_path: production })
    expect(await sql.get("SELECT checkout_path FROM environments WHERE id='test'")).toEqual({ checkout_path: to+'/test' })
    expect(await sql.get("SELECT workdir FROM conversations WHERE id='c'")).toEqual({ workdir: to+'/work' })
    expect(await sql.get("SELECT workdir FROM conversations WHERE id='other'")).toEqual({ workdir: from+'/work' })
    expect(await sql.get("SELECT repository_path FROM conversation_workspaces WHERE conversation_id='c'")).toEqual({ repository_path: to+'/repository' })
  })

  it('blocks a live Kanban stand', async () => {
    await sql.run('CREATE TABLE IF NOT EXISTS dev_stands(machine_id TEXT, deleted_at INTEGER)')
    await sql.run('INSERT INTO dev_stands(machine_id) VALUES (?)', [id])
    expect(await migrate()).toBe('busy')
    expect(registry.fsRename).not.toHaveBeenCalled()
  })

  it('rolls back SQL changes and reuses a completed filesystem move', async () => {
    await sql.run(`INSERT INTO project_machines(project_id,agent_id,path,directories_json,added_at,added_by)
      VALUES (?,?,?,'{',1,'alice')`, [project,id,from])
    await expect(migrate()).rejects.toThrow()
    expect(await sql.get('SELECT root_path FROM machine_storages WHERE id=?', [storage])).toEqual({ root_path: from })
    await sql.run("UPDATE project_machines SET directories_json='{}' WHERE agent_id=?", [id])
    expect(await migrate()).toBe('migrated')
    expect(registry.fsRename).toHaveBeenCalledTimes(1)
    expect(registry.exec).toHaveBeenCalledTimes(1)
  })

  it('resumes after a disconnect between rename and link', async () => {
    registry.exec.mockRejectedValueOnce(new Error('offline'))
    await expect(migrate()).rejects.toThrow('offline')
    expect(await migrate()).toBe('migrated')
    expect(registry.fsRename).toHaveBeenCalledTimes(1)
  })
})
