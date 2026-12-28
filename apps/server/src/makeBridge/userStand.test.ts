import { execFile, execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import type { UserStandCheckResult } from '@voicechat/shared'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { UserStandGitOperation } from './userStand.js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ProjectPreviews } from './projectPreview.js'
import { UserStands, externalUserStandId, userStandId, userStandResultSchema } from './userStand.js'
import { LocalMakeCore } from './localCore.js'
import { createMakeCoreDispatcher } from './coreRpc.js'
import { StandProxy } from '../standProxy.js'

const freePort = () => new Promise<number>(resolve => {
  const server = createServer().listen(0, '127.0.0.1', () => { const port = (server.address() as { port: number }).port; server.close(() => resolve(port)) })
})
let home = ''
afterEach(() => { if (home) rmSync(home, { recursive: true, force: true }) })

function stands(access: Array<{ agentId: string; name: string; access: 'owner' | 'full' | 'read' }> = [{ agentId: 'm1', name: 'Mac', access: 'owner' }], extra: { missingUser?: boolean; github?: ConstructorParameters<typeof UserStands>[0]['github']; gate?: (input: { command: string }) => Promise<{ allowed: boolean }>; releaseAccess?: (user: string, stand: string) => Promise<void>; previewAccess?: (user: string, stand: string) => Promise<{ url: string }> } = {}) {
  home = mkdtempSync(path.join(tmpdir(), 'us-'))
  const folder = path.join(home, "stand with 'quotes'")
  mkdirSync(folder, { recursive: true })
  const machines = {
    isOnline: () => true,
    policyOf: () => undefined,
    exec: (_agent: string, command: string) => new Promise<{ exitCode: number | null; output: string; timedOut: boolean }>(resolve => {
      execFile('sh', ['-c', command], { env: { ...process.env, HOME: home } }, (error, stdout) =>
        resolve({ exitCode: error ? (typeof error.code === 'number' ? error.code : 1) : 0, output: stdout, timedOut: false }))
    }),
    fsList: async () => ({ root: '/', cwd: '', entries: [] }),
    fsRead: async (_agent: string, file: string) => ({ root: '/', cwd: '', dataBase64: readFileSync(file).toString('base64') }),
    fsWrite: async (_agent: string, file: string, data: string) => { writeFileSync(file, Buffer.from(data, 'base64')); return { root: '/', cwd: '' } }
  }
  const previews = new ProjectPreviews({ db: {} as never, machines: machines as never, gate: async () => ({ allowed: true }) as never, reservedPorts: [] })
  const locks = new Set<string>()
  const db = { identity: { getUser: async () => extra.missingUser ? null : ({ role: 'developer' }) }, machines: {
    listUserMachineAccess: async () => access,
    acquireGitWorkspaceLock: async (agent: string, root: string) => locks.has(agent + root) ? null : (locks.add(agent + root), { expiresAt: 1 }),
    releaseGitWorkspaceLock: async (agent: string, root: string) => { locks.delete(agent + root) }
  } }
  return { folder, stands: new UserStands({ db: db as never, machines: machines as never, previews, reservedPorts: [], ...(extra as object) }) }
}

describe('UserStands', () => {
  it('requires repository write permission even for the machine owner', async () => {
    const { folder, stands: s } = stands(undefined, { missingUser: true })
    for (const op of ['sync_dev', 'push', 'merge_dev'] as const) {
      await expect(s.userStand('alice', { op: 'git', machineId: 'm1', folder, operation: { op } })).rejects.toThrow('machine_forbidden')
    }
  })

  it('checks types and related tests of the changed files on the stand machine', async () => {
    const { folder, stands: s } = stands()
    const sh = (command: string) => execFileSync('sh', ['-ec', command], { cwd: folder, encoding: 'utf8' })
    const pkg = path.join(folder, 'packages/a')
    mkdirSync(path.join(pkg, 'src'), { recursive: true })
    symlinkSync(path.join(import.meta.dirname, '../../../../node_modules'), path.join(folder, 'node_modules'))
    writeFileSync(path.join(folder, '.gitignore'), 'node_modules\n')
    writeFileSync(path.join(pkg, 'package.json'), '{"name":"a","type":"module"}')
    writeFileSync(path.join(pkg, 'tsconfig.json'), '{"compilerOptions":{"strict":true,"module":"esnext","moduleResolution":"bundler","types":[],"skipLibCheck":true},"files":["src/sum.ts"]}')
    writeFileSync(path.join(pkg, 'src/sum.ts'), 'export const sum = (a: number, b: number): number => a + b\n')
    writeFileSync(path.join(pkg, 'src/sum.test.ts'), "import { expect, it } from 'vitest'\nimport { sum } from './sum'\nit('adds', () => {\n  expect(sum(1, 2)).toBe(3)\n})\n")
    sh('git init -q && git add -A && git -c user.name=a -c user.email=a@b commit -qm one')
    const check = async (extra: object = {}) => (userStandResultSchema.parse(await s.userStand('alice', { op: 'check', machineId: 'm1', folder, ...extra })) as { check: UserStandCheckResult }).check
    expect(await check()).toMatchObject({ ok: false, files: [], runs: [] })
    writeFileSync(path.join(pkg, 'src/sum.ts'), "export const sum = (a: number, b: number): number => a - b\nexport const bad: number = 'x'\n")
    const broken = await check()
    expect(broken).toMatchObject({ ok: false, files: ['packages/a/src/sum.ts'],
      errors: [{ path: 'packages/a/src/sum.ts', line: 2, code: 'TS2322', changed: true }],
      failures: [{ path: 'packages/a/src/sum.test.ts', line: 4, test: 'adds', message: expect.stringContaining('expected -1 to be 3') }] })
    writeFileSync(path.join(pkg, 'src/sum.ts'), 'export const sum = (a: number, b: number): number => b + a\n')
    expect(await check()).toMatchObject({ ok: true, errors: [], failures: [], runs: expect.arrayContaining([expect.objectContaining({ check: 'tests', status: 'ok', total: 1 })]) })
    expect(await check({ checks: ['types'], files: ['packages/a/src/sum.ts'] })).toMatchObject({ ok: true, runs: [{ check: 'types', status: 'ok' }] })
    writeFileSync(path.join(pkg, 'src/alone.ts'), 'export const alone = 1\n')
    expect((await check({ checks: ['tests'], files: ['packages/a/src/alone.ts'] })).runs).toMatchObject([{ check: 'tests', status: 'no_tests', total: 0 }])
    await expect(check({ files: ['../x.ts'] })).rejects.toThrow()
  }, 60_000)

  it('refuses the check on a machine shared for reading', async () => {
    const { folder, stands: s } = stands([{ agentId: 'm1', name: 'Mac', access: 'read' }])
    await expect(s.userStand('alice', { op: 'check', machineId: 'm1', folder })).rejects.toThrow('machine_forbidden')
  })

  it('searches tracked and new files of the stand and skips ignored ones', async () => {
    const { folder, stands: s } = stands([{ agentId: 'm1', name: 'Mac', access: 'read' }])
    const sh = (command: string) => execFileSync('sh', ['-ec', command], { cwd: folder, encoding: 'utf8' })
    const grep = async (operation: Omit<Extract<UserStandGitOperation, { op: 'grep' }>, 'op'>) =>
      // Make receives the result through this schema, so a field missing there fails every search.
      (userStandResultSchema.parse(await s.userStand('alice', { op: 'git', machineId: 'm1', folder, operation: { op: 'grep', ...operation } })) as { git: { matches: unknown[]; truncated: boolean } }).git
    sh('git init -q && mkdir -p src/ui dist && echo dist > .gitignore')
    writeFileSync(path.join(folder, 'src/ui/a.ts'), 'one\nconst label = "Привет: $(x)"\n')
    writeFileSync(path.join(folder, 'notes.md'), 'привет: $(x)\n')
    writeFileSync(path.join(folder, 'dist/a.js'), 'Привет: $(x)\n')
    sh('git add src .gitignore')
    const code = { path: 'src/ui/a.ts', line: 2, text: 'const label = "Привет: $(x)"' }
    expect(await grep({ query: 'Привет: $(x)' })).toMatchObject({ ok: true, truncated: false, matches: expect.arrayContaining([code]) })
    expect((await grep({ query: 'LABEL', glob: '*.ts' })).matches).toEqual([code])
    expect((await grep({ query: 'label', path: 'src', glob: 'ui/*.ts' })).matches).toEqual([code])
    expect((await grep({ query: 'label', path: 'src/ui/a.ts' })).matches).toEqual([code])
    expect((await grep({ query: 'label', glob: '*.md' })).matches).toEqual([])
    expect((await grep({ query: '(x)', path: '.' })).matches).toHaveLength(2)
    sh('mkdir -p many/one many/deep/two many/data && git -C many/one init -q && git -C many/deep/two init -q && rm -rf .git')
    for (const file of ['one/x.ts', 'deep/two/y.ts', 'data/secret.ts']) writeFileSync(path.join(folder, 'many', file), 'Needle one\n')
    // The folder holds several repositories: every one is searched, files outside them are not.
    expect((await grep({ query: 'needle' })).matches.map(match => (match as { path: string }).path).sort()).toEqual(['many/deep/two/y.ts', 'many/one/x.ts'])
    expect((await grep({ query: 'needle', path: 'many/deep/two' })).matches).toEqual([{ path: 'many/deep/two/y.ts', line: 1, text: 'Needle one' }])
    await expect(grep({ query: 'needle', path: 'many/data' })).rejects.toThrow('not_a_repository')
    await expect(grep({ query: 'needle', path: '../..' })).rejects.toThrow()
    sh('git init -q')
    writeFileSync(path.join(folder, 'big.txt'), 'needle '.repeat(60_000) + '\n' + 'needle\n'.repeat(400))
    const big = await grep({ query: 'needle' })
    expect(big.truncated).toBe(true)
    expect(JSON.stringify(big.matches).length).toBeLessThan(20_000)
  })

  it('reads the history and one commit of a repository', async () => {
    const { folder, stands: s } = stands([{ agentId: 'm1', name: 'Mac', access: 'read' }])
    const git = async (operation: UserStandGitOperation) => (userStandResultSchema.parse(await s.userStand('alice', { op: 'git', machineId: 'm1', folder, operation })) as { git: { ok: boolean; output?: string; diff?: string } }).git
    const sh = (command: string) => execFileSync('sh', ['-ec', command], { cwd: folder, encoding: 'utf8' })
    sh('git init -q && git config user.name Ann && git config user.email a@example.com')
    expect(await git({ op: 'log' })).toMatchObject({ ok: true, output: 'No commits' })
    sh('echo one > a && git add a && git commit -qm "Rename Translator" && echo two > b && git add b && git commit -qm "Add b"')
    expect((await git({ op: 'log' })).output).toMatch(/^[0-9a-f]+ \d{4}-\d\d-\d\d Ann: Add b\n[0-9a-f]+ \S+ Ann: Rename Translator$/)
    expect((await git({ op: 'log', path: 'a' })).output).not.toContain('Add b')
    const found = (await git({ op: 'log', query: 'translator' })).output!
    expect(found.split('\n')).toHaveLength(1)
    const shown = (await git({ op: 'diff', commit: found.split(' ')[0]! })).diff
    expect(shown).toContain('Rename Translator')
    expect(shown).toContain('+one')
    await expect(git({ op: 'diff', commit: '--output=x' })).rejects.toThrow()
  })

  it('aborts a conflicting dev merge, preserves HEAD and restricts pushes', async () => {
    const { folder, stands: s } = stands()
    const sh = (command: string) => execFileSync('sh', ['-ec', command], { cwd: folder, encoding: 'utf8' }).trim()
    const git = async (operation: UserStandGitOperation) => userStandResultSchema.parse(await s.userStand('alice', { op: 'git', machineId: 'm1', folder, operation }))
    sh('git init -q -b main && git config user.name test && git config user.email test@example.com && git init -q --bare ../origin && git remote add origin ../origin && echo base > a && git add a && git commit -qm base')
    for (const name of ['main', 'dev']) {
      if (name === 'dev') sh('git checkout -qb dev')
      await expect(git({ op: 'push', name })).resolves.toMatchObject({ git: { ok: false, output: 'branch_forbidden' } })
    }
    sh('echo dev > a && git commit -qam dev && git push -q origin dev && git checkout -qb stand/work main && echo stand > a && git commit -qam stand')
    const before = sh('git rev-parse HEAD')
    expect(await git({ op: 'sync_dev' })).toMatchObject({ git: { ok: false, output: 'conflict', files: [{ path: 'a', status: 'U' }] } })
    expect(sh('git rev-parse HEAD')).toBe(before)
    expect(sh('git status --porcelain')).toBe('')
    expect(sh('git show :a')).toBe('stand')
    sh('test ! -e .git/MERGE_HEAD')
    expect(await git({ op: 'push' })).toMatchObject({ git: { ok: true, branch: 'stand/work' } })
    expect(sh('git --git-dir=../origin rev-parse stand/work')).toBe(before)
  })

  it('checks the stand before push and forwards only the tested SHA to GitHub', async () => {
    const mergeStandDev = vi.fn(async () => ({ op: 'merge_dev' as const, ok: false, prNumber: 7, output: 'checks_failed' }))
    const { folder, stands: s } = stands(undefined, { github: { mergeStandDev } })
    const dispatch = createMakeCoreDispatcher(new LocalMakeCore({ db: {} as never, userStand: s.userStand.bind(s) }))
    const merge = () => dispatch({ method: 'userStand', args: ['alice', { op: 'git', machineId: 'm1', folder, operation: { op: 'merge_dev' } }] })
    const sh = (command: string) => execFileSync('sh', ['-ec', command], { cwd: folder, encoding: 'utf8' }).trim()
    sh('git init -q -b stand/work && git config user.name test && git config user.email test@example.com && git init -q --bare ../origin && git remote add origin git@github.com:org/demo.git')
    writeFileSync(path.join(home, 'transport'), '#!/bin/sh\ncase "$*" in *receive-pack*) exec git-receive-pack ../origin ;; *) exec git-upload-pack ../origin ;; esac\n', { mode: 0o755 })
    sh('git config core.sshCommand ../transport && git config ssh.variant ssh')
    writeFileSync(path.join(folder, 'AGENTS.md'), 'npm run gate:task -- --base origin/dev')
    for (const code of [1, 0]) {
      writeFileSync(path.join(folder, 'package.json'), JSON.stringify({ scripts: { 'gate:task': 'node gate.cjs' } }))
      writeFileSync(path.join(folder, 'gate.cjs'), 'console.log("ghp_secret"); process.exit(' + code + ')')
      sh('git add . && git commit -qm gate')
      if (code) {
        sh('git push -q origin HEAD:dev')
        const failure = await merge()
        expect(failure).toMatchObject({ git: { ok: false, output: 'gate_failed', gate: { ok: false, exitCode: 1 } } })
        expect(JSON.stringify(failure)).not.toContain('ghp_secret')
        expect(mergeStandDev).not.toHaveBeenCalled()
        expect(sh('git --git-dir=../origin branch --list stand/work')).toBe('')
      } else {
        expect(await merge()).toMatchObject({ git: { ok: false, gate: { ok: true }, prNumber: 7, output: 'checks_failed' } })
        expect(mergeStandDev).toHaveBeenCalledWith('alice', 'org/demo', 'stand/work', sh('git --git-dir=../origin rev-parse stand/work'), undefined)
      }
    }
  })


  it('starts the stand command in its folder, reports running and stops it', async () => {
    const port = await freePort()
    const { folder, stands: s } = stands()
    const command = `node -e "require('http').createServer((q,r)=>r.end(process.cwd())).listen(+process.env.PORT,'127.0.0.1')"`
    const op = { machineId: 'm1', folder, command, port }
    expect(await s.userStand('alice', { op: 'machines' })).toEqual({ machines: [{ agentId: 'm1', name: 'Mac', online: true }] })
    expect(await s.userStand('alice', { op: 'start', ...op })).toEqual({ status: 'starting' })
    let status = 'starting'
    for (let i = 0; i < 50 && status !== 'running'; i++) {
      await new Promise(r => setTimeout(r, 100))
      status = (await s.userStand('alice', { op: 'status', ...op }) as { status: string }).status
    }
    expect(status).toBe('running')
    expect(await (await fetch('http://127.0.0.1:' + port + '/')).text()).toBe(realpathSync(folder))
    expect(await s.userStand('alice', { op: 'stop', ...op })).toEqual({ status: 'stopped' })
    await new Promise(r => setTimeout(r, 300))
    expect(await s.userStand('alice', { op: 'status', ...op })).toEqual({ status: 'stopped' })
  }, 20_000)

  it('keeps files inside the stand folder and refuses forbidden machines', async () => {
    const { folder, stands: s } = stands([{ agentId: 'm1', name: 'Mac', access: 'read' }])
    const outside = path.join(home, 'secret.txt')
    writeFileSync(outside, 'secret')
    symlinkSync(outside, path.join(folder, 'link.txt'))
    writeFileSync(path.join(folder, 'a.txt'), 'hello')
    expect(await s.userStand('alice', { op: 'files', machineId: 'm1', folder, action: 'read', path: 'a.txt' })).toEqual({ content: 'hello', encoding: 'utf8' })
    await expect(s.userStand('alice', { op: 'files', machineId: 'm1', folder, action: 'read', path: 'link.txt' })).rejects.toThrow('path_outside_stand')
    await expect(s.userStand('alice', { op: 'files', machineId: 'm1', folder, action: 'read', path: '../secret.txt' })).rejects.toThrow('path_outside_stand')
    await expect(s.userStand('alice', { op: 'files', machineId: 'm1', folder: 'relative', action: 'list', dir: '.' })).rejects.toThrow('path_outside_stand')
    // A read-only share may not write or run commands; an unknown machine is forbidden outright.
    await expect(s.userStand('alice', { op: 'files', machineId: 'm1', folder, action: 'write', path: 'b.txt', content: 'x', encoding: 'utf8' })).rejects.toThrow('machine_forbidden')
    await expect(s.userStand('alice', { op: 'start', machineId: 'm1', folder, command: 'npm start', port: 4200 })).rejects.toThrow('machine_forbidden')
    await expect(s.userStand('alice', { op: 'files', machineId: 'm2', folder, action: 'list', dir: '.' })).rejects.toThrow('machine_forbidden')
  }, 20_000)

  it('keeps the stand URL host for the lease root and refuses a host for another port', async () => {
    const { stands: s } = stands(undefined, { previewAccess: async () => ({ url: 'http://core.example:24001/' }) })
    await s.userStand('alice', { op: 'preview', machineId: 'm1', port: 29080, host: 'localhost:29080' })
    expect(await s.target('alice', userStandId('m1', 29080))).toMatchObject({ machineId: 'm1', gatewayPort: 29080, host: 'localhost:29080' })
    await s.userStand('alice', { op: 'preview', machineId: 'm1', port: 29080, host: 'localhost:3000' })
    expect(await s.target('alice', userStandId('m1', 29080))).not.toHaveProperty('host')
    await expect(s.userStand('alice', { op: 'preview', machineId: 'm1', port: 29080, host: 'evil.example:29080' } as never)).rejects.toThrow('invalid_user_stand')
  })

  it('registers validated proxy routes on a local preview lease and clears them on release', async () => {
    const released: string[] = []
    const { stands: s } = stands(undefined, {
      previewAccess: async () => ({ url: 'http://core.example:24001/' }),
      releaseAccess: async (_user: string, standId: string) => { released.push(standId) },
    })
    const route = { path: '/api', port: 8080, targetHost: 'localhost:8080', origin: 'http://localhost:4200', stripPrefix: true }
    expect(await s.userStand('alice', { op: 'preview', machineId: 'm1', port: 4200, routes: [route] }))
      .toEqual({ url: 'http://core.example:24001/', interactive: true })
    const id = userStandId('m1', 4200)
    expect(await s.target('alice', id)).toMatchObject({
      machineId: 'm1', gatewayPort: 4200,
      routes: [{ path: '/api', target: { machineId: 'm1', gatewayPort: 8080 }, targetHost: 'localhost:8080', origin: 'http://localhost:4200', stripPrefix: true }],
    })
    expect(await s.userStand('alice', { op: 'release', machineId: 'm1', port: 4200 })).toEqual({ ok: true })
    expect(released).toEqual([id])
    expect(await s.target('alice', id)).not.toHaveProperty('routes')
  })

  it('resolves us- stand ids in StandProxy only for machines the user may use', async () => {
    let access: Array<{ agentId: string; name: string; access: 'owner' }> = [{ agentId: 'm1', name: 'Mac', access: 'owner' }]
    const db = { machines: { listUserMachineAccess: async () => access } }
    const s = new UserStands({ db: db as never, machines: { isOnline: () => true } as never, previews: {} as never, reservedPorts: [] })
    const proxy = new StandProxy({
      secret: 'secret', ports: [await freePort()], member: async () => { throw new Error('member must not be asked for user stands') },
      stand: async () => { throw new Error('project resolver must not be asked') }, userStand: (user, stand) => s.target(user, stand),
      session: async cookie => cookie.includes('vc_session=alice') ? 'alice' : null, connect: () => { throw new Error('no tunnel') }
    })
    try {
      await expect(proxy.access('alice', '', userStandId('m2', 5173), '127.0.0.1:25273')).rejects.toThrow('machine_forbidden')
      await expect(proxy.access('alice', '', userStandId('m1', 5173), '127.0.0.1:25273', 5174)).rejects.toThrow('invalid_stand_access')
      const lease = await proxy.access('alice', 'ignored', userStandId('m1', 5173), '127.0.0.1:25273')
      // Machine access is re-checked per request: once the share is gone, the lease stops answering.
      access = []
      const response = await fetch(lease.url, { headers: { cookie: 'vc_session=alice', connection: 'close' } })
      expect(response.status).toBe(401)
      // Make releases a lease it no longer shows: the port is free at once, other users' leases stay.
      expect(await proxy.release('bob', userStandId('m1', 5173))).toBe(0)
      expect(await proxy.release('alice', userStandId('m1', 5173))).toBe(1)
      await expect(fetch(lease.url, { headers: { cookie: 'vc_session=alice', connection: 'close' } })).rejects.toThrow()
    } finally { await proxy.close() }
  })

  it('previews an external URL through a ue- lease keeping the stand path, and refuses private hosts', async () => {
    const leases: string[] = []
    const s = new UserStands({ db: {} as never, machines: {} as never, previews: {} as never, reservedPorts: [],
      externalGuard: { allowPrivate: false, lookup: async () => [{ address: '93.184.216.34', family: 4 }] },
      previewAccess: async (_user, stand) => { leases.push(stand); return { url: 'http://core.example:24001/' } } })
    expect(await s.userStand('alice', { op: 'preview', url: 'https://stg-02.mrdstaging.com/webapp/?a=1' }))
      .toEqual({ url: 'http://core.example:24001/webapp/?a=1', interactive: true })
    expect(leases[0]).toMatch(/^ue-[a-f0-9]{32}$/)
    expect(await s.target('alice', leases[0]!)).toMatchObject({ kind: 'external', origin: 'https://stg-02.mrdstaging.com', address: '93.184.216.34' })
    await expect(s.userStand('alice', { op: 'preview', url: 'http://10.0.0.1/' })).rejects.toThrow('stand_url_forbidden')
    await expect(s.userStand('alice', { op: 'preview', url: 'ftp://stg.example.com/' })).rejects.toThrow('stand_url_forbidden')
  })

  it('runs Git only at the root of a stand folder, honours the gate and access, and releases leases', async () => {
    const commands: string[] = []
    let allowed = true
    const released: string[] = []
    const { folder, stands: s } = stands(undefined, {
      gate: async ({ command }) => { commands.push(command); return { allowed } },
      releaseAccess: async (_user, stand) => { released.push(stand) }
    })
    const git = (operation: Record<string, unknown>, target = folder) => s.userStand('alice', { op: 'git', machineId: 'm1', folder: target, operation } as never)
    await expect(git({ op: 'status' })).rejects.toThrow('not_a_repository')
    const sh = (command: string) => new Promise<void>((resolve, reject) => execFile('sh', ['-c', command], { cwd: folder }, error => error ? reject(error) : resolve()))
    await sh('git init -q -b main && git -c user.name=t -c user.email=t@t commit -q --allow-empty -m init && mkdir -p sub && printf x > sub/a.txt')
    expect(await git({ op: 'status' })).toEqual({ git: { op: 'status', ok: true, branch: 'main', files: [{ status: '??', path: 'sub/a.txt' }] } })
    // A subfolder of a repository is not a stand repository: add -A would reach outside it.
    await expect(git({ op: 'status' }, path.join(folder, 'sub'))).rejects.toThrow('not_a_repository')
    expect(await git({ op: 'create_branch', name: 'feat/n' })).toEqual({ git: { op: 'create_branch', ok: true, branch: 'feat/n' } })
    const commit = await git({ op: 'commit', message: 'Add a', files: ['sub/a.txt'] }) as { git: { ok: boolean; commit: string; branch: string } }
    expect(commit.git).toMatchObject({ ok: true, branch: 'feat/n', commit: expect.stringMatching(/^[0-9a-f]{40}$/) })
    expect((await git({ op: 'branches' }) as { git: { branches: unknown } }).git.branches).toEqual([{ name: 'feat/n', current: true }, { name: 'main', current: false }])
    expect(await git({ op: 'checkout', name: 'missing' })).toMatchObject({ git: { op: 'checkout', ok: false } })
    expect((await git({ op: 'commit', message: 'Nothing' }) as { git: { ok: boolean } }).git.ok).toBe(false)
    // Paths outside the folder, option-like branches and .git never reach the machine.
    for (const bad of [{ op: 'commit', message: 'x', files: ['../x'] }, { op: 'commit', message: 'x', files: ['.git/config'] }, { op: 'checkout', name: '--orphan' }, { op: 'push', name: '--all' }])
      await expect(git(bad)).rejects.toThrow('invalid_user_stand')
    // User data travels in environment variables, never in the script text.
    expect(commands.find(command => command.includes('Add a'))).toContain("export VC_GIT_MESSAGE='Add a'")
    allowed = false
    await expect(git({ op: 'status' })).rejects.toThrow('stand_command_forbidden')

    expect(await s.userStand('alice', { op: 'release', machineId: 'm1', port: 5173 })).toEqual({ ok: true })
    expect(await s.userStand('alice', { op: 'release', url: 'https://stg.example.com/app' })).toEqual({ ok: true })
    expect(released).toEqual([userStandId('m1', 5173), externalUserStandId('https://stg.example.com')])
  }, 30_000)

  it('refuses Git mutations on a read-only machine share', async () => {
    const { folder, stands: s } = stands([{ agentId: 'm1', name: 'Mac', access: 'read' }])
    await expect(s.userStand('alice', { op: 'git', machineId: 'm1', folder, operation: { op: 'commit', message: 'x' } })).rejects.toThrow('machine_forbidden')
    await expect(s.userStand('alice', { op: 'git', machineId: 'm1', folder, operation: { op: 'status' } })).rejects.toThrow('not_a_repository')
  })
})
