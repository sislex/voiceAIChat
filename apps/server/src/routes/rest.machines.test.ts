// Машины: хранилище, журнал команд, доступ участников, политика, токены, метрики, утилиты.
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { VoiceChatDb, hashAgentToken } from '../db/database.js'
import { signToken } from "@sislexa/identity/server/users/accounts"
import type { FastifyInstance } from 'fastify'
import { AgentRegistry } from '../agents/registry.js'
import { setupRestHarness, type InjOpts } from './restHarness.js'
import * as bundle from '../agents/agentScript.js'
import { servedAgent } from '../agents/agentScript.js'
import * as dbSeed from '../test/seed.js'

// Обвязка одна на все rest.*.test.ts — см. restHarness.ts.
// Хук harness зарегистрирован первым, поэтому к моменту этого beforeEach
// поля уже пересозданы под текущий тест.
const harness = setupRestHarness()
const { inj, SECRET, U } = harness
let app: FastifyInstance
let db: VoiceChatDb
let agentRegistry: AgentRegistry
beforeEach(() => { ({ app, db, agentRegistry } = harness) })


describe('REST: machine rename', () => {
  it('persists a trimmed name and updates the live registry without disconnecting', async () => {
    const machine = await db.machines.createAgent(U, 'Before')
    const record = (await db.machines.listAgents(U)).find(a => a.id === machine.id)!
    const socket = { close: vi.fn(), send: vi.fn() }
    agentRegistry.register(machine.id, record.name, socket, record.policy, '0.11.0')
    const response = await inj({ method: 'PATCH', url: `/api/agents/${machine.id}`, payload: { name: '  After  ' } })
    expect(response.statusCode).toBe(200)
    expect(response.json()).toEqual({ id: machine.id, name: 'After' })
    expect((await db.machines.listAgents(U)).find(a => a.id === machine.id)?.name).toBe('After')
    expect(agentRegistry.nameOf(machine.id)).toBe('After')
    expect(agentRegistry.isOnline(machine.id)).toBe(true)
    expect(socket.close).not.toHaveBeenCalled()
  })

  it('rejects invalid names and prevents renaming another owner’s machine', async () => {
    const machine = await db.machines.createAgent(U, 'Original')
    for (const name of ['', '   ', 'x'.repeat(121), 42, null]) {
      expect((await inj({ method: 'PATCH', url: `/api/agents/${machine.id}`, payload: { name } })).statusCode).toBe(400)
    }
    expect((await db.machines.listAgents(U)).find(a => a.id === machine.id)?.name).toBe('Original')
    await db.identity.createUser('rename-other', '', 'developer')
    const other = await db.machines.createAgent('rename-other', 'Private')
    for (const id of [other.id, 'missing-machine']) {
      expect((await inj({ method: 'PATCH', url: `/api/agents/${id}`, payload: { name: 'Changed' } })).statusCode).toBe(404)
    }
    expect((await db.machines.listAgents('rename-other'))[0].name).toBe('Private')
  })
})

describe('REST: agent removal from the machine', () => {
  const connect = async (name: string, version: string, answer?: (message: { t: string; requestId: string }, id: string) => void) => {
    const machine = await db.machines.createAgent(U, name)
    const record = (await db.machines.listAgents(U)).find(a => a.id === machine.id)!
    const socket = { close: vi.fn(), send: vi.fn((raw: string) => {
      const message = JSON.parse(raw)
      if (message.t === 'agent.uninstall') answer?.(message, machine.id)
    }) }
    agentRegistry.register(machine.id, record.name, socket, record.policy, version)
    return { id: machine.id, socket }
  }
  const remove = (id: string) => inj({ method: 'POST', url: `/api/agents/${id}/uninstall` })
  const known = async (id: string) => (await db.machines.listAgents(U)).some(a => a.id === id)
  const reply = (report: object) => (message: { requestId: string }, id: string) =>
    void agentRegistry.handleMessage(id, { t: 'agent.uninstallResult', requestId: message.requestId, kept: [], adminRequired: [], deferred: [], ...report } as never)

  it('deletes the record after the agent reports the removal and passes on what was kept', async () => {
    const { id, socket } = await connect('Remove', '0.35.0', reply({ ok: true, kept: ['/home/me/.sislexa/agent/notes.txt'] }))
    const response = await remove(id)
    expect(response.statusCode).toBe(200)
    expect(response.json()).toEqual({ ok: true, kept: ['/home/me/.sislexa/agent/notes.txt'], adminRequired: [] })
    expect(await known(id)).toBe(false)
    expect(socket.close).toHaveBeenCalled()
  })

  it('keeps the machine when the agent refuses, is too old or is offline', async () => {
    const busy = await connect('Busy', '0.35.0', reply({ ok: false, code: 'busy', message: 'Заняты терминалы (1).' }))
    const refused = await remove(busy.id)
    expect(refused.statusCode).toBe(409)
    expect(refused.json()).toEqual({ error: 'Заняты терминалы (1).', code: 'busy' })
    expect(busy.socket.close).not.toHaveBeenCalled()
    const old = await connect('Old', '0.34.3')
    expect((await remove(old.id)).statusCode).toBe(409)
    expect(old.socket.send).not.toHaveBeenCalledWith(expect.stringContaining('agent.uninstall'))
    const offline = await db.machines.createAgent(U, 'Offline')
    expect((await remove(offline.id)).statusCode).toBe(409)
    for (const id of [busy.id, old.id, offline.id]) expect(await known(id)).toBe(true)
  })

  it('does not reach another owner’s machine and ignores a result from another agent', async () => {
    await db.identity.createUser('uninstall-other', '', 'developer')
    const other = await db.machines.createAgent('uninstall-other', 'Private')
    const uninstall = vi.spyOn(agentRegistry, 'uninstallAgent')
    expect((await remove(other.id)).statusCode).toBe(404)
    expect(uninstall).not.toHaveBeenCalled()
    const own = await connect('Own', '0.35.0', message => reply({ ok: true })(message, other.id))
    await expect(agentRegistry.uninstallAgent(own.id, 20)).rejects.toThrow('uninstall_timeout')
  })
})

describe('REST: хранилище машины', () => {
  it('returns null for an owned chat without storage and keeps other chats private', async () => {
    const own = await db.chat.createConversation(U, 'No storage')
    const response = await inj({ method: 'GET', url: `/api/conversations/${own.id}/storage` })
    expect(response.statusCode).toBe(200)
    expect(response.json()).toBeNull()
    expect(await db.machines.getChatStorageBinding(U, own.id)).toBeNull()

    await db.identity.createUser('storage-other', '', 'developer')
    const other = await db.chat.createConversation('storage-other', 'Private')
    for (const id of [other.id, 'missing-conversation']) {
      const denied = await inj({ method: 'GET', url: `/api/conversations/${id}/storage` })
      expect(denied.statusCode).toBe(404)
      expect(denied.json()).toEqual({ error: 'not found' })
    }
  })

  // @testCase T5
  // @testCase T6
  it('authorizes and forwards preview without a full read, and validates the path', async () => {
    const machine = await db.machines.createAgent(U, 'Preview')
    const read = vi.spyOn(agentRegistry, 'fsRead').mockResolvedValue({ root: '/', cwd: '/', dataBase64: 'YQ==', bytesRead: 1, fileSize: 40000000, truncated: true })
    const response = await inj({ method: 'GET', url: `/api/agents/${machine.id}/fs/preview?path=/large.txt` })
    expect(response.statusCode).toBe(200)
    expect(response.json()).toMatchObject({ bytesRead: 1, fileSize: 40000000, truncated: true })
    expect(read).toHaveBeenCalledWith(machine.id, '/large.txt', 'prefix')
    expect(read).toHaveBeenCalledTimes(1)
    expect((await inj({ method: 'GET', url: `/api/agents/${machine.id}/fs/preview` })).statusCode).toBe(400)
    await db.identity.createUser('preview-other', '', 'developer')
    const other = await db.machines.createAgent('preview-other', 'Other')
    expect((await inj({ method: 'GET', url: `/api/agents/${other.id}/fs/preview?path=/large.txt` })).statusCode).toBe(404)
    expect(read).toHaveBeenCalledTimes(1)
  })

  async function connectFs(machineId: string, failMkdir = false, failWrite = false, busyMkdirs = 0) {
    const directories = new Set<string>()
    let busyLeft = busyMkdirs
    let writeBlocked = failWrite
    const files = new Map<string, string>()
    const socket = {
      close: vi.fn(),
      send(data: string) {
        const message = JSON.parse(data) as { t: string; opId?: string; path?: string; dataBase64?: string }
        if (!message.opId || !message.path) return
        if (message.t === 'fs.mkdir') {
          if (failMkdir) return agentRegistry.handleMessage(machineId, { t: 'fs.error', opId: message.opId, message: 'EACCES permission denied' })
          if (busyLeft > 0 && message.path.includes('/chats/')) { busyLeft--; return agentRegistry.handleMessage(machineId, { t: 'fs.error', opId: message.opId, message: 'cleanup_or_consumer_busy\nholder=cleanup execId=x heldMs=10' }) }
          directories.add(message.path)
          return agentRegistry.handleMessage(machineId, { t: 'fs.result', opId: message.opId, result: { root: '/', cwd: message.path } })
        }
        if (message.t === 'fs.write') {
          if (writeBlocked) return agentRegistry.handleMessage(machineId, { t: 'fs.error', opId: message.opId, message: 'EROFS read-only file system' })
          files.set(message.path, message.dataBase64 ?? '')
          return agentRegistry.handleMessage(machineId, { t: 'fs.result', opId: message.opId, result: { root: '/', cwd: message.path } })
        }
        if (message.t === 'fs.delete') {
          files.delete(message.path)
          return agentRegistry.handleMessage(machineId, { t: 'fs.result', opId: message.opId, result: { root: '/', cwd: message.path } })
        }
        if (message.t === 'fs.read') {
          const dataBase64 = files.get(message.path)
          return dataBase64 === undefined
            ? agentRegistry.handleMessage(machineId, { t: 'fs.error', opId: message.opId, message: 'ENOENT not found' })
            : agentRegistry.handleMessage(machineId, { t: 'fs.result', opId: message.opId, result: { root: '/', cwd: message.path, dataBase64 } })
        }
        if (message.t === 'fs.list') {
          return directories.has(message.path)
            ? agentRegistry.handleMessage(machineId, { t: 'fs.result', opId: message.opId, result: { root: '/', cwd: message.path, entries: [] } })
            : agentRegistry.handleMessage(machineId, { t: 'fs.error', opId: message.opId, message: 'ENOENT missing disk' })
        }
      }
    }
    agentRegistry.register(machineId, 'Мак', socket, (await db.machines.listAgents(U)).find((item) => item.id === machineId)!.policy, '0.11.0')
    return { directories, files, setFailWrite: (value: boolean) => { writeBlocked = value } }
  }

  it('готовит marker до записи в БД, сохраняет id и проверяет фактический status', async () => {
    const machine = await db.machines.createAgent(U, 'Мак')
    const fs = await connectFs(machine.id)
    const first = await inj({ method: 'POST', url: `/api/agents/${machine.id}/storages`, payload: { rootPath: '/Users/me/ChatAI' } })
    expect(first.statusCode).toBe(200)
    expect(await db.machines.listMachineStorages(U, machine.id)).toHaveLength(1)
    expect(fs.directories).toContain('/Users/me/ChatAI/.voicechat/temporary')
    const second = await inj({ method: 'POST', url: `/api/agents/${machine.id}/storages`, payload: { rootPath: '/Users/me/ChatAI/' } })
    expect(second.json().id).toBe(first.json().id)
    const listed = await inj({ method: 'GET', url: `/api/agents/${machine.id}/storages` })
    expect(listed.json()[0]).toMatchObject({ id: first.json().id, status: 'ready', primary: true })
  })

  it('показывает зарегистрированное хранилище только для чтения', async () => {
    const machine = await db.machines.createAgent(U, 'Read only')
    const fs = await connectFs(machine.id)
    const created = await inj({ method: 'POST', url: `/api/agents/${machine.id}/storages`, payload: { rootPath: '/Volumes/ReadOnly/ChatAI' } })
    expect(created.statusCode).toBe(200)
    fs.setFailWrite(true)
    const listed = await inj({ method: 'GET', url: `/api/agents/${machine.id}/storages` })
    expect(listed.json()[0]).toMatchObject({ status: 'read-only', error: expect.stringContaining('только для чтения') })
    expect(fs.files.size).toBeGreaterThan(0)
  })

  it('не оставляет ready-запись при ошибке прав', async () => {
    const machine = await db.machines.createAgent(U, 'Закрытый диск')
    await connectFs(machine.id, true)
    const response = await inj({ method: 'POST', url: `/api/agents/${machine.id}/storages`, payload: { rootPath: '/Volumes/Locked/ChatAI' } })
    expect(response.statusCode).toBe(400)
    expect(response.json().error).toMatch(/Нет прав/)
    expect(await db.machines.listMachineStorages(U, machine.id)).toEqual([])
  })

  it('bootstrap проектного чата создаёт каталоги окружений, но не пишет environment.json (иначе poisoned manifest → деплой 400)', async () => {
    const machine = await db.machines.createAgent(U, 'Мак')
    const fs = await connectFs(machine.id)
    const storage = (await inj({ method: 'POST', url: `/api/agents/${machine.id}/storages`, payload: { rootPath: '/Users/me/ChatAI' } })).json()
    const project = await db.projects.createProject(U, { name: 'ChatAI', gitUrl: 'https://example.com/repo.git' })
    const conv = await db.chat.createConversation(U, 'C')
    await db.chat.setConversationProject(U, conv.id, project.id)
    const res = await inj({ method: 'PUT', url: `/api/conversations/${conv.id}/storage`, payload: { machineId: machine.id, storageId: storage.id } })
    expect(res.statusCode).toBe(200)
    const written = [...fs.files.keys()]
    // Каталоги managed-окружений создаются, а манифест — нет (его пишут релиз/preview-менеджеры).
    expect([...fs.directories].some((d) => d.includes('/environments/production/'))).toBe(true)
    expect(written.some((p) => p.endsWith('/environment.json'))).toBe(false)
    // Обычные маркеры хранилища при этом на месте.
    expect(written.some((p) => p.endsWith('/project.json'))).toBe(true)
  })

  it('retries chat storage bootstrap while an agent cleanup scan holds the machine', async () => {
    const machine = await db.machines.createAgent(U, 'Мак')
    await connectFs(machine.id, false, false, 2)
    const storage = (await inj({ method: 'POST', url: `/api/agents/${machine.id}/storages`, payload: { rootPath: '/Users/me/ChatAI' } }))
    expect(storage.statusCode).toBe(200)
    const conv = await db.chat.createConversation(U, 'C')
    const res = await inj({ method: 'PUT', url: `/api/conversations/${conv.id}/storage`, payload: { machineId: machine.id, storageId: storage.json().id } })
    expect(res.statusCode).toBe(200)
  })

  it('deletes only an unused storage record and reports what still uses one', async () => {
    const machine = await db.machines.createAgent(U, 'Мак')
    await connectFs(machine.id)
    const stale = (await inj({ method: 'POST', url: `/api/agents/${machine.id}/storages`, payload: { rootPath: '/Users/old/ChatAI' } })).json()
    const used = (await inj({ method: 'POST', url: `/api/agents/${machine.id}/storages`, payload: { rootPath: '/Users/me/ChatAI' } })).json()
    const project = await db.projects.createProject(U, { name: 'ChatAI', gitUrl: 'https://example.com/repo.git' })
    const conv = await db.chat.createConversation(U, 'C')
    await db.chat.setConversationProject(U, conv.id, project.id)
    expect((await inj({ method: 'PUT', url: `/api/conversations/${conv.id}/storage`, payload: { machineId: machine.id, storageId: used.id } })).statusCode).toBe(200)
    const refused = await inj({ method: 'DELETE', url: `/api/agents/${machine.id}/storages/${used.id}` })
    expect(refused.statusCode).toBe(409)
    expect(refused.json().usedBy).toContain('chats')
    expect((await inj({ method: 'DELETE', url: `/api/agents/${machine.id}/storages/${stale.id}` })).statusCode).toBe(200)
    expect((await db.machines.listMachineStorages(U, machine.id)).map((s) => s.id)).toEqual([used.id])
    expect((await inj({ method: 'DELETE', url: `/api/agents/${machine.id}/storages/${stale.id}` })).statusCode).toBe(404)
  })

  it('moves every user of a stale storage to another storage and deletes it', async () => {
    const machine = await db.machines.createAgent(U, 'Мак')
    await connectFs(machine.id)
    const stale = (await inj({ method: 'POST', url: `/api/agents/${machine.id}/storages`, payload: { rootPath: '/Users/old/ChatAI' } })).json()
    const target = (await inj({ method: 'POST', url: `/api/agents/${machine.id}/storages`, payload: { rootPath: '/Users/me/ChatAI' } })).json()
    const project = await db.projects.createProject(U, { name: 'ChatAI', gitUrl: 'https://example.com/repo.git' })
    await db.machines.linkMachine(U, project.id, machine.id, stale.id)
    const conv = await db.chat.createConversation(U, 'C')
    await db.chat.setConversationProject(U, conv.id, project.id)
    expect((await inj({ method: 'PUT', url: `/api/conversations/${conv.id}/storage`, payload: { machineId: machine.id, storageId: stale.id } })).statusCode).toBe(200)
    const other = await db.chat.createConversation(U, 'W')
    await db.chat.setConversationProject(U, other.id, project.id)
    await db.chat.saveConversationWorkspace({ conversationId: other.id, projectId: project.id, machineId: machine.id, storageId: stale.id,
      mode: 'chat_workspace', baseSha: 'a'.repeat(40), branch: 'make/w', repositoryPath: '/Users/old/ChatAI/projects/p/w', state: 'ready' })
    expect((await inj({ method: 'DELETE', url: `/api/agents/${machine.id}/storages/${stale.id}?moveTo=missing` })).statusCode).toBe(404)
    const moved = await inj({ method: 'DELETE', url: `/api/agents/${machine.id}/storages/${stale.id}?moveTo=${target.id}` })
    expect(moved.statusCode).toBe(200)
    expect((await db.machines.listMachineStorages(U, machine.id)).map((s) => s.id)).toEqual([target.id])
    const link = await db.machines.getProjectMachine(project.id, machine.id)
    expect(link?.storageId).toBe(target.id)
    expect(link?.path.startsWith('/Users/me/ChatAI/')).toBe(true)
    expect(JSON.stringify(link?.directories)).not.toContain('/Users/old/ChatAI')
    expect((await db.chat.getConversationWorkspace(other.id))?.path).toBe('/Users/me/ChatAI/projects/p/w')
  })

  it('copy-to копирует файл на другую машину: в указанный каталог или в ChatAI/incoming цели', async () => {
    const source = await db.machines.createAgent(U, 'Мак')
    const target = await db.machines.createAgent(U, 'Прод')
    const sourceFs = await connectFs(source.id)
    const targetFs = await connectFs(target.id)
    sourceFs.files.set('/Users/me/report.txt', Buffer.from('hello').toString('base64'))
    const explicit = await inj({ method: 'POST', url: `/api/agents/${source.id}/fs/copy-to`, payload: { path: '/Users/me/report.txt', targetAgentId: target.id, targetDir: '/srv/inbox/' } })
    expect(explicit.statusCode).toBe(200)
    expect(explicit.json()).toEqual({ path: '/srv/inbox/report.txt', targetAgentId: target.id, size: 5 })
    expect(targetFs.files.get('/srv/inbox/report.txt')).toBe(Buffer.from('hello').toString('base64'))
    expect(targetFs.directories.has('/srv/inbox/')).toBe(true)
    // без targetDir — в incoming хранилища цели
    const storage = (await inj({ method: 'POST', url: `/api/agents/${target.id}/storages`, payload: { rootPath: '/root/ChatAI' } })).json()
    expect(storage.rootPath).toBe('/root/ChatAI')
    const auto = await inj({ method: 'POST', url: `/api/agents/${source.id}/fs/copy-to`, payload: { path: '/Users/me/report.txt', targetAgentId: target.id } })
    expect(auto.statusCode).toBe(200)
    expect(auto.json().path).toBe('/root/ChatAI/incoming/report.txt')
    // та же машина и офлайн-цель отклоняются
    expect((await inj({ method: 'POST', url: `/api/agents/${source.id}/fs/copy-to`, payload: { path: '/Users/me/report.txt', targetAgentId: source.id } })).statusCode).toBe(400)
    const offline = await db.machines.createAgent(U, 'Спит')
    expect((await inj({ method: 'POST', url: `/api/agents/${source.id}/fs/copy-to`, payload: { path: '/Users/me/report.txt', targetAgentId: offline.id } })).statusCode).toBe(409)
  })

  it('GET storage отдаёт карточке чата абсолютные каталоги и статус хранилища', async () => {
    const machine = await db.machines.createAgent(U, 'Мак')
    await connectFs(machine.id)
    const storage = (await inj({ method: 'POST', url: `/api/agents/${machine.id}/storages`, payload: { rootPath: '/Users/me/ChatAI' } })).json()
    const conv = await db.chat.createConversation(U, 'C')
    const unbound = await inj({ method: 'GET', url: `/api/conversations/${conv.id}/storage` })
    expect(unbound.statusCode).toBe(200)
    expect(unbound.json()).toBeNull()
    await inj({ method: 'PUT', url: `/api/conversations/${conv.id}/storage`, payload: { machineId: machine.id, storageId: storage.id } })
    const view = (await inj({ method: 'GET', url: `/api/conversations/${conv.id}/storage` })).json()
    expect(view).toMatchObject({ machineId: machine.id, storageId: storage.id, rootPath: '/Users/me/ChatAI', status: 'ready' })
    expect(view.directories).toEqual({
      chatRoot: `/Users/me/ChatAI/chats/${conv.id}`,
      attachments: `/Users/me/ChatAI/chats/${conv.id}/attachments`,
      artifacts: `/Users/me/ChatAI/chats/${conv.id}/artifacts`,
      generated: `/Users/me/ChatAI/chats/${conv.id}/.generated`
    })
  })
})

describe('REST: журнал команд машины', () => {
  it('exec через REST попадает в журнал; фильтр по подстроке и CSV-экспорт', async () => {
    const created = (await inj({ method: 'POST', url: '/api/agents', payload: { name: 'M' } })).json()
    const socket = {
      close: vi.fn(),
      async send(data: string) {
        const message = JSON.parse(data) as { t: string; execId?: string; command?: string }
        if (message.t === 'exec.start') {
          await agentRegistry.handleMessage(created.id, { t: 'exec.chunk', execId: message.execId!, stream: 'stdout', data: `ran ${message.command}` })
          await agentRegistry.handleMessage(created.id, { t: 'exec.done', execId: message.execId!, exitCode: message.command === 'false' ? 1 : 0 })
        }
      }
    }
    agentRegistry.register(created.id, 'M', socket, (await db.machines.listAgents(U)).find((a) => a.id === created.id)!.policy, '0.15.0')
    expect((await inj({ method: 'POST', url: `/api/agents/${created.id}/exec`, payload: { command: 'uptime' } })).statusCode).toBe(200)
    expect((await inj({ method: 'POST', url: `/api/agents/${created.id}/exec`, payload: { command: 'false' } })).statusCode).toBe(200)
    const all = (await inj({ method: 'GET', url: `/api/agents/${created.id}/commands` })).json()
    expect(all.map((r: { command: string }) => r.command)).toEqual(['false', 'uptime'])
    expect(all[1]).toMatchObject({ source: 'console', userId: U, exitCode: 0, outputExcerpt: 'ran uptime', conversationId: null })
    expect(all[0].exitCode).toBe(1)
    const filtered = (await inj({ method: 'GET', url: `/api/agents/${created.id}/commands?q=upt&source=console` })).json()
    expect(filtered).toHaveLength(1)
    const csv = await inj({ method: 'GET', url: `/api/agents/${created.id}/commands?format=csv` })
    expect(csv.headers['content-type']).toContain('text/csv')
    expect(csv.body.split('\n')[0]).toBe('startedAt,user,source,command,exitCode,timedOut,durationMs,conversationId,error')
    expect(csv.body).toContain('"uptime","0"')
    // чужая машина — 404
    await db.identity.createUser('user2', '', 'developer')
    const other = await db.machines.createAgent('user2', 'X')
    expect((await inj({ method: 'GET', url: `/api/agents/${other.id}/commands` })).statusCode).toBe(404)
  })
})

describe('REST: доступ участников к машине проекта (п.18)', () => {
  it('доступ «только чтение»: fs-чтение работает, запись/команды/группа — 403; полный доступ возвращает права', async () => {
    const machine = (await inj({ method: 'POST', url: '/api/agents', payload: { name: 'Общая' } })).json()
    const socket = { close: vi.fn(), async send(data: string) {
      const m = JSON.parse(data) as { t: string; opId?: string; execId?: string; path?: string }
      if (m.t === 'exec.start') await agentRegistry.handleMessage(machine.id, { t: 'exec.done', execId: m.execId!, exitCode: 0 })
      else if (m.opId) await agentRegistry.handleMessage(machine.id, { t: 'fs.result', opId: m.opId, result: { root: '/', cwd: m.path ?? '/', entries: [] } })
    } }
    agentRegistry.register(machine.id, 'Общая', socket, (await db.machines.listAgents(U)).find((a) => a.id === machine.id)!.policy, '0.15.0')
    const project = await db.projects.createProject(U, { name: 'Shared' })
    await db.identity.createUser('dev2', '', 'developer')
    await dbSeed.addMember(db, U, project.id, 'dev2')
    const devToken = signToken({ name: 'dev2', role: 'developer' }, SECRET)
    const asDev = (opts: InjOpts) => app.inject({ ...opts, headers: { authorization: `Bearer ${devToken}`, ...(opts.headers ?? {}) } })

    // владелец делится машиной в режиме «только чтение» (маршрут шаринга — у канбана, здесь пишем в базу)
    await db.machines.setMachineSharedWithProject(U, project.id, machine.id, true, 'read')

    const q = `?projectId=${project.id}`
    expect((await asDev({ method: 'GET', url: `/api/agents/${machine.id}/fs${q}&path=/srv` })).statusCode).toBe(200)
    const write = await asDev({ method: 'POST', url: `/api/agents/${machine.id}/fs/file${q}`, payload: { path: '/srv/x', dataBase64: '' } })
    expect(write.statusCode).toBe(403)
    expect(write.json().error).toContain('только для чтения')
    expect((await asDev({ method: 'POST', url: `/api/agents/${machine.id}/fs/mkdir${q}`, payload: { path: '/srv/y' } })).statusCode).toBe(403)
    expect((await asDev({ method: 'POST', url: `/api/agents/${machine.id}/exec${q}`, payload: { command: 'ls' } })).statusCode).toBe(403)
    const batch = await asDev({ method: 'POST', url: `/api/agents/exec-batch${q}`, payload: { machineIds: [machine.id], command: 'ls' } })
    expect(batch.json().totals).toMatchObject({ ok: 0, skipped: 1 })
    expect(batch.json().items[0].error).toContain('Только чтение')
    // машины в контексте чата помечены ownership/access
    const conv = await db.chat.createConversation('dev2', 'C')
    await db.chat.setConversationProject('dev2', conv.id, project.id)
    const listed = (await asDev({ method: 'GET', url: `/api/conversations/${conv.id}/machines${q}` })).json()
    expect(listed.find((m: { id: string }) => m.id === machine.id)).toMatchObject({ ownership: 'project', access: 'read' })

    // владелец поднимает доступ до полного — команды снова разрешены
    await db.machines.setMachineSharedWithProject(U, project.id, machine.id, true, 'full')
    expect((await asDev({ method: 'POST', url: `/api/agents/${machine.id}/exec${q}`, payload: { command: 'ls' } })).statusCode).toBe(200)
    // владельцу его собственная машина всегда доступна полностью
    expect((await inj({ method: 'GET', url: '/api/agents' })).json().find((m: { id: string }) => m.id === machine.id)).toMatchObject({ ownership: 'personal', access: 'owner' })
  })
})

describe('REST: групповая команда (п.15)', () => {
  it('выполняет команду на нескольких машинах, сводка различает ok/failed/skipped; политика отклоняет весь запуск', async () => {
    const one = (await inj({ method: 'POST', url: '/api/agents', payload: { name: 'M1' } })).json()
    const two = (await inj({ method: 'POST', url: '/api/agents', payload: { name: 'M2' } })).json()
    const offline = (await inj({ method: 'POST', url: '/api/agents', payload: { name: 'Спит' } })).json()
    const connect = async (id: string, exitCode: number) => {
      const socket = { close: vi.fn(), async send(data: string) { const m = JSON.parse(data) as { t: string; execId?: string }; if (m.t === 'exec.start') { await agentRegistry.handleMessage(id, { t: 'exec.chunk', execId: m.execId!, stream: 'stdout', data: `из ${id}` }); await agentRegistry.handleMessage(id, { t: 'exec.done', execId: m.execId!, exitCode }) } } }
      agentRegistry.register(id, 'M', socket, (await db.machines.listAgents(U)).find((a) => a.id === id)!.policy, '0.15.0')
    }
    await connect(one.id, 0)
    await connect(two.id, 3)
    await db.identity.createUser('user4', '', 'developer')
    const foreign = await db.machines.createAgent('user4', 'Чужая')
    const res = await inj({ method: 'POST', url: '/api/agents/exec-batch', payload: { machineIds: [one.id, two.id, offline.id, foreign.id, one.id], command: 'uptime' } })
    expect(res.statusCode).toBe(200)
    const body = res.json()
    expect(body.totals).toEqual({ requested: 4, ok: 1, failed: 1, skipped: 2 })
    const byId = Object.fromEntries(body.items.map((i: { machineId: string }) => [i.machineId, i]))
    expect(byId[one.id]).toMatchObject({ ran: true, exitCode: 0, output: `из ${one.id}` })
    expect(byId[two.id]).toMatchObject({ ran: true, exitCode: 3 })
    expect(byId[offline.id]).toMatchObject({ ran: false })
    expect(byId[offline.id].error).toContain('не в сети')
    expect(byId[foreign.id]).toMatchObject({ ran: false, error: 'Машина недоступна' })
    // журнал команд получил обе выполненные команды
    expect((await db.machines.listMachineCommands(one.id)).map((r) => r.command)).toEqual(['uptime'])
    // пустое тело и политика
    expect((await inj({ method: 'POST', url: '/api/agents/exec-batch', payload: { machineIds: [], command: 'ls' } })).statusCode).toBe(400)
    const project = await db.projects.createProject(U, { name: 'PB' })
    await dbSeed.updateProject(db, U, project.id, { commandPolicy: { denyPatterns: ['uptime'], allowPatterns: [], confirmDangerous: true } })
    const denied = await inj({ method: 'POST', url: `/api/agents/exec-batch?projectId=${project.id}`, payload: { machineIds: [one.id], command: 'uptime' } })
    expect(denied.statusCode).toBe(403)
  })
})

describe('REST: политика команд проекта и роли (п.10)', () => {
  it('deny проекта отклоняет команду консоли с 403 до exec; PUT ролей сохраняет правила', async () => {
    const created = (await inj({ method: 'POST', url: '/api/agents', payload: { name: 'M' } })).json()
    const socket = { close: vi.fn(), async send(data: string) { const m = JSON.parse(data) as { t: string; execId?: string }; if (m.t === 'exec.start') await agentRegistry.handleMessage(created.id, { t: 'exec.done', execId: m.execId!, exitCode: 0 }) } }
    agentRegistry.register(created.id, 'M', socket, (await db.machines.listAgents(U)).find((a) => a.id === created.id)!.policy, '0.15.0')
    const project = await db.projects.createProject(U, { name: 'P' })
    // Политику проекта сохраняет канбан (PATCH проекта); ядро применяет её к консоли.
    expect((await dbSeed.updateProject(db, U, project.id, { commandPolicy: { denyPatterns: ['docker'], allowPatterns: [], confirmDangerous: true } }))?.commandPolicy).toEqual({ denyPatterns: ['docker'], allowPatterns: [], confirmDangerous: true })
    const denied = await inj({ method: 'POST', url: `/api/agents/${created.id}/exec?projectId=${project.id}`, payload: { command: 'docker ps' } })
    expect(denied.statusCode).toBe(403)
    expect(denied.json().error).toContain('политикой проекта')
    expect((await inj({ method: 'POST', url: `/api/agents/${created.id}/exec?projectId=${project.id}`, payload: { command: 'ls' } })).statusCode).toBe(200)
    const put = await inj({ method: 'PUT', url: '/api/admin/command-policy', payload: { roles: { tester: { denyPatterns: ['git push'], allowPatterns: [] }, junk: { denyPatterns: ['x'] } } } })
    expect(put.json()).toEqual({ roles: { tester: { denyPatterns: ['git push'], allowPatterns: [] } } })
    expect((await inj({ method: 'GET', url: '/api/admin/command-policy' })).json().roles.tester.denyPatterns).toEqual(['git push'])
  })
})

describe('REST: токены агентов (срок, отзыв, привязка к IP)', () => {
  it('перевыпуск с ttlDays задаёт срок, отзыв закрывает вход, события попадают в журнал безопасности', async () => {
    const created = (await inj({ method: 'POST', url: '/api/agents', payload: { name: 'M' } })).json()
    const rotated = (await inj({ method: 'POST', url: `/api/agents/${created.id}/token`, payload: { ttlDays: 30 } })).json()
    expect(rotated.expiresAt).toBeGreaterThan(Date.now() + 29 * 24 * 60 * 60_000)
    const listed = (await inj({ method: 'GET', url: '/api/agents' })).json()
    expect(listed[0].tokenExpiresAt).toBe(rotated.expiresAt)
    expect((await db.machines.findAgentByTokenHash(hashAgentToken(rotated.token)))?.id).toBe(created.id)
    expect((await inj({ method: 'DELETE', url: `/api/agents/${created.id}/token` })).json()).toEqual({ ok: true })
    expect(await db.machines.findAgentByTokenHash(hashAgentToken(rotated.token))).toBeNull()
    expect((await inj({ method: 'POST', url: `/api/agents/${created.id}/pin-ip`, payload: { pin: true } })).statusCode).toBe(200)
    expect((await inj({ method: 'GET', url: '/api/agents' })).json()[0].pinIp).toBe(true)
    const events = (await inj({ method: 'GET', url: '/api/admin/security' })).json().events.map((e: { type: string }) => e.type)
    expect(events).toEqual(expect.arrayContaining(['agent_token_rotated', 'agent_token_revoked']))
    await db.identity.createUser('user3', '', 'developer')
    const other = await db.machines.createAgent('user3', 'X')
    expect((await inj({ method: 'DELETE', url: `/api/agents/${other.id}/token` })).statusCode).toBe(404)
    expect((await inj({ method: 'POST', url: `/api/admin/machines/${other.id}/token/revoke` })).json()).toEqual({ ok: true })
  })
})

describe('REST: метрики машин для админки', () => {
  it('stats и Prometheus-метрики агрегируют журнал команд и статус реестра', async () => {
    const created = (await inj({ method: 'POST', url: '/api/agents', payload: { name: 'M' } })).json()
    const socket = { close: vi.fn(), async send(data: string) { const m = JSON.parse(data) as { t: string; execId?: string }; if (m.t === 'exec.start') await agentRegistry.handleMessage(created.id, { t: 'exec.done', execId: m.execId!, exitCode: 1 }) } }
    agentRegistry.register(created.id, 'M', socket, (await db.machines.listAgents(U)).find((a) => a.id === created.id)!.policy, '0.15.0')
    await inj({ method: 'POST', url: `/api/agents/${created.id}/exec`, payload: { command: 'false' } })
    const stats = (await inj({ method: 'GET', url: '/api/admin/machines/stats' })).json()
    expect(stats.totals).toEqual({ machines: 1, online: 1, commands24h: 1, errors24h: 1 })
    expect(stats.machines[0]).toMatchObject({ id: created.id, owner: U, online: true, version: '0.15.0', commandsTotal: 1, errors24h: 1 })
    const metrics = await inj({ method: 'GET', url: '/api/admin/machines/metrics' })
    expect(metrics.headers['content-type']).toContain('text/plain')
    expect(metrics.body).toContain(`voicechat_machine_command_errors_24h{machine="M",machine_id="${created.id}",owner="${U}"} 1`)
  })
})

describe('REST: утилиты машины (exec/fs)', () => {
  it('exec: 404 на чужую машину; 400 на офлайн-машину владельца', async () => {
    // Своя офлайн-машина: exec → 400 (не в сети).
    const created = (await inj({ method: 'POST', url: '/api/agents', payload: { name: 'M' } })).json()
    const own = await inj({
      method: 'POST',
      url: `/api/agents/${created.id}/exec`,
      payload: { command: 'ls' }
    })
    expect(own.statusCode).toBe(400)
    expect(own.json().error).toContain('не в сети')

    // Чужая машина (создана под user) → 404 для admin.
    await db.identity.createUser('user', '', 'developer')
    const other = await db.machines.createAgent('user', 'UserBox')
    const foreign = await inj({
      method: 'POST',
      url: `/api/agents/${other.id}/exec`,
      payload: { command: 'ls' }
    })
    expect(foreign.statusCode).toBe(404)
  })

  it('fs.list: 400 на офлайн-машину владельца', async () => {
    const created = (await inj({ method: 'POST', url: '/api/agents', payload: { name: 'M' } })).json()
    const res = await inj({ method: 'GET', url: `/api/agents/${created.id}/fs?path=` })
    expect(res.statusCode).toBe(400)
  })

  it('GET /api/agents/version публичен и отдаёт версию', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/agents/version' }) // без токена
    expect(res.statusCode).toBe(200)
    expect(res.headers['cache-control']).toBe('no-store')
    expect(res.json()).toEqual({ version: servedAgent().version })
    expect(servedAgent().sha256).toMatch(/^[0-9a-f]{64}$/)
  })

  it('never reinstalls the served version or downgrades a newer agent', async () => {
    const { id } = await db.machines.createAgent(U, 'Current')
    const send = vi.fn()
    for (const version of [servedAgent().version, '999.0.0']) {
      agentRegistry.register(id, 'Current', { send, close: vi.fn() }, undefined, version)
      const res = await inj({ method: 'POST', url: `/api/agents/${id}/update` })
      expect(res.json()).toMatchObject({ ok: true, alreadyCurrent: true })
      expect(send).not.toHaveBeenCalled()
    }
  })

  it('starts one handoff, retains observed phases across replacement and exposes rollback reasons', async () => {
    const { id } = await db.machines.createAgent(U, 'Windows')
    const send = vi.fn()
    const url = `/api/agents/${id}/update`
    const poll = async () => (await inj({ method: 'GET', url })).json().updateStatus
    expect((await inj({ method: 'GET', url: '/api/agents/unknown/update' })).statusCode).toBe(404)
    expect(await poll()).toBeNull()
    const target = { version: '0.31.0', sha256: 'a'.repeat(64) }
    const spy = vi.spyOn(bundle, 'servedAgent').mockReturnValue(target)
    try {
      agentRegistry.register(id, 'Windows', { send, close: vi.fn() }, undefined, '0.30.0')
      for (let i = 0; i < 2; i++) {
        const res = await inj({ method: 'POST', url })
        expect(res.json().updateStatus).toMatchObject({ status: 'updating', phases: [], targetVersion: target.version })
      }
      expect(send).toHaveBeenCalledTimes(1)
      expect(JSON.parse(send.mock.calls[0][0])).toEqual({ t: 'agent.update', ...target })
      await agentRegistry.handleMessage(id, { t: 'agent.updateProgress', phase: 'download' })
      await agentRegistry.handleMessage(id, { t: 'agent.updateResult', status: 'rolled_back', message: 'handoff_timeout' })
      expect(await poll()).toMatchObject({ status: 'rolled_back', message: 'handoff_timeout', phases: ['download', 'rolled_back'] })
      await inj({ method: 'POST', url })
      for (const phase of ['download', 'verified', 'verified'] as const) {
        await agentRegistry.handleMessage(id, { t: 'agent.updateProgress', phase })
      }
      agentRegistry.register(id, 'Windows', { send, close: vi.fn() }, undefined, target.version)
      for (const phase of ['new_started', 'new_online'] as const) {
        await agentRegistry.handleMessage(id, { t: 'agent.updateProgress', phase })
      }
      await agentRegistry.handleMessage(id, { t: 'agent.updateResult', status: 'applied', message: 'registered' })
      expect((await poll()).phases).not.toContain('old_stopped')
      await agentRegistry.handleMessage(id, { t: 'agent.updateProgress', phase: 'old_stopped' })
      expect(await poll()).toMatchObject({ status: 'applied', phases: ['download', 'verified', 'new_started', 'new_online', 'old_stopped'] })
    } finally { spy.mockRestore() }
  })

  it('keeps the failure reason and phase history when rollback follows an error', async () => {
    const { id } = await db.machines.createAgent(U, 'Rollback')
    agentRegistry.register(id, 'Rollback', { send: vi.fn(), close: vi.fn() }, undefined, '0.30.0')
    const url = `/api/agents/${id}/update`
    const poll = async () => (await inj({ method: 'GET', url })).json().updateStatus
    await agentRegistry.handleMessage(id, { t: 'agent.updateProgress', phase: 'download' })
    await agentRegistry.handleMessage(id, { t: 'agent.updateProgress', phase: 'error', message: 'candidate_exited' })
    expect(await poll()).toMatchObject({ status: 'failed', message: 'candidate_exited', phases: ['download', 'error'] })
    await agentRegistry.handleMessage(id, { t: 'agent.updateProgress', phase: 'rolled_back' })
    await agentRegistry.handleMessage(id, { t: 'agent.updateResult', status: 'rolled_back', message: '' })
    expect(await poll()).toMatchObject({
      status: 'rolled_back', message: 'candidate_exited', phases: ['download', 'error', 'rolled_back']
    })
  })

  it('GET /api/agents lists the last agent self-update result', async () => {
    const machine = await db.machines.createAgent(U, 'Updated')
    agentRegistry.register(machine.id, 'Updated', { send: vi.fn(), close: vi.fn() }, undefined, '0.24.0')
    const listed = async () => ((await inj({ method: 'GET', url: '/api/agents' })).json() as Array<{ id: string; updateStatus?: unknown }>).find((a) => a.id === machine.id)
    expect((await listed())?.updateStatus).toBeUndefined()
    await agentRegistry.handleMessage(machine.id, { t: 'agent.updateResult', status: 'rolled_back', message: 'health check failed' })
    expect((await listed())?.updateStatus).toEqual({ status: 'rolled_back', message: 'health check failed', at: expect.any(Number) })
  })
})
