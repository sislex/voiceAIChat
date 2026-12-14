import { randomUUID } from 'node:crypto'
import Fastify from 'fastify'
import { describe, expect, it, vi } from 'vitest'
import { LocalMakeCore } from './localCore.js'
import { createMakeCoreDispatcher } from './coreRpc.js'
import type { MakeCore } from '@voicechat/make-contracts'
import { registerInternalRoutes } from '../routes/internal.js'

describe('Make window authority', () => {
  const window = { standId: 'bound', url: 'https://stand.test/', sessionId: 'reader', previousSessionId: 'previous' }
  it('checks status and restores the previous binding through RPC', async () => {
    const conversations: Record<string, { assistantKind: string; makeBrowserSessionId?: string }> = {
      make: { assistantKind: 'make', makeBrowserSessionId: 'reader' },
      reader: { assistantKind: 'playwright-reader' }, previous: { assistantKind: 'web-reader' },
    }
    const set = vi.fn(async () => {})
    const close = vi.fn(async () => {})
    const core = new LocalMakeCore({
      db: { chat: { getConversation: async (user: string, id: string) => user === 'alice' ? conversations[id] ?? null : null,
        setConversationMakeBrowserSession: set } } as never,
      standWindowStatus: async () => ({ ready: true }), closeStandWindow: close,
    })
    const dispatch = createMakeCoreDispatcher(core)
    expect(await dispatch({ method: 'standWindowStatus', args: ['alice', 'make', window] })).toEqual({ ready: true })
    await expect(dispatch({ method: 'standWindowStatus', args: ['bob', 'make', window] })).rejects.toThrow('conversation_not_found')
    await expect(core.closeStandWindow('alice', 'make', { ...window, previousSessionId: 'foreign' })).rejects.toThrow('conversation_not_found')
    expect(close).not.toHaveBeenCalled()
    await dispatch({ method: 'closeStandWindow', args: ['alice', 'make', window] })
    expect(set).toHaveBeenCalledWith('alice', 'make', 'previous')
    expect(close).toHaveBeenCalledWith(window)
    conversations.make!.makeBrowserSessionId = 'new-reader'
    await expect(core.closeStandWindow('alice', 'make', window)).rejects.toThrow('stand_window_binding_changed')
    await expect(dispatch({ method: 'standWindowStatus', args: ['alice', 'make', {}] })).rejects.toThrow('Invalid stand window arguments')
  })
})

describe('/internal/make/core project methods', () => {
  const transfer = { targetProjectId: 'p', targetRepository: 'core-ui', title: 'Button', files: ['Button.tsx'], designConversationId: 'design' }
  const componentState = { standId: 's', hostProjectId: 'p', machineId: 'agent', component: 'core', branch: 'make/test', workingCopyPath: '/core', phase: 'ready', previewUrl: null, directUrls: [],
    components: [{ component: 'make', branch: 'make/test', workingCopyPath: '/make', phase: 'ready' }] }
  const cases = [
    ['makeStand', ['alice', 'conversation', { op: 'component', action: 'attach', component: 'make', standId: 's', hostProjectId: 'p' }], componentState],
    ['makeStand', ['alice', 'conversation', { op: 'files', action: 'read', component: 'make', path: 'file.ts' }], { ...componentState, files: { action: 'read', content: 'make' } }],
    ['makeStand', ['alice', 'conversation', { op: 'git', component: 'core-ui', operation: { op: 'push' } }], { ...componentState, git: { op: 'push', output: 'done' } }],
    ['makeStand', ['alice', 'conversation', { op: 'git', component: 'make', operation: { op: 'compare', base: 'origin/dev', head: 'make/test', fetch: true } }], { ...componentState, git: { op: 'compare', ahead: 0, behind: 2, mergeBase: 'a'.repeat(40), contained: true } }],
    ['makeStand', ['alice', 'conversation', { op: 'git', component: 'core', operation: { op: 'compare', base: 'origin/dev', head: 'make/test' } }], { ...componentState, git: { op: 'compare', ahead: 1, behind: 2, mergeBase: 'a'.repeat(40), contained: false } }],
    ['projectGit', ['alice', 'p', { op: 'compare', base: 'origin/dev', head: 'HEAD', fetch: true }], { op: 'compare', ahead: 0, behind: 1, mergeBase: 'a'.repeat(40), contained: true }],
    ['listProjects', ['alice'], []],
    ['currentContext', ['alice', 'conversation'], {
      conversation: { id: 'conversation', title: 'Make project', projectId: 'p' },
      project: { id: 'p', name: 'Product', role: 'owner' },
      capabilities: { projectSettings: true, projectUsage: true, attachments: true, stands: true, standCopy: true, uiActions: true },
    }],
    ['projectUsage', ['alice', 'conversation', 'day'], {
      projectId: 'p', unit: 'day', report: { totals: { inputTokens: 12, outputTokens: 4, costUsd: 0.01 } },
    }],
    ['conversationAttachments', ['alice', 'conversation'], {
      conversationId: 'conversation', projectId: 'p',
      attachments: [{ uploadId: 'upload-1', name: 'brief.pdf', mimeType: 'application/pdf', size: 128, conversationId: 'conversation' }],
    }],
    ['userStand', ['alice', { op: 'status', machineId: 'm1', folder: '/work/stand', command: 'npm run dev', port: 5173 }], { status: 'running' }],
    ['projectStructure', ['alice', 'p'], []],
    ['projectDesign', ['alice', 'p', '.'], { tokens: [], themes: [], components: [] }],
    ['projectGit', ['alice', 'p', { op: 'push' }], { op: 'push', output: 'done' }],
    ['makeStand', ['alice', 'conversation', { op: 'status', standId: 's', hostProjectId: 'p' }], { standId: 's', hostProjectId: 'p', machineId: 'agent', component: 'core-ui', branch: 'make/test', workingCopyPath: '/work/make-worktrees/conversation', phase: 'ready', previewUrl: null, directUrls: ['http://stand.test/'] }],
    ['standPreview', ['alice', 'p', { op: 'status', subprojectPath: '.' }], { standId: 's', status: 'running', url: 'http://stand.test' }],
    ['createTransferTask', ['alice', transfer], { taskId: 't', projectId: 'p', branch: 'make/button', branchUrl: 'https://github.com/sislex/sislexa-core-ui/tree/make/button', taskUrl: '/projects/p?task=t', designUrl: '/make/design' }],
    ['standPreview', ['alice', 'p', { op: 'live_on', subprojectPath: '.', component: 'core-ui', standId: 's' }], { standId: 's', status: 'starting', url: null }],
    ['standPreview', ['alice', 'p', { op: 'live_off', subprojectPath: '.', component: 'core-ui', standId: 's' }], { standId: 's', status: 'running', url: 'http://stand.test' }]
  ] as const

  it.each(cases)('dispatches %s and preserves its result', async (method, args, result) => {
    const fn = vi.fn(async () => result)
    const token = randomUUID()
    const app = Fastify()
    registerInternalRoutes(app, { token, makeCore: { [method]: fn } as unknown as MakeCore,
      authenticate: async () => ({ ok: false, status: 401, error: 'unauthorized' }) })
    try {
      const response = await app.inject({ method: 'POST', url: '/internal/make/core', headers: { authorization: `Bearer ${token}` }, payload: { method, args } })
      expect(response.statusCode).toBe(200)
      expect(response.json()).toEqual({ result })
      expect(fn).toHaveBeenCalledWith(...args)
    } finally { await app.close() }
  })

  it.each([403, 404, 409, 503])('preserves adapter HTTP %s over RPC', async statusCode => {
    const token = randomUUID()
    const app = Fastify()
    registerInternalRoutes(app, { token, makeCore: { standPreview: async () => {
      throw Object.assign(new Error('stand_preview_unavailable'), { statusCode })
    } } as unknown as MakeCore, authenticate: async () => ({ ok: false, status: 401, error: 'unauthorized' }) })
    try {
      const response = await app.inject({ method: 'POST', url: '/internal/make/core', headers: { authorization: `Bearer ${token}` },
        payload: { method: 'standPreview', args: ['alice', 'p', { op: 'status', subprojectPath: '.' }] } })
      expect(response.statusCode).toBe(statusCode)
    } finally { await app.close() }
  })

  it('rejects unauthenticated RPC and malformed live operations', async () => {
    const fn = vi.fn()
    const token = randomUUID()
    const app = Fastify()
    registerInternalRoutes(app, { token, makeCore: { standPreview: fn } as unknown as MakeCore,
      authenticate: async () => ({ ok: false, status: 401, error: 'unauthorized' }) })
    try {
      const payload = { method: 'standPreview', args: ['alice', 'p', { op: 'live_on', component: '../secret', standId: 's', subprojectPath: '.' }] }
      expect((await app.inject({ method: 'POST', url: '/internal/make/core', payload })).statusCode).toBe(401)
      expect((await app.inject({ method: 'POST', url: '/internal/make/core', headers: { authorization: `Bearer ${token}` }, payload })).statusCode).toBe(400)
      expect(fn).not.toHaveBeenCalled()
    } finally { await app.close() }
  })
})

it('preserves and validates conversation worktree options over the Core RPC', async () => {
  const result = { standId: null, hostProjectId: null, machineId: null, component: 'core-ui', branch: null,
    workingCopyPath: null, phase: 'idle', previewUrl: null, directUrls: [], options: {
      component: 'core-ui', repository: 'sislex/sislexa-core-ui', machines: [], stands: [{
        standId: 's', hostProjectId: 'p', hostProjectName: 'Host', machineId: 'a', machineName: 'Agent',
        online: true, status: 'running', componentSource: 'base', branch: null, sha: null,
        conversationWorktree: { branch: 'make/conversation' }
      }]
    } }
  const dispatch = createMakeCoreDispatcher({ makeStand: async () => result } as unknown as MakeCore)
  const request = { method: 'makeStand', args: ['alice', 'conversation', { op: 'options' }] }
  expect(await dispatch(request)).toEqual(result)
  result.options.stands[0]!.conversationWorktree.branch = ''
  await expect(dispatch(request)).rejects.toThrow()
})
