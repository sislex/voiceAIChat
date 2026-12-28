// Реализация порта `MakeCore` в процессе ядра: те же `db.*`-порты, реестр машин и живая доска,
// что у остальных роутов. Единственное место, где Make и слой данных встречаются напрямую;
// отдельный сервис Make заменит этот файл HTTP-клиентом к `/internal/*` ядра.

import type { VoiceChatDb } from '../db/database.js'
import { buildGitWorkspaceId } from '@voicechat/shared'
import type { CreateTransferTaskArgs, MakeCore, MakeMachineFs, MakeStandOperation, MakeStandResult, MakeStandWindow, MakeTaskDesignArgs, ProjectDesign, ProjectGitOperation, ProjectGitResult, ProjectSubproject, StandPreviewResult, ProjectReferenceList, ProjectReferenceFile } from '@voicechat/make-contracts'
import type { GitWorkspaceService } from '../git/workspaceService.js'
import type { MakeProjectAdapters, PreviewOperation } from './projectAdapters.js'
import type { UserStandOperation, UserStandResult } from './userStand.js'

const MAX_FILES = 2_000
const MAX_TRAVERSAL_ENTRIES = 50_000
const MAX_FILE_BYTES = 256 * 1024
const MAX_TOTAL_BYTES = 4 * 1024 * 1024

// Design inventory reads only style, token/theme and styling-config files; stories are listed by name.
function isDesignFile(name: string): boolean {
  return /\.(?:css|scss|sass|less)$/i.test(name)
    || name === 'package.json'
    || /^(?:tailwind|postcss)\.config\.[cm]?[jt]s$/i.test(name)
    || /\.stories\.[jt]sx?$/i.test(name)
    || (/\.(?:json|[cm]?[jt]sx?)$/i.test(name) && /token|theme/i.test(name))
    || isComponentFile(name)
}

function isComponentFile(name: string): boolean {
  return !/\.(?:stories|test|spec)\./i.test(name) && !/token|theme/i.test(name) && (/\.[jt]sx$/i.test(name) || /\.component\.ts$/i.test(name))
}
const SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', 'build', 'coverage', '.next', '.nx', '.angular', '.turbo', 'out-tsc'])

type ProjectMachine = { agentId: string; path: string; name?: string; online?: boolean; canUse?: boolean }
type ScannedFile = { path: string; content: string }

function join(root: string, relative: string): string { return relative === '.' ? root : `${root.replace(/\/$/, '')}/${relative}` }
function scopedPath(subprojectPath: string, relativePath: string): string {
  return relativePath === '.' ? subprojectPath : subprojectPath === '.' ? relativePath : `${subprojectPath}/${relativePath}`
}
function safeEntryName(name: string): boolean {
  return Boolean(name) && name !== '.' && name !== '..' && !/[\\/\x00-\x1f]/.test(name)
}
function fail(statusCode: number, message: string): never { throw Object.assign(new Error(message), { statusCode }) }

export interface LocalMakeCoreDeps {
  github?: import('../github/service.js').GithubService
  db: VoiceChatDb
  /** Файловый мост реестра машин; `isOnline` здесь синхронный — порт оборачивает его в Promise. */
  machineFs?: Omit<MakeMachineFs, 'isOnline'> & { isOnline(agentId: string): boolean }
  boardChanged?: (projectId: string) => void
  git?: GitWorkspaceService
  standPreview?: (userId: string, projectId: string, operation: PreviewOperation) => Promise<StandPreviewResult>
  transferTask?: MakeProjectAdapters['createTransferTask']
  makeStand?: (userId: string, conversationId: string, operation: MakeStandOperation) => Promise<MakeStandResult>
  /** User-scoped Make stands library (make-contracts 1.8.16 `MakeProjectCore.userStand`). */
  userStand?: (userId: string, operation: UserStandOperation) => Promise<UserStandResult>
  standWindowStatus?: (window: MakeStandWindow) => Promise<{ ready: boolean }>
  closeStandWindow?: (window: MakeStandWindow) => Promise<void>
  openStandWindow?: (userId: string, conversationId: string, standId: string, url: string, current?: MakeStandWindow | null) => Promise<MakeStandWindow>
}

export class LocalMakeCore implements MakeCore {
  makeRepositoryConversation(userId: string, key: string, name: string) {
    return this.deps.db.chat.makeRepositoryConversation(userId, key, name)
  }
  private githubService() {
    if (!this.deps.github) return fail(503, 'github_unavailable')
    return this.deps.github
  }
  githubCreateRepository(userId: string, input: import('@voicechat/shared').GithubCreateRepository) { return this.githubService().createRepository(userId, input) }
  githubCredentialFor(userId: string, projectRef: string) { return this.githubService().credentialFor(userId, projectRef) }
  githubPagesEnable(userId: string, projectRef: string) { return this.githubService().pages(userId, projectRef, true) }
  githubPagesStatus(userId: string, projectRef: string) { return this.githubService().pages(userId, projectRef) }
  makeProjectDefaults(userId: string) { return this.githubService().defaults(userId) }
  githubGitRun(userId: string, projectRef: string, input: { machineId: string; cwd: string; args: string[]; timeoutMs: number }) { return this.githubService().gitRun(userId, projectRef, input) }

  async currentContext(userId: string, conversationId: string) {
    const conversation = await this.deps.db.chat.getConversation(userId, conversationId)
    if (!conversation) fail(404, 'conversation_not_found')
    const projectId = conversation.projectId ?? null
    const detail = projectId ? await this.deps.db.projects.getProject(userId, projectId) : null
    const project = detail ? (() => {
      const { ciExecAuthRef: _secret, machines, ...safe } = detail
      // Storages and directory plans of every machine took 80 % of the answer that a model reads.
      return { ...safe, machines: (machines ?? []).map(machine => ({
        agentId: machine.agentId, name: machine.name, online: machine.online, canUse: machine.canUse,
        path: machine.directories?.projectWorkdir.path || machine.path
      })) }
    })() : null
    return {
      conversation: { id: conversation.id, title: conversation.title, projectId },
      project,
      capabilities: {
        projectSettings: Boolean(project), projectUsage: Boolean(project), attachments: true,
        stands: true, standCopy: true, uiActions: true,
      },
    }
  }

  async projectUsage(userId: string, conversationId: string, unit: 'hour' | 'day' | 'week') {
    const conversation = await this.deps.db.chat.getConversation(userId, conversationId)
    if (!conversation?.projectId) fail(404, 'project_not_found')
    const project = await this.deps.db.projects.getProject(userId, conversation.projectId)
    if (!project) fail(404, 'project_not_found')
    const report = await this.deps.db.chat.usageReport(userId, unit, undefined, undefined, undefined, conversation.projectId)
    return { projectId: conversation.projectId, unit, report }
  }

  async conversationAttachments(userId: string, conversationId: string) {
    const conversation = await this.deps.db.chat.getConversation(userId, conversationId)
    if (!conversation) fail(404, 'conversation_not_found')
    const history = await this.deps.db.chat.historyFiles(userId, conversationId)
    const seen = new Set<string>()
    const attachments = history.flatMap(entry => entry.attachments ?? []).flatMap(attachment => {
      if (seen.has(attachment.path)) return []
      seen.add(attachment.path)
      return [{ uploadId: attachment.path, name: attachment.name, mimeType: attachment.mimeType,
        size: attachment.size, conversationId }]
    })
    return { conversationId, projectId: conversation.projectId ?? null, attachments }
  }

  async listProjects(userId: string) {
    return Promise.all((await this.deps.db.projects.listProjects(userId)).map(async project => {
      const detail = await this.deps.db.projects.getProject(userId, project.id)
      const machines = (detail?.machines ?? []).filter(machine => machine.canUse).map(machine => ({
        agentId: machine.agentId, name: machine.name, online: this.deps.machineFs?.isOnline(machine.agentId) ?? false,
        canUse: machine.canUse, path: machine.directories?.projectWorkdir.path || machine.path
      }))
      return { id: project.id, name: project.name, type: project.typeId, gitUrl: project.gitUrl,
        hasGit: Boolean(project.gitUrl), machines, defaultAgentId: detail?.defaultAgentId ?? null, role: project.role }
    }))
  }

  private async projectMachine(userId: string, projectId: string): Promise<ProjectMachine> {
    const project = await this.deps.db.projects.getProject(userId, projectId)
    if (!project) fail(404, 'project_not_found')
    const candidates = project.machines.filter(machine => machine.canUse && (machine.directories?.projectWorkdir.path || machine.path))
    const machine = candidates.find(item => item.agentId === project.defaultAgentId) ?? candidates[0]
    if (!machine) fail(409, 'project_working_copy_unavailable')
    if (!this.deps.machineFs || !await this.machineFs!.isOnline(machine.agentId)) fail(409, 'machine_offline')
    return { agentId: machine.agentId, name: machine.name, canUse: machine.canUse,
      path: machine.directories?.projectWorkdir.path || machine.path }
  }

  private async scan(
    userId: string,
    projectId: string,
    subproject = '.',
    options: { include(name: string): boolean; read(name: string): boolean; partial?: boolean; deferred?(name: string): boolean },
  ): Promise<ScannedFile[]> {
    const machine = await this.projectMachine(userId, projectId)
    const fs = this.machineFs!
    const root = join(machine.path, subproject)
    const pending = [{ absolute: root, relative: '.' }]
    const files: ScannedFile[] = []
    let total = 0
    let entries = 0
    const deferred: Array<{ relative: string; size: number }> = []
    const readFile = async (relative: string, size: number | undefined): Promise<boolean> => {
      if ((size ?? 0) > MAX_FILE_BYTES) return true
      const read = await fs.read(machine.agentId, join(root, relative))
      const bytes = Buffer.from(read.dataBase64 ?? '', 'base64')
      if (read.truncated || bytes.byteLength > MAX_FILE_BYTES) return true
      if (total + bytes.byteLength > MAX_TOTAL_BYTES) {
        // Partial scans keep what fits instead of failing the whole request.
        if (options.partial) return true
        fail(413, 'project_byte_limit_exceeded')
      }
      total += bytes.byteLength
      if (files.length >= MAX_FILES) { if (options.partial) return false; fail(413, 'project_file_limit_exceeded') }
      files.push({ path: relative, content: bytes.toString('utf8') })
      return true
    }
    while (pending.length) {
      const current = pending.shift()!
      const result = await fs.list(machine.agentId, current.absolute)
      for (const entry of result.entries ?? []) {
        entries += 1
        if (entries > MAX_TRAVERSAL_ENTRIES) fail(413, 'project_file_limit_exceeded')
        const relative = current.relative === '.' ? entry.name : `${current.relative}/${entry.name}`
        if (entry.kind === 'dir') { if (!SKIP_DIRS.has(entry.name)) pending.push({ absolute: join(root, relative), relative }); continue }
        if (entry.kind !== 'file' || !options.include(entry.name)) continue
        if (!options.read(entry.name)) {
          if (files.length >= MAX_FILES) fail(413, 'project_file_limit_exceeded')
          files.push({ path: relative, content: '' })
          continue
        }
        if (options.deferred?.(entry.name)) { deferred.push({ relative, size: entry.size ?? 0 }); continue }
        if (!await readFile(relative, entry.size)) return files
      }
    }
    // Deferred files (component sources) use only the budget left after design files, smallest first.
    for (const item of deferred.sort((left, right) => left.size - right.size)) {
      if (total + item.size > MAX_TOTAL_BYTES) break
      if (!await readFile(item.relative, item.size)) break
    }
    return files
  }

  async projectStructure(userId: string, projectId: string): Promise<ProjectSubproject[]> {
    const files = await this.scan(userId, projectId, '.', {
      include: name => name === 'package.json' || /\.stories\.[jt]sx?$/i.test(name) || /\.(?:css|scss|sass|less)$/i.test(name),
      read: name => name === 'package.json',
    })
    const packages = files.filter(file => /(^|\/)package\.json$/.test(file.path))
    const result: ProjectSubproject[] = []
    for (const file of packages) {
      const path = file.path === 'package.json' ? '.' : file.path.slice(0, -'/package.json'.length)
      let pkg: { name?: string; scripts?: Record<string, string> } = {}
      try { pkg = JSON.parse(file.content) as typeof pkg } catch { continue }
      const nested = files.filter(item => path === '.' || item.path.startsWith(`${path}/`))
      const stories = nested.filter(item => /\.stories\.[jt]sx?$/.test(item.path)).length
      const kind = path.startsWith('apps/') ? 'app' : path.startsWith('packages/') ? 'library' : stories || pkg.scripts?.storybook ? 'storybook' : 'other'
      result.push({ path, name: pkg.name ?? (path === '.' ? 'root' : path.split('/').at(-1)!), kind, ...(pkg.name ? { packageName: pkg.name } : {}),
        stories, styleFiles: nested.filter(item => /\.(?:css|scss|sass|less)$/i.test(item.path)).map(item => item.path) })
    }
    return result.length ? result : [{ path: '.', name: 'root', kind: 'other', stories: 0, styleFiles: [] }]
  }

  async projectReferenceList(userId: string, projectId: string, subprojectPath: string, dir: string): Promise<ProjectReferenceList> {
    const machine = await this.projectMachine(userId, projectId)
    const relative = scopedPath(subprojectPath, dir)
    const result = await this.machineFs!.list(machine.agentId, join(machine.path, relative))
    return {
      path: dir,
      entries: (result.entries ?? []).filter(entry => safeEntryName(entry.name) && (entry.kind === 'file' || entry.kind === 'dir')).map(entry => ({
        path: dir === '.' ? entry.name : `${dir}/${entry.name}`,
        kind: entry.kind === 'dir' ? 'directory' as const : 'file' as const,
        ...(entry.size === undefined ? {} : { size: entry.size }),
      })),
    }
  }

  async projectReferenceRead(userId: string, projectId: string, subprojectPath: string, path: string): Promise<ProjectReferenceFile> {
    const machine = await this.projectMachine(userId, projectId)
    const relative = scopedPath(subprojectPath, path)
    const result = await this.machineFs!.read(machine.agentId, join(machine.path, relative))
    const bytes = Buffer.from(result.dataBase64 ?? '', 'base64')
    if (bytes.byteLength > 2 * 1024 * 1024) fail(413, 'reference_file_too_large')
    if (bytes.includes(0)) fail(415, 'reference_file_binary')
    let content: string
    try { content = new TextDecoder('utf-8', { fatal: true }).decode(bytes) }
    catch { fail(415, 'reference_file_binary') }
    return { path, content, size: bytes.byteLength }
  }

  async projectDesign(userId: string, projectId: string, subprojectPath: string): Promise<ProjectDesign> {
    const files = await this.scan(userId, projectId, subprojectPath, {
      include: isDesignFile,
      read: name => !/\.stories\.[jt]sx?$/i.test(name),
      deferred: isComponentFile,
      partial: true,
    })
    const tokens: ProjectDesign['tokens'] = []; const themes = new Set<string>(); const components: ProjectDesign['components'] = []
    for (const file of files) {
      if (/\.(?:css|scss|sass|less)$/i.test(file.path)) {
        const blocks = /(:root|\[data-theme\s*=\s*["']?([^\]"']+)["']?\])\s*\{([^}]*)\}/gms
        for (const block of file.content.matchAll(blocks)) {
          const theme = block[2]?.trim(); if (theme) themes.add(theme)
          for (const match of block[3]!.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
            const offset = (block.index ?? 0) + block[0].indexOf(block[3]!) + (match.index ?? 0)
            tokens.push({ name: match[1]!, value: match[2]!.trim(), file: file.path, line: file.content.slice(0, offset).split('\n').length,
              ...(theme ? { theme } : {}), source: file.path.endsWith('.scss') ? 'scss' : 'css' })
          }
        }
      }
      if (/\.json$/i.test(file.path) && /token|theme/i.test(file.path)) {
        try { const object = JSON.parse(file.content) as Record<string, unknown>; for (const [name, value] of Object.entries(object)) if (['string', 'number'].includes(typeof value)) tokens.push({ name, value: String(value), file: file.path, line: 1, source: 'json' }) } catch { /* invalid JSON is not design inventory */ }
      }
      if (/\.[jt]sx?$/.test(file.path) && /token|theme/i.test(file.path)) for (const match of file.content.matchAll(/(?:export\s+)?const\s+([\w$]+)\s*=\s*(["'`][^\n;]+|#[\da-fA-F]{3,8}|\d+(?:\.\d+)?)/g)) tokens.push({ name: match[1]!, value: match[2]!.replace(/^["'`]|["'`]$/g, ''), file: file.path, line: file.content.slice(0, match.index).split('\n').length, source: 'typescript' })
      if (/\.stories\.[jt]sx?$/.test(file.path)) components.push({ name: file.path.split('/').at(-1)!.replace(/\.stories\.[^.]+$/, ''), kind: 'story', file: file.path })
      else if (/\.[jt]sx?$/.test(file.path)) for (const match of file.content.matchAll(/export\s+(?:default\s+)?(?:function|class|const)\s+([A-Z][\w$]*)/g)) components.push({ name: match[1]!, kind: 'component', file: file.path })
    }
    return { tokens, themes: [...themes].sort(), components }
  }

  async projectGit(userId: string, projectId: string, operation: ProjectGitOperation | { op: 'compare'; base: string; head: string; fetch?: boolean }): Promise<ProjectGitResult> {
    if (!this.deps.git) fail(501, 'project_git_unavailable')
    const machine = await this.projectMachine(userId, projectId)
    const workspace = buildGitWorkspaceId({ kind: 'project-machine', agentId: machine.agentId })
    return runProjectGit(this.deps.git, userId, projectId, workspace, operation)
  }
  standPreview(userId: string, projectId: string, operation: PreviewOperation) { return this.deps.standPreview ? this.deps.standPreview(userId, projectId, operation) : fail(503, 'stand_preview_unavailable') }
  createTransferTask(userId: string, args: CreateTransferTaskArgs) { return this.deps.transferTask ? this.deps.transferTask(userId, args) : fail(501, 'transfer_task_unavailable') }
  makeStand(userId: string, conversationId: string, operation: MakeStandOperation) { return this.deps.makeStand ? this.deps.makeStand(userId, conversationId, operation) : fail(501, 'make_stand_unavailable') }
  // Preserve the narrower result for callers compiled against the pinned Make contract.
  userStand(userId: string, operation: Parameters<NonNullable<MakeCore['userStand']>>[1]): ReturnType<NonNullable<MakeCore['userStand']>>
  userStand(userId: string, operation: UserStandOperation): Promise<UserStandResult>
  userStand(userId: string, operation: UserStandOperation): Promise<UserStandResult> { return this.deps.userStand ? this.deps.userStand(userId, operation) : fail(503, 'stand_proxy_unavailable') }
  openStandWindow(userId: string, conversationId: string, standId: string, url: string, current?: MakeStandWindow | null): Promise<MakeStandWindow> {
    return this.deps.openStandWindow ? this.deps.openStandWindow(userId, conversationId, standId, url, current) : fail(503, 'stand_window_unavailable')
  }
  private async authorizeWindow(userId: string, conversationId: string, window: MakeStandWindow) {
    const conversation = await this.deps.db.chat.getConversation(userId, conversationId)
    const reader = await this.deps.db.chat.getConversation(userId, window.sessionId)
    if (conversation?.assistantKind !== 'make' || reader?.assistantKind !== 'playwright-reader') fail(404, 'conversation_not_found')
    return conversation!
  }
  async standWindowStatus(userId: string, conversationId: string, window: MakeStandWindow) {
    await this.authorizeWindow(userId, conversationId, window)
    return this.deps.standWindowStatus ? this.deps.standWindowStatus(window) : { ready: false }
  }
  async closeStandWindow(userId: string, conversationId: string, window: MakeStandWindow) {
    const conversation = await this.authorizeWindow(userId, conversationId, window)
    if (conversation.makeBrowserSessionId !== window.sessionId) fail(409, 'stand_window_binding_changed')
    if (window.previousSessionId) {
      const previous = await this.deps.db.chat.getConversation(userId, window.previousSessionId)
      if (!previous || !['web-reader', 'playwright-reader'].includes(previous.assistantKind ?? '')) fail(404, 'conversation_not_found')
    }
    await this.deps.db.chat.setConversationMakeBrowserSession(userId, conversationId, window.previousSessionId)
    await this.deps.closeStandWindow?.(window)
  }
  // Project notes are not hosted by Core yet; Make reports the 501 to the assistant.
  projectNotesRead(): Promise<{ content: string }> { return fail(501, 'project_notes_unavailable') }
  projectNotesUpdate(): Promise<{ content: string }> { return fail(501, 'project_notes_unavailable') }

  readonly machineFs: MakeMachineFs | null

  constructor(private readonly deps: LocalMakeCoreDeps) {
    const fs = deps.machineFs
    // Реестр отвечает синхронно, порт — обещанием: так же его читает отдельный процесс Make через RPC.
    this.machineFs = fs ? { list: fs.list, read: fs.read, isOnline: async (agentId) => fs.isOnline(agentId) } : null
  }

  conversation(userId: string, id: string) { return this.deps.db.chat.getConversation(userId, id) }
  conversationOwner(id: string) { return this.deps.db.chat.conversationOwner(id) }
  conversationProject(id: string) { return this.deps.db.chat.makeConversationProject(id) }
  isProjectViewer(userId: string, conversationId: string) { return this.deps.db.chat.isMakeProjectViewer(userId, conversationId) }
  async makeConversationIdsOf(owner: string): Promise<string[]> {
    // Make-разговоры живут в scope `make`: без явного scope список по умолчанию отдаёт только `chat`,
    // и квота на пользователя считалась по пустому списку (так было в server.ts до выделения порта).
    return (await this.deps.db.chat.listConversations(owner, { scope: 'make', includeCompleted: true })).filter((c) => c.assistantKind === 'make').map((c) => c.id)
  }
  taskLinks(conversationId: string, path?: string) { return this.deps.db.tasks.makeTaskLinks(conversationId, path) }
  linkableTasks(userId: string, conversationId: string) { return this.deps.db.tasks.makeLinkableTasks(userId, conversationId) }
  async linkTaskDesign(userId: string, projectId: string, taskId: string, args: MakeTaskDesignArgs): Promise<void> {
    await this.deps.db.tasks.linkTaskDesign(userId, projectId, taskId, args)
  }
  async unlinkTaskDesign(userId: string, projectId: string, taskId: string, linkId: string): Promise<void> {
    await this.deps.db.tasks.unlinkTaskDesign(userId, projectId, taskId, linkId)
  }
  async taskDesigns(userId: string, projectId: string, taskId: string) {
    const task = await this.deps.db.tasks.getCiTask(userId, projectId, taskId)
    return task ? task.designs ?? [] : null
  }
  project(userId: string, id: string) { return this.deps.db.projects.getProject(userId, id) }
  async userExists(name: string): Promise<boolean> { return Boolean(await this.deps.db.identity.getUser(name)) }
  boardChanged(projectId: string): void { this.deps.boardChanged?.(projectId) }
}

export async function runProjectGit(git: GitWorkspaceService, userId: string, projectId: string, workspace: string, operation: ProjectGitOperation | { op: 'compare'; base: string; head: string; fetch?: boolean }): Promise<ProjectGitResult> {
    if (operation.op === 'status') { const value = await git.status(userId, projectId, workspace); return { op: 'status', branch: value.branch, ahead: value.ahead, behind: value.behind, files: value.changes.map(item => ({ path: item.path, index: item.staged ? 'M' : ' ', workingTree: item.staged ? ' ' : 'M' })) } }
    if (operation.op === 'branches') { const value = await git.branches(userId, projectId, workspace, false); return { op: 'branches', branches: value.branches.map(item => ({ name: item.name, current: item.name === value.current, remote: item.remote })) } }
    // The RPC compatibility schema validates this result until the owner contract is pinned.
    if (operation.op === 'compare') return { op: 'compare', ...await git.compare(userId, projectId, workspace, operation.base, operation.head, operation.fetch) } as unknown as ProjectGitResult
    if (operation.op === 'pull') { const value = await git.pull(userId, projectId, workspace); return { op: 'pull', output: `pulled ${value.pulled}` } }
    if (operation.op === 'commit') { const value = await git.commit(userId, projectId, workspace, { message: operation.message, paths: operation.files }); return { op: 'commit', commit: value.sha } }
    if (operation.op === 'push') { const value = await git.push(userId, projectId, workspace); return { op: 'push', output: `${value.branch} ${value.sha}` } }
    if (operation.op === 'branch') { await git.createBranch(userId, projectId, workspace, operation.name, operation.from); return { op: 'branch', name: operation.name } }
    if (operation.op === 'checkout') { await git.checkout(userId, projectId, workspace, operation.name, false); return { op: 'checkout', name: operation.name } }
    if (operation.op === 'merge') {
      const value = await git.merge(userId, projectId, workspace, operation.from)
      return value.conflicts.length
        ? { op: 'merge', status: 'conflict', conflicts: value.conflicts }
        : { op: 'merge', status: 'ok', head: value.head ?? value.status.head ?? 'HEAD' }
    }
    throw new Error('git_operation_unsupported')
}
