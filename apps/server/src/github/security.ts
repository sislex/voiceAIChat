import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'
import type { GithubErrorCode } from '@voicechat/shared'

export class GithubError extends Error {
  constructor(public readonly code: GithubErrorCode, public readonly statusCode = 409, githubStatus?: number) {
    super(githubStatus === undefined ? code : `${code} (GitHub HTTP ${githubStatus})`)
  }
}
/** Include exact opaque secrets as well as common GitHub token and URL shapes. */
export function maskGithubSecrets(value: string, secrets: string[] = []): string {
  let safe = value
  for (const secret of secrets.filter(Boolean)) {
    for (const form of [secret, encodeURIComponent(secret), Buffer.from('x-access-token:' + secret).toString('base64')])
      safe = safe.split(form).join('[REDACTED]')
  }
  return safe.replace(/(?:gh[pousr]_[A-Za-z0-9_]+|github_pat_[A-Za-z0-9_]+)/g, '[REDACTED]')
    .replace(/(https?:\/\/)[^\s/@]+:[^\s/@]+@/g, '$1[REDACTED]@')
}
export class GithubCipher {
  private readonly key?: Buffer
  constructor(secret?: string) {
    if (secret) this.key = createHash('sha256').update('sislexa:github:v1:').update(secret).digest()
  }
  private requireKey(): Buffer {
    if (!this.key) throw new GithubError('github_own_unavailable', 503)
    return this.key
  }
  encrypt(token: string, subject: string): string {
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', this.requireKey(), iv)
    cipher.setAAD(Buffer.from(subject))
    const data = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()])
    return ['v1', iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), data.toString('base64url')].join('.')
  }
  decrypt(value: string, subject: string): string {
    const key = this.requireKey()
    try {
      const [version, iv, tag, data] = value.split('.')
      if (version !== 'v1' || !iv || !tag || !data) throw Error()
      const cipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'))
      cipher.setAAD(Buffer.from(subject))
      cipher.setAuthTag(Buffer.from(tag, 'base64url'))
      return Buffer.concat([cipher.update(Buffer.from(data, 'base64url')), cipher.final()]).toString('utf8')
    } catch { throw new GithubError('github_token_invalid') }
  }
}
