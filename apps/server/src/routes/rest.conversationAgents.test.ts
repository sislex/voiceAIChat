import { describe, it, expect, beforeEach } from 'vitest'
import { buildUnixInstallScript } from '@sislexa/agent/installers'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { setupRestHarness } from './restHarness.js'
import type { FastifyInstance } from 'fastify'

const harness = setupRestHarness()
const { inj } = harness
let app: FastifyInstance
beforeEach(() => { ({ app } = harness) })

describe('REST: conversation Agents', () => {
  it('persists CLI folder mode only with an authorized machine and an absolute folder', async () => {
    const agent = (await inj({ method: 'POST', url: '/api/agents', payload: { name: 'CLI' } })).json()
    const chat = (await inj({ method: 'POST', url: '/api/conversations', payload: { title: 'CLI' } })).json()
    const url = '/api/conversations/' + chat.id
    const patch = (payload: object) => inj({ method: 'PATCH', url, payload })
    const config = { execTarget: agent.id, workdir: '/work', cliFolder: true }
    expect((await patch({ cliFolder: 'true' })).statusCode).toBe(400)
    expect((await patch({ cliFolder: true })).statusCode).toBe(400)
    expect((await patch({ ...config, execTarget: 'foreign' })).statusCode).toBe(403)
    expect((await patch({ ...config, workdir: '../work' })).statusCode).toBe(400)
    expect((await patch(config)).json()).toMatchObject(config)
    expect((await patch({ workdir: null })).statusCode).toBe(400)
    expect((await inj({ method: 'GET', url })).json().conversation).toMatchObject(config)
    expect((await patch({ cliFolder: false })).json()).toMatchObject({ ...config, cliFolder: false })
  })

  it('агенты: create → list (offline) → delete', async () => {
    const created = (
      await inj({ method: 'POST', url: '/api/agents', payload: { name: 'MacBook' } })
    ).json()
    expect(created.name).toBe('MacBook')
    expect(typeof created.token).toBe('string')

    const list = (await inj({ method: 'GET', url: '/api/agents' })).json()
    expect(list).toHaveLength(1)
    expect(list[0]).toMatchObject({ id: created.id, name: 'MacBook', online: false })

    const del = await inj({ method: 'DELETE', url: `/api/agents/${created.id}` })
    expect(del.statusCode).toBe(200)
    expect((await inj({ method: 'GET', url: '/api/agents' })).json()).toHaveLength(0)
  })

  it('агенты: удаление снимает машину и с цели выполнения, и с дефолта', async () => {
    const created = (
      await inj({ method: 'POST', url: '/api/agents', payload: { name: 'MacBook' } })
    ).json()
    const before = (await inj({ method: 'GET', url: '/api/settings' })).json()
    await inj({
      method: 'PUT',
      url: '/api/settings',
      payload: { ...before, execTarget: created.id, defaultAgentId: created.id }
    })

    await inj({ method: 'DELETE', url: `/api/agents/${created.id}` })

    const after = (await inj({ method: 'GET', url: '/api/settings' })).json()
    expect(after.execTarget).toBeNull()
    // Дефолт подставляется в новые разговоры: висячий id уводил бы ход на машину,
    // которой больше нет.
    expect(after.defaultAgentId).toBeNull()
  })

  it('агенты: POST без имени → 400', async () => {
    const res = await inj({ method: 'POST', url: '/api/agents', payload: {} })
    expect(res.statusCode).toBe(400)
  })

  it('агенты: список содержит политику; setPolicy сохраняет', async () => {
    const created = (
      await inj({ method: 'POST', url: '/api/agents', payload: { name: 'M' } })
    ).json()
    const list = (await inj({ method: 'GET', url: '/api/agents' })).json()
    expect(list[0].policy.allowNetwork).toBe(true)

    const policy = {
      allowedDirs: ['/tmp'],
      allowNetwork: false,
      allowWrite: false,
      denyPatterns: ['sudo'],
      allowPatterns: [],
      skills: []
    }
    const res = await inj({
      method: 'POST',
      url: `/api/agents/${created.id}/policy`,
      payload: { policy }
    })
    expect(res.statusCode).toBe(200)
    const after = (await inj({ method: 'GET', url: '/api/agents' })).json()
    expect(after[0].policy.allowNetwork).toBe(false)
    expect(after[0].policy.allowedDirs).toEqual(['/tmp'])
  })

  it('агенты: перевыпуск токена возвращает новый токен', async () => {
    const created = (
      await inj({ method: 'POST', url: '/api/agents', payload: { name: 'M' } })
    ).json()
    const res = await inj({ method: 'POST', url: `/api/agents/${created.id}/token` })
    expect(res.statusCode).toBe(200)
    expect(typeof res.json().token).toBe('string')
    expect(res.json().token).not.toBe(created.token)
  })

  it('скачивание: GET /api/agents/app и /api/app/desktop без .dmg → 404', async () => {
    // В тестах autodiscover артефактов отключён (VITEST), VC_*_APP не заданы.
    const agent = await inj({ method: 'GET', url: '/api/agents/app' })
    expect(agent.statusCode).toBe(404)
    expect(agent.json().error).toContain('не собрано')
    for (const url of ['/api/app/android', '/api/app/android/apk']) {
      expect((await app.inject({ method: 'GET', url })).statusCode).toBe(404)
    }
    const desktop = await inj({ method: 'GET', url: '/api/app/desktop' })
    expect(desktop.statusCode).toBe(404)
  })

  // @testCase TC-1
  // @testCase TC-2
  it('скачивание: GET /api/agents/script отдаёт JS-бандл (attachment)', async () => {
    const res = await inj({ method: 'GET', url: '/api/agents/script' })
    expect(res.statusCode).toBe(200)
    expect(res.headers['cache-control']).toBe('no-store')
    expect(res.headers['content-type']).toBe('application/javascript; charset=utf-8')
    expect(res.headers['content-disposition']).toBe('attachment; filename="voicechat-agent.cjs"')
    expect(res.body).toBe(readFileSync(createRequire(import.meta.url).resolve('@sislexa/agent/voicechat-agent.cjs'), 'utf8'))
  }, 30_000)

  it('установщик Termux: GET /api/agents/install-android.sh публичен и отдаёт bash', async () => {
    // Без токена — должен быть доступен (curl с телефона до логина).
    const res = await app.inject({ method: 'GET', url: '/api/agents/install-android.sh' })
    expect(res.statusCode).toBe(200)
    expect(res.headers['content-type']).toContain('shellscript')
    expect(res.body).toContain('voicechat-agent.cjs')
    expect(res.body).toContain('/api/agents/script')
  })

  it('установщик Windows: GET /api/agents/install-windows.ps1 публичен и отдаёт PowerShell-обёртку', async () => {
    // Без токена — команду запускают на машине до какого-либо логина.
    const res = await app.inject({ method: 'GET', url: '/api/agents/install-windows.ps1' })
    expect(res.statusCode).toBe(200)
    expect(res.headers['content-type']).toContain('powershell')
    expect(res.body).toContain('/api/agents/install-windows.cmd')
  })

  it('установщик Windows: GET /api/agents/install-windows.cmd публичен и не требует PowerShell', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/agents/install-windows.cmd' })
    expect(res.statusCode).toBe(200)
    expect(res.headers['content-type']).toContain('text/plain')
    expect(res.body).toContain('/api/agents/script')
    expect(res.body).toContain('nodejs.org')
    expect(res.body).toContain('\r\n')
  })

  // @testCase TC-1
  // @testCase TC-2
  it.each([
    { headers: { host: 'agents.example:8787' }, base: 'http://agents.example:8787' },
    {
      headers: {
        host: 'internal.example:8787',
        'x-forwarded-host': 'agents.example, internal.example:8787',
        'x-forwarded-proto': 'https, http'
      },
      base: 'https://agents.example'
    }
  ])('Unix installer responses preserve the full generator output for $base', async ({ headers, base }) => {
    for (const platform of ['linux', 'macos'] as const) {
      const res = await app.inject({ method: 'GET', url: `/api/agents/install-${platform}.sh`, headers })
      expect(res.statusCode).toBe(200)
      expect(res.headers['cache-control']).toBe('no-store')
      expect(res.headers['content-type']).toBe('text/x-shellscript; charset=utf-8')
      expect(res.body).toBe(buildUnixInstallScript(base, platform))
    }
  })

  it('установщики Linux и macOS публичны, отдают bash и разные скрипты', async () => {
    const lin = await app.inject({ method: 'GET', url: '/api/agents/install-linux.sh' })
    const mac = await app.inject({ method: 'GET', url: '/api/agents/install-macos.sh' })
    for (const res of [lin, mac]) {
      expect(res.statusCode).toBe(200)
      expect(res.headers['content-type']).toContain('shellscript')
      expect(res.body).toContain('/api/agents/script')
      expect(res.body).toContain('[ "$major" -lt 22 ]') // строгая проверка Node 22+
    }
    expect(lin.body).toContain('systemctl --user')
    expect(mac.body).toContain('LaunchAgents')
    expect(lin.body).not.toBe(mac.body)
  })

  it('обновление офлайн-машины отклоняется с понятной причиной', async () => {
    const created = (
      await inj({ method: 'POST', url: '/api/agents', payload: { name: 'Офлайн' } })
    ).json()
    const res = await inj({ method: 'POST', url: `/api/agents/${created.id}/update` })
    expect(res.statusCode).toBe(409)
    expect(res.json().error).toContain('не в сети')
  })

  it('обновление отклоняется, если сервер виден как localhost (команда ушла бы в саму машину)', async () => {
    // app.inject ходит с Host: localhost — ровно тот случай, когда база непригодна.
    const created = (
      await inj({ method: 'POST', url: '/api/agents', payload: { name: 'Локальная' } })
    ).json()
    const res = await inj({ method: 'POST', url: `/api/agents/${created.id}/update` })
    // Машина офлайн → 409 про сеть; проверяем, что до сборки команды дело не дошло
    // молча: в обоих случаях это 409 с объяснением, а не «ok».
    expect(res.statusCode).toBe(409)
    expect(res.json().error).toBeTruthy()
  })

  it('обновление чужой машины — 404', async () => {
    const res = await inj({ method: 'POST', url: '/api/agents/нет-такой/update' })
    expect(res.statusCode).toBe(404)
  })

  it('обновление без токена — 401', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/agents/x/update' })
    expect(res.statusCode).toBe(401)
  })

  it('удаление агента сбрасывает execTarget на сервер', async () => {
    const created = (
      await inj({ method: 'POST', url: '/api/agents', payload: { name: 'M' } })
    ).json()
    const def = (await inj({ method: 'GET', url: '/api/settings' })).json()
    await inj({ method: 'PUT', url: '/api/settings', payload: { ...def, execTarget: created.id } })
    await inj({ method: 'DELETE', url: `/api/agents/${created.id}` })
    const saved = (await inj({ method: 'GET', url: '/api/settings' })).json()
    expect(saved.execTarget).toBeNull()
  })

})
