import { describe, it, expect } from 'vitest'
import {
  activeStatusLabel,
  chatModeLabel,
  CLAUDE_MODELS,
  CODEX_MODELS,
  DEFAULT_CODEX_MODEL,
  DEFAULT_SETTINGS,
  REASONING_EFFORT_OPTIONS,
  normalizeClaudeModel
} from './types'
import { allowedModels, chatModelMenu, clampModel, firstAllowedProvider, isModelAllowedForUser, isProviderAllowed } from './llmAccess'

describe('персональный доступ к моделям', () => {
  // @testCase TC-UI-1
  it('пустой deny-list оставляет все модели доступными', () => {
    expect(allowedModels([], 'claude')).toHaveLength(CLAUDE_MODELS.length)
    expect(allowedModels([], 'codex')).toHaveLength(CODEX_MODELS.length)
  })

  // @testCase TC-UI-2
  it('блокирует отдельную модель и клампит к первой разрешённой', () => {
    const access = [{ provider: 'codex' as const, modelId: 'gpt-6-astra' }]
    expect(allowedModels(access, 'codex').some((model) => model.id === 'gpt-6-astra')).toBe(false)
    expect(allowedModels(access, 'codex')).toHaveLength(CODEX_MODELS.length - 1)
    const claudeAccess = [{ provider: 'claude' as const, modelId: 'opus[1m]' }]
    expect(isModelAllowedForUser(claudeAccess, 'claude', 'opus[1m]')).toBe(false)
    expect(clampModel(claudeAccess, 'claude', 'opus[1m]')).toBe('default')
    const providerAccess = [{ provider: 'codex' as const, modelId: '*' }]
    expect(allowedModels(providerAccess, 'codex')).toEqual([])
  })

  it('запрет провайдера скрывает его и выбирает другой', () => {
    const access = [{ provider: 'claude' as const, modelId: '*' }]
    expect(isProviderAllowed(access, 'claude')).toBe(false)
    expect(firstAllowedProvider(access)).toBe('codex')
  })
})

describe('chat composer model and speed menu', () => {
  // @testCase TC-UI-01
  it('projects a new chat as five Codex entries plus the Claude legacy catalog', () => {
    const menu = chatModelMenu({ messageCount: 0, provider: 'codex', model: 'gpt-6-astra', access: [] })
    expect(menu.state).toBe('new')
    expect(menu.primary.map((item) => item.id)).toEqual(CODEX_MODELS.map((item) => item.id))
    expect(menu.catalogLabel).toBe('Модели')
    expect(menu.catalog.map((item) => item.id)).toEqual(CLAUDE_MODELS.map((item) => item.id))
  })

  // @testCase TC-UI-02
  it('projects a started chat with one current item and a checked full catalog row', () => {
    const menu = chatModelMenu({ messageCount: 1, provider: 'codex', model: 'gpt-5.6-luna', access: [] })
    expect(menu.primary).toMatchObject([{ provider: 'codex', id: 'gpt-5.6-luna', current: true }])
    expect(menu.catalogLabel).toBe('Все модели')
    expect(menu.catalog.filter((item) => item.current)).toMatchObject([{ provider: 'codex', id: 'gpt-5.6-luna' }])
  })

  // @testCase TC-UI-03
  it('defines one five-value speed group while deep thinking remains independent', () => {
    expect(REASONING_EFFORT_OPTIONS.map((item) => item.id)).toEqual(['low', 'medium', 'high', 'xhigh', 'max'])
    expect(DEFAULT_SETTINGS.reasoningEffort).toBe('medium')
    expect(DEFAULT_SETTINGS.deepThinking).toBe(false)
  })

  // @testCase TC-NEG-01
  it('filters denied models and exposes an unavailable state for an empty catalog', () => {
    const access = [{ provider: 'claude' as const, modelId: '*' }, { provider: 'codex' as const, modelId: '*' }]
    expect(chatModelMenu({ messageCount: 0, provider: 'codex', model: 'gpt-6-astra', access })).toMatchObject({ primary: [], catalog: [], unavailable: true })
  })

  // @testCase TC-UI-04
  it('keeps menu content presentation-neutral so the owner UI can auto-position submenus at every viewport', () => {
    const menu = chatModelMenu({ messageCount: 0, provider: 'codex', model: 'gpt-6-astra', access: [] })
    expect(Object.keys(menu)).not.toContain('width')
    expect(Object.keys(menu)).not.toContain('direction')
  })
})

describe('меню моделей Claude', () => {
  it('повторяет список CLI по порядку и id', () => {
    expect(CLAUDE_MODELS.map((m) => m.id)).toEqual(['default', 'opus[1m]', 'fable', 'sonnet', 'haiku', 'gemma-4-31b', 'gemma-4-31b-direct',
      'gemma-4-26b-a4b-direct', 'gemma-4-12b-direct', 'gemma-4-31b-mlx-direct', 'qwen-3.6-35b-a3b-direct', 'gpt-oss-20b-direct'])
    expect(CLAUDE_MODELS.map((m) => m.label)).toEqual([
      'Default (Fable 5.2)', 'Opus (1M context)', 'Fable', 'Sonnet', 'Haiku', 'Gemma 4 31B (m5, через Claude)', 'Gemma 4 31B (m5, напрямую)',
      'Gemma 4 26B A4B (m5, напрямую)', 'Gemma 4 12B (m5, напрямую)', 'Gemma 4 31B MLX (m5, напрямую)', 'Qwen 3.6 35B A3B (m5, напрямую)', 'GPT-OSS 20B (m5, напрямую)'
    ])
    // `default` silently means the most expensive model, so the menu names it.
    expect(CLAUDE_MODELS.find((m) => m.id === 'default')?.hint).toBe('Fable 5.2')
  })

  it('нормализует старые значения настроек в пункты меню', () => {
    expect(normalizeClaudeModel('opus')).toBe('opus[1m]')
    expect(normalizeClaudeModel('opus-4.5')).toBe('opus[1m]')
    expect(normalizeClaudeModel('opus[1m]')).toBe('opus[1m]')
    expect(normalizeClaudeModel('sonnet-4.5')).toBe('sonnet')
    expect(normalizeClaudeModel('claude-haiku-4-5')).toBe('haiku')
    expect(normalizeClaudeModel('')).toBe('default')
    expect(normalizeClaudeModel('gpt-5.5')).toBe('default')
  })
})

describe('подписи режима чата (карточка в сайдбаре)', () => {
  it('слово на каждый пункт «Режима разговора»', () => {
    expect(chatModeLabel('plan', 'bypassPermissions', false)).toBe('план')
    expect(chatModeLabel('acceptEdits', 'bypassPermissions', false)).toBe('разработка')
    expect(chatModeLabel('bypassPermissions', 'bypassPermissions', true)).toBe('задача')
    expect(chatModeLabel('bypassPermissions', 'bypassPermissions', false)).toBe('чат')
  })

  it('свой режим не задан — берём действующий дефолт пользователя', () => {
    expect(chatModeLabel(null, 'plan', false)).toBe('план')
    expect(chatModeLabel(undefined, 'acceptEdits', true)).toBe('разработка')
    // Без явного дефолта — как в DEFAULT_SETTINGS.
    expect(chatModeLabel(null, 'bypassPermissions', false)).toBe('чат')
  })

  it('во время хода к тому же слову добавляется «идет»', () => {
    expect(activeStatusLabel('plan', 'bypassPermissions', false)).toBe('идет план')
    expect(activeStatusLabel('acceptEdits', 'bypassPermissions', true)).toBe('идет разработка')
    expect(activeStatusLabel(null, 'bypassPermissions', true)).toBe('идет задача')
    expect(activeStatusLabel(null, 'bypassPermissions', false)).toBe('идет чат')
  })
})

// @testCase TC-REG-1
describe('меню моделей Codex', () => {
  // @testCase TC-REG-1
  it('повторяет список CLI по порядку; id = то, что уходит в `codex -m`', () => {
    expect(CODEX_MODELS).toEqual([
      { id: 'gpt-6.2-sol', label: 'gpt-6.2-sol (default) — Fast, go-to model for coding and everyday work.' },
      { id: 'gpt-6.3-astra', label: 'gpt-6.3-astra — Our most capable and intuitive model.' },
      { id: 'gpt-6.2-astra', label: 'gpt-6.2-astra — Previous generation model for complex coding and professional work.' },
      { id: 'gpt-6.1-terra', label: 'gpt-6.1-terra — Efficient model that excels at visual understanding and computer use.' },
      { id: 'gpt-6.1-sol', label: 'gpt-6.1-sol — Previous generation model for coding and everyday work.' },
      { id: 'gpt-6-astra', label: 'gpt-6-astra — Previous generation model for complex coding and professional work.' },
      { id: 'gpt-6-sol', label: 'gpt-6-sol — Legacy model for coding and everyday work.' },
      { id: 'gpt-6-luna', label: 'gpt-6-luna — Fast and affordable model for easier tasks.' },
      { id: 'gpt-5.6-sol', label: 'gpt-5.6-sol — Legacy model for coding and everyday work.' },
      { id: 'gpt-5.6-terra', label: 'gpt-5.6-terra — Legacy balanced model for agentic coding.' },
      { id: 'gpt-5.6-luna', label: 'gpt-5.6-luna — Legacy fast model for simpler tasks.' },
      { id: 'gemma-4-31b', label: 'gemma-4-31b — Gemma 4 31B on our own machine m5 through Codex; no provider charge.' }
    ])
    expect(new Set(CODEX_MODELS.map(({ id }) => id)).size).toBe(CODEX_MODELS.length)
    expect(DEFAULT_CODEX_MODEL).toBe(CODEX_MODELS[0]?.id)
    expect(DEFAULT_SETTINGS.codexModel).toBe('gpt-6.2-sol')
    expect(CODEX_MODELS[1]?.id).toBe('gpt-6.3-astra')
  })

  it('replaces stale models without bypassing the deny-list', () => {
    const access = [{ provider: 'codex' as const, modelId: 'gpt-5.5' },
      { provider: 'codex' as const, modelId: 'gpt-6.2-sol' }]
    expect(clampModel([], 'codex', 'gpt-5.5')).toBe(DEFAULT_CODEX_MODEL)
    expect(clampModel([], 'codex', '')).toBe(DEFAULT_CODEX_MODEL)
    expect(clampModel(access, 'codex', 'gpt-5.5')).toBe('gpt-6.3-astra')
    expect(clampModel([{ provider: 'codex', modelId: '*' }], 'codex', 'gpt-5.5')).toBeNull()
  })
})
