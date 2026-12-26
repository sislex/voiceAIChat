import type { StudioVariable, StudioVariableScope } from '@voicechat/shared'
import { BaseRepo } from './base.js'

export interface StoredVariable {
  id: string
  scope: StudioVariableScope
  owner: string
  name: string
  kind: StudioVariable['kind']
  content: string
  description: string
  updated_by: string
  updated_at: number
  version: number
}

export class StudioVariablesRepo extends BaseRepo {
  async list(scope: StudioVariableScope, owner: string) {
    return this.sql.all<StoredVariable>(
      'SELECT * FROM studio_variables WHERE scope = ? AND owner = ? ORDER BY name', [scope, owner])
  }

  async get(id: string) {
    return this.sql.get<StoredVariable>('SELECT * FROM studio_variables WHERE id = ?', [id])
  }

  async save(row: StoredVariable, remove = false) {
    const { id, scope, owner, name, kind, content, description, updated_by, updated_at, version } = row
    return this.sql.transaction(async () => {
      const action = remove ? 'delete' : version === 1 ? 'create' : 'update'
      const result = remove
        ? await this.sql.run('DELETE FROM studio_variables WHERE id = ? AND version = ?', [id, version - 1])
        : version === 1
          ? await this.sql.run(
            `INSERT INTO studio_variables (id, scope, owner, name, kind, content, description, updated_by, updated_at, version)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (scope, owner, name) DO NOTHING`,
            [id, scope, owner, name, kind, content, description, updated_by, updated_at, version])
          : await this.sql.run(
            `UPDATE studio_variables SET content = ?, description = ?, updated_by = ?, updated_at = ?, version = ?
             WHERE id = ? AND version = ?`, [content, description, updated_by, updated_at, version, id, version - 1])
      if (!result.changes) return false
      await this.sql.run(
        'INSERT INTO studio_variable_audit (variable_id, version, action, actor, changed_at) VALUES (?, ?, ?, ?, ?)',
        [id, version, action, updated_by, updated_at])
      return true
    })
  }
}
