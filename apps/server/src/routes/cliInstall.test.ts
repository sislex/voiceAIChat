import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Fastify from 'fastify'
import { afterAll, expect, it } from 'vitest'
import { registerCliInstallRoutes } from './cliInstall.js'

const origin = 'https://cli.example:8443'
const app = Fastify()
registerCliInstallRoutes(app, origin + '/')
afterAll(() => app.close())

const archive = '/cli/sislexa-cli.tgz'
const platforms = [
  ['Windows', 'windows.ps1', 'npm.cmd'],
  ['macOS', 'macos.sh', 'npm'],
  ['Linux', 'linux.sh', 'npm'],
]

async function commandFor(file: string) {
  const page = await app.inject({ url: '/cli', headers: { host: 'wrong.example' } })
  expect(page.statusCode).toBe(200)
  expect(page.body).toContain('id="manual"')
  expect(page.body).toContain('href="' + archive + '"')
  expect(page.body).not.toContain('wrong.example')
  const command = [...page.body.matchAll(/<code>(.*?)<\/code>/g)]
    .map(match => match[1]).find(line => line.includes(origin + '/cli/install-' + file))
  expect(command).toBeTruthy()
  return command!.replaceAll('&amp;', '&').replaceAll('&gt;', '>')
}

it.each(platforms)('%s offers an installer for the public CLI package', async (os, file, npm) => {
  const command = await commandFor(file)
  const response = await app.inject('/cli/install-' + file)
  expect(response.statusCode).toBe(200)
  const script = response.body
  expect(script).toContain(npm + " install --global --ignore-scripts '" + origin + archive + "'")
  expect(script).toContain('22')
  expect(script).toContain('--version')
  expect(script).toContain(origin + '/cli#manual')
  expect(command + script).not.toMatch(/agent|ExecutionPolicy|Bypass|Unblock-File|Invoke-Expression|\biex\b|sudo|xattr|Defender/i)
  if (os === 'Windows') {
    expect(command).toContain('Invoke-WebRequest')
    expect(command).toContain('-OutFile $p; & $p')
    expect(script).toContain("Join-Path $prefix 'sislexa.cmd'")
    expect(script).toContain("if ($LASTEXITCODE -ne 0) { throw 'npm installation failed' }")
  } else {
    expect(command).toContain('curl -fsS')
    expect(script).toContain(os === 'Linux' ? 'Linux' : 'Darwin')
  }
})

it('rejects unsafe shell origins', async () => {
  const local = Fastify()
  registerCliInstallRoutes(local, null)
  try {
    expect((await local.inject({ url: '/cli', headers: { host: "bad'host" } })).statusCode).toBe(400)
    expect((await local.inject({ url: '/cli', headers: { host: 'site.example' } })).body)
      .toContain('https://site.example/cli/install-linux.sh')
  } finally { await local.close() }
})

it('ships a portable npm executable without agent files, dependencies or lifecycle hooks', async () => {
  const response = await app.inject(archive)
  expect(response.headers['content-type']).toBe('application/gzip')
  const tar = (flags: string, ...paths: string[]) =>
    execFileSync('tar', [flags, '-', ...paths], { input: response.rawPayload, encoding: 'utf8' })
  expect(tar('-tzf').trim().split(/\r?\n/)).toEqual(['package/package.json', 'package/dist/main.js'])
  const manifest = JSON.parse(tar('-xOzf', 'package/package.json'))
  expect(manifest.name).toBe('@sislexa/cli')
  expect(manifest.bin).toEqual({ sislexa: 'dist/main.js' })
  expect(manifest.scripts).toBeUndefined()
  expect(manifest.dependencies).toEqual({ '@napi-rs/keyring': '^2.1.3' })
  expect(manifest.os).toBeUndefined()
  expect(tar('-xOzf', 'package/dist/main.js')).toMatch(/^#!\/usr\/bin\/env node/)
})

// Exercise the copied commands with local downloads. Only the optional live smoke
// test needs registry access for the platform-specific native keyring.
it.skipIf(process.platform === 'win32').each(['linux.sh', 'macos.sh'])('runs %s and propagates install failures', async file => {
  const dir = mkdtempSync(join(tmpdir(), 'cli test '))
  try {
    const tool = (name: string, body: string) => writeFileSync(join(dir, name), '#!/bin/sh\n' + body, { mode: 0o755 })
    const script = (await app.inject('/cli/install-' + file)).body
    tool('curl', `[ "$2" = "${origin}/cli/install-${file}" ] || exit 1\nprintf '%s' "$INSTALLER"`)
    tool('uname', 'echo ' + (file === 'linux.sh' ? 'Linux' : 'Darwin'))
    tool('npm', `if [ "$1" = prefix ]; then echo "$HOME"; exit; fi
[ "$*" = "install --global --ignore-scripts ${origin}${archive}" ] || exit 2
[ "$FAIL" != yes ] || exit 3
mkdir "$HOME/bin"
ln -s "$(command -v node)" "$HOME/bin/sislexa"`)
    const command = await commandFor(file)
    const run = (FAIL: string) => spawnSync('sh', ['-c', command], { cwd: dir, encoding: 'utf8',
      env: { ...process.env, PATH: dir + ':' + process.env.PATH, HOME: dir, INSTALLER: script, FAIL } })
    const failed = run('yes')
    expect(failed.status).toBe(1)
    expect(failed.stderr).toContain('/cli#manual')
    expect(run('no').status).toBe(0)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

it.runIf(process.env.CLI_INSTALL_SMOKE === '1')('installs the real npm archive and runs the CLI', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cli smoke '))
  try {
    const file = join(dir, 'cli.tgz')
    writeFileSync(file, (await app.inject(archive)).rawPayload)
    const env = { ...process.env, HOME: dir, USERPROFILE: dir, npm_config_prefix: dir }
    const win = process.platform === 'win32'
    const options = { env, cwd: dir, encoding: 'utf8' as const, shell: win }
    execFileSync(win ? 'npm.cmd' : 'npm', ['install', '--global', '--prefer-offline', '--no-audit', './cli.tgz'], options)
    const bin = win ? '.\\sislexa.cmd' : './bin/sislexa'
    expect(execFileSync(bin, ['--version'], options)).toContain('0.1.0')
    expect(execFileSync(bin, ['--help'], options)).toContain('login')
    expect(existsSync(join(dir, '.sislexa'))).toBe(false)
    expect(existsSync(join(dir, '.voicechat-agent'))).toBe(false)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
