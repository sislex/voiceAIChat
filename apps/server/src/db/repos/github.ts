import { BaseRepo } from './base.js'
import { DEFAULT_MAKE_PROJECT_DEFAULTS, type GithubAccess, type GithubRepository, type MakeProjectDefaults } from '@voicechat/shared'

const allAudit = '(SELECT user_id, project_id, operation, created_at FROM github_audit UNION ALL SELECT user_id, project_id, operation, created_at FROM github_make_audit) AS github_events'

export class GithubRepo extends BaseRepo {
  private async tables(userId: string, ref: string | null) {
    const conversation = ref ? await this.repos.chat.getConversation(userId, ref) : null
    return conversation?.assistantKind === 'make'
      ? { projects: 'github_make_projects', audit: 'github_make_audit' }
      : { projects: 'github_projects', audit: 'github_audit' }
  }
  async user(userId: string): Promise<{ access: GithubAccess; cipher?: string; defaults: MakeProjectDefaults }> {
    const row = await this.sql.get<{ access_json: string; token_cipher: string | null; defaults_json: string | null }>(
      'SELECT access_json, token_cipher, defaults_json FROM github_users WHERE user_id = ?', [userId])
    return { access: row ? JSON.parse(row.access_json) : { mode: 'sislexa' },
      cipher: row?.token_cipher ?? undefined,
      defaults: row?.defaults_json ? JSON.parse(row.defaults_json) : { ...DEFAULT_MAKE_PROJECT_DEFAULTS } }
  }
  async saveAccess(userId: string, access: GithubAccess, cipher?: string): Promise<void> {
    await this.sql.run('INSERT INTO github_users (user_id, access_json, token_cipher) VALUES (?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET access_json = excluded.access_json, token_cipher = excluded.token_cipher',
      [userId, JSON.stringify(access), cipher ?? null])
  }
  async saveDefaults(userId: string, defaults: MakeProjectDefaults): Promise<void> {
    await this.sql.run('INSERT INTO github_users (user_id, defaults_json) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET defaults_json = excluded.defaults_json',
      [userId, JSON.stringify(defaults)])
  }
  async project(userId: string, projectId: string): Promise<{ repository: GithubRepository; cipher?: string } | null> {
    const row = await this.sql.get<{ repository_json: string; token_cipher: string | null }>(
      `SELECT repository_json, token_cipher FROM ${(await this.tables(userId, projectId)).projects} WHERE user_id = ? AND project_id = ?`, [userId, projectId])
    return row ? { repository: JSON.parse(row.repository_json), cipher: row.token_cipher ?? undefined } : null
  }
  async saveProject(userId: string, repository: GithubRepository, cipher?: string): Promise<void> {
    await this.sql.run(`INSERT INTO ${(await this.tables(userId, repository.projectRef)).projects} (project_id, user_id, repository_json, token_cipher, created_at) VALUES (?, ?, ?, ?, ?)`,
      [repository.projectRef, userId, JSON.stringify(repository), cipher ?? null, this.now()])
  }
  async audit(userId: string, projectId: string | null, operation: string): Promise<void> {
    const project = projectId ? await this.project(userId, projectId) : null
    const repository = project ? project.repository.owner + '/' + project.repository.name : null
    await this.sql.run(`INSERT INTO ${(await this.tables(userId, projectId)).audit} (id, user_id, project_id, repository, operation, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
      [this.newId(), userId, projectId, repository, operation, this.now()])
  }
  async finishReservation(userId: string, projectId: string, created: boolean): Promise<void> {
    await this.sql.run(`UPDATE ${(await this.tables(userId, projectId)).audit} SET operation = CASE WHEN operation = 'create_sislexa' THEN ? ELSE ? END WHERE user_id = ? AND project_id = ? AND operation IN ('create_own', 'create_sislexa')`,
      [created ? 'created_sislexa' : 'create_failed', created ? 'created_own' : 'create_failed', userId, projectId])
  }
  /** Reserve before the network call. Failed attempts count too; concurrent Core hosts share this lock. */
  async reserve(userId: string, projectId: string, organization: boolean, hourly: number, quota: number): Promise<boolean> {
    return this.sql.transaction(async () => {
      await this.sql.run('INSERT INTO github_users (user_id) VALUES (?) ON CONFLICT(user_id) DO NOTHING', [userId])
      await this.sql.run('UPDATE github_users SET lock_version = lock_version + 1 WHERE user_id = ?', [userId])
      const count = await this.sql.get<{ n: number }>(
        `SELECT COUNT(*) AS n FROM ${allAudit} WHERE user_id = ? AND operation = 'create_attempt' AND created_at >= ?`, [userId, this.now() - 3_600_000])
      const org = await this.sql.get<{ n: number }>(
        `SELECT COUNT(*) AS n FROM ${allAudit} WHERE user_id = ? AND operation IN ('create_sislexa', 'created_sislexa')`, [userId])
      const pending = await this.sql.get<{ n: number }>(
        `SELECT COUNT(*) AS n FROM ${allAudit} WHERE project_id = ? AND operation IN ('create_own', 'create_sislexa')`, [projectId])
      if (Number(pending?.n ?? 0) > 0 || Number(count?.n ?? 0) >= hourly || (organization && Number(org?.n ?? 0) >= quota)) return false
      await this.audit(userId, projectId, 'create_attempt')
      await this.audit(userId, projectId, organization ? 'create_sislexa' : 'create_own')
      return true
    })
  }
}
