import { bindBuiltinTools, descriptionFor } from '../prompt/builtinItems.js'
// MCP-эндпоинт «kb»: инструменты модели для чтения базы знаний. Без них метрика
// «сколько раз модель запросила БЗ» невозможна — сервер лишь подмешивает контекст
// в промпт, а сама модель раньше в БЗ не заходила.
//
// Устройство как у ci-эндпоинта: stateless (свежий McpServer на POST), доступ по
// секрету процесса `?k=`, конкретный ход адресуется токеном `?turn=` через
// in-memory брокер. Токен обязателен: без него нельзя понять, чью телеметрию
// писать, а Bearer-токена у CLI нет.

import { registerMachineStands } from './machineStands.js'
import { activeSharedMode } from '../sharedModes/access.js'
import { conversationVariables, secureTools, TurnVariables } from '../studio/turnVariables.js'
import { turnMode } from '../prompt/capabilitySource.js'
import { labEffect } from '../lab/effects.js'
import { PAGE_CHECK_TOOL, pageCheckDescription, RESEARCH_TOOL, researchDescription, STAGE_TOOL_LIMIT } from '../roles/stageToolText.js'
import { CAPABILITY_LOAD_TOOL, capabilityText, skillText, modeHasCapabilities, type ModeCapabilities } from '@voicechat/shared'
import { registerReleaseTools, type ReleaseBridge } from './releaseMcp.js'
import { operatorContext, registerOperatorTools, type OperatorDeps } from '../operator/operatorMcp.js'
import { registerOperatorApi } from '../operator/operatorApi.js'
import { z } from 'zod'
import type { FastifyInstance } from 'fastify'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { kbToolHint } from '@voicechat/shared'
import type { KbView, KnowledgeBaseService } from './types.js'
import { PUBLIC_KB_VIEW } from './types.js'
import type { KbUsageTracker } from './usage.js'
import type { VoiceChatDb } from '../db/database.js'
import type { DeployTrigger } from '../routes/admin.js'
import { registerKbTools, kbToolBroker, type KbToolEntry } from '../../../../packages/knowledge/src/mcp.js'
export { kbToolBroker, kbRunDirective, sectionOf, KB_DOCUMENT_CHAR_CAP, type KbToolEntry, type KbSectionSlice } from '../../../../packages/knowledge/src/mcp.js'

export const KB_MCP_PATH = '/mcp/kb'

/** Capabilities of the shared mode applied to the conversation while the mode is still shared with its owner. */
export async function conversationCapabilities(db: VoiceChatDb, userId: string, conversationId: string,
  builtins?: import('../prompt/builtinItems.js').Builtins): Promise<ModeCapabilities | null> {
  const conversation = await db.chat.getConversation(userId, conversationId)
  const capabilities = turnMode(conversation, await activeSharedMode(db, userId, conversation), builtins)?.capabilities
  return modeHasCapabilities(capabilities) && capabilities.skills.length + capabilities.scenarios.length > 0 ? capabilities : null
}

// Системный хинт CLI теперь общий с исполнителем (packages/shared) — реэкспорт
// оставлен, чтобы прежние импорты `kbToolHint` из этого модуля продолжали работать.
export { kbToolHint }

export interface RegisterKbMcpOptions {
  kb: KnowledgeBaseService
  secret: string
  usage?: KbUsageTracker
  /** БД нужна личным инструментам; доступ всё равно привязан к entry.userId. */
  db?: VoiceChatDb
  /**
   * Вид пользователя хода: без него модель видит только общий раздел
   * «Использование» (безопасный дефолт — инструмент не должен обходить доступ).
   */
  viewOf?: (entry: KbToolEntry) => Promise<KbView>
  /**
   * Живое состояние машин (реестр агентов): в БД его нет — статус, версия и ОС
   * известны только по текущему подключению. Не передан → инструмент «machines»
   * отдаёт машины без онлайн-полей.
   */
  agents?: {
    isOnline(agentId: string): boolean
    versionOf(agentId: string): string | undefined
    platformOf(agentId: string): string | undefined
  }
  /** Host-side деплой; вызывается только после живой проверки admin в БД. */
  releaseBridge?: ReleaseBridge
  deployTrigger?: DeployTrigger
  /** Operator mode dependencies; without them operator conversations get no operator tools. */
  operator?: Omit<OperatorDeps, 'db' | 'releaseBridge'>
}

export function registerKbMcp(app: FastifyInstance, opts: RegisterKbMcpOptions): void {
  const { kb, secret, usage } = opts
  if (opts.db && opts.operator) registerOperatorApi(app, { ...opts.operator, db: opts.db, releaseBridge: opts.releaseBridge })
  // Тело читает сам транспорт, поэтому маршрут живёт в своей области видимости с
  // парсером-пустышкой: Fastify отдаёт управление, не трогая поток. Если тело
  // вычитает Fastify, hono/node-server внутри MCP-SDK (слушатель 'end' он вешает
  // уже после этого) решит, что клиент недослал запрос, и через 500 мс
  // «дренирует» соединение — рвёт сокет после каждого вызова, а на ненастоящем
  // сокете (`app.inject` в тестах) падает с `socket.destroySoon is not a
  // function` в таймере, то есть необработанным исключением процесса.
  app.register(async (scope) => {
    // Снимаем унаследованные парсеры (в т.ч. общий JSON из server.ts) — иначе
    // Fastify ругается «content type parser already present» на своей копии.
    scope.removeAllContentTypeParsers()
    scope.addContentTypeParser('*', (_req, _payload, done) => {
      done(null, undefined)
    })
    scope.post<{ Querystring: { k?: string; turn?: string; ro?: string } }>(KB_MCP_PATH, async (req, reply) => {
      if (req.query.k !== secret) return reply.code(403).send({ error: 'forbidden' })
      const entry = kbToolBroker.get(req.query.turn ?? '')

      // Вид считаем один раз на запрос: он же гейт доступа к знаниям проекта.
      const view: KbView = await (entry && opts.viewOf ? opts.viewOf(entry) : PUBLIC_KB_VIEW)

      const server = new McpServer({ name: 'kb', version: '1.0.0' })
      const builtins = bindBuiltinTools(server, req.query)
      const stageReader = req.query.ro === '1'
      if (stageReader) {
        // A stage reads for the main model: it gets no releases, no conversation settings and no stages of its own.
        const register = server.registerTool.bind(server) as (...args: unknown[]) => unknown
        server.registerTool = ((name: string, ...rest: unknown[]) =>
          labEffect('kbMcpUrl', name) === 'read' ? register(name, ...rest) : undefined) as typeof server.registerTool
      }
      const variables = entry?.conversationId && opts.db && !entry.coreReadOnly
        ? await conversationVariables(opts.db, entry.userId, entry.conversationId) : new TurnVariables()
      if (variables.sensitive) secureTools(server, variables, false)
      /** Ход уже завершён (или токен чужой) — читать БЗ не от чьего имени. */
      const noContext = { content: [{ type: 'text' as const, text: 'Контекст хода недоступен: обращение к базе знаний не записано.' }], isError: true }
      registerKbTools(server, kb, view, entry, usage, (id, value) => descriptionFor(server, id, value))

      if (!entry?.coreReadOnly) {
      server.registerTool(
        'runtime_context',
        {
          description:
            descriptionFor(server, 'builtin.tool.kb.runtime_context', 'Актуальный контекст этого хода: чат, привязанный проект и эффективные настройки LLM. ' +
            'Возвращает только данные, доступные владельцу текущего хода; секреты и настройки других пользователей не выдаются.'),
          inputSchema: {}
        },
        async () => {
          if (!entry) return noContext
          const project = entry.projectId
            ? `Проект: ${entry.runtimeContext?.projectName ?? 'без имени'} (id: ${entry.projectId})`
            : 'Чат не привязан к проекту.'
          const git = entry.runtimeContext?.projectGitUrl ? `Git-репозиторий: ${entry.runtimeContext.projectGitUrl}` : ''
          const llm = entry.runtimeContext?.llm
            ? `LLM: ${entry.runtimeContext.llm.provider} / ${entry.runtimeContext.llm.model || 'по умолчанию CLI'}; источник: ${entry.runtimeContext.llm.source}.`
            : ''
          const text = [project, git, llm].filter(Boolean).join('\n')
          return { content: [{ type: 'text', text }] }
        }
      )

      server.registerTool(
        'user_settings',
        {
          description:
            descriptionFor(server, 'builtin.tool.kb.user_settings', 'Настройки владельца текущего чата. Возвращает только настройки этого пользователя; ' +
            'персональные токены и секреты никогда не включаются.'),
          inputSchema: {}
        },
        async () => {
          if (!entry) return noContext
          if (!entry.runtimeContext?.userSettings) {
            return { content: [{ type: 'text', text: 'Снимок пользовательских настроек для этого хода недоступен.' }], isError: true }
          }
          return { content: [{ type: 'text', text: JSON.stringify(entry.runtimeContext.userSettings, null, 2) }] }
        }
      )

      // Личные operational-инструменты получают идентификатор пользователя только из
      // записи хода. Аргумент userId намеренно отсутствует, чтобы CLI не мог
      // подменить область данных.
      server.registerTool('usage', {
        description: descriptionFor(server, 'builtin.tool.kb.usage', 'Личный расход моделей: итоги, динамика, модели и чаты. Показывает только владельца текущего хода.'),
        inputSchema: {
          unit: z.enum(['hour', 'day', 'week']).default('day'),
          from: z.number().optional().describe('Unix-время в миллисекундах'),
          to: z.number().optional().describe('Unix-время в миллисекундах'),
          conversationId: z.string().optional()
        }
      }, async ({ unit, from, to, conversationId }) => {
        if (!entry || !opts.db) return noContext
        if (conversationId && !await opts.db.chat.getConversation(entry.userId, conversationId)) {
          return { content: [{ type: 'text', text: 'Этот чат недоступен владельцу текущего хода.' }], isError: true }
        }
        return { content: [{ type: 'text', text: JSON.stringify(await opts.db.chat.usageReport(entry.userId, unit, from, to, conversationId), null, 2) }] }
      })
      server.registerTool('machines', {
        description: descriptionFor(server, 'builtin.tool.kb.machines', 'Подключённые машины владельца: статус, ОС, версия и политика команд. Токены машин не возвращаются.'),
        inputSchema: {}
      }, async () => {
        if (!entry || !opts.db) return noContext
        const settings = await opts.db.settings.getSettings(entry.userId)
        const machines = (await opts.db.machines.listAgents(entry.userId)).map((agent) => ({
          id: agent.id, name: agent.name, online: opts.agents?.isOnline(agent.id) ?? false,
          version: opts.agents?.versionOf(agent.id) ?? null, os: opts.agents?.platformOf(agent.id) ?? null,
          policy: agent.policy, isDefault: settings.defaultAgentId === agent.id
        }))
        return { content: [{ type: 'text', text: JSON.stringify(machines, null, 2) }] }
      })
      // A shared mode with skills or scenarios: the turn carries their one-line descriptions, this tool returns the full text.
      if (entry?.conversationId && opts.db) server.registerTool('variables_list', {
        description: 'Переменные и секреты беседы. Значения доступны только для обычных переменных.',
        annotations: { readOnlyHint: true }
      }, async () => ({ content: [{ type: 'text', text: JSON.stringify(variables.list()) }] }))
      const stageTools = stageReader ? [] : [
        { name: PAGE_CHECK_TOOL, run: entry?.pageCheck?.(), description: pageCheckDescription },
        { name: RESEARCH_TOOL, run: entry?.research?.(), description: researchDescription }
      ]
      for (const { name, run, description } of stageTools) if (run) {
        server.registerTool(name, {
          description: descriptionFor(server, 'builtin.tool.kb.' + name, description),
          inputSchema: { task: z.string().max(STAGE_TOOL_LIMIT).optional(), id: z.string().max(32).optional() },
          annotations: { readOnlyHint: true }
        }, async input => {
          const result = await run(input)
          return { content: [{ type: 'text' as const, text: JSON.stringify(result) }], ...(result.status === 'error' ? { isError: true } : {}) }
        })
      }
      const modeCapabilities = entry?.conversationId && opts.db ? await conversationCapabilities(opts.db, entry.userId, entry.conversationId, builtins).catch(() => null) : null
      if (modeCapabilities && entry) {
        server.registerTool(CAPABILITY_LOAD_TOOL, {
          description: descriptionFor(server, 'builtin.tool.kb.capability_load', 'Полный текст сценария или навыка мода этой беседы по id из каталога «Сценарии и навыки мода». Вызывай перед выполнением подходящей просьбы; сценарий возвращается вместе с навыками, которые называют его шаги.'),
          inputSchema: { id: z.string().trim().min(1).max(48) },
          annotations: { readOnlyHint: true }
        }, async ({ id }) => {
          const loaded = entry.loadedCapabilityIds ??= new Set<string>()
          const scenario = modeCapabilities.scenarios.find(item => item.id === id)
          if (scenario && loaded.has(id)) {
            const text = variables.template(`Сценарий «${scenario.title}» (${id}) уже загружен в этом ходе.`)
            return { content: [{ type: 'text' as const, text }] }
          }
          const text = variables.template(capabilityText(modeCapabilities, id, skill => {
            if (loaded.has(skill.id)) return `Навык «${skill.title}» (${skill.id}) уже загружен в этом ходе.`
            const full = skillText(skill)
            entry.onSkillLoaded?.(skill.id, variables.template(full))
            loaded.add(skill.id)
            return full
          }))
          if (text && scenario) loaded.add(id)
          return text
            ? { content: [{ type: 'text' as const, text }] }
            : { content: [{ type: 'text' as const, text: JSON.stringify({ error: 'capability_not_found', available: [...modeCapabilities.scenarios, ...modeCapabilities.skills].map(item => item.id) }) }], isError: true }
        })
      }
      // Operator mode: extra tools and a confirmation guard for release actions in an operator conversation.
      const operatorActor = opts.db && opts.operator ? await operatorContext(opts.db, entry).catch(() => null) : null
      const attached = entry?.conversationId && opts.db && opts.operator?.machines
        ? await registerMachineStands(server, opts.db, opts.operator.machines,
          { userId: entry.userId, conversationId: entry.conversationId, projectId: entry.projectId }, !!operatorActor)
        : false
      const operatorGuard = operatorActor && opts.db && opts.operator
        ? registerOperatorTools(server, { ...opts.operator, localStandAttached: attached, db: opts.db, releaseBridge: opts.releaseBridge }, operatorActor)
        : undefined
      if (operatorActor?.conversationId && !operatorActor.rehearsal && !stageReader && opts.operator?.chats && operatorGuard) {
        const chats = opts.operator.chats()
        if (await chats.available(operatorActor.userId, operatorActor.conversationId)) {
          const { registerChatTools } = await import('../operator/chatTools.js')
          registerChatTools(server, chats, operatorActor.userId, operatorActor.conversationId, operatorGuard)
        }
      }
      const canDeployRelease = registerReleaseTools(server, opts.db, entry, opts.releaseBridge, operatorGuard, opts.operator)
      server.registerTool('deploy_prod', {
        description:
          descriptionFor(server, 'builtin.tool.kb.deploy_prod', 'Устаревший production-деплой для незаблокированного admin. Если доступен release_deploy, используй его с releaseId готового выпуска. В режиме оператора может потребоваться confirmationCode.'),
        // The code is used only in operator conversations, where deploy needs a confirmed agreement.
        inputSchema: { confirmationCode: z.string().max(32).optional() }
      }, async (args) => {
        if (!entry || !opts.db) return noContext
        const user = await opts.db.identity.getUser(entry.userId)
        if (!user || user.blocked || user.role !== 'admin') {
          return {
            content: [{ type: 'text', text: JSON.stringify({ error: { code: 'forbidden', message: 'Для запуска production-деплоя нужна актуальная роль admin.' } }) }],
            isError: true
          }
        }
        if (await canDeployRelease(user)) {
          return {
            content: [{ type: 'text', text: JSON.stringify({ error: {
              code: 'release_deploy_required',
              message: 'deploy_prod отключён. После явного согласия на выбранный выпуск используй release_deploy с releaseId готовой подготовки (ready).'
            } }) }],
            isError: true
          }
        }
        const stop = operatorGuard ? await operatorGuard.before('deploy_prod', args ?? {}, 'Штатный production-деплой') : null
        if (stop) return stop
        if (!opts.deployTrigger) {
          return {
            content: [{ type: 'text', text: JSON.stringify({ error: { code: 'deploy_unavailable', message: 'Host-side deploy API не настроен.' } }) }],
            isError: true
          }
        }
        try {
          const result = await opts.deployTrigger.trigger()
          const answer = { content: [{ type: 'text' as const, text: JSON.stringify(result) }] }
          await operatorGuard?.after('deploy_prod', args ?? {}, answer)
          return answer
        } catch (err) {
          const detail = err instanceof Error ? err.message : String(err)
          return {
            content: [{ type: 'text', text: JSON.stringify({ error: { code: 'deploy_unavailable', message: 'Host-side deploy API недоступен.', detail } }) }],
            isError: true
          }
        }
      })

      server.registerTool('projects', {
        description: descriptionFor(server, 'builtin.tool.kb.projects', 'Проекты, где владелец текущего хода участник: id, название, репозиторий, число участников и машин. С projectId — один проект целиком: участники, машины, доска и безопасные настройки CI.'),
        inputSchema: { projectId: z.string().trim().min(1).max(200).optional() }
      }, async ({ projectId }) => {
        if (!entry || !opts.db) return noContext
        const read = async (id: string) => {
          const project = await opts.db!.projects.getProject(entry.userId, id)
          if (!project) return null
          const { ciExecAuthRef: _secret, ...safe } = project
          return safe
        }
        if (projectId) {
          const project = await read(projectId)
          return project ? { content: [{ type: 'text', text: JSON.stringify(project) }] }
            : { content: [{ type: 'text', text: 'Проект недоступен владельцу текущего хода.' }], isError: true }
        }
        // Full settings of a few dozen projects take hundreds of kilobytes of the model context.
        const projects = (await Promise.all((await opts.db.projects.listProjects(entry.userId)).map(summary => read(summary.id))))
          .flatMap(project => project ? [{ id: project.id, name: project.name, gitUrl: project.gitUrl,
            members: project.members.length, machines: project.machines.length }] : [])
        return { content: [{ type: 'text', text: JSON.stringify(projects) }] }
      })

      }

      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
      reply.hijack()
      try {
        await server.connect(transport)
        // Без третьего аргумента: тело не разобрано, транспорт читает поток сам.
        await transport.handleRequest(req.raw, reply.raw)
      } catch (err) {
        if (!reply.raw.writableEnded) {
          try {
            reply.raw.writeHead(500, { 'content-type': 'application/json' })
            reply.raw.end(JSON.stringify({ error: err instanceof Error ? err.message : 'mcp transport error' }))
          } catch {
            /* соединение уже закрыто */
          }
        }
      }
    })
  })
}
