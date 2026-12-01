// Caddyfile не должен содержать захардкоженный адрес стенда.
//
// Он уже менялся при переезде (45.135.182.251 → 89.125.68.35), и файл остался со
// старым IP: прод работал только потому, что действующая конфигурация была
// загружена мимо файла, а контейнер Caddy с тех пор не пересоздавался. Первое же
// пересоздание подняло бы Caddy со старым адресом — и https перестал бы
// отвечать.
//
// @vitest-environment node
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const caddyfile = readFileSync(fileURLToPath(new URL('../../../Caddyfile', import.meta.url)), 'utf8')
const compose = readFileSync(fileURLToPath(new URL('../../../docker-compose.yml', import.meta.url)), 'utf8')

describe('Caddyfile', () => {
  it('terminates TLS for all lease ports and proxies each port to Core', () => {
    const addresses = [8790, 8791, 8792, 8793, 8794].map(port => 'https://{$VC_PUBLIC_HOST}:' + port).join(', ')
    expect(caddyfile).toContain(addresses + ' {\n\ttls internal\n\treverse_proxy voicechat:{http.request.port}\n}')
  })

  it('publishes lease ports only on Caddy and exposes Core listeners internally', () => {
    const overlay = readFileSync(fileURLToPath(new URL('../../../deploy/docker-compose.yml', import.meta.url)), 'utf8')
    const block = (service: string) => overlay.split('\n  ' + service + ':\n')[1]?.split(/\n  [a-z][a-z-]*:\n/)[0]
    expect(block('caddy')).toContain('ports:\n      - "${VC_STAND_PROXY_PORTS:?Set a stand proxy port range}:${VC_STAND_PROXY_PORTS:?Set a stand proxy port range}"')
    expect(block('voicechat')).not.toMatch(/^    ports:/m)
    expect(block('voicechat')).toContain('expose:\n      - "${VC_STAND_PROXY_PORTS:?Set a stand proxy port range}"')
    expect(block('voicechat')).toContain('VC_STAND_PROXY_PUBLIC_SCHEME: ${VC_STAND_PROXY_PUBLIC_SCHEME:-}')
  })
  // @testCase TC3
  it('оба режима Web Reader получают операторские алиасы собственного сайта', () => {
    for (const service of ['voicechat', 'reader', 'browser-runner']) {
      const block = compose.split('\n  ' + service + ':\n')[1]?.split(/\n  [a-z][a-z-]*:\n/)[0]
      expect(block, service).toContain('VC_BROWSER_HOST_ALIASES: ${VC_BROWSER_HOST_ALIASES:-}')
    }
  })

  it('не содержит IP-адресов: хост приходит переменной окружения', () => {
    const literals = caddyfile.split('\n')
      .filter((line) => !line.trim().startsWith('#'))
      .flatMap((line) => line.match(/\b\d{1,3}(?:\.\d{1,3}){3}\b/g) ?? [])
    expect(literals).toEqual([])
  })

  it('публичный хост подставляется из VC_PUBLIC_HOST', () => {
    expect(caddyfile).toContain('{$VC_PUBLIC_HOST}')
    expect(compose).toContain('VC_PUBLIC_HOST')
  })

  it('внутреннее имя `caddy` обслуживается со своим сертификатом', () => {
    // Без него браузерный раннер не откроет наш https: до публичного IP хоста
    // контейнер не достаёт, а подмена адреса алиасом меняет SNI.
    expect(caddyfile).toMatch(/https:\/\/caddy\s*\{[^}]*tls internal/s)
  })

  it('переменная обязательна в compose — пустой хост поднимет Caddy ни на что', () => {
    expect(compose).toMatch(/VC_PUBLIC_HOST:\s*\$\{VC_PUBLIC_HOST:\?/)
  })

  it('routes Make through its configurable upstream on both hosts and keeps internal APIs private', () => {
    const blocks = caddyfile.match(/(?:https:\/\/\{\$VC_PUBLIC_HOST\}|https:\/\/caddy)\s*\{[\s\S]*?\n\}/g) ?? []
    expect(blocks).toHaveLength(2)
    for (const block of blocks) {
      expect(block).toMatch(/@make path [^\n]*\/api\/make\/\*[^\n]*\/p\/\*/)
      expect(block).toMatch(/handle @make \{\s*reverse_proxy \{\$VC_CADDY_MAKE_UPSTREAM:make:8788\}/)
      expect(block).toMatch(/handle \/internal\/\* \{\s*respond 404/)
    }
    expect(compose).toMatch(/^  make:\n/m)
    expect(compose).toContain('VC_MAKE_MODE: ${VC_MAKE_MODE:-remote}')
  })

  it('routes Playwright Reader through its configurable upstream on both hosts', () => {
    expect(caddyfile.match(/reverse_proxy \{\$VC_CADDY_PLAYWRIGHT_READER_UPSTREAM:playwright-reader:8797\}/g)).toHaveLength(2)
    expect(caddyfile.match(/@playwright_reader path \/api\/browser \/api\/browser\/\*/g)).toHaveLength(2)
    // Window starts go through Core first: it may open the window on the user's machine.
    expect(caddyfile.match(/@browser_start path_regexp browser_start \^\/api\/browser\/\[\^\/\]\+\/start\$\n\thandle @browser_start \{\n\t\treverse_proxy voicechat:8787/g)).toHaveLength(2)
    expect(caddyfile.indexOf('@browser_start')).toBeLessThan(caddyfile.indexOf('@playwright_reader'))
    expect(caddyfile.match(/handle \/api\/browser\/window-status \{\s*reverse_proxy voicechat:8787/g)).toHaveLength(2)
    expect(caddyfile.match(/@browser_stop \{\s*method DELETE/g)).toHaveLength(2)
    expect(caddyfile.match(/handle @browser_stop \{\s*reverse_proxy voicechat:8787/g)).toHaveLength(2)
    expect(compose).toMatch(/^  playwright-reader:\n/m)
    expect(compose).toContain('VC_PLAYWRIGHT_READER_MODE: ${VC_PLAYWRIGHT_READER_MODE:-remote}')
    expect(compose).toContain('VC_BROWSER_WINDOW_RUNNER_VERSION: ${VC_BROWSER_WINDOW_RUNNER_VERSION:-}')
    expect(compose).toContain('VC_BROWSER_WINDOW_RUNNER_ARCHIVE_URL: ${VC_BROWSER_WINDOW_RUNNER_ARCHIVE_URL:-}')
    // Stands may override the address (environments-v3 placement); production keeps the default.
    expect(compose).toContain('VC_PLAYWRIGHT_READER_URL: ${VC_PLAYWRIGHT_READER_URL:-http://playwright-reader:8797}')
  })
})
