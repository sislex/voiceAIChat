import { randomUUID } from 'node:crypto'
import type { FileChanges, LabExperimentSpec } from '@voicechat/shared'
import type { MakeTrialFiles } from '../makeBridge/remote.js'
import type { StandCodeResult } from '../makeBridge/standCode.js'
import type { StandCodeAccess } from '../roles/codeChange.js'
import { editableStands, makeTool } from '../roles/codeRefs.js'

export type AttemptStand = NonNullable<NonNullable<LabExperimentSpec['answer']>['files']>
interface Deps { code: StandCodeAccess['code']; makeUrl(userId: string, conversationId: string): string | undefined; workshop?: MakeTrialFiles | undefined }

/** The kept files of a turn after it ended; the plain id keeps the files from before it. */
export const afterTurn = (turnId: string) => turnId + '-after'
const asChanges = (result: StandCodeResult): FileChanges => ({ changes: result.changes ?? [], diff: result.text ?? '', cut: !!result.cut })

/** Project files of the attempts of one answer: each attempt gets its own copy, the stand itself is only read. */
export class AttemptFiles {
  constructor(private readonly deps: Deps) {}

  get copiesWorkshop() { return !!this.deps.workshop }

  /** What an answer changed in the files Make keeps itself. */
  async workshopChanges(conversationId: string, snapshotId: string): Promise<FileChanges> {
    const { changes = [], diff = '', cut } = await this.deps.workshop!({ op: 'changes', conversationId, snapshotId })
    return { changes, diff, cut: !!cut }
  }

  /** Fills the conversation of the attempt with the files from before the answer. */
  async openWorkshop(from: string, conversationId: string, snapshotId?: string) {
    const { snapshotId: base } = await this.deps.workshop!({ op: 'copy', from, to: conversationId, ...(snapshotId ? { snapshotId } : {}) })
    return {
      close: async (): Promise<FileChanges | undefined> => {
        try { return base ? await this.workshopChanges(conversationId, base) : undefined } catch { return undefined }
        finally { await this.dropWorkshop(conversationId) }
      }
    }
  }

  /** Make refuses to remove anything but a copy. */
  async dropWorkshop(conversationId: string): Promise<void> { await this.deps.workshop?.({ op: 'drop', conversationId }).catch(() => undefined) }

  /** The stand whose files were kept around the turn, with what the answer changed in it. */
  async source(userId: string, conversationId: string, turnId: string): Promise<{ stand: AttemptStand; files: FileChanges } | null> {
    const url = this.deps.makeUrl(userId, conversationId)
    if (!url) return null
    let first: { stand: AttemptStand; files: FileChanges } | null = null
    for (const { machineId, folder, number, name } of await editableStands(url)) {
      const result = await this.deps.code(userId, { machineId, folder }, { op: 'changes', turn: turnId, until: afterTurn(turnId) }).catch(() => ({ error: 'unavailable' } as StandCodeResult))
      if (result.error) continue
      const found = { stand: { machineId, folder, number, name }, files: asChanges(result) }
      if (found.files.changes.length) return found
      first ??= found
    }
    return first
  }

  /** Makes the copy and gives it to the conversation of the attempt as its only stand. */
  async open(userId: string, conversationId: string, stand: AttemptStand, turnId: string) {
    const id = randomUUID(), { code, makeUrl } = this.deps
    const drop = async () => { await code(userId, stand, { op: 'drop', id }).catch(() => undefined) }
    const made = await code(userId, stand, { op: 'copy', turn: turnId, id })
    if (made.error || !made.folder) throw Error('Копия файлов не создана: ' + (made.error ?? 'нет ответа'))
    const copy = { machineId: stand.machineId, folder: made.folder }
    try {
      const url = makeUrl(userId, conversationId)
      if (!url) throw Error('Make недоступен')
      // The application of a copy does not run, so its address leads nowhere on purpose.
      const created = await makeTool(url, 'stand_create', { name: `Стенд ${stand.number} «${stand.name}», копия`.slice(0, 120), url: 'http://127.0.0.1:9/', folder: copy.folder, machineId: copy.machineId, proxy: false }, fetch, true) as { id: string }
      await makeTool(url, 'stand_roles', { stand: created.id, develop: true }, fetch, true)
    } catch (error) { await drop(); throw error }
    return {
      /** What the attempt changed; the copy is removed even when this cannot be read. */
      close: async (): Promise<FileChanges | undefined> => {
        try {
          const result = await code(userId, copy, { op: 'changes', turn: turnId })
          return result.error ? undefined : asChanges(result)
        } catch { return undefined } finally { await drop() }
      }
    }
  }
}
