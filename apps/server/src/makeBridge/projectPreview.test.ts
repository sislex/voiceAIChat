import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { previewCommand, ProjectPreviews, type ProjectPreviewRunResult } from './projectPreview.js'

const freePort = () => new Promise<number>(resolve => {
  const server = createServer().listen(0, '127.0.0.1', () => { const port = (server.address() as { port: number }).port; server.close(() => resolve(port)) })
})
let home = ''
const realRoot = (dir: string) => realpathSync(dir)
afterEach(() => { if (home) rmSync(home, { recursive: true, force: true }) })

function previews(config: unknown, gateAllowed = true, env: NodeJS.ProcessEnv = {}) {
  home = mkdtempSync(path.join(tmpdir(), 'pp-'))
  const root = path.join(home, 'repo')
  mkdirSync(path.join(root, 'web'), { recursive: true })
  const machines = {
    isOnline: () => true,
    policyOf: () => undefined,
    exec: (_agent: string, command: string) => new Promise<{ exitCode: number | null; output: string; timedOut: boolean }>(resolve => {
      execFile('sh', ['-c', command], { env: { ...process.env, ...env, HOME: home } }, (error, stdout) =>
        resolve({ exitCode: error ? (typeof error.code === 'number' ? error.code : 1) : 0, output: stdout, timedOut: false }))
    })
  }
  const db = { projects: {
    getProjectStandPreview: async () => config,
    getProject: async () => ({ machines: [{ agentId: 'a1', canUse: true, path: root }] })
  } }
  return new ProjectPreviews({ db: db as never, machines: machines as never, gate: async () => gateAllowed ? { allowed: true } : { allowed: false }, reservedPorts: [] })
}

describe('ProjectPreviews', () => {
  it.each([false, true])('reads legacy preview state with a linked home directory: %s', async linked => {
    const p = previews({ command: 'node app.js', port: await freePort() })
    const data = path.join(home, '.sislexa', 'agent', 'data')
    const legacy = path.join(home, '.voicechat')
    if (linked) {
      mkdirSync(data, { recursive: true })
      symlinkSync(data, legacy, 'dir')
    }
    const old = path.join(legacy, 'project-previews')
    mkdirSync(old, { recursive: true })
    writeFileSync(path.join(old, 'proj.json'), '{}')
    writeFileSync(path.join(old, 'proj.progress'), JSON.stringify({ status: 'failed', exitCode: 42 }))
    writeFileSync(path.join(old, 'proj.log'), 'saved')
    expect((await p.status('u', 'proj', 'a1')).status).toBe('failed')
    if (linked) rmSync(legacy)
    expect(existsSync(old)).toBe(false)
    expect((await p.status('u', 'proj', 'a1')).status).toBe('failed')
    expect(readFileSync(path.join(data, 'project-previews', 'proj.log'), 'utf8')).toBe('saved')
  })

  it('checks a folder with spaces and quotes through the machine shell', async () => {
    home = mkdtempSync(path.join(tmpdir(), 'pp-shell-'))
    const root = path.join(home, "repo with 'quote'")
    mkdirSync(root)
    const machines = {
      exec: (_agent: string, command: string) => new Promise<{ exitCode: number; output: string; timedOut: boolean }>((resolve, reject) => {
        execFile('bash', ['-c', command], (error, stdout, stderr) => {
          if (error) reject(new Error(stderr || error.message))
          else resolve({ exitCode: 0, output: stdout, timedOut: false })
        })
      })
    }
    expect(await previewCommand(machines as never, 'u', 'a', { action: 'check', id: 'shell-check', root, relative: '.' }))
      .toMatchObject({ root: realRoot(root), directory: true })
  })


  it('starts the owner command, reports running and stops its process group', async () => {
    const port = await freePort()
    const command = `node -e "require('http').createServer((q,s)=>s.end('ok')).listen(+process.env.PORT,'127.0.0.1')"`
    const p = previews({ command, port, workdir: 'web' })
    expect(await p.start('u', 'proj', 'a1')).toMatchObject({ standId: 'pp-a1', status: 'starting' })
    let status = 'starting'
    for (let i = 0; i < 50 && status !== 'running'; i++) {
      await new Promise(r => setTimeout(r, 100))
      status = (await p.status('u', 'proj', 'a1')).status
    }
    expect(status).toBe('running')
    expect(await p.target('u', 'proj', 'pp-a1')).toEqual({ machineId: 'a1', gatewayPort: port })
    expect(existsSync(path.join(home, '.voicechat'))).toBe(false)
    const dir = path.join(home, '.sislexa', 'agent', 'data', 'project-previews')
    expect(statSync(dir).mode & 0o777).toBe(0o700)
    expect(readFileSync(path.join(dir, 'proj.json'), 'utf8')).not.toContain('createServer')
    expect((await p.stop('u', 'proj', 'a1')).status).toBe('stopped')
    await new Promise(r => setTimeout(r, 300))
    expect((await p.status('u', 'proj', 'a1')).status).toBe('stopped')
    expect(readdirSync(dir)).toEqual(['proj.log'])
  }, 20_000)

  it('creates missing parents of a write target only inside the working copy', async () => {
    const p = previews({ command: 'npm start', port: 4200 })
    const root = path.join(home, 'repo')
    expect(await p.check('u', 'a1', root, '.github/workflows/pages.yml', true)).toMatchObject({ directory: false })
    expect(existsSync(path.join(root, '.github'))).toBe(false)
    const created = await p.check('u', 'a1', root, '.github/workflows/pages.yml', true, true)
    expect(created.target).toBe(path.join(statSync(root) && realRoot(root), '.github/workflows/pages.yml'))
    expect(statSync(path.join(root, '.github/workflows')).isDirectory()).toBe(true)
    const outside = path.join(home, 'outside')
    mkdirSync(outside)
    symlinkSync(outside, path.join(root, 'link'))
    await expect(p.check('u', 'a1', root, 'link/nested/file.txt', true, true)).rejects.toThrow('path_outside_working_copy')
    expect(existsSync(path.join(outside, 'nested'))).toBe(false)
    await expect(p.check('u', 'a1', root, '../escape/file.txt', true, true)).rejects.toThrow('path_outside_working_copy')
    expect(existsSync(path.join(home, 'escape'))).toBe(false)
  })

  it('reports an early exit with its code and bounded log tail', async () => {
    const port = await freePort()
    const p = previews(null)
    const target = { id: 'failure', root: path.join(home, 'repo'), command: 'echo missing-vite >&2; exit 42', port }
    let result: ProjectPreviewRunResult = { status: 'starting' }
    try {
      await p.runAt('u', 'a1', 'start', target)
      for (let i = 0; i < 50 && result.status !== 'failed'; i++) {
        await new Promise(r => setTimeout(r, 100))
        await p.runAt('u', 'a1', 'status', target, value => { result = value })
      }
      expect(result).toMatchObject({ status: 'failed', exitCode: 42, logs: expect.stringContaining('missing-vite') })
    } finally { await p.runAt('u', 'a1', 'stop', target) }
  })

  it('finds an external HTTP listener without saved state and never kills it', async () => {
    const { createServer } = await import('node:http')
    const server = createServer((_req, res) => res.end('external'))
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const port = (server.address() as { port: number }).port
    const p = previews({ command: 'exit 1', port })
    try {
      expect((await p.status('u', 'proj', 'a1')).status).toBe('running')
      await p.start('u', 'proj', 'a1')
      await p.stop('u', 'proj', 'a1')
      expect((await fetch('http://127.0.0.1:' + port)).status).toBe(200)
    } finally { await new Promise<void>(resolve => server.close(() => resolve())) }
  })

  it('installs once, repeats after lock changes, and records install failures', async () => {
    const port = await freePort()
    const p = previews(null, true, { npm_config_loglevel: 'silent' })
    const root = path.join(home, 'repo')
    writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'preview-fixture', version: '1.0.0',
      scripts: { postinstall: 'node -e "setTimeout(()=>{},500)"' } }))
    const target = { id: 'install', root, port, command: 'node -e "require(\'http\').createServer((q,s)=>s.end(\'ok\')).listen(process.env.PORT)"' }
    const start = async () => {
      await p.runAt('u', 'a1', 'start', target)
      let result: ProjectPreviewRunResult = { status: 'starting' }
      let installing = false
      for (let i = 0; i < 150 && result.status === 'starting'; i++) {
        await new Promise(r => setTimeout(r, 100))
        await p.runAt('u', 'a1', 'status', target, value => { result = value })
        installing ||= result.phase === 'installing'
      }
      return { result, installing }
    }
    try {
      expect(await start()).toMatchObject({ result: { status: 'running' }, installing: true })
      const marker = path.join(root, 'node_modules/.sislexa-preview-dependencies')
      const first = statSync(marker).mtimeMs
      await p.runAt('u', 'a1', 'stop', target)
      expect(await start()).toMatchObject({ result: { status: 'running' }, installing: false })
      expect(statSync(marker).mtimeMs).toBe(first)
      await p.runAt('u', 'a1', 'stop', target)
      const lock = path.join(root, 'package-lock.json')
      writeFileSync(lock, readFileSync(lock, 'utf8') + '\n')
      expect(await start()).toMatchObject({ result: { status: 'running' }, installing: true })
      expect(statSync(marker).mtimeMs).toBeGreaterThan(first)
      await p.runAt('u', 'a1', 'stop', target)
      // Keep the failing install observable while checking real npm diagnostics under silent config.
      writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'preview-fixture', version: '1.0.0',
        scripts: { postinstall: 'node -e "setTimeout(()=>process.exit(1),500)"' } }))
      expect(await start()).toMatchObject({ result: { status: 'failed', exitCode: 1, logs: expect.stringContaining('npm') }, installing: true })
      await p.runAt('u', 'a1', 'stop', target)
      writeFileSync(lock, '{invalid')
      // Invalid lockfiles can fail before the first status poll; their diagnostics must still survive.
      expect((await start()).result).toMatchObject({ status: 'failed', exitCode: 1, logs: expect.stringContaining('npm') })
    } finally { await p.runAt('u', 'a1', 'stop', target) }
  }, 60_000)

  it.skipIf(process.env.MAKE_TEMPLATE_START_TESTS !== '1').each(['vite-react', 'astro'] as const)(
    'starts a fresh clone of the %s repository template', async templateId => {
      const { renderTemplate } = await import('@sislexa/make/templates')
      const { promisify } = await import('node:util')
      const exec = promisify(execFile)
      const port = await freePort()
      const p = previews(null)
      const source = path.join(home, 'repo')
      for (const file of renderTemplate(templateId, { projectName: 'Start test', description: 'Preview smoke test', repoName: 'start-test', pages: false, devPort: port })) {
        const name = path.join(source, file.path)
        mkdirSync(path.dirname(name), { recursive: true })
        writeFileSync(name, file.content)
      }
      await exec('git', ['init', source])
      await exec('git', ['-C', source, 'add', '.'])
      await exec('git', ['-C', source, '-c', 'user.name=Test', '-c', 'user.email=test@example.test', 'commit', '-m', 'template'])
      const root = path.join(home, 'clone')
      await exec('git', ['clone', source, root])
      expect(existsSync(path.join(root, 'node_modules'))).toBe(false)
      const target = { id: 'template', root, port, command: 'npm run dev' }
      try {
        await p.runAt('u', 'a1', 'start', target)
        let result: ProjectPreviewRunResult = { status: 'starting' }
        for (let i = 0; i < 240 && result.status === 'starting'; i++) {
          await new Promise(r => setTimeout(r, 500))
          await p.runAt('u', 'a1', 'status', target, value => { result = value })
        }
        expect(result).toMatchObject({ status: 'running' })
        expect((await fetch('http://localhost:' + port)).status).toBe(200)
      } finally { await p.runAt('u', 'a1', 'stop', target) }
    }, 180_000)

  it('refuses a command denied by the command gate', async () => {
    const p = previews({ command: 'npm start', port: 4200 }, false)
    await expect(p.start('u', 'proj', 'a1')).rejects.toThrow('preview_command_forbidden')
  })
})
