import { compareVersions } from '@sislexa/agent-contracts'

/**
 * Whether an agent can replace itself on request. Supervised handoff exists since 0.30, but Windows agents
 * before 0.34.1 download the new version and never switch to it (0.33.1 on a PC, 2026-12-30), so the
 * installer updates them.
 */
export const updatesItself = (os: string | null, version: string): boolean =>
  compareVersions(version, os === 'windows' ? '0.34.1' : '0.30.0') >= 0
