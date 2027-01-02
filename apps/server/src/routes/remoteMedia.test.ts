import { FakeTtsClient } from '../tts/client/fakeTtsClient.js'
import Fastify from 'fastify'
import { beforeEach, expect, it, vi } from 'vitest'
import { signToken } from '@sislexa/identity/server/users/accounts'
import { REST, MEDIA_OFF, MEDIA_PLAY_BYTES, type RemoteMediaPolicy } from '@voicechat/shared'
import { registerRemoteBashMcp, RemoteFileBroker } from '../mcp/remoteBashMcp.js'
import { setupRestHarness } from './restHarness.js'

const h = setupRestHarness()
let id: string
const image = { mimeType: 'image/jpeg' as const, data: Buffer.from('sample').toString('base64'), width: 3, height: 2 }
const frames: Record<string, unknown>[] = []
const headers = (name: string) => ({ authorization: 'Bearer ' + signToken({ name, role: 'developer' }, h.SECRET) })
const post = (url: string, payload: object, user = 'owner') =>
  h.inj({ method: 'POST', url, payload, headers: user === 'admin' ? {} : headers(user) })
const policy = (remoteMedia: RemoteMediaPolicy, user?: string) => post(REST.agentPolicy(id), { policy: { remoteMedia } }, user)
const all = { camera: true, microphone: true, speaker: true }
const action = (name: string, args = {}, user?: string) => post(REST.agentMedia(id, name), args, user)
const audio = { mimeType: 'audio/wav', data: image.data }
const devices = {
  cameras: [{ id: 'one', label: 'Camera' }], microphones: [], speakers: [],
  permissions: { camera: 'granted', microphone: 'missing' }, hints: [{ permission: 'microphone', text: 'Grant access' }]
}
const results: Record<string, unknown> = {
  'media.devices': devices, 'media.snapshot': image, 'media.record': { ...audio, durationMs: 1000 },
  'media.play': { ok: true }, 'media.stop': { ok: true }
}
let override: object | undefined
const clip = { mimeType: 'video/webm', data: image.data, durationMs: 1000, width: 640, height: 480 }

beforeEach(async () => {
  override = undefined
  frames.length = 0
  for (const name of ['owner', 'other']) await h.db.identity.createUser(name, '', 'developer')
  id = (await h.db.machines.createAgent('owner', 'Test')).id
  h.agentRegistry.register(id, 'Test', {
    close() {},
    send(data) {
      const frame = JSON.parse(data)
      frames.push(frame)
      if (!frame.requestId) return
      void h.agentRegistry.handleMessage(id, {
        t: 'media.result', requestId: frame.requestId, ...(override ?? { ok: true, result: results[frame.t] })
      } as import('@voicechat/shared').RemoteMediaResponse)
    }
  }, undefined, undefined, undefined, undefined, { mediaRecordVideo: true })
})

it('checks camera and optional microphone, validates and journals binary video', async () => {
  const video = (args = {}, user?: string) => action('recordVideo', { seconds: 1, ...args }, user)
  await policy({ ...MEDIA_OFF, microphone: true })
  expect((await video({ audio: false })).statusCode).toBe(403)
  await policy({ ...MEDIA_OFF, camera: true })
  expect((await video()).statusCode).toBe(403)
  expect((await video({ audio: true })).statusCode).toBe(403)
  expect((await video({ audio: false }, 'other')).statusCode).toBe(403)
  expect(frames.some(frame => frame.requestId)).toBe(false)
  override = { ok: true, result: clip }
  const silent = await video({ audio: false })
  expect(silent.headers['content-type']).toBe('video/webm')
  expect(silent.rawPayload).toEqual(Buffer.from('sample'))
  expect(frames.at(-1)).toMatchObject({ t: 'media.recordVideo', audio: false })
  await policy(all)
  for (const bad of [{ seconds: 31 }, { seconds: 0 }, { audio: 0 }, { maxWidth: 1281 }, { maxHeight: 721 }]) {
    expect((await video(bad)).statusCode).toBe(400)
  }
  override = { ok: true, result: { ...clip, mimeType: 'video/mp4', warning: 'camera_unchanged_frames' } }
  const response = await video({ seconds: 30 }, 'admin')
  expect(response.headers['content-type']).toBe('video/mp4')
  expect(frames.at(-1)).toMatchObject({ t: 'media.recordVideo', seconds: 30, audio: true })
  override = { ok: true, result: image }
  expect((await video()).statusCode).toBe(502)
  const log = await h.db.machines.listMachineCommands(id)
  expect(log).toContainEqual(expect.objectContaining({ command: 'media.recordVideo', userId: 'admin', exitCode: 0, outputExcerpt: 'camera_unchanged_frames' }))
  expect(JSON.stringify(log)).not.toContain(image.data)
})

it('journals only the field and issue code for an MP4 result with codec parameters', async () => {
  await policy(all)
  const mimeType = 'video/mp4;codecs="avc1.640028,mp4a.40.2"'
  override = { ok: true, result: { ...clip, mimeType } }
  const response = await action('recordVideo', { seconds: 1 })
  expect(response.statusCode).toBe(502)
  expect(response.json()).toEqual({ error: 'media_failed', code: 'media_failed' })
  const log = await h.db.machines.listMachineCommands(id)
  expect(log.find(row => row.command === 'media.recordVideo')?.error)
    .toBe('media_failed field=mimeType issue=invalid_value')
  expect(JSON.stringify(log)).not.toContain('avc1')
  expect(JSON.stringify(log)).not.toContain(clip.data)
})

it('revokes pending video with sound and never dispatches video to legacy agents', async () => {
  await policy(all)
  h.agentRegistry.unregister(id)
  const send = vi.fn()
  const current = (await h.db.machines.machinePolicy(id))!.policy
  h.agentRegistry.register(id, 'Test', { send, close() {} }, current, undefined, undefined, undefined, { mediaRecordVideo: true })
  const pending = h.agentRegistry.remoteMedia(id, { t: 'media.recordVideo', seconds: 2 })
  const rejected = expect(pending).rejects.toThrow('media_forbidden')
  await policy({ ...all, microphone: false })
  await rejected
  h.agentRegistry.unregister(id)
  h.agentRegistry.register(id, 'Test', { send, close() {} }, current)
  send.mockClear()
  expect((await action('recordVideo', { audio: false, seconds: 2 })).json().code).toBe('video_unsupported')
  expect(send).not.toHaveBeenCalled()
})

it.each(['camera', 'microphone', 'speaker'])('allows stop with only %s enabled', async grant => {
  await policy({ ...MEDIA_OFF, [grant]: true })
  expect((await action('stop')).json()).toEqual({ ok: true })
  expect(frames.at(-1)).toMatchObject({ t: 'media.stop' })
})

it('requires explicit per-device grants and limits policy edits to owner and admin', async () => {
  expect((await h.db.machines.machinePolicy(id))?.policy.remoteMedia).toEqual(MEDIA_OFF)
  expect((await action('stop')).statusCode).toBe(403)
  expect((await action('snapshot', {}, 'admin')).statusCode).toBe(403)
  expect((await policy(all, 'other')).statusCode).toBe(404)
  expect((await post(REST.agentPolicy(id), { policy: { remoteMedia: { camera: true } } })).statusCode).toBe(400)
  expect((await post(REST.agentPolicy(id), { policy: { remoteMedia: all, allowWrite: true } }, 'admin')).statusCode).toBe(404)
  expect((await policy({ ...MEDIA_OFF, camera: true }, 'admin')).statusCode).toBe(200)
  expect(frames).toContainEqual(expect.objectContaining({ t: 'agent.policy', remoteMediaNotice: 'Sislexa использует камеру' }))
  expect((await action('snapshot', {}, 'other')).statusCode).toBe(403)
  expect((await action('record', { seconds: 1 })).statusCode).toBe(403)
  expect((await action('play', audio)).statusCode).toBe(403)
  expect(frames.some(frame => frame.requestId)).toBe(false)
  const response = await action('snapshot', { cameraId: 'one' })
  expect(response.headers['content-type']).toBe('image/jpeg')
  expect(response.rawPayload).toEqual(Buffer.from('sample'))
  expect(response.headers['x-media-warning']).toBeUndefined()
  expect(frames.at(-1)).toMatchObject({ t: 'media.snapshot', cameraId: 'one', format: 'jpeg' })
})

it.each([
  ['camera_unchanged_frames', 'camera_unchanged_frames'],
  ['private\r\nunknown', undefined],
  [undefined, undefined]
])('keeps the JPEG and journals only known snapshot warnings (%s)', async (warning, expected) => {
  await policy(all)
  override = { ok: true, result: warning ? { ...image, warning } : image }
  const response = await action('snapshot')
  expect(response.statusCode).toBe(200)
  expect(response.headers['x-media-warning']).toBe(expected)
  const blob = await new Response(response.rawPayload, { headers: { 'Content-Type': String(response.headers['content-type']) } }).blob()
  expect(blob.type).toBe('image/jpeg')
  expect(Buffer.from(await blob.arrayBuffer())).toEqual(Buffer.from('sample'))
  expect(await h.db.machines.listMachineCommands(id)).toContainEqual(expect.objectContaining({
    command: 'media.snapshot', exitCode: 0, error: null, outputExcerpt: expected ?? ''
  }))
})

it('validates media requests and returns binary recordings and JSON acknowledgements', async () => {
  await policy(all)
  expect((await h.inj({ method: 'GET', url: REST.agentMediaDevices(id) })).json()).toEqual(devices)
  for (const seconds of [0, 31, 1.5]) expect((await action('record', { seconds })).statusCode).toBe(400)
  const response = await action('record', { seconds: 30 }, 'admin')
  expect(response.headers['content-type']).toBe(audio.mimeType)
  expect(response.rawPayload).toEqual(Buffer.from('sample'))
  expect((await action('play', image)).statusCode).toBe(400)
  expect((await action('play', { ...audio, data: '!!!!' })).statusCode).toBe(400)
  const play = (size: number) => action('play', { ...audio, data: Buffer.alloc(size).toString('base64') })
  expect((await play(MEDIA_PLAY_BYTES + 1)).statusCode).toBe(400)
  expect((await play(MEDIA_PLAY_BYTES)).json()).toEqual({ ok: true })
  // Browser MediaRecorder reports codec parameters; the agent receives the bare MIME type.
  expect((await action('play', { ...audio, mimeType: 'audio/webm;codecs=opus' })).json()).toEqual({ ok: true })
  expect(frames.at(-1)).toMatchObject({ t: 'media.play', mimeType: 'audio/webm' })
  expect((await action('play', { ...audio, mimeType: 'video/webm;codecs=vp8' })).statusCode).toBe(400)
  expect((await action('stop')).json()).toEqual({ ok: true })
  const log = await h.db.machines.listMachineCommands(id)
  expect(log).toContainEqual(expect.objectContaining({ command: 'media.record', userId: 'admin', exitCode: 0 }))
  expect(JSON.stringify(log)).not.toContain(image.data)
})

it('rejects negative and malformed media.result frames without leaking agent data', async () => {
  await policy(all)
  for (override of [{ ok: false, error: 'private' }, { result: image }, { ok: true, result: audio }]) {
    expect((await action('snapshot')).statusCode).toBe(502)
  }
  expect(JSON.stringify(await h.db.machines.listMachineCommands(id))).not.toContain('private')
})

it.each(['permission_pending', 'permission_denied', 'device_missing', 'browser_missing', 'camera_no_frames', 'camera_unchanged_frames', 'camera_busy', 'media_failed'])('preserves %s from agent through registry and REST', async code => {
  await policy(all)
  override = {ok:false,error:'private device details',code}
  for (const response of [
    await h.inj({method:'GET',url:REST.agentMediaDevices(id)}),
    await action('snapshot'), await action('record',{seconds:1})
  ]) {
    expect(response.statusCode).toBe(502)
    expect(response.json()).toEqual({error:code,code})
    expect(response.headers['cache-control']).toBe('no-store')
  }
  const log = JSON.stringify(await h.db.machines.listMachineCommands(id))
  expect(log).toContain(code)
  expect(log).not.toContain('private device details')
})

it.each([
  { frame: { error: 'private; stage=camera_open; browserError=NotReadableError' },
    expected: { stage: 'camera_open', browserError: 'NotReadableError' } },
  { frame: { stage: 'camera_open', browserError: 'TrackStartError', extra: 'private' },
    expected: { stage: 'camera_open', browserError: 'TrackStartError' } },
  { frame: { stage: 'private', browserError: 'NotReadableError\nprivate' }, expected: {} },
  { frame: { stage: ['camera_open'], browserError: { name: 'private' } }, expected: {} },
  { frame: { error: 'private; stage=private; browserError=PrivateError' }, expected: {} },
  { frame: { error: 'private; stage=camera_open; browserError=NotReadableError private' }, expected: {} }
])('filters snapshot diagnostics from media.result %#', async ({ frame, expected }) => {
  await policy(all)
  override = { ok: false, code: 'camera_busy', error: 'private', ...frame }
  const response = await action('snapshot')
  expect(response.statusCode).toBe(502)
  expect(response.json()).toEqual({ error: 'camera_busy', code: 'camera_busy', ...expected })
  const log = await h.db.machines.listMachineCommands(id)
  const details = Object.entries(expected).map(([key, value]) => ' ' + key + '=' + value).join('')
  expect(log.find(row => row.command === 'media.snapshot')?.error).toBe('camera_busy' + details)
  expect(JSON.stringify(log)).not.toContain('private')
})

it('only accepts camera diagnostics on snapshot failures with a known code', async () => {
  await policy(all)
  const frame = { ok: false, error: 'private; stage=frame_read; browserError=TimeoutError' }
  const failure = { error: 'media_failed', code: 'media_failed' }
  override = { ...frame, code: 'media_failed' }
  expect((await action('snapshot')).json()).toEqual({ ...failure, stage: 'frame_read', browserError: 'TimeoutError' })
  expect((await action('record', { seconds: 1 })).json()).toEqual(failure)
  for (const code of [undefined, 'private', '__proto__']) {
    override = { ...frame, code }
    expect((await action('snapshot')).json()).toEqual(failure)
  }
  expect(JSON.stringify(await h.db.machines.listMachineCommands(id))).not.toContain('private')
})

it('masks unknown error codes and preserves partial-device hints', async () => {
  await policy(all)
  override = {ok:false,error:'private',code:'private_code'}
  expect((await action('snapshot')).json()).toEqual({error:'media_failed',code:'media_failed'})
  const result = {...devices,hints:[{permission:'microphone',text:'Allow Chrome/Edge',code:'permission_denied',
    settingsUrl:'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone'}]}
  override = {ok:true,result}
  expect((await h.inj({method:'GET',url:REST.agentMediaDevices(id)})).json()).toEqual(result)
})

it('ignores another machine and cancels pending capture on revocation', async () => {
  await policy(all)
  const send = vi.fn()
  h.agentRegistry.unregister(id)
  h.agentRegistry.register(id, 'Test', { send, close() {} }, (await h.db.machines.machinePolicy(id))!.policy)
  const pending = h.agentRegistry.remoteMedia(id, { t: 'media.snapshot', format: 'jpeg' })
  const { requestId } = JSON.parse(send.mock.calls.at(-1)![0])
  await h.agentRegistry.handleMessage('other', { t: 'media.result', requestId, ok: true, result: image })
  const rejected = expect(pending).rejects.toThrow('media_forbidden')
  await policy(MEDIA_OFF)
  await rejected
})

it('binds MCP tools to the selected machine and live turn, returning image content', async () => {
  const app = Fastify()
  const ttsClient = new FakeTtsClient()
  const chat = await h.db.chat.createConversation('owner', 'Media')
  const broker = new RemoteFileBroker()
  const bind = (userId: string) => broker.register('token', [], { userId, conversationId: chat.id, screenAgentId: id })
  bind('owner')
  registerRemoteBashMcp(app, h.agentRegistry, 'secret', undefined, undefined, undefined, undefined,
    undefined, undefined, undefined, { db: h.db, ttsClient, scope: token => broker.scope(token) })
  async function rpc(method: string, params = {}, extra = '') {
    const response = await app.inject({
      method: 'POST', url: '/mcp/remote-bash?k=secret&files=token&conv=' + chat.id + '&agent=' + id + extra,
      headers: { accept: 'application/json, text/event-stream' },
      payload: { jsonrpc: '2.0', id: 1, method, params }
    })
    return response.json().result
  }
  const names = async (extra = '') => (await rpc('tools/list', {}, extra)).tools
    .map((tool: { name: string }) => tool.name).filter((name: string) => name.startsWith('machine_'))
  try {
    expect(await names()).toEqual([])
    await policy(all)
    expect(await names()).toEqual(['machine_camera_snapshot', 'machine_microphone_record', 'machine_speaker_say'])
    expect(await names('&ro=1')).not.toContain('machine_speaker_say')
    const call = (name: string, args = {}) => rpc('tools/call', { name, arguments: args })
    expect((await call('machine_camera_snapshot')).content).toEqual([{ type: 'image', data: image.data, mimeType: image.mimeType }])
    override = { ok: true, result: { ...image, warning: 'camera_unchanged_frames' } }
    expect((await call('machine_camera_snapshot')).content).toEqual([
      { type: 'image', data: image.data, mimeType: image.mimeType },
      { type: 'text', text: expect.stringMatching(/один и тот же кадр.*шторка.*клавишей/) }
    ])
    override = undefined
    expect((await call('machine_microphone_record', { seconds: 1 })).content).toEqual([{ type: 'audio', ...audio }])
    await call('machine_speaker_say', audio)
    expect(frames.at(-1)).toMatchObject({ t: 'media.play', ...audio })
    expect((await h.db.machines.listMachineCommands(id))[0]).toMatchObject({ source: 'chat', conversationId: chat.id })
    await call('machine_speaker_say', { text: 'Speak', voice: 'test' })
    expect(ttsClient.requests).toMatchObject([{ text: 'Speak', voice: 'test', ownerId: 'owner' }])
    expect(frames.at(-1)).toMatchObject({ t: 'media.play', mimeType: 'audio/wav', data: Buffer.alloc(44).toString('base64') })
    bind('other')
    expect(await names()).toEqual([])
    broker.unregister('token')
    expect(await names()).toEqual([])
  } finally { await app.close() }
})
