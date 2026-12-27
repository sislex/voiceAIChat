import { ROLE_LIMITS, type LlmClient } from '@voicechat/shared'

/** One counter for wrapped clients and directly scheduled role calls. */
export function roleRunLimit(enabled: boolean) {
  let runs = 0
  let notify: (() => void) | undefined
  function take(leave = 0) {
    if (runs + leave >= ROLE_LIMITS.maxRuns) return false
    runs++
    notify?.()
    return true
  }
  function wrap(client: LlmClient): LlmClient {
    if (!enabled) return client
    return {
      send(request, handlers) {
        if (!take()) throw Error('limit_reached')
        return client.send(request, handlers)
      }
    }
  }
  return Object.assign(wrap, { take, count: () => runs,
    observe(listener?: () => void) { notify = listener }
  })
}
