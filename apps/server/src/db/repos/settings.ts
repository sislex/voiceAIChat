// Домен «settings»: таблицы settings, app_config, schema_migrations.
// Файл получен разрезанием бывшего VoiceChatDb (apps/server/src/db/database.ts) по владению таблицами;
// карта владения — ./ownership.ts, правила — docs/plans/db-repositories.md.
import type { MemoryRetentionPolicy, MemorySettings } from '@voicechat/shared'
import { DEFAULT_SETTINGS, normalizeClaudeModel, normalizeChatInstructions, sanitizeSettingsPatch, applyChatSettingsPatch, createChatSettingsSnapshot, type ChatSettingsSnapshot, type ChatSettingsConflict, type Settings, type OperatorJournalEntry, type SharedMode, builtinOperatorMode, SISLEXA_OPERATOR_MODE_ID } from '@voicechat/shared'
import { BaseRepo } from './base.js'
import { settingsKey } from './support.js'
import { accountValues, conversationValues, settingsJson, type Values } from './chatSettings.js'
import { InvalidChatSettings, parseChatSettingsPatch } from '../../chatSettingsValidation.js'

interface CanonicalSettingsState {
  version: 1
  revision: number
  account: Values
  conversations: Record<string, Values>
}
const canonicalKey = (userId: string): string => `chat-settings-v1:${userId}`

const memoryDefaults: MemorySettings = {
  useMemory: true, recordMemory: true, excludedCategories: [], categoryRetentionMs: {}
}

export class SettingsRepo extends BaseRepo {
  async studioLibrary(scope: string) {
    const row = await this.sql.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', ['studio-library:' + scope])
    return row?.value ?? null
  }

  async saveStudioLibrary(scope: string, previous: string | null, next: string) {
    const key = 'studio-library:' + scope
    const result = previous === null
      ? await this.sql.run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO NOTHING', [key, next])
      : await this.sql.run('UPDATE settings SET value = ? WHERE key = ? AND value = ?', [next, key, previous])
    return result.changes === 1
  }

  private async memoryValue<T>(key: string, fallback: T, lock: boolean): Promise<T> {
    if (lock) {
      await this.sql.run(`INSERT INTO user_memory_settings (key, value) VALUES (?, ?)
        ON CONFLICT(key) DO UPDATE SET value = user_memory_settings.value`, [key, JSON.stringify(fallback)])
    }
    const row = await this.sql.get<{ value: string }>('SELECT value FROM user_memory_settings WHERE key = ?', [key])
    return row ? JSON.parse(row.value) : structuredClone(fallback)
  }

  async memorySettings(userId: string, lock = false): Promise<MemorySettings> {
    return await this.memoryValue('user:' + userId, memoryDefaults, lock)
  }

  async memoryRetention(lock = false): Promise<MemoryRetentionPolicy> {
    return await this.memoryValue('organization', { maxRetentionMs: null }, lock)
  }

  async patchMemorySettings(userId: string, patch: Partial<MemorySettings>): Promise<MemorySettings> {
    return await this.sql.transaction(async () => {
      const next = { ...await this.memorySettings(userId, true), ...patch }
      await this.sql.run('UPDATE user_memory_settings SET value = ? WHERE key = ?',
        [JSON.stringify(next), 'user:' + userId])
      for (const [category, ms] of Object.entries(patch.categoryRetentionMs ?? {})) {
        await this.repos.memory.tightenRetention(ms, { userId, category })
      }
      return next
    })
  }

  async setMemoryRetention(policy: MemoryRetentionPolicy): Promise<MemoryRetentionPolicy> {
    return await this.sql.transaction(async () => {
      await this.memoryRetention(true)
      await this.sql.run('UPDATE user_memory_settings SET value = ? WHERE key = ?', [JSON.stringify(policy), 'organization'])
      if (policy.maxRetentionMs !== null) await this.repos.memory.tightenRetention(policy.maxRetentionMs)
      return policy
    })
  }

  /** Remove migrated conversation preferences along with the source conversation. */
  async deleteConversationChatSettings(userId: string, conversationId: string): Promise<void> {
    await this.sql.transaction(async () => {
      const key = canonicalKey(userId)
      await this.sql.run('UPDATE settings SET value = value WHERE key = ?', [key])
      const row = await this.sql.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', [key])
      if (!row) return
      const state = JSON.parse(row.value) as CanonicalSettingsState
      if (!Object.hasOwn(state.conversations, conversationId)) return
      delete state.conversations[conversationId]
      state.revision++
      await this.sql.run('UPDATE settings SET value = ? WHERE key = ?', [JSON.stringify(state), key])
    })
  }

  async getChatSettings(userId: string, conversationId?: string): Promise<ChatSettingsSnapshot | null> {
    const result = await this.chatSettings(userId, conversationId)
    if (result && 'code' in result) throw Error('Unexpected settings conflict on read')
    return result
  }

  async patchChatSettings(userId: string, input: unknown, conversationId?: string): Promise<ChatSettingsSnapshot | ChatSettingsConflict | null> {
    return this.chatSettings(userId, conversationId, parseChatSettingsPatch(input))
  }

  private async chatSettings(userId: string, conversationId?: string, input?: unknown): Promise<ChatSettingsSnapshot | ChatSettingsConflict | null> {
    const patch = input === undefined ? undefined : parseChatSettingsPatch(input)
    if (patch?.owner === 'conversation' && !conversationId) throw new InvalidChatSettings('Conversation required')
    const run = () => this.sql.transaction(async () => {
      const key = canonicalKey(userId)
      // INSERT/UPDATE acquires a database lock on both supported SQL adapters.
      // A process-local mutex would allow two Core hosts to accept the same revision.
      await this.sql.run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO NOTHING',
        [key, JSON.stringify({ version: 1, revision: 0, account: {}, conversations: {} })])
      await this.sql.run('UPDATE settings SET value = value WHERE key = ?', [key])
      const row = await this.sql.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', [key])
      const state = JSON.parse(row!.value) as CanonicalSettingsState
      if (state.version !== 1 || !Number.isSafeInteger(state.revision)) throw Error('Unsupported persisted chat settings')
      // Lock legacy records before reading, so legacy writers cannot interleave with the patch.
      await this.sql.run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO NOTHING',
        [settingsKey(userId), JSON.stringify(DEFAULT_SETTINGS)])
      await this.sql.run('UPDATE settings SET value = value WHERE key = ?', [settingsKey(userId)])
      if (conversationId) await this.repos.chat.lockChatSettings(userId, conversationId)
      const conversation = conversationId ? await this.repos.chat.getConversation(userId, conversationId) : null
      if (conversationId && !conversation) return null
      const legacy = await this.getSettings(userId)
      const account = accountValues({ ...DEFAULT_SETTINGS, ...sanitizeSettingsPatch(legacy) })
      const previous = conversationId && Object.hasOwn(state.conversations, conversationId) ? state.conversations[conversationId] : undefined
      const values = conversation ? conversationValues(conversation, previous) : {}
      // Mixed-version clients still write legacy records. Detect those changes before CAS.
      if ((Object.keys(state.account).length && settingsJson(account) !== settingsJson(state.account))
        || (previous && settingsJson(values) !== settingsJson(previous))) state.revision++
      state.account = account
      if (conversationId) Object.defineProperty(state.conversations, conversationId, { value: values, enumerable: true, writable: true, configurable: true })
      const snapshot = (): ChatSettingsSnapshot => createChatSettingsSnapshot({ version: 1, revision: state.revision,
        account: state.account, conversation: conversationId ? state.conversations[conversationId]! : {}, device: {} })
      let result: ChatSettingsSnapshot | ChatSettingsConflict = snapshot()
      if (patch) {
        result = applyChatSettingsPatch(result, patch)
        if (!('code' in result)) {
          if (patch.owner === 'account') {
            await this.saveSettings(userId, { ...legacy, ...sanitizeSettingsPatch(patch.values) })
            state.account = accountValues(await this.readSettings(userId))
          } else {
            const updated = { ...patch.values }
            if (updated.contextPresetId !== undefined && updated.contextPresetId !== null) {
              const preset = legacy.contextPresets.find(item => item.id === updated.contextPresetId)
              if (!preset) throw new InvalidChatSettings('Context preset not found')
              if (updated.disabledContext === undefined) updated.disabledContext = preset.disabled
            }
            // Selecting a provider restores that provider's saved model.
            if (updated.llmProvider !== undefined) {
              const modelKey = updated.llmProvider === 'codex' ? 'codexModel' : 'model'
              if (updated[modelKey] === undefined) updated[modelKey] = values[modelKey] ?? null
            }
            await this.repos.chat.applyCanonicalSettings(userId, conversationId!, updated)
            state.conversations[conversationId!] = conversationValues((await this.repos.chat.getConversation(userId, conversationId!))!,
              { ...values, ...updated })
          }
          state.revision++
          result = snapshot()
        }
      }
      await this.sql.run('UPDATE settings SET value = ? WHERE key = ?', [JSON.stringify(state), key])
      return result
    })
    for (let attempt = 0; ; attempt++) {
      try { return await run() } catch (error) {
        const code = (error as { code?: string }).code
        if (attempt >= 3 || !['SQLITE_BUSY', 'SQLITE_BUSY_SNAPSHOT', '40001', '40P01'].includes(code ?? '')) throw error
        await new Promise(resolve => setTimeout(resolve, 10 * (attempt + 1)))
      }
    }
  }
  /**
   * Читает настройки и **фиксирует** дефолты полей, которых в записи ещё не
   * было. Без этого «поле появилось в релизе» и «человек выбрал такое
   * значение» неотличимы: смена дефолта в следующем релизе молча переезжала бы
   * всем, кто ничего не менял. Дозаполнение — разовая запись на пользователя.
   */
  async getSettings(userId: string): Promise<Settings> {
    const settings = await this.readSettings(userId)
    const stored = (await this.sql.get(`SELECT value FROM settings WHERE key = ?`, [settingsKey(userId)])) as { value: string } | undefined
    if (!stored) return settings
    try {
      const parsed = JSON.parse(stored.value) as Partial<Settings>
      const missing = (Object.keys(DEFAULT_SETTINGS) as Array<keyof Settings>).filter((key) => parsed[key] === undefined)
      if (missing.length) await this.saveSettings(userId, settings)
    } catch {
      // Повреждённую запись переписываем дефолтами: читать её всё равно нечем.
      await this.saveSettings(userId, settings)
    }
    return settings
  }

  /** Чистое чтение записи с мержем дефолтов — без побочной записи в БД. */
  async readSettings(userId: string): Promise<Settings> {
    const row = (await this.sql.get(`SELECT value FROM settings WHERE key = ?`, [settingsKey(userId)])) as { value: string } | undefined
    if (!row) return { ...DEFAULT_SETTINGS }
    try {
      // Мержим с дефолтами, чтобы новые поля не ломали старый конфиг.
      const parsed = JSON.parse(row.value) as Partial<Settings>
      const generatedFilesTtlDays = Number.isInteger(parsed.generatedFilesTtlDays) && parsed.generatedFilesTtlDays! >= 1 && parsed.generatedFilesTtlDays! <= 3650
        ? parsed.generatedFilesTtlDays!
        : DEFAULT_SETTINGS.generatedFilesTtlDays
      // The removed `default` item of older records reads as «no model chosen».
      const model = normalizeClaudeModel(parsed.model ?? '')
      return { ...DEFAULT_SETTINGS, ...parsed, model, chatFilesBackend: parsed.chatFilesBackend === 'machine' ? 'machine' : 'storage', generatedFilesTtlDays, personalization: { ...DEFAULT_SETTINGS.personalization, ...parsed.personalization }, chatInstructions: normalizeChatInstructions(parsed.chatInstructions) }
    } catch {
      return { ...DEFAULT_SETTINGS }
    }
  }

  /**
   * Read-modify-write of the account settings under a row lock. Two concurrent PUTs (a voice
   * change and the onboarding state saved by every open tab in reaction to it) used to read the
   * same record and the later write restored the field the earlier one had just changed.
   */
  async patchSettings(userId: string, apply: (current: Settings) => Settings): Promise<Settings> {
    const run = () => this.sql.transaction(async () => {
      const key = settingsKey(userId)
      await this.sql.run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO NOTHING', [key, JSON.stringify(DEFAULT_SETTINGS)])
      // INSERT/UPDATE takes the row lock on both SQL adapters before the read.
      await this.sql.run('UPDATE settings SET value = value WHERE key = ?', [key])
      const next = apply(await this.readSettings(userId))
      await this.saveSettings(userId, next)
      return next
    })
    for (let attempt = 0; ; attempt++) {
      try { return await run() } catch (error) {
        const code = (error as { code?: string }).code
        if (attempt >= 3 || !['SQLITE_BUSY', 'SQLITE_BUSY_SNAPSHOT', '40001', '40P01'].includes(code ?? '')) throw error
        await new Promise(resolve => setTimeout(resolve, 10 * (attempt + 1)))
      }
    }
  }

  async saveSettings(userId: string, settings: Settings): Promise<void> {
    await this.sql.run(`INSERT INTO settings (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`, [settingsKey(userId), JSON.stringify(settings)])
  }

  /** Core-owned layout journal; CAS prevents concurrent hosts from allocating the same folder. */
  async readStorageLayout(userId: string): Promise<string | null> {
    const row = await this.sql.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', [`storage-layout-v1:${userId}`])
    return row?.value ?? null
  }

  async compareStorageLayout(userId: string, previous: string | null, next: string): Promise<boolean> {
    return this.sql.transaction(async () => {
      const key = `storage-layout-v1:${userId}`
      if (previous === null) {
        await this.sql.run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO NOTHING', [key, next])
      } else {
        await this.sql.run('UPDATE settings SET value = ? WHERE key = ? AND value = ?', [next, key, previous])
      }
      const row = await this.sql.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', [key])
      return row?.value === next
    })
  }

  // Fixed-width keys sort by version. Concurrent writers compete for the same next key.
  private studioPlanKey(version: number) {
    return 'studio.plan.v1.' + String(version).padStart(16, '0')
  }

  async studioPlanVersion(version: number): Promise<string | null> {
    return await this.getAppConfig(this.studioPlanKey(version))
  }

  async appendStudioPlan(version: number, snapshot: string): Promise<boolean> {
    const key = this.studioPlanKey(version)
    const result = await this.sql.run(
      'INSERT INTO app_config (key, value) VALUES (?, ?) ON CONFLICT(key) DO NOTHING', [key, snapshot])
    return result.changes === 1
  }

  async studioPlanSnapshots(latestOnly: boolean): Promise<string[]> {
    const rows = await this.sql.all<{ value: string }>(
      "SELECT value FROM app_config WHERE key LIKE 'studio.plan.v1.%' ORDER BY key DESC" + (latestOnly ? ' LIMIT 1' : ''))
    return rows.map(row => row.value)
  }

  async compareStudioGuides(base: string | null, next: string): Promise<boolean> {
    return await this.compareStudioConfig('studio.sharedGuides.v1', base, next)
  }

  async compareStudioConfig(key: string, base: string | null, next: string): Promise<boolean> {
    if (base === null) {
      await this.sql.run('INSERT INTO app_config (key,value) VALUES (?,?) ON CONFLICT(key) DO NOTHING', [key,next])
    } else {
      await this.sql.run('UPDATE app_config SET value=? WHERE key=? AND value=?', [next,key,base])
    }
    return await this.getAppConfig(key) === next
  }

  async getAppConfig(key: string): Promise<string | null> {
    const r = (await this.sql.get(`SELECT value FROM app_config WHERE key = ?`, [key])) as { value: string } | undefined
    return r?.value ?? null
  }

  async setAppConfig(key: string, value: string): Promise<void> {
    await this.sql.run(`INSERT INTO app_config (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`, [key, value])
  }

  private operatorModes = true
  /** A public chat-only installation has no operator mode, whatever is stored or shared there. */
  async disableOperatorModes(): Promise<void> { this.operatorModes = false }
  async operatorModesEnabled(): Promise<boolean> { return this.operatorModes }

  /** Every shared mode; the built-in operator mode is listed even before anyone edited it. */
  async listSharedModes(): Promise<SharedMode[]> {
    const rows = await this.sql.all<{ mode_json: string }>(`SELECT mode_json FROM shared_modes ORDER BY updated_at DESC`)
    const modes = rows.flatMap(row => { try { return [JSON.parse(row.mode_json) as SharedMode] } catch { return [] } })
    if (!this.operatorModes) return modes.filter(mode => mode.assistantMode !== 'operator')
    return modes.some(mode => mode.id === SISLEXA_OPERATOR_MODE_ID) ? modes : [builtinOperatorMode(0), ...modes]
  }

  async getSharedMode(id: string): Promise<SharedMode | null> {
    const row = await this.sql.get<{ mode_json: string }>(`SELECT mode_json FROM shared_modes WHERE id = ?`, [id])
    if (row) {
      try {
        const mode = JSON.parse(row.mode_json) as SharedMode
        return this.operatorModes || mode.assistantMode !== 'operator' ? mode : null
      } catch { return null }
    }
    return this.operatorModes && id === SISLEXA_OPERATOR_MODE_ID ? builtinOperatorMode(0) : null
  }

  async personalModes(userId: string, id?: string): Promise<SharedMode[]> {
    const rows = await this.sql.all<{ mode_json: string }>(
      'SELECT mode_json FROM shared_modes WHERE created_by = ?' + (id ? ' AND id = ?' : '') + ' ORDER BY updated_at DESC',
      id ? [userId, id] : [userId])
    return rows.map(row => JSON.parse(row.mode_json) as SharedMode).filter(mode => !mode.builtin)
  }

  async saveModeCompatibility(key: string, previous: string | null, value: string) {
    const result = previous === null
      ? await this.sql.run('INSERT INTO app_config (key, value) VALUES (?, ?) ON CONFLICT(key) DO NOTHING', [key, value])
      : await this.sql.run('UPDATE app_config SET value = ? WHERE key = ? AND value = ?', [value, key, previous])
    return result.changes === 1
  }

  async countSharedModes(userId: string): Promise<number> {
    return Number((await this.sql.get<{ n: number }>(`SELECT COUNT(*) AS n FROM shared_modes WHERE created_by = ?`, [userId]))?.n ?? 0)
  }

  /**
   * Inserts a new mode (`expectedVersion` null) or replaces version `expectedVersion` with
   * `mode.version`. False when another edit won the race.
   */
  async saveSharedMode(mode: SharedMode, expectedVersion: number | null, author = mode.createdBy,
    pins?: string): Promise<boolean> {
    return await this.sql.transaction(async () => {
      const previous = expectedVersion === null ? null : await this.getSharedMode(mode.id)
      if (!await this.writeSharedMode(mode, expectedVersion)) return false
      const prefix = this.modeArchivePrefix(mode.id)
      if (previous) {
        const { orderHistory, grants, ...content } = previous
        const editor = await this.getAppConfig(prefix + 'author')
        await this.setAppConfig(prefix + 'v' + previous.version, JSON.stringify({
          content, author: editor ?? (previous.version === 1 ? previous.createdBy : null)
        }))
      }
      if (pins) await this.setAppConfig(prefix + 'pins.' + mode.version, pins)
      await this.setAppConfig(prefix + 'author', author)
      return true
    })
  }

  private modeArchivePrefix(id: string) {
    return 'studio.mode.v1.' + Buffer.from(id).toString('hex') + '.'
  }

  async studioPins(id: string, version: number) {
    return await this.getAppConfig(this.modeArchivePrefix(id) + 'pins.' + version)
  }

  async studioTrustContributors(prefix: string) {
    const rows = await this.sql.all<{ value: string }>(
      "SELECT value FROM app_config WHERE key LIKE ? AND value <> ''", [prefix + '%'])
    return rows.map(row => row.value)
  }

  async studioModeHistory(id: string) {
    const prefix = this.modeArchivePrefix(id)
    const rows = await this.sql.all<{ value: string }>('SELECT value FROM app_config WHERE key LIKE ?', [prefix + 'v%'])
    return rows.map(row => JSON.parse(row.value) as {
      content: Omit<SharedMode, 'grants' | 'orderHistory'>; author: string | null
    })
  }

  async studioModeAuthor(id: string) {
    return await this.getAppConfig(this.modeArchivePrefix(id) + 'author')
  }

  async compareStudioExperiment(key: string, previous: string | null, next: string) {
    const result = previous === null
      ? await this.sql.run('INSERT INTO app_config (key,value) VALUES (?,?) ON CONFLICT(key) DO NOTHING', [key, next])
      : await this.sql.run('UPDATE app_config SET value=? WHERE key=? AND value=?', [next, key, previous])
    return result.changes === 1
  }

  async studioExperimentKeys(prefix: string) {
    const rows = await this.sql.all<{ key: string }>('SELECT key FROM app_config WHERE key LIKE ?', [prefix + '%'])
    return rows.map(row => row.key.slice(prefix.length))
  }

  async clearStudioDraft(key: string, value: string) {
    await this.sql.run('DELETE FROM app_config WHERE key = ? AND value = ?', [key, value])
  }

  private async writeSharedMode(mode: SharedMode, expectedVersion: number | null): Promise<boolean> {
    const json = JSON.stringify(mode)
    if (expectedVersion === null || (mode.builtin && expectedVersion === 1 && !await this.sql.get(`SELECT 1 FROM shared_modes WHERE id = ?`, [mode.id]))) {
      const result = await this.sql.run(`INSERT INTO shared_modes (id, created_by, mode_json, version, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`,
        [mode.id, mode.createdBy, json, mode.version, mode.updatedAt])
      if (result.changes) await this.repos.freshness.changed('item', mode.id, String(mode.version))
      return result.changes === 1
    }
    const result = await this.sql.run(`UPDATE shared_modes SET mode_json = ?, version = ?, updated_at = ? WHERE id = ? AND version = ?`,
      [json, mode.version, mode.updatedAt, mode.id, expectedVersion])
    if (result.changes) await this.repos.freshness.changed('item', mode.id, String(mode.version))
    return result.changes === 1
  }

  async deleteSharedMode(id: string): Promise<boolean> {
    const removed = await this.sql.run(`DELETE FROM shared_modes WHERE id = ?`, [id])
    if (removed.changes) await this.repos.freshness.changed('item', id, null)
    return removed.changes === 1
  }

  async addOperatorJournal(entry: OperatorJournalEntry): Promise<void> {
    await this.sql.run(`INSERT INTO operator_journal (id, user_id, project_id, conversation_id, tool, level, args_json, outcome, result, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [entry.id, entry.userId, entry.projectId, entry.conversationId, entry.tool, entry.level,
      JSON.stringify(entry.args), entry.outcome, entry.result, entry.createdAt])
  }

  async packageRecoveryMachine(projectId: string, userId: string, conversationId: string | null, recoveryId: string): Promise<string | null> {
    const rows = await this.sql.all(`SELECT result, conversation_id FROM operator_journal
      WHERE project_id = ? AND user_id = ? AND tool = 'package_release' AND outcome = 'error'
      AND result LIKE ?`, [projectId, userId, '%' + recoveryId + '%']) as Array<{ result: string; conversation_id: string | null }>
    for (const row of rows) {
      if (row.conversation_id !== conversationId) continue
      try {
        const job = JSON.parse(row.result)
        if (job.recoveryId === recoveryId && typeof job.agentId === 'string') return job.agentId
      } catch { /* Ignore truncated journal entries. */ }
    }
    return null
  }

  async trainMachine(projectId: string, trainId: string, forStatus = false): Promise<string | null> {
    const rows = await this.sql.all(`SELECT result FROM operator_journal
      WHERE project_id = ? AND outcome = 'ok' AND (tool IN ('release_train_start', 'release_train_resume')
        ${forStatus ? "OR tool IN ('package_release', 'image_build_push')" : ''})
      AND result LIKE ?`, [projectId, '%' + trainId + '%']) as Array<{ result: string }>
    const agents = new Set<string>()
    for (const row of rows) {
      try {
        const job = JSON.parse(row.result)
        if (job.id === trainId && typeof job.agentId === 'string') agents.add(job.agentId)
      } catch { /* Ignore truncated journal entries. */ }
    }
    return agents.size === 1 ? [...agents][0]! : null
  }

  /** The newest build job the project started through the operator tools. */
  async latestTrain(projectId: string): Promise<{ id: string; agentId: string | null } | null> {
    const rows = await this.sql.all(`SELECT result FROM operator_journal
      WHERE project_id = ? AND outcome = 'ok' AND tool IN ('release_train_start', 'release_train_resume', 'package_release', 'image_build_push')
      ORDER BY created_at DESC LIMIT 20`, [projectId]) as Array<{ result: string }>
    for (const row of rows) {
      try {
        const job = JSON.parse(row.result)
        if (typeof job.id === 'string') return { id: job.id, agentId: typeof job.agentId === 'string' ? job.agentId : null }
      } catch { /* Ignore truncated journal entries. */ }
    }
    return null
  }

  async listOperatorJournal(projectId: string, limit = 20): Promise<OperatorJournalEntry[]> {
    const rows = await this.sql.all(`SELECT * FROM operator_journal WHERE project_id = ? ORDER BY created_at DESC LIMIT ?`, [projectId, Math.max(1, Math.min(limit, 200))]) as Array<Record<string, unknown>>
    return rows.map(row => ({ id: String(row.id), userId: String(row.user_id), projectId: row.project_id == null ? null : String(row.project_id),
      conversationId: row.conversation_id == null ? null : String(row.conversation_id), tool: String(row.tool), level: row.level as OperatorJournalEntry['level'],
      args: (() => { try { return JSON.parse(String(row.args_json)) as Record<string, unknown> } catch { return {} } })(),
      outcome: row.outcome as OperatorJournalEntry['outcome'], result: String(row.result), createdAt: Number(row.created_at) }))
  }

  /** Каскад удаления аккаунта: запись настроек пользователя. */
  async deleteUserSettings(userId: string): Promise<void> {
    await this.sql.run(`DELETE FROM settings WHERE key = ?`, [settingsKey(userId)])
    await this.sql.run('DELETE FROM settings WHERE key = ?', [canonicalKey(userId)])
    await this.sql.run('DELETE FROM settings WHERE key = ?', [`storage-layout-v1:${userId}`])
  }
}
