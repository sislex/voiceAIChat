import { codexTurnUsage, type TurnMeta } from '@voicechat/shared'

/**
 * Usage of a call that starts its own thread. Codex reports the input together with its cached part;
 * the rest of Core counts and prices the two separately.
 */
export function runUsage<T extends TurnMeta | undefined>(data: T): T {
  return data?.codexThreadUsage ? { ...data, ...codexTurnUsage(data.codexThreadUsage, null) } : data
}
