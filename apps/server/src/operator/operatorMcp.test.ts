import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFile, execFileSync, spawnSync } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { registerStandChat } from '../kb/standChat.js'
import { fileURLToPath } from 'node:url'
import Fastify, { type FastifyInstance } from 'fastify'
import { checkLabSpec } from '../routes/lab.js'
import { GithubError } from '../github/security.js'
import { VoiceChatDb } from '../db/database.js'
import { createKbUsageTracker } from '../kb/usage.js'
import { registerKbMcp, kbToolBroker, KB_MCP_PATH } from '../kb/kbMcp.js'
import * as launcherSource from './releaseLauncher.js'
import { ReleaseBridge } from '../kb/releaseMcp.js'
import type { KnowledgeBaseService } from '../kb/types.js'
import { redact } from '../util/redact.js'
import { OperatorConfirmations, resetOperatorShips, standGitScript, standSyncScript, OPERATOR_INSTRUCTIONS, operatorUnavailableReason, type OperatorDeps } from './operatorMcp.js'
import { instructionsForMakeTesting } from '../prompt/chatInstructionFilter.js'

const { probe: launcherProbe, sync: launcherSync } = launcherSource.releaseLauncher()!
const SECRET = 'operator-secret'
const TURN = 'operator-turn'
const U = 'admin'
const HEADERS = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }

const kb: KnowledgeBaseService = {
  status: async () => ({ available: true, mode: 'source', searchMode: 'lexical', version: 'v', createdAt: 'now', documents: 0, chunks: 0, staleDocuments: 0 }),
  topics: async () => [], document: async () => null, search: async () => [],
  context: async () => ({ query: '', confidence: 'low', autoInjectAllowed: false, sections: [], relatedFiles: [], relatedDocuments: [], staleWarnings: [], estimatedTokens: 0 })
}

describe('operator mode tools', () => {
  let app: FastifyInstance
  let db: VoiceChatDb
  let conversationId: string
  let projectId: string
  const deploy = vi.fn(async () => ({ status: 'accepted' as const, message: 'deployment started' }))

  async function makeApp(operator: Partial<Omit<OperatorDeps, 'db' | 'releaseBridge'>> = {}, releaseBridge?: ReleaseBridge) {
    app = Fastify({ logger: false })
    registerKbMcp(app, { kb, releaseBridge, secret: SECRET, usage: createKbUsageTracker({ db }), db, deployTrigger: { trigger: deploy }, operator: {
      confirmations: new OperatorConfirmations(),
      requireConfirmations: true,
      health: async () => ({ ok: true, version: '0.1.676', readOnly: false, reason: '' }),
      applications: async () => ({ coreId: 'core', applications: [{ id: 'storage', enabled: true, location: 'local', version: '0.1.4' }] }),
      ...operator
    } })
    await app.ready()
  }
  async function rpc(body: unknown) {
    return (await app.inject({ method: 'POST', url: `${KB_MCP_PATH}?k=${SECRET}&turn=${TURN}`, headers: HEADERS, payload: body as object })).json() as {
      result: { tools?: Array<{ name: string }>; content?: Array<{ text: string }>; isError?: boolean }
    }
  }
  async function tools() { return (await rpc({ jsonrpc: '2.0', id: 1, method: 'tools/list' })).result.tools!.map(tool => tool.name) }
  async function call(name: string, args: Record<string, unknown> = {}) {
    const result = (await rpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })).result
    return { json: JSON.parse(result.content!.map(item => item.text).join('\n')) as Record<string, unknown>, isError: result.isError }
  }

  beforeEach(async () => {
    let id = 0
    db = new VoiceChatDb(':memory:', { newId: () => `id-${++id}`, now: () => 1_000 + id })
    await db.identity.createUser(U, '', 'admin')
    projectId = (await db.projects.createProject(U, { name: 'Sislexa' })).id
    conversationId = (await db.chat.createConversation(U, 'Оператор')).id
    await db.chat.setConversationAssistantMode(U, conversationId, 'operator')
    kbToolBroker.register(TURN, { userId: U, conversationId, projectId, turnId: 't1' })
    deploy.mockClear()
  })
  afterEach(async () => {
    kbToolBroker.unregister(TURN)
    await app?.close()
    db.close()
  })

  it('attaches a local stand across regular user turns and keeps credentials on the agent', async () => {
    const home = mkdtempSync(join(tmpdir(), 'stand-chat-'))
    const localhost = Fastify()
    const standDb = new VoiceChatDb(':memory:')
    const secret = 'unique-test-credential'
    try {
      await standDb.identity.createUser('local', '', 'developer')
      const make = await standDb.chat.createConversation('local', 'Context', 'make')
      await standDb.chat.addMessage('local', make.id, 'ai', 'last message ' + secret, '12:00')
      localhost.get('/api/health', async () => ({ ok: true }))
      registerStandChat(localhost, standDb, header => header === 'Bearer ' + secret)
      const address = await localhost.listen({ host: '127.0.0.1', port: 0 })
      const port = Number(new URL(address).port)
      const dev = join(home, '.sislexa/dev')
      const named = join(home, '.sislexa/stands/context-cf2fda81')
      const repo = join(named, 'src/core')
      for (const dir of [join(dev, 'env'), join(named, 'run'), repo]) mkdirSync(dir, { recursive: true })
      writeFileSync(join(dev, 'run.sh'), 'UI_PORT=25273\nprintf "%s " "$@" > called\necho ' + secret)
      writeFileSync(join(dev, 'env/core.env'), 'PORT=' + port)
      writeFileSync(join(dev, 'env/secrets.env'), 'VC_INTERNAL_TOKEN=' + secret)
      writeFileSync(join(named, 'mode.json'), JSON.stringify({ share: dev, corePort: port, uiPort: port }))
      writeFileSync(join(named, 'run/core.source.json'), JSON.stringify({ root: repo }))
      const git = (...args: string[]) => execFileSync('git', args, { cwd: repo })
      git('init', '-q', '-b', 'dev')
      git('-c', 'user.name=test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'init', '--allow-empty')
      writeFileSync(join(repo, 'dirty'), 'test')
      await db.identity.createUser('bob', '', 'developer')
      const chat = await db.chat.createConversation('bob', 'stand')
      const agent = await db.machines.createAgent('bob', 'm2')
      const other = await db.machines.createAgent(U, 'private')
      const turn = (turnId: string) => {
        kbToolBroker.unregister(TURN)
        kbToolBroker.register(TURN, { userId: 'bob', conversationId: chat.id, projectId: null, turnId })
      }
      turn('one')
      let online = false
      let grant = true
      const outputs: string[] = []
      const exec = vi.fn(async (_id: string, command: string) => {
        const { stdout } = await promisify(execFile)('/bin/sh', ['-c', command], { env: { ...process.env, HOME: home } })
        outputs.push(command, stdout)
        return { output: stdout, timedOut: false, exitCode: 0 }
      })
      await makeApp({ machines: { exec, canUse: async (uid, id) => grant && db.machines.canUseAgent(uid, id), isOnline: () => online } })
      expect(await tools()).not.toContain('prod_status')
      expect((await call('stand_conversations')).json.error).toBe('stand_not_attached')
      expect((await call('machine_stands', { machine: other.id })).json.error).toBe('machine_forbidden')
      expect((await call('machine_stands', { machine: 'm2' })).json.error).toBe('machine_offline')
      expect(exec).not.toHaveBeenCalled()
      online = true
      expect((await call('machine_stands', { machine: 'm2' })).json).toMatchObject({ stands: [
        { name: 'dev', uiPort: 25273, corePort: port, coreAlive: true },
        { name: 'context-cf2fda81', repositories: [{ branch: 'dev', dirty: 1, aheadOfDev: 0, behindDev: 0 }] }
      ] })
      expect((await call('stand_attach', { machine: agent.id, stand: 25273 })).json.stand).toBe('dev')
      turn('two')
      expect((await call('make_stands', { conversationId: make.id })).json.stands).toMatchObject([{ folder: dev }])
      expect((await call('stand_conversations', { query: 'Context' })).json.conversations).toMatchObject([{ id: make.id, scope: 'make' }])
      expect((await call('stand_conversation_read', { id: make.id })).json.messages).toMatchObject([{ text: 'last message [redacted]' }])
      await call('stand_control', { action: 'restart', service: 'core' })
      expect(readFileSync(join(dev, 'called'), 'utf8')).toBe('restart core ')
      expect((await call('stand_attach', { machine: 'm2', stand: 'context-cf2fda81' })).json.stand).toBe('context-cf2fda81')
      expect((await call('stand_sync_dev')).json.repositories).toMatchObject([{ path: repo, skipped: 'dirty' }])
      expect((await call('stand_conversations')).json.conversations).toMatchObject([{ id: make.id }])
      expect((await call('stand_conversation_read', { id: 'missing' })).json.error).toBe('conversation_not_found')
      writeFileSync(join(dev, 'env/secrets.env'), 'VC_INTERNAL_TOKEN=wrong-token')
      expect((await call('stand_conversations')).json).toMatchObject({ error: 'stand_api_unavailable', status: 403 })
      expect(outputs.join('')).not.toContain('wrong-token')
      expect(outputs.join('')).not.toContain(secret)
      grant = false
      expect((await call('stand_conversations')).json.error).toBe('machine_forbidden')
      await call('stand_detach')
      expect(await db.chat.machineStand('bob', chat.id)).toBeNull()
    } finally {
      await localhost.close()
      standDb.close()
      rmSync(home, { recursive: true, force: true })
    }
  }, 30000)

  it('offers chat tools only to the built-in operator parent', async () => {
    const { OperatorChats } = await import('./operatorChats.js')
    const { createTurnManager } = await import('../turns.js')
    const turns = createTurnManager({ db, claude: { send() { throw Error('unexpected dispatch') } } })
    const chats = new OperatorChats(db, { ...turns, dispatchNext: async () => {} })
    await makeApp({ chats: () => chats })
    expect(await tools()).not.toContain('operator_chat_start')
    await db.chat.setConversationProject(U, conversationId, projectId)
    await db.chat.setConversationAssistantMode(U, conversationId, 'operator', 'shared:sislexa-operator')
    expect(await tools()).toEqual(expect.arrayContaining(['operator_chat_start', 'operator_chat_status', 'operator_chat_send', 'operator_chat_stop', 'operator_chat_read']))
    const started = await call('operator_chat_start', { title: 'Review', direction: 'Check the plan' })
    expect(started.json.chatId).toBeTruthy()
    expect((await call('operator_chat_status')).json.chats).toMatchObject([{ chatId: started.json.chatId }])
    kbToolBroker.register(TURN, { userId: U, conversationId: String(started.json.chatId), projectId, turnId: 't2' })
    expect(await tools()).not.toContain('operator_chat_start')
  })

  it('offers operator tools only in an operator conversation of an admin project owner', async () => {
    await makeApp()
    expect(await tools()).toEqual(expect.arrayContaining(['prod_status', 'release_list', 'release_preflight', 'repo_changes', 'prod_smoke', 'operator_journal']))
    await app.close()
    await db.chat.setConversationAssistantMode(U, conversationId, 'workspace')
    await makeApp()
    expect(await tools()).not.toContain('prod_status')
  })

  it('reports production state from Core health and applications', async () => {
    await makeApp()
    const { json } = await call('prod_status')
    expect(json).toMatchObject({ health: { version: '0.1.676' }, applications: { applications: [{ id: 'storage', version: '0.1.4' }] } })
  })

  it.each([true, false])('blocks legacy deploy before operator confirmation (required: %s)', async requireConfirmations => {
    const send = vi.fn()
    await makeApp({ requireConfirmations }, new ReleaseBridge(db, 'http://kanban', send))
    for (const args of [{}, { confirmationCode: '123456' }]) {
      const result = await call('deploy_prod', args)
      expect(result.isError).toBe(true)
      expect(result.json).toMatchObject({ error: { code: 'release_deploy_required' } })
    }
    expect(deploy).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
  })

  it('requires a one-time confirmation bound to the arguments before a production deploy and journals it', async () => {
    await makeApp()
    const first = await call('deploy_prod')
    expect(first.json).toMatchObject({ confirmation_required: true })
    expect(deploy).not.toHaveBeenCalled()
    const code = String(first.json.confirmationCode)
    expect((await call('deploy_prod', { confirmationCode: 'wrong' })).json).toMatchObject({ confirmation_required: true })
    const done = await call('deploy_prod', { confirmationCode: code })
    expect(done.json).toMatchObject({ status: 'accepted' })
    expect(deploy).toHaveBeenCalledTimes(1)
    // A code works once.
    expect((await call('deploy_prod', { confirmationCode: code })).json).toMatchObject({ confirmation_required: true })
    expect(deploy).toHaveBeenCalledTimes(1)
    const journal = (await call('operator_journal')).json as unknown as Array<{ tool: string; outcome: string; args: Record<string, unknown> }>
    expect(journal.map(item => item.outcome)).toContain('ok')
    expect(journal.every(item => item.tool === 'deploy_prod' && !('confirmationCode' in item.args))).toBe(true)
  })

  it('answers changing tools without running them in a laboratory rehearsal', async () => {
    const exec = vi.fn()
    await makeApp({ requireConfirmations: false, prodAgentId: 'prod', machines: { exec, canUse: async () => true } })
    const experiment = await db.chat.createLabExperiment(U, { name: 'rehearsal', projectId, tasks: [], variants: [], rehearsal: true },
      [{ taskId: 't', variantId: 'v', attempt: 1 }])
    const [run] = await db.chat.listLabRuns(experiment.id)
    await db.chat.updateLabRun(run!.id, { status: 'running', conversationId })
    const done = await call('deploy_prod')
    expect(done.json).toMatchObject({ ok: true, rehearsal: true, status: 'completed', accepted: true, tool: 'deploy_prod' })
    expect(done.json).not.toHaveProperty('executed')
    for (const args of [{ command: 'pwd' }, { command: 'pwd', agentId: 'prod' }]) {
      expect((await call('operator_machine_exec', args)).json).toMatchObject({
        rehearsal: true, accepted: true, summary: 'команда не выполнена: репетиция'
      })
    }
    expect(exec).not.toHaveBeenCalled()
    expect(deploy).not.toHaveBeenCalled()
    expect((await call('release_ship_status')).json).toMatchObject({ stage: 'done', rehearsal: true })
    // Reading tools still run, and a rehearsal leaves no journal entries.
    expect((await call('prod_status')).json).toMatchObject({ health: { version: '0.1.676' } })
    expect((await call('operator_journal')).json).toEqual([])
  })

  it('reports the model runner and the local models through fixed probes', async () => {
    const runner = await db.machines.createAgent(U, 'llm-runner 10.0.0.1')
    const models = await db.machines.createAgent(U, 'm5')
    const health = JSON.stringify({ application: { version: '0.3.23', commit: 'abc' }, activeRuns: 2, draining: false,
      login: { claude: { loggedIn: false, detail: 'OAuth session expired' }, codex: { loggedIn: true, detail: 'вход через ChatGPT' } } })
    const exec = vi.fn(async (agentId: string) => ({ exitCode: 0, timedOut: false, output: agentId === runner.id
      ? `C\tllm-runner-production-work-1\t0.3.23|running|healthy\t${health}\nC\tllm-runner-production-callbacks-1\t0.3.15|running|healthy\t\n`
      : `${JSON.stringify({ models: [{ name: 'qwen3.6:35b-a3b', size: 23_900_000_000 }] })}\n${JSON.stringify({ models: [] })}` }))
    await makeApp({ machines: { exec, canUse: async () => true, isOnline: () => true } })
    expect((await call('runner_status')).json).toMatchObject({ agentId: runner.id, services: [
      { container: 'llm-runner-production-work-1', version: '0.3.23', commit: 'abc', health: 'healthy', activeRuns: 2,
        claude: { loggedIn: false, detail: 'OAuth session expired' }, codex: { loggedIn: true } },
      { container: 'llm-runner-production-callbacks-1', version: '0.3.15', claude: null }
    ], summary: {
      versions: ['llm-runner-production-work-1: 0.3.23', 'llm-runner-production-callbacks-1: 0.3.15'], sameVersion: false,
      // Only the container that really lacks a login is named; the one without login data is not.
      loginMissing: ['llm-runner-production-work-1: нет входа Claude'],
      conclusion: expect.stringContaining('llm-runner-production-work-1: нет входа Claude')
    } })
    expect((await call('local_models')).json).toEqual({ agentId: models.id, installed: [{ name: 'qwen3.6:35b-a3b', sizeGb: 23.9 }], loaded: [] })
  })

  it.each([true, false])('uses Claude refresh expiry after access expiry (loggedIn=%s)', async loggedIn => {
    await db.machines.createAgent(U, 'llm-runner')
    const home = mkdtempSync(join(tmpdir(), 'runner-status-'))
    const refreshTokenExpiresAt = Date.now() + (loggedIn ? 60_000 : -60_000)
    try {
      mkdirSync(join(home, '.claude'))
      writeFileSync(join(home, '.claude/.credentials.json'), JSON.stringify({ claudeAiOauth: {
        accessToken: 'access-secret', expiresAt: Date.now() - 120_000, refreshToken: 'refresh-secret', refreshTokenExpiresAt
      } }))
      const exec = async (_agentId: string, command: string) => {
        const output = execFileSync('sh', ['-c', `
          docker() {
            case "$1" in
              ps) echo llm-runner-work ;;
              inspect) echo '0.3.28|running|healthy' ;;
              exec) if [ "$4" = "-e" ]; then node -e "$5"
                    else echo '{"login":{"claude":{"loggedIn":false,"detail":"login required"},"codex":{"loggedIn":true}}}'; fi ;;
            esac
          }
          ${command}`], { encoding: 'utf8', env: { HOME: home, PATH: process.env.PATH } })
        expect(output).not.toContain('-secret')
        return { exitCode: 0, timedOut: false, output }
      }
      await makeApp({ machines: { exec, canUse: async () => true, isOnline: () => true } })
      expect((await call('runner_status')).json).toMatchObject({
        services: [{ claude: { loggedIn, refreshTokenExpiresAt, detail: expect.stringContaining(new Date(refreshTokenExpiresAt).toISOString()) },
          codex: { loggedIn: true } }],
        summary: { loginMissing: loggedIn ? [] : ['llm-runner-work: нет входа Claude'] }
      })
    } finally { rmSync(home, { recursive: true, force: true }) }
  })

  it('forwards only the approved ceiling for paid Codex rehearsals', async () => {
    const launch = vi.fn(() => ({ id: 'paid' }))
    await makeApp({ requireConfirmations: false, lab: {
      async start(userId, body) {
        const checked = await checkLabSpec(db, userId, body)
        return 'error' in checked ? { error: checked.error } : launch()
      },
      view: async () => null, latest: async () => null
    } })
    const spec = { name: 'budget', projectId, repeats: 2, rehearsal: true, budgetUsd: 1,
      tasks: [{ id: 't', title: 'T', prompt: 'question', checks: [] }],
      variants: [{ id: 'a', provider: 'codex', model: 'gpt-6.1-terra', assistantMode: 'chat' }] }
    const start = async (args: Record<string, unknown>) => (await call('lab_experiment_start', { spec, ...args })).json
    const denied = await start({})
    expect(denied).toMatchObject({ error: 'budget_not_confirmed', estimate: { paidRuns: 2 } })
    const { maxCostUsd } = denied.estimate as { maxCostUsd: number }
    expect(await start({ confirmedBudgetUsd: maxCostUsd - 0.000001 })).toMatchObject({ error: 'budget_not_confirmed' })
    expect(await start({ confirmedBudgetUsd: maxCostUsd, spec: { ...spec, confirmedBudgetUsd: 0 } }))
      .toMatchObject({ error: 'conflicting_budget_confirmation' })
    expect(launch).not.toHaveBeenCalled()
    for (const args of [{ confirmedBudgetUsd: maxCostUsd }, { confirmedBudgetUsd: maxCostUsd + 0.001 },
      { spec: { ...spec, confirmedBudgetUsd: maxCostUsd } }]) {
      expect(await start(args)).toEqual({ experimentId: 'paid', status: 'running' })
    }
    expect(launch).toHaveBeenCalledTimes(3)
  })

  it('starts a laboratory experiment and reports its result', async () => {
    const start = vi.fn(async (_userId: string, spec: unknown) => (spec as { name?: string }).name === 'bad'
      ? { error: { error: 'invalid_experiment' } } : { id: 'e1' })
    const view = vi.fn(async () => ({
      experiment: { id: 'e1', status: 'done', spec: { name: 'Сравнение' } },
      runs: [
        { taskId: 't1', variantId: 'a', status: 'passed', result: { answer: 'ok', checks: [] } },
        { taskId: 't1', variantId: 'b', status: 'failed', result: { answer: 'не знаю', checks: [{ kind: 'contains', passed: false, detail: '0.1.1' }] } }
      ],
      summary: [{ variantId: 'a', passed: 1 }], analysis: null
    }))
    await makeApp({ requireConfirmations: false, lab: { start, view, latest: async () => 'e1' } })
    expect((await call('lab_experiment_start', { spec: { name: 'bad' } })).json).toMatchObject({ error: 'invalid_experiment' })
    expect((await call('lab_experiment_start', { spec: { name: 'Сравнение' } })).json).toEqual({ experimentId: 'e1', status: 'running' })
    expect(start).toHaveBeenLastCalledWith(U, { name: 'Сравнение' })
    // Without an id the newest experiment of the user is reported.
    expect((await call('lab_experiment_status')).json).toMatchObject({
      experimentId: 'e1', status: 'done', runs: { total: 2, passed: 1, failed: 1 },
      notPassed: [{ task: 't1', variant: 'b', missed: ['contains: 0.1.1'], answer: 'не знаю' }]
    })
    expect(view).toHaveBeenCalledWith(U, 'e1')
  })

  it('round-trips a file through storage and removes the temporary space', async () => {
    const files = new Map<string, Uint8Array>()
    const deleted: string[] = []
    await makeApp({ storage: {
      createSpace: async () => ({ id: 'space-1' }),
      writeFile: async (_u, space, path, bytes) => { files.set(space + '/' + path, bytes) },
      readFile: async (_u, space, path) => ({ bytes: files.get(space + '/' + path)! }),
      deleteSpace: async (_u, space) => { deleted.push(space) }
    } })
    const { json, isError } = await call('prod_smoke')
    expect(isError).toBeFalsy()
    expect(json).toMatchObject({ ok: true, checks: { health: { ok: true }, storage: { ok: true } } })
    expect(deleted).toEqual(['space-1'])
  })

  it('explains unavailable GitHub tokens per repository and for pull requests', async () => {
    const unavailable = async () => { throw new GithubError('github_token_unavailable', 502, 422) }
    await makeApp({ github: { readToken: unavailable, pullRequestToken: unavailable } })
    const failure = {
      error: 'github_token_unavailable', detail: expect.stringContaining('HTTP 422'),
      hint: expect.stringMatching(/нет доступа к репозиторию.*не настроено.*VC_GITHUB_TOKEN не задан/)
    }
    expect((await call('repo_changes', { applications: ['core'] })).json).toMatchObject([{ id: 'core', ...failure }])
    const repository = 'sislex/demo'
    expect((await call('pr_status', { repository, number: 7 })).json).toMatchObject(failure)
    expect((await call('pr_create', { repository, head: 'feature', title: 'Test' })).json).toMatchObject(failure)
    expect((await call('pr_merge', { repository, number: 7 })).json).toMatchObject(failure)
  })
  it('lists unreleased commits per repository without merges and KB-only commits', async () => {
    const fetchStub = vi.fn(async (url: string | URL | Request) => new Response(JSON.stringify(String(url).includes('voiceAIChat')
      ? { ahead_by: 3, commits: [{ sha: 'a'.repeat(40), commit: { message: 'feat: one\n\nbody' } }, { sha: 'b'.repeat(40), commit: { message: 'Merge pull request #1' } }, { sha: 'c'.repeat(40), commit: { message: 'docs(kb): update' } }] }
      : { ahead_by: 0, commits: [] })))
    await makeApp({ github: { readToken: async () => ({ token: 'ghs_test' }) }, fetch: fetchStub as unknown as typeof fetch,
      repositories: () => ({ make: { repository: 'sislex/make', commit: 'f'.repeat(40) } }) })
    const { json } = await call('repo_changes')
    const rows = json as unknown as Array<{ id: string; aheadBy: number; commits: Array<{ subject: string }> }>
    expect(rows.find(row => row.id === 'core')).toMatchObject({ aheadBy: 3, commits: [{ subject: 'feat: one' }] })
    expect(rows.find(row => row.id === 'make')).toMatchObject({ aheadBy: 0 })
    expect(String(fetchStub.mock.calls[0]![0])).toContain('compare/release%2F0.1.676...dev')
  })

  it('redeems a confirmation only after a newer user message in the conversation', async () => {
    await makeApp()
    await db.chat.addMessage(U, conversationId, 'u1', 'выкати на прод', '10:00')
    const asked = await call('deploy_prod')
    const code = String(asked.json.confirmationCode)
    const early = await call('deploy_prod', { confirmationCode: code })
    expect(early.json).toMatchObject({ confirmation_required: true, awaiting_user: true })
    expect(deploy).not.toHaveBeenCalled()
    await db.chat.addMessage(U, conversationId, 'u1', 'да', '10:01')
    expect((await call('deploy_prod', { confirmationCode: code })).json).not.toHaveProperty('confirmation_required')
    expect(deploy).toHaveBeenCalledTimes(1)
  })

  it('explains a missing chat pin and still compares Core UI in the same repository', async () => {
    const repository = 'sislex/sislexa-core-ui'
    const compare = `https://api.github.com/repos/${repository}/compare/`
    await makeApp({
      github: { readToken: async () => ({ token: 't' }) },
      repositories: () => ({
        chat: { repository, commit: 'chat-sha' },
        'core-ui': { repository, commit: 'core-ui-sha' },
      }),
      fetch: async url => {
        if (String(url) === compare + 'chat-sha...dev') return new Response('{}', { status: 404 })
        if (String(url) === compare + 'core-ui-sha...dev') return Response.json({ ahead_by: 2 })
        throw new Error('Unexpected compare URL')
      },
    })
    const { json } = await call('repo_changes', { applications: ['chat', 'core-ui'] })
    expect(json).toEqual([
      { id: 'chat', repository, base: 'chat-sha', error: 'github_404', hint: expect.stringContaining('закреплённого коммита') },
      { id: 'core-ui', repository, base: 'core-ui-sha', aheadBy: 2, commits: [] },
    ])
  })

  it('syncs clean stand copies with POSIX sh and aborts conflicting merges without losing work', () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "stand's ")))
    const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
    const commit = (file: string, value: string) => {
      writeFileSync(join(root, file), value)
      git('add', file)
      git('commit', '-qm', value)
      return git('rev-parse', 'HEAD')
    }
    const sync = () => execFileSync('sh', ['-c', standSyncScript([root], false)], { encoding: 'utf8' }).trimEnd()
    try {
      git('init', '-q', '-b', 'dev')
      git('config', 'user.name', 'Test')
      git('config', 'user.email', 'test@example.org')
      git('config', 'commit.gpgsign', 'false')
      git('remote', 'add', 'origin', '.')
      const base = commit('file', 'base')
      git('branch', 'stand')
      const dev = commit('file', 'dev')
      git('switch', '-q', 'stand')
      writeFileSync(join(root, 'untracked'), 'keep')
      expect(sync()).toBe(`${root}\t${base}\tdirty\t${base}`)
      expect(git('branch', '-r')).toBe('')
      rmSync(join(root, 'untracked'))
      expect(sync()).toBe(`${root}\t${base}\tupdated\t${dev}`)
      expect(sync()).toContain('\tup_to_date\t')
      const own = commit('other', 'mine')
      git('switch', '-q', 'dev')
      const next = commit('file', 'next')
      git('switch', '-q', 'stand')
      expect(sync()).toContain('\tupdated\t')
      expect(git('show', '-s', '--format=%P')).toBe(`${own} ${next}`)
      const local = commit('file', 'local')
      git('switch', '-q', 'dev')
      commit('file', 'remote')
      git('switch', '-q', 'stand')
      expect(sync()).toBe(`${root}\t${local}\tconflict\t${local}\tfile`)
      expect(git('status', '--porcelain')).toBe('')
      expect(git('rev-parse', 'HEAD')).toBe(local)
      expect(spawnSync('git', ['rev-parse', '-q', '--verify', 'MERGE_HEAD'], { cwd: root }).status).toBe(1)
      symlinkSync(root, join(root, 'escape'), 'dir')
      expect(sync()).toContain('escape\t\tunsupported_path')
    } finally { rmSync(root, { recursive: true, force: true }) }
  })

  it('restricts sync to selected Make stands and restarts only after a change', async () => {
    const make = await db.chat.createConversation(U, 'Sync', 'make', projectId)
    const makeStands = async () => ({ list: { stands: [
      { id: 'one', folder: '/stand', machineId: 'm2', url: 'http://stand/' },
      { id: 'bad', folder: '/stand/../other', machineId: 'm2' },
      { id: 'bound', folder: '/work/conv', machineId: 'm2', builtIn: true },
      { id: 'off', folder: '/other', machineId: 'm6' }
    ] }, bound: { components: [{ workingCopyPath: '/outside' }] } })
    const restartMakeStand = vi.fn(async () => ({ restarted: true, status: 'running' }))
    const exec = vi.fn(async () => ({ exitCode: 0, timedOut: false, output: '/stand\ta\tupdated\tb\t\n' }))
    await makeApp({ makeStands, restartMakeStand, machines: { exec, canUse: async () => true, isOnline: id => id === 'm2' } })
    const args = { conversationId: make.id }
    expect((await call('stand_sync_dev', args)).json.stands).toMatchObject([
      { restarted: true, status: 'running', url: 'http://stand/', repositories: [{ before: 'a', after: 'b', result: 'updated' }] },
      { git: 'unsupported_path' }, { git: 'unsupported_path' }, { git: 'machine_offline' }
    ])
    expect(exec).toHaveBeenCalledTimes(1)
    expect(restartMakeStand).toHaveBeenCalledWith(U, make.id, 'one', null)
    await call('stand_sync_dev', { ...args, restart: false })
    exec.mockResolvedValueOnce({ exitCode: 0, timedOut: false, output: '/stand\tb\tconflict\tb\tfile one\tfile2\t\n' })
    expect((await call('stand_sync_dev', { ...args, standIds: ['one'] })).json.stands).toMatchObject([
      { restarted: false, repositories: [{ result: 'conflict', files: ['file one', 'file2'] }] }
    ])
    expect(restartMakeStand).toHaveBeenCalledTimes(1)
  })

  it('lists every stand of a Make conversation with the Git state of its working copies', async () => {
    const make = await db.chat.createConversation(U, 'Проект 2', 'make', projectId)
    const boundId = '11111111-1111-4111-8111-111111111111'
    const makeStands = vi.fn(async () => ({
      list: { stands: [
        { id: 'bound', number: 1, name: 'Sislexa', url: 'http://127.0.0.1:28851/', folder: '/w/conv-core-ui', machineId: 'm2', builtIn: true },
        { id: boundId, number: 6, name: 'Context', url: 'http://127.0.0.1:46273/', folder: "/s/it's", machineId: 'm2', builtIn: false },
        { id: 'url-only', number: 7, name: 'Prod', url: 'https://example.test/', folder: null, machineId: null, builtIn: false },
        { id: 'offline', number: 8, name: 'M6', url: 'http://m6/', folder: '/m6/stand', machineId: 'm6', builtIn: false }
      ], roles: { develop: ['bound', boundId], observe: [], test: boundId } },
      bound: { components: [{ component: 'core', branch: 'make/x', workingCopyPath: '/w/conv', phase: 'ready' }] }
    }))
    const exec = vi.fn(async (_agent: string, command: string) => ({ exitCode: 0, timedOut: false, output: command.includes('/w/conv')
      ? '/w/conv\tmake/x\t0\t0 342\n'
      : "/s/it's/src/core-ui\tstand/context\t15\t0 0\n/s/it's/src/new\tmain\t2\t\n" }))
    await makeApp({ makeStands, machines: { exec, canUse: async () => true, isOnline: agent => agent === 'm2' } })
    expect(await tools()).toContain('make_stands')

    const { json } = await call('make_stands', { conversationId: `http://127.0.0.1:25273/#/make/${make.id}` })
    expect(makeStands).toHaveBeenCalledWith(U, make.id)
    const stands = json.stands as Array<Record<string, unknown>>
    expect(stands[0]).toMatchObject({ number: 1, builtIn: true, roles: ['develop'], machineOnline: true,
      components: [{ component: 'core', folder: '/w/conv' }],
      repositories: [{ path: '/w/conv', branch: 'make/x', dirty: 0, aheadOfDev: 0, behindDev: 342 }] })
    expect(stands[1]).toMatchObject({ number: 6, roles: ['develop', 'test'], repositories: [
      { path: "/s/it's/src/core-ui", dirty: 15, aheadOfDev: 0, behindDev: 0 }, { path: "/s/it's/src/new", dirty: 2, dev: 'unknown' }] })
    expect(stands[2]).toMatchObject({ number: 7, git: 'no_folder' })
    expect(stands[3]).toMatchObject({ number: 8, git: 'machine_offline', machineOnline: false })
    expect(exec).toHaveBeenCalledTimes(2)
    // The bound stand scans its component checkouts and their siblings; a quote in a folder stays inside the argument.
    // The loop is passed to `sh -c '…'`, so its own single quotes arrive escaped.
    const loop = (call: number) => String(exec.mock.calls[call]![1]).replace(/^sh -c '/, '').replace(/'$/, '').replaceAll(`'\\''`, `'`)
    expect(exec.mock.calls[0]![1]).toMatch(/^sh -c '/)
    expect(loop(0)).toContain(`for f in '/w/conv-core-ui' '/w/conv'; do for d in "$f" "$f"/src/* "$f"/* "$f"-*; do`)
    expect(loop(1)).toContain(`for f in '/s/it'\\''s'; do for d in "$f" "$f"/src/* "$f"/*; do`)
    expect(standGitScript(['/a'], false)).not.toContain('fetch')

    exec.mockClear()
    expect(((await call('make_stands', { conversationId: make.id, git: false })).json.stands as unknown[]).length).toBe(4)
    expect(exec).not.toHaveBeenCalled()
  })

  it('lists Make conversations without an id and refuses other conversations', async () => {
    const make = await db.chat.createConversation(U, 'Проект 2', 'make', projectId)
    const makeStands = vi.fn()
    await makeApp({ makeStands })
    expect((await call('make_stands')).json).toEqual({ conversations: [expect.objectContaining({ id: make.id, title: 'Проект 2' })] })
    expect((await call('make_stands', { conversationId: 'не ссылка' })).json).toMatchObject({ error: 'invalid_conversation' })
    // An ordinary chat of the same user is not a Make conversation.
    expect((await call('make_stands', { conversationId })).json).toMatchObject({ error: 'conversation_not_found' })
    expect((await call('make_stands', { conversationId: '22222222-2222-4222-8222-222222222222' })).json).toMatchObject({ error: 'conversation_not_found' })
    expect(makeStands).not.toHaveBeenCalled()
  })

  it('rejects mixed Core and application trains before confirmation or launch', async () => {
    const exec = vi.fn()
    await makeApp({ machines: { exec, canUse: async () => true } })
    const result = await call('release_train_start', { applications: ['make', 'core'], agentId: 'm2' })
    expect(result.isError).toBe(true)
    expect(result.json).toMatchObject({ error: 'invalid_applications', hint: expect.stringContaining('Core уже включён') })
    expect(result.json).not.toHaveProperty('confirmation_required')
    expect(result.json).not.toHaveProperty('confirmationCode')
    expect(exec).not.toHaveBeenCalled()
  })

  it('resumes only a confirmed project job on its recorded machine and filters launcher output', async () => {
    const trainId = '20261221-225557-26863', next = '20261222-000000-1'
    const exec = vi.fn(async (_agent: string, command: string) => ({ exitCode: 0, timedOut: false,
      output: JSON.stringify({ id: next, kind: 'resume', tail: 'private-value',
        ...(command.includes(' status ') ? { running: 'false', exit: '1', reason: 'dev_moved' } : {}) }) }))
    await makeApp({ machines: { exec, canUse: async () => true } })
    await db.settings.addOperatorJournal({ id: 'start', tool: 'release_train_start', outcome: 'ok', level: 'confirm',
      projectId, userId: U, conversationId, args: {}, createdAt: 1, result: JSON.stringify({ agentId: 'm2', id: trainId }) })
    expect(await db.settings.trainMachine('other', trainId)).toBeNull()
    await db.chat.addMessage(U, conversationId, 'u1', 'Продолжи поезд', '10:00')
    const resume = (args: Record<string, unknown>) => call('release_train_resume', { trainId, ...args })
    const { confirmationCode } = (await resume({})).json
    expect(confirmationCode).toBeTruthy()
    await db.chat.addMessage(U, conversationId, 'u1', 'нет', '10:01')
    expect((await resume({ confirmationCode })).json.awaiting_user).toBe(true)
    await db.chat.addMessage(U, conversationId, 'u1', 'да', '10:02')
    expect((await resume({ confirmationCode, agentId: 'other' })).json.confirmation_required).toBe(true)
    expect(exec).not.toHaveBeenCalled()
    const started = await resume({ confirmationCode })
    expect(started.json).toMatchObject({ trainId: next, agentId: 'm2', resumedFrom: trainId })
    expect(exec.mock.calls[0]!.slice(0, 2)).toEqual(['m2', launcherSync + `"$HOME/.sislexa/bin/sislexa-release-train-launcher" resume ${trainId} ${projectId}`])
    expect((await resume({ confirmationCode })).json.confirmation_required).toBe(true)
    expect(exec).toHaveBeenCalledTimes(1)
    const status = await call('release_train_status', { trainId: next })
    expect(status.json).toMatchObject({ agentId: 'm2', exit: '1', reason: 'dev_moved' })
    expect(JSON.stringify([started, status, await db.settings.listOperatorJournal(projectId)])).not.toContain('private-value')
    const changed = await resume({ agentId: 'other' })
    await db.chat.addMessage(U, conversationId, 'u1', 'да', '10:03')
    expect((await resume({ agentId: 'other', confirmationCode: changed.json.confirmationCode })).json.error).toBe('machine_mismatch')
    expect(exec).toHaveBeenCalledTimes(2)
  })

  it.each([
    { applications: ['core'], expected: 'core' },
    { applications: ['make', 'kanban', 'make'], expected: 'make,kanban' },
    { applications: ['voice'], expected: 'stt-runner,tts-runner' },
    { applications: ['make', 'tts-runner', 'voice', 'stt-runner', 'voice', 'kanban'], expected: 'make,tts-runner,stt-runner,kanban' }
  ])('confirms and launches the same release train for $expected and reads its status', async ({ applications, expected }) => {
    const exec = vi.fn(async (_agent: string, command: string) => ({ exitCode: 0, timedOut: false,
      output: command.includes(' start ') ? JSON.stringify({ id: '20261215-221500-42', apps: expected }) : '{"id": "20261215-221500-42", "running": "false", "exit": "0", "tail": "Release train x: completed"}' }))
    await makeApp({ machines: { exec, canUse: async (_u, agent) => agent === 'm2' } })
    const args = { applications, agentId: 'm2' }
    await db.chat.addMessage(U, conversationId, 'u1', 'Подготовь выпуск', '10:00')
    const asked = await call('release_train_start', args)
    await db.chat.addMessage(U, conversationId, 'u1', 'да', '10:01')
    expect(asked.json).toMatchObject({ confirmation_required: true,
      summary: `Запустить поезд выпуска из dev: ${expected.split(',').join(', ')} на машине m2` })
    const changed = await call('release_train_start', { ...args, applications: ['billing'], confirmationCode: asked.json.confirmationCode })
    expect(changed.json).toMatchObject({ confirmation_required: true })
    const moved = await call('release_train_start', { ...args, agentId: 'other', confirmationCode: asked.json.confirmationCode })
    expect(moved.json).toMatchObject({ confirmation_required: true })
    const again = await call('release_train_start', args)
    expect(exec).not.toHaveBeenCalled()
    const started = await call('release_train_start', { ...args, applications: expected.split(','), confirmationCode: again.json.confirmationCode })
    expect(started.json).toMatchObject({ agentId: 'm2', id: '20261215-221500-42' })
    expect(exec).toHaveBeenCalledWith('m2', launcherSync + `"$HOME/.sislexa/bin/sislexa-release-train-launcher" start ${expected}`, 60_000, expect.objectContaining({ source: 'system', userId: U }))
    expect((await call('release_train_status', { trainId: '20261215-221500-42', agentId: 'm2' })).json).toMatchObject({ exit: '0', running: 'false' })
    expect((await call('release_train_status', { trainId: '20261215-221500-42', agentId: 'foreign' })).json).toMatchObject({ error: 'machine_forbidden' })
    // Without agentId the machine of the last started train is used.
    expect((await call('release_train_status', { trainId: '20261215-221500-42' })).json).toMatchObject({ agentId: 'm2', exit: '0' })
    // Without an id the newest job of the project is reported.
    expect((await call('release_train_status')).json).toMatchObject({ agentId: 'm2', exit: '0' })
  })

  it('creates and merges pull requests: dev directly, main only after confirmation', async () => {
    const sha = 'a'.repeat(40)
    const prs: Record<number, Record<string, unknown>> = {
      7: { number: 7, title: 'Fix', html_url: 'u7', state: 'open', base: { ref: 'dev' }, head: { ref: 'fix/x', sha }, mergeable: true },
      8: { number: 8, title: 'Release', html_url: 'u8', state: 'open', base: { ref: 'main' }, head: { ref: 'dev', sha }, mergeable: true }
    }
    const merges: string[] = []
    const fetch = vi.fn(async (url: string | URL, init?: RequestInit) => {
      const path = String(url).replace('https://api.github.com/repos/sislex/demo', '')
      const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status })
      if (path === '/pulls' && init?.method === 'POST') return json({ ...prs[7], title: JSON.parse(String(init.body)).title }, 201)
      const merge = /^\/pulls\/(\d+)\/merge$/.exec(path)
      if (merge) { merges.push(merge[1]!); return json({ sha: 'b'.repeat(40), merged: true }) }
      const pr = /^\/pulls\/(\d+)$/.exec(path)
      if (pr) return json(prs[Number(pr[1])])
      if (path.startsWith('/commits/')) return json({ check_runs: [{ name: 'gate', status: 'completed', conclusion: 'success' }] })
      return json({ message: 'Not Found' }, 404)
    }) as unknown as typeof globalThis.fetch
    await makeApp({ fetch, github: { readToken: async () => ({ token: 't' }), pullRequestToken: async () => ({ token: 't' }) } })
    expect((await call('pr_create', { repository: 'sislex/demo', head: 'fix/x', title: 'Fix' })).json).toMatchObject({ number: 7, base: 'dev' })
    const foreign = (await rpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'pr_create', arguments: { repository: 'other/demo', head: 'fix/x', title: 'Fix' } } })).result
    expect(foreign.isError).toBe(true)
    expect((await call('pr_status', { repository: 'sislex/demo', number: 7 })).json).toMatchObject({ checks: [{ name: 'gate', conclusion: 'success' }] })
    expect((await call('pr_merge', { repository: 'sislex/demo', number: 7, sha: 'c'.repeat(40) })).json).toMatchObject({ error: 'head_changed' })
    expect((await call('pr_merge', { repository: 'sislex/demo', number: 7 })).json).toMatchObject({ merged: true })
    const asked = await call('pr_merge', { repository: 'sislex/demo', number: 8 })
    expect(asked.json).toMatchObject({ confirmation_required: true })
    expect(merges).toEqual(['7'])
    expect((await call('pr_merge', { repository: 'sislex/demo', number: 8, confirmationCode: String(asked.json.confirmationCode) })).json).toMatchObject({ merged: true })
    expect(merges).toEqual(['7', '8'])
  })

  it('sends an arbitrary read-only SELECT to production encoded, and refuses anything else', async () => {
    const exec = vi.fn(async () => ({ exitCode: 0, timedOut: false, output: '{"rows": "id | name\\n1 | ann"}' }))
    await makeApp({ prodAgentId: 'prod', machines: { exec, canUse: async () => true } })
    const sql = "select id, name from users where name = 'ann'"
    expect((await call('prod_db_select', { sql: `${sql};` })).json).toMatchObject({ rows: 'id | name\n1 | ann' })
    expect(exec).toHaveBeenCalledWith('prod', `/usr/local/lib/voicechat/prod-ops.sh select ${Buffer.from(sql).toString('base64')}`, 60_000, expect.anything())
    for (const bad of ['delete from users', 'select 1; drop table users', 'select 1 \\gexec'])
      expect((await call('prod_db_select', { sql: bad })).json).toMatchObject({ error: 'invalid_select' })
    expect(exec).toHaveBeenCalledTimes(1)
  })

  it('runs production operations through the prod agent; switching an image needs confirmation', async () => {
    const exec = vi.fn(async (_agent: string, command: string) => ({ exitCode: 0, timedOut: false,
      output: command.endsWith('containers') ? '{"containers": "storage\\tghcr.io/sislex/storage:1\\tUp"}'
        : command.includes(' switch ') ? '{"service": "storage", "image": "ghcr.io/sislex/storage:2", "status": "running"}'
        : '{"query": "db-size", "result": "size\\n1 GB"}' }))
    await makeApp({ prodAgentId: 'prod', machines: { exec, canUse: async (_u, agent) => agent === 'prod' } })
    expect((await call('prod_containers')).json).toMatchObject({ containers: expect.stringContaining('storage') })
    expect((await call('prod_db_query', { query: 'db-size' })).json).toMatchObject({ result: 'size\n1 GB' })
    expect(exec).toHaveBeenCalledWith('prod', '/usr/local/lib/voicechat/prod-ops.sh query db-size', 60_000, expect.objectContaining({ source: 'system' }))
    await db.chat.addMessage(U, conversationId, 'u1', 'Переключи Storage', '10:00')
    const asked = await call('prod_service_switch', { service: 'storage', image: 'ghcr.io/sislex/storage:2' })
    expect(asked.json).toMatchObject({ confirmation_required: true })
    expect(exec.mock.calls.some(([, command]) => command.includes(' switch '))).toBe(false)
    await db.chat.addMessage(U, conversationId, 'u1', 'да', '10:01')
    expect((await call('prod_service_switch', { service: 'storage', image: 'ghcr.io/sislex/storage:2', confirmationCode: String(asked.json.confirmationCode) })).json)
      .toMatchObject({ status: 'running' })
    const bad = (await rpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'prod_logs', arguments: { service: 'storage; rm -rf /' } } })).result
    expect(bad.isError).toBe(true)
  })

  it('requires a separate exact storage approval even with confirmations disabled', async () => {
    const exec = vi.fn(async () => ({ exitCode: 0, timedOut: false, output: '{"verified":true,"target":"local"}' }))
    const canUse = vi.fn(async () => true)
    await makeApp({ requireConfirmations: false, prodAgentId: 'prod', machines: { exec, canUse } })
    const tool = 'prod_storage_switch'
    await db.chat.addMessage(U, conversationId, 'u1', 'Переключи файлы', '10:00')
    const asked = (await call(tool, { target: 'local' })).json
    expect(asked.confirmation_required).toBe(true)
    const args = { target: 'local', confirmationCode: asked.confirmationCode }
    for (const answer of ['нет', 'да']) {
      await db.chat.addMessage(U, conversationId, 'u1', answer, '10:01')
      expect((await call(tool, args)).json.awaiting_user).toBe(true)
    }
    await db.chat.addMessage(U, conversationId, 'u1', 'Подтверждаю: ' + String(asked.summary), '10:02')
    expect((await call(tool, { ...args, target: 'm6' })).json.awaiting_user).toBe(true)
    expect(exec).not.toHaveBeenCalled()
    expect((await call(tool, args)).json.verified).toBe(true)
    expect(exec).toHaveBeenCalledWith('prod', '/usr/local/lib/voicechat/prod-ops.sh storage-switch local', 300_000, expect.anything())
    expect((await call(tool, args)).json.confirmation_required).toBe(true)
    expect(exec).toHaveBeenCalledTimes(1)
  })

  it('rejects a helper response verifying a different storage target', async () => {
    const exec = vi.fn(async () => ({ exitCode: 0, timedOut: false, output: '{"verified":true,"target":"local"}' }))
    await makeApp({ prodAgentId: 'prod', machines: { exec, canUse: async () => true } })
    const name = 'prod_storage_switch'
    await db.chat.addMessage(U, conversationId, 'u1', 'На m6', '10:00')
    const asked = (await call(name, { target: 'm6' })).json
    await db.chat.addMessage(U, conversationId, 'u1', 'Подтверждаю: ' + String(asked.summary), '10:01')
    const result = await call(name, { target: 'm6', confirmationCode: asked.confirmationCode })
    expect(result.isError).toBe(true)
    expect(result.json.error).toBe('storage_switch_unverified')
  })

  it('rejects invalid targets and rechecks owner and production machine access', async () => {
    const exec = vi.fn(async () => ({ exitCode: 0, timedOut: false, output: '{}' }))
    await makeApp({ prodAgentId: 'prod', machines: { exec, canUse: async () => false } })
    const name = 'prod_storage_switch'
    const invalid = await rpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: { target: 'other' } } })
    expect(invalid.result.isError).toBe(true)
    await db.chat.addMessage(U, conversationId, 'u1', 'На m6', '10:00')
    const asked = (await call(name, { target: 'm6' })).json
    await db.chat.addMessage(U, conversationId, 'u1', 'Подтверждаю: ' + String(asked.summary), '10:01')
    const args = { target: 'm6', confirmationCode: asked.confirmationCode }
    const owner = vi.spyOn(db.projects, 'isProjectOwner').mockResolvedValueOnce(true).mockResolvedValueOnce(false)
    expect((await call(name, args)).json.error).toBe('project_owner_required')
    owner.mockRestore()
    expect((await call(name, args)).json.error).toBe('machine_forbidden')
    expect(exec).not.toHaveBeenCalled()
  })

  const actions = [
    { tool: 'release_train_start', args: { applications: ['core'], agentId: 'm2' }, change: { applications: ['billing'] } },
    { tool: 'release_deploy', args: { releaseId: 'r1' }, change: { releaseId: 'r2' } },
    { tool: 'prod_service_switch', args: { service: 'storage', image: 'ghcr.io/sislex/storage:2' }, change: { image: 'ghcr.io/sislex/storage:3' } }
  ]

  it.each(actions)('binds $tool recovery and redemption to the original scope and deadline', ({ tool, args, change }) => {
    let now = 0
    const confirmations = new OperatorConfirmations(() => now)
    const actor = { userId: U, projectId, conversationId }
    const code = confirmations.issue(actor, tool, args, 'before')
    for (const diff of [{ userId: 'other' }, { projectId: 'other' }, { conversationId: 'other' }]) {
      const other = { ...actor, ...diff }
      expect(Boolean(confirmations.resume(other, tool, args, 'after'))).toBe(false)
      expect(confirmations.redeem(code, other, tool, args, 'after')).toBe(false)
    }
    const foreign = { ...actor, projectId: 'other' }
    const foreignCode = confirmations.issue(foreign, tool, args, 'before')
    expect(confirmations.hasCompetingRequest(actor, tool, args, 'after')).toBe(false)
    expect(confirmations.redeem(foreignCode, foreign, tool, args, 'after')).toBe(true)
    expect(confirmations.resume(actor, tool, args, 'after')?.awaiting_user).toBe(false)
    const changed = { ...args, ...change }
    expect(Boolean(confirmations.resume(actor, tool, changed, 'after'))).toBe(false)
    expect(confirmations.redeem(code, actor, tool, changed, 'after')).toBe(false)
    now = 9 * 60_000
    expect(confirmations.resume(actor, tool, args, 'after')?.expiresInMinutes).toBe(1)
    now = 10 * 60_000
    expect(Boolean(confirmations.resume(actor, tool, args, 'after'))).toBe(false)
    expect(confirmations.redeem(code, actor, tool, args, 'after')).toBe(false)
  })

  function readyRelease() {
    return { id: 'r1', projectId, version: '1.2.3', branch: 'release/1.2.3', sha: 'a'.repeat(40),
      agentId: 'pc', status: 'ready' as const, attempt: 1, triggeredBy: U, previousReleaseId: null,
      createdAt: 1, releasedAt: null, checkoutPath: null, steps: [], deletedAt: null, archivedAt: null }
  }

  it('updates the public site on the build machine and waits for the end', async () => {
    let polls = 0
    const exec = vi.fn(async (_agent: string, command: string) => command.includes('--start')
      ? { exitCode: 0, timedOut: false, output: '{"state": "running", "prod": "0.1.9", "site": "0.1.8"}' }
      : { exitCode: 0, timedOut: false, output: JSON.stringify({ state: ++polls < 3 ? 'running' : 'done', prod: '0.1.9', site: '0.1.9', log: [] }) })
    await makeApp({ requireConfirmations: false, shipPollMs: 1, machines: { exec, canUse: async () => true } as never })
    expect((await call('site_release')).json).toMatchObject({ error: 'build_machine_required' })
    expect((await call('site_release', { agentId: 'm6' })).json).toMatchObject({ state: 'running', agentId: 'm6' })
    // The machine of the last site release is remembered.
    expect((await call('site_release_status')).json).toMatchObject({ state: 'done', site: '0.1.9' })
    expect(polls).toBe(3)
    exec.mockResolvedValue({ exitCode: 127, timedOut: false, output: '' })
    expect((await call('site_release', { agentId: 'm6' })).json).toMatchObject({ error: 'site_update_missing' })
  })

  async function shipFixture(options: Partial<OperatorDeps> = {}) {
    resetOperatorShips()
    const row = { ...readyRelease(), createdAt: Date.now() + 2_000_000 }
    vi.spyOn(db.releases, 'listProjectReleases').mockResolvedValue([row])
    vi.spyOn(db.releases, 'getProjectRelease').mockResolvedValue(row)
    const exec = vi.fn(async () => ({ exitCode: 0, timedOut: false,
      output: JSON.stringify({ id: '20261215-221500-42', apps: 'core', running: 'false', exit: '0' }) }))
    const send = vi.fn(async () => Response.json({ ...row, status: 'queued' }, { status: 202 }))
    await makeApp({ requireConfirmations: false, shipPollMs: 2, machines: { exec, canUse: async () => true },
      health: async () => ({ ok: true, version: row.version }), ...options }, new ReleaseBridge(db, 'http://kanban', send))
    const status = async () => (await call('release_ship_status', { waitSeconds: 0 })).json
    return { send, status, exec }
  }

  it('keeps daemon and reuse events across the Core UI and train jobs', async () => {
    const { exec, status } = await shipFixture()
    const result = (data: object) => ({ exitCode: 0, timedOut: false, output: JSON.stringify({ id: '20261215-221500-42', ...data }) })
    exec.mockResolvedValueOnce({ timedOut: true, exitCode: 1, output: '' })
      .mockImplementationOnce(async (...args: unknown[]) => result({ kind: 'core-ui',
        recoveryId: String(args[1]).split(' ').pop(), running: 'true', exit: '' }))
      .mockResolvedValueOnce(result({ exit: '0', events: 'RELEASE docker started\nRELEASE reuse core-ui 1.5.213' }))
      .mockResolvedValueOnce(result({}))
      .mockResolvedValueOnce(result({ exit: '0', events: 'RELEASE reuse kanban 2.0.1\nRELEASE cli ci-pending aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\nRELEASE docker retained' }))
    await call('release_ship', { agentId: 'm2', deploy: false, coreUi: true, applications: ['kanban'], summary: 'UI fixes' })
    await vi.waitFor(async () => expect(await status()).toMatchObject({
      stage: 'ready', dockerStarted: true, docker: 'retained', reused: { 'core-ui': '1.5.213', kanban: '2.0.1' },
      cli: { status: 'ci-pending', sha: 'a'.repeat(40), keptPrevious: true }
    }))
    expect(exec).toHaveBeenCalledWith('m2', expect.stringContaining(' ship-ui VUkgZml4ZXM= kanban'), expect.anything(), expect.anything())
  })

  it('stops at ready without waiting or deploying, including after restart', async () => {
    const countUserTurns = vi.fn(() => 1)
    const { send, status } = await shipFixture({ countUserTurns })
    await call('release_ship', { agentId: 'm2', deploy: false })
    await vi.waitFor(async () => expect(await status()).toMatchObject({ stage: 'ready', releaseId: 'r1' }))
    resetOperatorShips()
    expect(await status()).toMatchObject({ stage: 'ready', releaseId: 'r1' })
    expect(countUserTurns).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
  })

  it.each(['building', 'waiting-turns'])('cancels during %s and journals the actor', async stage => {
    let count = 3
    const { send, status } = await shipFixture({ countUserTurns: () => count, shipPollMs: stage === 'building' ? 100 : 2 })
    await call('release_ship', { agentId: 'm2' })
    await vi.waitFor(async () => expect(await status()).toMatchObject({ stage }))
    expect((await call('release_ship_cancel')).json).toMatchObject({ stage: 'cancelled', cancelledBy: U })
    count = 0
    await new Promise(resolve => setTimeout(resolve, 125))
    expect(await status()).toMatchObject({ stage: 'cancelled' })
    expect(send).not.toHaveBeenCalled()
    expect(await db.settings.listOperatorJournal(projectId, 20)).toContainEqual(
      expect.objectContaining({ tool: 'release_ship_cancel', userId: U, outcome: 'ok' }))
    resetOperatorShips()
    expect(await status()).toMatchObject({ stage: 'cancelled', cancelledBy: U })
  })

  it('publishes the live count and refuses cancellation as soon as the deploy request starts', async () => {
    let count = 2
    const countUserTurns = vi.fn(() => count)
    const notifyShip = vi.fn(async () => {})
    const holdStarts = vi.fn(() => vi.fn())
    const { send, status } = await shipFixture({ countUserTurns, notifyShip, holdStarts })
    let finish!: () => void
    const pending = new Promise<void>(resolve => { finish = resolve })
    const respond = send.getMockImplementation()!
    send.mockImplementationOnce(async () => { await pending; return respond() })
    await call('release_ship', { agentId: 'm2' })
    await vi.waitFor(async () => expect(await status()).toMatchObject({ stage: 'waiting-turns', activeTurns: 2 }))
    expect(countUserTurns).toHaveBeenCalledWith(U)
    count = 1
    await vi.waitFor(async () => expect(await status()).toMatchObject({ activeTurns: 1 }))
    expect(send).not.toHaveBeenCalled()
    count = 0
    await vi.waitFor(() => expect(send).toHaveBeenCalledOnce())
    try {
      expect(holdStarts.mock.invocationCallOrder[0]).toBeLessThan(send.mock.invocationCallOrder[0])
      expect(await call('release_ship_cancel')).toMatchObject({ isError: true, json: { stage: 'deploying', error: 'already_deploying' } })
    } finally { finish() }
    await vi.waitFor(async () => expect(await status()).toMatchObject({ stage: 'done' }))
    expect(notifyShip).toHaveBeenCalledWith(U, conversationId, expect.stringContaining('Началась выкладка'))
  })

  it('ends the operator turn, separates stalled answers and preserves the build at timeout', async () => {
    let now = 1_000_000
    const notifyShip = vi.fn(async () => {})
    const turns = [
      { userId: 'live', conversationId: 'a', startedAt: 1, lastActivityAt: 400_000, text: 'private' },
      { userId: 'idle', conversationId: 'b', startedAt: 2, lastActivityAt: 399_999, text: 'secret' }
    ]
    const { send, status, exec } = await shipFixture({ userTurns: () => turns, now: () => now, notifyShip })
    await call('release_ship', { agentId: 'm2' })
    await vi.waitFor(async () => expect(await status()).toMatchObject({ stage: 'waiting-turns' }))
    const waiting = (await call('release_ship_status')).json
    expect(waiting).toMatchObject({
      next: expect.stringContaining('заверши ход'), activeTurns: 2,
      waitingTurns: [{ userId: 'live', durationMs: 999_999, lastActivityAt: 400_000 }],
      stalledTurns: [{ userId: 'idle' }]
    })
    expect(JSON.stringify(waiting)).not.toMatch(/private|secret/)
    now += 900_000
    turns[0].lastActivityAt = now
    await vi.waitFor(async () => expect(await status()).toMatchObject({ stage: 'waiting-decision', releaseId: 'r1' }))
    expect(notifyShip).toHaveBeenCalledOnce()
    expect(send).not.toHaveBeenCalled()
    const jobs = exec.mock.calls.length
    turns.length = 0
    expect((await call('release_deploy', { releaseId: 'r1' })).json).toMatchObject({ status: 'queued' })
    expect(send).toHaveBeenCalledOnce()
    expect(exec).toHaveBeenCalledTimes(jobs)
  })

  it('requires a separate force reason and closes admission before submitting even a forced deploy', async () => {
    const resume = vi.fn()
    const holdStarts = vi.fn(() => resume)
    const { send } = await shipFixture({ countUserTurns: () => 1, holdStarts })
    expect((await call('release_deploy', { releaseId: 'r1' })).json).toMatchObject({ stage: 'waiting-decision' })
    const invalid = await rpc({ jsonrpc: '2.0', id: 1, method: 'tools/call',
      params: { name: 'release_deploy', arguments: { releaseId: 'r1', forceReason: '   ' } } })
    expect(invalid.result.isError).toBe(true)
    expect(send).not.toHaveBeenCalled()
    send.mockResolvedValueOnce(Response.json({}, { status: 409 }))
    await call('release_deploy', { releaseId: 'r1', forceReason: 'incident' })
    expect(holdStarts.mock.invocationCallOrder[0]).toBeLessThan(send.mock.invocationCallOrder[0])
    expect(resume).toHaveBeenCalledOnce()
  })

  it('releases and deploys in one call and reports the chain until the new version is live', async () => {
    resetOperatorShips()
    const row = { ...readyRelease(), createdAt: Date.now() + 1_000_000 }
    let built = false
    let version = '0.1.676'
    vi.spyOn(db.releases, 'listProjectReleases').mockImplementation(async () => built ? [row] : [])
    const exec = vi.fn(async (_agent: string, command: string) => {
      if (command.includes(' status ')) built = true
      return { exitCode: 0, timedOut: false, output: command.includes(' start ')
        ? JSON.stringify({ id: '20261215-221500-42', apps: 'core' }) : '{"id": "20261215-221500-42", "running": "false", "exit": "0", "tail": "JOB-OK"}' }
    })
    const send = vi.fn(async () => { version = row.version; return Response.json({ ...row, id: 'deploy1', status: 'queued' }, { status: 202 }) })
    await makeApp({ requireConfirmations: false, shipPollMs: 1, machines: { exec, canUse: async () => true },
      health: async () => ({ ok: true, version }) }, new ReleaseBridge(db, 'http://kanban', send))
    expect((await call('release_ship', { applications: ['core', 'make'], agentId: 'm2' })).json).toMatchObject({ error: 'invalid_applications' })
    expect((await call('release_ship', { coreUi: true, agentId: 'm2' })).json).toMatchObject({ error: 'summary_required' })
    const started = await call('release_ship', { agentId: 'm2' })
    expect(started.json).toMatchObject({ stage: 'building', trainId: '20261215-221500-42', applications: ['core'] })
    // One status call waits for the stage to change instead of answering «building» at once.
    expect((await call('release_ship_status', { waitSeconds: 240 })).json).not.toMatchObject({ stage: 'building' })
    await vi.waitFor(async () => expect((await call('release_ship_status')).json).toMatchObject({ stage: 'done', version: '1.2.3' }))
    expect(send).toHaveBeenCalledTimes(1)
    expect(exec.mock.calls.filter(([, command]) => command.includes(' start '))).toHaveLength(1)
    const journal = (await call('operator_journal')).json as unknown as Array<{ tool: string; outcome: string }>
    expect(journal.filter(item => item.outcome === 'ok').map(item => item.tool).sort()).toEqual(['release_deploy', 'release_ship', 'release_train_start'])
    // After the deploy restarts Core the chain state is gone; the journal and the release list still answer.
    resetOperatorShips()
    expect((await call('release_ship_status')).json).toMatchObject({ stage: 'done', version: '1.2.3' })
    version = '0.1.676'
    expect((await call('release_ship_status')).json).toMatchObject({ stage: 'interrupted', releaseId: 'r1' })
  })

  it('stops the release chain when the build fails and never deploys', async () => {
    resetOperatorShips()
    const exec = vi.fn(async (_agent: string, command: string) => ({ exitCode: 0, timedOut: false, output: command.includes(' start ')
      ? JSON.stringify({ id: '20261215-221500-43', apps: 'core' }) : '{"id": "20261215-221500-43", "running": "false", "exit": "1", "tail": "JOB-FAILED tests"}' }))
    const send = vi.fn(async () => Response.json({}, { status: 202 }))
    await makeApp({ requireConfirmations: false, shipPollMs: 1, machines: { exec, canUse: async () => true } }, new ReleaseBridge(db, 'http://kanban', send))
    expect((await call('release_ship_status')).json).toMatchObject({ ships: 'none' })
    expect((await call('release_ship', { agentId: 'm2' })).json).toMatchObject({ stage: 'building' })
    await vi.waitFor(async () => expect((await call('release_ship_status')).json).toMatchObject({ stage: 'failed', error: 'build_failed', detail: 'JOB-FAILED tests' }))
    expect(send).not.toHaveBeenCalled()
    // A finished chain does not block the next one.
    expect((await call('release_ship', { agentId: 'm2' })).json).toMatchObject({ stage: 'building' })
  })

  it('names the ready record of the same version when a deployed record is asked to deploy again', async () => {
    const row = readyRelease()
    vi.spyOn(db.releases, 'getProjectRelease').mockResolvedValue({ ...row, status: 'released' })
    const list = vi.spyOn(db.releases, 'listProjectReleases').mockResolvedValue([{ ...row, status: 'released' }, { ...row, id: 'r-ready' }])
    await makeApp({ requireConfirmations: false }, new ReleaseBridge(db, 'http://kanban', vi.fn(async () => Response.json({}, { status: 202 }))))
    expect((await call('release_deploy', { releaseId: row.id })).json).toMatchObject({ error: 'release_not_ready', status: 'released', readyReleaseId: 'r-ready' })
    list.mockResolvedValue([{ ...row, status: 'released' }])
    const alone = (await call('release_deploy', { releaseId: row.id })).json
    expect(alone).toMatchObject({ error: 'release_not_ready', status: 'released' })
    expect(alone.readyReleaseId).toBeUndefined()
  })

  it('accepts the suggested deploy reply only in a new message for the verified release', async () => {
    const row = readyRelease()
    const lookup = vi.spyOn(db.releases, 'getProjectRelease').mockResolvedValue(row)
    const send = vi.fn(async () => Response.json({ ...row, id: 'deploy1', status: 'queued' }, { status: 202 }))
    await makeApp({}, new ReleaseBridge(db, 'http://kanban', send))
    const answer = 'Да, подтверждаю деплой 1.2.3'
    const message = (text: string) => db.chat.addMessage(U, conversationId, 'u1', text, '10:00')
    const request = (confirmationCode?: unknown, releaseId = row.id) => call('release_deploy', { releaseId, confirmationCode })
    await message(answer)
    lookup.mockResolvedValueOnce({ ...row, status: 'checking' }).mockResolvedValueOnce({ ...row, branch: 'release/1.2.4' })
    expect((await request()).json.error).toBe('release_not_ready')
    expect((await request()).json.error).toBe('invalid_branch')
    const { summary, instruction, confirmationCode } = (await request()).json
    for (const value of [row.version, row.id, row.sha]) expect(summary).toContain(value)
    expect(instruction).toContain('«' + answer + '»')
    expect((await request(confirmationCode)).json.awaiting_user).toBe(true)
    for (const text of ['Да, подтверждаю деплой 1.2.30', answer + ', если тесты пройдут', 'Нет', answer + '?']) {
      await message(text)
      expect((await request()).json.awaiting_user).toBe(true)
      expect((await request(confirmationCode)).json.awaiting_user).toBe(true)
    }
    await message(answer)
    lookup.mockResolvedValueOnce({ ...row, sha: 'b'.repeat(40) }).mockResolvedValueOnce({ ...row, id: 'r2' })
    expect((await request(confirmationCode)).json.confirmation_required).toBe(true)
    expect((await request(confirmationCode, 'r2')).json.confirmation_required).toBe(true)
    expect(send).not.toHaveBeenCalled()
    expect((await request()).json).toMatchObject({ confirmationCode, awaiting_user: false })
    expect((await request(confirmationCode)).json.id).toBe('deploy1')
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('recovers each release action across turns and spends each explicit reply once', async () => {
    const row = readyRelease()
    vi.spyOn(db.releases, 'getProjectRelease').mockResolvedValue(row)
    const send = vi.fn(async () => Response.json({ ...row, id: 'deploy1', status: 'queued' }, { status: 202 }))
    const exec = vi.fn(async () => ({ exitCode: 0, timedOut: false, output: '{"id":"20261215-221500-42","status":"running"}' }))
    await makeApp({ prodAgentId: 'prod', machines: { exec, canUse: async () => true } }, new ReleaseBridge(db, 'http://kanban', send))
    await db.chat.addMessage(U, conversationId, 'u1', 'Покажи действия', '10:00')
    const requests = []
    for (const { tool, args } of actions) {
      const { confirmationCode: code, summary, instruction } = (await call(tool, args)).json
      if (tool === 'release_deploy') expect(instruction).toContain('«Подтверждаю: ' + String(summary) + '»')
      expect(typeof code).toBe('string')
      const submit = (confirmationCode: unknown) => call(tool, { ...args, confirmationCode })
      expect((await submit(code)).json.awaiting_user).toBe(true)
      requests.push({ tool, args, code, submit, summary })
    }
    for (const answer of ['нет', 'да?', 'да, но не сейчас', 'Да, собери образ', 'да']) {
      await db.chat.addMessage(U, conversationId, 'u1', answer, '10:01')
      for (const { tool, args, code, submit } of requests) {
        expect((await call(tool, args)).json.awaiting_user).toBe(true)
        expect((await submit(code)).json.awaiting_user).toBe(true)
      }
    }
    for (const [i, { tool, args, code, submit, summary }] of requests.entries()) {
      const answer = i === requests.length - 1 ? 'Да!' : 'Подтверждаю: ' + String(summary)
      await db.chat.addMessage(U, conversationId, 'u1', answer, '10:0' + (i + 2))
      kbToolBroker.unregister(TURN)
      kbToolBroker.register(TURN, { userId: U, conversationId, projectId, turnId: 'approval-' + i })
      const recovered = (await call(tool, args)).json
      expect(recovered.confirmationCode === code).toBe(true)
      expect(recovered.awaiting_user).toBe(false)
      expect((await submit(requests[(i + 1) % requests.length]!.code)).json.confirmation_required).toBe(true)
      expect(exec.mock.calls.length + send.mock.calls.length).toBe(i)
      expect((await submit(recovered.confirmationCode)).json.confirmation_required).toBeUndefined()
      expect((await submit(code)).json.confirmation_required).toBe(true)
      for (const other of requests.slice(i + 1)) {
        expect((await other.submit(other.code)).json.awaiting_user).toBe(true)
      }
    }
    expect(exec).toHaveBeenCalledTimes(2)
    expect(send).toHaveBeenCalledTimes(1)
    const journal = JSON.stringify((await call('operator_journal')).json)
    for (const { code } of requests) expect(journal.includes(String(code))).toBe(false)
    expect(journal.includes('mcp-release-')).toBe(false)
  })

  it.each(['launcher_timeout', 'launcher_unavailable'] as const)('withholds the package code on %s', async error => {
    const exec = vi.fn(async () => {
      if (error === 'launcher_unavailable') throw new Error('private-output')
      return { exitCode: 0, timedOut: true, output: 'private-output' }
    })
    await makeApp({ machines: { exec, canUse: async () => true } })
    await db.chat.addMessage(U, conversationId, 'u1', 'Выпусти Core UI', '10:00')
    const result = await call('package_release', { package: 'core-ui', agentId: 'm6', summary: 'UI fixes' })
    expect(result).toMatchObject({ isError: true, json: { agentId: 'm6', error } })
    expect(result.json).not.toHaveProperty('confirmationCode')
    expect(JSON.stringify([result, await db.settings.listOperatorJournal(projectId, 10)])).not.toContain('private-output')
    expect(exec).toHaveBeenCalledTimes(1)
  })

  it('checks the selected launcher without running it before issuing or recovering a package code', async () => {
    const home = mkdtempSync(join(tmpdir(), 'operator-package-'))
    try {
      const bin = join(home, '.sislexa/bin')
      mkdirSync(bin, { recursive: true })
      const file = join(bin, 'sislexa-release-train-launcher')
      const exec = vi.fn(async (_agent: string, command: string) => {
        const run = spawnSync('/bin/sh', ['-c', command], { env: { HOME: home } })
        return { exitCode: run.status, timedOut: false, output: 'private-output' }
      })
      await makeApp({ machines: { exec, canUse: async () => true } })
      await db.chat.addMessage(U, conversationId, 'u1', 'Выпусти Core UI', '10:00')
      const request = () => call('package_release', { package: 'core-ui', agentId: 'm6', summary: 'UI fixes' })
      const missing = await request()
      expect(missing).toMatchObject({ isError: true, json: { agentId: 'm6', error: 'launcher_missing' } })
      expect(missing.json).not.toHaveProperty('confirmationCode')
      writeFileSync(file, '#!/bin/sh\nexit 99', { mode: 0o755 })
      expect((await request()).json.confirmationCode).toEqual(expect.any(String))
      rmSync(file)
      writeFileSync(file, 'exit 99', { mode: 0o644 })
      const blocked = await request()
      expect(blocked).toMatchObject({ isError: true, json: { agentId: 'm6', error: 'launcher_not_executable' } })
      expect(blocked.json).not.toHaveProperty('confirmationCode')
      expect(exec.mock.calls.map(([id]) => id)).toEqual(['m6', 'm6', 'm6'])
      expect(exec.mock.calls.every(([, command]) => !command.includes('core-ui'))).toBe(true)
      expect(JSON.stringify([missing, blocked, await db.settings.listOperatorJournal(projectId, 10)])).not.toContain('private-output')
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })

  it.each([
    [0, 'private-output', 'launcher_invalid_response'],
    [0, 'null', 'launcher_invalid_response'],
    [0, '{"kind":"core-ui","extra":"private-output"}', 'launcher_invalid_response'],
    [4, '{"error":"private-output"}', 'launcher_invalid_response'],
    [4, '{"error":"core_ui_release_script_missing","detail":"private-output"}', 'core_ui_release_script_missing'],
    [126, 'private-output', 'launcher_not_executable'],
    [127, 'private-output', 'launcher_missing']
  ] as const)('sanitizes package launcher responses (%i, %s)', async (exitCode, output, error) => {
    const exec = vi.fn(async (_agent: string, command: string) =>
      command.includes(' core-ui ') ? { exitCode, output, timedOut: false } : { exitCode: 0, output: '', timedOut: false })
    await makeApp({ machines: { exec, canUse: async () => true } })
    await db.chat.addMessage(U, conversationId, 'u1', 'Выпусти Core UI', '10:00')
    const args = { package: 'core-ui', summary: 'UI fixes', agentId: 'm6' }
    const { confirmationCode } = (await call('package_release', args)).json
    await db.chat.addMessage(U, conversationId, 'u1', 'да', '10:01')
    const result = await call('package_release', { ...args, confirmationCode })
    expect(result).toMatchObject({ isError: true, json: { agentId: 'm6', error } })
    expect(JSON.stringify([result, await db.settings.listOperatorJournal(projectId, 10)])).not.toContain('private-output')
  })

  it('recovers only the confirmed package launch and never republishes after timeout', async () => {
    const id = '20261216-010000-1'
    let found = false
    let allowed = true
    let key = ''
    const exec = vi.fn(async (_agent: string, command: string) => {
      if (command.includes(' core-ui ')) {
        key = command.split(' ').pop()!
        return { timedOut: true, exitCode: 1, output: 'private-output' }
      }
      const lookup = command.includes(' package-status ')
      return { timedOut: false, exitCode: lookup && !found ? 2 : 0, output: JSON.stringify(
        lookup && !found ? { error: 'not_found', tail: 'private-output' } :
          { id, kind: 'core-ui', recoveryId: key, running: 'false', exit: '0', extra: 'private-output' }) }
    })
    await makeApp({ machines: { exec, canUse: async () => allowed } })
    const args = { package: 'core-ui', summary: 'UI fixes', agentId: 'm6' }
    await db.chat.addMessage(U, conversationId, 'u1', 'Выпусти Core UI', '10:00')
    const { confirmationCode } = (await call('package_release', args)).json
    expect(key).toBe('')
    await db.chat.addMessage(U, conversationId, 'u1', 'да', '10:01')
    const lost = await call('package_release', { ...args, confirmationCode })
    expect(key).toMatch(/^[a-f0-9]{32}$/)
    expect(lost.json).toMatchObject({ error: 'launcher_timeout', lookupError: 'train_not_found', recoveryId: key })
    const status = (recoveryId: string, agentId?: string) => call('release_train_status', { recoveryId, agentId })
    const count = exec.mock.calls.length
    expect((await status('0'.repeat(32))).json.error).toBe('train_not_found')
    expect((await status(key, 'm2')).json.error).toBe('machine_mismatch')
    expect((await call('release_train_status', { trainId: id, agentId: 'm6' })).json.error).toBe('train_not_found')
    allowed = false
    expect((await status(key)).json.error).toBe('machine_forbidden')
    expect(exec).toHaveBeenCalledTimes(count)
    allowed = true
    found = true
    const recovered = await status(key)
    expect(recovered.json).toMatchObject({ agentId: 'm6', trainId: id, recovered: true, exit: '0' })
    expect((await call('release_train_status', { trainId: id, agentId: 'm2' })).json.error).toBe('machine_mismatch')
    expect(exec.mock.calls.filter(([, command]) => command.includes(' core-ui '))).toHaveLength(1)
    expect(JSON.stringify([lost, recovered, await db.settings.listOperatorJournal(projectId)])).not.toContain('private-output')
  })

  it('keeps concurrent package lookups distinct and rejects a different request in the reply', async () => {
    const keys: string[] = []
    const exec = vi.fn(async (_agent: string, command: string) => {
      const key = command.split(' ').pop()!
      if (command.includes(' core-ui ')) {
        keys.push(key)
        throw Error('private-output')
      }
      return { timedOut: false, exitCode: 0, output: JSON.stringify({ recoveryId: keys[0], kind: 'core-ui',
        id: '20261216-010000-1', running: 'true', exit: '', tail: 'private-output' }) }
    })
    await makeApp({ requireConfirmations: false, machines: { exec, canUse: async () => true } })
    const start = () => call('package_release', { package: 'core-ui', summary: 'UI fixes', agentId: 'm6' })
    const results = await Promise.all([start(), start()])
    expect(new Set(keys).size).toBe(2)
    expect(results.map(r => r.json)).toEqual(expect.arrayContaining([
      expect.objectContaining({ recovered: true, running: 'true', trainId: '20261216-010000-1' }),
      expect.objectContaining({ lookupError: 'launcher_invalid_response', recoveryId: keys[1] })
    ]))
    expect(JSON.stringify(results)).not.toContain('private-output')
  })

  it('recovers the original package request across turns and launches only once with its code', async () => {
    const exec = vi.fn(async (_agent: string, command: string) => ({
      exitCode: 0, timedOut: false, output: command.includes(' core-ui ') ? '{"kind":"core-ui","id":"20261216-010000-1","extra":"private-output"}' : ''
    }))
    const launches = () => exec.mock.calls.filter(([, command]) => command.includes(' core-ui '))
    await makeApp({ machines: { exec, canUse: async () => true } })
    const args = { package: 'core-ui', summary: 'UI fixes', agentId: 'm2' }
    await db.chat.addMessage(U, conversationId, 'u1', 'Выпусти Core UI', '10:00')
    const first = (await call('package_release', args)).json.confirmationCode
    expect(typeof first).toBe('string')
    const submit = (confirmationCode: unknown) => call('package_release', { ...args, confirmationCode })
    expect((await submit(first)).json.awaiting_user).toBe(true)

    await db.chat.addMessage(U, conversationId, 'u1', 'да', '10:01')
    kbToolBroker.unregister(TURN)
    kbToolBroker.register(TURN, { userId: U, conversationId, projectId, turnId: 't2' })
    const changed = await call('package_release', { ...args, summary: 'Other changes' })
    expect(changed.json.confirmationCode === first).toBe(false)
    expect((await submit(changed.json.confirmationCode)).json.confirmation_required).toBe(true)
    const recovered = (await call('package_release', args)).json
    expect(recovered.confirmation_required).toBe(true)
    expect(recovered.confirmationCode === first).toBe(true)
    expect(launches()).toHaveLength(0)
    expect((await submit(recovered.confirmationCode)).json.kind).toBe('core-ui')
    expect((await submit(first)).json.confirmation_required).toBe(true)
    expect(launches()).toHaveLength(1)
    expect(JSON.stringify((await call('operator_journal')).json)).not.toContain('private-output')
    expect(JSON.stringify((await call('operator_journal')).json).includes(String(first))).toBe(false)
  })

  it('keeps package requests scoped to their chat and expires them at the original deadline', async () => {
    let now = 0
    const exec = vi.fn(async (_agent: string, _command: string) => ({ exitCode: 0, timedOut: false, output: '' }))
    await makeApp({ confirmations: new OperatorConfirmations(() => now), machines: { exec, canUse: async () => true } })
    const args = { package: 'core-ui', summary: 'UI fixes', agentId: 'm2' }
    await db.chat.addMessage(U, conversationId, 'u1', 'Выпусти Core UI', '10:00')
    const first = (await call('package_release', args)).json.confirmationCode
    const other = (await db.chat.createConversation(U, 'Другой чат')).id
    await db.chat.setConversationAssistantMode(U, other, 'operator')
    kbToolBroker.unregister(TURN)
    kbToolBroker.register(TURN, { userId: U, conversationId: other, projectId, turnId: 'other' })
    await db.chat.addMessage(U, other, 'u1', 'да', '10:05')
    expect((await call('package_release', { ...args, confirmationCode: first })).json.confirmation_required).toBe(true)
    expect((await call('package_release', args)).json.confirmationCode === first).toBe(false)
    kbToolBroker.unregister(TURN)
    kbToolBroker.register(TURN, { userId: U, conversationId, projectId, turnId: 't2' })
    await db.chat.addMessage(U, conversationId, 'u1', 'нет', '10:09')
    now = 9 * 60_000
    const retry = (await call('package_release', args)).json
    expect(retry.confirmationCode === first).toBe(true)
    expect(retry.expiresInMinutes).toBe(1)
    now = 10 * 60_000
    await db.chat.addMessage(U, conversationId, 'u1', 'да', '10:10')
    const fresh = (await call('package_release', args)).json
    expect(fresh.confirmationCode === first).toBe(false)
    expect((await call('package_release', { ...args, confirmationCode: first })).json.confirmation_required).toBe(true)
    expect(exec.mock.calls.every(([, command]) => command.startsWith('[ -f '))).toBe(true)
  })

  it.each([
    ['missing launcher', false, 0, 'launcher_unavailable'],
    ['unreachable Docker API', true, 1, 'docker_unavailable'],
    ['ready builder', true, 0, null]
  ] as const)('checks the Storage builder before confirmation: %s', async (_, installed, dockerExit, error) => {
    const home = mkdtempSync(join(tmpdir(), 'operator-builder-'))
    try {
      const bin = join(home, '.sislexa/bin')
      mkdirSync(bin, { recursive: true })
      if (installed) writeFileSync(join(bin, 'sislexa-release-train-launcher'), '#!/bin/sh\nexit 99', { mode: 0o755 })
      writeFileSync(join(bin, 'docker'), `#!/bin/sh
case "$*" in
  info) exit ${dockerExit} ;;
  "buildx version") exit 0 ;;
  *) exit 99 ;;
esac`, { mode: 0o755 })
      const exec = vi.fn(async (_id: string, command: string) => {
        const run = spawnSync('/bin/sh', ['-c', command], { env: { HOME: home, PATH: bin } })
        return { exitCode: run.status, timedOut: false, output: run.stderr.toString() }
      })
      await makeApp({ machines: { exec, canUse: async () => true } })
      await db.chat.addMessage(U, conversationId, 'u1', 'Собери Storage', '10:00')
      const result = await call('image_build_push', { image: 'storage', commit: 'a'.repeat(40), agentId: 'm2' })
      expect(exec).toHaveBeenCalledTimes(1)
      expect(exec.mock.calls[0]![0]).toBe('m2')
      if (error) {
        expect(result).toMatchObject({ isError: true, json: { agentId: 'm2', error, hint: expect.any(String) } })
        expect(result.json).not.toHaveProperty('confirmationCode')
        expect((await db.settings.listOperatorJournal(projectId, 10)).map(entry => entry.outcome)).toEqual(['error'])
      } else {
        expect(result.json).toMatchObject({ confirmation_required: true, confirmationCode: expect.any(String) })
      }
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })

  it('recovers the Storage request across turns and launches once only after explicit approval', async () => {
    const exec = vi.fn(async (_agent: string, command: string) => ({
      exitCode: 0, timedOut: false, output: command.includes(' image storage ') ? '{"kind":"image"}' : ''
    }))
    const launches = () => exec.mock.calls.filter(([, command]) => command.includes(' image storage '))
    await makeApp({ machines: { exec, canUse: async () => true } })
    const args = { image: 'storage', commit: 'a'.repeat(40), agentId: 'm2' }
    const request = async () => (await call('image_build_push', args)).json
    await db.chat.addMessage(U, conversationId, 'u1', 'Собери Storage', '10:00')
    const other = { ...args, commit: 'c'.repeat(40) }
    const otherCode = (await call('image_build_push', other)).json.confirmationCode
    const first = (await request()).confirmationCode
    expect(typeof first).toBe('string')
    const submit = (changes = {}) => call('image_build_push', { ...args, confirmationCode: first, ...changes })
    expect((await request()).awaiting_user).toBe(true)
    expect((await submit()).json.awaiting_user).toBe(true)
    for (const answer of ['нет', 'какой коммит?', 'да, но не публикуй']) {
      await db.chat.addMessage(U, conversationId, 'u1', answer, '10:01')
      expect((await request()).awaiting_user).toBe(true)
      expect((await submit()).json.awaiting_user).toBe(true)
    }
    await db.chat.addMessage(U, conversationId, 'u1', 'Да, собери и опубликуй Storage!', '10:02')
    kbToolBroker.unregister(TURN)
    kbToolBroker.register(TURN, { userId: U, conversationId, projectId, turnId: 't2' })
    expect((await submit({ agentId: 'm1' })).json.confirmation_required).toBe(true)
    expect((await submit({ commit: 'b'.repeat(40) })).json.confirmation_required).toBe(true)
    const recovered = await request()
    expect(recovered.confirmationCode === first).toBe(true)
    expect(recovered.awaiting_user).toBe(false)
    expect(launches()).toHaveLength(0)
    expect((await submit()).json.kind).toBe('image')
    expect((await call('image_build_push', { ...other, confirmationCode: otherCode })).json.awaiting_user).toBe(true)
    expect((await submit()).json.confirmation_required).toBe(true)
    expect(launches()).toHaveLength(1)
    const journal = await db.settings.listOperatorJournal(projectId, 20)
    expect(journal.filter(entry => entry.outcome === 'confirmation_required' && entry.args.commit === args.commit)).toHaveLength(1)
    expect(JSON.stringify(journal).includes(String(first))).toBe(false)
  })

  it('scopes Storage recovery and redemption and preserves the original deadline', () => {
    let now = 0
    const confirmations = new OperatorConfirmations(() => now)
    const actor = { userId: U, conversationId, projectId }
    const args = { image: 'storage', commit: 'a'.repeat(40), agentId: 'm2' }
    const tool = 'image_build_push'
    const code = confirmations.issue(actor, tool, args, 'before')
    for (const key of ['userId', 'conversationId', 'projectId']) {
      const other = { ...actor, [key]: 'other' }
      expect(Boolean(confirmations.resume(other, tool, args, 'after'))).toBe(false)
      expect(confirmations.redeem(code, other, tool, args, 'after')).toBe(false)
    }
    for (const changed of [{ ...args, commit: 'b'.repeat(40) }, { ...args, agentId: 'm1' }, { ...args, image: 'other' }]) {
      expect(Boolean(confirmations.resume(actor, tool, changed, 'after'))).toBe(false)
    }
    now = 9 * 60_000
    expect(confirmations.resume(actor, tool, args, 'after')?.expiresInMinutes).toBe(1)
    now = 10 * 60_000
    expect(Boolean(confirmations.resume(actor, tool, args, 'after'))).toBe(false)
    expect(confirmations.redeem(code, actor, tool, args, 'after')).toBe(false)
  })

  it('reports missing Core launcher sources before running build commands', async () => {
    const exec = vi.fn()
    await makeApp({ requireConfirmations: false, machines: { exec, canUse: async () => true } },
      new ReleaseBridge(db, 'http://kanban', async () => Response.json({ ready: true })))
    const source = vi.spyOn(launcherSource, 'releaseLauncher').mockReturnValue(null)
    try {
      const expected = { isError: true, json: { error: 'launcher_source_missing', hint: expect.stringContaining('scripts/operator/') } }
      const args = { agentId: 'm6', applications: ['core'] }
      expect(await call('release_preflight', { agentId: 'm6' })).toMatchObject(expected)
      expect(await call('release_train_start', args)).toMatchObject(expected)
      expect(await call('release_ship', args)).toMatchObject(expected)
      expect(await call('package_release', { agentId: 'm6', package: 'core-ui', summary: 'Test' })).toMatchObject(expected)
      expect(exec).not.toHaveBeenCalled()
    } finally { source.mockRestore() }
  })

  it.each(['match', 'mismatch', 'unknown'])('reports launcher version in read-only preflight (%s)', async output => {
    const exec = vi.fn(async () => ({ exitCode: 0, output, timedOut: false }))
    await makeApp({ machines: { exec, canUse: async () => true } },
      new ReleaseBridge(db, 'http://kanban', async () => Response.json({ ready: true })))
    expect((await call('release_preflight', { agentId: 'm6' })).json).toMatchObject({
      ready: true, launcherAgentId: 'm6', launcherMatches: output === 'unknown' ? null : output === 'match'
    })
    expect(exec).toHaveBeenCalledWith('m6', launcherProbe, 20_000, expect.anything())
  })

  it('stops the train with an actionable error when writing the launcher fails', async () => {
    const exec = vi.fn(async () => ({ exitCode: 73, output: 'private', timedOut: false }))
    await makeApp({ requireConfirmations: false, machines: { exec, canUse: async () => true } })
    expect(await call('release_train_start', { applications: ['core'], agentId: 'm6' })).toMatchObject({
      isError: true, json: { error: 'launcher_update_failed', hint: expect.stringContaining('права записи') }
    })
    expect(exec).toHaveBeenCalledTimes(1)
  })

  it('releases Core UI and builds images on the build machine after confirmation', async () => {
    const exec = vi.fn(async (_agent: string, command: string) => ({ exitCode: 0, timedOut: false, output: `{"id": "20261216-010000-1", "kind": "${command.slice(launcherSync.length).split(' ')[1]}"}` }))
    await makeApp({ machines: { exec, canUse: async () => true } })
    await db.chat.addMessage(U, conversationId, 'u1', 'Выпусти Core UI', '10:00')
    const asked = await call('package_release', { package: 'core-ui', summary: 'Режим «Оператор»', agentId: 'm2' })
    expect(asked.json).toMatchObject({ confirmation_required: true })
    expect(exec.mock.calls[0]).toMatchObject(['m2', expect.stringContaining('[ -x '), 20_000, expect.anything()])
    await db.chat.addMessage(U, conversationId, 'u1', 'да', '10:01')
    expect((await call('package_release', { package: 'core-ui', summary: 'Режим «Оператор»', agentId: 'm2', confirmationCode: String(asked.json.confirmationCode) })).json).toMatchObject({ kind: 'core-ui', trainId: '20261216-010000-1' })
    expect(exec.mock.calls[1]![1].split(' ')).toEqual([...(launcherSync + '"$HOME/.sislexa/bin/sislexa-release-train-launcher"').split(' '),
      'core-ui', Buffer.from('Режим «Оператор»').toString('base64'), expect.stringMatching(/^[0-9a-f]{32}$/)])
    const sha = 'f'.repeat(40)
    // The build machine of the previous job is the default.
    const image = await call('image_build_push', { image: 'storage', commit: sha })
    await db.chat.addMessage(U, conversationId, 'u1', 'Да, собери образ', '10:02')
    expect((await call('image_build_push', { image: 'storage', commit: sha, confirmationCode: String(image.json.confirmationCode) })).json).toMatchObject({ agentId: 'm2', kind: 'image' })
    expect(exec.mock.calls[2]).toMatchObject(['m2', expect.stringContaining('docker info'), 20_000, expect.anything()])
    expect(exec.mock.calls[3]![1]).toBe(launcherSync + `"$HOME/.sislexa/bin/sislexa-release-train-launcher" image storage ${sha}`)
  })

  it('keeps operator notes per project and lists expiring component tokens', async () => {
    const exec = vi.fn(async () => ({ exitCode: 0, timedOut: false, output: '{"days": "14", "expiring": "would_renew core->image-studio"}' }))
    await makeApp({ prodAgentId: 'prod', machines: { exec, canUse: async () => true } })
    const saved = await call('operator_note_save', { text: 'Релиз dev на прод без подтверждения', kind: 'permission' })
    await call('operator_note_save', { text: 'Ключ ghp_abcdefghijklmnopqrstuvwxyz0123 не хранить' })
    const notes = (await call('operator_notes')).json.notes as Array<{ id: string; text: string; kind: string }>
    expect(notes).toHaveLength(2)
    expect(notes[1]).toMatchObject({ kind: 'permission' })
    expect(notes[0]!.text).not.toContain('ghp_')
    // A query returns only the matching notes, the best match first; word endings do not matter.
    await call('operator_note_save', { text: 'Стенд 25273 на m2: список моделей чата — stand-models-sync' })
    const found = (await call('operator_notes', { query: 'стенды m2 модели' })).json as unknown as { notes: Array<{ text: string }>; matched: number; total: number }
    expect(found).toMatchObject({ matched: 1, total: 3 })
    expect(found.notes[0]!.text).toContain('stand-models-sync')
    expect((await call('operator_notes', { query: 'несуществующее' })).json).toMatchObject({ matched: 0, notes: [] })
    const stand = (await call('operator_notes', { query: '25273' })).json as unknown as { notes: Array<{ id: string }> }
    await call('operator_note_delete', { id: stand.notes[0]!.id })
    expect((await call('operator_note_delete', { id: String(saved.json.saved) })).json).toMatchObject({ count: 1 })
    expect((await call('operator_note_delete', { id: 'missing' })).json).toMatchObject({ error: 'note_not_found' })
    expect((await call('component_tokens')).json).toMatchObject({ expiring: 'would_renew core->image-studio' })
    expect(exec).toHaveBeenCalledWith('prod', '/usr/local/lib/voicechat/prod-ops.sh tokens 60', 240_000, expect.anything())
  })

  it('reads root disk usage and Docker image size from the production agent', async () => {
    const disk = { freeBytes: 9_000_000_000, usedBytes: 41_000_000_000, dockerImagesSize: '22.4GB' }
    const exec = vi.fn(async () => ({ exitCode: 0, timedOut: false, output: JSON.stringify(disk) + '\n' }))
    await makeApp({ prodAgentId: 'prod', machines: { exec, canUse: async () => true } })
    expect((await call('prod_disk')).json).toEqual(disk)
    expect(exec).toHaveBeenCalledWith('prod', '/usr/local/lib/voicechat/prod-ops.sh disk', 60_000, expect.anything())
  })

  it.each([false, true])('measures the stand through MCP with a legacy helper = %s', async legacy => {
    const script = fileURLToPath(new URL('../../../../scripts/operator/prod-ops.sh', import.meta.url))
    const exec = vi.fn(async (_agent: string, command: string) => {
      if (command === '/usr/local/lib/voicechat/prod-ops.sh disk') {
        if (legacy) return { exitCode: 2, timedOut: false, output: '{"error":"usage"}\n' }
        command = 'source "$1" disk'
      }
      const result = spawnSync('bash', ['-c', 'docker() { echo 22.4GB; }\n' + command, 'stand', script], { encoding: 'utf8' })
      return { exitCode: result.status, timedOut: false, output: result.stdout }
    })
    await makeApp({ prodAgentId: 'stand', machines: { exec, canUse: async () => true } })
    const { json, isError } = await call('prod_disk')
    expect(isError).toBeFalsy()
    expect(json.freeBytes).toBeGreaterThanOrEqual(0)
    expect(json.usedBytes).toBeGreaterThan(0)
    expect(json.dockerImagesSize).toBe('22.4GB')
    expect(exec).toHaveBeenCalledTimes(legacy ? 2 : 1)
  })

  it.each([
    { output: '{}', exitCode: 0, timedOut: false, reason: 'invalid_metrics' },
    { output: '{"error":"disk_measurement_failed"}', exitCode: 1, timedOut: false, reason: 'disk_measurement_failed' },
    { output: '', exitCode: null, timedOut: true, reason: 'timeout' }
  ])('reports disk measurement failure ($reason)', async result => {
    const exec = vi.fn(async () => result)
    await makeApp({ prodAgentId: 'stand', machines: { exec, canUse: async () => true } })
    expect(await call('prod_disk')).toMatchObject({
      isError: true, json: { error: 'prod_disk_measurement_failed', reason: result.reason }
    })
    expect(exec).toHaveBeenCalledTimes(1)
  })

  it('diagnoses an unsuccessful legacy probe and never retries it', async () => {
    const exec = vi.fn()
      .mockResolvedValueOnce({ output: '{"error":"usage"}', exitCode: 2, timedOut: false })
      .mockResolvedValueOnce({ output: 'python3 unavailable', exitCode: 127, timedOut: false })
    await makeApp({ prodAgentId: 'stand', machines: { exec, canUse: async () => true } })
    expect(await call('prod_disk')).toMatchObject({
      isError: true, json: { error: 'prod_disk_measurement_failed', exitCode: 127, hint: expect.stringContaining('prod-ops.sh') }
    })
    expect(exec).toHaveBeenCalledTimes(2)
  })

  it('reports an unconfigured production agent', async () => {
    await makeApp({ machines: { exec: vi.fn(), canUse: async () => true } })
    expect((await call('prod_disk')).json).toMatchObject({ error: 'prod_agent_unconfigured' })
    expect((await call('prod_containers')).json).toMatchObject({ error: 'prod_agent_unconfigured' })
  })

  it('requires repository checks in the stand working copy containing the changes', () => {
    expect(OPERATOR_INSTRUCTIONS).toContain('в рабочей копии стенда с правками')
    expect(OPERATOR_INSTRUCTIONS).toContain('npm run typecheck')
    expect(OPERATOR_INSTRUCTIONS).toContain('перечисли клоны этого репозитория')
    expect(OPERATOR_INSTRUCTIONS).toContain('возьми свободное место прода из release_preflight')
    expect(OPERATOR_INSTRUCTIONS).toContain('#/web-reader/<id чата>')
    expect(OPERATOR_INSTRUCTIONS).toContain('называй числа и идентификаторы')
    expect(OPERATOR_INSTRUCTIONS).toContain('не меньше N')
    // Laboratory runs showed extra start-of-session calls on every question and no guidance about machines.
    expect(OPERATOR_INSTRUCTIONS).toContain('Вызывай только те инструменты, которые нужны')
    expect(OPERATOR_INSTRUCTIONS).toContain('operator_machine_exec с agentId')
    expect(OPERATOR_INSTRUCTIONS).toContain('prod_db_select')
    expect(OPERATOR_INSTRUCTIONS).not.toContain('В начале работы прочитай operator_notes')
    expect(OPERATOR_INSTRUCTIONS).toContain('по часовому поясу владельца')
    expect(OPERATOR_INSTRUCTIONS).toContain('npm run test:files --')
  })

  it('hides credentials and sends operator instructions only in operator mode', () => {
    expect(redact({ value: 'token ghp_' + 'x'.repeat(30) })).toEqual({ value: 'token <hidden>' })
    const operator = instructionsForMakeTesting([], { assistantMode: 'operator', assistantKind: null, disabledContext: [] })
    expect(operator).toEqual([expect.objectContaining({ id: 'operator-mode', text: OPERATOR_INSTRUCTIONS })])
    expect(instructionsForMakeTesting([], { assistantMode: 'workspace', assistantKind: null, disabledContext: [] })).toEqual([])
  })
  it('tells the model that operator tools are missing instead of sending the operator instruction', async () => {
    const db = {
      settings: { getSharedMode: async () => null },
      users: { getUser: async () => ({ role: 'admin', blocked: false }) },
      projects: { listMemberProjectIds: async () => [], isProjectOwner: async () => false, isProjectMember: async () => false }
    } as never
    expect(await operatorUnavailableReason(db, 'user', { assistantMode: 'workspace', sharedModeId: null, projectId: null })).toBeNull()
    const reason = await operatorUnavailableReason(db, 'user', { assistantMode: 'operator', sharedModeId: null, projectId: null })
    expect(reason).toBe('беседа не привязана к проекту')
    const [item] = instructionsForMakeTesting([], { assistantMode: 'operator', assistantKind: null, disabledContext: [] }, null, reason)
    expect(item.text).toContain('инструменты оператора в этой беседе недоступны: беседа не привязана к проекту')
    expect(item.text).not.toContain('prod_status')
  })
})
