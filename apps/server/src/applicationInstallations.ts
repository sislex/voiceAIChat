import type { DeploymentApplication } from '@voicechat/shared'

type Release = Pick<DeploymentApplication, 'version' | 'commit'>
export interface ApplicationInstallation extends Release { updatedAt?: string }
export type ApplicationInstallations = Record<string, ApplicationInstallation>
export interface InstallationStore {
  getAppConfig(key: string): Promise<string | null>
  setAppConfig(key: string, value: string): Promise<void>
}

export const INSTALLATIONS_KEY = 'application-installations-v1'

function parse(value: string | null): ApplicationInstallations {
  try {
    const parsed: unknown = value ? JSON.parse(value) : {}
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as ApplicationInstallations : {}
  } catch { return {} }
}

/**
 * Remembers when each application started reporting its current release. A release that differs from
 * the stored one was installed now; a first observation has no known date, except for Core itself,
 * whose process only starts with a new release during a deployment or restart of the same one.
 */
export function nextInstallations(stored: ApplicationInstallations, current: Record<string, Release>, now: string, knownNow: readonly string[] = []): ApplicationInstallations {
  const next: ApplicationInstallations = { ...stored }
  for (const [id, release] of Object.entries(current)) {
    if (!release.version && !release.commit) continue
    const previous = stored[id]
    if (previous && previous.version === release.version && previous.commit === release.commit) continue
    next[id] = { version: release.version, commit: release.commit, ...(previous || knownNow.includes(id) ? { updatedAt: now } : {}) }
  }
  return next
}

/** Serialized tracker over the app-config table; failures leave dates unknown instead of failing requests. */
export function installationTracker(store: InstallationStore, clock: () => Date = () => new Date()) {
  let queue: Promise<ApplicationInstallations> = Promise.resolve({})
  const observe = (current: Record<string, Release>, knownNow: readonly string[] = []): Promise<ApplicationInstallations> => {
    queue = queue.catch(() => ({})).then(async () => {
      const raw = await store.getAppConfig(INSTALLATIONS_KEY)
      const stored = parse(raw)
      const next = nextInstallations(stored, current, clock().toISOString(), knownNow)
      const serialized = JSON.stringify(next)
      if (serialized !== JSON.stringify(stored)) await store.setAppConfig(INSTALLATIONS_KEY, serialized)
      return next
    })
    return queue.catch(() => ({}))
  }
  return { observe }
}
