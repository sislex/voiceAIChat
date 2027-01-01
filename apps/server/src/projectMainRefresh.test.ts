// Синхронизация общей копии проекта перед ходом модели (`ensureProjectMainCurrent` в server.ts):
// скрипт ядра, который исполняет машина проекта. Живёт в ядре, потому что копию обновляет ядро —
// канбан только просит об этом портом `KanbanCore.ensureProjectMainCurrent`.
import { describe, it, expect } from 'vitest'
import { execFileSync, execSync, spawnSync } from 'node:child_process'
import { syncProjectWithRetry } from './projectSync.js'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { projectMainRefreshScript } from './server.js'

describe('синхронизация общей базовой ветки перед подготовкой', () => {
  it('совместима с zsh и fast-forward обновляет отставший main до origin/main', () => {
    const script = projectMainRefreshScript('/srv/project', 'main')

    expect(script).toContain('worktree_status="$(git -C "$repo" status --porcelain --untracked-files=all)"')
    expect(script).not.toMatch(/(?:^|\n)status=/)
    expect(script).toContain('origin "+refs/heads/${base}:refs/remotes/origin/${base}"')
    expect(script).not.toContain('$base:refs')
    const fetch = script.indexOf(' fetch --quiet --no-tags origin ')
    expect(fetch).toBeGreaterThan(-1)
    expect(fetch).toBeLessThan(script.indexOf(' merge --ff-only --no-stat "refs/remotes/origin/$base"'))
    expect(script).toContain('test "$local_sha" = "$remote_sha"')
  })

  /** Общая копия проекта: origin + свежий клон на базовой ветке. */
  function seedSharedCheckout(prefix: string): { root: string; origin: string; seed: string; checkout: string; head: string; git: (...args: string[]) => string } {
    const root = mkdtempSync(join(tmpdir(), prefix))
    const origin = join(root, 'origin.git')
    const seed = join(root, 'seed')
    const checkout = join(root, 'checkout')
    const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' }).trim()
    git('init', '--bare', origin)
    git('init', '-b', 'main', seed)
    git('-C', seed, 'config', 'user.email', 'test@example.com')
    git('-C', seed, 'config', 'user.name', 'Test')
    writeFileSync(join(seed, 'value.txt'), 'one\n')
    git('-C', seed, 'add', 'value.txt')
    git('-C', seed, 'commit', '-m', 'first')
    git('-C', seed, 'remote', 'add', 'origin', origin)
    git('-C', seed, 'push', '-u', 'origin', 'main')
    git('clone', '--branch', 'main', origin, checkout)
    return { root, origin, seed, checkout, head: git('-C', seed, 'rev-parse', 'HEAD'), git }
  }

  it('keeps AUTOHEAL and BASE_SHA within the 200 KiB agent limit on a large fast-forward', async () => {
    const { root, seed, checkout, head, git } = seedSharedCheckout('vc-large-ff-')
    try {
      const cap = 200 * 1024
      for (let i = 0; i < 1000; i++) {
        writeFileSync(join(seed, `${i}-${'x'.repeat(180)}.txt`), 'new\n')
      }
      git('-C', seed, 'add', '.')
      git('-C', seed, 'commit', '-m', 'large update')
      git('-C', seed, 'push', 'origin', 'main')
      const target = git('-C', seed, 'rev-parse', 'HEAD')
      expect(Buffer.byteLength(git('-C', seed, 'diff', '--stat', '--summary', head, target))).toBeGreaterThan(cap)
      writeFileSync(join(checkout, 'scratch.txt'), 'local')
      const { status, stdout, stderr } = spawnSync('/bin/sh', ['-c', projectMainRefreshScript(checkout, 'main')])
      expect(status).toBe(0)
      expect(git('-C', checkout, 'rev-parse', 'HEAD')).toBe(target)
      const output = Buffer.concat([stderr, stdout])
      const result = await syncProjectWithRetry(async () => ({
        exitCode: status, timedOut: false, output: output.subarray(0, cap).toString()
      }))
      expect(result.baseSha).toBe(target)
      expect(result.autoHealed).toContain('scratch.txt')
      expect(output.length).toBeLessThanOrEqual(cap)
    } finally { rmSync(root, { recursive: true, force: true }) }
  }, 30_000)

  it('preserves fetch errors and never reports a SHA on failure', () => {
    const { root, checkout, git } = seedSharedCheckout('vc-fetch-error-')
    try {
      git('-C', checkout, 'remote', 'set-url', 'origin', join(root, 'missing.git'))
      const result = spawnSync('/bin/sh', ['-c', projectMainRefreshScript(checkout, 'main')], { encoding: 'utf8' })
      expect(result.status).not.toBe(0)
      expect(result.stderr).toContain('missing.git')
      expect(result.stdout).not.toContain('BASE_SHA=')
    } finally { rmSync(root, { recursive: true, force: true }) }
  })

  it('finds a fast-forward hidden by a shallow boundary without creating a backup', () => {
    const { root, seed, checkout, git } = seedSharedCheckout('vc-shallow-ff-')
    try {
      git('-C', seed, 'commit', '--allow-empty', '-m', 'remote')
      git('-C', seed, 'push', 'origin', 'main')
      git('-C', checkout, 'fetch', '--depth=1', 'origin', 'main')
      expect(spawnSync('git', ['-C', checkout, 'merge-base', 'HEAD', 'origin/main']).status).toBe(1)
      const output = execSync(projectMainRefreshScript(checkout, 'main'), { shell: '/bin/sh', encoding: 'utf8' })
      expect(output).toContain('BASE_SHA=' + git('-C', seed, 'rev-parse', 'HEAD'))
      expect(git('-C', checkout, 'branch', '--list', 'backup/*')).toBe('')
    } finally { rmSync(root, { recursive: true, force: true }) }
  })

  it.each(['clean', 'dirty', 'foreign'])('deepens a shallow copy before recovering unrelated history (%s)', async mode => {
    const dirty = mode === 'dirty'
    const { root, seed, checkout, git, origin } = seedSharedCheckout('vc-shallow-')
    try {
      git('-C', seed, 'commit', '--allow-empty', '-m', 'old tip')
      git('-C', seed, 'push', 'origin', 'main')
      git('-C', checkout, 'fetch', '--depth=1', 'origin', 'main')
      git('-C', checkout, 'reset', '--keep', 'origin/main')
      expect(git('-C', checkout, 'rev-parse', '--is-shallow-repository')).toBe('true')
      writeFileSync(join(checkout, 'value.txt'), 'local commit')
      git('-C', checkout, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-am', 'local')
      const local = git('-C', checkout, 'rev-parse', 'HEAD')
      if (dirty) {
        writeFileSync(join(checkout, 'value.txt'), 'unfinished')
        writeFileSync(join(checkout, 'scratch.txt'), 'untracked')
      }

      // Replace the upstream root so even the full history has no merge base.
      git('-C', seed, 'checkout', '--orphan', 'replacement')
      git('-C', seed, 'commit', '-m', 'new root')
      git('-C', seed, 'commit', '--allow-empty', '-m', 'next')
      git('-C', seed, 'push', 'origin', '+HEAD:main')
      const target = git('-C', seed, 'rev-parse', 'HEAD')
      const script = projectMainRefreshScript(checkout, 'main', mode === 'foreign' ? 'different.git' : origin)
      const result = spawnSync('/bin/sh', ['-c', script], { encoding: 'utf8' })
      const backup = git('-C', checkout, 'branch', '--list', 'backup/*')
      if (mode === 'foreign') {
        expect(result.status).toBe(68)
        expect(backup).toBe('')
        expect(git('-C', checkout, 'rev-parse', 'HEAD')).toBe(local)
      } else if (dirty) {
        expect(result.status).toBe(66)
        expect(backup).toBe('')
        expect(git('-C', checkout, 'rev-parse', 'HEAD')).toBe(local)
        git('-C', checkout, 'stash', 'apply')
        expect(readFileSync(join(checkout, 'value.txt'), 'utf8')).toBe('unfinished')
        expect(readFileSync(join(checkout, 'scratch.txt'), 'utf8')).toBe('untracked')
      } else {
        expect(result.status, result.stderr).toBe(0)
        expect(git('-C', checkout, 'rev-parse', '--is-shallow-repository')).toBe('false')
        expect(backup).toMatch(/^backup\/main-\d{8}-\d{6}$/)
        expect(git('-C', checkout, 'rev-parse', backup)).toBe(local)
        expect(git('-C', checkout, 'rev-parse', 'HEAD')).toBe(target)
        const synced = await syncProjectWithRetry(async () => ({ exitCode: result.status, timedOut: false, output: result.stdout }))
        expect(synced).toMatchObject({ baseSha: target, autoHealed: expect.stringContaining(backup) })
      }
    } finally { rmSync(root, { recursive: true, force: true }) }
  })

  it('rejects both a local-only commit and divergent history', () => {
    const { root, seed, checkout, git } = seedSharedCheckout('vc-diverged-')
    try {
      git('-C', checkout, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '--allow-empty', '-m', 'local')
      const script = projectMainRefreshScript(checkout, 'main')
      const ahead = spawnSync('/bin/sh', ['-c', script], { encoding: 'utf8' })
      expect(ahead.status).toBe(68)
      expect(ahead.stderr).toContain('не совпадает с origin/main')
      expect(ahead.stdout).not.toContain('BASE_SHA=')

      git('-C', seed, 'commit', '--allow-empty', '-m', 'remote')
      git('-C', seed, 'push', 'origin', 'main')
      rmSync(join(checkout, '.git', 'vc-autosync-fetch-main'))
      const diverged = spawnSync('/bin/sh', ['-c', script], { encoding: 'utf8' })
      expect(diverged.status).not.toBe(0)
      expect(diverged.stderr).not.toBe('')
      expect(diverged.stdout).not.toContain('BASE_SHA=')
    } finally { rmSync(root, { recursive: true, force: true }) }
  })

  // @testCase TC-3
  it('prepares a conversation checkout from origin/dev while main has a different history', () => {
    const { root, seed, checkout, head, git } = seedSharedCheckout('vc-dev-base-')
    try {
      git('-C', seed, 'checkout', '-b', 'dev')
      writeFileSync(join(seed, 'dev.txt'), 'dev')
      git('-C', seed, 'add', '.')
      git('-C', seed, 'commit', '-m', 'dev')
      git('-C', seed, 'push', 'origin', 'dev')
      const dev = git('-C', seed, 'rev-parse', 'HEAD')
      const output = execSync(projectMainRefreshScript(checkout, 'dev'), { shell: '/bin/sh', encoding: 'utf8' })
      expect(output).toContain(`BASE_SHA=${dev}`)
      expect(git('-C', checkout, 'rev-parse', 'HEAD')).toBe(dev)
      expect(git('-C', checkout, 'rev-parse', 'origin/main')).toBe(head)
      git('-C', checkout, 'checkout', '-b', 'TASK-DEV', 'origin/dev')
      expect(git('-C', checkout, 'rev-parse', 'HEAD')).toBe(dev)
      expect(() => execSync(projectMainRefreshScript(checkout, 'missing'), { shell: '/bin/sh', stdio: 'pipe' })).toThrow()
    } finally { rmSync(root, { recursive: true, force: true }) }
  })

  it('грязную копию лечит автоматически: правки уезжают в stash, синхронизация продолжается', () => {
    const { root, checkout, head, git } = seedSharedCheckout('vc-main-dirty-')
    try {
      // Незакоммиченная правка и неотслеживаемый файл: оба должны быть спрятаны.
      writeFileSync(join(checkout, 'value.txt'), 'local\n')
      writeFileSync(join(checkout, 'scratch.log'), 'temp\n')

      const output = execSync(projectMainRefreshScript(checkout, 'main'), { shell: '/bin/sh', stdio: 'pipe', encoding: 'utf8' })

      expect(output).toContain(`BASE_SHA=${head}`)
      const autoheal = output.match(/AUTOHEAL=(.*)/)?.[1] ?? ''
      expect(autoheal).toContain('2 зап.')
      expect(autoheal).toContain('value.txt')
      expect(autoheal).toContain('scratch.log')
      // Копия действительно чистая и на базовой ветке — подготовка не блокируется.
      expect(git('-C', checkout, 'status', '--porcelain', '--untracked-files=all')).toBe('')
      expect(git('-C', checkout, 'branch', '--show-current')).toBe('main')

      // Ничего не потеряно: stash назван в отчёте, и по нему правки возвращаются.
      const stashName = autoheal.match(/vc-autosync-[0-9]{8}-[0-9]{6}/)?.[0]
      expect(stashName).toBeTruthy()
      expect(git('-C', checkout, 'stash', 'list')).toContain(stashName!)
      git('-C', checkout, 'stash', 'apply', `stash^{/${stashName}}`)
      expect(readFileSync(join(checkout, 'value.txt'), 'utf8')).toBe('local\n')
      expect(readFileSync(join(checkout, 'scratch.log'), 'utf8')).toBe('temp\n')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('копию, оставленную на ветке задачи или в detached HEAD, возвращает на базовую ветку', () => {
    const { root, checkout, head, git } = seedSharedCheckout('vc-main-branch-')
    try {
      // Так копия выглядит после Git-панели или чата задачи: чужая ветка и правка.
      git('-C', checkout, 'checkout', '-b', 'CHAT-407')
      writeFileSync(join(checkout, 'value.txt'), 'branch work\n')

      const output = execSync(projectMainRefreshScript(checkout, 'main'), { shell: '/bin/sh', stdio: 'pipe', encoding: 'utf8' })

      expect(output).toContain(`BASE_SHA=${head}`)
      expect(output).toContain('копия возвращена на main с ветки «CHAT-407»')
      expect(git('-C', checkout, 'branch', '--show-current')).toBe('main')
      expect(git('-C', checkout, 'status', '--porcelain', '--untracked-files=all')).toBe('')

      // Detached HEAD (например после `git worktree add --detach`) — тот же путь.
      git('-C', checkout, 'checkout', '--detach', head)
      const detached = execSync(projectMainRefreshScript(checkout, 'main'), { shell: '/bin/sh', stdio: 'pipe', encoding: 'utf8' })
      expect(detached).toContain('копия возвращена на main с ветки «detached HEAD»')
      expect(git('-C', checkout, 'branch', '--show-current')).toBe('main')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('когда спрятать изменения нельзя, останавливается и называет мешающие файлы', () => {
    const { root, seed, checkout, git } = seedSharedCheckout('vc-main-unstashable-')
    try {
      // Незавершённый merge с конфликтом: индекс unmerged, и git отказывает stash.
      git('-C', seed, 'checkout', '-b', 'aside')
      writeFileSync(join(seed, 'value.txt'), 'aside\n')
      git('-C', seed, 'commit', '-am', 'aside')
      git('-C', seed, 'push', 'origin', 'aside')
      git('-C', checkout, 'fetch', 'origin', 'aside')
      writeFileSync(join(checkout, 'value.txt'), 'local\n')
      git('-C', checkout, 'config', 'user.email', 'test@example.com')
      git('-C', checkout, 'config', 'user.name', 'Test')
      git('-C', checkout, 'commit', '-am', 'local')
      try { execFileSync('git', ['-C', checkout, 'merge', 'origin/aside'], { stdio: 'pipe' }) } catch { /* конфликт ожидаем */ }
      expect(git('-C', checkout, 'status', '--porcelain')).toContain('UU')

      let message = ''
      try {
        execSync(projectMainRefreshScript(checkout, 'main'), { shell: '/bin/sh', stdio: 'pipe' })
      } catch (error) {
        message = String((error as { stderr?: Buffer }).stderr ?? '')
      }
      expect(message).toContain('спрятать их в stash не удалось')
      expect(message).toContain(checkout)
      expect(message).toContain('Изменено записей: 1')
      expect(message).toContain('value.txt')
      // Конфликт не тронут: молча ломать чужой merge автолечение не имеет права.
      expect(git('-C', checkout, 'status', '--porcelain')).toContain('UU')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('обновляет реальную локальную main из origin/main без склеенной ссылки', () => {
    const root = mkdtempSync(join(tmpdir(), 'vc-main-sync-'))
    const origin = join(root, 'origin.git')
    const seed = join(root, 'seed')
    const checkout = join(root, 'checkout')
    const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' }).trim()
    try {
      git('init', '--bare', origin)
      git('init', '-b', 'main', seed)
      git('-C', seed, 'config', 'user.email', 'test@example.com')
      git('-C', seed, 'config', 'user.name', 'Test')
      writeFileSync(join(seed, 'value.txt'), 'one\n')
      git('-C', seed, 'add', 'value.txt')
      git('-C', seed, 'commit', '-m', 'first')
      git('-C', seed, 'remote', 'add', 'origin', origin)
      git('-C', seed, 'push', '-u', 'origin', 'main')
      git('clone', '--branch', 'main', origin, checkout)

      writeFileSync(join(seed, 'value.txt'), 'two\n')
      git('-C', seed, 'commit', '-am', 'second')
      git('-C', seed, 'push', 'origin', 'main')
      const remoteHead = git('-C', seed, 'rev-parse', 'HEAD')

      execSync(projectMainRefreshScript(checkout, 'main'), { shell: '/bin/sh', stdio: 'pipe' })

      expect(git('-C', checkout, 'rev-parse', 'HEAD')).toBe(remoteHead)
      expect(git('-C', checkout, 'rev-parse', 'refs/remotes/origin/main')).toBe(remoteHead)
      expect(git('-C', checkout, 'for-each-ref', '--format=%(refname)')).not.toContain('refs/heads/mainefs/remotes/origin/main')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('пустой или отсутствующий projectWorkdir клонирует по gitUrl, непустой чужой каталог отвергает', () => {
    const root = mkdtempSync(join(tmpdir(), 'vc-main-bootstrap-'))
    const origin = join(root, 'origin.git')
    const seed = join(root, 'seed')
    const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' }).trim()
    try {
      git('init', '--bare', origin)
      git('init', '-b', 'main', seed)
      git('-C', seed, 'config', 'user.email', 'test@example.com')
      git('-C', seed, 'config', 'user.name', 'Test')
      writeFileSync(join(seed, 'value.txt'), 'one\n')
      git('-C', seed, 'add', 'value.txt')
      git('-C', seed, 'commit', '-m', 'first')
      git('-C', seed, 'remote', 'add', 'origin', origin)
      git('-C', seed, 'push', '-u', 'origin', 'main')
      const remoteHead = git('-C', seed, 'rev-parse', 'HEAD')

      // Так выглядит каталог после привязки машины: materialize сделал только mkdir.
      const empty = join(root, 'projects', 'p1', 'worktree')
      mkdirSync(empty, { recursive: true })
      const fromEmpty = execSync(projectMainRefreshScript(empty, 'main', origin), { shell: '/bin/sh', stdio: 'pipe', encoding: 'utf8' })
      expect(fromEmpty).toContain(`BASE_SHA=${remoteHead}`)
      expect(git('-C', empty, 'branch', '--show-current')).toBe('main')
      expect(git('-C', empty, 'config', '--get', 'remote.origin.url')).toBe(origin)

      const missing = join(root, 'projects', 'p2', 'worktree')
      const fromMissing = execSync(projectMainRefreshScript(missing, 'main', origin), { shell: '/bin/sh', stdio: 'pipe', encoding: 'utf8' })
      expect(fromMissing).toContain(`BASE_SHA=${remoteHead}`)

      // Повторный вызов на уже склонированном каталоге — обычный fast-forward, без клона.
      const again = execSync(projectMainRefreshScript(empty, 'main', origin), { shell: '/bin/sh', stdio: 'pipe', encoding: 'utf8' })
      expect(again).toContain(`BASE_SHA=${remoteHead}`)
      expect(again).not.toContain('AUTOHEAL=')

      // Без gitUrl пустой каталог — прежняя ошибка «не Git-репозиторий».
      const noUrl = join(root, 'projects', 'p3', 'worktree')
      mkdirSync(noUrl, { recursive: true })
      expect(() => execSync(projectMainRefreshScript(noUrl, 'main'), { shell: '/bin/sh', stdio: 'pipe' })).toThrow(/не является Git-репозиторием/)

      // Непустой каталог без репозитория не перезаписывается даже при известном gitUrl.
      const foreign = join(root, 'projects', 'p4', 'worktree')
      mkdirSync(foreign, { recursive: true })
      writeFileSync(join(foreign, 'notes.txt'), 'чужое\n')
      expect(() => execSync(projectMainRefreshScript(foreign, 'main', origin), { shell: '/bin/sh', stdio: 'pipe' })).toThrow(/не является Git-репозиторием/)
      expect(readFileSync(join(foreign, 'notes.txt'), 'utf8')).toBe('чужое\n')

      // Подкаталог чужого репозитория — не корень рабочего дерева, а значит не копия проекта.
      const nested = join(seed, 'nested')
      mkdirSync(nested)
      writeFileSync(join(nested, 'x.txt'), 'x\n')
      expect(() => execSync(projectMainRefreshScript(nested, 'main', origin), { shell: '/bin/sh', stdio: 'pipe' })).toThrow(/не является Git-репозиторием/)

      // Каталог от `git worktree add` — полноценный корень с `.git`-файлом, принимается.
      git('-C', seed, 'branch', 'aside')
      git('-C', seed, 'checkout', 'aside')
      const linked = join(root, 'linked')
      git('-C', seed, 'worktree', 'add', linked, 'main')
      const fromLinked = execSync(projectMainRefreshScript(linked, 'main', origin), { shell: '/bin/sh', stdio: 'pipe', encoding: 'utf8' })
      expect(fromLinked).toContain(`BASE_SHA=${remoteHead}`)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
  it('reuses a fetch made less than two minutes ago and still heals the copy locally', () => {
    const { root, seed, checkout, head, git } = seedSharedCheckout('vc-fetch-throttle-')
    try {
      expect(execSync(projectMainRefreshScript(checkout, 'main'), { shell: '/bin/sh', stdio: 'pipe', encoding: 'utf8' })).toContain(`BASE_SHA=${head}`)
      // origin moves on right after the first sync.
      writeFileSync(join(seed, 'later.txt'), 'later')
      git('-C', seed, 'add', '.')
      git('-C', seed, 'commit', '-m', 'later')
      git('-C', seed, 'push', 'origin', 'main')
      const later = git('-C', seed, 'rev-parse', 'HEAD')
      // A turn within the window does not go to the network, but a dirty copy is still stashed.
      writeFileSync(join(checkout, 'scratch.txt'), 'left by a previous turn')
      const second = execSync(projectMainRefreshScript(checkout, 'main'), { shell: '/bin/sh', stdio: 'pipe', encoding: 'utf8' })
      expect(second).toContain(`BASE_SHA=${head}`)
      expect(second).toContain('AUTOHEAL=')
      expect(git('-C', checkout, 'status', '--porcelain', '--untracked-files=all')).toBe('')
      // Once the stamp is gone (or older than two minutes) the next turn fetches again.
      rmSync(join(checkout, '.git', 'vc-autosync-fetch-main'))
      expect(execSync(projectMainRefreshScript(checkout, 'main'), { shell: '/bin/sh', stdio: 'pipe', encoding: 'utf8' })).toContain(`BASE_SHA=${later}`)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
