import type { ConversationContextUsage, LlmProvider, TurnMeta } from './types'

/** Conservative fallback for an unknown model: never promise more than 128k. */
export const DEFAULT_MODEL_WINDOW_TOKENS = 128_000

const MODEL_WINDOWS: ReadonlyArray<[RegExp, number]> = [
  [/^claude-/i, 200_000],
  // Ollama on machine m5 serves Gemma with OLLAMA_CONTEXT_LENGTH=131072.
  [/^gemma-/i, 131_072],
  // The other local models of m5 are served by the same Ollama with the same context length.
  [/^(qwen-|gpt-oss-|inkling-)/i, 131_072],
  [/^gpt-(6\.2-sol|6\.1-terra|6\.1-sol)$/i, 500_000],
  [/^gpt-(6|5\.6)([.-]|$)/i, 272_000],
  [/^(gpt-5|codex)/i, 400_000]
]

export function modelWindowTokens(model: string): number {
  return MODEL_WINDOWS.find(([pattern]) => pattern.test(model))?.[1] ?? DEFAULT_MODEL_WINDOW_TOKENS
}

/** Builds the latest-thread fill snapshot from one completed assistant turn. */
export function conversationContextUsage(
  provider: LlmProvider,
  model: string,
  meta: TurnMeta,
  measuredAt: number
): ConversationContextUsage | undefined {
  // A Claude turn with tools makes several model calls and its result usage is their sum; the
  // context fill is the input of the last call, reported separately when the stream had it.
  const singleInput = provider === 'claude' && (meta.numTurns ?? 1) === 1 &&
    (meta.inputTokens != null || meta.cacheReadTokens != null || meta.cacheCreationTokens != null)
  const usedTokens = meta.contextInputTokens ?? (singleInput
    ? (meta.inputTokens ?? 0) + (meta.cacheReadTokens ?? 0) + (meta.cacheCreationTokens ?? 0)
    : undefined)
  if (typeof usedTokens !== 'number' || !Number.isFinite(usedTokens) || usedTokens < 0) return undefined
  return { usedTokens, windowTokens: modelWindowTokens(model), provider, model, measuredAt }
}
