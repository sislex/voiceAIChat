import type { TtsRunResource, TtsSynthesisRequest } from '@voicechat/voice-contracts/tts'
import type { TtsVoiceInfo } from '@voicechat/shared'
export interface TtsClient {
 health?():Promise<{ok:boolean}>
 create(request:TtsSynthesisRequest):Promise<TtsRunResource>
 status(runId:string):Promise<TtsRunResource>
 /** `compressed` asks the runner for AAC (`?format=m4a`); runners without an encoder still answer with WAV. */
 audio(runId:string,options?:{compressed?:boolean}):Promise<ArrayBuffer>
 cancel(runId:string):Promise<void>
 listVoices():Promise<TtsVoiceInfo[]>
 deleteVoice?(voiceId:string):Promise<void>
}
