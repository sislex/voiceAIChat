import { describe, expect, it } from 'vitest'
import { createLocalPlaywrightReaderCore } from './localCore.js'

describe('выбор исполнителя модели по разговору Web Reader', () => {
  const make = (conversation: unknown, standWindow?: (user: string, session: string) => Promise<{ url: string } | null>) => createLocalPlaywrightReaderCore({ standWindow, db: { chat: { getConversation: async () => conversation }, identity: { getUser: async () => ({name:'alice',blocked:false}), getAccountAccess: async () => ({capabilities:['playwright-reader.use']}) } } as never, issuePreviewRunKey: async () => 'fixture', logBrowserShot: async () => undefined })
  it('carries authorized window intent but never resolves it for a foreign conversation', async () => {
    let calls = 0
    const window = async () => { calls++; return { url: 'https://stand.test/' } }
    expect(await make({ assistantKind: 'playwright-reader' }, window).modelTarget('alice', 'reader')).toMatchObject({
      sessionId: 'reader', window: { url: 'https://stand.test/' },
    })
    expect(await make(null, window).modelTarget('alice', 'foreign')).toBeNull()
    expect(calls).toBe(1)
  })
  it('полный браузер маршрутизируется в сессию этого же разговора', async () => {
    const core = make({ assistantKind:'web-recorder',previewEngine:'chromium' });expect(await core.modelTarget('alice','c')).toMatchObject({sessionId:'c',conversationKey:'c'});expect(await core.conversation('alice','c')).toEqual({assistantKind:'web-recorder',previewEngine:'chromium'})
  })
  it('быстрый режим сохраняет iframe relay', async () => { expect(await make({assistantKind:'web-recorder',previewEngine:'proxy'}).modelTarget('alice','c')).toBeNull() })
  it('чужой/удалённый разговор не получает native target', async () => { expect(await make(null).modelTarget('alice','c')).toBeNull() })
})
