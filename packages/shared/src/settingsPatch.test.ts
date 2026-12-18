import { resolveModeGraph } from './types'
// Санитайзер патча настроек: граница между «человек поменял тумблер» и записью
// в БД. Настройки хранятся одной JSON-строкой и мержатся с прежними, поэтому
// принятый мусорный ключ остаётся в записи навсегда.

import { describe, expect, it } from 'vitest'
import { DEFAULT_CHAT_INSTRUCTIONS, DEFAULT_SETTINGS, sanitizeSettingsPatch } from './types'

import { initialOnboarding, parseOnboarding, onboardingTransition, ONBOARDING_STEPS } from './types'

// @testCase TC-CONTRACT-1
it('round-trips every onboarding state without changing unrelated settings', () => {
  const progress = initialOnboarding()
  for (const step of ONBOARDING_STEPS) progress.results[step] = { status: 'success', diagnostic: 'Verified' }
  const patch = sanitizeSettingsPatch({ onboarding: progress })
  expect(patch).toEqual({ onboarding: progress })
  expect({ ...DEFAULT_SETTINGS, ...patch, ...sanitizeSettingsPatch({ onboarding: null }) })
    .toEqual({ ...DEFAULT_SETTINGS, onboarding: null })
  expect(sanitizeSettingsPatch({ onboarding: { ...progress, version: 2 } })).toEqual({})
  expect(sanitizeSettingsPatch({ onboarding: { ...progress, results: {} } })).toEqual({})
})

// @testCase TC-STATE-1
it('recovers interrupted checks without replay and keeps independent successes on retry and skip', () => {
  let progress = onboardingTransition(initialOnboarding(), 'tts', { status: 'success', diagnostic: 'Played' })
  progress = onboardingTransition(progress, 'microphone', { status: 'checking', diagnostic: '' })
  const restored = parseOnboarding(JSON.parse(JSON.stringify(progress)), true)!
  expect(restored.results.microphone.status).toBe('warning')
  expect(restored.results.tts.status).toBe('success')
  const skipped = onboardingTransition(restored, 'microphone', { status: 'skipped', diagnostic: 'Skipped' })
  expect(skipped.results.tts.status).toBe('success')
  expect(skipped.results.voice.status).toBe('idle')
  expect(initialOnboarding().results.tts.status).toBe('idle')
  expect(parseOnboarding({ results: null })).toBeNull()
})

describe('sanitizeSettingsPatch', () => {
  // @testCase TC-CONTRACT-1
  it('принимает настройки уведомлений команд и задаёт безопасные дефолты', () => {
    expect(DEFAULT_SETTINGS).toMatchObject({
      machineCommandNotices: 'failures', machineCommandNoticeSeconds: 8, machineCommandSystemNotifications: true
    })
    expect(sanitizeSettingsPatch({
      machineCommandNotices: 'all', machineCommandNoticeSeconds: 15, machineCommandSystemNotifications: false
    })).toEqual({ machineCommandNotices: 'all', machineCommandNoticeSeconds: 15, machineCommandSystemNotifications: false })
  })

  // @testCase TC-CONTRACT-2
  it('отбрасывает неизвестный режим и не-булево системное уведомление', () => {
    expect(sanitizeSettingsPatch({ machineCommandNotices: 'sometimes', machineCommandSystemNotifications: 'yes' })).toEqual({})
  })

  // @testCase TC-CONTRACT-3
  it('клампит длительность уведомления команд и отбрасывает неверный тип', () => {
    expect(sanitizeSettingsPatch({ machineCommandNoticeSeconds: -1 })).toEqual({ machineCommandNoticeSeconds: 0 })
    expect(sanitizeSettingsPatch({ machineCommandNoticeSeconds: 0 })).toEqual({ machineCommandNoticeSeconds: 0 })
    expect(sanitizeSettingsPatch({ machineCommandNoticeSeconds: 120 })).toEqual({ machineCommandNoticeSeconds: 120 })
    expect(sanitizeSettingsPatch({ machineCommandNoticeSeconds: 121 })).toEqual({ machineCommandNoticeSeconds: 120 })
    expect(sanitizeSettingsPatch({ machineCommandNoticeSeconds: '8' })).toEqual({})
  })

  it('пропускает известные поля и приводит модель Claude к алиасу', () => {
    expect(sanitizeSettingsPatch({ theme: 'dark', autoSpeak: true, model: 'claude-sonnet-4-5' }))
      .toEqual({ theme: 'dark', autoSpeak: true, model: 'sonnet' })
  })

  it('выбрасывает неизвестные ключи и значения не из набора', () => {
    expect(sanitizeSettingsPatch({ theme: 'нечто', llmProvider: 'gemini', permissionMode: 'root', hack: 1 })).toEqual({})
    expect(sanitizeSettingsPatch({ autoSpeak: 'да', generatedFilesTtlDays: 1.5 })).toEqual({})
  })

  it('различает null и мусор в полях-ссылках', () => {
    expect(sanitizeSettingsPatch({ defaultAgentId: null, execTarget: 'a1', workdir: 7 }))
      .toEqual({ defaultAgentId: null, execTarget: 'a1' })
  })

  it('нормализует инструкции чата и чистит список подсказок', () => {
    const patch = sanitizeSettingsPatch({
      chatInstructions: [{ ...DEFAULT_CHAT_INSTRUCTIONS[0], enabled: false }, { id: 'без названия' }],
      aiAssistPrompts: [{ id: 'p1', title: 'Свой', text: 'текст' }, 'мусор', { title: 'без id' }]
    })
    // Элемент без названия отбрасывается: список инструкций — не свалка.
    expect(patch.chatInstructions).toHaveLength(1)
    expect(patch.chatInstructions?.find((item) => item.id === DEFAULT_CHAT_INSTRUCTIONS[0].id)?.enabled).toBe(false)
    expect(patch.aiAssistPrompts).toEqual([{ id: 'p1', title: 'Свой', text: 'текст', enabled: true }])
  })

  it('сохраняет конфигурацию ассистента и нормализует старый пресет', () => {
    expect(sanitizeSettingsPatch({ requiredContextItems: ['instruction-console', 'instruction-console', 7] }).requiredContextItems)
      .toEqual(['instruction-console'])
    expect(sanitizeSettingsPatch({
      contextPresets: [{
        id: 'dev',
        name: '  Разработка  ',
        description: '  Инструкции и инструменты проекта  ',
        assistantMode: 'chat',
        disabled: ['mcp-console-pty']
      }, {
        id: 'legacy',
        name: 'Старый пресет',
        disabled: []
      }]
    }).contextPresets).toEqual([
      {
        id: 'dev',
        name: 'Разработка',
        description: 'Инструкции и инструменты проекта',
        assistantMode: 'chat',
        disabled: ['mcp-console-pty']
      },
      {
        id: 'legacy',
        name: 'Старый пресет',
        description: '',
        assistantMode: 'workspace',
        disabled: []
      }
    ])
    expect(sanitizeSettingsPatch({
      contextPresets: [{ id: 'console-tools', name: 'Console tools', assistantMode: 'console', disabled: [] }]
    }).contextPresets?.[0]?.assistantMode).toBe('console')
  })

  it('не считает патчем не-объект', () => {
    expect(sanitizeSettingsPatch(null)).toEqual({})
    expect(sanitizeSettingsPatch('theme=dark')).toEqual({})
  })

  // Страж: новое поле Settings, о котором санитайзер не знает, молча перестало
  // бы сохраняться — настройка «есть в интерфейсе, но не переживает перезагрузку».
  it('пропускает каждое поле контракта', () => {
    const missing = Object.keys(DEFAULT_SETTINGS).filter((key) => {
      const value = DEFAULT_SETTINGS[key as keyof typeof DEFAULT_SETTINGS]
      return !(key in sanitizeSettingsPatch({ [key]: value }))
    })
    expect(missing).toEqual([])
  })
})

describe('context mode catalog', () => {
  const parent = { id: 'base', name: 'Base', disabled: ['git'] }
  const child = { id: 'child', name: 'Child', version: 2, parentId: 'base',
    disabled: ['stale'], ownDisabled: ['web'], revisions: [{ version: 1, name: 'Old', disabled: ['a'] }] }
  it('rebuilds effective exclusions from the parent and preserves history', () => {
    const patch = sanitizeSettingsPatch({contextPresets:[parent,child]})
    expect(patch.contextPresets?.[1]).toMatchObject({version:2,disabled:['git','web'],revisions:[{name:'Old',version:1}]})
    expect(sanitizeSettingsPatch(patch)).toEqual(patch)
  })
  it('keeps invalid graphs out of settings without dropping unrelated updates', () => {
    const patch = sanitizeSettingsPatch({theme:'dark',contextPresets:[{...parent,version:1,parentId:'child'},child]})
    expect(patch.contextPresets).toBeUndefined()
    expect(patch.theme).toBe('dark')
    expect(sanitizeSettingsPatch({contextPresets:[child]}).contextPresets).toBeUndefined()
  })
})

it('resolves explicit model inheritance and rejects ambiguous or empty sources',()=>{
  const base={id:'root',name:'Root',disabled:['locked','extra'],model:'claude:sonnet'}
  const other={...base,id:'other',model:'codex:test'}
  const child={...base,id:'child',model:'inherit',parentId:'root'}
  const grandchild={...child,id:'grandchild',parentId:'child',mixins:['root']}
  const graph=resolveModeGraph([base,child,grandchild],['locked'])
  expect(graph.models.get('grandchild')).toBe('claude:sonnet')
  expect([...graph.get('grandchild')!.keys()]).toEqual(['extra'])
  expect(()=>resolveModeGraph([base,other,{...child,mixins:['other']}])).toThrow(/разные модели/)
  expect(()=>resolveModeGraph([{...child,parentId:''}])).toThrow(/нет модели/)
  expect(resolveModeGraph([base,other,{...child,model:'',mixins:['other']}]).models.has('child')).toBe(false)
  expect(resolveModeGraph([base,other,{...child,model:'claude:haiku',mixins:['other']}]).models.get('child')).toBe('claude:haiku')
})
