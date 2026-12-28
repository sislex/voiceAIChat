import { execFileSync, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DEFAULT_AGENT_POLICY } from '@voicechat/shared'
import Fastify from 'fastify'
import { expect, it, onTestFinished, vi } from 'vitest'
import { VoiceChatDb } from '../db/database.js'
import { PlanWorkspace } from './workspace.js'
import { registerPlanChanges } from './changes.js'

async function fixture(postgres = false, many = false, move = false) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'plan-')))
  const cwd = join(home, 'repo')
  mkdirSync(cwd)
  const env = { ...process.env, HOME: home, GIT_CONFIG_NOSYSTEM: '1' }
  const git = (...args: string[]) => execFileSync('git', args, { cwd, env, encoding: 'utf8' })
  const file = (name: string) => join(cwd, name)
  git('init', '-q')
  writeFileSync(file('a'), 'original')
  writeFileSync(file('b'), 'remove')
  writeFileSync(file('binary'), Buffer.from([0, 1]))
  git('add', '.')
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'init')
  writeFileSync(file('a'), 'staged')
  git('add', 'a')
  writeFileSync(file('a'), 'base')
  const schema = 'changes_' + randomUUID().replaceAll('-', '')
  const open = (dropSchemaOnClose: boolean) => new VoiceChatDb(join(home, 'history.sqlite'), postgres ? {
    postgres: { url: process.env.VC_TEST_DB_URL!, schema, dropSchemaOnClose }
  } : {})
  let db = open(false)
  const app = Fastify()
  onTestFinished(async () => {
    await app.close()
    await db.close()
    rmSync(home, { recursive: true, force: true })
  })
  await db.ready
  await db.identity.createUser('alice', '', 'admin')
  const { id } = await db.chat.createConversation('alice')
  // Reopen a populated database from before the plan_changes migration.
  await db['sql'].exec('DROP TABLE plan_changes')
  await db.close()
  db = open(true)
  await db.ready
  const agentId = (await db.machines.createAgent('alice', 'test')).id
  await db.chat.setConversationExecTarget('alice', id, agentId, cwd)
  const runtime = {
    isOnline: () => true,
    platformOf: () => 'darwin',
    policyOf: () => DEFAULT_AGENT_POLICY,
    exec: vi.fn(async (_agent: string, command: string) => {
      const result = spawnSync('bash', ['-c', command], { env, encoding: 'utf8' })
      if (result.status) throw new Error(result.stderr)
      return { output: result.stdout, exitCode: result.status, timedOut: false }
    })
  }
  const operationId = randomUUID()
  const copy = await new PlanWorkspace(runtime).open({ cwd, agentId, planId: operationId })
  writeFileSync(join(copy.cwd, 'a'), 'changed')
  writeFileSync(join(copy.cwd, 'new file'), 'added')
  writeFileSync(join(copy.cwd, 'binary'), Buffer.from([0, 2]))
  rmSync(join(copy.cwd, 'b'))
  if (many) for (let i = 0; i < 301; i++) writeFileSync(join(copy.cwd, 'z' + i), 'new')
  await copy.commitStage({ stageId: 'edit', title: 'Changes' })
  const messageId = randomUUID()
  if (move) {
    await db.chat.beginPlanWorkspace('alice', id, messageId, { agentId, cwd, planId: operationId })
    await db.chat.setConversationExecTarget('alice', id, agentId, home)
  }
  const message = await db.chat.addMessage('alice', id, 'ai', 'Answer', '10:00', 'claude', {
    turnId: 'turn', planRun: {
      sourceMessageId: 'source', runs: 1, status: 'done', stages: [],
      changes: { operationId, status: 'pending', files: [], baseCommit: copy.base, headCommit: copy.head }
    }
  }, undefined, undefined, messageId)
  app.decorateRequest('user', null)
  app.addHook('preHandler', async req => {
    req.user = { name: req.headers.authorization ?? 'alice', role: 'admin' } as NonNullable<typeof req.user>
  })
  const turns = { active: (): { conversationId: string; partial: string }[] => [], publishPlan: vi.fn() }
  const service = registerPlanChanges(app, { db, turns, runtime })
  const url = '/api/conversations/' + id + '/plan-changes/' + operationId
  const post = (action = 'apply', user = 'alice') =>
    app.inject({ method: 'POST', url, headers: { authorization: user }, payload: { action } })
  const stored = async () => (await db.chat.getMessage('alice', id, message.id))?.meta?.planRun?.changes
  const interrupt = (status = 'applying') =>
    db['sql'].run('UPDATE plan_changes SET status = ? WHERE operation_id = ?', [status, operationId])
  runtime.exec.mockClear()
  return { app, url, git, file, db, id, post, stored, runtime, turns, service, interrupt, copy }
}

it('uses the original worktree location when settings change before publication', async () => {
  const { db, id, stored, file } = await fixture(false, false, true)
  const target = await db.chat.planChange('alice', id, (await stored())!.operationId)
  expect(target?.cwd).toBe(file(''))
})

it('stops an interrupted browser on recovery without discarding the retry copy', async () => {
  const { db, id, service, stored, copy } = await fixture()
  const planId = (await stored())!.operationId
  const row = (await db.chat.planChange('alice', id, planId))!
  await db.chat.beginPlanWorkspace('alice', id, 'retry', { planId, agentId: row.agent_id, cwd: row.cwd })
  writeFileSync(join(copy.cwd, 'index.html'), 'preview')
  await copy.commitStage({ stageId: 'page', title: 'Page' })
  await copy.withPreview(async ({ url }) => {
    expect(await (await fetch(url)).text()).toBe('preview')
    await service.maintain()
    await expect(fetch(url)).rejects.toThrow()
    expect(existsSync(copy.root)).toBe(true)
  })
}, 30000)

it('removes expired interrupted worktrees without change operations', async () => {
  const { db, id, service, stored, copy } = await fixture()
  const planId = (await stored())!.operationId
  const row = (await db.chat.planChange('alice', id, planId))!
  await db.chat.beginPlanWorkspace('alice', id, 'retry', { planId, agentId: row.agent_id, cwd: row.cwd })
  await db['sql'].run('UPDATE plan_workspaces SET expires_at = 0')
  await service.maintain()
  expect(existsSync(copy.root)).toBe(false)
  expect(await db.chat.orphanWorkspaces()).toEqual([])
})

it('retains the worktree location across conversation deletion and offline cleanup', async () => {
  const { db, id, service, runtime, copy } = await fixture()
  await db.chat.deleteConversation('alice', id)
  runtime.isOnline = () => false
  await service.maintain()
  expect(existsSync(copy.root)).toBe(true)
  runtime.isOnline = () => true
  await service.maintain()
  expect(existsSync(copy.root)).toBe(false)
  expect(await db.chat.orphanWorkspaces()).toEqual([])
})

for (const postgres of [false, true]) {
  it.skipIf(postgres && !process.env.VC_TEST_DB_URL)('applies once, keeps index and branch, guards revert and reapplies on ' +
    (postgres ? 'PostgreSQL' : 'SQLite'), async () => {
    const { app, url, post, git, file, stored, turns, runtime, db, id } = await fixture(postgres)
    const index = git('ls-files', '-s')
    const branch = git('symbolic-ref', 'HEAD')
    const commit = git('rev-parse', 'HEAD')
    const answers = await Promise.all([post(), post()])
    expect(answers.map(a => a.json())).toContainEqual({ changes: expect.objectContaining({ status: 'applied' }) })
    expect(runtime.exec).toHaveBeenCalledTimes(1)
    expect(await stored()).toMatchObject({ status: 'applied' })
    expect(turns.publishPlan).toHaveBeenCalledTimes(2)
    expect(readFileSync(file('a'), 'utf8')).toBe('changed')
    expect(readFileSync(file('new file'), 'utf8')).toBe('added')
    expect(readFileSync(file('binary'))).toEqual(Buffer.from([0, 2]))
    expect(existsSync(file('b'))).toBe(false)
    expect(git('ls-files', '-s')).toBe(index)
    expect(git('symbolic-ref', 'HEAD')).toBe(branch)
    expect(git('rev-parse', 'HEAD')).toBe(commit)
    expect((await app.inject(url + '/diff?path=a')).json().diff).toContain('+changed')
    expect((await app.inject(url + '/diff?path=../a')).statusCode).toBe(404)
    writeFileSync(file('a'), 'user')
    expect((await post('revert')).json().changes).toMatchObject({ status: 'applied', conflicts: ['a'] })
    expect(existsSync(file('b'))).toBe(false)
    writeFileSync(file('a'), 'changed')
    expect((await post('revert')).json().changes.status).toBe('reverted')
    expect(readFileSync(file('a'), 'utf8')).toBe('base')
    expect(readFileSync(file('b'), 'utf8')).toBe('remove')
    expect(readFileSync(file('binary'))).toEqual(Buffer.from([0, 1]))
    expect(existsSync(file('new file'))).toBe(false)
    expect((await post()).json().changes.status).toBe('applied')
    await db['sql'].run('DELETE FROM conversations WHERE id = ?', [id])
    expect(await db['sql'].all('SELECT * FROM plan_changes')).toEqual([])
  }, 30000)
}

it('checks added files beyond the summary and leaves every other file alone', async () => {
  const { file, post } = await fixture(false, true)
  writeFileSync(file('z99'), 'mine')
  writeFileSync(file('b'), 'modified')
  expect((await post()).json().changes).toMatchObject({ status: 'conflict', conflicts: ['b', 'z99'] })
  expect(readFileSync(file('a'), 'utf8')).toBe('base')
  expect(existsSync(file('new file'))).toBe(false)
}, 30000)

it('recovers base, head and mixed outcomes without writing', async () => {
  const { service, file, post, interrupt, stored } = await fixture()
  await interrupt()
  await service.maintain()
  expect(await stored()).toMatchObject({ status: 'pending' })
  await interrupt('reverting')
  await service.maintain()
  expect(await stored()).toMatchObject({ status: 'reverted' })
  await post()
  await interrupt()
  expect((await post()).json().changes.status).toBe('applied')
  writeFileSync(file('a'), 'base')
  await interrupt()
  await service.maintain()
  expect(await stored()).toMatchObject({ status: 'failed', conflicts: expect.arrayContaining(['a', 'b']) })
  expect(readFileSync(file('a'), 'utf8')).toBe('base')
  expect(existsSync(file('b'))).toBe(false)
})

it('rejects foreign and offline requests before claiming and closes expired copies', async () => {
  const { post, runtime, stored, db, service, copy, turns, id } = await fixture()
  turns.active = () => [{ conversationId: id, partial: 'working' }]
  expect((await post()).json().error).toBe('active_turn')
  turns.active = () => []
  expect((await post('apply', 'bob')).statusCode).toBe(404)
  const policy = vi.spyOn(runtime, 'policyOf').mockReturnValue({ ...DEFAULT_AGENT_POLICY, allowWrite: false })
  expect((await post()).statusCode).toBe(403)
  policy.mockRestore()
  runtime.isOnline = () => false
  expect((await post()).json().message).toContain('не в сети')
  expect(runtime.exec).not.toHaveBeenCalled()
  expect(await stored()).toMatchObject({ status: 'pending' })
  await db['sql'].run('UPDATE plan_changes SET expires_at = 0')
  await service.maintain()
  expect(existsSync(copy.root)).toBe(true)
  runtime.isOnline = () => true
  await service.maintain()
  expect(existsSync(copy.root)).toBe(false)
  expect(await db['sql'].all('SELECT * FROM plan_changes')).toEqual([])
})
