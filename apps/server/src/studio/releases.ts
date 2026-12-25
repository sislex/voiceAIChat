import type { SharedMode, StudioRelease, StudioReleaseCommand, StudioReleaseJob,
  StudioReleasePlan, StudioReleaseResult } from '@voicechat/shared'
import type { VoiceChatDb } from '../db/database.js'
import { verifiedModeRuns } from './modeCompatibility.js'
import { modeEnvironment } from './modeEnvironment.js'

const key = (id: string) => 'studio.release.v1.' + Buffer.from(id).toString('hex')
export function conflict(error: string): never {
  throw Object.assign(new Error(error), { statusCode: 409 })
}

export async function readRelease(db: VoiceChatDb, id: string): Promise<StudioRelease | null> {
  const raw = await db.settings.getAppConfig(key(id))
  return raw ? JSON.parse(raw) : null
}

// Re-evaluate the transition after a concurrent assignment or stop.
async function update<T>(db: VoiceChatDb, id: string, change: (release: StudioRelease) => T | Promise<T>) {
  for (;;) {
    const raw = await db.settings.getAppConfig(key(id))
    if (!raw) conflict('missing_release')
    const release: StudioRelease = JSON.parse(raw)
    const result = await change(release)
    if (await db.settings.compareStudioExperiment(key(id), raw, JSON.stringify(release))) return result
  }
}

export async function revision(db: VoiceChatDb, mode: SharedMode, version: number): Promise<SharedMode | null> {
  if (mode.version === version) return mode
  const prior = (await db.settings.studioModeHistory(mode.id)).find(({ content }) =>
    content.version === version && content.createdAt === mode.createdAt && content.createdBy === mode.createdBy)?.content
  // Historical grants never authorize execution.
  return prior && !prior.archived && prior.assistantMode === mode.assistantMode
    ? { ...prior, grants: mode.grants } : null
}

export async function launch(db: VoiceChatDb, mode: SharedMode, plan: StudioReleasePlan) {
  if (mode.version !== plan.version) conflict('stale_version')
  const incompatible = await revision(db, mode, plan.previousVersion) ? [] : ['previousVersion']
  if (incompatible.length && plan.disable === 'rollback') conflict('incompatible_previous_version')
  const release: StudioRelease = { plan, startedAt: Date.now(), version: plan.version, cycle: 1,
    stage: 'internal', status: 'active', jobs: [], stops: [], checks: [], incompatible }
  if (!await db.settings.compareStudioExperiment(key(mode.id), null, JSON.stringify(release))) conflict('already_planned')
  return release
}

export function selection(release: StudioRelease, userId: string) {
  const { plan, stage, cycle, status } = release
  if (status === 'closed' || status === 'stopped') conflict('release_unavailable')
  const count = stage === 'internal' ? plan.internalCount : stage === 'pilot' ? plan.pilotCount : plan.audience.length
  const previous = release.jobs.find(j => j.cycle === cycle && j.userId === userId)
  const group: StudioReleaseJob['group'] = status === 'restored' ? 'fallback' : previous?.group ??
    (plan.audience.slice(0, count).includes(userId) ? 'candidate' : plan.control.includes(userId) ? 'control' : 'fallback')
  const version = group === 'candidate' ? release.version : plan.previousVersion
  return { version, group, stage, cycle }
}

export function assign(db: VoiceChatDb, mode: SharedMode, userId: string, jobId: string, expectedVersion?: number) {
  return update(db, mode.id, async release => {
    if (release.jobs.some(j => j.jobId === jobId)) conflict('duplicate_job')
    const { version, group, stage, cycle } = selection(release, userId)
    if (expectedVersion !== undefined && version !== expectedVersion) conflict('release_changed')
    const selected = await revision(db, mode, version)
    if (!selected) conflict('incompatible_version')
    const job: StudioReleaseJob = { jobId, userId, version, stage, cycle, group }
    release.jobs.push(job)
    return { selected, job }
  })
}

function sample(release: StudioRelease, group: StudioReleaseJob['group'], stage: StudioReleaseJob['stage']) {
  const rows = release.jobs.flatMap(j => j.cycle === release.cycle && j.stage === stage &&
    j.group === group && j.result ? [j.result] : [])
  if (rows.length < release.plan.minSample) return null
  const mean = (field: keyof StudioReleaseResult) =>
    rows.reduce((sum, row) => sum + Number(row[field]), 0) / rows.length
  return { errorRate: mean('error'), durationMs: mean('durationMs'), costUsd: mean('costUsd') }
}

function evaluate(release: StudioRelease, stage = release.stage) {
  const candidate = sample(release, 'candidate', stage)
  const control = sample(release, 'control', stage)
  if (!candidate || !control) return 'insufficient_sample'
  for (const field of ['errorRate', 'durationMs', 'costUsd'] as const) {
    if (candidate[field] > control[field] + release.plan.limits[field]) return field
  }
  return null
}

function stop(release: StudioRelease, signal: StudioRelease['stops'][number]['signal'], triggerJobId?: string) {
  release.status = 'stopped'
  release.stops.push({ signal, triggerJobId, at: Date.now(), affectedJobIds: release.jobs
    .filter(j => j.cycle === release.cycle && (j.group === 'candidate' || j.jobId === triggerJobId))
    .map(j => j.jobId) })
}

export function transition(db: VoiceChatDb, mode: SharedMode, input: StudioReleaseCommand) {
  return update(db, mode.id, async release => {
    if (input.action === 'rollback') {
      if (release.status === 'active') stop(release, 'manual')
      if (release.status !== 'stopped') conflict('already_rolled_back')
      const previous = await revision(db, mode, release.plan.previousVersion)
      release.incompatible = previous ? [] : ['previousVersion']
      if (previous && release.plan.disable === 'rollback') {
        release.status = 'restored'
        release.restoredVersion = previous.version
      } else release.status = 'closed'
    } else if (input.action === 'resume') {
      if (release.status !== 'restored' && release.status !== 'closed') conflict('rollback_required')
      if (input.version !== mode.version || input.version <= release.version) conflict('new_revision_required')
      const experiment = await db.chat.getLabExperiment(mode.createdBy, input.experimentId)
      const runs = experiment ? await db.chat.listLabRuns(experiment.id) : []
      const verified = experiment && verifiedModeRuns(experiment, runs, input.variantId, mode,
        await modeEnvironment(db, mode.createdBy))
      const passed = !!verified && runs.filter(r => verified.runIds.includes(r.id)).every(r =>
        r.startedAt !== null && r.startedAt >= release.stops.at(-1)!.at && r.result.isolation?.cleaned && !r.result.isolation.blockedEffects.length)
      release.checks.push({ experimentId: input.experimentId, version: mode.version, passed,
        runIds: verified?.runIds ?? [] })
      if (passed) {
        release.version = mode.version
        release.cycle++
        release.status = 'active'
        release.stage = 'internal'
        delete release.restoredVersion
      }
    } else if (input.action === 'expand') {
      if (release.status !== 'active' || release.stage === 'general') conflict('cannot_expand')
      if (mode.version !== release.version) conflict('stale_version')
      const reason = evaluate(release)
      if (reason) conflict(reason)
      release.stage = release.stage === 'internal' ? 'pilot' : 'general'
    } else if ('jobId' in input) {
      const job = release.jobs.find(j => j.jobId === input.jobId)
      if (!job) conflict('unknown_job')
      if (input.action === 'result') {
        if (job.result && !input.result.isolationViolation) conflict('duplicate_result')
        job.result ??= input.result
      }
      if (release.status === 'active' && job.cycle === release.cycle) {
        if (input.action === 'isolation' || input.result.isolationViolation) stop(release, 'isolation', job.jobId)
        else {
          const reason = evaluate(release, job.stage)
          if (reason && reason !== 'insufficient_sample') stop(release, reason, job.jobId)
        }
      }
    }
    return release
  })
}
