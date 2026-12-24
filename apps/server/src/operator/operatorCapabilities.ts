import type { ModeCapabilities } from '@voicechat/shared'

/**
 * The operator rules as instructions, skills and scenarios. Null keeps the legacy single text
 * (`OPERATOR_INSTRUCTIONS`): the set replaces it only after the laboratory shows it is not worse.
 */
export const OPERATOR_CAPABILITIES: ModeCapabilities | null = null
