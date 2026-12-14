// Compatibility adapter for agent SA-14 (e55ff52), pending its contracts release.
// Matches agent-contracts BrowserWindowStatus and browser-window >= 0.26.0.
import { compareVersions, type AgentPolicy } from '@sislexa/agent-contracts'
export interface WindowRunnerRelease { version: string; url: string }
export type AgentWindowStatus =
  | { state: 'installing'; phase: 'download' | 'dependencies' | 'browser'; percent: number }
  | { state: 'starting' | 'ready' }
  | { state: 'error'; message: string }
export type AgentWindowFrame = { t: 'browserWindow.status'; requestId: string } & AgentWindowStatus
export function supportsWindowEnsure(version: string | undefined, policy: AgentPolicy | undefined): boolean {
  return !!version && compareVersions(version, '0.26.0') >= 0
    && (policy as (AgentPolicy & { browserWindows?: string }) | undefined)?.browserWindows !== 'off'
}
export function parseWindowStatus(value: unknown): AgentWindowStatus | null {
  if (!value || typeof value !== 'object') return null
  const v = value as Record<string, unknown>
  if (v.state === 'ready' || v.state === 'starting') return { state: v.state }
  if (v.state === 'error' && typeof v.message === 'string') return { state: 'error', message: v.message.slice(0, 1000) }
  if (v.state === 'installing' && ['download', 'dependencies', 'browser'].includes(String(v.phase))
    && typeof v.percent === 'number' && Number.isFinite(v.percent))
    return { state: 'installing', phase: v.phase as 'download' | 'dependencies' | 'browser', percent: Math.max(0, Math.min(100, v.percent)) }
  return null
}
