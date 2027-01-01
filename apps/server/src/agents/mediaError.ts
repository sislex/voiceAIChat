import { CAMERA_STAGES, CAMERA_BROWSER_ERRORS, isMediaErrorCode, type CameraDiagnostics, type RemoteMediaErrorCode } from '@voicechat/shared'

export class MediaFailure extends Error {
  readonly diagnostics: CameraDiagnostics = {}

  constructor(code: RemoteMediaErrorCode, stage?: unknown, browserError?: unknown) {
    super(code)
    const validStage = CAMERA_STAGES.find(value => value === stage)
    const validName = CAMERA_BROWSER_ERRORS.find(value => value === browserError)
    if (validStage) this.diagnostics.stage = validStage
    if (validName) this.diagnostics.browserError = validName
  }

  static fromAgent(frame: { error: unknown; code?: unknown; stage?: unknown; browserError?: unknown }, snapshot: boolean) {
    if (typeof frame.error !== 'string' || !isMediaErrorCode(frame.code)) return new MediaFailure('media_failed')
    if (!snapshot) return new MediaFailure(frame.code)
    // Agent 0.35.8 appends both fields to a private message. Never retain the prefix.
    const suffix = /; stage=([a-z_]{1,32}); browserError=([A-Za-z]{1,32})$/.exec(frame.error)
    return new MediaFailure(frame.code, frame.stage ?? suffix?.[1], frame.browserError ?? suffix?.[2])
  }

  auditMessage() {
    const { stage, browserError } = this.diagnostics
    return this.message + (stage ? ' stage=' + stage : '') + (browserError ? ' browserError=' + browserError : '')
  }
}
