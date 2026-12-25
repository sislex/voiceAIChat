import type { FastifyInstance } from 'fastify'
import { uid } from '@sislexa/identity/server/users/auth'
import {
  blockOrderIssues, CLAUDE_MODELS, CODEX_MODELS, DEFAULT_SHARED_MODE_OPTIONS, instructionContextId,
  isContextToggleable, isProviderAllowed, parseSharedModeInput, REQUIRED_ONLY_CONTEXT_ID,
  sharedModeAvailable, sharedModeEditable, STUDIO_MODE_PREVIEW, type Conversation, type LlmProvider,
  type SharedMode, type StudioModePreviewRequest, type StudioModePreviewResponse
} from '@voicechat/shared'
import { deploymentModel, deploymentModelAccess, type ChatModelPolicy } from '../chatModelPolicy.js'
import type { VoiceChatDb } from '../db/database.js'
import { sharedModeViewer } from '../sharedModes/access.js'

export function registerStudioModePreview(app: FastifyInstance, db: VoiceChatDb, policy: ChatModelPolicy | undefined,
  render: (user: string, conversation: Conversation | null, mode: SharedMode,
    model?: { llmProvider: LlmProvider; llmModel: string }, text?: string) => Promise<StudioModePreviewResponse | null>) {
  app.post<{ Body: StudioModePreviewRequest }>(STUDIO_MODE_PREVIEW, async (req, reply) => {
    const user = uid(req)
    const { conversationId, sharedModeId, draft, blockOrder } = req.body ?? {}
    const text = req.body?.text
    if (text !== undefined && typeof text !== 'string') return reply.code(422).send({ error: 'Invalid message' })
    const missing = () => reply.code(404).send({ error: 'Not found' })
    if ([conversationId, sharedModeId].some(id => id !== undefined && (typeof id !== 'string' || !id))) return missing()
    const conversation = conversationId ? await db.chat.getConversation(user, conversationId) : null
    if (conversationId && (!conversation || conversation.tenantId && conversation.tenantId !== req.user?.account?.tenantId)) return missing()
    const viewer = await sharedModeViewer(db, user)
    if (!viewer.active) return missing()
    const saved = sharedModeId ? await db.settings.getSharedMode(sharedModeId) : null
    if (sharedModeId && (!saved || !sharedModeAvailable(saved, viewer) || !sharedModeEditable(saved, viewer))) return missing()
    const parsed = parseSharedModeInput({ ...saved, ...draft })
    if (!parsed.ok) return reply.code(422).send({ error: parsed.error })
    const value = parsed.value
    if (value.assistantMode === 'operator' && !viewer.systemAdmin) return missing()
    if (conversation && ((value.assistantMode === 'make' && conversation.assistantKind !== 'make') ||
        (value.assistantMode === 'console' && conversation.assistantKind !== 'console-reader'))) {
      return reply.code(422).send({ error: 'Incompatible conversation' })
    }
    const issues = blockOrder == null ? [] : blockOrderIssues(blockOrder)
    const disabled = (value.disabled ?? []).filter(id => isContextToggleable(id) && id !== REQUIRED_ONLY_CONTEXT_ID)
    for (const rule of value.capabilities?.instructions ?? []) {
      if (rule.required && disabled.includes(instructionContextId('mode-instruction-' + rule.id))) {
        issues.push('Cannot disable required instruction ' + rule.id)
      }
    }
    if (issues.length) return reply.code(422).send({ issues })
    let selected
    if (value.model) {
      const [provider, ...parts] = value.model.split(':')
      const model = parts.join(':')
      const access = deploymentModelAccess(await db.identity.getUserLlmAccess(user), policy)
      if ((provider !== 'claude' && provider !== 'codex') || !isProviderAllowed(access, provider) ||
          !(provider === 'claude' ? CLAUDE_MODELS : CODEX_MODELS).some(m => m.id === model) ||
          deploymentModel(access, provider, model, policy) !== model) {
        return reply.code(422).send({ error: 'Model unavailable' })
      }
      selected = { llmProvider: provider, llmModel: model } as const
    }
    const mode: SharedMode = {
      id: saved?.id ?? 'studio-draft', createdBy: user, createdAt: 0, updatedAt: 0, version: saved?.version ?? 0,
      name: value.name, assistantMode: value.assistantMode, instructions: value.instructions ?? '',
      description: value.description ?? '', grants: [], options: { ...DEFAULT_SHARED_MODE_OPTIONS, ...value.options },
      model: value.model ?? '', capabilities: value.capabilities, disabled,
      blockOrder: blockOrder === undefined ? saved?.blockOrder : blockOrder ?? undefined,
      orderRevision: blockOrder === undefined ? saved?.orderRevision : blockOrder ? 'draft:' + blockOrder.join('.') : 'legacy'
    }
    return await render(user, conversation, mode, selected, text) ?? missing()
  })
}
