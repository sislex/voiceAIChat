import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { sharedModeAvailable, type StudioVariable, type StudioVariableScope } from '@voicechat/shared'
import type { VoiceChatDb } from '../db/database.js'
import type { StoredVariable } from '../db/repos/studioVariables.js'
import { sharedModeViewer } from '../sharedModes/access.js'

type Binding = Pick<StoredVariable, 'scope' | 'owner' | 'name'>
const aad = ({ scope, owner, name }: Binding) => Buffer.from(`${scope}:${owner}:${name}`)

export function studioSecretKey() {
  const key = process.env.VC_STUDIO_SECRET_KEY
  return key && /^[0-9a-f]{64}$/i.test(key) ? Buffer.from(key, 'hex') : null
}

export function encryptStudioSecret(binding: Binding, value: string, key: Buffer) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(aad(binding))
  const data = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()])
  return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64url')
}

// Server-side masking and tool execution only. The resolver returns ciphertext.
export function decryptStudioSecret(binding: Binding, ciphertext: string) {
  const key = studioSecretKey()
  if (!key) throw new Error('Studio secret key unavailable')
  const data = Buffer.from(ciphertext, 'base64url')
  const cipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12), { authTagLength: 16 })
  cipher.setAAD(aad(binding))
  cipher.setAuthTag(data.subarray(12, 28))
  return Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]).toString('utf8')
}

export function describeVariable(row: StoredVariable): StudioVariable {
  const { id, scope, owner, name, description, updated_by, updated_at, version } = row
  return {
    id, scope, name, description, updatedBy: updated_by, updatedAt: updated_at, version,
    hasValue: !!row.content,
    ...(scope === 'project' ? { projectId: owner } : scope === 'mode' ? { modeId: owner } : {}),
    ...(row.kind === 'variable' ? { kind: 'variable', value: row.content } : { kind: 'secret' })
  }
}

export type Resolved = Binding & { description: string } & (
  { kind: 'variable', value: string } | { kind: 'secret', ciphertext: string }
)

export class StudioVariables {
  constructor(private readonly db: VoiceChatDb) {}

  async allowed(userId: string, scope: StudioVariableScope, owner: string, writer?: { admin: boolean }) {
    switch (scope) {
      case 'system': return !writer || writer.admin
      case 'personal': return userId === owner
      case 'project': return await this.db.projects.isActiveProjectMember(userId, owner)
        && (!writer || await this.db.projects.isProjectOwner(userId, owner))
      case 'mode': {
        const mode = await this.db.settings.getSharedMode(owner)
        if (!mode) return false
        if (writer) return writer.admin || mode.createdBy === userId
        return sharedModeAvailable(mode, await sharedModeViewer(this.db, userId))
      }
    }
  }

  async resolveStudioVariables(userId: string, context: { projectId?: string | null, sharedModeId?: string | null }) {
    const result = new Map<string, Resolved>()
    const scopes: [StudioVariableScope, string | undefined | null][] = [
      ['system', 'system'], ['personal', userId], ['project', context.projectId], ['mode', context.sharedModeId]
    ]
    for (const [scope, owner] of scopes) {
      if (!owner || !await this.allowed(userId, scope, owner)) continue
      for (const row of await this.db.studioVariables.list(scope, owner)) {
        const binding = { scope, owner, name: row.name, description: row.description }
        result.set(row.name, row.kind === 'secret'
          ? { ...binding, kind: 'secret', ciphertext: row.content }
          : { ...binding, kind: 'variable', value: row.content })
      }
    }
    return result
  }
}
