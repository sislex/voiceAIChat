import type { GithubRepo } from './github.js'
import type { EnvironmentsRepo } from './environments.js'
// Основа доменных репозиториев: общее соединение, генераторы id/времени и доступ к соседям.
// Файл получен разрезанием бывшего VoiceChatDb (apps/server/src/db/database.ts) по владению таблицами;
// карта владения — ./ownership.ts, правила — docs/plans/db-repositories.md.
import type { Sql } from "@sislexa/identity/storage-sql/types"
import type { Lane } from "@sislexa/identity/storage-sql/lane"

const TRACE = process.env.VC_SQL_TRACE === '1'
import type { IdentityRepo } from "@sislexa/identity/server/store/identity"
import type { SettingsRepo } from './settings.js'
import type { LlmRepo } from './llm.js'
import type { StudioVariablesRepo } from './studioVariables.js'
import type { FreshnessRepo } from './freshness.js'
import type { ChatRepo } from './chat.js'
import type { MachinesRepo } from './machines.js'
import type { ProjectsRepo } from './projects.js'
import type { TasksRepo } from './tasks.js'
import type { CiRepo } from './ci.js'
import type { QaRepo } from './qa.js'
import type { ReleasesRepo } from './releases.js'
import type { MemoryRepo } from './memory.js'
import type { KbRepo } from './kb.js'

/** Все доменные репозитории одной БД; соседи доступны через this.repos, чтобы кросс-доменные обращения были видны глазами и гейту. */
export interface Repos {
  readonly github: GithubRepo
  readonly identity: IdentityRepo
  readonly settings: SettingsRepo
  readonly llm: LlmRepo
  readonly studioVariables: StudioVariablesRepo
  readonly freshness: FreshnessRepo
  readonly chat: ChatRepo
  readonly machines: MachinesRepo
  readonly environments: EnvironmentsRepo
  readonly projects: ProjectsRepo
  readonly tasks: TasksRepo
  readonly ci: CiRepo
  readonly qa: QaRepo
  readonly releases: ReleasesRepo
  readonly memory: MemoryRepo
  readonly kb: KbRepo
}

/** Общее состояние одного соединения: репозитории не владеют им, а делят. */
export interface RepoContext {
  /** Адаптер базы (SQLite или Postgres) — репозитории пишут SQL в диалекте SQLite, различия закрывает адаптер. */
  readonly sql: Sql
  readonly newId: () => string
  readonly now: () => number
  /** Close-события WebSocket могут прийти после teardown; закрытую БД больше не трогаем. */
  closed: boolean
  repos: Repos
}

/**
 * Асинхронный порт репозитория: те же методы, но каждый возвращает Promise. Сервер
 * говорит с данными только через порты (db.chat, db.tasks, …), поэтому реализацию
 * домена можно заменить на удалённую, не трогая вызывающих. Репозитории и сами
 * асинхронны (один код на SQLite и Postgres); порт добавляет к ним ожидание готовности
 * базы — схема и миграции применяются после конструктора.
 */
export type AsyncPort<T> = {
  [K in keyof T as T[K] extends (...args: never[]) => unknown ? K : never]: T[K] extends (...args: infer A) => infer R
    ? (...args: A) => Promise<Awaited<R>>
    : never
}

/**
 * Оборачивает синхронный репозиторий в AsyncPort. Прокси, а не сгенерированные
 * обёртки: у 500+ методов один и тот же контракт, и его не нужно поддерживать
 * руками. Присваивание в порт (моки в тестах, vi.spyOn) уходит в сам репозиторий,
 * поэтому подмена метода видна и через порт, и соседям через this.repos.
 */
export interface AsyncPortOptions {
  /** Ожидание готовности базы (схема, миграции); undefined — уже готова, ждать нечего. */
  ready?: () => Promise<void> | undefined
  /** Полоса SQLite: методы по одному, в порядке вызова (см. sql/lane.ts). */
  lane?: Lane
}

export function asyncPort<T extends object>(impl: T, opts: AsyncPortOptions = {}): AsyncPort<T> {
  const cache = new Map<PropertyKey, unknown>()
  return new Proxy(impl, {
    get(target, key) {
      const value = Reflect.get(target, key) as unknown
      if (typeof value !== 'function') return value
      let wrapped = cache.get(key)
      if (!wrapped || (wrapped as { impl?: unknown }).impl !== value) {
        const fn = value as (...args: unknown[]) => unknown
        const invoke = async (args: unknown[]): Promise<unknown> => {
          if (!TRACE) return fn.apply(target, args)
          // VC_SQL_TRACE=1: вход/выход метода порта — искать зависший вызов или очередь полосы.
          console.error(`[port →] ${String(key)} pending=${opts.lane?.pending ?? 0}`)
          try { return await fn.apply(target, args) } finally { console.error(`[port ←] ${String(key)}`) }
        }
        const call = (args: unknown[]) => (opts.lane ? opts.lane.run(() => invoke(args)) : invoke(args))
        // Без ожидания, когда база готова: тело метода стартует синхронно, порядок вызовов — порядок выполнения.
        const w = (...args: unknown[]) => { const r = opts.ready?.(); return r ? r.then(() => call(args)) : call(args) }
        ;(w as unknown as { impl: unknown }).impl = value
        wrapped = w
        cache.set(key, wrapped)
      }
      return wrapped
    },
    set(target, key, value) {
      cache.delete(key)
      return Reflect.set(target, key, value)
    }
  }) as unknown as AsyncPort<T>
}

/** Асинхронные порты всех доменов — то, что видит сервер (db.chat, db.tasks, …). */
export type Ports = { [K in keyof Repos]: AsyncPort<Repos[K]> }

/**
 * Замена порта домена другой реализацией (другой движок, удалённый сервис). Фабрика
 * получает уже собранные порты соседей: реализация на другом движке спрашивает членство
 * в проекте через `ports.projects`, а не через общее соединение SQLite, которого у неё нет.
 */
export type PortOverrides = { [K in keyof Ports]?: (ports: Ports) => Ports[K] }

export abstract class BaseRepo {
  protected readonly sql: Sql
  protected readonly newId: () => string
  protected readonly now: () => number
  constructor(private readonly ctx: RepoContext) {
    this.sql = ctx.sql
    this.newId = ctx.newId
    this.now = ctx.now
  }
  protected get closed(): boolean { return this.ctx.closed }
  protected get repos(): Repos { return this.ctx.repos }
}
