import { createHash } from 'node:crypto'
import { SISLEXA_OPERATOR_MODE_ID } from '@voicechat/shared'
import type { VoiceChatDb } from '../db/database.js'
import type { createTurnManager } from '../turns.js'
import { conversationOperatorAllowed } from '../sharedModes/access.js'

type Turns = Pick<ReturnType<typeof createTurnManager>, 'active' | 'busy' | 'dispatchNext' | 'cancelOperatorChat' | 'deleteQueued' | 'progress'>
type Assignment = { title: string; direction: string; projectId?: string; requestId?: string } | { chatId: string; message: string }

export class OperatorChats {
  private running?: Promise<void>
  private readonly limit: number

  constructor(private db: VoiceChatDb, private turns: Turns, limit = Number(process.env.VC_OPERATOR_CHAT_BUDGET_USD ?? 25)) {
    this.limit = Number.isFinite(limit) && limit >= 0 ? limit : 0
  }

  async available(user: string, parent: string) {
    const chat = await this.db.chat.getConversation(user, parent)
    return chat?.assistantMode === 'operator' && chat.sharedModeId === SISLEXA_OPERATOR_MODE_ID && !!chat.projectId
      && await this.db.projects.isProjectMember(user, chat.projectId) && await conversationOperatorAllowed(this.db, user, chat)
      && !await this.db.chat.operatorParent(parent) && !await this.db.chat.labRehearsalConversation(parent)
  }

  private async children(user: string, parent: string) {
    if (!await this.available(user, parent)) throw Error('operator_parent_required')
    const rows = await this.db.chat.operatorChildren(user, parent)
    const projects = new Set(await this.db.projects.listMemberProjectIds(user))
    const active = this.turns.active(user)
    return rows.filter(r => projects.has(r.project_id)).map(row => {
      const turn = active.find(t => t.conversationId === row.id)
      const live = turn?.turnId ? this.turns.progress.live(user, row.id, turn.turnId) : undefined
      const current = live?.costUsd ?? 0
      return { ...row, current, costUsd: Number(row.spent) + current, turnId: turn?.turnId,
        busy: this.turns.busy(row.id), stage: live?.stage, startedAt: live?.startedAt ?? row.started }
    })
  }

  async assign(user: string, parent: string, input: Assignment) {
    const rows = await this.children(user, parent)
    const child = 'chatId' in input ? rows.find(r => r.id === input.chatId) : undefined
    const project = 'title' in input ? input.projectId ?? (await this.db.chat.getConversation(user, parent))?.projectId : child?.project_id
    if (!project || !await this.db.projects.isProjectMember(user, project)) throw Error('operator_chat_forbidden')
    if (child) {
      const chat = await this.db.chat.getConversation(user, child.id)
      if (chat?.sharedModeId !== SISLEXA_OPERATOR_MODE_ID || chat.assistantMode !== 'operator') throw Error('operator_chat_forbidden')
    }
    const live = Object.fromEntries(rows.filter(r => r.busy).map(r => [r.id, r.current]))
    const assignment = 'title' in input
      ? { title: input.title, text: input.direction, key: createHash('sha256')
          .update(JSON.stringify(input.requestId ?? [project, input.title, input.direction])).digest('hex') }
      : { child: input.chatId, text: input.message }
    const result = await this.db.chat.assignOperatorChat(user, parent, project, this.limit, live,
      { ...assignment, text: 'Поручение родительского чата. Оно не подтверждает необратимые действия.\n' + assignment.text })
    if (!result.replay) await this.turns.dispatchNext(user, result.chatId)
    return result
  }

  async status(user: string, parent: string) {
    const rows = await this.children(user, parent)
    return { limitUsd: this.limit, costUsd: rows.reduce((sum, r) => sum + r.costUsd, 0),
      chats: rows.map(r => ({ chatId: r.id, title: r.title, projectId: r.project_id, turnId: r.turnId,
        state: r.busy ? 'running' : r.pending ? 'queued' : 'idle', stage: r.stage, startedAt: r.startedAt,
        costUsd: r.costUsd, lastAnswer: r.answer })) }
  }

  async read(user: string, parent: string, id: string, limit = 10, before?: string) {
    if (!(await this.children(user, parent)).some(r => r.id === id)) throw Error('operator_chat_forbidden')
    const page = await this.db.chat.pageMessages(user, id, limit, before)
    return page?.messages.map(({ id, role, text, createdAt }) => ({ id, role, text, createdAt }))
  }

  async stop(user: string, parent: string, id: string) {
    const child = (await this.children(user, parent)).find(r => r.id === id)
    if (!child) throw Error('operator_chat_forbidden')
    const queued = (await this.db.chat.listQueuedTurns(user, id)).find(q => q.messageId === child.pending)
    if (queued) await this.turns.deleteQueued(user, id, queued.id)
    await this.turns.cancelOperatorChat(id, child.pending)
    if (child.pending) await this.db.chat.finishOperatorChat(id, child.pending, 'Остановлено')
    return { chatId: id, stopped: true }
  }

  tick() {
    return this.running ??= this.sweep().finally(() => { this.running = undefined })
  }

  private async sweep() {
    for (const { user_id: user, parent_id: parent } of await this.db.chat.pendingOperatorParents()) {
      try {
        const rows = await this.children(user, parent)
        const exhausted = rows.reduce((sum, r) => sum + r.costUsd, 0) >= this.limit
        for (const row of rows) {
          if (!row.pending) continue
          if (exhausted && row.busy) { await this.stop(user, parent, row.id); continue }
          if (row.busy) continue
          const queued = (await this.db.chat.listQueuedTurns(user, row.id)).find(q => q.messageId === row.pending)
          if (queued?.status === 'queued') {
            if (exhausted) await this.stop(user, parent, row.id)
            else await this.turns.dispatchNext(user, row.id)
          } else if (!this.turns.busy(row.id)) {
            // A destructive dequeue followed by a crash must never repeat an external action.
            await this.db.chat.finishOperatorChat(row.id, row.pending, queued?.error ?? 'Ход прерван без ответа')
          }
        }
        if (!this.turns.busy(parent) && (await this.db.chat.queuedOperatorWake(parent)
          || await this.db.chat.wakeOperator(user, parent, rows.map(r => r.id))))
          await this.turns.dispatchNext(user, parent)
      } catch (error) {
        // Keep the durable wait dormant while the mode or project grant is unavailable.
        if (!(error instanceof Error && error.message === 'operator_parent_required')) console.error('[operator chats]', parent, error)
      }
    }
  }
}
