import type { SttRunnerEvent, SttRunnerHealth } from '@voicechat/voice-contracts/stt'
import type { WhisperModel, WhisperModelInfo } from '@voicechat/shared'
export type SttClientEvent = SttRunnerEvent | { t: 'error'; runId: string; code: 'runner_unavailable'; message: string; retryable: true }
export interface SttRun {
  write(pcm: Int16Array): void
  end(): void
  cancel(): void
}
export interface SttClient {
  health(): Promise<SttRunnerHealth>
  models(): Promise<WhisperModelInfo[]>
  deleteModel(model: WhisperModel): Promise<void>
  downloadModel(model: WhisperModel, onProgress: (percent: number) => void): Promise<void>
  start(input: { runId: string; model: WhisperModel; language: string; diarization: boolean }, onEvent: (event: SttClientEvent) => void): SttRun
}
