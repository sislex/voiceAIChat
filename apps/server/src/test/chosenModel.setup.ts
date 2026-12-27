import { DEFAULT_SETTINGS } from '@voicechat/shared'

// Product accounts start without a model and a turn is refused until the user picks one.
// Fixture accounts act as users who already chose; modelChoice.test.ts covers the empty state.
DEFAULT_SETTINGS.model = 'sonnet'
