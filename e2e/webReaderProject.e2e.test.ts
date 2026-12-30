// Полная цепочка: App → WebReaderFrame → Recorder → proxy → собственное App.
// БД/учётная запись и порт принадлежат тесту, реальные пользовательские данные не нужны.
import { spawn, type ChildProcess } from 'node:child_process'
import { createServer } from 'node:net'
import { mkdtemp, rm, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { chromium, type Browser, type Page } from 'playwright'

const ROOT = resolve(__dirname, '..')
const PASSWORD = 'reader-project-fixture-only'
let server: ChildProcess | undefined
let readerServer: ChildProcess | undefined
let browser: Browser | undefined
let page: Page
let dataDir = ''
let base = ''

describe.each(['embedded', 'remote'] as const)('Reader %s: вход на собственную страницу проекта', (readerMode) => {
  beforeAll(async () => {
    dataDir = await mkdtemp(join(tmpdir(), 'vc-reader-project-'))
    const reservation = createServer()
    await new Promise<void>(resolve => reservation.listen(0, '127.0.0.1', resolve))
    const address = reservation.address()
    if (!address || typeof address === 'string') throw new Error('Не найден порт')
    const port = address.port
    await new Promise<void>(resolve => reservation.close(() => resolve()))
    base = `http://127.0.0.1:${port}`
    const readerReservation = createServer()
    await new Promise<void>(resolve => readerReservation.listen(0, '127.0.0.1', resolve))
    const readerPort = (readerReservation.address() as {port:number}).port
    await new Promise<void>(resolve => readerReservation.close(() => resolve()))
    if (readerMode === 'remote') {
      readerServer = spawn(process.execPath, ['--import','tsx','--input-type=module','-e',"await import('@sislexa/web-reader/start')"], {
        cwd: ROOT,
        env: { ...process.env, HOST:'127.0.0.1', PORT:String(readerPort), VC_CORE_URL:base, VC_INTERNAL_TOKEN:PASSWORD, VC_MCP_SECRET:PASSWORD, VC_DB_URL:'' }, stdio:'ignore'
      })
      await vi.waitFor(async () => { expect(readerServer?.exitCode).toBeNull(); expect((await fetch(`http://127.0.0.1:${readerPort}/v1/health`)).ok).toBe(true) }, {timeout:30_000,interval:200})
    }
    server = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], {
      cwd: join(ROOT, 'apps/server'),
      env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', VC_DATA_DIR: dataDir,
        VC_WEB_DIR: join(ROOT, 'node_modules/@sislexa/core-ui/web'),
        VC_ADMIN_PASSWORD: PASSWORD, VC_INTERNAL_TOKEN:PASSWORD, VC_MCP_SECRET:PASSWORD, VC_READER_MODE:readerMode, VC_READER_URL:`http://127.0.0.1:${readerPort}`, VC_BROWSER_HOST_ALIASES: '' },
      stdio: 'ignore'
    })
    await vi.waitFor(async () => {
      expect(server?.exitCode).toBeNull()
      expect((await fetch(base + '/api/health')).ok).toBe(true)
    }, { timeout: 30_000, interval: 200 })
    const login = await fetch(base + '/api/session/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'admin', password: PASSWORD }) })
    expect(login.ok).toBe(true)
    const { token } = await login.json() as { token: string }
    const api = async (path: string, method: string, body: unknown) => {
      const response = await fetch(base + path, { method, headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify(body) })
      expect(response.ok).toBe(true)
      return response.json()
    }
    await api('/api/settings', 'PUT', { onboarded: true, theme: 'green' })
    const conversation = await api('/api/conversations', 'POST', { title: 'Reader project QA', assistantKind: 'web-recorder' })
    const id = conversation.id ?? conversation.conversation.id
    await api(`/api/conversations/${id}/preview-url`, 'POST', { previewUrl: 'https://app.internal/#/machines' })
    browser = await chromium.launch()
    page = await browser.newPage({ viewport: { width: 1440, height: 1000 } })
    // Returning-user fixture; first entry is covered by TC9.
    await page.addInitScript(() => localStorage.setItem('vc:shell:admin:tour', 'true'))
    page.setDefaultTimeout(10_000)
    await page.addInitScript(token => localStorage.setItem('vc.session.token', token), token)
    await page.goto(`${base}/#/web-reader/${id}`)
  })
  afterAll(async () => {
    await browser?.close()
    if (readerServer && readerServer.exitCode === null) {
      const closed = new Promise<void>(resolve => readerServer!.once('exit', () => resolve()))
      readerServer.kill('SIGTERM'); await closed
    }
    if (server && server.exitCode === null) {
      const closed = new Promise<void>(resolve => server!.once('exit', () => resolve()))
      server.kill('SIGTERM'); await closed
    }
    if (dataDir) await rm(dataDir, { recursive: true, force: true })
  })
  it('форма входа работает при cookie-сессии внешнего Reader и открывает deep link', async () => {
    const recorder = page.frameLocator('iframe[title="Web Reader"]')
    await recorder.getByRole('textbox', { name: 'Адрес превью' }).waitFor()
    const site = recorder.frameLocator('iframe[title="Предпросмотр сайта"]')
    // Внутри превью поднимается всё наше приложение, а не простая страница: первый экран приходит
    // заметно позже обычного таймаута локатора, и под нагрузкой тест падал именно на этом ожидании.
    await site.getByRole('textbox', { name: 'Логин или почта', exact: true }).waitFor({ timeout: 30_000 })
    await site.getByRole('textbox', { name: 'Логин или почта', exact: true }).fill('admin')
    await site.getByLabel('Пароль', { exact: true }).fill(PASSWORD)
    await site.getByRole('button', { name: 'Войти', exact: true }).click()
    await site.getByRole('button', { name: 'Добавить машину', exact: true }).waitFor()
    const tourSkip = site.getByRole('button', { name: 'Пропустить знакомство', exact: true })
    if (await tourSkip.count()) await tourSkip.click()
    expect(await site.getByRole('button', { name: 'Войти', exact: true }).count()).toBe(0)
    const originTime = await site.locator('html').evaluate(() => performance.timeOrigin)
    const saved = page.waitForResponse(response => response.url().startsWith(base + '/api/conversations/') && response.url().endsWith('/preview-url') && response.request().method() === 'POST')
    // Machines is a standalone workspace without a close button (Core UI 1.5.42);
    // an in-app hash navigation exercises the same preview-url persistence.
    await site.locator('html').evaluate(() => { window.location.hash = '#/' })
    expect((await saved).ok()).toBe(true)
    await expect.poll(() => recorder.getByRole('textbox', { name: 'Адрес превью' }).inputValue()).toBe('https://app.internal/#/')
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
    expect(await site.locator('html').evaluate(() => performance.timeOrigin)).toBe(originTime)
    if (process.env.VC_VISUAL_ARTIFACTS) {
      await mkdir(process.env.VC_VISUAL_ARTIFACTS, { recursive: true })
      await page.screenshot({ path: join(process.env.VC_VISUAL_ARTIFACTS, `reader-project-${readerMode}-login.png`) })
    }
  })
})
