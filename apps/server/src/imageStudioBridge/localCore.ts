import { userHasCapability, TARIFF_DENIED } from '../accountAccess.js'
import { CODEX_MODELS, isProviderAllowed, resolveModeGraph, RpcError, type Settings, type UserLlmAccess } from '@voicechat/shared'
import { deploymentModel, deploymentModelAccess, type ChatModelPolicy } from '../chatModelPolicy.js'
import type { ImageStudioCore, ImageStudioGeneration } from '@sislexa/image-studio/image-studio/index'
import type { VoiceChatDb } from '../db/database.js'
import type { LlmClient } from '../claude/types.js'
import { llmImageStudioGenerator } from './generator.js'

/** A Chat preset may select a model for one isolated vector drawing, never grant tools. */
export function drawingMode(prompt: string, settings: Pick<Settings, 'contextPresets' | 'requiredContextItems'>,
  access: UserLlmAccess[], policy?: ChatModelPolicy) {
  const match = /^\/mode\s+(?:"([^"]+)"|([^\s"]+))\s+([\s\S]+)$/i.exec(prompt.trim())
  if (!match || /^\/mode(?:\s|$)/i.test(match[3]!)) throw new RpcError(400, 'Укажите один мод и описание рисунка.')
  const key = match[1] || match[2]
  const byId = settings.contextPresets.find(item => item.id === key)
  const matches = byId ? [byId] : settings.contextPresets.filter(item => item.name === key)
  const preset = matches[0]
  if (!preset || matches.length !== 1 || preset.assistantMode !== 'chat') throw new RpcError(400, 'Укажите один существующий мод Chat.')
  const selected = resolveModeGraph(settings.contextPresets, settings.requiredContextItems).models.get(preset.id)
  const model = selected?.startsWith('codex:') ? selected.slice(6) : ''
  const allowed = deploymentModelAccess(access, policy)
  if (!CODEX_MODELS.some(entry => entry.id === model) || !isProviderAllowed(allowed, 'codex') ||
      deploymentModel(allowed, 'codex', model, policy) !== model) {
    throw new RpcError(403, 'Для рисунка нужна доступная модель Codex в моде Chat.')
  }
  return {model, prompt: match[3]!.trim()}
}

export class LocalImageStudioCore implements ImageStudioCore {
  constructor(private readonly opts: {
    db: VoiceChatDb
    client: LlmClient
    chatModels?: ChatModelPolicy
    generationEnabled?: boolean
    generationCwd?(userId: string): string
    readGenerated(userId: string, path: string): Promise<{ dataBase64: string } | null>
  }) {}
  async conversation(userId: string, id: string) {
    const conversation = await this.opts.db.chat.getConversation(userId, id)
    return conversation ? { id: conversation.id, title: conversation.title, assistantKind: conversation.assistantKind } : null
  }
  async renameConversation(userId: string, id: string, title: string): Promise<void> { await this.opts.db.chat.renameConversation(userId, id, title) }
  readGenerated(userId: string, path: string) { return this.opts.readGenerated(userId, path) }

  async generate(userId: string, input: ImageStudioGeneration): Promise<Buffer> {
    if (this.opts.generationEnabled === false) throw new RpcError(503, 'auxiliary_model_disabled')
    if (!await userHasCapability(this.opts.db, userId, 'image-studio.use')) throw new RpcError(403, TARIFF_DENIED)
    let cancelled = false
    let cancel = () => {}
    input.onCancel?.(() => { cancelled = true; cancel() })
    const settings = await this.opts.db.settings.getSettings(userId)
    if (/^\/mode(?:\s|$)/i.test(input.prompt.trimStart())) {
      if (input.source || input.mask || input.references?.length) throw new RpcError(400, 'Мод Chat поддерживает только новый рисунок без вложений.')
      const selected = drawingMode(input.prompt, settings, await this.opts.db.identity.getUserLlmAccess(userId), this.opts.chatModels)
      const size = input.targetSize ?? {width: 1024, height: 1024}
      if (![size.width, size.height].every(n => Number.isSafeInteger(n) && n > 0 && n <= 4096)) throw new RpcError(400, 'Недопустимый размер рисунка.')
      if (cancelled) throw new Error('Генерация отменена')
      return llmImageStudioGenerator({client:this.opts.client, userId, model:selected.model, chatSize:size})({
        prompt:selected.prompt, onCancel: fn => { cancel = fn; if (cancelled) fn() }
      })
    }
    if (cancelled) throw new Error('Генерация отменена')
    return llmImageStudioGenerator({
      client: this.opts.client, userId, model: settings.codexModel, cwd: this.opts.generationCwd?.(userId),
      readGenerated: (path) => this.readGenerated(userId, path)
    })({ ...input, onCancel: (fn) => { cancel = fn; if (cancelled) fn() } })
  }
}
