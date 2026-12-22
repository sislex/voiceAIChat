import { TTS_RUNNER, isTtsRunResource, ttsRunAudioPath, ttsRunPath, type TtsRunResource, type TtsSynthesisRequest } from '@voicechat/voice-contracts/tts'
import { type TtsVoiceInfo } from '@voicechat/shared'
import type { TtsClient } from './types.js'
export interface RemoteTtsClientOptions {baseUrl:string;token:string;pollMs?:number;timeoutMs?:number;fetch?:typeof fetch}
export class TtsRunnerUnavailableError extends Error {
 readonly code = 'runner_unavailable'
 readonly retryable = true
 constructor() { super('Озвучка пока недоступна') }
}
export class RemoteTtsClient implements TtsClient {
 private readonly fetchImpl:typeof fetch;private readonly pollMs:number
 constructor(private readonly opts:RemoteTtsClientOptions){this.fetchImpl=opts.fetch??fetch;this.pollMs=opts.pollMs??25}
 private async call(path:string,init:RequestInit={}):Promise<Response>{
  try {
   const res = await this.fetchImpl(new URL(path.replace(/^\/+/, ''),this.opts.baseUrl.replace(/\/+$/, '') + '/'),{...init,headers:{authorization:`Bearer ${this.opts.token}`,...init.headers},signal:AbortSignal.timeout(Math.min(this.opts.timeoutMs??3000,3000))})
   if(res.status>=500)throw new TtsRunnerUnavailableError()
   const body = await res.arrayBuffer()
   return new Response(res.status===204?null:body,{status:res.status,headers:res.headers})
  } catch { throw new TtsRunnerUnavailableError() }
 }
 async health():Promise<{ok:boolean}>{const res=await this.call(TTS_RUNNER.health);if(!res.ok)return {ok:false};const value:unknown=await res.json();return {ok:Boolean(value && typeof value==='object' && 'ok' in value && value.ok===true)}}
 async create(request:TtsSynthesisRequest):Promise<TtsRunResource>{const res=await this.call(TTS_RUNNER.runs,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(request)});const json:unknown=await res.json();if(!res.ok||!isTtsRunResource(json))throw new Error(`TTS create failed: ${res.status}`);return json}
 async status(id:string,waitMs=0):Promise<TtsRunResource>{const res=await this.call(waitMs?`${ttsRunPath(id)}?waitMs=${waitMs}`:ttsRunPath(id));const json:unknown=await res.json();if(!res.ok||!isTtsRunResource(json))throw new Error(`TTS status failed: ${res.status}`);return json}
 /** Long poll (`?waitMs`): the runner answers when the run ends, so slow links do not pay a round trip per poll. Older runners ignore it. */
 async wait(id:string):Promise<TtsRunResource>{for(;;){const run=await this.status(id,1500);if(run.status==='succeeded')return run;if(run.status==='failed'||run.status==='cancelled')throw new Error(run.error?.message??run.status);await new Promise(r=>setTimeout(r,this.pollMs))}}
 async audio(id:string,options?:{compressed?:boolean}):Promise<ArrayBuffer>{await this.wait(id);const res=await this.call(options?.compressed?`${ttsRunAudioPath(id)}?format=m4a`:ttsRunAudioPath(id));if(!res.ok)throw new Error(`TTS audio failed: ${res.status}`);return res.arrayBuffer()}
 async cancel(id:string):Promise<void>{await this.call(ttsRunPath(id),{method:'DELETE'}).catch(()=>undefined)}
 async listVoices():Promise<TtsVoiceInfo[]>{const res=await this.call(TTS_RUNNER.voices);if(!res.ok)return [];const value:unknown=await res.json();return Array.isArray(value)?value.filter((v):v is TtsVoiceInfo=>Boolean(v)&&typeof v==='object'&&typeof (v as TtsVoiceInfo).id==='string'&&typeof (v as TtsVoiceInfo).label==='string'):[]}
 async deleteVoice(id:string):Promise<void>{const res=await this.call(`${TTS_RUNNER.voices}/${encodeURIComponent(id)}`,{method:'DELETE'});if(!res.ok)throw new Error(`TTS voice delete failed: ${res.status}`)}
}
