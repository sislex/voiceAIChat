import { registerAndroidAppRoutes } from './androidApp.js'
import { vpnMachineView } from '../machines/vpn/telemetry.js'
// REST для машин-агентов: список (с онлайн-статусом), создание (одноразовый
// токен), удаление (отзыв токена + разрыв соединения).

import { randomUUID } from 'node:crypto'
import { registerVpnRoutes } from '../machines/vpn/routes.js'
import { VpnService } from '../machines/vpn/service.js'
import { createReadStream, existsSync } from 'node:fs'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { REST, MACHINE_STORAGE_FORMAT_VERSION, chatStorageDirectories, type ChatStorageView, recommendedChatStoragePath, managedChatAttachmentsPath, managedChatArtifactsPath, managedChatTemporaryPath, MANAGED_ENVIRONMENT_DIRECTORIES, validateStorageRelativePath, isMachineStoragePathAllowed, normalizeMachineStoragePath, agentOsFromPlatform, installCommand, installScriptUrl, windowsInstallCommand } from '@voicechat/shared'
import { compareVersions, AGENT_VERSION, type FsCopyResult, BATCH_MAX_MACHINES, BATCH_OUTPUT_LIMIT, type BatchExecItem, type BatchExecResult, LOGIN_ENROLLMENT_TTL_MS, loginEnrollmentDeepLink } from '@sislexa/agent-contracts'
import { MediaFailure } from '../agents/mediaError.js'
import { executeMedia, mediaInputs } from '../agents/remoteMedia.js'
import { AGENT_UNINSTALL_MIN_VERSION, type AgentUninstallReport, type AgentUninstallResponse, isMediaPolicy, isMediaErrorCode, MEDIA_BODY_LIMIT, type RemoteMediaMethod, REMOTE_SCREEN_MODES, type AgentPolicy, type RemoteScreenMethod } from '@voicechat/shared'
import { auditMachineAction, executeScreen, screenInputs } from '../agents/remoteScreen.js'
import type { VoiceChatDb } from '../db/database.js'
import { uid } from "@sislexa/identity/server/users/auth"
import type { AgentRegistry } from '../agents/registry.js'
import type { MachinesService } from '../machines/service.js'
import { ensureDefaultStorage } from '../agents/defaultStorage.js'
import { migrateMachineStorage } from '../agents/storageMigration.js'
import type { CommandGate } from '../agents/commandGate.js'
import { buildAgentScript, servedAgent } from '../agents/agentScript.js'
import { updatesItself } from '../agents/updatesItself.js'
import { checkAgentInstallation } from '../agents/checkAgentInstallation.js'

/** Кавычим строку для одинарных кавычек bash. */
function shellQuote(s: string): string {
  return `'${s.replace(/'/g, `'"'"'`)}'`
}

/** Запуск обновления отвязан от exec'а, поэтому ждать долго не нужно. */
const UPDATE_EXEC_TIMEOUT_MS = 30_000

/** Пути к собранным .dmg (undefined — не собрано). */
export interface AppArtifacts {
  agentApp?: string
  desktopApp?: string
  loginApplication?: string
  androidManifest?: string
  githubToken?: string
}

/** Отдаёт .dmg на скачивание или 404 с подсказкой, как собрать. */
function sendDmg(
  reply: FastifyReply,
  path: string | undefined,
  filename: string,
  buildHint: string
): FastifyReply {
  if (!path || !existsSync(path)) {
    return reply.code(404).send({ error: `Приложение не собрано. Соберите: ${buildHint}` })
  }
  return reply
    .header('content-type', 'application/x-apple-diskimage')
    .header('content-disposition', `attachment; filename="${filename}"`)
    .send(createReadStream(path))
}

/** Внешний адрес сервера, каким его видит машина (учитывает x-forwarded-*). */
function externalBase(req: FastifyRequest): string {
  const fwdProto = String(req.headers['x-forwarded-proto'] ?? '').split(',')[0].trim()
  const fwdHost = String(req.headers['x-forwarded-host'] ?? '').split(',')[0].trim()
  const proto = fwdProto || req.protocol
  const host = fwdHost || req.headers.host || ''
  return `${proto}://${host}`
}

/** Локальные адреса машине недостижимы — тогда нужен VC_PUBLIC_URL. */
function reachableFromMachine(base: string): boolean {
  try {
    const host = new URL(base).hostname.replace(/^\[|\]$/g, '')
    return !(host === 'localhost' || host === '127.0.0.1' || host === '::1' || host.endsWith('.localhost'))
  } catch {
    return false
  }
}

/**
 * The installer must outlive the agent that starts it (the agent's service manager kills its
 * process group). `setsid` is absent on macOS, where perl's POSIX::setsid starts the new session.
 */
export function detachedUnixUpdate(command: string): string {
  const run = `nohup bash -lc ${shellQuote(command)}`
  return `(if command -v setsid >/dev/null 2>&1; then setsid ${run}; else perl -MPOSIX -e 'POSIX::setsid(); exec @ARGV' ${run}; fi` +
    ` > "$HOME/voicechat-update.log" 2>&1 < /dev/null &) ; echo update-started`
}

type UpdateMachine = Pick<MachinesService, 'isOnline' | 'telemetryOf' | 'versionOf' | 'policyOf' | 'requestUpdate' | 'exec'>

type UpdateResult =
  | (import('@voicechat/shared').AgentUpdateResponse & { previousVersion: string | null; newVersion: string })
  | { status: number; error: string; code?: string }

export async function updateOwnedAgent(
  db: VoiceChatDb, registry: UpdateMachine, userId: string, id: string,
  source: { request: FastifyRequest } | { operatorPublicUrl: string }
): Promise<UpdateResult> {
  if (await db.machines.agentOwnerId(id) !== userId) return { status: 404, error: 'not found', code: 'machine_not_available' }
  if ('operatorPublicUrl' in source && await db.machines.hasActiveRuns(id)) {
    return { status: 409, error: 'Машина занята — дождитесь завершения активных ранов', code: 'machine_busy' }
  }
  return updateAgentOnMachine(registry, id, 'request' in source ? source.request : source.operatorPublicUrl)
}

export { updatesItself }

/**
 * Обновление агента на машине: тот же установщик, что при первой установке, запущенный detached,
 * чтобы пережить смерть старого агента. Общий для владельца (`/api/agents/:id/update`) и админки
 * (`/api/admin/machines/:id/update`). Ошибки возвращаются как {status, error} — роут решает, как ответить.
 */
export async function updateAgentOnMachine(registry: UpdateMachine, id: string, req: FastifyRequest | string): Promise<UpdateResult> {
  if (!registry.isOnline(id)) {
    return { status: 409, code: 'machine_offline', error: 'Машина не в сети — обновить можно только запущенного агента' }
  }
  const telemetry = registry.telemetryOf(id)
  const os = telemetry ? agentOsFromPlatform(telemetry.os.platform, telemetry.os.isAndroid) : null
  const current = registry.versionOf(id)
  let served: ReturnType<typeof servedAgent>
  try { served = servedAgent() } catch {
    return { status: 503, error: 'Сборка агента недоступна' }
  }
  if (current && compareVersions(current, served.version) >= 0) {
    return { ok: true, previousVersion: current, newVersion: current, os: os ?? 'unknown', alreadyCurrent: true, output: 'Версия актуальна' }
  }
  if (current && updatesItself(os, current) && registry.requestUpdate) {
    const policy = registry.policyOf(id)
    if (!policy?.allowNetwork || !policy.allowWrite) {
      return { status: 502, error: 'Обновление запрещено политикой. Разрешите машине сеть и запись файлов.' }
    }
    try {
      const updateStatus = registry.requestUpdate(id, served.version, served.sha256)
      return { ok: true, previousVersion: current, newVersion: updateStatus.targetVersion ?? served.version, os: os ?? 'unknown', output: 'update-started', updateStatus }
    } catch {
      return { status: 502, error: 'Не удалось отправить запрос обновления агенту' }
    }
  }
  if (!os) {
    return { status: 409, error: 'Не удалось определить ОС машины (нужна телеметрия агента 0.4+). Обновите вручную командой из настроек.'
    }
  }
  // Адрес, по которому машина достанет установщик. Берём тот, по которому пришёл
  // запрос; если он локальный (dev, проброс порта) — нужен явный VC_PUBLIC_URL,
  // иначе команда уйдёт в саму машину и обновление тихо не случится.
  const requestBase = typeof req === 'string' ? req : externalBase(req)
  const base = reachableFromMachine(requestBase)
    ? requestBase
    : (process.env.VC_PUBLIC_URL ?? '').replace(/\/+$/, '')
  if (!base) {
    return { status: 409, error: `Сервер видит себя как ${requestBase || 'локальный сервер'} — с машины такой адрес недостижим. ` +
        'Задайте VC_PUBLIC_URL или скопируйте команду обновления и запустите её на машине.'
    }
  }
  // The installer must outlive the agent that started it: on unix setsid+nohup,
  // on Windows the cmd installer's own `--detach` (`start /min`).
  const detached =
    os === 'windows'
      ? windowsDetachedUpdate(installScriptUrl(os, base), telemetry?.os)
      : detachedUnixUpdate(installCommand(os, base))
  try {
    const res = await registry.exec(id, detached, UPDATE_EXEC_TIMEOUT_MS)
    if (res.timedOut || res.exitCode !== 0) {
      return { status: 502, error: res.timedOut ? 'Истекло время запуска обновления' : 'Не удалось запустить установщик агента' }
    }
    return { ok: true, previousVersion: current ?? null, newVersion: served.version, os, output: res.output.slice(0, 2000) }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    // Гейт политики проверяется и на сервере, и на агенте: обновление качает
    // скрипт и пишет файлы, поэтому машине с запретом сети/записи оно не пройдёт.
    const hint = msg.includes('политикой')
      ? ' Разрешите машине сеть и запись файлов (или обновите вручную командой из списка машин).'
      : ''
    return { status: 502, error: msg + hint }
  }
}

/**
 * Windows self-update command for the shell the agent executes commands in.
 * Git Bash (agent 0.27+ reports `os.shell`): cmd.exe with MSYS argument conversion
 * off, otherwise `/d` and `/c` become drive paths. Degraded agents run cmd.exe
 * directly. Older agents without shell telemetry keep the PowerShell path, which
 * now downloads the same cmd installer through the ps1 compatibility wrapper.
 */
export function windowsDetachedUpdate(
  cmdInstallerUrl: string,
  os?: { shell?: string; shellDegraded?: boolean }
): string {
  if (os?.shell) {
    const command = windowsInstallCommand(cmdInstallerUrl, '', '--detach')
    return os.shellDegraded ? command : `MSYS2_ARG_CONV_EXCL='*' ${command}`
  }
  const ps1 = cmdInstallerUrl.replace(/install-windows\.cmd$/, 'install-windows.ps1')
  return (
    `powershell -NoProfile -ExecutionPolicy Bypass -Command "$p = Join-Path $env:TEMP 'vc-agent-install.ps1'; ` +
    `curl.exe -fsSLk ${ps1} -o $p; ` +
    `Start-Process -WindowStyle Hidden powershell -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-File',$p -RedirectStandardOutput \"$env:USERPROFILE\\voicechat-update.log\" -RedirectStandardError \"$env:USERPROFILE\\voicechat-update.err.log\""`
  )
}

/** Machines list row: the public `AgentInfo` plus Core's last agent self-update outcome. */
export type AgentListItem = import('@voicechat/shared').AgentWithUpdate

/** Shared policy API. Operator calls never use the administrator override. */
export async function applyAgentPolicy(db: VoiceChatDb, registry: Pick<MachinesService, 'updatePolicy'>,
  userId: string, id: string, policy: Partial<AgentPolicy>, admin = false) {
  const owner = await db.machines.agentOwnerId(id)
  if (!owner || (owner !== userId && (!admin || Object.keys(policy).some(k => k !== 'remoteScreen' && k !== 'remoteMedia')))) {
    return 404
  }
  const started = Date.now()
  const saved = await db.machines.setAgentPolicy(owner, id, policy)
  if (!saved) return 409
  registry.updatePolicy(id, saved)
  if (policy.remoteMedia !== undefined) {
    const enabled = Object.entries(policy.remoteMedia).filter(([, on]) => on).map(([key]) => key)
    await auditMachineAction(db, { userId, admin }, id, 'remoteMedia.' + (enabled.join('+') || 'off'), started, null)
  }
  if (policy.remoteScreen !== undefined) {
    await auditMachineAction(db, { userId, admin }, id, 'remoteScreen.' + policy.remoteScreen, started, null)
  }
  return 200
}

export async function registerAgentRoutes(
  app: FastifyInstance,
  db: VoiceChatDb,
  registry: AgentRegistry,
  artifacts: AppArtifacts = {},
  commandGate?: CommandGate
): Promise<void> {
  app.post<{ Params: { id: string } }>('/api/agents/:id/storage/migrate', async (req, reply) => {
    const id = req.params.id
    const owner = await db.machines.agentOwnerId(id)
    if (!owner || (owner !== uid(req) && req.user?.role !== 'admin')) return reply.code(403).send({ error: 'Forbidden' })
    const status = await migrateMachineStorage(db, registry, id)
    return reply.code(status === 'offline' ? 202 : status === 'busy' || status === 'conflict' ? 409 : 200).send({ status })
  })

  app.post<{ Params: { projectId: string } }>('/api/agents/projects/:projectId/storage/migrate', async (req, reply) => {
    const { projectId } = req.params
    const admin = req.user?.role === 'admin'
    if (!admin && !await db.projects.isProjectOwner(uid(req), projectId)) return reply.code(403).send({ error: 'Forbidden' })
    const results = []
    for (const { agentId } of await db.machines.listProjectMachines(projectId)) {
      if (!admin && await db.machines.agentOwnerId(agentId) !== uid(req)) {
        results.push({ agentId, status: 'forbidden' })
        continue
      }
      try {
        results.push({ agentId, status: await migrateMachineStorage(db, registry, agentId) })
      } catch (error) {
        req.log.warn({ error, agentId }, 'Sislexa storage migration failed')
        results.push({ agentId, status: 'failed' })
      }
    }
    return { results }
  })

  app.post<{Params:{id:string};Body:{serverUrl?:string;token?:string;timeoutMs?:number}}>('/api/agents/:id/switch-operator',async(req,reply)=>{
    if(req.user?.role!=='admin' || !(await db.machines.listAgents(uid(req))).some(a=>a.id===req.params.id)) return reply.code(403).send({error:'Machine owner and administrator required'})
    const body=req.body ?? {}
    let url:URL
    try {url=new URL(body.serverUrl ?? '')}catch{return reply.code(400).send({error:'Invalid target URL'})}
    if(!['wss:','ws:'].includes(url.protocol) || url.username || url.password || url.search || url.hash ||
      typeof body.token!=='string' || !body.token || body.token.length>4096) return reply.code(400).send({error:'Invalid switch request'})
    const timeoutMs=body.timeoutMs ?? 30000
    if(!Number.isInteger(timeoutMs) || timeoutMs<1000 || timeoutMs>120000) return reply.code(400).send({error:'Invalid timeout'})
    const status=await registry.switchOperator(req.params.id,{serverUrl:url.href,token:body.token,timeoutMs})
    app.log.info({user:uid(req),agentId:req.params.id,status},'Operator switch')
    return {agentId:req.params.id,status}
  })
  registry.vpnService = new VpnService(db.machines, registry, () => process.env.VC_VPN_SECRET_KEY)
  registerVpnRoutes(app, registry.vpnService)
  const withLiveStatus = async (agents: Awaited<ReturnType<VoiceChatDb['machines']['listAgents']>>, userId?: string, projectId?: string | null): Promise<AgentListItem[]> => {
    const online = registry.onlineIds()
    return await Promise.all(agents.map(async (a) => ({
      ...a,
      // Личная машина или предоставленная проектом, и права на неё (п.18).
      ...(userId ? { ownership: (a.userId === userId ? 'personal' : 'project') as 'personal' | 'project', access: await db.machines.machineAccess(userId, a.id, projectId) ?? undefined } : {}),
      online: online.has(a.id),
      health: registry.healthOf(a.id),
      version: registry.versionOf(a.id),
      telemetry: registry.telemetryOf(a.id),
      vpn: vpnMachineView(registry.telemetryOf(a.id)),
      imageHost: registry.imageHostOf(a.id),
      // Last self-update outcome (stand-https-v1 C01); absent until a supervised agent reports one.
      updateStatus: registry.updateStatusOf(a.id)
    })))
  }

  app.get(REST.agents, async (req): Promise<AgentListItem[]> =>
    withLiveStatus(await db.machines.listAgents(uid(req)), uid(req))
  )

  const storagePath = (rootPath: string, platform: string, name: string): string => {
    const separator = platform === 'win32' ? '\\' : '/'
    return rootPath + separator + name.replace(/[\\/]/g, separator)
  }
  const markerAt = async (machineId: string, rootPath: string, platform: string): Promise<{ id: string; formatVersion: number } | null> => {
    try {
      const result = await registry.fsRead(machineId, storagePath(rootPath, platform, '.voicechat/storage.json'))
      const raw = Buffer.from(result.dataBase64 ?? '', 'base64').toString('utf8')
      const marker = JSON.parse(raw) as { id?: unknown; formatVersion?: unknown }
      if (typeof marker.id !== 'string' || !marker.id || !Number.isInteger(marker.formatVersion)) {
        throw new Error('Повреждён marker .voicechat/storage.json')
      }
      return { id: marker.id, formatVersion: marker.formatVersion as number }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (/ENOENT|not found|не найден/i.test(message)) return null
      if (/marker/.test(message)) throw error
      if (/JSON|Unexpected token|Unexpected end/i.test(message)) throw new Error('Повреждён marker .voicechat/storage.json')
      throw error
    }
  }
  const storageError = (error: unknown): string => {
    const message = error instanceof Error ? error.message : String(error)
    if (/EACCES|EPERM|permission|denied|доступ/i.test(message)) return 'Нет прав чтения или записи в выбранной директории'
    if (/ENOENT|ENODEV|ENXIO|not found|no such|не найден/i.test(message)) return 'Директория или диск недоступны'
    return message
  }

  const CHAT_STORAGE_BUSY_RETRIES = 6
  const CHAT_STORAGE_BUSY_DELAY_MS = Number(process.env.VC_CHAT_STORAGE_BUSY_DELAY_MS) || 250
  const ensureManagedChat = async (
    userId: string,
    machineId: string,
    storageId: string,
    relativePath: string,
    conversation: { id: string; projectId?: string | null; taskId?: string | null }
  ): Promise<void> => {
    const storage = (await db.machines.listMachineStorages(userId, machineId)).find((item) => item.id === storageId)
    if (!storage) throw new Error('Хранилище не найдено')
    if (!registry.isOnline(machineId)) throw new Error('Машина не в сети')
    const platform = registry.platformOf(machineId) ?? 'linux'
    const rel = validateStorageRelativePath(relativePath)
    const absolute = (path: string): string => storagePath(storage.rootPath, platform, path)
    const directories = new Set<string>([
      'global', 'chats', 'projects', rel,
      managedChatAttachmentsPath(rel), managedChatArtifactsPath(rel), managedChatTemporaryPath(rel)
    ])
    const environmentRoots: Array<{ path: string; kind: string }> = []
    if (conversation.projectId) {
      directories.add(`projects/${conversation.projectId}`)
      directories.add(`projects/${conversation.projectId}/shared`)
      directories.add(`projects/${conversation.projectId}/chats`)
      directories.add(`projects/${conversation.projectId}/tasks`)
      directories.add(`projects/${conversation.projectId}/environments/previews`)
      for (const kind of ['production', 'staging'] as const) {
        const path = `projects/${conversation.projectId}/environments/${kind}`
        environmentRoots.push({ path, kind })
        for (const directory of MANAGED_ENVIRONMENT_DIRECTORIES) directories.add(`${path}/${directory}`)
      }
    }
    if (conversation.projectId && conversation.taskId) {
      const taskRoot = `projects/${conversation.projectId}/tasks/${conversation.taskId}`
      for (const path of ['attachments', 'artifacts', 'chats', 'runs']) directories.add(`${taskRoot}/${path}`)
      const testPath = `${taskRoot}/environments/test`
      environmentRoots.push({ path: testPath, kind: 'test' })
      for (const directory of MANAGED_ENVIRONMENT_DIRECTORIES) directories.add(`${testPath}/${directory}`)
    }
    for (const directory of directories) await registry.fsMkdir(machineId, absolute(directory))
    const writeJsonIfMissing = async (path: string, value: unknown): Promise<void> => {
      const target = absolute(path)
      try {
        await registry.fsRead(machineId, target)
      } catch (error) {
        if (!/ENOENT|not found|no such|не найден/i.test(error instanceof Error ? error.message : String(error))) throw error
        await registry.fsWrite(machineId, target, Buffer.from(JSON.stringify(value, null, 2) + '\n').toString('base64'))
      }
    }
    const now = new Date().toISOString()
    await writeJsonIfMissing(`${rel}/chat.json`, { formatVersion: MACHINE_STORAGE_FORMAT_VERSION, conversationId: conversation.id, createdAt: now })
    if (conversation.projectId) await writeJsonIfMissing(`projects/${conversation.projectId}/project.json`, { formatVersion: MACHINE_STORAGE_FORMAT_VERSION, projectId: conversation.projectId, createdAt: now })
    if (conversation.projectId && conversation.taskId) await writeJsonIfMissing(`projects/${conversation.projectId}/tasks/${conversation.taskId}/task.json`, { formatVersion: MACHINE_STORAGE_FORMAT_VERSION, projectId: conversation.projectId, taskId: conversation.taskId, createdAt: now })
    // environment.json managed-окружений НЕ пишем здесь: его identity (machineId,
    // storageId, canonical createdAt) знают только релиз- и preview-менеджеры,
    // и они стамповывают манифест лениво. Заглушка bootstrap с другой формой
    // (без machineId/storageId, taskId:null, createdAt=now) «отравляла» каталог —
    // релиз-менеджер не перезаписывает существующий файл (if [ ! -e ]), и preflight
    // деплоя падал на сравнении манифеста (400). Каталоги окружений создаются выше.
  }

  app.get<{ Params: { id: string } }>('/api/agents/:id/storages', async (req, reply) => {
    const userId = uid(req)
    if (!(await db.machines.listAgents(userId)).some((agent) => agent.id === req.params.id)) return reply.code(404).send({ error: 'not found' })
    const storages = await db.machines.listMachineStorages(userId, req.params.id)
    if (!registry.isOnline(req.params.id)) return storages.map((storage, index) => ({ ...storage, primary: index === 0, status: 'offline' as const }))
    const platform = registry.platformOf(req.params.id) ?? 'linux'
    return Promise.all(storages.map(async (storage, index) => {
      try {
        await registry.fsList(storage.machineId, storage.rootPath)
        const marker = await markerAt(storage.machineId, storage.rootPath, platform)
        if (!marker || marker.id !== storage.id || marker.formatVersion !== storage.formatVersion) {
          return { ...storage, primary: index === 0, status: 'unavailable' as const, error: 'Marker хранилища отсутствует или конфликтует' }
        }
        const probe = storagePath(storage.rootPath, platform, `.voicechat/temporary/write-probe-${randomUUID()}`)
        try {
          await registry.fsWrite(storage.machineId, probe, Buffer.from('ok').toString('base64'))
          await registry.fsDelete(storage.machineId, probe)
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          if (/EACCES|EPERM|read.only|permission|denied|доступ/i.test(message)) return { ...storage, primary: index === 0, status: 'read-only' as const, error: 'Хранилище доступно только для чтения' }
          throw error
        }
        return { ...storage, primary: index === 0, status: 'ready' as const }
      } catch (error) {
        return { ...storage, primary: index === 0, status: 'unavailable' as const, error: storageError(error) }
      }
    }))
  })

  // `?moveTo=<storageId>` first re-points every user of the storage to another storage of the
  // same machine (paths under the old root are rebased), then deletes the record.
  app.delete<{ Params: { id: string; storageId: string }; Querystring: { moveTo?: string } }>('/api/agents/:id/storages/:storageId', async (req, reply) => {
    const moveTo = req.query.moveTo
    if (moveTo) {
      const moved = await db.machines.moveMachineStorageUsers(uid(req), req.params.id, req.params.storageId, moveTo)
      if (!moved) return reply.code(404).send({ error: 'not found' })
      await db.chat.moveWorkspacesStorage(req.params.storageId, moveTo, moved.fromRoot, moved.toRoot)
      await db.environments.moveStorage(req.params.storageId, moveTo, moved.fromRoot, moved.toRoot)
    }
    const otherUsers = [
      ...(await db.chat.countWorkspacesInStorage(req.params.storageId) ? ['workspaces'] : []),
      ...(await db.environments.countInStorage(req.params.storageId) ? ['environments'] : [])
    ]
    const result = await db.machines.deleteUnusedMachineStorage(uid(req), req.params.id, req.params.storageId, otherUsers)
    if (!result) return reply.code(404).send({ error: 'not found' })
    if (!result.deleted) return reply.code(409).send({ error: 'storage_in_use', usedBy: result.usedBy })
    return { ok: true }
  })

  app.post<{ Params: { id: string }; Body: { rootPath?: string } }>(
    '/api/agents/:id/storages',
    async (req, reply) => {
      const userId = uid(req)
      const machineId = req.params.id
      const agent = (await db.machines.listAgents(userId)).find((item) => item.id === machineId)
      if (!agent) return reply.code(404).send({ error: 'not found' })
      if (!registry.isOnline(machineId)) return reply.code(409).send({ error: 'Машина не в сети' })
      const platform = registry.platformOf(machineId) ?? 'linux'
      let rootPath: string
      try {
        rootPath = normalizeMachineStoragePath(req.body?.rootPath ?? '', platform)
      } catch (error) {
        return reply.code(400).send({ error: storageError(error) })
      }
      if (!isMachineStoragePathAllowed(rootPath, agent.policy.allowedDirs, platform)) {
        return reply.code(403).send({ error: 'Путь находится вне разрешённых директорий машины' })
      }
      const existing = await db.machines.listMachineStorages(userId)
      const registered = existing.find((storage) => storage.machineId === machineId && storage.rootPath === rootPath)
      const separator = platform === 'win32' ? '\\' : '/'
      const child = (name: string): string => rootPath + separator + name.replace(/[\\/]/g, separator)
      try {
        const foundMarker = await markerAt(machineId, rootPath, platform)
        if (foundMarker) {
          const owner = existing.find((storage) => storage.id === foundMarker.id)
          if (owner && (owner.machineId !== machineId || owner.rootPath !== rootPath)) {
            return reply.code(409).send({ error: 'Конфликт marker: storageId уже зарегистрирован для другого каталога' })
          }
          if (registered && foundMarker.id !== registered.id) {
            return reply.code(409).send({ error: 'Конфликт marker: каталог и запись сервера относятся к разным хранилищам' })
          }
          if (foundMarker.formatVersion !== MACHINE_STORAGE_FORMAT_VERSION) {
            return reply.code(409).send({ error: `Неподдерживаемая версия marker: ${foundMarker.formatVersion}` })
          }
        }
        const storageId = registered?.id ?? foundMarker?.id ?? randomUUID()
        for (const directory of [rootPath, child('.voicechat'), child('.voicechat/index'), child('.voicechat/locks'), child('.voicechat/migrations'), child('.voicechat/temporary')]) {
          await registry.fsMkdir(machineId, directory)
        }
        await registry.fsList(machineId, rootPath)
        if (!foundMarker) {
          const marker = JSON.stringify({ id: storageId, formatVersion: MACHINE_STORAGE_FORMAT_VERSION }, null, 2) + '\n'
          await registry.fsWrite(machineId, child('.voicechat/storage.json'), Buffer.from(marker).toString('base64'))
          const verified = await markerAt(machineId, rootPath, platform)
          if (!verified || verified.id !== storageId) throw new Error('Не удалось проверить записанный marker хранилища')
        }
        return await db.machines.saveMachineStorage(userId, machineId, rootPath, MACHINE_STORAGE_FORMAT_VERSION, storageId)
      } catch (error) {
        return reply.code(400).send({ error: storageError(error) })
      }
    }
  )

  app.get<{ Params: { id: string } }>('/api/conversations/:id/storage', async (req, reply) => {
    const userId = uid(req)
    const conversation = await db.chat.getConversation(userId, req.params.id)
    if (!conversation) return reply.code(404).send({ error: 'not found' })
    const binding = await db.machines.getChatStorageBinding(userId, req.params.id)
    if (!binding) return reply.send(null)
    // Карточке чата нужны абсолютные каталоги и состояние хранилища, а не только id.
    const storage = (await db.machines.listMachineStorages(userId, binding.machineId)).find((item) => item.id === binding.storageId)
    if (!storage) return binding satisfies ChatStorageView
    const status: ChatStorageView['status'] = registry.isOnline(binding.machineId) ? storage.status : 'offline'
    return { ...binding, rootPath: storage.rootPath, status, directories: chatStorageDirectories(storage.rootPath, binding.relativePath) } satisfies ChatStorageView
  })

  app.put<{ Params: { id: string }; Body: { machineId?: string; storageId?: string; relativePath?: string } }>(
    '/api/conversations/:id/storage',
    async (req, reply) => {
      const userId = uid(req)
      const conversation = await db.chat.getConversation(userId, req.params.id)
      if (!conversation) return reply.code(404).send({ error: 'not found' })
      const machineId = req.body?.machineId
      const storageId = req.body?.storageId
      let relativePath = req.body?.relativePath
      if (!machineId || !storageId) return reply.code(400).send({ error: 'machineId and storageId required' })
      if (!relativePath) {
        relativePath = conversation.taskId && conversation.projectId
          ? recommendedChatStoragePath({ kind: 'task', projectId: conversation.projectId, taskId: conversation.taskId, conversationId: conversation.id })
          : conversation.projectId
            ? recommendedChatStoragePath({ kind: 'project', projectId: conversation.projectId, conversationId: conversation.id })
            : recommendedChatStoragePath({ kind: 'chat', conversationId: conversation.id })
      }
      try {
        // Agent cleanup scans hold a short exclusive lock; bootstrap is idempotent, so retry briefly.
        for (let attempt = 0; ; attempt++) {
          try { await ensureManagedChat(userId, machineId, storageId, relativePath, conversation); break } catch (error) {
            const busy = error instanceof Error && error.message.split('\n')[0] === 'cleanup_or_consumer_busy'
            if (!busy || attempt >= CHAT_STORAGE_BUSY_RETRIES) throw error
            await new Promise((resolve) => setTimeout(resolve, CHAT_STORAGE_BUSY_DELAY_MS * (attempt + 1)))
          }
        }
        return await db.machines.saveChatStorageBinding(userId, {
          conversationId: conversation.id,
          machineId,
          storageId,
          relativePath
        })
      } catch (error) {
        return reply.code(400).send({ error: error instanceof Error ? error.message : String(error) })
      }
    }
  )

  app.get<{ Params: { id: string }; Querystring: { projectId?: string } }>(
    '/api/conversations/:id/machines',
    async (req, reply) => {
      const userId = uid(req)
      const conversation = await db.chat.getConversation(userId, req.params.id)
      if (!conversation) return reply.code(404).send({ error: 'not found' })
      const projectId = req.query.projectId ?? conversation.projectId
      const machines = await withLiveStatus(await db.machines.listUsableAgents(userId, projectId), userId, projectId)
      const personalDefault = projectId
        ? await db.machines.getUserProjectDefaultMachine(userId, projectId)
        : (await db.settings.getSettings(userId)).defaultAgentId
      // Каталог помечает effective именно для опции «наследовать»; явный
      // conversation.execTarget выбран самим <select> и не подменяет её подпись.
      const resolution = await db.chat.resolveConversationMachine(userId, conversation.id, {
        execTarget: null,
        projectId,
        isOnline: (agentId) => registry.isOnline(agentId)
      })
      return machines.map((machine) => ({
        ...machine,
        isDefault: machine.id === personalDefault,
        isEffective: machine.id === resolution?.agentId && resolution.error === null,
        ...(machine.id === resolution?.agentId && resolution.error === null && (resolution.source === 'personal_default' || resolution.source === 'fallback')
          ? { effectiveSource: resolution.source }
          : {})
      }))
    }
  )

  // Управление машиной — только владелец; использование может быть делегировано
  // проектом, но лишь при явном projectId в конкретной операции.
  const ownsAgent = async (userId: string, id: string): Promise<boolean> =>
    (await db.machines.listAgents(userId)).some((a) => a.id === id)
  const canUseAgent = async (userId: string, id: string, projectId?: string): Promise<boolean> =>
    await db.machines.canUseAgent(userId, id, projectId)

  // Последняя доступная версия агента (публично — трей проверяет обновления).
  // The served bundle version (falls back to the contracts constant when the bundle is unreadable).
  app.get(REST.agentLatestVersion, async (_req, reply) => {
    reply.header('Cache-Control', 'no-store')
    try { return { version: servedAgent().version } } catch { return { version: AGENT_VERSION } }
  })

  registerAndroidAppRoutes(app, { manifestPath: artifacts.androidManifest, githubToken: artifacts.githubToken })

  // Собранные .dmg. Собираются заранее (npm --prefix … run dist).
  app.get(REST.agentApp, async (_req, reply) =>
    sendDmg(reply, artifacts.agentApp, 'voicechat-agent.dmg', 'Publish the Agent installer from sislex/agent and configure VC_AGENT_APP')
  )
  app.get(REST.desktopApp, async (_req, reply) =>
    sendDmg(reply, artifacts.desktopApp, 'voicechat-desktop.dmg', 'Publish Desktop from sislex/desktop and configure VC_DESKTOP_APP')
  )

  // Реестр расширяем по platform/arch; на первом этапе доступна только macOS ARM64.
  app.get<{ Querystring: { platform?: string; arch?: string } }>(REST.loginApplicationArtifacts, async (req) => {
    const entries = [{
      platform: 'macos' as const,
      arch: 'arm64' as const,
      available: Boolean(artifacts.loginApplication && existsSync(artifacts.loginApplication)),
      downloadUrl: REST.loginApplicationDownload + '?platform=macos&arch=arm64',
      filename: 'voicechat-login-macos-arm64.dmg'
    }]
    if (!req.query.platform && !req.query.arch) return entries
    return entries.filter((item) =>
      (!req.query.platform || item.platform === req.query.platform) &&
      (!req.query.arch || item.arch === req.query.arch)
    )
  })
  app.get<{ Querystring: { platform?: string; arch?: string } }>(REST.loginApplicationDownload, async (req, reply) => {
    if (req.query.platform !== 'macos' || req.query.arch !== 'arm64') {
      return reply.code(404).send({ error: 'Сборка для этой платформы и архитектуры недоступна' })
    }
    return sendDmg(reply, artifacts.loginApplication, 'voicechat-login-macos-arm64.dmg', 'Publish the enrollment client from sislex/agent and configure VC_LOGIN_APPLICATION')
  })

  app.post(REST.loginEnrollmentIssue, async (req) => {
    const enrollment = await db.machines.createLoginEnrollment(uid(req), LOGIN_ENROLLMENT_TTL_MS)
    return {
      enrollmentToken: enrollment.token,
      statusId: enrollment.statusId,
      secret: enrollment.token,
      correlationId: enrollment.statusId,
      expiresAt: enrollment.expiresAt,
      deepLink: loginEnrollmentDeepLink(enrollment.token, enrollment.statusId, externalBase(req))
    }
  })
  app.get<{ Params: { id: string } }>('/api/login-application/enrollments/:id', async (req, reply) => {
    const status = await db.machines.getLoginEnrollmentStatus(uid(req), req.params.id)
    return status ?? reply.code(404).send({ error: 'not found' })
  })
  app.post<{ Body: { token?: string; name?: string } }>(REST.loginEnrollmentRedeem, async (req, reply) => {
    const token = req.body?.token?.trim() ?? ''
    const name = req.body?.name?.trim() ?? ''
    if (!token || !name) return reply.code(400).send({ error: 'token and name required' })
    const result = await db.machines.redeemLoginEnrollment(token, name)
    if (!result) return reply.code(409).send({ error: 'Enrollment недействителен, просрочен или уже использован' })
    return { agentId: result.id, name: result.name, machineToken: result.token, serverUrl: externalBase(req) }
  })

  // Бандл компаньон-агента (.cjs, без токена — настраивается строкой подключения).
  app.get(REST.agentScript, async (_req, reply) => {
    try {
      const script = await buildAgentScript()
      return reply
        .header('cache-control', 'no-store')
        .header('content-type', 'application/javascript; charset=utf-8')
        .header('content-disposition', 'attachment; filename="voicechat-agent.cjs"')
        .send(script)
    } catch (err) {
      return reply
        .code(500)
        .send({ error: `Не удалось собрать агента: ${err instanceof Error ? err.message : err}` })
    }
  })

  // Внешняя база сервера для установщиков: за прокси (Caddy) — из X-Forwarded-*.
  /**
   * Годится ли база для команды, которую выполнит ДРУГАЯ машина. `Host` запроса —
   * это адрес, по которому открыт браузер: на dev-машине это localhost, и такая
   * команда на телефоне ушла бы в него самого (реальный случай: curl молча не
   * находил сервер, обновление «проходило» без эффекта).
   */


  // The shared entry point re-exports every platform. Keep its failure local to downloads.
  type Installers = typeof import('@sislexa/agent/installers')
  function installer(
    contentType: string,
    build: (scripts: Installers, base: string) => string,
    noStore = false
  ) {
    return async (req: FastifyRequest, reply: FastifyReply) => {
      const base = externalBase(req)
      let script: string
      try {
        checkAgentInstallation()
        script = build(await import('@sislexa/agent/installers'), base)
      } catch (err) {
        console.error('[server] Agent installer unavailable', req.routeOptions.url, err)
        return reply.code(503).header('cache-control', 'no-store').send({ error: 'Agent installer unavailable' })
      }
      if (noStore) reply.header('cache-control', 'no-store')
      return reply.type(contentType).send(script)
    }
  }

  const shell = 'text/x-shellscript; charset=utf-8'
  app.get(REST.agentInstallAndroid, installer(shell, (scripts, base) => scripts.buildAndroidInstallScript(base)))
  app.get(REST.agentInstallWindows, installer('text/x-powershell; charset=utf-8',
    (scripts, base) => scripts.buildWindowsInstallScript(base)))
  // Identity owns the public path list. Serve the public CMD download before its preHandler guard.
  const sendWindowsCmdInstaller = installer('text/plain; charset=utf-8',
    (scripts, base) => scripts.buildWindowsCmdInstallScript(base), true)
  app.get(REST.agentInstallWindowsCmd, { onRequest: sendWindowsCmdInstaller }, sendWindowsCmdInstaller)
  app.get(REST.agentInstallLinux, installer(shell, (scripts, base) => scripts.buildUnixInstallScript(base, 'linux'), true))
  app.get(REST.agentInstallMacos, installer(shell, (scripts, base) => scripts.buildUnixInstallScript(base, 'macos'), true))

  app.post<{ Body: { name?: string } }>(REST.agents, async (req, reply) => {
    const name = req.body?.name?.trim()
    if (!name) return reply.code(400).send({ error: 'name required' })
    return await db.machines.createAgent(uid(req), name)
  })

  app.patch<{ Params: { id: string }; Body: { name?: unknown } }>('/api/agents/:id', async (req, reply) => {
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : ''
    if (!name || name.length > 120) return reply.code(400).send({ error: 'Название должно содержать от 1 до 120 символов' })
    if (!await db.machines.renameAgent(uid(req), req.params.id, name)) return reply.code(404).send({ error: 'not found' })
    registry.rename(req.params.id, name)
    return { id: req.params.id, name }
  })

  app.delete<{ Params: { id: string } }>('/api/agents/:id', async (req, reply) => {
    const u = uid(req)
    const id = req.params.id
    if (!await ownsAgent(u, id)) return reply.code(404).send({ error: 'not found' })
    // DB сначала: при rollback живое соединение должно остаться пригодным.
    if (!await db.machines.deleteAgent(u, id)) return reply.code(404).send({ error: 'not found' })
    registry.disconnect(id)
    return { ok: true }
  })

  // Removes the program from the machine first: a refusal or a lost connection keeps the record and the agent usable.
  app.post<{ Params: { id: string } }>('/api/agents/:id/uninstall', async (req, reply) => {
    const u = uid(req)
    const id = req.params.id
    if (!await ownsAgent(u, id)) return reply.code(404).send({ error: 'not found' })
    const version = registry.versionOf(id)
    if (!registry.isOnline(id) || !version) {
      return reply.code(409).send({ error: 'Машина не в сети — удалить агента с неё можно, только когда он подключён.' })
    }
    if (compareVersions(version, AGENT_UNINSTALL_MIN_VERSION) < 0) {
      return reply.code(409).send({ error: `Агент ${version} не умеет удалять себя. Сначала обновите его до ${AGENT_UNINSTALL_MIN_VERSION} или новее.` })
    }
    const name = registry.nameOf(id) ?? id
    let report: AgentUninstallReport
    try { report = await registry.uninstallAgent(id) } catch {
      return reply.code(504).send({ error: 'Машина не подтвердила удаление агента. Проверьте, в сети ли она, и повторите.' })
    }
    // With files_failed autostart is already gone and the agent exits, so the record would never come back online.
    if (!report.ok && report.code !== 'files_failed') {
      return reply.code(409).send({ error: report.message ?? 'Агент отказался удалять себя с машины.', code: report.code })
    }
    await db.machines.deleteAgent(u, id)
    registry.disconnect(id)
    await db.identity.logSecurityEvent({ user: u, type: 'agent_uninstalled', details: name })
    return { ok: true, kept: report.kept, adminRequired: report.adminRequired, ...(report.message ? { message: report.message } : {}) } satisfies AgentUninstallResponse
  })

  app.post<{ Params: { id: string }; Body: { policy: Partial<AgentPolicy> } }>(
    '/api/agents/:id/policy',
    async (req, reply) => {
      const userId = uid(req)
      const { id } = req.params
      const policy = req.body?.policy
      if (!policy || typeof policy !== 'object' || Array.isArray(policy) ||
        (policy.remoteMedia !== undefined && !isMediaPolicy(policy.remoteMedia)) ||
        (policy.remoteScreen !== undefined && !REMOTE_SCREEN_MODES.includes(policy.remoteScreen))) {
        return reply.code(400).send({ error: 'invalid policy' })
      }
      const status = await applyAgentPolicy(db, registry, userId, id, policy, req.user?.role === 'admin')
      if (status !== 200) return reply.code(status).send({ error: status === 404 ? 'not found' : 'policy changed' })
      return { ok: true }
    }
  )

  for (const [method, url] of [
    ['GET', '/api/agents/:id/media/devices'], ['POST', '/api/agents/:id/media/:action']
  ] as const) {
    app.route<{ Params: { id: string; action?: string } }>({
      method, url, bodyLimit: MEDIA_BODY_LIMIT,
      async handler(req, reply) {
        const action = 'media.' + (req.params.action ?? 'devices')
        if (!Object.hasOwn(mediaInputs, action) || (method === 'POST' && action === 'media.devices')) {
          return reply.code(404).send({ error: 'unknown action' })
        }
        reply.header('Cache-Control', 'no-store')
        try {
          const result = await executeMedia(db, registry, { userId: uid(req), admin: req.user?.role === 'admin' },
            req.params.id, action as RemoteMediaMethod, req.body === undefined ? {} : req.body)
          if ('warning' in result && result.warning) reply.header('X-Media-Warning', result.warning)
          if ('mimeType' in result) return reply.type(result.mimeType).send(Buffer.from(result.data, 'base64'))
          return result
        } catch (e) {
          const code = e instanceof Error ? e.message : ''
          const status = new Map([['media_forbidden', 403], ['video_unsupported', 409], ['invalid_command', 400], ['agent_offline', 503], ['media_timeout', 504]])
          const publicCode = status.has(code) || isMediaErrorCode(code) ? code : 'media_failed'
          return reply.code(status.get(code) ?? 502).send({
            error: publicCode, code: publicCode, ...(e instanceof MediaFailure ? e.diagnostics : {})
          })
        }
      }
    })
  }

  for (const [method, path, group] of [
    ['GET', '/api/agents/:id/screen/capabilities', 'screen'],
    ['POST', '/api/agents/:id/browser/:action', 'browser'],
    ['POST', '/api/agents/:id/screen/:action', 'screen']
  ] as const) {
    app.route<{ Params: { id: string; action?: string } }>({
      method, url: path,
      async handler(req, reply) {
        const action = group + '.' + (req.params.action ?? 'capabilities')
        if (!Object.hasOwn(screenInputs, action)) return reply.code(404).send({ error: 'unknown action' })
        reply.header('Cache-Control', 'no-store')
        try {
          const result = await executeScreen(db, registry, { userId: uid(req), admin: req.user?.role === 'admin' },
            req.params.id, action as RemoteScreenMethod, req.body === undefined ? {} : req.body)
          if ('mimeType' in result) return reply.type(result.mimeType).send(Buffer.from(result.data, 'base64'))
          return result
        } catch (e) {
          const code = e instanceof Error ? e.message : ''
          const status = new Map([['screen_forbidden', 403], ['invalid_command', 400], ['agent_offline', 503], ['screen_timeout', 504]])
          return reply.code(status.get(code) ?? 502).send({ error: status.has(code) ? code : 'screen_failed' })
        }
      }
    })
  }

  // The snapshot survives agent socket replacement and remains owner-only while offline.
  app.get<{ Params: { id: string } }>('/api/agents/:id/update', async (req, reply) => {
    if (!await ownsAgent(uid(req), req.params.id)) return reply.code(404).send({ error: 'not found' })
    reply.header('Cache-Control', 'no-store')
    return { updateStatus: registry.updateStatusOf(req.params.id) ?? null } satisfies import('@voicechat/shared').AgentUpdateSnapshot
  })

  app.post<{ Params: { id: string } }>('/api/agents/:id/update', async (req, reply) => {
    const result = await updateOwnedAgent(db, registry, uid(req), req.params.id, { request: req })
    if ('status' in result) return reply.code(result.status).send({ error: result.error })
    return result
  })

  // Перевыпуск токена: старый перестаёт работать, текущее соединение рвём.
  app.post<{ Params: { id: string }; Body: { ttlDays?: number } | undefined }>('/api/agents/:id/token', async (req, reply) => {
    const u = uid(req)
    if (!await ownsAgent(u, req.params.id)) return reply.code(404).send({ error: 'not found' })
    const ttlDays = typeof req.body?.ttlDays === 'number' && Number.isFinite(req.body.ttlDays) ? Math.max(0, Math.min(3650, req.body.ttlDays)) : undefined
    const { token, expiresAt } = await db.machines.regenerateAgentToken(u, req.params.id, ttlDays ? ttlDays * 24 * 60 * 60_000 : undefined)
    registry.disconnect(req.params.id)
    await db.identity.logSecurityEvent({ user: u, type: 'agent_token_rotated', details: `${registry.nameOf(req.params.id) ?? req.params.id}${expiresAt ? ` до ${new Date(expiresAt).toISOString()}` : ' (бессрочный)'}` })
    return { token, expiresAt }
  })

  // Отзыв токена (п.11): агент отключается и больше не подключится, пока токен не перевыпустят.
  app.delete<{ Params: { id: string } }>('/api/agents/:id/token', async (req, reply) => {
    const u = uid(req)
    if (!await ownsAgent(u, req.params.id)) return reply.code(404).send({ error: 'not found' })
    const name = (await db.machines.listAgents(u)).find((a) => a.id === req.params.id)?.name ?? req.params.id
    await db.machines.revokeAgentToken(req.params.id)
    registry.disconnect(req.params.id)
    await db.identity.logSecurityEvent({ user: u, type: 'agent_token_revoked', details: name })
    return { ok: true }
  })

  app.post<{ Params: { id: string }; Body: { pin?: boolean } | undefined }>(REST.agentPinIp(':id').replace('%3Aid', ':id'), async (req, reply) => {
    const u = uid(req)
    if (!await ownsAgent(u, req.params.id)) return reply.code(404).send({ error: 'not found' })
    await db.machines.setAgentPinIp(u, req.params.id, req.body?.pin === true)
    return { ok: true }
  })

  // --- Файловый проводник по машине (все под проверкой владения) ---
  /** Проверка владения + читаемый ответ на ошибки агента (офлайн/политика). */
  /** Только чтение (машина предоставлена проекту в режиме `read`) — мутации запрещены (п.18). */
  const READ_ONLY_ERROR = 'Машина предоставлена проекту только для чтения: команды, терминал и запись файлов запрещены'
  const withFs = async (
    req: { params: { id: string }; query?: { projectId?: string } },
    reply: FastifyReply,
    run: (id: string) => Promise<unknown>,
    mutates = false
  ): Promise<unknown> => {
    const u = uid(req as never)
    if (!await canUseAgent(u, req.params.id, req.query?.projectId)) return reply.code(404).send({ error: 'not found' })
    if (mutates && !await db.machines.canWriteAgent(u, req.params.id, req.query?.projectId)) return reply.code(403).send({ error: READ_ONLY_ERROR })
    try {
      return await run(req.params.id)
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) })
    }
  }

  app.get<{ Params: { id: string }; Querystring: { path?: string; projectId?: string } }>(
    '/api/agents/:id/fs',
    async (req, reply) => withFs(req, reply, (id) => registry.fsList(id, req.query.path ?? ''))
  )
  app.get<{ Params: { id: string }; Querystring: { path?: string; projectId?: string } }>(
    '/api/agents/:id/fs/file',
    async (req, reply) => withFs(req, reply, (id) => registry.fsRead(id, req.query.path ?? ''))
  )
  app.get<{ Params: { id: string }; Querystring: { path: string; projectId?: string } }>(
    '/api/agents/:id/fs/preview',
    { schema: { querystring: { type: 'object', required: ['path'], additionalProperties: false, properties: { path: { type: 'string', minLength: 1 }, projectId: { type: 'string' } } } } },
    async (req, reply) => withFs(req, reply, (id) => registry.fsRead(id, req.query.path, 'prefix'))
  )
  app.post<{ Params: { id: string }; Querystring: { projectId?: string }; Body: { path?: string; dataBase64?: string } }>(
    '/api/agents/:id/fs/file',
    { bodyLimit: 48 * 1024 * 1024 }, // ~32 МБ файла + запас base64
    async (req, reply) =>
      withFs(req, reply, (id) => registry.fsWrite(id, req.body?.path ?? '', req.body?.dataBase64 ?? ''), true)
  )
  app.delete<{ Params: { id: string }; Querystring: { path?: string; projectId?: string } }>(
    '/api/agents/:id/fs',
    async (req, reply) => withFs(req, reply, (id) => registry.fsDelete(id, req.query.path ?? ''), true)
  )
  app.post<{ Params: { id: string }; Querystring: { projectId?: string }; Body: { from?: string; to?: string } }>(
    '/api/agents/:id/fs/rename',
    async (req, reply) =>
      withFs(req, reply, (id) => registry.fsRename(id, req.body?.from ?? '', req.body?.to ?? ''), true)
  )
  app.post<{ Params: { id: string }; Querystring: { projectId?: string }; Body: { path?: string } }>(
    '/api/agents/:id/fs/trash',
    async (req, reply) => withFs(req, reply, (id) => registry.fsTrash(id, req.body?.path ?? ''), true)
  )
  // Копирование между машинами: сервер — посредник (fs.read на источнике → fs.mkdir/fs.write на цели),
  // прямого канала между агентами нет. Без targetDir файл ложится в `<Sislexa цели>/incoming`.
  app.post<{ Params: { id: string }; Querystring: { projectId?: string }; Body: { path?: string; targetAgentId?: string; targetDir?: string } }>(
    '/api/agents/:id/fs/copy-to',
    async (req, reply) => {
      const u = uid(req)
      const { path, targetAgentId, targetDir } = req.body ?? {}
      if (!path || !targetAgentId) return reply.code(400).send({ error: 'нужны path и targetAgentId' })
      if (!await canUseAgent(u, req.params.id, req.query?.projectId) || !await canUseAgent(u, targetAgentId, req.query?.projectId)) return reply.code(404).send({ error: 'not found' })
      if (!await db.machines.canWriteAgent(u, targetAgentId, req.query?.projectId)) return reply.code(403).send({ error: READ_ONLY_ERROR })
      if (targetAgentId === req.params.id) return reply.code(400).send({ error: 'Источник и цель — одна машина' })
      if (!registry.isOnline(targetAgentId)) return reply.code(409).send({ error: 'Целевая машина не в сети' })
      if (registry.policyOf(targetAgentId)?.allowWrite === false) return reply.code(403).send({ error: 'Запись на целевую машину запрещена политикой' })
      try {
        const source = await registry.fsRead(req.params.id, path)
        const name = source.name ?? path.split(/[\\/]/).pop() ?? 'file'
        let dir = targetDir?.trim() ?? ''
        if (!dir) {
          const storage = await ensureDefaultStorage({ db, registry }, u, targetAgentId)
          if (!storage) return reply.code(409).send({ error: 'На целевой машине нет хранилища Sislexa — укажите каталог' })
          dir = storagePath(storage.rootPath, registry.platformOf(targetAgentId) ?? 'linux', 'incoming')
        }
        await registry.fsMkdir(targetAgentId, dir)
        const separator = dir.includes('\\') && !dir.includes('/') ? '\\' : '/'
        const dest = `${dir.replace(/[\\/]+$/, '')}${separator}${name}`
        await registry.fsWrite(targetAgentId, dest, source.dataBase64 ?? '')
        const result: FsCopyResult = { path: dest, targetAgentId, size: Buffer.from(source.dataBase64 ?? '', 'base64').byteLength }
        return result
      } catch (err) {
        return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) })
      }
    }
  )
  app.post<{ Params: { id: string }; Querystring: { projectId?: string }; Body: { path?: string } }>(
    '/api/agents/:id/fs/mkdir',
    async (req, reply) => withFs(req, reply, (id) => registry.fsMkdir(id, req.body?.path ?? ''), true)
  )

  // Утилита «Консоль»: выполнить команду на своей машине (проверка политики — в registry.exec).
  app.post<{ Params: { id: string }; Querystring: { projectId?: string }; Body: { command?: string } }>(
    '/api/agents/:id/exec',
    async (req, reply) => {
      // Кнопка «Стоп» в консоли = обрыв этого запроса: сигнал доходит до
      // registry.exec, тот шлёт агенту exec.cancel и снимает дерево процессов
      // на машине. Слушаем close ОТВЕТА, а не запроса: у req.raw 'close'
      // срабатывает сразу после чтения тела и отменял бы команду мгновенно
      // (та же грабля, что в mcp/remoteBashMcp.ts).
      const abort = new AbortController()
      reply.raw.on('close', () => {
        if (!reply.raw.writableEnded) abort.abort()
      })
      if (commandGate) {
        const verdict = await commandGate({ command: req.body?.command ?? '', userId: uid(req), projectId: req.query?.projectId ?? null, source: 'console' })
        if (!verdict.allowed) return reply.code(403).send({ error: `Запрещено: ${verdict.reason ?? 'политика команд'}` })
      }
      return withFs(req, reply, (id) =>
        registry.exec(id, req.body?.command ?? '', EXEC_TIMEOUT_MS, abort.signal, { source: 'console', userId: uid(req) })
      , true)
    }
  )

  // Групповая команда (п.15): одна команда на несколько машин пользователя, сводка по каждой.
  app.post<{ Querystring: { projectId?: string }; Body: { machineIds?: string[]; command?: string } }>(
    REST.agentsExecBatch,
    async (req, reply) => {
      const u = uid(req)
      const command = (req.body?.command ?? '').trim()
      const ids = [...new Set(req.body?.machineIds ?? [])].slice(0, BATCH_MAX_MACHINES)
      if (!command || ids.length === 0) return reply.code(400).send({ error: 'нужны machineIds и command' })
      if (commandGate) {
        const verdict = await commandGate({ command, userId: u, projectId: req.query?.projectId ?? null, source: 'console' })
        if (!verdict.allowed) return reply.code(403).send({ error: `Запрещено: ${verdict.reason ?? 'политика команд'}` })
      }
      const startedAt = Date.now()
      const items: BatchExecItem[] = await Promise.all(ids.map(async (machineId) => {
        const machineName = registry.nameOf(machineId) ?? (await db.machines.listAgents(u)).find((a) => a.id === machineId)?.name ?? machineId
        const base = { machineId, machineName, exitCode: null, timedOut: false, output: '', durationMs: 0 }
        if (!await canUseAgent(u, machineId, req.query?.projectId)) return { ...base, ran: false, error: 'Машина недоступна' }
        if (!await db.machines.canWriteAgent(u, machineId, req.query?.projectId)) return { ...base, ran: false, error: 'Только чтение: команды запрещены' }
        const at = Date.now()
        try {
          const res = await registry.exec(machineId, command, EXEC_TIMEOUT_MS, undefined, { source: 'console', userId: u })
          return { machineId, machineName, ran: true, exitCode: res.exitCode, timedOut: res.timedOut, output: res.output.slice(0, BATCH_OUTPUT_LIMIT), error: null, durationMs: Date.now() - at }
        } catch (err) {
          return { ...base, ran: false, error: err instanceof Error ? err.message : String(err), durationMs: Date.now() - at }
        }
      }))
      const result: BatchExecResult = {
        command, startedAt, items,
        totals: {
          requested: ids.length,
          ok: items.filter((i) => i.ran && i.exitCode === 0 && !i.timedOut).length,
          failed: items.filter((i) => i.ran && (i.exitCode !== 0 || i.timedOut)).length,
          skipped: items.filter((i) => !i.ran).length
        }
      }
      return result
    }
  )

  // Журнал команд машины (п.4): новые сверху, фильтр по подстроке и источнику; ?format=csv — экспорт.
  app.get<{ Params: { id: string }; Querystring: { projectId?: string; limit?: string; q?: string; source?: string; format?: string } }>(
    '/api/agents/:id/commands',
    async (req, reply) => {
      const u = uid(req)
      if (!await canUseAgent(u, req.params.id, req.query?.projectId)) return reply.code(404).send({ error: 'not found' })
      const source = req.query.source === 'console' || req.query.source === 'chat' || req.query.source === 'system' ? req.query.source : undefined
      const limit = req.query.limit ? Number(req.query.limit) : undefined
      const rows = await db.machines.listMachineCommands(req.params.id, { limit: Number.isFinite(limit) ? limit : undefined, q: req.query.q, source })
      if (req.query.format === 'csv') {
        const cell = (v: unknown): string => `"${String(v ?? '').replace(/"/g, '""')}"`
        const lines = ['startedAt,user,source,command,exitCode,timedOut,durationMs,conversationId,error']
        for (const r of rows) lines.push([new Date(r.startedAt).toISOString(), r.userId, r.source, r.command, r.exitCode ?? '', r.timedOut, r.durationMs, r.conversationId ?? '', r.error ?? ''].map(cell).join(','))
        return reply.header('content-type', 'text/csv; charset=utf-8').header('content-disposition', `attachment; filename="commands-${req.params.id}.csv"`).send(lines.join('\n') + '\n')
      }
      return rows
    }
  )
}

/** Таймаут пользовательской команды консоли. */
const EXEC_TIMEOUT_MS = 60_000
